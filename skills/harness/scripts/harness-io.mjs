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
//     repo's main checkout too; and, where none of these gives one, for a
//     command an agent runs the one filed under the folder its session was
//     started in, sessionServer, then the one filed under the top folder of
//     the repo the work is in, topServer). A repo's .mcp.json is never read
//     and nothing is ${VAR}-expanded (see mcpFromConfig and resolveServer in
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
import { accessSync, closeSync, constants, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { repoOf } from "../../_shared/scripts/session-store.mjs";
import {
  FETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  claudeSessionId,
  cliRoute,
  mcpFromConfig,
  ownServer,
  parseBoardSh,
  projectDirName,
  resolveServer,
  sameLogbookHost,
  serverProjects,
  transcriptCwd,
} from "./harness-rules.mjs";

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

/** The top folder of the git checkout that `at` (a real path) is in, a linked worktree and a submodule included, or null when it is in none. */
export function checkoutOf(at) {
  for (let i = 0; i < 64; i++) {
    try {
      lstatSync(join(at, ".git"));
      return at;
    } catch {}
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

/**
 * The top folder of the repository that encloses `dir`, as a real path, or
 * null: in none, or in one that is the home folder, which some people keep
 * their settings in and which is nobody's project. The nearest `.git` above
 * the folder ends the walk whatever it is (a submodule's, one that leads
 * nowhere), so what lies around that repository is never reached.
 */
function repoTop(dir) {
  const at = real(dir);
  const top = at && checkoutOf(at);
  return top && top !== real(homedir()) ? top : null;
}

/**
 * The `logbook` MCP server's URL and key from the person's own Claude Code
 * config, read here and never echoed. CLAUDE_CONFIG_DIR moves the file, as it
 * does for Claude Code.
 *
 * Where Claude Code keeps a local-scope entry (seen with 2.1.358; its
 * documentation only says "that project's path"): under the top folder of the
 * repository, whichever folder it was added from; in a linked git worktree,
 * under the main checkout, not the worktree; in no repository, under the folder
 * itself. A submodule, or a repository inside another, is its own.
 *
 * Answers { local, user, top }:
 *   local  the entry filed under `dir` itself, else, from a linked worktree,
 *          under the main checkout: the same repo, the same person's entry
 *   user   the user-scope entry
 *   top    with no `local` one, the entry filed under the top folder of the
 *          repository `dir` is in (repoTop). Kept apart because it is asked for
 *          last, by topServer: what was found without it stays what is used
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
  const claudeJson = readText(join(configDir, ".claude.json"));
  const mcp = mcpFromConfig({ claudeJson, projectDirs: dirs });
  const top = mcp.local ? null : repoTop(dir);
  return { ...mcp, top: top && mcpFromConfig({ claudeJson, projectDirs: [top] }).local };
}

/**
 * What to use where nothing else gave a key: the entry filed under the top
 * folder of the repository the work is in (readMcpConfig's `top`), as
 * resolveServer answers for it, or null. For a session, or a command, in a
 * folder further down. Ask after everything a script asks (resolveServer, the
 * command line, sessionServer): a setup that has an answer without this keeps
 * it, though Claude Code itself puts this entry before a user-scope one.
 */
export function topServer({ top = null } = {}) {
  const server = resolveServer({ mcp: { local: top } });
  return server.skip ? null : server;
}

/** How much of a transcript is read to find where its session started. */
const TRANSCRIPT_HEAD_BYTES = 256 * 1024;

/** The first `bytes` of a plain file as text, or null. Like plainText, it never opens a link, a pipe or a device. */
function readHead(file, bytes) {
  let fd = null;
  try {
    if (!lstatSync(file).isFile()) return null;
    fd = openSync(file, "r");
    const buf = Buffer.alloc(bytes);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, bytes, 0));
  } catch {
    return null;
  } finally {
    if (fd !== null)
      try {
        closeSync(fd);
      } catch {}
  }
}

/**
 * Which of `candidates` (folders from the person's own config) this Claude
 * Code session was started in, or null. Claude Code gives a command it runs
 * the session's id (CLAUDE_CODE_SESSION_ID) and keeps the session's
 * transcript at <claude dir>/projects/<the start folder's name>/<id>.jsonl,
 * where the claude dir is $CLAUDE_CONFIG_DIR or ~/.claude.
 *
 * The name only says where to look: other folders share it (projectDirName),
 * so a session started in a folder that merely has a configured folder's name
 * is filed in the same place. What says where the session started is the
 * transcript itself: the folder its first record names (transcriptCwd) must
 * BE the candidate, the same path or the same real path. The transcript is in
 * the person's own Claude folder, where no repo can write, and Claude Code
 * writes that record with the folder it was started in. Only the head of the
 * file is read, for that one field, and nothing of it is kept or printed. No
 * such record, a folder that is not an absolute path, or a transcript that is
 * not a plain file or cannot be read: null. Two candidates that share a name,
 * or are one folder under two paths, answer null too.
 */
export function sessionFolder(candidates, claudeDir, id = process.env.CLAUDE_CODE_SESSION_ID) {
  const session = claudeSessionId(id);
  if (!session) return null;
  const hits = candidates.filter((dir, _, all) => {
    // Two configured folders with one name: neither, whatever the transcript says.
    if (all.some((other) => other !== dir && projectDirName(other) === projectDirName(dir))) return false;
    const started = transcriptCwd(readHead(join(claudeDir, "projects", projectDirName(dir), `${session}.jsonl`), TRANSCRIPT_HEAD_BYTES));
    // Claude Code records an absolute path; a relative one would be read against this script's own folder.
    if (!started || !isAbsolute(started)) return false;
    return started === dir || sameFile(started, dir);
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * What to use where nothing nearer gave a key: the entry filed under the folder
 * this Claude Code session was started in (sessionFolder), as resolveServer
 * answers for it ({ key, origin, boardUrl }), or null. For an agent working in
 * another repo's worktree, or in no repo.
 *
 * `mcp` is readMcpConfig's answer for the folder the work is in. Ask only when
 * resolveServer had none for it, nor the command line where a script asks that:
 * a setup that has an answer without this keeps it. So a session started in a
 * folder with its own entry still sends its scripts' requests with a working
 * user-scope key, though its own `logbook` tools use that folder's entry.
 *
 * Null as well:
 *   - when the folder, or its main checkout, has an entry of its own that can't
 *     be used: it says which Logbook that folder is on, and this one may be
 *     another;
 *   - when the session's entry has no address or no key. (LOGBOOK_API_KEY always
 *     has a server, so with one set this is never asked);
 *   - when CLAUDE_PROJECT_DIR is set. Claude Code sets it for a hook, to the
 *     folder the session was started in, so that folder was looked under
 *     already; an id that disagrees with it is another session's (one that
 *     started this one from its shell).
 *
 * It is an entry the person made, and its key goes to its own server: no file in
 * a repo names either.
 */
export function sessionServer(mcp = {}) {
  const { CLAUDE_CONFIG_DIR, CLAUDE_PROJECT_DIR } = process.env;
  if (mcp.local || CLAUDE_PROJECT_DIR) return null;
  const claudeJson = readText(join(CLAUDE_CONFIG_DIR || homedir(), ".claude.json"));
  // The transcripts are in ~/.claude, though the config file is beside it.
  const started = sessionFolder(serverProjects({ claudeJson }), CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
  if (!started) return null;
  const { local } = mcpFromConfig({ claudeJson, projectDirs: [started] });
  const server = resolveServer({ mcp: { local } });
  return server.skip ? null : server;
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
