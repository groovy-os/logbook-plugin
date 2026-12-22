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
// On a board that asks for it, a third stops a session that has no log from
// changing code (**The gate**, below).
//
// What is remembered is a list of small events, one JSON object a line, in the
// session's own file (session-store.mjs). An event holds a kind, a log's ref, a
// board slug, a role, a gate's name, a yes or no, and a time. Never a prompt, a
// command, a file's name or contents, a title or a session id. A line that
// isn't one of these is skipped, so an older or a newer plugin can read the
// same file.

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

/** The gates this version knows, as an always-on rule names them. */
export const GATES = ["log-first"];

const keyOf = (board, ref) => `${board ?? ""}/${ref}`;

/**
 * The session's file, read in order:
 *   logs       [{ ref, board, closed }], the first claimed first, each once
 *   board      the board the session started on, once a gate was read there
 *   gates      the gates its harness asked for at the last start
 *   lifted     the person said no log is needed
 *   checkedAt  when Logbook was last asked which logs are closed (ms), or 0
 *   isClosed   (ref, board) → whether that log was last seen closed
 * Lines that can't be read are skipped.
 */
export function readEvents(text) {
  const logs = new Map();
  const closed = new Set();
  const watching = new Set();
  const state = { logs: [], board: null, gates: [], lifted: false, checkedAt: 0 };
  for (const line of String(text ?? "").split("\n")) {
    const e = line.trim() ? parseObject(line) : null;
    if (!e || e.v !== 1) continue;
    const board = slug(e.board);
    if (e.kind === "watching" && isRef(e.ref)) {
      watching.add(keyOf(board, e.ref));
    } else if (e.kind === "claim" && isRef(e.ref)) {
      const key = keyOf(board, e.ref);
      if (e.role === "unnamed" && watching.has(key)) continue;
      watching.delete(key);
      if (!logs.has(key)) logs.set(key, { ref: e.ref, board });
      closed.delete(key); // claimed again: open again
    } else if (e.kind === "status" && isRef(e.ref)) {
      if (e.closed === true) closed.add(keyOf(board, e.ref));
      else closed.delete(keyOf(board, e.ref));
    } else if (e.kind === "gate" && Array.isArray(e.on)) {
      state.board = board;
      state.gates = GATES.filter((g) => e.on.includes(g));
    } else if (e.kind === "lifted") {
      state.lifted = true;
    } else if (e.kind === "checked") {
      state.checkedAt = Date.parse(e.at) || 0;
    }
  }
  const isClosed = (ref, board) => closed.has(keyOf(board ?? null, ref));
  return { ...state, logs: [...logs.values()].map((l) => ({ ...l, closed: isClosed(l.ref, l.board) })), isClosed };
}

// ---------------------------------------------------------------------------
// The gate: no code changes until the session has a log
//
// Off unless the board's always-on core has a rule with the line
// `Gate: log-first`. The core reaches every session, so approving that rule
// switches the gate on and retiring it switches it off. It catches an agent
// that forgot; it is no security boundary (an agent with a shell can write the
// session's file, or change code with a command, which is caught at commit).
// Everything unknown lets the change through.

/** How often, at most, Logbook is asked which of the session's logs are closed. */
export const CHECK_EVERY_MS = 3 * 60_000;

/** The gates an always-on core's rules ask for. A doc that mentions one asks for nothing. */
export function gatesIn(markdown) {
  const on = new Set();
  let kind = null;
  for (const line of String(markdown ?? "").split("\n")) {
    const meta = /^\*(rule|doc|skill) #\d+ /.exec(line);
    if (meta) kind = meta[1];
    const gate = kind === "rule" ? /^\s*(?:[-*]\s+)?`?Gate:\s*([a-z][a-z, -]*?)\s*`?\s*$/i.exec(line) : null;
    if (gate) for (const g of gate[1].toLowerCase().split(",")) on.add(g.trim());
  }
  return GATES.filter((g) => on.has(g));
}

/** Every log the session has, claimed or started for: [{ ref, board, closed }]. */
export function sessionLogs(state, started = []) {
  const all = [...state.logs];
  for (const ref of started) if (!all.some((l) => l.ref === ref && (!l.board || l.board === state.board))) all.push({ ref, board: state.board, closed: state.isClosed(ref, state.board) });
  return all;
}

/** Whether a change to code is held back now. */
export const gateShut = (state, started = []) => state.gates.includes("log-first") && !state.lifted && !sessionLogs(state, started).some((l) => !l.closed);

/** Whether to ask Logbook, now, which of the session's logs are closed. */
export const checkDue = (state, started, now) =>
  state.gates.includes("log-first") && !state.lifted && sessionLogs(state, started).some((l) => !l.closed) && now - state.checkedAt >= CHECK_EVERY_MS;

