// The harness scripts' shared I/O with Logbook: where the key and server come
// from, which board, and the GET that reads a harness file. No dependencies.
//
// Used by harness-load.mjs (a session's core or stage file) and
// harness-export.mjs (a snapshot written to repo files), so both read the
// harness the same way, with the same rules about the key:
//
//   - the key and the server come only from the person: LOGBOOK_API_KEY, or
//     the `logbook` MCP server in their own Claude Code config (local scope,
//     then user scope; from a linked git worktree, the local scope of the
//     repo's main checkout too). A repo's .mcp.json is never read and nothing is
//     ${VAR}-expanded (see mcpFromConfig and resolveServer in
//     harness-rules.mjs);
//   - a repo file supplies only a board, through the shared board resolver;
//   - a request carrying the key follows a redirect only to the same host,
//     and no error text that could quote a header is ever passed on.
//
// With no key, the person's `logbook` command line can be asked instead
// (cliFor, askCli): it uses its own sign-in, which is never read here, and a
// repo never supplies the program.
//
// Every request here is a GET. Every decision is in harness-rules.mjs.

import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { repoOf } from "../../_shared/scripts/session-store.mjs";
import { FETCH_TIMEOUT_MS, MAX_REDIRECTS, cliRoute, mcpFromConfig, ownServer, parseBoardSh, sameLogbookHost } from "./harness-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BOARD_SH = join(HERE, "..", "..", "_shared", "scripts", "board.sh");

/** Run a command; its stdout, or null on any failure or after `ms`. */
export function run(cmd, args, ms, opts = {}) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: ms, maxBuffer: 1 << 20, encoding: "utf8", ...opts }, (err, stdout) => {
        resolve(err && !stdout ? null : stdout);
      });
    } catch {
      resolve(null);
    }
  });
}

export const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** A plain file's text, or null. Never opens a link, a pipe or a device: reading one could wait for ever. */
const plainText = (file) => {
  try {
    return lstatSync(file).isFile() ? readText(file) : null;
  } catch {
    return null;
  }
};

const sameFile = (a, b) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * The main checkout of the git worktree `dir` is in, or null: `dir` is not in
 * a linked worktree (a plain checkout, or no repo at all), or its `.git` file
 * cannot be followed. Read from the files git keeps (`.git` → `gitdir:` →
 * `commondir`); no command is run. Three things must hold, so that no folder
 * can claim a repo it is not a worktree of:
 *   - the repo's git folder is a `.git` folder (not a bare repo, whose parent
 *     is some unrelated folder);
 *   - the worktree's record is `<that .git>/worktrees/<name>`, inside the repo
 *     being claimed, where only `git worktree add` in that repo writes;
 *   - that record's own `gitdir` file names this folder's `.git` back.
 * A `.git` file that points at files the folder itself carries (an unpacked
 * archive can hold them) fails the second; a `.git` that is a symbolic link
 * is never followed.
 */
