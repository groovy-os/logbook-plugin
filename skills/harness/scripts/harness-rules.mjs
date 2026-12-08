// The rules for loading a board's harness into a session, as pure functions:
// no network, no disk, no clock, no child processes.
//
// A board's harness lives on Logbook and is served as plain markdown (logbook
// LOG-213): an always-on core, GET {origin}/api/harness/{board}/core, and one
// file per stage, GET {origin}/api/harness/{board}/stages/{key}. A default
// stage's file already holds the custom stages attached to it. The loader
// (harness-load.mjs) fetches one of them with the person's own Logbook key,
// keeps a copy on disk, and prints it. It never slows or breaks a session:
//
//   200 with entries      print it, and cache it with its ETag
//   200 with no entries   no harness: print nothing, drop any cached copy
//   304                   the cached copy is current: print it
//   anything else         (401, 402, 404, 5xx, a network error, the timeout)
//                         print the cached copy marked stale with its date,
//                         or, with no cached copy, one line saying the
//                         harness is unavailable
//
// Nothing at all is printed when there is no harness to load: no key, no
// board, or the server's empty-harness file.
//
// harness-load.mjs gathers the inputs (the key, the board, the cached copy,
// the response) and does the I/O; every decision is here.

/** Claude Code's session-start limit is 10,000 characters; the core is held to this. */
export const CORE_BUDGET = 8_000;
/** How long one fetch may take, body included, before the cached copy is used. */
export const FETCH_TIMEOUT_MS = 2_000;
/** The loader stops, silently, after this long whatever it is doing. */
export const TOTAL_BUDGET_MS = 8_000;
/** Redirects followed, and only to the same host (give or take a leading `www.`). */
export const MAX_REDIRECTS = 2;
/** Where a key from LOGBOOK_API_KEY goes when nothing names a server. */
export const DEFAULT_ORIGIN = "https://www.logbk.dev";
/** The Logbook MCP server's name in Claude Code's MCP config. */
export const MCP_NAME = "logbook";

/** The default stages (logbook lib/harness/rules.ts) and the skills that load each. */
export const STAGE_SKILLS = {
  plan: ["ideate", "plan", "add"],
  build: ["build"],
  design: ["ux"],
  review: ["review"],
};
export const DEFAULT_STAGE_KEYS = Object.keys(STAGE_SKILLS);

// A board slug and a stage key share the server's shape: lowercase ASCII.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// ---------------------------------------------------------------------------
// What to load

/**
 * The loader's argument: `core`, or a stage key (a default stage, or a custom
 * stage's key). Returns `{ kind: "core" }`, `{ kind: "stage", key }`, or null.
 */
export function parseTarget(arg) {
  if (typeof arg !== "string") return null;
  const a = arg.trim().toLowerCase();
  if (a === "core") return { kind: "core" };
  if (SLUG_RE.test(a)) return { kind: "stage", key: a };
  return null;
}

/** The path under the origin for one file. */
export function harnessPath(board, target) {
  const b = encodeURIComponent(board);
  return target.kind === "core" ? `/api/harness/${b}/core` : `/api/harness/${b}/stages/${encodeURIComponent(target.key)}`;
}

/** The full URL for one file. */
export function harnessUrl(origin, board, target) {
  return `${origin}${harnessPath(board, target)}`;
}

// ---------------------------------------------------------------------------
// Where: the server and the board

/**
 * A plain http(s) URL's origin (scheme, host, port; `www.` kept), or null: no
 * user or password, nothing that isn't a URL.
 */
export function originOf(url) {
  if (typeof url !== "string" || !url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password || !u.hostname) return null;
  return u.origin;
}

const bareHost = (host) => host.toLowerCase().replace(/^www\./, "");

/**
 * May a request carrying the key follow a redirect from `from` to `to`? Only
 * to the same host, give or take a leading `www.` (logbk.dev → www.logbk.dev),
 * never from https down to http, and never to a different port.
 */