// How a turn nobody typed begins: a subagent reporting back, another session.
const NOT_TYPED = /^(?:\[SYSTEM NOTIFICATION|Another Claude session sent|The coordinator sent|<(?:task-notification|agent-message|teammate-message|cross-session-message|system-reminder)\b)/i;

/**
 * What the person typed, of a prompt: "" for a turn Claude Code started
 * itself, and without what they pasted, which someone else may have written.
 */
export function typedWords(prompt) {
  let text = typeof prompt === "string" ? prompt.trim() : "";
  if (NOT_TYPED.test(text)) return "";
  text = text.replace(/<pasted_content id="([^"]*)">[\s\S]*?<\/pasted_content id="\1">/g, "\n");
  const open = text.search(/<pasted_content\b/);
  if (open >= 0) text = text.slice(0, open);
  return text.replace(/<([a-z][a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "\n");
}

/** Whether a prompt lifts the gate: a typed line that starts "no log needed", and isn't asking. */
export const saysNoLog = (prompt) => /^[ \t]*no log needed\b(?!\s*\?)/im.test(typedWords(prompt));

// ---- finding a commit in a shell command

/** Commands that run the command after them, with the options of theirs that take a value. */
const WRAPPERS = { env: ["-u", "-C", "-S"], command: [], exec: ["-a"], nice: ["-n"], nohup: [], time: [], sudo: ["-u", "-g"], xargs: ["-I", "-n", "-P", "-L"], if: [], then: [], else: [], do: [], while: [], "!": [], "{": [] };
/** git's own options that take a value in the next word. */
const GIT_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env"]);

/**
 * A shell command as its simple commands, each a list of words with the quotes
 * taken off. Good enough to tell a command from text about one: quoted text is
 * one word, and a heredoc's body is not a command. Not a shell.
 */
export function simpleCommands(command) {
  const out = [];
  let words = [];
  let word = null;
  const heredocs = [];
  const text = String(command ?? "");
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (text[i + 1] !== "\n") word = (word ?? "") + (text[i + 1] ?? "");
      i++;
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      word = (word ?? "") + text.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? text.length : end;
    } else if (c === '"') {
      word ??= "";
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
        // A command inside a quoted "$(…)" still runs.
        else if (text[i] === "$" && text[i + 1] === "(") {
          let depth = 0;
          const from = i + 2;
          for (i++; i < text.length; i++) {
            if (text[i] === "(") depth++;
            else if (text[i] === ")" && --depth === 0) break;
          }
          out.push(...simpleCommands(text.slice(from, i)));
          continue;
        }
        word += text[i] ?? "";
      }
    } else if (c === "#" && word === null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<") {
      const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(text.slice(i));
      if (m) {
        heredocs.push({ tabs: m[1] === "-", end: m[2] ?? m[3] ?? m[4] });
        endWord();
        i += m[0].length - 1;
      }
    } else if (c === "\n") {
      endCommand();
      while (heredocs.length) {
        const h = heredocs.shift();
        for (;;) {
          const eol = text.indexOf("\n", i + 1);
          const line = text.slice(i + 1, eol < 0 ? undefined : eol);
          i = eol < 0 ? text.length : eol;
          if (eol < 0 || (h.tabs ? line.replace(/^\t+/, "") : line) === h.end) break;
        }
      }
    } else if (/[;&|()`]/.test(c)) {
      endCommand();
    } else if (c === "$" && text[i + 1] === "(") {
      endCommand();
      i++;
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? "") + c;
    }
  }
  endCommand();
  return out;
}

/** Whether a shell command makes a git commit. */
export function commits(command) {
  if (!/\bcommit\b/.test(String(command ?? ""))) return false;
  return simpleCommands(command).some((words) => {
    let i = 0;
    for (;;) {
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      const takes = Object.hasOwn(WRAPPERS, words[i] ?? "") ? WRAPPERS[words[i]] : null;
      if (!takes) break;
      for (i++; i < words.length && words[i].startsWith("-"); i++) if (takes.includes(words[i])) i++;
    }
    if (!/(^|\/)git$/.test(words[i] ?? "")) return false;
    for (i++; i < words.length && words[i].startsWith("-"); i++) if (GIT_VALUE.has(words[i])) i++;
    return words[i] === "commit" && !words.slice(i + 1).some((w) => w === "--dry-run" || w === "--help" || w === "-h");
  });
}

/**
 * What a tool call about to run would do, as far as the gate cares:
 *   { change: "file", path }   writes that file
 *   { change: "commit" }       makes a git commit
 *   { change: "words" }        has the agent's own words, "no log needed" among
 *                              them, come back later as if they were typed
 * or null for everything else, which is never held back.
 */
export function changeIn(input) {
  if (!isObject(input) || input.hook_event_name !== "PreToolUse" || !isObject(input.tool_input)) return null;
  const asked = input.tool_input;
  switch (input.tool_name) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit": {
      const path = asked.file_path ?? asked.notebook_path;
      return typeof path === "string" && path ? { change: "file", path } : null;
    }
    case "Bash":
      return commits(asked.command) ? { change: "commit" } : null;
    case "ScheduleWakeup":
    case "CronCreate":
      return saysNoLog(asked.prompt) ? { change: "words" } : null;
    default:
      return null;
  }
}

const claimCall = (ref, board, session) => `\`pull_item(query: "${ref}", claim: true, board: "${board}"${session ? `, session: "${session}"` : ""})\``;

/** What the agent is told when a change is held back. */
export function refusal({ change, board, session, logs = [], subagent = false }) {
  if (change === "words") return 'Only the person can say "no log needed", in a message they type. This was not scheduled: take those words out of the prompt.';
  const why = logs.length ? `every log this session has is closed (${nameLogs(logs, board)}), and new work needs its own` : "this session has not claimed a log";
  const what = change === "commit" ? "This command was not run, no part of it, because it makes a git commit" : "This file was not changed";
  const next = subagent
    ? "Stop, and tell whoever started you that the log has to be claimed first; don't claim one they didn't give you."
    : `Find the log that covers this work, or draft one, show it to the person and file it when they say yes (\`logbook:add\`). Then claim it, ${claimCall("LOG-…", board, session)}, and make the change again. If you did claim one before, claim it again: it changes nothing.`;
  return `${what}: ${why}, and the board \`${board}\` works log first. ${next} Don't make the change another way. If the person wants it with no log, they can say so by starting a line of a message with: no log needed`;
}

// ---------------------------------------------------------------------------
// The card

/** `LOG-12, LOG-13 (board other), LOG-14 (closed)`: the board only where it isn't this one. */
function nameLogs(logs, board) {
  const shown = logs.slice(0, CARD_LOGS_MAX).map((l) => {
    const notes = [...(l.board && l.board !== board ? [`board \`${l.board}\``] : []), ...(l.closed ? ["closed"] : [])];
    return notes.length ? `${l.ref} (${notes.join(", ")})` : l.ref;
  });
  const more = logs.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/**
 * The card printed at a session's start. Inputs:
 *   board    the board's slug
 *   session  sessionId's answer (null: the claim goes without one)
 *   logs     readEvents' logs
 *   started  startedFor's answer
 *   gated    this board holds changes back until there is a log
 *   lifted   the person said this session needs none
 */
export function startCard({ board, session = null, logs = [], started = [], gated = false, lifted = false }) {
  const waiting = started.filter((ref) => !logs.some((l) => l.ref === ref && (!l.board || l.board === board)));
  const open = logs.filter((l) => !l.closed);
  const lines = ["# This session", "", `- **Board:** \`${board}\``];
  lines.push(session ? `- **Session id:** \`${session}\`. Send it as \`session\` whenever you claim, read or report on a log, and write it nowhere else.` : "- **Session id:** none found. Leave `session` out; never make one up.");
  lines.push(`- **Logs claimed here:** ${logs.length ? nameLogs(logs, board) : "none"}`);
  if (waiting.length) lines.push(`- **Started for:** ${nameLogs(waiting.map((ref) => ({ ref, board })), board)}`);
  if (gated && lifted) lines.push("- **Log first:** the person said this session needs no log, so nothing is held back.");
  else if (gated) lines.push("- **Log first:** on this board, file edits in a git repository and commits are refused while the session has no open log.");
  lines.push("");
  if (open.length) {
    lines.push(
      "**Next:** carry on with the logs above. Read them again with `pull_item` if their specs are no longer in view, and keep reporting with `report_run`. " +
        "Work that isn't in one of them needs its own log, claimed, before any code changes.",
    );
  } else if (waiting.length) {
    lines.push(`**Next:** claim it before you change any code: ${claimCall(waiting[0], board, session)}. The claim opens the run the person follows.`);
  } else if (gated && lifted) {
    lines.push("**Next:** carry on with what the person asked for.");
  } else {
    lines.push(
      `**Next, before you change any code:** ${logs.length ? "every log above is closed, so new work needs its own" : "this session has no log, and finding none on the board is not leave to start without one"}. ` +
        "Search the board, closed logs too. When nothing covers the work, draft the log and show it to the person (`logbook:add`), and file it when they say yes. " +
        `Then claim it: ${claimCall("LOG-…", board, session)}. The claim opens the run and is what the person sees beside the session. ` +
        "Answering questions, reading and planning need no log.",
    );
  }
  return `${lines.join("\n")}\n`;
}
