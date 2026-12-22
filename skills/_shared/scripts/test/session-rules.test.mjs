// What counts as a claim, what is remembered, and what the card says.
// The hook inputs have the shape Claude Code 2.1.355 sends (recorded against a
// stand-in Logbook server): an MCP tool's reply is a list of text blocks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_LOGS_MAX, claimsIn, eventLine, logbookTool, parseHookInput, readEvents, sessionId, startCard, startedFor } from "../session-rules.mjs";

const ID = "11111111-2222-4333-8444-555555555555";
const post = (tool_name, tool_input, tool_response, more = {}) => ({ session_id: ID, hook_event_name: "PostToolUse", tool_name, tool_input, tool_response, ...more });
const blocks = (body, board) => [{ type: "text", text: JSON.stringify(body, null, 2) }, ...(board ? [{ type: "text", text: `Board: ${board} — "Name".` }] : [])];
const claimed = (ref) => ({ ref, title: "Secret title", status: "in_progress", claimed: true, run: { id: "r", status: "open", main_log: ref } });

test("a claim through pull_item is noticed, with its board from the call or from the reply", () => {
  assert.deepEqual(claimsIn(post("mcp__logbook__pull_item", { query: "a title", claim: true, board: "acme" }, blocks(claimed("LOG-12")))), [{ kind: "claim", ref: "LOG-12", board: "acme" }]);
  assert.deepEqual(claimsIn(post("mcp__logbook__pull_item", { query: "LOG-12", claim: true }, blocks(claimed("LOG-12"), "logbook"))), [{ kind: "claim", ref: "LOG-12", board: "logbook" }]);
  // A subagent's call looks the same, with its parent's session id.
  assert.equal(claimsIn(post("mcp__logbook__pull_item", { query: "LOG-13", claim: true }, blocks(claimed("LOG-13")), { agent_id: "a1", agent_type: "general-purpose" })).length, 1);
  // The reply as one object with `content`, or as a plain string.
  assert.equal(claimsIn(post("mcp__logbook__pull_item", { claim: true }, { content: blocks(claimed("LOG-12")) })).length, 1);
  assert.equal(claimsIn(post("mcp__logbook__pull_item", { claim: true }, JSON.stringify(claimed("LOG-12")))).length, 1);
});

test("a batch claim is every log it returned, but not an archived one", () => {
  const reply = { count: 3, items: [{ ref: "LOG-1" }, { ref: "LOG-2", archived: true }, { ref: "LOG-3" }], claimed: 2 };
  assert.deepEqual(claimsIn(post("mcp__logbook__pull_items", { refs: ["1", "2", "3"], claim: true }, blocks(reply))).map((c) => c.ref), ["LOG-1", "LOG-3"]);
  assert.deepEqual(claimsIn(post("mcp__logbook__pull_items", { refs: ["1"] }, blocks({ count: 1, items: [{ ref: "LOG-1" }] }))), []);
});

test("reading a log, a refused claim and every other tool are not claims", () => {
  for (const input of [
    post("mcp__logbook__pull_item", { query: "LOG-12" }, blocks({ ref: "LOG-12", status: "backlog" })),
    post("mcp__logbook__pull_item", { query: "LOG-12", claim: true }, blocks({ error: "not_found" })),
    post("mcp__logbook__pull_item", { query: "LOG-12", claim: true }, [{ type: "text", text: "No item matches LOG-12" }]),
    post("mcp__logbook__pull_item", { query: "LOG-12", claim: true }, blocks({ ...claimed("LOG-12"), archived: true })),
    post("mcp__logbook__pull_item", { query: "LOG-12", claim: true }, blocks(claimed("../../etc"))),
    post("mcp__logbook__create_item", { title: "x" }, blocks({ ref: "LOG-14", claimed: true })),
    post("mcp__github__pull_item", { claim: true }, blocks(claimed("LOG-12"))),
    { ...post("mcp__logbook__pull_item", { claim: true }, blocks(claimed("LOG-12"))), hook_event_name: "PreToolUse" },
    null,
    {},
  ])
    assert.deepEqual(claimsIn(input), []);
});