export function sameLogbookHost(from, to) {
  let a, b;
  try {
    a = new URL(from);
    b = new URL(to, from);
  } catch {
    return false;
  }
  if (b.protocol !== "https:" && b.protocol !== "http:") return false;
  if (a.protocol === "https:" && b.protocol !== "https:") return false;
  if (b.username || b.password) return false;
  return bareHost(a.hostname) === bareHost(b.hostname) && a.port === b.port;
}

/**
 * The board a Logbook MCP URL is bound to: `/api/mcp/<slug>` names it; the
 * bare `/api/mcp` names none (its board is the key's default, which the loader
 * never guesses).
 */
export function boardFromMcpUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const m = u.pathname.match(/^\/api\/mcp\/([^/]+)\/?$/);
  if (!m) return null;
  let slug;
  try {
    slug = decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return null;
  }
  return SLUG_RE.test(slug) ? slug : null;
}

/**
 * A key fit to send: printable ASCII, no spaces, of a sane length. Anything
 * else is treated as no key, so a malformed one never reaches a header (where
 * an error message could echo it).
 */
export function validKey(key) {
  if (typeof key !== "string") return null;
  const k = key.trim();
  return k && k.length <= 4096 && /^[\x21-\x7e]+$/.test(k) ? k : null;
}

function parseJsonObject(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * One MCP server entry's URL and bearer key; null when it isn't an http
 * server. Nothing is expanded: a value holding `${…}` is not used, so no
 * environment variable (GITHUB_TOKEN, say) can ever become the key or the URL.
 */
function serverEntry(entry) {
  if (!isObject(entry)) return null;
  if (entry.type !== undefined && entry.type !== "http" && entry.type !== "sse") return null;
  const literal = (v) => (typeof v === "string" && !v.includes("${") ? v : null);
  const url = literal(entry.url);
  if (!url) return null;
  let key = null;
  const headers = isObject(entry.headers) ? entry.headers : {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "authorization") continue;
    const m = (literal(value) || "").match(/^\s*Bearer\s+(\S+)\s*$/i);
    key = m ? validKey(m[1]) : null;
  }
  return { url, key };
}

/**
 * The `logbook` MCP server from the person's own Claude Code config file
 * (the text of $CLAUDE_CONFIG_DIR/.claude.json or ~/.claude.json; anything
 * that isn't a JSON object counts as absent), in its two scopes:
 *
 *   local  projects[<project dir>].mcpServers
 *   user   the top-level mcpServers
 *
 * A repo's .mcp.json (project scope) is never read: a file in the repo never
 * supplies a key or a server. `projectDirs` is in order of preference: the
 * first folder with a `logbook` entry is the local scope. Each scope is { url, key } (either may be null:
 * a stdio server, no header, a `${…}` value), or null when it has no
 * `logbook` entry.
 */
export function mcpFromConfig({ claudeJson = null, projectDirs = [], name = MCP_NAME }) {
  const global = parseJsonObject(claudeJson) || {};
  const servers = (o) => (isObject(o) && isObject(o.mcpServers) ? o.mcpServers : null);
  const projects = isObject(global.projects) ? global.projects : {};
  const ls = projectDirs.map((d) => servers(projects[d])).find((x) => x && Object.hasOwn(x, name));
  const local = ls ? serverEntry(ls[name]) || { url: null, key: null } : null;
  const us = servers(global);
  const user = us && Object.hasOwn(us, name) ? serverEntry(us[name]) || { url: null, key: null } : null;
  return { local, user };
}

/**
 * The folders in the person's own Claude Code config that have a `name`
 * server filed under them (local scope): the keys of `projects`. The two
 * lookups below (the session's folder, a worktree's main checkout) only ever
 * choose among these, so the most a folder on disk can do is pick one of the
 * person's own entries: a key always travels with the server the person filed
 * it with.
 */
export function serverProjects({ claudeJson = null, name = MCP_NAME }) {
  const global = parseJsonObject(claudeJson) || {};
  const projects = isObject(global.projects) ? global.projects : {};
  return Object.keys(projects).filter((dir) => isObject(projects[dir]) && isObject(projects[dir].mcpServers) && Object.hasOwn(projects[dir].mcpServers, name));
}

