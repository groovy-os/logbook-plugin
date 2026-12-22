// What a session is told about itself, and what is remembered of it, as pure
// functions: no disk, no network, no clock, no environment.
//
// A session starts not knowing whether it has a log. Its claim is what opens
// the log's run and ties the work to it, so an agent that never claims leaves
// no record at all. Two hooks fix that (session-hook.mjs, harness-load.mjs):
// one notices each claim as it is made, and the session-start one prints a
// short card, at every start and after every compaction, saying which board
// this is, which id to claim with, which logs it has, and what to do first.
//
// What is remembered is a list of small events, one JSON object a line, in the
// session's own file (session-store.mjs). An event holds a kind, a log's ref, a
// board slug, a role and a time. Never a prompt, a file's contents, a title or
// a session id. A line that isn't one of these is skipped, so an older or a
// newer plugin can read the same file.

/** A log's ref as Logbook writes it: `LOG-12`. */
const REF_RE = /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,7}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** What the Logbook tools take as a session id (run-session.md). */
const SESSION_MAX = 200;
/** The most logs a card names; the rest are counted. */
export const CARD_LOGS_MAX = 12;
/** A session's file is removed this long after its last event. */
export const KEEP_DAYS = 30;

/** Joining a run in one of these roles is not working on the log. */
const WATCHING = new Set(["reviewer", "observer"]);