test("joining a run counts for whoever drives or builds the log, not for one who watches", () => {
  const run = (status = "open") => ({ ref: "LOG-12", run: { id: "r", status, main_log: "LOG-12" }, logs: ["LOG-12", "LOG-13"] });
  const join = (role, reply = run()) => claimsIn(post("mcp__logbook__report_run", { ref: "LOG-12", session: ID, ...(role ? { role } : {}) }, blocks(reply)));
  assert.deepEqual(join("lead"), [{ kind: "claim", ref: "LOG-12", role: "lead" }]);
  assert.deepEqual(join("contributor").map((c) => c.ref), ["LOG-12"]);
  assert.deepEqual(join(null).map((c) => c.ref), ["LOG-12", "LOG-13"]);
  for (const role of ["reviewer", "observer"]) assert.deepEqual(join(role), [{ kind: "watching", ref: "LOG-12" }, { kind: "watching", ref: "LOG-13" }]);
  // A role stays until another is named: a reviewer's later report, naming none, is still a reviewer's.
  const after = (...calls) => readEvents(calls.flat().map((e) => eventLine(e, "2026-12-22T14:00:00.000Z")).join("")).logs.map((l) => l.ref);
  assert.deepEqual(after(join("reviewer"), join(null)), []);
  assert.deepEqual(after(join("reviewer"), join("lead")), ["LOG-12"]);
  assert.deepEqual(after(join("reviewer"), claimsIn(post("mcp__logbook__pull_item", { claim: true }, blocks(claimed("LOG-12")))), join(null)), ["LOG-12"]);
  assert.deepEqual(join(null, run("merged")), []);
  assert.deepEqual(join(null, { error: "no_open_run", message: "claim the log first" }), []);
});

test("the logbook command: only what it says it claimed", () => {
  const bash = (command, stdout) => claimsIn(post("Bash", { command }, { stdout, stderr: "", interrupted: false }));
  assert.deepEqual(bash("cd /x && logbook claim LOG-12 --board acme", "Claimed LOG-12: in_progress, assigned to Sam.\n\nLOG-12 …"), [{ kind: "claim", ref: "LOG-12", board: "acme" }]);
  assert.deepEqual(bash("logbook claim LOG-12", "LOG-12 was not claimed: it is archived."), []);
  assert.deepEqual(bash("logbook claim LOG-12 || true", "Not signed in."), []);
  assert.deepEqual(bash("logbook claim LOG-12 --json", JSON.stringify({ content: blocks(claimed("LOG-12")) })).map((c) => c.ref), ["LOG-12"]);
  assert.deepEqual(bash(`logbook call pull_item '{"query":"LOG-12","claim":true}' --json`, JSON.stringify({ content: blocks(claimed("LOG-12")) })).map((c) => c.ref), ["LOG-12"]);
  assert.deepEqual(bash("logbook show LOG-12", "Claimed LOG-12: in_progress"), []);
  assert.deepEqual(bash("echo 'Claimed LOG-12: yes'", "Claimed LOG-12: yes"), []);
});

test("what is remembered: refs, boards, roles and times, each log once, unknown lines skipped", () => {
  const at = "2026-12-22T14:00:00.000Z";
  const line = eventLine(claimsIn(post("mcp__logbook__pull_item", { query: "my prompt words", claim: true, board: "acme", session: ID }, blocks(claimed("LOG-12"))))[0], at);
  assert.equal(line, `{"v":1,"kind":"claim","ref":"LOG-12","board":"acme","at":"${at}"}\n`);
  const text = line + line + '{"v":1,"kind":"claim","ref":"LOG-12","board":"other"}\n' + '{"v":2,"kind":"claim","ref":"LOG-99"}\n{"v":1,"kind":"later"}\nnot json\n{"v":1,"kind":"claim","ref":"$(rm)"}\n';
  assert.deepEqual(readEvents(text), { logs: [{ ref: "LOG-12", board: "acme" }, { ref: "LOG-12", board: "other" }] });
  assert.deepEqual(readEvents(null), { logs: [] });
});