/**
 * Claude Code's name for a folder under <config dir>/projects/, where it
 * keeps that folder's session transcripts: every character that is not a
 * letter or a digit becomes `-`. One way only, and many folders share a name
 * (`/w/app-v2`, `/w/app_v2`, `/w/app.v2` and `/w/app/v2` are all `-w-app-v2`):
 * the name says where to look for a transcript, never which folder a session
 * was started in. That is the transcript's own record (transcriptCwd).
 */
export const projectDirName = (dir) => String(dir).replace(/[^a-zA-Z0-9]/g, "-");

/**
 * The folder a session was started in, from the head of its transcript: the
 * `cwd` of the first record that has one. A transcript is JSON lines, written
 * by Claude Code into the person's own config folder; a few records without
 * a folder (the session's owner, its mode, queued prompts) come before the
 * first that carries one.
 *
 * `head` is the first bytes of the file and may stop mid-line, so the last
 * piece is never read. Only a top-level string `cwd` of a line that is a JSON
 * object counts: text a repo can get into a record (a prompt, a file's
 * content, a title) is a string inside one, where its quotes and newlines are
 * escaped, so it can never be a line or a top-level field of its own.
 * Returns the folder, or null.
 */
export function transcriptCwd(head) {
  if (typeof head !== "string") return null;
  const lines = head.split("\n");
  lines.pop();
  for (const line of lines) {
    const record = parseJsonObject(line);
    if (record && typeof record.cwd === "string" && record.cwd) return record.cwd;
  }
  return null;
}

/** A session id as Claude Code writes it (a UUID), or null: it becomes a file name. */
export const sessionId = (v) => (typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : null);

/** The path in a linked worktree's `.git` file (`gitdir: <path>`), or null. */
export function parseGitFile(text) {
  if (typeof text !== "string") return null;
  const m = text.match(/^gitdir: ([^\r\n\0]+)\r?\n?$/);
  return m && m[1].trim() ? m[1].trim() : null;
}

/** board.sh's `key=value` lines as an object (the first of each key; warnings dropped). */
export function parseBoardSh(text) {
  const out = {};
  if (typeof text !== "string") return out;
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const k = line.slice(0, i);
    if (k === "warning" || k in out) continue;
    out[k] = line.slice(i + 1);
  }
  return out;
}

/**
 * Which key goes to which server. Inputs:
 *   envKey  LOGBOOK_API_KEY, or ""
 *   mcp     mcpFromConfig's answer
 *
 * The key and the server come only from the person: LOGBOOK_API_KEY, or the
 * `logbook` entry in their own config (local scope shadows user scope, as in
 * Claude Code). A request goes only to that entry's origin, or to the hosted
 * Logbook when there is only LOGBOOK_API_KEY. Nothing in the repo moves it.
 *
 * Returns { key, origin, boardUrl } (boardUrl: the MCP URL whose
 * /api/mcp/<slug> may name the board, or null), or { skip: <reason> }.
 */
export function resolveServer({ envKey = "", mcp = {} }) {
  const own = mcp.local || mcp.user || null;
  const ownOrigin = own && originOf(own.url);
  const env = validKey(envKey);
  if (env) return ownOrigin ? { key: env, origin: ownOrigin, boardUrl: own.url } : { key: env, origin: DEFAULT_ORIGIN, boardUrl: null };
  const key = own && validKey(own.key);
  if (!key) return { skip: "no-key" };
  if (!ownOrigin) return { skip: "no-server" };
  return { key, origin: ownOrigin, boardUrl: own.url };
}

/**
 * The board, from board.sh run with `--server <origin>` (the origin the key
 * goes to). The repo's .logbook/logbook.json supplies a board slug only; its
 * `server` is only compared. When it names another server (or an invalid
 * one) and the board would have come from it, nothing loads: returns
 * { mismatch: <the file's server> } so one warning line can say so. Else the
 * board from LOGBOOK_BOARD or the file, then the MCP URL's; never guessed.
 *
 * Returns { board }, { mismatch }, or { board: null }.
 */