export function mainCheckout(dir) {
  let at;
  try {
    at = realpathSync(resolve(dir));
  } catch {
    return null;
  }
  for (let i = 0; i < 64; i++) {
    const dotGit = join(at, ".git");
    let st = null;
    try {
      st = lstatSync(dotGit);
    } catch {}
    if (st) {
      // A plain file only: a `.git` that is a link to another worktree's would
      // pass every check below as that worktree.
      if (!st.isFile()) return null;
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? "");
      if (!m) return null;
      const gitDir = isAbsolute(m[1]) ? m[1] : resolve(at, m[1]);
      const back = (plainText(join(gitDir, "gitdir")) ?? "").trim();
      if (!back || !sameFile(isAbsolute(back) ? back : resolve(gitDir, back), dotGit)) return null;
      const common = (plainText(join(gitDir, "commondir")) ?? "").trim();
      if (!common) return null;
      let realGitDir, realCommon;
      try {
        realGitDir = realpathSync(gitDir);
        realCommon = realpathSync(isAbsolute(common) ? common : resolve(gitDir, common));
      } catch {
        return null;
      }
      if (basename(realCommon) !== ".git") return null;
      if (dirname(realGitDir) !== join(realCommon, "worktrees")) return null;
      const main = dirname(realCommon);
      return sameFile(main, at) ? null : main;
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

/**
 * The `logbook` MCP server's URL and key from the person's own Claude Code
 * config, read here and never echoed. CLAUDE_CONFIG_DIR moves the file, as it
 * does for Claude Code. A local-scope entry is kept under the folder it was
 * added in, so from a linked git worktree the repo's main checkout is tried
 * after the folder itself: the same repo, the same person's entry.
 */
export function readMcpConfig(dir) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || homedir();
  const dirs = [dir];
  const add = (d) => {
    if (d && !dirs.includes(d)) dirs.push(d);
  };
  try {
    add(realpathSync(dir));
  } catch {}
  const main = mainCheckout(dir);
  if (main) {
    add(main);
    try {
      add(realpathSync(main));
    } catch {}
  }
  return mcpFromConfig({ claudeJson: readText(join(configDir, ".claude.json")), projectDirs: dirs });
}

/** The shared board resolver's answer for `dir`, checked against `serverUrl`. */
export async function readBoard(dir, serverUrl) {
  const args = [BOARD_SH, "--dir", dir];
  if (serverUrl) args.push("--server", serverUrl);
  return parseBoardSh((await run("sh", args, 2_000)) || "");
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * The person's `logbook` command line, as an absolute path, or null. Looked for
 * on PATH, in absolute folders only, and never one that is, or leads, inside
 * the project (its checkout, or the main checkout of its worktree): a repo
 * doesn't choose what runs when a session starts in it. The home folder is
 * nobody's repo, whatever it holds.
 */
export function findCli(dir, { path = process.env.PATH ?? "", home = homedir() } = {}) {
  const roots = [repoOf(join(dir, "x"), { cwd: dir, home }) ?? dir, mainCheckout(dir)].map((d) => d && real(d)).filter((d) => d && d !== real(home));
  const inside = (p) => roots.some((r) => p === r || p.startsWith(r + sep));
  for (const folder of path.split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const file = join(folder, "logbook");
    try {
      accessSync(file, constants.X_OK);
      if (!statSync(file).isFile() || inside(realpathSync(folder)) || inside(realpathSync(file))) continue;
      return file;
    } catch {}
  }
  return null;
}

/** How to ask the command line about `dir`'s board: { program, board, server }, or null when it can't be. */
export async function cliFor(dir, mcp) {
  const program = findCli(dir);
  if (!program) return null;
  const route = cliRoute({ mcp, bs: await readBoard(dir, ownServer(mcp)) });
  return route && { program, ...route };
}

/** What the command line printed for `args`, or null. No shell, and what it says on stderr goes nowhere. */
export function askCli(cli, args, ms) {
  return run(cli.program, [...args, ...(cli.server ? ["--server", cli.server] : [])], ms, { cwd: homedir(), maxBuffer: 1 << 23 });
}

/**
 * GET with the key, following a redirect only to the same host. Returns
 * { status, etag, body, headers } (body only on a 200; headers lowercased),
 * or { failure: { kind: "timeout" | "network" | "redirect" } }.
 */
export async function fetchFile(url, key, etag, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const headers = { Authorization: `Bearer ${key}`, Accept: "text/markdown" };
  if (etag) headers["If-None-Match"] = etag;
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, { method: "GET", headers, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const to = res.headers.get("location");
        await res.body?.cancel();
        if (!to || hop >= MAX_REDIRECTS || !sameLogbookHost(at, to)) return { failure: { kind: "redirect" } };
        at = new URL(to, at).href;
        continue;
      }
      const body = res.status === 200 ? await res.text() : null;
      if (res.status !== 200) await res.body?.cancel();
      return { status: res.status, etag: res.headers.get("etag"), body, headers: Object.fromEntries(res.headers) };
    }
  } catch (err) {
    // Only the error's name: a message could quote the request's headers.
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { failure: { kind: timeout ? "timeout" : "network" } };
  }
}