export const isRef = (v) => typeof v === "string" && REF_RE.test(v);
const slug = (v) => (typeof v === "string" && SLUG_RE.test(v) ? v : null);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function parseObject(text) {
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** A hook's input as Claude Code sends it, or null. */
export function parseHookInput(text) {
  const v = typeof text === "string" ? parseObject(text) : null;
  return v && typeof v.hook_event_name === "string" ? v : null;
}

/**
 * The session's own id, in the order run-session.md gives: LOGBOOK_SESSION_ID
 * (Flight Deck sets it, and it stays the same through /clear), else the id the
 * hook was given, which inside a subagent is its parent's. Null when neither
 * is one the Logbook tools would take.
 */
export function sessionId({ env = {}, input = null }) {
  for (const v of [env.LOGBOOK_SESSION_ID, input && input.session_id]) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    // (the card shows it inside quotes, inside a code span)
    if (id && id.length <= SESSION_MAX && !/[\u0000-\u001f\u007f`"\\]/.test(id)) return id;
  }
  return null;
}

/**
 * The logs a terminal was started for (Flight Deck's start contract):
 * LOGBOOK_ITEM, or LOGBOOK_ITEMS with commas between. Not a claim.
 */
export function startedFor(env = {}) {
  const refs = [env.LOGBOOK_ITEM, ...String(env.LOGBOOK_ITEMS ?? "").split(",")].map((r) => String(r ?? "").trim()).filter(isRef);
  return [...new Set(refs)];
}

// ---------------------------------------------------------------------------
// Noticing a claim

/** The text blocks of a tool's reply, whichever shape it came in. */
function replyTexts(response) {
  const blocks = Array.isArray(response) ? response : isObject(response) && Array.isArray(response.content) ? response.content : [response];
  return blocks.map((b) => (typeof b === "string" ? b : isObject(b) && typeof b.text === "string" ? b.text : null)).filter((t) => t !== null);
}

/** The board the reply says it acted on: `Board: logbook — "Logbook".` */
function replyBoard(texts) {
  for (const t of texts) {
    const m = /^Board: ([a-z0-9][a-z0-9-]{0,63}) /.exec(t);
    if (m) return m[1];
  }
  return null;
}

/** A Logbook MCP tool's own name (`mcp__logbook__pull_item` → `pull_item`), or null for any other tool. */
export function logbookTool(name) {
  const m = /^mcp__(.*logbook.*)__([a-z_]+)$/i.exec(typeof name === "string" ? name : "");
  return m ? m[2] : null;
}

const claimEvent = (ref, board, role = null) => ({ kind: "claim", ref, ...(board ? { board } : {}), ...(role ? { role } : {}) });

/**
 * The claims a finished tool call made: [] for every other call, and for a
 * claim Logbook refused. Read from the reply, not from what was asked for:
 *   pull_item / pull_items with claim: true
 *   report_run, which joins a log's run without claiming it (a lead does).
 *     Joining to review or observe is remembered as that: a role stays until
 *     another is named, so that session's later reports, which may name none,
 *     are not work on the log either (readEvents)
 *   `logbook claim LOG-12` in a shell, and `logbook call pull_item …`
 */
export function claimsIn(input) {
  if (!isObject(input) || input.hook_event_name !== "PostToolUse" || !isObject(input.tool_input)) return [];
  if (input.tool_name === "Bash") return claimsInShell(input);
  const tool = logbookTool(input.tool_name);
  if (tool !== "pull_item" && tool !== "pull_items" && tool !== "report_run") return [];
  const asked = input.tool_input;
  const texts = replyTexts(input.tool_response);
  const reply = texts.map(parseObject).find(Boolean);
  if (!reply || reply.error) return [];
  const board = slug(asked.board) ?? replyBoard(texts);

  if (tool === "report_run") {
    if (!isRef(reply.ref) || !isObject(reply.run) || reply.run.status !== "open") return [];
    // A role is on the run, so watching one of its logs is watching them all.
    const watching = WATCHING.has(asked.role);
    const logs = Array.isArray(reply.logs) && (!asked.role || watching) ? reply.logs.filter(isRef) : [reply.ref];
    if (watching) return logs.map((ref) => ({ kind: "watching", ref, ...(board ? { board } : {}) }));
    return logs.map((ref) => claimEvent(ref, board, asked.role === "lead" || asked.role === "contributor" ? asked.role : "unnamed"));
  }
  if (asked.claim !== true) return [];
  const taken = tool === "pull_item" ? (reply.claimed === true ? [reply] : []) : reply.claimed ? (Array.isArray(reply.items) ? reply.items : []) : [];
  return taken.filter((i) => isObject(i) && isRef(i.ref) && i.archived !== true).map((i) => claimEvent(i.ref, board));
}

function claimsInShell(input) {
  const command = typeof input.tool_input.command === "string" ? input.tool_input.command : "";
  if (!/\blogbook\s+(claim|call)\b/.test(command)) return [];
  const out = isObject(input.tool_response) && typeof input.tool_response.stdout === "string" ? input.tool_response.stdout : "";
  const named = /--board[= ]+["']?([a-z0-9][a-z0-9-]{0,63})\b/.exec(command);
  const board = named ? named[1] : null;
  const refs = new Set();
  // What `logbook claim` prints when it took the log, and only then.
  for (const m of out.matchAll(/^Claimed ([A-Z][A-Z0-9]{0,9}-[0-9]{1,7}):/gm)) refs.add(m[1]);
  // `--json`, and `call pull_item`: pull_item's own reply.
  if (/\bclaim\b/.test(command)) {
    const reply = parseObject(out.trim());
    const texts = reply ? replyTexts(reply) : [];
    for (const r of [reply, ...texts.map(parseObject)]) if (isObject(r) && r.claimed === true && isRef(r.ref) && r.archived !== true) refs.add(r.ref);
  }
  return [...refs].map((ref) => claimEvent(ref, board));
}

// ---------------------------------------------------------------------------
// What is remembered

/** One event as a line of the session's file. `at` is an ISO time. */
export const eventLine = (event, at) => `${JSON.stringify({ v: 1, ...event, at })}\n`;

/**
 * The session's file as { logs: [{ ref, board }] }, the first claimed first,
 * each log once. Lines that can't be read are skipped.
 */
export function readEvents(text) {
  const logs = new Map();
  const watching = new Set();
  for (const line of String(text ?? "").split("\n")) {
    const e = line.trim() ? parseObject(line) : null;
    if (!e || e.v !== 1) continue;
    if (!isRef(e.ref)) continue;
    const board = slug(e.board);
    const key = `${board ?? ""}/${e.ref}`;
    if (e.kind === "watching") watching.add(key);
    else if (e.kind === "claim" && !(e.role === "unnamed" && watching.has(key))) {
      watching.delete(key);
      if (!logs.has(key)) logs.set(key, { ref: e.ref, board });
    }
  }
  return { logs: [...logs.values()] };
}

// ---------------------------------------------------------------------------
// The card

/** `LOG-12, LOG-13 (board other)`: the board only where it isn't this one. */
function nameLogs(logs, board) {
  const shown = logs.slice(0, CARD_LOGS_MAX).map((l) => (l.board && l.board !== board ? `${l.ref} (board \`${l.board}\`)` : l.ref));
  const more = logs.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/**
 * The card printed at a session's start. Inputs:
 *   board    the board's slug
 *   session  sessionId's answer (null: the claim goes without one)
 *   logs     readEvents' logs
 *   started  startedFor's answer
 */
export function startCard({ board, session = null, logs = [], started = [] }) {
  const claim = (ref) => `\`pull_item(query: "${ref}", claim: true, board: "${board}"${session ? `, session: "${session}"` : ""})\``;
  const waiting = started.filter((ref) => !logs.some((l) => l.ref === ref && (!l.board || l.board === board)));
  const lines = ["# This session", "", `- **Board:** \`${board}\``];
  lines.push(session ? `- **Session id:** \`${session}\`. Send it as \`session\` whenever you claim, read or report on a log, and write it nowhere else.` : "- **Session id:** none found. Leave `session` out; never make one up.");
  lines.push(`- **Logs claimed here:** ${logs.length ? nameLogs(logs, board) : "none"}`);
  if (waiting.length) lines.push(`- **Started for:** ${nameLogs(waiting.map((ref) => ({ ref, board })), board)}`);
  lines.push("");
  if (logs.length) {
    lines.push(
      "**Next:** carry on with the logs above. Read them again with `pull_item` if their specs are no longer in view, and keep reporting with `report_run`. " +
        "Work that isn't in one of them needs its own log, claimed, before any code changes.",
    );
  } else if (waiting.length) {
    lines.push(`**Next:** claim it before you change any code: ${claim(waiting[0])}. The claim opens the run the person follows.`);
  } else {
    lines.push(
      "**Next, before you change any code:** this session has no log, and finding none on the board is not leave to start without one. " +
        "Search the board, closed logs too. When nothing covers the work, draft the log and show it to the person (`logbook:add`), and file it when they say yes. " +
        `Then claim it: ${claim("LOG-…")}. The claim opens the run and is what the person sees beside the session. ` +
        "Answering questions, reading and planning need no log.",
    );
  }
  return `${lines.join("\n")}\n`;
}