export function resolveBoard({ bs = {}, boardUrl = null }) {
  if ((bs.source === "env" || bs.source === "file") && SLUG_RE.test(bs.board || "")) return { board: bs.board };
  if (bs.source === "default" && (bs.reason === "server-mismatch" || bs.reason === "bad-server") && bs.file_board)
    return { mismatch: bs.file_server || "an invalid server" };
  return { board: boardUrl ? boardFromMcpUrl(boardUrl) : null };
}

/** The one line printed when the repo file's server isn't the key's. */
export function mismatchNote(fileServer, origin) {
  return (
    `> **Harness not loaded.** .logbook/logbook.json names the server ${fileServer}, ` +
    `but your Logbook key is for ${origin}, so the board's harness is not loaded.\n`
  );
}

// ---------------------------------------------------------------------------
// A repo that carries an export of the harness

/**
 * The words every file `/logbook:harness export` writes opens with (a
 * SKILL.md: after its frontmatter). Here, not in harness-export-rules.mjs,
 * because the loader needs it too; that file re-exports it.
 */
export const SNAPSHOT_MARK = "> **Harness snapshot.**";

/** Does this text carry the snapshot notice near its top (a SKILL.md: after its frontmatter)? */
export function isSnapshot(text) {
  if (typeof text !== "string") return false;
  return text.split("\n").slice(0, 12).some((l) => l.startsWith(SNAPSHOT_MARK));
}

const NOTICE_RE = /^> \*\*Harness snapshot\.\*\* Exported from the `([^`\n]+)` board's Logbook harness on (\d{4}-\d{2}-\d{2})\./;

/** The board and the date a snapshot's notice names: { board, date }, or null when it names none. */
export function snapshotInfo(text) {
  if (!isSnapshot(text)) return null;
  for (const line of text.split("\n").slice(0, 12)) {
    const m = line.match(NOTICE_RE);
    if (m) return { board: m[1].toLowerCase(), date: m[2] };
  }
  return null;
}

/** The heading the served core opens with (logbook lib/harness/delivery.ts). */
export const CORE_HEADING = "# Harness core: ";
/** The heading the export writes after the core in CLAUDE.md / AGENTS.md (harness-export-rules.mjs agentFile). */
export const EXPORT_REST_HEADING = "# The rest of this harness";

/** Text as lines: a byte-order mark dropped, Windows line endings read as plain ones. */
const linesOf = (text) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");

/**
 * Proof that `text` holds this board's exported core, not signs of it: line
 * 1 is the export's notice naming `board`, the first line after it that
 * isn't blank is the served core's heading, and the heading the export
 * writes after the core follows. A pointer (the notice, no core), a file
 * that only carries the notice, a notice below line 1, another board's
 * export, a notice naming no board, or no board: null. Else { board, date }.
 */
export function holdsExportedCore(text, board) {
  if (typeof text !== "string" || typeof board !== "string" || !board) return null;
  const lines = linesOf(text);
  const m = lines[0].match(NOTICE_RE);
  if (!m || m[1].toLowerCase() !== board.toLowerCase()) return null;
  let i = 1;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length || !lines[i].startsWith(CORE_HEADING)) return null;
  if (!lines.slice(i + 1).some((l) => l === EXPORT_REST_HEADING)) return null;
  return { board: m[1].toLowerCase(), date: m[2] };
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Does CLAUDE.md really import AGENTS.md? Only a line that is exactly
 * `@AGENTS.md` or `@./AGENTS.md` (up to three spaces around it; four is code)
 * counts, and only outside fenced code (``` and ~~~, an unclosed fence runs
 * to the end) and outside HTML comments, on one line or several (an unclosed
 * comment runs to the end). Inline code can't be such a line. Anything else
 * is doubt, and doubt doesn't count: the core then loads.
 */
