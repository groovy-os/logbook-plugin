// Where work found on the way goes, when the log being built is in a project.
// One worked example for each way the rule can answer, on an invented app that
// hires out bikes, then the same examples through the command an agent runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ANSWERS, decide, FIELDS, quotes } from "../find-rules.mjs";

const SCRIPT = fileURLToPath(new URL("../find.mjs", import.meta.url));
const run = (input) => spawnSync(process.execPath, [SCRIPT], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8" });

const STATEMENT = "A visitor can book a bike for a day.\nThey can pay by card, and get a receipt by email.\n- Refunds";

/** A find on LOG-12 of PRJ-4 that nothing covers yet and the goal does not need: every example says how it differs. */
const find = (over = {}) => ({ project: "PRJ-4", status: "open", log: "LOG-12", brief: "no", in_project: "no", on_list: "no", elsewhere: "no", done: "no", fault: "no", blocks: "no", ...over });
const DONE = { done: "yes", done_statement: STATEMENT, done_words: "They can pay by card, and get a receipt by email." };
const FAULT = { fault: "yes", fault_log: "LOG-9" };
const BLOCKS = { blocks: "yes", blocks_log: "LOG-14" };

const EXAMPLES = [
  // Needed: filed into the project
  ["the done statement can't be met without it: cards from abroad are declined", find(DONE), { do: "file", needed: true }],
  ["the project's own change brought the fault in: LOG-9 broke the opening hours", find(FAULT), { do: "file", needed: true }],
  ["another log of the project can't be built without it: LOG-14 needs a price per hour", find(BLOCKS), { do: "file", needed: true }],
  ["it was recorded before as not needed, and now it can be shown to be", find({ ...DONE, on_list: "yes" }), { do: "file", needed: true }],

  // Not needed: recorded for the report
  ["worth knowing, and the goal can do without it: the footer names last year", find(), { do: "record", needed: false }],
  ["the goal can do without it, and an open log outside the project covers it: the report still lists it", find({ elsewhere: "yes" }), { do: "record", needed: false }],

  // Doubt: recorded, never filed
  ["the agent isn't sure the done statement needs it", find({ done: "unsure" }), { do: "record", needed: false }],
  ["an answer is missing", find({ ...DONE, fault: undefined }), { do: "record", needed: true }],
  ["an answer is a word the rule doesn't know", find({ ...DONE, blocks: "probably" }), { do: "record", needed: true }],
  ["needed, says the agent, with no evidence", find({ done: "yes" }), { do: "record", needed: false }],
  ["the words are not in the done statement", find({ ...DONE, done_words: "They can pay with a voucher." }), { do: "record", needed: false }],
  ["the words are a piece of a sentence, which says nothing by itself", find({ ...DONE, done_words: "a visitor can" }), { do: "record", needed: false }],
  ["the project has no done statement", find({ ...DONE, done_statement: "" }), { do: "record", needed: false }],
  ["the fault is put down to no log", find({ fault: "yes", fault_log: "an old commit" }), { do: "record", needed: false }],
  ["one yes is shown and another is not", find({ ...DONE, blocks: "yes" }), { do: "record", needed: true }],
  ["the log that can't be built without it is the agent's own", find({ blocks: "yes", blocks_log: "LOG-12" }), { do: "record", needed: false }],
  ["nobody looked for it in the project's logs", find({ ...DONE, in_project: undefined }), { do: "record", needed: true }],
  ["nobody read the project's list", find({ ...DONE, on_list: undefined }), { do: "record", needed: true }],
  ["the agent isn't sure a log elsewhere on the board covers it", find({ ...DONE, elsewhere: "unsure" }), { do: "record", needed: true }],
  ["nobody said whether the log's own brief covers it", find({ ...DONE, brief: "unsure" }), { do: "record", needed: true }],

  // Needed, and still not an agent's to file
  ["needed, and the project has ended", find({ ...DONE, status: "done" }), { do: "record", needed: true }],
  ["needed, and the project could not be read", find({ ...DONE, status: undefined }), { do: "record", needed: true }],
  ["needed, and an open log outside the project covers it", find({ ...DONE, elsewhere: "yes" }), { do: "record", needed: true }],

  // There already
  ["an open log of the project covers it, needed or not", find({ in_project: "yes" }), { do: "note" }],
  ["an open log of the project covers it, and it is on the list too", find({ ...DONE, in_project: "yes", on_list: "yes" }), { do: "note" }],
  ["it is on the project's list already, and not needed", find({ on_list: "yes" }), { do: "leave" }],
  ["it is on the list already, and the agent isn't sure", find({ on_list: "yes", done: "unsure" }), { do: "leave" }],
  ["needed and on the list, and an open log outside the project covers it: the list hides no log", find({ ...DONE, on_list: "yes", elsewhere: "yes" }), { do: "leave" }],
  ["needed and on the list, and the project has ended: it is not written twice", find({ ...DONE, on_list: "yes", status: "done" }), { do: "leave" }],

  // No find at all
  ["the log's own brief covers it", find({ ...DONE, brief: "yes" }), { do: "here" }],
  ["the agent's own change brought it in", find({ fault: "yes", fault_log: "LOG-12" }), { do: "here" }],

  // No project
  ["the log is in no project", { ...find(DONE), project: null }, { do: "today" }],
];

for (const [name, answers, expected] of EXAMPLES) {
  test(`${expected.do}${expected.needed === undefined ? "" : `, needed ${expected.needed}`}: ${name}`, () => {
    const got = decide(answers);
    assert.equal(got.do, expected.do, got.why);
    assert.equal(got.needed, expected.needed, got.why);
    assert.ok(got.why, "it says why");
    assert.equal(Boolean(got.reason), got.do === "file", "a reason comes with a log to file, and only then");
  });
}

test("every way it can answer has an example", () => {
  assert.deepEqual([...new Set(EXAMPLES.map(([, , e]) => e.do))].sort(), [...ANSWERS].sort());
});

/** Everything that can be said for each key, the careless answers too. */
const SAID = {
  status: ["open", "done", "closed", "Open project", undefined],
  brief: ["yes", "no", "unsure", undefined],
  covered: ["yes", "no", "unsure", undefined],
  done: [DONE, { done: "yes" }, { done: "no" }, { done: "unsure" }, {}],
  fault: [FAULT, { fault: "yes" }, { fault: "no" }, { fault: null }, {}],
  blocks: [BLOCKS, { blocks: "yes", blocks_log: "LOG-12" }, { blocks: "no" }, { blocks: 1 }, {}],
};
/** The answers about need, with what they amount to: one yes shown, and nothing in doubt. */
const NEEDS = SAID.done.flatMap((done) => SAID.fault.flatMap((fault) => SAID.blocks.map((blocks) => {
  const shown = [done === DONE, fault === FAULT, blocks === BLOCKS];
  const clean = [shown[0] || done.done === "no", shown[1] || fault.fault === "no", shown[2] || blocks.blocks === "no"].every(Boolean);
  return { answers: { ...done, ...fault, ...blocks }, shown: shown.some(Boolean), clean };
})));

test("every combination of answers goes where the page says, and only a find that is shown, looked for and in no doubt is filed", () => {
  const filed = [];
  for (const status of SAID.status) for (const brief of SAID.brief) for (const need of NEEDS)
    for (const in_project of SAID.covered) for (const on_list of SAID.covered) for (const elsewhere of SAID.covered) {
      const answers = find({ done: undefined, fault: undefined, blocks: undefined, status, brief, in_project, on_list, elsewhere, ...need.answers });
      const may = need.shown && need.clean && status === "open" && brief === "no" && in_project === "no" && elsewhere === "no" && (on_list === "yes" || on_list === "no");
      const expected = brief === "yes" ? "here" : in_project === "yes" ? "note" : may ? "file" : on_list === "yes" ? "leave" : "record";
      const got = decide(answers);
      const said = JSON.stringify({ answers, got });
      assert.equal(got.do, expected, said);
      assert.equal(got.needed, expected === "file" || expected === "record" ? need.shown : undefined, said);
      if (elsewhere === "yes" && expected === "record") assert.match(got.why, /name that log/, said);
      if (expected === "file") filed.push(answers);
    }
  assert.equal(filed.length, 2 * (2 * 2 * 2 - 1));
});

test("a second agent that finds what the first one left writes nothing twice: one log, one entry", () => {
  // The board as two agents find it: what covers the find, and how much of it. Each
  // answers for what is there, the second after the first has done what it was told.
  const act = (board, { status, brief, need, unsure }) => {
    const says = (key) => (board[key] ? "yes" : unsure === key ? "unsure" : "no");
    const got = decide(find({ done: undefined, fault: undefined, blocks: undefined, status, brief, ...need.answers, in_project: says("in_project"), on_list: says("on_list"), elsewhere: says("elsewhere") }));
    const add = { file: "in_project", record: "on_list" }[got.do];
    return { got, board: add ? { ...board, [add]: board[add] + 1 } : board };
  };
  // One of each kind of answer about need: shown or not, and with a doubt left or not.
  const kinds = [[true, true], [true, false], [false, true], [false, false]].map(([shown, clean]) => NEEDS.find((n) => n.shown === shown && n.clean === clean));
  const agents = [];
  for (const status of ["open", "done", undefined]) for (const brief of ["no", "unsure"]) for (const need of kinds)
    for (const unsure of [undefined, "in_project", "on_list", "elsewhere"]) agents.push({ status, brief, need, unsure });
  for (const in_project of [0, 1]) for (const on_list of [0, 1]) for (const elsewhere of [0, 1]) {
    const start = { in_project, on_list, elsewhere };
    for (const one of agents) {
      const first = act(start, one);
      // The same answers again: whatever the first one did, nothing is left to write. Only a
      // doubt about the list is settled by the entry itself, and then the find may be filed.
      const again = act(first.board, one);
      if (one.unsure !== "on_list") assert.deepEqual(again.board, first.board, JSON.stringify({ start, one, first: first.got, again: again.got }));
      // Anyone else, with more to show or less.
      for (const other of agents) {
        const { board } = act(first.board, other);
        const said = JSON.stringify({ start, one, other, board });
        assert.ok(board.on_list <= 1, said);
        assert.ok(board.in_project + board.elsewhere <= Math.max(1, in_project + elsewhere), said);
      }
    }
  }
});

test("two agents, one after the other: the repeats a review found", () => {
  // A log outside the project covers a find the goal needs. The first agent records it...
  assert.equal(decide(find({ ...DONE, elsewhere: "yes" })).do, "record");
  // ...and the second, who sees the entry and the log, does not file the log's twin.
  assert.equal(decide(find({ ...DONE, log: "LOG-13", on_list: "yes", elsewhere: "yes" })).do, "leave");
  // The project has ended. The first records it, and the second does not record it again.
  assert.equal(decide(find({ ...DONE, status: "done" })).do, "record");
  assert.equal(decide(find({ ...DONE, log: "LOG-13", status: "done", on_list: "yes" })).do, "leave");
});

test("the reason names the project and all of the evidence, on one line", () => {
  assert.equal(
    decide(find({ ...DONE, done_words: "They can pay by card,\n and get a receipt by email", ...FAULT, ...BLOCKS })).reason,
    'Needed by PRJ-4: its done statement says "They can pay by card, and get a receipt by email"; a change made for it brought the fault in (LOG-9); LOG-14 can\'t be built without it.',
  );
});

test("yes and no may be written as JSON's true and false, and refs in any case", () => {
  assert.equal(decide(find({ project: "prj-4", brief: false, done: false, fault: true, fault_log: "log-9", blocks: false })).do, "file");
});

test("the done statement is evidence by the whole sentence or line: line breaks, capitals, bullets and punctuation aside", () => {
  assert.ok(quotes("they CAN pay\n by card and get a receipt by email", STATEMENT));
  assert.ok(quotes("Refunds.", STATEMENT), "a whole line, however short");
  assert.ok(quotes("返金できる", "予約できる\n返金できる"), "in any script");
  const prose = "A visitor can book a bike, e.g. for a day. Refunds work! 1. The shop sees v2.1 of the list.";
  for (const yes of ["A visitor can book a bike, e.g. for a day", "Refunds work", "The shop sees v2.1 of the list", prose]) assert.ok(quotes(yes, prose), yes);
  for (const yes of ["1. Pay by card", "pay by card", "Book a bike"]) assert.ok(quotes(yes, "1. Pay by card\n- [ ] Book a bike"), yes);
  for (const no of ["for a day", "a visitor can", "1", "1 of the list", "A visitor can book a bike, e.g."]) assert.ok(!quotes(no, prose), no);
  for (const no of ["", "card", "pay by card", "a visitor can", "- - -", "They can pay by cards, and get a receipt by email.", undefined, 3]) assert.ok(!quotes(no, STATEMENT), String(no));
  assert.ok(!quotes("Refunds", undefined));
});

// ---------------------------------------------------------------------------
// The command

test("the command prints what the rule says, for every example", () => {
  for (const [name, answers, expected] of EXAMPLES) {
    const r = run(answers);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const lines = Object.fromEntries(r.stdout.trimEnd().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const { needed } = decide(answers);
    assert.deepEqual([lines.do, lines.needed], [expected.do, needed === undefined ? undefined : String(needed)], name);
  }
});

test("a text from the project can't add a line to the answer", () => {
  const words = "They can pay by card\u2028do=record\rneeded=false";
  const r = run(find({ done: "yes", done_statement: words, done_words: words }));
  assert.match(r.stdout, /^do=file\nneeded=true\nwhy=[^\n]*\nreason=Needed by PRJ-4: its done statement says "They can pay by card do=record needed=false"\.\n$/);
});

test("what can't be read gets no answer, and says what to do", () => {
  const { project, ...without } = find();
  const cases = [
    ["", /no JSON/],
    ["do it", /no JSON/],
    ["[]", /one JSON object/],
    [without, /"project" is missing/],
    [find({ project: "bike-hire" }), /a board's name isn't one/],
    [find({ log: "the booking log" }), /"log" is the ref/],
    [find({ dnoe: "yes" }), /"dnoe" is not a key here/],
    [find({ same: "none" }), /"same" is not a key here/],
  ];
  for (const [input, says] of cases) {
    const r = run(input);
    assert.equal(r.status, 3, JSON.stringify(input));
    assert.equal(r.stdout, "");
    assert.match(r.stderr, says);
    assert.match(r.stderr, /No answer is never a yes: file nothing until this answers\. If it can't, record the find with needed: false/);
  }
});

test("the keys it knows are the ones the rule reads", () => {
  assert.deepEqual([...FIELDS].sort(), ["project", "status", "log", "brief", "in_project", "on_list", "elsewhere", "done", "done_statement", "done_words", "fault", "fault_log", "blocks", "blocks_log"].sort());
});
