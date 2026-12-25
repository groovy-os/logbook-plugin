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
/** How long the `logbook` command line may take for one answer, when there is no key. */
export const CLI_TIMEOUT_MS = 5_000;
/** Redirects followed, and only to the same host (give or take a leading `www.`). */
export const MAX_REDIRECTS = 2;
/** Where a key from LOGBOOK_API_KEY goes when nothing names a server. */
export const DEFAULT_ORIGIN = "https://www.logbk.dev";
/** The Logbook MCP server's name in Claude Code's MCP config. */
export const MCP_NAME = "logbook";

/** The default stages (logbook lib/harness/rules.ts) and the skills that load each. */
export const STAGE_SKILLS = {
  plan: ["ideate", "plan", "add", "autopilot"],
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
 * supplies a key or a server. Each scope is { url, key } (either may be null:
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
 * server filed under them (local scope): the keys of `projects`. The lookup
 * by the session's start folder (sessionFolder in harness-io.mjs) only ever
 * chooses among these: a key always travels with the server the person filed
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
 * letter or a digit becomes `-`, and a name over 200 characters is cut there and
 * ends in a hash of the whole path (an accent is one character, however the disk
 * spells it). One way only, and many folders share a name
 * (`/w/app-v2`, `/w/app_v2`, `/w/app.v2` and `/w/app/v2` are all `-w-app-v2`):
 * the name says where to look for a transcript, never which folder a session
 * was started in. That is the transcript's own record (transcriptCwd).
 */
export function projectDirName(dir) {
  const path = String(dir).normalize("NFC");
  const name = path.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= 200) return name;
  let hash = 0;
  for (let i = 0; i < path.length; i++) hash = (hash * 31 + path.charCodeAt(i)) | 0;
  return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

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
export const claudeSessionId = (v) => (typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : null);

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

// ---------------------------------------------------------------------------
// No key: the `logbook` command line
//
// A person signed in with `logbook login` reaches every board of theirs from
// any folder, so where no key is found the command line is asked instead. The
// plugin never opens its store and never sees its token.

/** The server the person's own `logbook` MCP entry names, or null. */
export function ownServer(mcp = {}) {
  const own = mcp.local || mcp.user || null;
  return own ? originOf(own.url) : null;
}

/** The hosted Logbook as the command line records it: board.sh drops the `www.`, a sign-in keeps it. */
const asSignedIn = (origin) => (sameLogbookHost(DEFAULT_ORIGIN, origin) ? DEFAULT_ORIGIN : origin);

/**
 * What to ask the command line for: { board, server }, or null when no board is
 * named (it is never guessed). `bs` is board.sh's answer, given ownServer's
 * when there is one. `server` is the one the sign-in must be for:
 *   the person's own MCP entry's, when they have one that holds no key;
 *   else, for a board out of the repo's file, the file's. The command line only
 *   uses a sign-in made for that very server, and asks nothing of any other;
 *   else null, the one they signed in to.
 */
export function cliRoute({ mcp = {}, bs = {} }) {
  const own = ownServer(mcp);
  const { board } = resolveBoard({ bs, boardUrl: own ? (mcp.local || mcp.user).url : null });
  if (!board) return null;
  if (own) return { board, server: asSignedIn(own) };
  if (bs.source !== "file") return { board, server: null };
  const server = originOf(bs.file_server);
  return server ? { board, server: asSignedIn(server) } : null;
}

/** `logbook harness … --json`'s answer as { markdown, stale, fetchedAt }, or null when it isn't one for this board. */
export function cliHarness(text, board) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || v.board !== board || typeof v.markdown !== "string") return null;
  return { markdown: v.markdown, stale: v.stale === true, fetchedAt: typeof v.fetched_at === "string" ? v.fetched_at : "an unknown date" };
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
//
// The export writes the core into CLAUDE.md and AGENTS.md, so a session there
// would get it twice: from the file, and from the loader. The loader leaves its
// own copy out only when everything it can check says that this session reads
// this very text from the file; any doubt it can see prints it, and SKILL.md names
// what it can't see. Twice costs a few words, left out costs the
// team's rules. coreInSession below is the one place that is decided. What a
// file says about itself (a notice, a date, a heading) settles nothing, and the
// gates and the card never come from the file.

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

/** The notice that opens every exported file. Names the board, never a server. */
export function snapshotNotice({ board, date }) {
  return (
    `${SNAPSHOT_MARK} Exported from the \`${board}\` board's Logbook harness on ${date}. ` +
    `It will not update itself: the harness on Logbook stays the source of truth, edits here are ` +
    `never read back, and a change there needs a new export (\`/logbook:harness export\`).\n`
  );
}

const NOTICE_RE = /^> \*\*Harness snapshot\.\*\* Exported from the `([^`\n]+)` board's Logbook harness on (\d{4}-\d{2}-\d{2})\./;

/** The heading the core opens with, as the server writes it. */
export const CORE_HEADING = "# Harness core: ";
/** The heading the export writes after the core in CLAUDE.md / AGENTS.md. */
export const EXPORT_REST_HEADING = "# The rest of this harness";

/**
 * The top of an exported CLAUDE.md / AGENTS.md: the notice, the core, and the
 * heading that ends it. The export writes this and the loader looks for it, so
 * the two can't come to disagree on how a core is written down.
 */
export function exportedTop({ board, date, core }) {
  return [snapshotNotice({ board, date }), core.trimEnd(), "", "---", "", EXPORT_REST_HEADING, ""].join("\n");
}

/** Text as lines, with what an editor or git may change taken out: a byte-order mark, Windows line endings, blanks at a line's end. */
const linesOf = (text) =>
  text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());

/**
 * Does `text` look like an export of this board's core? Line 1 is the export's
 * notice naming `board`, the first line after it that isn't blank is the
 * served core's heading, and the heading the export writes after the core
 * follows. A pointer (the notice, no core), a file that only carries the
 * notice, a notice below line 1, another board's export, a notice naming no
 * board, or no board: null. Else { board, date }, as the notice has them.
 *
 * These are signs, enough to say where a copy is and from when. Whether it is
 * the core is holdsCore's to say.
 */
export function exportedCopy(text, board) {
  if (typeof text !== "string" || typeof board !== "string" || !board) return null;
  const lines = linesOf(text);
  const m = lines[0].match(NOTICE_RE);
  if (!m || m[1].toLowerCase() !== board.toLowerCase()) return null;
  let i = 1;
  while (i < lines.length && lines[i] === "") i++;
  if (i >= lines.length || !lines[i].startsWith(CORE_HEADING)) return null;
  if (!lines.slice(i + 1).some((l) => l === EXPORT_REST_HEADING)) return null;
  return { board: m[1], date: m[2] };
}

/**
 * Does `text` open exactly as the export writes `core` down: its whole notice,
 * then `core`, then the heading after it? `core` is the text Logbook served, or
 * the cached copy of it, uncut. The notice is compared whole too: Claude Code
 * drops an HTML comment from a CLAUDE.md, and one could open on that line.
 */
export function holdsCore(text, board, core) {
  const copy = exportedCopy(text, board);
  if (!copy || typeof core !== "string") return false;
  const want = linesOf(exportedTop({ ...copy, core }));
  const have = linesOf(text);
  // The last of `want` is what follows the heading's newline: nothing of the core.
  return want.slice(0, -1).every((l, i) => l === have[i]);
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Does CLAUDE.md really import AGENTS.md? Only a line that is exactly
 * `@AGENTS.md` or `@./AGENTS.md` (up to three spaces around it; four is code)
 * counts, and only where nothing above it can hold it: outside fenced code
 * (``` and ~~~, an unclosed fence runs to the end) and HTML comments (the same),
 * and with a blank line, the file's start, a heading, a comment or another such
 * import right above. A code span can run over several lines, and an HTML block
 * such as <details> to the next blank line, so a line of text above is doubt;
 * so is all that follows a <pre>, whose end a blank line isn't. Doubt doesn't
 * count: the core then prints.
 */
