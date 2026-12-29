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
// changing code (**The gate**, below), and a fourth asks once, when its pull
// request is open, what the work showed (**The closing check**).
//
// What is remembered is a list of small events, one JSON object a line, in the
// session's own file (session-store.mjs). An event holds a kind, a log's ref, a
// board slug, a role, a gate's name, a yes or no, and a time. Never a prompt, a
// command, a file's contents, a title or a session id. A line that isn't one
// of these is skipped, so an older or a newer plugin can read the same file.
// (The delivery and reporting hooks keep their own kinds in it too:
// deliver-rules.mjs and report-rules.mjs say which; among them, a changed
// file's path inside its repository.)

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

/** The line that opens the messages Logbook puts in front of a reply: `logbook ───`. */
const MESSAGES_OPEN = /^`logbook ─+`\s*$/;
/** The line that closes them, never indented: `───`. Every line of a message is indented, so none can be taken for it. */
const MESSAGES_CLOSE = /^`─+`\s*$/;

/**
 * A text block of a Logbook tool's reply, as the object it answers with, or
 * null. When messages were waiting, Logbook puts them in front of the JSON in
 * the same block: a line `logbook ───` in a code span, the messages (each line
 * indented), a line `───` in a code span, a blank line, then the JSON. They
 * are set aside, unread: other people's words are never taken for the answer.
 * That no message can close them early also rests on Logbook keeping newlines
 * out of what it writes unindented on a message's header line: the sender
 * (`from`), its session (`fromSession`) and the board's name.
 */
export function replyObject(text) {
  return typeof text === "string" ? (parseObject(text) ?? parseObject(replyParts(text).answer)) : null;
}

/**
 * The same block in its two parts: `messages`, what Logbook put in front (or
 * null), and `answer`, the rest. For a script whose output an agent reads: a
 * message is handed over once, so what the script was given it has to show.
 */
export function replyParts(text) {
  const lines = text.split(/\r?\n/);
  const close = MESSAGES_OPEN.test(lines[0] ?? "") ? lines.findIndex((l, i) => i > 0 && MESSAGES_CLOSE.test(l)) : -1;
  return close > 0 ? { messages: lines.slice(0, close + 1).join("\n"), answer: lines.slice(close + 1).join("\n").trimStart() } : { messages: null, answer: text };
}

/** A hook's input as Claude Code sends it, or null. */
export function parseHookInput(text) {
  const v = typeof text === "string" ? parseObject(text) : null;
  return v && typeof v.hook_event_name === "string" ? v : null;
}

/**
 * Whether this session runs in Claude Code's background service: a `/fork`
 * copy, a conversation moved there, `claude --bg`. Its environment is that of
 * whichever terminal the service was first started from (seen with 2.1.358), so
 * what says who a terminal is, or what it was started for, says nothing of it.
 */
const inBackground = (env) => Boolean(env.CLAUDE_JOB_DIR);

/**
 * The session's own id, in the order run-session.md gives: LOGBOOK_SESSION_ID
 * (Flight Deck sets it, and it stays the same through /clear and /branch), else
 * the id the hook was given, which inside a subagent is its parent's. In the
 * background only the hook's: the variable there may be another session's. Null
 * when neither is one the Logbook tools would take.
 */
