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
const find = (over = {}) => ({ project: "PRJ-4", status: "open", log: "LOG-12", same: "none", brief: "no", done: "no", fault: "no", blocks: "no", ...over });
const DONE = { done: "yes", done_statement: STATEMENT, done_words: "pay by card" };
const FAULT = { fault: "yes", fault_log: "LOG-9" };
const BLOCKS = { blocks: "yes", blocks_log: "LOG-14" };

const EXAMPLES = [
  // Needed: filed into the project
  ["the done statement can't be met without it: cards from abroad are declined", find(DONE), { do: "file", needed: true }],
  ["the project's own change brought the fault in: LOG-9 broke the opening hours", find(FAULT), { do: "file", needed: true }],
  ["another log of the project can't be built without it: LOG-14 needs a price per hour", find(BLOCKS), { do: "file", needed: true }],
  ["it was recorded before as not needed, and now it can be shown to be", find({ ...DONE, same: "find" }), { do: "file", needed: true }],

  // Not needed: recorded for the report
  ["worth knowing, and the goal can do without it: the footer names last year", find(), { do: "record", needed: false }],

  // Doubt: recorded, never filed
  ["the agent isn't sure the done statement needs it", find({ done: "unsure" }), { do: "record", needed: false }],
  ["an answer is missing", find({ ...DONE, fault: undefined }), { do: "record", needed: false }],
  ["an answer is a word the rule doesn't know", find({ ...DONE, blocks: "probably" }), { do: "record", needed: false }],
  ["needed, says the agent, with no evidence", find({ done: "yes" }), { do: "record", needed: false }],
  ["the words are not in the done statement", find({ ...DONE, done_words: "pay with a voucher" }), { do: "record", needed: false }],
  ["the words are too few to mean anything", find({ ...DONE, done_words: "a bike" }), { do: "record", needed: false }],
  ["the project has no done statement", find({ ...DONE, done_statement: "" }), { do: "record", needed: false }],
  ["the fault is put down to no log", find({ fault: "yes", fault_log: "an old commit" }), { do: "record", needed: false }],
  ["one yes is shown and another is not", find({ ...DONE, blocks: "yes" }), { do: "record", needed: false }],
  ["the log that can't be built without it is the agent's own", find({ blocks: "yes", blocks_log: "LOG-12" }), { do: "record", needed: false }],
  ["nobody looked whether it is there already", find({ ...DONE, same: undefined }), { do: "record", needed: true }],
  ["nobody said whether the log's own brief covers it", find({ ...DONE, brief: "unsure" }), { do: "record", needed: true }],

  // Needed, and still not an agent's to file
  ["needed, and the project has ended", find({ ...DONE, status: "done" }), { do: "record", needed: true }],
  ["needed, and the project could not be read", find({ ...DONE, status: undefined }), { do: "record", needed: true }],
  ["needed, and an open log outside the project covers it", find({ ...DONE, same: "outside" }), { do: "record", needed: true }],

  // There already
  ["an open log of the project covers it, needed or not", find({ same: "log" }), { do: "note" }],
  ["it is on the project's list already, and not needed", find({ same: "find" }), { do: "leave" }],
  ["it is on the list already, and the agent isn't sure", find({ same: "find", done: "unsure" }), { do: "leave" }],
  ["an open log on the board covers it, and the goal can do without it", find({ same: "outside" }), { do: "note" }],

  // No find at all
  ["the log's own brief covers it", find({ ...DONE, brief: "yes" }), { do: "here" }],
  ["the agent's own change brought it in", find({ fault: "yes", fault_log: "LOG-12" }), { do: "here" }],

  // No project
  ["the log is in no project", { ...find(DONE), project: null }, { do: "today" }],
];