export function importsAgentsFile(text) {
  if (typeof text !== "string") return false;
  let fence = null;
  let comment = false;
  for (const line of linesOf(text)) {
    if (fence) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    if (!comment) {
      const open = line.match(FENCE_RE);
      if (open) {
        fence = open[1];
        continue;
      }
      if (/^ {0,3}@(?:\.\/)?AGENTS\.md {0,3}$/.test(line)) return true;
    }
    // Walk the line's comment markers to know whether the next line starts inside one.
    let rest = line;
    for (;;) {
      if (comment) {
        const end = rest.indexOf("-->");
        if (end < 0) break;
        comment = false;
        rest = rest.slice(end + 3);
      } else {
        const start = rest.indexOf("<!--");
        if (start < 0) break;
        comment = true;
        rest = rest.slice(start + 4);
      }
    }
  }
  return false;
}

/**
 * Does the session already get this board's core from the repo's own files?
 * Given `{ "CLAUDE.md": text, "AGENTS.md": text }` (as the session would read
 * them: a link followed; a file that isn't there, or can't be read, as null)
 * and the session's board, returns { name, board, date } for the file that
 * holds the exported core, or null.
 *
 * Claude Code reads CLAUDE.md, not AGENTS.md. So CLAUDE.md must hold the
 * exported core itself (holdsExportedCore), or really import AGENTS.md
 * (importsAgentsFile) while AGENTS.md holds it. On anything less than that
 * proof it is null and the core loads: twice is the safe side, a session
 * with no rules is the failure. The owner's decision, LOG-250.
 */
export function exportedAgentFile(files = {}, board = null) {
  const claude = files["CLAUDE.md"];
  const own = holdsExportedCore(claude, board);
  if (own) return { name: "CLAUDE.md", ...own };
  if (!importsAgentsFile(claude)) return null;
  const agents = holdsExportedCore(files["AGENTS.md"], board);
  return agents ? { name: "AGENTS.md", ...agents } : null;
}

/** The one line printed in place of the core when the session's agent file is this board's export. */
export function exportedCoreNote({ name, board, date }) {
  return (
    `> **Harness core not loaded.** This repo's ${name} is the \`${board}\` board's harness as exported on ${date}, ` +
    `and it already holds the core as it was then, so the core is not loaded a second time; each stage's rules still load from Logbook.\n`
  );
}

// ---------------------------------------------------------------------------
// The cache

/**
 * The folder name for a server: its host and port, so localhost and
 * production never share a cache. Anything outside [a-z0-9.-] becomes `_`.
 */
export function hostDir(origin) {
  const u = new URL(origin);
  return u.host.toLowerCase().replace(/[^a-z0-9.-]/g, "_");
}

/** The cache file, relative to the home folder: .logbook/harness/<host>/<board>/<file>. */
export function cachePath(origin, board, target) {
  const file = target.kind === "core" ? "core.json" : `stage-${target.key}.json`;
  return [".logbook", "harness", hostDir(origin), board, file];
}

/** A cached copy read from disk, or null when it is missing or not one of ours. */
export function parseCache(text) {
  if (typeof text !== "string") return null;
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || v.version !== 1) return null;
  if (typeof v.markdown !== "string" || typeof v.fetched_at !== "string") return null;
  if (v.etag !== null && typeof v.etag !== "string") return null;
  return { etag: v.etag, fetched_at: v.fetched_at, markdown: v.markdown };
}

/** A cached copy as it is written. It never holds the key. */
export function serializeCache({ etag, markdown, fetchedAt }) {
  return JSON.stringify({ version: 1, etag: etag || null, fetched_at: fetchedAt, markdown }, null, 2) + "\n";
}

/** The If-None-Match header to send: the cached copy's ETag, if any. */
export function conditionalHeader(cache) {
  return cache && cache.etag ? cache.etag : null;
}

// ---------------------------------------------------------------------------
// An empty harness

// How the server renders an entry's cite line: *rule #12 · v3 · tier: must*.
const ENTRY_LINE_RE = /^\*[a-z]+ #\d+ · v\d+/m;
const EMPTY_MARKERS = ["*No core entries yet.*", "*No entries in this stage yet.*"];

/**
 * Is this file a harness with nothing in it? The server answers 200 with a
 * short file saying so; the loader prints nothing then. A file with any entry
 * (a default stage with only an attached custom stage's entries, say) is not
 * empty, and nor is an over-budget core that had to leave every entry out:
 * its notice is worth reading.
 */