test("the session's id: Flight Deck's, else the hook's, else none; never one the tools would refuse", () => {
  assert.equal(sessionId({ env: { LOGBOOK_SESSION_ID: "fd-1" }, input: { session_id: ID } }), "fd-1");
  assert.equal(sessionId({ env: { LOGBOOK_SESSION_ID: " " }, input: { session_id: ID } }), ID);
  assert.equal(sessionId({ env: { LOGBOOK_SESSION_ID: "x".repeat(201) }, input: { session_id: "a`b" } }), null);
  for (const id of ['a"b', "a\\b", "a\nb"]) assert.equal(sessionId({ input: { session_id: id } }), null);
  assert.equal(sessionId({}), null);
});

test("a terminal started for a log, or for a batch", () => {
  assert.deepEqual(startedFor({ LOGBOOK_ITEM: "LOG-12" }), ["LOG-12"]);
  assert.deepEqual(startedFor({ LOGBOOK_ITEM: "LOG-12", LOGBOOK_ITEMS: "LOG-12, LOG-13,nonsense" }), ["LOG-12", "LOG-13"]);
  assert.deepEqual(startedFor({}), []);
});

test("the card with no log: board, id, none, and draft, ask, file, claim in that order", () => {
  const card = startCard({ board: "acme", session: ID });
  assert.match(card, /\*\*Board:\*\* `acme`/);
  assert.ok(card.includes(`\`${ID}\``));
  assert.match(card, /\*\*Logs claimed here:\*\* none/);
  const order = ["before you change any code", "Search the board", "draft the log", "file it when they say yes", "Then claim it", `claim: true, board: "acme", session: "${ID}"`].map((w) => card.indexOf(w));
  assert.ok(order.every((i) => i > 0) && order.every((i, n) => n === 0 || i > order[n - 1]), String(order));
  assert.match(card, /finding none on the board is not leave to start without one/);
});

test("the card with logs says to carry on, and names another board's log as such", () => {
  const card = startCard({ board: "acme", session: ID, logs: [{ ref: "LOG-12", board: "acme" }, { ref: "LOG-3", board: "other" }, { ref: "LOG-4", board: null }] });
  assert.match(card, /claimed here:\*\* LOG-12, LOG-3 \(board `other`\), LOG-4\n/);
  assert.match(card, /carry on/);
  assert.match(card, /needs its own log/);
  assert.ok(!card.includes("draft the log"));
});

test("the card in a terminal started for a log: shown without a claim, and the claim to make", () => {
  const card = startCard({ board: "acme", session: ID, started: ["LOG-12"] });
  assert.match(card, /claimed here:\*\* none\n- \*\*Started for:\*\* LOG-12\n/);
  assert.ok(card.includes(`pull_item(query: "LOG-12", claim: true, board: "acme", session: "${ID}")`));
  // Claimed since: said once, as claimed.
  const after = startCard({ board: "acme", session: ID, logs: [{ ref: "LOG-12", board: "acme" }], started: ["LOG-12"] });
  assert.ok(!after.includes("Started for"));
});

test("the card with no id says to send none, and stays short however many logs there are", () => {
  const none = startCard({ board: "acme" });
  assert.match(none, /none found\. Leave `session` out/);
  assert.ok(!none.includes("session:"));
  const many = startCard({ board: "acme", session: "s".repeat(200), logs: Array.from({ length: 60 }, (_, i) => ({ ref: `LOG-${i + 1}`, board: "acme" })) });
  assert.match(many, new RegExp(`LOG-${CARD_LOGS_MAX} and ${60 - CARD_LOGS_MAX} more`));
  // With a core at its budget of 8,000, still inside a session start's 10,000.
  assert.ok(many.length < 1_900 && startCard({ board: "a".repeat(64), session: "s".repeat(200), started: Array.from({ length: 60 }, (_, i) => `LOG-${1000000 + i}`) }).length < 1_900);
});

test("hook input and tool names", () => {
  assert.equal(parseHookInput("not json"), null);
  assert.equal(parseHookInput("{}"), null);
  assert.equal(parseHookInput('{"hook_event_name":"Stop"}').hook_event_name, "Stop");
  assert.equal(logbookTool("mcp__plugin_a_logbook__report_run"), "report_run");
  assert.equal(logbookTool("mcp__github__x"), null);
  assert.equal(logbookTool(undefined), null);
});
