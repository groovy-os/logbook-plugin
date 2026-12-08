// The harness scripts' shared I/O with Logbook: where the key and server come
// from, which board, and the GET that reads a harness file. No dependencies.
//
// Used by harness-load.mjs (a session's core or stage file) and
// harness-export.mjs (a snapshot written to repo files), so both read the
// harness the same way, with the same rules about the key:
//
//   - the key and the server come only from the person: LOGBOOK_API_KEY, or
//     the `logbook` MCP server in their own Claude Code config (local scope,
//     then user scope). A repo's .mcp.json is never read and nothing is
//     ${VAR}-expanded (see mcpFromConfig and resolveServer in
//     harness-rules.mjs);
//   - from a worktree away from the folder the server was added in, the
//     local-scope entry is still found: the one filed under the folder the
//     session was started in (which the session's own transcript must
//     confirm), else, with no user-scope entry, under the worktree's main
//     checkout (see readMcpConfig). Both only choose among the person's own
//     entries;
//   - a repo file supplies only a board, through the shared board resolver;
//   - a request carrying the key follows a redirect only to the same host,
//     and no error text that could quote a header is ever passed on.
//
// Every request here is a GET. Every decision is in harness-rules.mjs.

import { execFile } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  mcpFromConfig,
  parseBoardSh,
  parseGitFile,
  projectDirName,
  sameLogbookHost,
  serverProjects,
  sessionId,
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

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** A small file's first line, trimmed; null when it is missing, empty or not small. */
function firstLine(file) {
  try {
    if (statSync(file).size > 4096) return null;
    return readFileSync(file, "utf8").split("\n")[0].trim() || null;
  } catch {
    return null;
  }
}

/**
 * The main checkout of the linked git worktree `dir` is in, or null. Read
 * from files, the way git links the two, and no command runs:
 *
 *   <worktree>/.git                      a file: `gitdir: <main>/.git/worktrees/<name>`
 *   <main>/.git/worktrees/<name>/commondir   `../..`, so <main>/.git
 *   <main>/.git/worktrees/<name>/gitdir      `<worktree>/.git`, the link back
 *
 * All three must agree. The link back is the one a folder cannot forge: it is
 * inside the main checkout's own .git, so a folder that only claims to be a
 * worktree of someone's repo (a `.git` file pointing there) is not believed.
 * A main checkout, a submodule, a bare repository's worktree and a symlinked
 * `.git` all answer null.
 */