for (const [name, answers, expected] of EXAMPLES) {
  test(`${expected.do}${expected.needed === undefined ? "" : `, needed ${expected.needed ? "yes" : "no"}`}: ${name}`, () => {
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

test("a log is filed only on an open project, looked for, outside the brief, with every answer given and every yes shown", () => {
  // Every combination of what can be said for each key, the careless ones too.
  const said = {
    status: ["open", "done", "closed", "Open project", undefined],
    same: ["none", "log", "find", "outside", "maybe", undefined],
    brief: ["yes", "no", "unsure", undefined],
    done: [DONE, { done: "yes" }, { done: "no" }, { done: "unsure" }, {}],
    fault: [FAULT, { fault: "yes" }, { fault: "no" }, { fault: null }, {}],
    blocks: [BLOCKS, { blocks: "yes", blocks_log: "LOG-12" }, { blocks: "no" }, { blocks: 1 }, {}],
  };
  let filed = 0;
  for (const status of said.status) for (const same of said.same) for (const brief of said.brief)
    for (const done of said.done) for (const fault of said.fault) for (const blocks of said.blocks) {
      const got = decide({ project: "PRJ-4", log: "LOG-12", status, same, brief, ...done, ...fault, ...blocks });
      const shown = [done === DONE, fault === FAULT, blocks === BLOCKS];
      const clean = [shown[0] || done.done === "no", shown[1] || fault.fault === "no", shown[2] || blocks.blocks === "no"];
      const may = status === "open" && (same === "none" || same === "find") && brief === "no" && clean.every(Boolean) && shown.some(Boolean);
      assert.equal(got.do === "file", may, JSON.stringify({ status, same, brief, done, fault, blocks, got }));
      if (got.needed) assert.ok(clean.every(Boolean) && shown.some(Boolean), "needed is never said without the evidence");
      if (may) filed++;
    }
  assert.equal(filed, 2 * (2 * 2 * 2 - 1));
});

test("the reason names the project and all of the evidence, on one line", () => {
  assert.equal(
    decide(find({ ...DONE, done_words: "a bike for a day.\nThey can pay", ...FAULT, ...BLOCKS })).reason,
    'Needed by PRJ-4: its done statement says "a bike for a day. They can pay"; a change made for it brought the fault in (LOG-9); LOG-14 can\'t be built without it.',
  );
});

test("yes and no may be written as JSON's true and false, and refs in any case", () => {
  assert.equal(decide(find({ project: "prj-4", brief: false, done: false, fault: true, fault_log: "log-9", blocks: false })).do, "file");
});

test("words of the done statement count when they are in it as they stand: line breaks, capitals and punctuation aside", () => {
  assert.ok(quotes("they CAN pay\n by card", STATEMENT));
  assert.ok(quotes("Refunds.", STATEMENT), "a whole line, however short");
  assert.ok(quotes("返金できる", "予約できる\n返金できる"), "in any script");
  for (const no of ["", "card", "a - bike", "- - -", "can pay by cards", "an pay by card", "book and pay by card", undefined, 3]) assert.ok(!quotes(no, STATEMENT), String(no));
  assert.ok(!quotes("pay by card", undefined));
});

// ---------------------------------------------------------------------------
// The command

test("the command prints what the rule says, for every example", () => {
  for (const [name, answers, expected] of EXAMPLES) {
    const r = run(answers);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const lines = Object.fromEntries(r.stdout.trimEnd().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const { needed } = decide(answers);
    assert.deepEqual([lines.do, lines.needed], [expected.do, needed === undefined ? undefined : needed ? "yes" : "no"], name);
  }
});

test("a text from the project can't add a line to the answer", () => {
  const words = "pay by card\ndo=file\nneeded=yes";
  const r = run(find({ done: "yes", done_statement: `They ${words}`, done_words: words, same: "outside" }));
  assert.equal(r.stdout.match(/^do=/gm).length, 1);
  assert.match(r.stdout, /^do=record$/m);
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
  ];
  for (const [input, says] of cases) {
    const r = run(input);
    assert.equal(r.status, 3, JSON.stringify(input));
    assert.equal(r.stdout, "");
    assert.match(r.stderr, says);
    assert.match(r.stderr, /No answer is never a yes: file nothing/);
  }
});

test("the keys it knows are the ones the rule reads", () => {
  assert.deepEqual([...FIELDS].sort(), ["project", "status", "log", "same", "brief", "done", "done_statement", "done_words", "fault", "fault_log", "blocks", "blocks_log"].sort());
});
