// Where what a session did is remembered: one file a session in
// ~/.logbook/sessions/, 0600 in a 0700 folder, named by a digest of the
// session's id (the id itself is written nowhere). No dependencies.
//
// Events are only ever added, each in one write of one line, so hooks that run
// at the same moment (several subagents claiming) need no lock and lose
// nothing. session-rules.mjs says what an event is and reads them back;
// deliver-rules.mjs and report-rules.mjs read their own kinds from the same
// lines.
//
// Beside it, `<digest>.timers.json` holds a few times that change at every
// turn (when Logbook was last asked for messages, when touches were last
// sent), rewritten whole, so that the events file does not grow at every
// tool call. Losing one of its writes to another hook's costs a request at
// most.

import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/**
 * What is remembered of the session; nothing remembered when it can't be read.
 * `read` turns the file's text into what is wanted (readEvents, or another
 * hook's own reader).
 */
export function loadSession(session, home = homedir(), read = readEvents) {
  if (!session) return read("");
  try {
    return read(readFileSync(sessionFile(session, home), "utf8"));
  } catch {
    return read("");
  }
}

export const timersFile = (session, home = homedir()) => sessionFile(session, home).replace(/\.jsonl$/, ".timers.json");

/** The session's timers: an object of numbers and yes-or-noes; {} when there are none. */
export function loadTimers(session, home = homedir()) {
  if (!session) return {};
  try {
    const v = JSON.parse(readFileSync(timersFile(session, home), "utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "number" || typeof x === "boolean"));
  } catch {
    return {};
  }
}

/** Set some of the session's timers, keeping the rest. True when written. */
export function saveTimers(session, patch, home = homedir()) {
  if (!session) return false;
  try {
    const dir = sessionsDir(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const file = timersFile(session, home);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...loadTimers(session, home), ...patch }), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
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
    names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.(jsonl|timers\.json)$/.test(n));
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
export function realPath(path) {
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