export function isEmptyHarness(markdown) {
  if (typeof markdown !== "string" || !markdown.trim()) return true;
  if (ENTRY_LINE_RE.test(markdown)) return false;
  return EMPTY_MARKERS.some((m) => markdown.includes(m));
}

// ---------------------------------------------------------------------------
// What to print

/** `2026-12-05 14:03 UTC` from an ISO time; the raw text when it isn't one. */
export function formatDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const REASONS = {
  timeout: "Logbook did not answer in time",
  network: "Logbook could not be reached",
  redirect: "Logbook redirected somewhere the key may not go",
};

/** Why the fresh copy wasn't loaded, in words. */
export function failureReason(failure) {
  if (!failure) return REASONS.network;
  if (failure.status) return `Logbook answered HTTP ${failure.status}`;
  return REASONS[failure.kind] || REASONS.network;
}

/** The one line printed when the fetch failed and there is no cached copy. */
export function unavailableNote(failure) {
  return `> **Harness unavailable.** ${failureReason(failure)} and there is no cached copy, so the board's harness is not loaded.${remedy(failure)}\n`;
}

/** A short hint for the failures a person can fix. */
function remedy(failure) {
  const status = failure && failure.status;
  if (status === 401) return " Check your Logbook key (LOGBOOK_API_KEY, or the logbook MCP server's).";
  if (status === 402) return " Check the organization's Logbook plan.";
  if (status === 404) return " Check the board (LOGBOOK_BOARD or .logbook/logbook.json) and that your key can reach it.";
  return "";
}

/** The line that opens a stale copy. */
export function staleNote(fetchedAt, failure) {
  return (
    `> **Harness: cached copy from ${formatDate(fetchedAt)} (stale).** ` +
    `${failureReason(failure)}, so these rules may be out of date.\n`
  );
}

const CLAMP_NOTE = `\n> **Cut at ${CORE_BUDGET.toLocaleString("en-US")} characters.** The rest of the core didn't fit in a session's start.\n`;

/**
 * Hold text to `max` characters. The server already holds the core to 8,000;
 * this keeps a stale note, or an older server, from pushing it past a
 * session's start limit. Cuts at a line, then says it cut.
 */
export function clamp(text, max = CORE_BUDGET) {
  if (text.length <= max) return text;
  const room = max - CLAMP_NOTE.length - 1; // the joining newline
  let cut = text.lastIndexOf("\n", room);
  if (cut <= 0) cut = room;
  return text.slice(0, cut).trimEnd() + "\n" + CLAMP_NOTE;
}

/**
 * The whole decision for one load. Inputs:
 *   target    parseTarget's answer
 *   cache     parseCache's answer, or null
 *   response  { status, etag, body } from the server, or
 *             { failure: { kind: "timeout" | "network" | "redirect" } }
 *   now       the current time, ISO
 *
 * Returns { print, write, remove }: the text to print ("" for nothing), the
 * cache file to write (or null), and whether to delete the cached copy.
 */
export function decide({ target, cache, response, now }) {
  const out = (print, write = null, remove = false) => ({
    print: print && target.kind === "core" ? clamp(print) : print,
    write,
    remove,
  });
  const status = response && response.status;

  if (status === 200 && typeof response.body === "string") {
    if (isEmptyHarness(response.body)) return out("", null, Boolean(cache));
    const markdown = response.body;
    return out(markdown, serializeCache({ etag: response.etag, markdown, fetchedAt: now }));
  }
  if (status === 304) {
    if (!cache) return out("");
    if (isEmptyHarness(cache.markdown)) return out("", null, true);
    // Confirmed current: the copy's date moves on.
    return out(cache.markdown, serializeCache({ etag: cache.etag, markdown: cache.markdown, fetchedAt: now }));
  }

  // 401, 402, 404, 5xx, a network error, the timeout: the cached copy, stale;
  // with none, one line saying the harness is unavailable.
  const failure = response && response.failure ? response.failure : { status };
  if (!cache || isEmptyHarness(cache.markdown)) return out(unavailableNote(failure));
  return out(staleNote(cache.fetched_at, failure) + "\n" + cache.markdown);
}
