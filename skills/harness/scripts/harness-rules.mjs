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
//                         or nothing when there is no cached copy
//
// harness-load.mjs gathers the inputs (the key, the board, the cached copy,
// the response) and does the I/O; every decision is here.

/** Claude Code's session-start limit is 10,000 characters; the core is held to this. */
export const CORE_BUDGET = 8_000;
/** How long one fetch may take, body included, before the cached copy is used. */
export const FETCH_TIMEOUT_MS = 2_000;
/** How long reading the key and URL from `claude mcp get` may take. */
export const MCP_TIMEOUT_MS = 4_000;
/** The loader stops, silently, after this long whatever it is doing. */
export const TOTAL_BUDGET_MS = 8_000;
/** Redirects followed, and only to the same host (give or take a leading `www.`). */
export const MAX_REDIRECTS = 2;
/** Where a key from LOGBOOK_API_KEY goes when nothing names a server. */
export const DEFAULT_ORIGIN = "https://www.logbk.dev";
/** The Logbook MCP server's name in `claude mcp get`. */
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
 * The URL and key out of `claude mcp get <name>` text. Only an http server has
 * them: a stdio server, or a claude.ai connector (no header), gives no key.
 */
export function parseMcpGet(text) {
  const out = { url: null, key: null };
  if (typeof text !== "string") return out;
  for (const line of text.split(/\r?\n/)) {
    const url = line.match(/^\s*URL:\s*(\S+)\s*$/);
    if (url && !out.url) out.url = url[1];
    const auth = line.match(/^\s*Authorization:\s*Bearer\s+(\S+)\s*$/i);
    if (auth && !out.key) out.key = auth[1];
  }
  return out;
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
 * Where to fetch from, with which key, for which board. Inputs:
 *   envKey  LOGBOOK_API_KEY, or ""
 *   mcp     parseMcpGet's answer, or null when `claude mcp get` wasn't run
 *   bs      parseBoardSh's answer (board.sh run with `--server <mcp url>`
 *           when the MCP URL is known)
 *
 * Returns { key, origin, board } to fetch, { needMcp: true } when reading the
 * MCP config could still settle it, or { skip: <reason> }. The key goes only
 * to the server it belongs to: a key from the MCP config only to that
 * server's origin.
 */
export function resolveTarget({ envKey = "", mcp = null, bs = {} }) {
  const env = typeof envKey === "string" ? envKey.trim() : "";
  const mcpOrigin = mcp && mcp.url ? originOf(mcp.url) : null;
  const key = env || (mcp && mcp.key) || null;
  if (!key) return mcp ? { skip: "no-key" } : { needMcp: true };

  let origin;
  if (!env) {
    // The key came from the MCP config: it is that server's.
    if (!mcpOrigin) return { skip: "no-server" };
    origin = mcpOrigin;
  } else {
    origin = mcpOrigin || originOf(bs.file_server) || null;
  }

  const board = (SLUG_RE.test(bs.board || "") ? bs.board : null) || (mcp && mcp.url ? boardFromMcpUrl(mcp.url) : null);
  if ((!board || !origin) && !mcp) return { needMcp: true };
  if (!board) return { skip: "no-board" };
  return { key, origin: origin || DEFAULT_ORIGIN, board };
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

  // 401, 402, 404, 5xx, a network error, the timeout: the cached copy, stale.
  if (!cache || isEmptyHarness(cache.markdown)) return out("");
  const failure = response && response.failure ? response.failure : { status };
  return out(staleNote(cache.fetched_at, failure) + "\n" + cache.markdown);
}