export function importsAgentsFile(text) {
  if (typeof text !== "string") return false;
  let fence = null;
  let comment = false;
  let clear = true; // nothing that began above can hold the next line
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
      if (/^ {0,3}<(?:pre|script|style|textarea)\b/i.test(line)) return false;
      if (clear && /^ {0,3}@(?:\.\/)?AGENTS\.md {0,3}$/.test(line)) return true;
      if (line === "") clear = true;
      else if (!/^ {0,3}(?:#{1,6}(?: |$)|<!--|@[^\s`<]+$)/.test(line)) clear = false;
    }
    // Walk the line's comment markers to know whether the next line starts inside one.
    let rest = line;
    for (;;) {
      if (comment) {
        const end = rest.indexOf("-->");
        if (end < 0) break;
        comment = false;
        rest = rest.slice(end + 3);
        if (rest.trim() !== "") clear = false;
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

/** Could `part`, one step of a gitignore pattern, name `name`? A `*` is any run of characters, a `?` any one. Walked by hand: a rule full of stars must not hold a session's start up. */
function partNames(part, name) {
  let [p, n, star, from] = [0, 0, -1, 0];
  while (n < name.length) {
    if (part[p] === "*") [star, from] = [p++, n];
    else if (p < part.length && (part[p] === "?" || part[p] === name[n])) [p, n] = [p + 1, n + 1];
    else if (star >= 0) [p, n] = [star + 1, ++from];
    else return false;
  }
  while (part[p] === "*") p++;
  return p === part.length;
}

/**
 * Could this deny rule cover a `Read` of the file at `path` (a real path)? Claude
 * Code doesn't load a CLAUDE.md that one covers. A rule is a tool's name, which
 * may hold a `*`, alone or with a gitignore pattern: anchored in one of four ways,
 * and covering a folder's files with the folder. None of that is worked out: it
 * could, when the pattern's steps are found in this order among the path's own.
 * So `Read(./.env)` and `Read(secrets/**)` don't, and `Read(**\/*.md)` does.
 */
function mayCoverRead(rule, path) {
  const [, tool, inside = ""] = (typeof rule === "string" && /^([^()]+)(?:\((.*)\))?$/s.exec(rule.trim())) || [];
  if (!tool || !partNames(tool, "Read")) return false;
  const pattern = inside.trim().toLowerCase().replaceAll(":", ""); // a Windows drive is /c in a rule
  const steps = pattern.split("/");
  const wanted = steps
    .slice(steps.lastIndexOf("..") + 1)
    .filter((step) => !["", ".", "~", "**"].includes(step))
    .map((step) => (/[[\\]/.test(step) ? "*" : step)); // a [class] or an escape: not worked out either
  let found = 0;
  for (const name of partsOf(path.replaceAll(":", ""))) if (name && found < wanted.length && partNames(wanted[found], name)) found++;
  return found === wanted.length;
}

/**
 * Do these Claude Code settings (a settings.json's text, or null for no file)
 * leave a doubt that the session reads the project's CLAUDE.md at all?
 * `claudeMdExcludes` skips files by pattern, "managed-only" project
 * instructions skip them all, and so does CLAUDE_CODE_DISABLE_CLAUDE_MDS, which
 * a settings file can set too. Which files a pattern skips is not worked out:
 * any is doubt, and so is a file that isn't JSON. A deny rule is doubt when it
 * could cover a `Read` of one of `paths`, the files' real paths.
 */
export function mayLeaveOutAgentFiles(settings, paths = []) {
  if (typeof settings !== "string") return false;
  try {
    const value = JSON.parse(settings);
    if (/"claudeMdExcludes":(?!\[\]|null)|"managed-only"|"CLAUDE_CODE_DISABLE_CLAUDE_MDS"/.test(JSON.stringify(value))) return true;
    return [value?.permissions?.deny].flat().some((rule) => paths.some((path) => mayCoverRead(rule, path)));
  } catch {
    return true;
  }
}

/**
 * The copy of this board's core in the repo's own agent files, or null.
 * Given `{ "CLAUDE.md": text, "AGENTS.md": text }` (null for one that isn't
 * there or can't be read), the session's board and the core as Logbook has it,
 * returns { name, board, date, same }: the file that holds the copy, what its
 * notice says, and whether it is that core (holdsCore).
 *
 * CLAUDE.md must hold the copy itself, or really import AGENTS.md
 * (importsAgentsFile) while AGENTS.md holds it. An AGENTS.md with no CLAUDE.md
 * beside it doesn't count: whether Claude Code reads it then depends on its
 * version and a setting.
 */
export function exportedAgentFile(files = {}, board = null, core = null) {
  const claude = files["CLAUDE.md"];
  const name = exportedCopy(claude, board) ? "CLAUDE.md" : importsAgentsFile(claude) ? "AGENTS.md" : null;
  const copy = name && exportedCopy(files[name], board);
  return copy ? { name, ...copy, same: holdsCore(files[name], board, core) } : null;
}

/** Claude Code skips an agent file over this size, in bytes. */
export const AGENT_FILE_MAX = 4 * 1024 * 1024;

/** Folders whose CLAUDE.md Claude Code doesn't load: a session's scratchpad, and where it works on an artifact. */
const UNREAD_FOLDERS = ["scratchpad", ".artifact-work"];

const partsOf = (path) => (typeof path === "string" ? path.toLowerCase().split(/[\\/]+/) : []);
const isIn = (path, folder) => path === folder || path.startsWith(/[\\/]$/.test(folder) ? folder : folder + (folder.includes("\\") ? "\\" : "/"));

/**
 * Is `path`, a hook's transcript_path, where Claude Code keeps the sessions of the
 * folder `project`: …/projects/<projectDirName>/<id>.jsonl? The transcript moves
 * with the session, into a worktree or by /cd, and not with a `cd` in its shell.
 * Only the path is looked at: at a start the file may not be written yet.
 * Many folders share a name, so a yes counts only beside the check of `cwd`.
 */
function isTranscriptOf(path, project) {
  if (typeof path !== "string" || !/^(?:[a-z]:)?[\\/]/i.test(path)) return false;
  const [projects, folder, file = ""] = path.split(/[\\/]/).slice(-3);
  return projects === "projects" && folder === projectDirName(project) && file.endsWith(".jsonl");
}

/**
 * Does everything that can be checked say that this session reads `core`, this
 * very text, from the project's own files, so that the loader may leave it out?
 * Every check goes through here, and any doubt answers no (the owner's decision,
 * LOG-250: twice is the safe side, a session with no rules is the failure).
 * SKILL.md names what can't be seen from here.
 *
 * Given
 *   board, core  the session's board, and the core as Logbook (or the cache) has it, uncut
 *   files        { "CLAUDE.md", "AGENTS.md" }: each { text, size, link, path } (`link` when it
 *                is one, `path` its real path), or null
 *   input        the SessionStart hook's input; null when it wasn't one (a run by hand)
 *   folders      real paths: `project` (where `files` are) and `cwd` (the input's), and the top
 *                folder of the checkout each is in (`projectTop`, `cwdTop`; null for none).
 *                `lost`: the project is in a linked checkout whose main one wasn't found
 *   settings     the text of every settings file the session may use
 *   env          the environment
 * returns { sure, because, copy }: why, in a few words for the debug line, and
 * exportedAgentFile's copy when there is something to say of it (it is the core,
 * or the session reads another text there).
 */
export function coreInSession({ board = null, core = null, files = {}, input = null, folders = {}, settings = [], env = {} } = {}) {
  const print = (because, copy = null) => ({ sure: false, because, copy });
  const claude = files["CLAUDE.md"];
  const copy = exportedAgentFile({ "CLAUDE.md": claude && claude.text, "AGENTS.md": files["AGENTS.md"] && files["AGENTS.md"].text }, board, core);
  if (!copy) return print("no copy in a file sessions read here");

  // Which folder's files this session reads: those of the folder it is in now,
  // and above. It may have moved since it started (into a worktree, or by /cd).
  // `cwd` is where its shell is, which a `cd` can bring back here while the session
  // stays there; its transcript is kept by the folder it is in. Both must say here.
  const { project, cwd, projectTop = null, cwdTop = null } = folders;
  if (!input) return print("not a session's start, so which folder's files are read isn't known");
  if (!project || !cwd) return print("the session's folder isn't known");
  if (cwdTop !== projectTop || !isIn(cwd, project)) return print("the session is in another checkout, or out of the project's folder");
  if (/[\\/]\.claude[\\/]worktrees[\\/]/.test(cwd.slice(project.length))) return print("the session is in a worktree inside the project");
  if (env.CLAUDE_CODE_PROJECT_DIR_NAME) return print("the environment names the transcripts' folder, so it doesn't say where the session is");
  if (!isTranscriptOf(input.transcript_path, project)) return print("the session's transcript isn't kept under this folder's name");
  // A file that is not simply there is read only from the folder it is in.
  const imported = copy.name !== "CLAUDE.md";
  if ((imported || claude.link) && cwd !== project) return print("a linked or imported file, and the session is in a folder below it");
  if (imported && claude.link) return print("the import is in a linked file, so where it leads isn't sure");

  // Whether it reads them at all.
  if ([...partsOf(cwd), ...partsOf(input.cwd)].some((part) => UNREAD_FOLDERS.includes(part))) return print("a folder whose CLAUDE.md isn't loaded");
  if (env.CLAUDE_CODE_DISABLE_CLAUDE_MDS) return print("CLAUDE.md is turned off in the environment");
  if (folders.lost) return print("where this checkout's local settings are isn't known");
  const paths = ["CLAUDE.md", copy.name].flatMap((name) => [`${project}/${name}`, files[name].path]).filter(Boolean);
  if (settings.some((text) => mayLeaveOutAgentFiles(text, paths))) return print("a setting may leave CLAUDE.md out");
  if ([claude, files[copy.name]].some((f) => !(f.size <= AGENT_FILE_MAX))) return print("a file over the size that is read");

  // Whether what it reads is this text.
  if (!copy.same) return print("another text", copy);
  if (core.includes("<!--")) return print("the core has an HTML comment, which is dropped from a CLAUDE.md");
  return { sure: true, because: "the same text", copy };
}

/**
 * What to print for the core, given coreInSession's answer. `out` is decide's
 * answer, `old` is { fetchedAt, failure } when the core is the cached one because
 * Logbook gave none. Sure: one line in place of the core. Another text in the
 * file the session reads: one line, then the core. Any other doubt: the core as
 * it prints without a copy.
 */
export function besideCopy(out, { sure = false, copy = null } = {}, old = null) {
  if (!copy || !out.print) return out;
  const { name, board, date } = copy;
  const print = sure
    ? `> **Harness core not loaded twice.** This repo's ${name}, exported on ${date}, holds the \`${board}\` board's core exactly as ` +
      (old ? `the cached copy from ${formatDate(old.fetchedAt)} has it (stale: ${failureReason(old.failure)}, so these rules may be out of date)` : "Logbook has it now") +
      "; follow it there. Each stage's rules still load from Logbook.\n"
    : `> **Exported copy differs.** The core in this repo's ${name}, exported on ${date}, is not the same as the ${old ? "cached" : "live"} one below; follow the one below.\n\n${out.print}`;
  return { ...out, print };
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

// ---------------------------------------------------------------------------
// What the harness should learn (logbook LOG-223)
//
// The arguments for `propose_harness_change`, as far as they can be worked out
// without judgement: which kind of failure review sent back twice, with the
// evidence, and what to say about a rule that contradicts something. The words
// of a new or edited rule are the agent's. With no harness, all of it is empty.

/** What the tool takes (logbook lib/harness/rules.ts). */
const EVIDENCE_MIN = 2;
const EVIDENCE_MAX = 10;
const QUOTE_MAX = 1_000;
const SESSION_QUOTE_MAX = 300;

const oneLine = (s, max) => {
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + "…";
};

/** The entries a harness file holds, as number → version, from their cite lines. */
export function entryVersions(markdown) {
  const out = new Map();
  if (typeof markdown !== "string") return out;
  for (const m of markdown.matchAll(/^\*[a-z]+ #(\d+) · v(\d+)/gm)) out.set(Number(m[1]), Number(m[2]));
  return out;
}

// Who may write to the repo, as GitHub labels a comment's author. Anyone can
// comment on a public pull request; only these can send work back.
const REVIEWERS = ["OWNER", "MEMBER", "COLLABORATOR"];
// The heading logbook:review posts; an older or hand-written one ("## Review: …") is not read.
const REVIEW_RE = /^## Review — (.*) — round (\d+)\s*$/;
const REF_RE = /[A-Z][A-Z0-9]*-\d+/;
// A tag ends a line of the finding, in backticks or not, with a full stop or
// not. Of two rules it names, the first is the one.
const TAG_RE = /`?\[kind:\s*([a-z0-9][a-z0-9-]*)(?:\s*[·,;|]\s*rules?\s*#(\d+)(?:\s*(?:,|and)\s*#\d+)*)?\s*\]`?[.,;]?[ \t]*$/gim;

/** A review's log and round, from its heading; null when the comment isn't one. */
function reviewHeading(body) {
  for (const line of body.split("\n")) {
    if (!line.startsWith("## Review — ")) continue;
    const m = line.slice(0, 300).match(REVIEW_RE);
    const ref = m && m[1].match(REF_RE);
    if (ref) return { ref: ref[0], round: Number(m[2]) };
  }
  return null;
}

/** The findings under Must fix: each top-level bullet or number, with every line that belongs to it. */
function mustFix(body) {
  const section = body.split(/^### /m).find((s) => s.startsWith("Must fix")) || "";
  const out = [];
  for (const line of section.split("\n").slice(1)) {
    if (/^(?:[-*]|\d{1,3}[.)]) /.test(line)) out.push(line.slice(line.indexOf(" ") + 1));
    else if (out.length) out[out.length - 1] += `\n${line}`;
  }
  return out;
}

/**
 * The Must fix findings of every review that sent work back, from pull requests
 * as `gh pr … --json number,comments` gives them: [{ ref, pr, round, failure,
 * rule, quote }], in the order given. `failure` is null with no readable tag.
 */
function sentBack(prs) {
  const out = [];
  for (const pr of prs || []) {
    for (const c of pr.comments || []) {
      // The author first: nothing an outsider wrote is read at all.
      if (!REVIEWERS.includes(c.authorAssociation) || typeof c.body !== "string") continue;
      const body = c.body.replace(/\r\n/g, "\n");
      const head = reviewHeading(body);
      if (!head || !body.includes("**Verdict: CHANGES REQUESTED**")) continue;
      for (const finding of mustFix(body)) {
        const tag = [...finding.matchAll(TAG_RE)].at(-1);
        out.push({
          ref: head.ref,
          pr: pr.number,
          round: head.round,
          failure: tag ? tag[1].toLowerCase() : null,
          rule: tag && tag[2] ? Number(tag[2]) : null,
          quote: oneLine(finding.replace(TAG_RE, ""), QUOTE_MAX),
        });
      }
    }
  }
  return out;
}

/** The tagged findings. One with no `[kind: …]` tag has no kind, so it is no repeat of anything. */
export function reviewFindings(prs) {
  return sentBack(prs).filter((f) => f.failure);
}

/**
 * How many findings of a pull request's latest send-back have no tag that can be
 * read, as { round, untagged, of }; null when every one has, or there is none.
 */
export function untaggedFindings(pr) {
  const all = sentBack([pr]);
  const round = Math.max(...all.map((f) => f.round));
  const latest = all.filter((f) => f.round === round);
  const untagged = latest.filter((f) => !f.failure).length;
  return untagged ? { round, untagged, of: latest.length } : null;
}

/** The kinds in use, the most used first, so a reviewer reuses one instead of making up another. */
export function kindsInUse(findings) {
  const n = new Map();
  for (const f of findings) n.set(f.failure, (n.get(f.failure) || 0) + 1);
  return [...n].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([k]) => k);
}

/** The rule most of these findings name, the last named on a tie; null when none names one. */
function ruleOf(findings) {
  const n = new Map();
  let best = null;
  for (const { rule } of findings) {
    if (!rule) continue;
    n.set(rule, (n.get(rule) || 0) + 1);
    if (best === null || n.get(rule) >= n.get(best)) best = rule;
  }
  return best;
}

/**
 * The kinds of failure sent back at least twice, each as one candidate citing
 * every send-back: an edit of the rule its findings name (it was not enough),
 * else an add. Two findings of one kind in one round are one send-back, and
 * two kinds that name one broad rule are two kinds. `pr`, when given, keeps
 * only repeats that pull request is part of.
 */
export function repeatedFailures({ findings, harness, pr = null }) {
  const versions = entryVersions(harness);
  if (!versions.size) return [];
  const out = [];
  for (const failure of new Set(findings.map((f) => f.failure))) {
    const all = findings.filter((f) => f.failure === failure);
    const sent = all.filter((f, i) => i === all.findIndex((g) => g.pr === f.pr && g.round === f.round));
    if (sent.length < EVIDENCE_MIN || (pr !== null && !sent.some((f) => f.pr === pr))) continue;
    const rule = ruleOf(all);
    out.push({
      ...(rule ? { action: "edit", number: rule } : { action: "add" }),
      ...(versions.has(rule) ? { expected_version: versions.get(rule) } : {}),
      failure,
      evidence: sent.slice(-EVIDENCE_MAX).map((f) => ({
        kind: "review",
        ref: f.ref,
        quote: oneLine(`Round ${f.round} of PR #${f.pr}: ${f.quote}`, QUOTE_MAX),
      })),
    });
  }
  return out;
}

/**
 * The proposal for a rule that contradicts another rule, or the code: an edit
 * when `body` gives its new words, else a retirement. `rule` is { number,
 * quote }, the one to change; `against` is { where, quote }, where being
 * "rule #14" or "path/to/file:42". Null when no harness is loaded; throws when
 * a side is missing, so a contradiction is never dropped in silence.
 */
export function conflictProposal({ harness, rule, against, body = null }) {
  const versions = entryVersions(harness);
  if (!versions.size) return null;
  const has = (s) => typeof s === "string" && s.trim() !== "";
  if (!rule || !Number.isSafeInteger(rule.number) || rule.number < 1 || !has(rule.quote))
    throw new Error('a conflict needs "rule": {"number", "quote"}');
  if (!against || !has(against.where) || !has(against.quote)) throw new Error('a conflict needs "against": {"where", "quote"}');
  const where = oneLine(against.where, 200);
  return {
    action: has(body) ? "edit" : "retire",
    number: rule.number,
    ...(versions.has(rule.number) ? { expected_version: versions.get(rule.number) } : {}),
    ...(has(body) ? { body } : {}),
    reason: `Rule #${rule.number} contradicts ${where}.`,
    evidence: [
      { kind: "session", quote: oneLine(`Rule #${rule.number}: ${rule.quote}`, SESSION_QUOTE_MAX) },
      { kind: "session", quote: oneLine(`${where}: ${against.quote}`, SESSION_QUOTE_MAX) },
    ],
  };
}
