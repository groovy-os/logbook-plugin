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
    'Needed by PRJ-4: its done statement says "They can pay by card, and get a receipt by email", here: "A visitor can book a bike for a day. / They can pay by card, and get a receipt by email. / - Refunds"; a change made for it brought the fault in (LOG-9); LOG-14 can\'t be built without it.',
  );
});

test("yes and no may be written as JSON's true and false, and refs in any case", () => {
  assert.equal(decide(find({ project: "prj-4", brief: false, done: false, fault: true, fault_log: "log-9", blocks: false })).do, "file");
});

// Where an agent's words stand in a done statement. People lay a text out as
// they like, so nothing may depend on how: what is shown is one piece of the
// statement as it was written, and the reader judges.
const LAYOUTS = {
  prose: "A visitor can book a bike, e.g. for a trip. Refunds reach the card **within\na week.** The shop’s own bikes come first",
  "one long line": `A visitor books a bike${", and then another one".repeat(60)}, and pays by card`,
  "a nested list": "- Left out on purpose:\n  - vouchers\n  - hire by the hour\n- The shop can close a day",
  "bold titles with no colon": "**Done when**\n- They can pay by card\n\n**Later**\n- Vouchers",
  "headings in headings": "# Bike hire\n\n## Not now\n### Payments\n- Vouchers\n\n## Now\n\nA visitor can book.",
  "points that are headings": "### They can pay by card\n### Refunds work",
  "a line that ends in a colon": "They can pay by card:",
  "numbers and boxes": "1. Pay by card\n2) Refunds\n   that wrap\n- [ ] A map\n- [x] A phone number",
  "the overview's layout": "People can hire a bike. It opens the summer.\n\n**Done when**\n- A visitor can book a bike\n- They can pay by card\n\n**Not included:** Vouchers; hire by the hour.\n\n**Open questions**\n- Do we lend helmets?",
  "a quote and a table": "> The shop said:\n> no cash\n\n| Who | What |\n|---|---|\n| Visitor | Books a bike |",
  "a heading by underline": "Done when\n=========\nA visitor can book",
  "Windows line ends": "- Book\r\n- Pay by card\r\n\r\n- Refunds\r\n",
  Danish: "Butikken åbner den\n1. maj, og børn kører gratis",
  "accents typed the other way": "Le café ouvre en mai.\n\nLes vélos sont prêts.".normalize("NFD"),
  Japanese: "予約できる。返金は\n一週間以内。\n\n・カード払い",
  Arabic: "يمكن للزائر حجز دراجة\nويمكنه الدفع بالبطاقة",
  Thai: "ผู้เข้าชมจองจักรยานได้\nและจ่ายด้วยบัตร",
};
/** A text with its white space and the marks between lines taken out, to compare what is left letter by letter. */
const solid = (text) => text.replace(/[\s/]+/g, "");
/** What passage() shows, without what it adds itself: the marks where it cut, and how many places there are. */
const cut = (shown) => shown.replace(/ \(the first of \d+ places\)$/, "").replace(/^"(… )?|( …)?"$/g, "");
/** The quote is found, and what is shown is one unbroken piece of the statement with the quote's words in it. */
const holds = (quote, statement, copied = quote) => {
  const shown = passage(quote, statement);
  const said = JSON.stringify({ quote, statement, shown });
  assert.ok(shown, `refused: ${said}`);
  assert.ok(!/[\r\n\u2028\u2029]/.test(shown), said);
  assert.ok(solid(statement).includes(solid(cut(shown))), `not as written: ${said}`);
  assert.ok(solid(cut(shown)).includes(solid(copied).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")), `without the words: ${said}`);
  // It starts where the statement does, or says that it doesn't. The same for the end.
  if (!shown.startsWith('"… ')) assert.ok(solid(statement).startsWith(solid(cut(shown))), said);
  if (!/ …"( \(|$)/.test(shown)) assert.ok(solid(statement).endsWith(solid(cut(shown))), said);
};
const hasWords = (text) => /[\p{L}\p{N}]/u.test(text);

for (const [name, statement] of Object.entries(LAYOUTS)) {
  test(`the done statement, ${name}: any words copied from it are found, and shown as they were written`, () => {
    const pieces = statement.split(/(?<=\s)/);
    for (let from = 0; from < pieces.length; from++) for (let to = from + 1; to <= Math.min(pieces.length, from + 40); to++) {
      const quote = pieces.slice(from, to).join("");
      if (hasWords(quote)) holds(quote, statement);
    }
  });
}

test("the same holds for any mix of layouts, and for a copy that lost the layout", () => {
  // Statements put together by chance, the same ones on every run.
  let seed = 831;
  const pick = (list) => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
  const WORDS = "visitor book a bike pay by card refund week shop’s day åbner café 予約 できる บัตร not now later e.g. don't 24 v2.1 TBD".split(" ");
  const line = () => Array.from({ length: pick([1, 2, 5, 9, 30]) }, () => pick(WORDS)).join(" ");
  const mark = () => pick(["", "", "- ", "  - ", "    * ", "1. ", "2) ", "- [ ] ", "- [x] ", "# ", "### ", "> ", "\t"]);
  const dress = (text) => pick([(t) => t, (t) => t, (t) => `**${t}**`, (t) => `${t}:`, (t) => `${t}.`, (t) => `_${t}_`])(text);
  for (let n = 0; n < 400; n++) {
    const lines = Array.from({ length: pick([1, 2, 4, 8, 16]) }, () => mark() + dress(line()));
    const statement = lines.join(pick(["\n", "\n\n", "\r\n", "\n \n"]));
    const pieces = statement.split(/(?<=\s)/);
    for (let q = 0; q < 12; q++) {
      const from = Number(pick([...pieces.keys()]));
      const copied = pieces.slice(from, from + pick([1, 3, 8, 20])).join("");
      if (!hasWords(copied) || /^(done|tbd)?$/i.test(solid(statement))) continue;
      holds(copied, statement);
      // As someone retypes it: one line, no emphasis, straight quotes, other capitals.
      holds(copied.replace(/\s+/g, " ").replace(/[*_]/g, "").replace(/’/g, "'").toUpperCase(), statement, copied);
    }
  }
});

test("what the reason shows: the words, and the statement around them, so that a wrong place is there to see", () => {
  const says = (done_words, done_statement) => decide(find({ done: "yes", done_statement, done_words })).reason.replace("Needed by PRJ-4: its done statement says ", "");
  assert.equal(says("vouchers", LAYOUTS["bold titles with no colon"]), '"vouchers", here: "**Done when** / - They can pay by card / **Later** / - Vouchers".');
  assert.equal(says("The shop can close a day", LAYOUTS["a nested list"]), '"The shop can close a day", here: "- Left out on purpose: /   - vouchers /   - hire by the hour / - The shop can close a day".');
  assert.equal(says("a week.", LAYOUTS.prose), '"a week.", here: "A visitor can book a bike, e.g. for a trip. Refunds reach the card **within / a week.** The shop’s own bikes come first".');
  assert.equal(says("a visitor can", "- A visitor can book.\n- A visitor can pay.\n- a visitor can stop."), '"a visitor can", here: "- A visitor can book. / - A visitor can pay. / - a visitor can stop." (the first of 3 places).');
  const long = says("Pays by card", LAYOUTS["one long line"]);
  assert.match(long, /^"Pays by card", here: "… .* and pays by card"\.$/);
  assert.ok(long.length < 500, `a long statement is cut: ${long.length}`);
  assert.match(says("A visitor books", LAYOUTS["one long line"]), /here: "A visitor books a bike, .* …"\.$/);
});

test("a list's numbers and boxes may be left out of a quote", () => {
  for (const quote of ["Pay by card\nRefunds that wrap", "refunds that wrap a map a phone number", "2) Refunds that wrap", "- [x] A phone number"]) assert.ok(passage(quote, LAYOUTS["numbers and boxes"]), quote);
  // Cut at whole words, and in the right place: 60 words before and 20 after, the numbers not counted.
  const points = Array.from({ length: 40 }, (_, i) => `${i + 1}. Point ${i + 1} here`);
  assert.equal(passage("Point 30 here\nPoint 31 here", points.join("\n")), `"… Point 10 here / ${points.slice(10, 37).join(" / ")} / 38. Point 38 …"`);
});

test("words the done statement doesn't have, and a statement with nothing written yet, are no evidence", () => {
  for (const no of ["They can pay with a voucher", "book a car", "a trip reach", "ook a bik", "", " - ", "**", undefined, null, 3, ["week"]]) assert.equal(passage(no, LAYOUTS.prose), null, String(no));
  for (const nothing of ["", " \n", "---", "TBD", "- tbd.", "To be decided", "N/A", "# Done when", "## Done when\n\nTBD", "**Done when:** to do", undefined, null, 3])
    for (const quote of ["Done when", "TBD", "to be decided", String(nothing)]) assert.equal(passage(quote, nothing), null, `${nothing}: ${quote}`);
  assert.equal(passage("to be open", "To be open in May"), '"To be open in May"', "words that only look like a gap");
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
  assert.match(r.stdout, /^do=file\nneeded=true\nwhy=[^\n]*\nreason=Needed by PRJ-4: its done statement says "They can pay by card do=record needed=false", here: "They can pay by card \/ do=record \/ needed=false"\.\n$/);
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