export function mainCheckout(dir) {
  let at = real(dir);
  for (let depth = 0; at && depth < 64; depth++) {
    const dotGit = join(at, ".git");
    let stat = null;
    try {
      stat = lstatSync(dotGit);
    } catch {}
    if (stat) {
      if (!stat.isFile() || stat.size > 4096) return null;
      const named = parseGitFile(readText(dotGit));
      const gitdir = named && real(resolve(at, named));
      const toCommon = gitdir && firstLine(join(gitdir, "commondir"));
      const common = toCommon && real(resolve(gitdir, toCommon));
      if (!common || basename(common) !== ".git" || dirname(gitdir) !== join(common, "worktrees")) return null;
      const back = firstLine(join(gitdir, "gitdir"));
      if (!back || real(resolve(gitdir, back)) !== dotGit) return null;
      return dirname(common);
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

/** How much of a transcript is read to find where its session started. */
const TRANSCRIPT_HEAD_BYTES = 256 * 1024;

/**
 * The first `bytes` of a regular file as text, or null. Anything else is not
 * opened: opening a FIFO would wait for ever, and a symlink is not the file
 * Claude Code wrote.
 */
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
 * transcript at <config dir>/projects/<the start folder's name>/<id>.jsonl.
 *
 * The name only says where to look: other folders share it (projectDirName),
 * so a session started in a folder that merely has a configured folder's name
 * is filed in the same place. What says where the session started is the
 * transcript itself: the folder its first record names (transcriptCwd) must
 * BE the candidate, the same path or the same real path. The transcript is in
 * the person's config folder, where no repo can write, and Claude Code writes
 * that record with the folder it was started in. Only the head of the file is
 * read, for that one field, and nothing of it is kept or printed. No such
 * record, a folder that is not an absolute path, or a transcript that is not
 * a regular file (a symlink, a FIFO) or cannot be read: null. Two candidates that share a
 * name, or are one folder under two paths, answer null too.
 */
export function sessionFolder(candidates, configDir, id = process.env.CLAUDE_CODE_SESSION_ID) {
  const session = sessionId(id);
  if (!session) return null;
  const hits = candidates.filter((dir, _, all) => {
    // Two configured folders with one name: neither, whatever the transcript says.
    if (all.some((other) => other !== dir && projectDirName(other) === projectDirName(dir))) return false;
    const started = transcriptCwd(readHead(join(configDir, "projects", projectDirName(dir), `${session}.jsonl`), TRANSCRIPT_HEAD_BYTES));
    // Claude Code records an absolute path; a relative one would be read against this script's own folder.
    if (!started || !isAbsolute(started)) return false;
    if (started === dir) return true;
    const realStarted = real(started);
    return Boolean(realStarted) && realStarted === real(dir);
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The `logbook` MCP server's URL and key from the person's own Claude Code
 * config, read here and never echoed. CLAUDE_CONFIG_DIR moves the file, as it
 * does for Claude Code.
 *
 * The entry is, in this order:
 *
 *   1. local scope, filed under `dir` itself;
 *   2. local scope, filed under the folder this Claude Code session was
 *      started in (sessionFolder);
 *   3. user scope;
 *   4. local scope, filed under the main checkout, when `dir` is in a linked
 *      git worktree (mainCheckout).
 *
 * 2 and 4 are for an agent working in a worktree away from the folder the
 * person added the server in. The order is Claude Code's own: in a session,
 * the start folder's local entry shadows the user-scope one, so 1 to 3 give
 * the server the session's own `logbook` tools talk to. 4 comes last because
 * it is a guess about the session (a worktree of a repository the person
 * uses with Logbook), so it never displaces an entry the session really has.
 *
 * 2 and 4 only choose among the folders the person's own config already has
 * a `logbook` entry for; no file in a repo names a server or a key, and
 * whichever entry is chosen, its key goes to its own server. LOGBOOK_API_KEY,
 * when set, is sent to the server of the entry found this way (resolveServer),
 * so from a worktree it goes to the session's server too, not to the hosted
 * default. `via` says which local entry answered ("folder", "session",
 * "worktree"), or is null.
 */
export function readMcpConfig(dir) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || homedir();
  const claudeJson = readText(join(configDir, ".claude.json"));
  const filed = serverProjects({ claudeJson });
  const own = [dir, real(dir)].filter((d, i, all) => d && all.indexOf(d) === i);
  const inFolder = mcpFromConfig({ claudeJson, projectDirs: own });
  if (inFolder.local || !filed.length) return { ...inFolder, via: inFolder.local ? "folder" : null };
  const started = sessionFolder(filed, configDir);
  if (started) return { ...mcpFromConfig({ claudeJson, projectDirs: [started] }), via: "session" };
  if (inFolder.user) return { ...inFolder, via: null };
  const main = mainCheckout(dir);
  const ofMain = main ? filed.filter((d) => d === main || real(d) === main) : [];
  if (ofMain.length) return { ...mcpFromConfig({ claudeJson, projectDirs: [ofMain[0]] }), via: "worktree" };
  return { ...inFolder, via: null };
}

/** The shared board resolver's answer for `dir`, checked against `serverUrl`. */
export async function readBoard(dir, serverUrl) {
  const args = [BOARD_SH, "--dir", dir];
  if (serverUrl) args.push("--server", serverUrl);
  return parseBoardSh((await run("sh", args, 2_000)) || "");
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
