// Where what a session did is remembered: one file a session in
// ~/.logbook/sessions/, 0600 in a 0700 folder, named by a digest of the
// session's id (the id itself is written nowhere). No dependencies.
//
// Events are only ever added, each in one write of one line, so hooks that run
// at the same moment (several subagents claiming) need no lock and lose
// nothing. session-rules.mjs says what an event is and reads them back.

import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { KEEP_DAYS, eventLine, readEvents } from "./session-rules.mjs";

/** Past this a session's file is left as it is: nothing real gets near it. */
const FILE_MAX = 1 << 20;

export const sessionsDir = (home = homedir()) => join(home, ".logbook", "sessions");

export function sessionFile(session, home = homedir()) {
  const name = createHash("sha256").update(`logbook.session\n${session}`).digest("hex").slice(0, 32);
  return join(sessionsDir(home), `${name}.jsonl`);
}

/** What is remembered of the session; nothing remembered when it can't be read. */
export function loadSession(session, home = homedir()) {
  if (!session) return readEvents("");
  try {
    return readEvents(readFileSync(sessionFile(session, home), "utf8"));
  } catch {
    return readEvents("");
  }
}

/** Whether a file of this size ends part way through a line: a write that failed. */
function cutShort(file, size) {
  if (size === 0) return false;
  const fd = openSync(file, "r");
  try {
    const last = Buffer.alloc(1);
    return readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** Remember `events`. True when they were written. */
export function remember(session, events, { home = homedir(), now = new Date() } = {}) {
  if (!session || events.length === 0) return false;
  const dir = sessionsDir(home);
  const file = sessionFile(session, home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  let start = "";
  try {
    const { size } = statSync(file);
    if (size > FILE_MAX) return false;
    if (cutShort(file, size)) start = "\n";
  } catch {}
  appendFileSync(file, start + events.map((e) => eventLine(e, now.toISOString())).join(""), { mode: 0o600 });
  return true;
}

/** Remove the files of sessions nothing has happened in for KEEP_DAYS. */
export function forgetOld({ home = homedir(), now = new Date() } = {}) {
  const dir = sessionsDir(home);
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.jsonl$/.test(n));
  } catch {
    return;
  }
  for (const n of names) {
    try {
      if (now.getTime() - statSync(join(dir, n)).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(join(dir, n), { force: true });
    } catch {}
  }
}

/** A path as it really is, whether or not the last parts of it exist yet. */
function realPath(path) {
  const rest = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest);
    } catch {
      if (dirname(at) === at) return path;
      rest.unshift(basename(at));
    }
  }
}

/**
 * The git repository a file is in, or null. A file in Claude Code's own folder
 * (plans, memory) or in ~/.logbook is in none, and neither is one whose only
 * repository is the home folder itself, which some people keep their settings in.
 */
export function repoOf(path, { cwd = process.cwd(), home = homedir(), configDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude") } = {}) {
  const file = realPath(resolve(cwd, path));
  for (const own of [configDir, join(home, ".logbook")]) if (file.startsWith(realPath(own) + sep)) return null;
  const homeAt = realPath(home);
  for (let at = dirname(file); ; at = dirname(at)) {
    if (at === homeAt) return null;
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}