export function sessionId({ env = {}, input = null }) {
  const terminal = input && inBackground(env) ? null : env.LOGBOOK_SESSION_ID;
  for (const v of [terminal, input && input.session_id]) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    // (the card shows it inside quotes, inside a code span)
    if (id && id.length <= SESSION_MAX && !/[\u0000-\u001f\u007f`"\\]/.test(id)) return id;
  }
  return null;
}

/**
 * The logs a terminal was started for (Flight Deck's start contract):
 * LOGBOOK_ITEM, or LOGBOOK_ITEMS with commas between. Not a claim. None in the
 * background, where they are some terminal's (inBackground).
 */
export function startedFor(env = {}) {
  if (inBackground(env)) return [];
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

/** What a shell command printed. */
const printed = (input) => (isObject(input.tool_response) && typeof input.tool_response.stdout === "string" ? input.tool_response.stdout : "");

/**
 * What the `logbook` command line printed, as { replies, board }: the JSON
 * objects in it. A reply is one line, with the board's line after it and any
 * messages, indented, before it; with --json it is the tool's result, whose
 * text blocks hold the same.
 */
function shellReplies(out) {
  const lines = out.split("\n");
  const whole = parseObject(out.trim());
  const found = whole ? [whole] : lines.filter((l) => l.startsWith("{")).map(parseObject).filter(Boolean);
  const inner = found.filter((r) => Array.isArray(r.content)).flatMap(replyTexts);
  return { replies: [...found.filter((r) => !Array.isArray(r.content)), ...inner.map(replyObject).filter(Boolean)], board: replyBoard([...lines, ...inner]) };
}

/** The Logbook tools a shell command calls: `logbook call <tool> '<JSON>'` as [{ tool, asked, board }]; `asked` is {} where the JSON isn't written out. */
function shellCalls(command) {
  if (!/\blogbook\s+call\b/.test(String(command ?? ""))) return [];
  return simpleCommands(command)
    .map(program)
    .filter((w) => /(^|\/)logbook$/.test(w[0] ?? "") && w[1] === "call")
    .map((w) => {
      const plain = [];
      let board = null;
      for (let i = 2; i < w.length; i++) {
        const flag = /^--(board|server)(?:=(.*))?$/.exec(w[i]);
        if (flag) {
          const value = flag[2] ?? w[++i];
          if (flag[1] === "board") board = slug(value);
        } else if (!w[i].startsWith("--")) plain.push(w[i]);
      }
      return { tool: plain[0] ?? null, asked: parseObject(plain[1] ?? "") ?? {}, board };
    });
}

/** How to know a tool's reply among the others a shell command printed. */
const ANSWERS = {
  report_run: (r) => isRef(r.ref) && isObject(r.run),
  report_harness_usage: (r) => isObject(r.recorded),
  propose_harness_change: (r) => isObject(r.proposal),
};

/**
 * The calls of those three tools that a finished tool call made, answered and
 * not refused, as [{ tool, asked, reply, board }]: the tool itself, or
 * `logbook call` in a shell.
 */
function answered(input) {
  if (input.tool_name === "Bash") {
    const { replies, board } = shellReplies(printed(input));
    return shellCalls(input.tool_input.command)
      .map((c) => ({ ...c, reply: Object.hasOwn(ANSWERS, c.tool ?? "") ? replies.find(ANSWERS[c.tool]) : null, board: slug(c.asked.board) ?? c.board ?? board }))
      .filter((c) => c.reply);
  }
  const tool = logbookTool(input.tool_name);
  if (!Object.hasOwn(ANSWERS, tool ?? "")) return [];
  const texts = replyTexts(input.tool_response);
  const reply = texts.map(replyObject).find(Boolean);
  if (!reply || reply.error || !ANSWERS[tool](reply)) return [];
  return [{ tool, asked: input.tool_input, reply, board: slug(input.tool_input.board) ?? replyBoard(texts) }];
}

/** The logs pull_item's or pull_items' reply says were claimed. */
const taken = (reply) =>
  (reply.claimed === true && isRef(reply.ref) ? [reply] : reply.claimed && Array.isArray(reply.items) ? reply.items : []).filter((i) => isObject(i) && isRef(i.ref) && i.archived !== true);

/**
 * The claims a finished tool call made: [] for every other call, and for a
 * claim Logbook refused. Read from the reply, not from what was asked for:
 *   pull_item / pull_items with claim: true
 *   report_run, which joins a log's run without claiming it (a lead does).
 *     Joining to review or observe is remembered as that: a role stays until
 *     another is named, so that session's later reports, which may name none,
 *     are not work on the log either (readEvents)
 *   `logbook claim LOG-12` in a shell, and `logbook call` of any of those
 */
export function claimsIn(input) {
  if (!isObject(input) || input.hook_event_name !== "PostToolUse" || !isObject(input.tool_input)) return [];
  const joined = answered(input).filter((c) => c.tool === "report_run").flatMap(joinedIn);
  if (input.tool_name === "Bash") return [...claimsInShell(input), ...joined];
  const tool = logbookTool(input.tool_name);
  if ((tool !== "pull_item" && tool !== "pull_items") || input.tool_input.claim !== true) return joined;
  const texts = replyTexts(input.tool_response);
  const reply = texts.map(replyObject).find(Boolean);
  if (!reply || reply.error) return [];
  const board = slug(input.tool_input.board) ?? replyBoard(texts);
  return taken(reply).map((i) => claimEvent(i.ref, board));
}

/** The logs a report_run joined, and as what. */
function joinedIn({ asked, reply, board }) {
  if (reply.run.status !== "open") return [];
  // A role is on the run, so watching one of its logs is watching them all.
  const watching = WATCHING.has(asked.role);
  const logs = Array.isArray(reply.logs) && (!asked.role || watching) ? reply.logs.filter(isRef) : [reply.ref];
  if (watching) return logs.map((ref) => ({ kind: "watching", ref, ...(board ? { board } : {}) }));
  return logs.map((ref) => claimEvent(ref, board, asked.role === "lead" || asked.role === "contributor" ? asked.role : "unnamed"));
}

function claimsInShell(input) {
  const command = typeof input.tool_input.command === "string" ? input.tool_input.command : "";
  if (!/\blogbook\s+(claim|call)\b/.test(command)) return [];
  const out = printed(input);
  const { replies, board: said } = shellReplies(out);
  const named = /--board[= ]+["']?([a-z0-9][a-z0-9-]{0,63})\b/.exec(command);
  const refs = new Set();
  // What `logbook claim` prints when it took the log, and only then.
  for (const m of out.matchAll(/^Claimed ([A-Z][A-Z0-9]{0,9}-[0-9]{1,7}):/gm)) refs.add(m[1]);
  // `--json`, and `call pull_item`: pull_item's own reply.
  if (/\bclaim\b/.test(command)) for (const r of replies) for (const i of taken(r)) refs.add(i.ref);
  return [...refs].map((ref) => claimEvent(ref, named ? named[1] : said));
}

// ---------------------------------------------------------------------------
// What is remembered

/** One event as a line of the session's file. `at` is an ISO time. */
export const eventLine = (event, at) => `${JSON.stringify({ v: 1, ...event, at })}\n`;

/** The gates this version knows, as an always-on rule names them. */
export const GATES = ["log-first", "closing-check"];

const keyOf = (board, ref) => `${board ?? ""}/${ref}`;

/**
 * The session's file, read in order:
 *   logs       [{ ref, board, closed }], the first claimed first, each once
 *   board      the board the session started on, once a gate was read there
 *   gates      the gates its harness asked for at the last start
 *   lifted     the person said no log is needed
 *   checkedAt  when Logbook was last asked which logs are closed (ms), or 0
 *   isClosed   (ref, board) → whether that log was last seen closed
 *   prs        [{ ref, board, map, rulesTold, asked }]: the logs a pull request
 *              was opened for; whether its repository keeps a map; whether the
 *              rules it used were reported; whether the closing check has asked
 *   proposed   a change to the harness was proposed
 *   cli        its board was reached through the `logbook` command line, so it
 *              may have no Logbook tools of its own
 * Lines that can't be read are skipped.
 */
export function readEvents(text) {
  const logs = new Map();
  const closed = new Set();
  const watching = new Set();
  const prs = new Map();
  const told = new Set();
  const asked = new Set();
  const state = { logs: [], board: null, gates: [], lifted: false, checkedAt: 0, proposed: false, cli: false };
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
    } else if (e.kind === "pr" && isRef(e.ref)) {
      const key = keyOf(board, e.ref);
      // Opened, then reported: what was seen as it was opened stands.
      if (!prs.has(key)) prs.set(key, { ref: e.ref, board, map: e.map === true });
    } else if (e.kind === "rules" && isRef(e.ref)) {
      told.add(keyOf(board, e.ref));
    } else if (e.kind === "asked" && isRef(e.ref)) {
      asked.add(keyOf(board, e.ref));
    } else if (e.kind === "proposed") {
      state.proposed = true;
    } else if (e.kind === "cli") {
      state.cli = e.on === true;
    }
  }
  const isClosed = (ref, board) => closed.has(keyOf(board ?? null, ref));
  return {
    ...state,
    logs: [...logs.values()].map((l) => ({ ...l, closed: isClosed(l.ref, l.board) })),
    isClosed,
    prs: [...prs].map(([key, p]) => ({ ...p, rulesTold: told.has(key), asked: asked.has(key) })),
  };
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

/** A simple command from the program it runs on: no `A=b`, `env`, `nice -n 5`… before it. */
function program(words) {
  let i = 0;
  for (;;) {
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    const takes = Object.hasOwn(WRAPPERS, words[i] ?? "") ? WRAPPERS[words[i]] : null;
    if (!takes) return words.slice(i);
    for (i++; i < words.length && words[i].startsWith("-"); i++) if (takes.includes(words[i])) i++;
  }
}

/** Whether a shell command makes a git commit. */
export function commits(command) {
  if (!/\bcommit\b/.test(String(command ?? ""))) return false;
  return simpleCommands(command).some((all) => {
    const words = program(all);
    if (!/(^|\/)git$/.test(words[0] ?? "")) return false;
    let i = 1;
    for (; i < words.length && words[i].startsWith("-"); i++) if (GIT_VALUE.has(words[i])) i++;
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

/** `logbook call <tool>` for `board`, as the agent would type it. */
const inShell = (board, tool = "<tool>", json = "<JSON arguments>") => `\`logbook call ${tool} '${json}' --board ${board}\``;

/**
 * How to claim `ref`. With `cli` the session may have no Logbook tools, so the
 * command is given too: `call pull_item`, since `logbook claim` sends no
 * session id. An id that isn't plain is not put in a command.
 */
function howToClaim(ref, board, session, cli) {
  const call = claimCall(ref, board, session);
  if (!cli) return call;
  const id = session && (/^[A-Za-z0-9._:-]+$/.test(session) ? session : "<the session id>");
  return `${call}, or, with no Logbook tools in this session, ${inShell(board, "pull_item", JSON.stringify({ query: ref, claim: true, ...(id ? { session: id } : {}) }))}`;
}

/** What the agent is told when a change is held back. */
export function refusal({ change, board, session, logs = [], subagent = false, cli = false }) {
  if (change === "words") return 'Only the person can say "no log needed", in a message they type. This was not scheduled: take those words out of the prompt.';
  const why = logs.length ? `every log this session has is closed (${nameLogs(logs, board)}), and new work needs its own` : "this session has not claimed a log";
  const what = change === "commit" ? "This command was not run, no part of it, because it makes a git commit" : "This file was not changed";
  const next = subagent
    ? "Stop, and tell whoever started you that the log has to be claimed first; don't claim one they didn't give you."
    : `Find the log that covers this work, or draft one, show it to the person and file it when they say yes (\`logbook:add\`). Then claim it, ${howToClaim("LOG-…", board, session, cli)}, and make the change again. If you did claim one before, claim it again: it changes nothing.`;
  return `${what}: ${why}, and the board \`${board}\` works log first. ${next} Don't make the change another way. If the person wants it with no log, they can say so by starting a line of a message with: no log needed`;
}

// ---------------------------------------------------------------------------
// The closing check: once a pull request is open, what did the work show?
//
// Off unless an always-on rule has the line `Gate: closing-check`. A harness,
// a map and a list of weaknesses stay true only when an agent that finished
// some work says what it found. logbook:build asks for part of that; a session
// that works without it was never asked. Asked once for each log, at the first
// stop after its pull request was opened, and never of a session that is
// already going on because it was asked.

const numberOf = (ref) => /[0-9]{1,7}$/.exec(String(ref ?? "").trim())?.[0] ?? null;

/** The session's log a ref names (`LOG-12`, `12` or 12), or null. */
function logNamed(state, started, ref, board) {
  const n = numberOf(ref);
  return (n && sessionLogs(state, started).find((l) => numberOf(l.ref) === n && (!board || !l.board || l.board === board))) || null;
}

/** Where a shell command's `gh pr create` runs, as far as its own `cd` says, and whether there is one. */
function prCreate(command) {
  if (!/\bpr\b/.test(String(command ?? ""))) return null;
  let dir = null;
  for (const all of simpleCommands(command)) {
    const words = program(all);
    if (words[0] === "cd" && words[1]) dir = words[1];
    if (/(^|\/)gh$/.test(words[0] ?? "") && words.slice(1).filter((w) => !w.startsWith("-")).slice(0, 2).join(" ") === "pr create") return { dir };
  }
  return null;
}

/**
 * What a finished tool call says about work that is ending: events to
 * remember, `[]` for every other call. `dir` is where to look for the map, on a
 * `pr`; session-hook.mjs looks there and leaves it out of what is kept.
 *   `gh pr create` that answered with a pull request   { kind: "pr", ref, dir }
 *   report_run with a `pr`                             the same
 *   report_harness_usage for a log                     { kind: "rules", ref }
 *   propose_harness_change                             { kind: "proposed" }
 * Those three tools count the same through `logbook call` in a shell.
 */
export function endingsIn(input, state, started = []) {
  if (!isObject(input) || input.hook_event_name !== "PostToolUse" || !isObject(input.tool_input)) return [];
  const asked = input.tool_input;
  const event = (kind, log, more = {}) => ({ kind, ref: log.ref, ...(log.board ? { board: log.board } : {}), ...more });
  const logs = sessionLogs(state, started);
  const events = [];
  const made = input.tool_name === "Bash" ? prCreate(asked.command) : null;
  if (made && /https:\/\/\S+\/pull\/[0-9]+/.test(printed(input))) {
    // The log its title, branch or words name, else the one claimed last.
    const named = logs.filter((l) => new RegExp(`\\b${l.ref}\\b`, "i").test(asked.command));
    const log = (named.length ? named : logs).at(-1);
    if (log) events.push(event("pr", log, { dir: made.dir }));
  }
  for (const call of answered(input)) {
    if (call.tool === "propose_harness_change") events.push({ kind: "proposed" });
    else if (call.tool === "report_harness_usage") {
      const log = logNamed(state, started, call.asked.ref, call.board);
      if (log) events.push(event("rules", log));
    } else if (typeof call.asked.pr === "string" && call.asked.pr && !WATCHING.has(call.asked.role)) {
      const log = logNamed(state, started, call.reply.ref, call.board);
      if (log) events.push(event("pr", log, { dir: typeof call.asked.worktree === "string" ? call.asked.worktree : null }));
    }
  }
  return events;
}

/** The logs to ask about at this stop: [] almost always. */
export function toAsk(input, state) {
  if (!isObject(input) || input.hook_event_name !== "Stop" || input.stop_hook_active || !state.gates.includes("closing-check")) return [];
  return state.prs.filter((p) => !p.asked);
}

/** What the agent is asked, for the logs toAsk named. */
export function closingQuestions({ prs, board, session, proposed = false, cli = false }) {
  const refs = nameLogs(prs, board);
  const untold = prs.filter((p) => !p.rulesTold);
  const asks = [];
  if (untold.length) {
    asks.push(
      `**Rules used.** Which of the board's harness rules did ${nameLogs(untold, board)} follow, and which did it break? Send their numbers with \`report_harness_usage\`${session ? " (with the session id from the session card)" : ""}. Only rules that shaped the work; if none did, send nothing.`,
    );
  }
  if (!proposed) {
    asks.push(
      "**Rules to change.** Did the work show a rule that is missing, wrong or dead? Propose it with `propose_harness_change`, with two pieces of evidence. A person decides: never change the harness yourself.",
    );
  }
  if (prs.some((p) => p.map)) {
    asks.push("**The map.** This repository keeps an architecture map in `.logbook/map`. If the work added, moved or removed something on it (a screen, a route, a job, a table, an outside service), update it in the same pull request (`logbook:map`).");
  }
  asks.push(
    "**Security.** Did you come across a weakness that is not on the board yet? File a log for it that names the weakness and where it is. Everyone on the board can read it: no steps for using it, and no secret's value.",
  );
  return (
    `${refs} ${prs.length === 1 ? "has" : "have"} a pull request open. Before you stop, answer this once, from what the work already showed you. ` +
    `"Nothing" is a good answer; don't go looking, and don't start new work.${cli ? ` With no Logbook tools in this session, use ${inShell(board)}.` : ""}\n\n${asks.map((a, i) => `${i + 1}. ${a}`).join("\n")}\n\n` +
    "Then end with a short message for the person: anything from your last one they still need (an address, a result, a question), and one line on what you reported, proposed or filed, or that there was nothing to add."
  );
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
 *   cli      the board was reached through the `logbook` command line
 *   forked   it is a copy of another session: that one's card, with its id and
 *            its logs, is still in the conversation
 */
export function startCard({ board, session = null, logs = [], started = [], gated = false, lifted = false, cli = false, forked = false }) {
  const waiting = started.filter((ref) => !logs.some((l) => l.ref === ref && (!l.board || l.board === board)));
  const open = logs.filter((l) => !l.closed);
  const lines = ["# This session", "", `- **Board:** \`${board}\``];
  lines.push(session ? `- **Session id:** \`${session}\`. Send it as \`session\` whenever you claim, read or report on a log, and write it nowhere else.` : "- **Session id:** none found. Leave `session` out; never make one up.");
  if (forked) lines.push(`- **Forked session:** this card replaces every earlier one in this conversation. A log not listed below is the first session's: to work on it here, claim it again${session ? " with the id above" : ""}.`);
  if (cli) lines.push(`- **No Logbook tools in this session?** Call them from the shell: ${inShell(board)}. \`list_backlog\` with \`{"search":"…"}\` looks for a log, and \`create_item\` files one.`);
  lines.push(`- **Logs claimed here:** ${logs.length ? nameLogs(logs, board) : "none"}`);
  if (waiting.length) lines.push(`- **Started for:** ${nameLogs(waiting.map((ref) => ({ ref, board })), board)}`);
  if (gated && lifted) lines.push("- **Log first:** the person said this session needs no log, so nothing is held back.");
  else if (gated) lines.push(`- **Log first:** on this board, file edits in a git repository and commits are refused while the session has no open log.${forked ? ' A "no log needed" from before the fork doesn\'t count here.' : ""}`);
  lines.push("");
  if (open.length) {
    lines.push(
      "**Next:** carry on with the logs above. Read them again with `pull_item` if their specs are no longer in view, and keep reporting with `report_run`. " +
        "Work that isn't in one of them needs its own log, claimed, before any code changes.",
    );
  } else if (waiting.length) {
    lines.push(`**Next:** claim it before you change any code: ${howToClaim(waiting[0], board, session, cli)}. The claim opens the run the person follows.`);
  } else if (gated && lifted) {
    lines.push("**Next:** carry on with what the person asked for.");
  } else {
    const fresh = `${forked ? "to carry on with a log from before the fork, claim it again. For anything else, " : ""}this session has no log, and finding none on the board is not leave to start without one`;
    lines.push(
      `**Next, before you change any code:** ${logs.length ? "every log above is closed, so new work needs its own" : fresh}. ` +
        "Search the board, closed logs too. When nothing covers the work, draft the log and show it to the person (`logbook:add`), and file it when they say yes. " +
        `Then claim it: ${howToClaim("LOG-…", board, session, cli)}. The claim opens the run and is what the person sees beside the session. ` +
        "Answering questions, reading and planning need no log.",
    );
  }
  return `${lines.join("\n")}\n`;
}
