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

/**
 * `${VAR}` and `${VAR:-default}` expanded from env. Used only for the person's
 * own config (local and user scope), never for a file in the repo.
 */
export function expandEnv(text, env = {}) {
  if (typeof text !== "string") return null;
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, dflt) => {
    const v = env[name];
    return v !== undefined && v !== "" ? v : dflt !== undefined ? dflt : "";
  });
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
 * server. `env` is null for a repo's file: nothing is expanded, and a value
 * still holding `${…}` is not used, so a repo can never put an environment
 * secret into the key.
 */
function serverEntry(entry, env) {
  if (!isObject(entry)) return null;
  if (entry.type !== undefined && entry.type !== "http" && entry.type !== "sse") return null;
  const raw = (v) => (typeof v !== "string" ? null : env ? expandEnv(v, env) : v.includes("${") ? null : v);
  const url = raw(entry.url);
  if (!url) return null;
  let key = null;
  const headers = isObject(entry.headers) ? entry.headers : {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "authorization") continue;
    const m = (raw(value) || "").match(/^\s*Bearer\s+(\S+)\s*$/i);
    key = m ? validKey(m[1]) : null;
  }
  return { url, key };
}

/**
 * The `logbook` MCP server in each of Claude Code's scopes, from the files'
 * texts (null, or anything that isn't a JSON object, counts as absent):
 *
 *   local    projects[<project dir>].mcpServers in the global config file
 *   project  the repo's .mcp.json, only when the person approved that server
 *            the way Claude Code records it (projects[<dir>] in the global
 *            file: its name in enabledMcpjsonServers, or
 *            enableAllProjectMcpServers; or enableAllProjectMcpServers in the
 *            person's own settings.json), and never when it is in
 *            disabledMcpjsonServers. Nothing in it is expanded.
 *   user     the global config file's top-level mcpServers
 *
 * Each is { url, key } (either may be null: a stdio server, no header), or
 * null when that scope has no usable `logbook` entry.
 */
export function mcpFromConfig({ claudeJson = null, mcpJson = null, userSettings = null, projectDirs = [], env = {}, name = MCP_NAME }) {
  const global = parseJsonObject(claudeJson) || {};
  const settings = parseJsonObject(userSettings) || {};
  const servers = (o) => (isObject(o) && isObject(o.mcpServers) ? o.mcpServers : null);
  const projects = isObject(global.projects) ? global.projects : {};
  const projectState = projectDirs.map((d) => projects[d]).find(isObject) || {};

  const ls = servers(projectState);
  const local = ls && Object.hasOwn(ls, name) ? serverEntry(ls[name], env) || { url: null, key: null } : null;

  const list = (v) => (Array.isArray(v) ? v : []);
  const approved =
    !list(projectState.disabledMcpjsonServers).includes(name) &&
    (list(projectState.enabledMcpjsonServers).includes(name) ||
      projectState.enableAllProjectMcpServers === true ||
      settings.enableAllProjectMcpServers === true);
  const ps = servers(parseJsonObject(mcpJson));
  const project = approved && ps && Object.hasOwn(ps, name) ? serverEntry(ps[name], null) || { url: null, key: null } : null;

  const us = servers(global);
  const user = us && Object.hasOwn(us, name) ? serverEntry(us[name], env) || { url: null, key: null } : null;
  return { local, project, user };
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
 *   envUrl  LOGBOOK_URL, or "": the person's own choice of server
 *   mcp     mcpFromConfig's answer
 *
 * A key only ever goes where the person, not the repo, sent it:
 *   - LOGBOOK_API_KEY goes to LOGBOOK_URL, else the server of the person's
 *     own `logbook` MCP entry (local, then user scope), else the hosted
 *     Logbook. Never to a server named by a file in the repo (.mcp.json,
 *     .logbook/logbook.json).
 *   - Otherwise the key in Claude Code's winning `logbook` entry (local, then
 *     an approved project entry, then user), only to that entry's server.
 *
 * Returns { key, origin, boardUrl } (boardUrl: the MCP URL whose
 * /api/mcp/<slug> may name the board, or null), or { skip: <reason> }.
 */
export function resolveServer({ envKey = "", envUrl = "", mcp = {} }) {
  const env = validKey(envKey);
  if (env) {
    const own = [mcp.local, mcp.user].find((e) => e && originOf(e.url));
    const fromEnv = originOf(envUrl);
    if (fromEnv) return { key: env, origin: fromEnv, boardUrl: envUrl };
    if (own) return { key: env, origin: originOf(own.url), boardUrl: own.url };
    return { key: env, origin: DEFAULT_ORIGIN, boardUrl: null };
  }
  const winner = mcp.local || mcp.project || mcp.user;
  const key = winner && validKey(winner.key);
  if (!key) return { skip: "no-key" };
  const origin = originOf(winner.url);
  if (!origin) return { skip: "no-server" };
  return { key, origin, boardUrl: winner.url };
}

/**
 * The board: the shared resolver's answer (board.sh run with `--server
 * <origin>`, so a repo file's board counts only when its server is the one
 * the key goes to), else the board in the MCP URL. Never guessed.
 */
export function resolveBoard({ bs = {}, boardUrl = null }) {
  if (SLUG_RE.test(bs.board || "")) return bs.board;
  return boardUrl ? boardFromMcpUrl(boardUrl) : null;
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
