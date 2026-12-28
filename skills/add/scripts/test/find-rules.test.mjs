// Where work found on the way goes, when the log being built is in a project.
// One worked example for each way the rule can answer, on an invented app that
// hires out bikes, then the same examples through the command an agent runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ANSWERS, decide, FIELDS, passage } from "../find-rules.mjs";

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
  ["the words are copied from a sentence that wraps, and ends in bold", find({ done: "yes", done_statement: "Refunds reach the card **within\na week.**", done_words: "Refunds reach the card within a week." }), { do: "file", needed: true }],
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
  ["the project has no done statement", find({ ...DONE, done_statement: "" }), { do: "record", needed: false }],
  ["the done statement is still to be written", find({ ...DONE, done_statement: "## Done when\n\nTBD", done_words: "TBD" }), { do: "record", needed: false }],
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
    'Needed by PRJ-4: its done statement says "A visitor can book a bike for a day. They can pay by card, and get a receipt by email." (at "They can pay by card, and get a receipt by email"); a change made for it brought the fault in (LOG-9); LOG-14 can\'t be built without it.',
  );
});

test("yes and no may be written as JSON's true and false, and refs in any case", () => {
  assert.equal(decide(find({ project: "prj-4", brief: false, done: false, fault: true, fault_log: "log-9", blocks: false })).do, "file");
});

// What the done statement says at an agent's words, for statements the way people write them.
const WROTE = `# Bike hire opens

A visitor can book a bike for a day, e.g. for
a trip. Refunds reach the card **within
a week.**

Not in this project:
- Vouchers
- [ ] Hire by the *hour*

## Shop

1. The shop sees today’s bookings
2. **It can close a day.** Nobody can book
   it then
`;
const SAYS = [
  ["a wrapped sentence, copied without the break", WROTE, "Refunds reach the card within a week.", 'Bike hire opens: A visitor can book a bike for a day, e.g. for a trip. Refunds reach the card **within a week.**'],
  ["a wrapped sentence, copied with the break and the bold", WROTE, "Refunds reach the card **within\na week.**", 'Bike hire opens: A visitor can book a bike for a day, e.g. for a trip. Refunds reach the card **within a week.**'],
  ["a tail that says nothing alone", WROTE, "a week.", 'Bike hire opens: A visitor can book a bike for a day, e.g. for a trip. Refunds reach the card **within a week.**'],
  ["a quote over two sentences", WROTE, "for a trip. Refunds reach", 'Bike hire opens: A visitor can book a bike for a day, e.g. for a trip. Refunds reach the card **within a week.**'],
  ["an item, under the line that leads into it", WROTE, "- vouchers", "Not in this project: Vouchers"],
  ["an item with a box and emphasis", WROTE, "- [ ] Hire by the hour", "Not in this project: Hire by the *hour*"],
  ["the line that leads into items: all of them", WROTE, "Not in this project:", "Not in this project: Vouchers / Hire by the *hour*"],
  ["a numbered item under a heading, straight quotes for curly", WROTE, "the shop sees today's bookings", "Shop: 1. The shop sees today’s bookings"],
  ["a numbered item that wraps, copied with its number", WROTE, "2. It can close a day. Nobody can book it then", "Shop: 2. **It can close a day.** Nobody can book it then"],
  ["a quote over two items, numbers left out", WROTE, "today's bookings\nIt can close", "Shop: 1. The shop sees today’s bookings / 2. **It can close a day.** Nobody can book it then"],
  ["a heading: what stands under it", WROTE, "## Shop", "Shop: 1. The shop sees today’s bookings / 2. **It can close a day.** Nobody can book it then"],
  ["words that stand twice: both places", "- A visitor can book.\n- A visitor can pay.\n- The shop can close.", "a visitor can", "A visitor can book. / A visitor can pay."],
  ["one long sentence with no full stop", "A visitor books a bike, pays by card and gets a receipt", "PAYS  by card", "A visitor books a bike, pays by card and gets a receipt"],
  ["a title with no mark of its own", "Done when\n\nA visitor can book.\n\nThey can pay.", "they can pay", "Done when: They can pay."],
  ["Danish, wrapped before a date that looks like a number in a list", "Butikken åbner den\n1. maj", "Butikken åbner den 1. maj", "Butikken åbner den / 1. maj"],
  ["accents typed the other way", "Le café ouvre en mai.".normalize("NFD"), "le café ouvre", "Le café ouvre en mai.".normalize("NFD")],
  ["Japanese, wrapped, with no spaces between words", "予約できる。返金は\n一週間以内。", "返金は一週間以内", "予約できる。返金は 一週間以内。"],
  ["Windows line ends", "- Book\r\n- Pay by card\r\n", "pay by card", "Pay by card"],
];
for (const [name, statement, quote, says] of SAYS) test(`the done statement, ${name}`, () => assert.equal(passage(quote, statement), says));

test("no honest quote is refused: any run of words that is copied from below a heading is found, and shown", () => {
  const copied = WROTE.slice(WROTE.indexOf("A visitor"), WROTE.indexOf("## Shop")).split(/(?<=\s)/);
  const bare = (text) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  for (let from = 0; from < copied.length; from++) for (let to = from + 1; to <= copied.length; to++) {
    const quote = copied.slice(from, to).join("");
    if (!bare(quote)) continue;
    assert.ok(bare(passage(quote, WROTE) ?? "").includes(bare(quote.replace("[ ]", ""))), quote);
  }
});

test("words the done statement doesn't have, and a statement that says nothing yet, are no evidence", () => {
  for (const no of ["They can pay with a voucher", "book a car", "a trip reach", "pay", "ook a bik", "", " - ", "**", undefined, null, 3, ["Vouchers"]]) assert.equal(passage(no, WROTE), null, String(no));
  for (const nothing of ["", " \n", "---", "TBD", "tbd.", "- TODO", "# Done when", "**Done when:**", "Done when\n\nTBD", "## Done when\n- To be decided\n- n/a", undefined, null, 3])
    for (const quote of ["Done when", "TBD", "to be decided", String(nothing)]) assert.equal(passage(quote, nothing), null, `${nothing}: ${quote}`);
  assert.equal(passage("refunds", "- Pay by card\n- TBD\n- Refunds"), "Refunds", "a gap leads into nothing");
});

test("the reason shows the whole passage, and the words when they are not all of it", () => {
  const says = (done_words) => decide(find({ done: "yes", done_statement: WROTE, done_words })).reason;
  assert.equal(says("vouchers"), 'Needed by PRJ-4: its done statement says "Not in this project: Vouchers" (at "vouchers").');
  assert.equal(decide(find({ done: "yes", done_statement: "- They can pay by card.", done_words: "they can pay\nby card" })).reason, 'Needed by PRJ-4: its done statement says "They can pay by card.".');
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
