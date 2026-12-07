// `/logbook:harness import`: sorting CLAUDE.md / AGENTS.md into the harness,
// listing duplicates and contradictions (never resolving them), and the trim.
// Pure-function cases first, then the command line against throwaway git
// repos in a temp directory. Nothing here talks to a Logbook server.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  splitSections,
  classifySection,
  planImport,
  renderImportReport,
  trimFile,
  contradictionsBetween,
  duplicateOf,
  coreHeader,
  renderEntry,
  coreUsed,
  CORE_MAX,
  DEFAULT_STAGE_KEYS,
} from "../harness-import-rules.mjs";
import { entryProblem } from "../harness-init-rules.mjs";
import { createHash } from "node:crypto";


const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "harness-scan.mjs");
const DATE = "2026-12-06";

// A CLAUDE.md the way they grow: a title, an include, rules, docs, a license.
const CLAUDE_MD = `# Pantry — agent notes

@AGENTS.md

## Architecture

The web app lives in \`web/\` and talks to the API in \`api/\`. The API owns the
database; the web app never reads it directly. Background jobs run in \`jobs/\`.

## Testing rules

- Run \`npm test\` before every push.
- Never mock the database in integration tests; use the test container.
- Keep each test file next to the code it tests.

## Design conventions

- Use the components in \`web/ui/\`; do not add a new button style.
- Every screen needs an empty state with real copy.

## Commit hygiene

Always squash commits before merging.

## Be kind in reviews

Explain why when you ask for a change.

## License

MIT, see LICENSE.

## Old notes
<!-- logbook:keep -->
These stay in the file on purpose.
`;

// AGENTS.md repeats one section of CLAUDE.md word for word.
const AGENTS_MD = `## Testing rules

- Run \`npm test\` before every push.
- Never mock the database in integration tests; use the test container.
- Keep each test file next to the code it tests.
`;

// The board's harness already holds two entries the import collides with.
const HARNESS = {
  stages: DEFAULT_STAGE_KEYS.map((key) => ({ key })),
  entries: [
    {
      number: 3,
      kind: "rule",
      title: "Keep history",
      body: "Never squash commits; keep the history of every branch.",
      stages: ["review"],
      core: false,
      status: "active",
      chars: 56,
    },
    {
      number: 5,
      kind: "doc",
      title: "Architecture",
      body: "Old notes about the architecture.",
      stages: ["build"],
      core: false,
      status: "active",
      chars: 33,
    },
    {
      number: 9,
      kind: "rule",
      title: "Commit hygiene",
      body: "A retired rule.",
      stages: ["build"],
      core: false,
      status: "retired",
      chars: 15,
    },
  ],
};

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
// The --expect pair for the fixture CLAUDE.md as committed and imported.
const EXPECT = ["--expect", `CLAUDE.md=${sha(CLAUDE_MD)}`];

describe("splitSections", () => {
  test("a lone H1 is the title; sections start at H2; deeper headings stay inside", () => {
    const s = splitSections("# Title\n\nIntro.\n\n## A\n\none\n\n### A.1\n\ndeep\n\n## B\n\ntwo\n");
    assert.deepEqual(
      s.map((x) => [x.index, x.heading, x.title]),
      [
        [1, null, "Title"],
        [2, "A", null],
        [3, "B", null],
      ],
    );
    assert.equal(s[0].body, "Intro.");
    assert.match(s[1].body, /### A\.1\n\ndeep/);
  });

  test("comment lines right above a heading belong to that section", () => {
    const text = "<!-- BEGIN:vendor-rules -->\n# Vendor rules\n\nRead the docs first.\n<!-- END:vendor-rules -->\n\n# Ours\n\nx\n";
    const s = splitSections(text);
    assert.deepEqual(s.map((x) => x.heading), ["Vendor rules", "Ours"]);
    assert.match(s[0].raw, /^<!-- BEGIN:vendor-rules -->\n# Vendor rules[\s\S]*<!-- END:vendor-rules -->$/);
    // The trim takes the whole block or none of it.
    const t = trimFile({ path: "AGENTS.md", text, board: "b", date: DATE, moved: ["AGENTS.md#1"] });
    assert.doesNotMatch(t.text, /BEGIN|END/);
  });

  test("a keep marker on a section's last line keeps that section, not the next", () => {
    const text = "## Old notes\n\nThese stay in the file on purpose.\n<!-- logbook:keep -->\n## Testing rules\n\n- Always run the tests before you push.\n";
    const s = splitSections(text);
    assert.deepEqual(s.map((x) => x.heading), ["Old notes", "Testing rules"]);
    assert.match(s[0].raw, /<!-- logbook:keep -->$/);
    assert.doesNotMatch(s[1].raw, /logbook:keep/);
    assert.deepEqual(s.map((x) => classifySection(x).bucket), ["kept", "rule"]);
    // The marked section stays in the file; the next one is the one that moves.
    const plan = planImport({ files: [{ path: "CLAUDE.md", text }], date: DATE });
    assert.deepEqual(plan.kept, ["CLAUDE.md#1"]);
    assert.deepEqual(plan.creates.map((c) => c.source), ["CLAUDE.md#2"]);
    const t = trimFile({ path: "CLAUDE.md", text, board: "b", date: DATE, moved: ["CLAUDE.md#1", "CLAUDE.md#2"] });
    assert.deepEqual(t.removed, ["CLAUDE.md#2"]);
    assert.match(t.text, /## Old notes\n\nThese stay in the file on purpose\.\n<!-- logbook:keep -->/);
    assert.doesNotMatch(t.text, /Always run the tests/);
    // Other comment lines above a heading still go with it, even below a keep marker.
    const begin = splitSections("## A\n\nx\n<!-- logbook:keep -->\n<!-- BEGIN:b -->\n## B\n\ny\n<!-- END:b -->\n");
    assert.match(begin[0].raw, /<!-- logbook:keep -->$/);
    assert.match(begin[1].raw, /^<!-- BEGIN:b -->\n## B/);
  });

  test("several H1s are the sections", () => {
    const s = splitSections("# One\nx\n# Two\ny\n");
    assert.deepEqual(s.map((x) => x.heading), ["One", "Two"]);
  });

  test("headings inside fenced code are not headings", () => {
    const s = splitSections("## Commands\n\n```sh\n# not a heading\nnpm test\n```\n\n## Next\n\nz\n");
    assert.deepEqual(s.map((x) => x.heading), ["Commands", "Next"]);
    assert.match(s[0].body, /# not a heading/);
  });

  test("a file with no headings is one section; an empty file is none", () => {
    assert.equal(splitSections("- Always run tests.\n").length, 1);
    assert.equal(splitSections("\n\n").length, 0);
  });

  test("CRLF line endings split the same", () => {
    const a = splitSections("## A\n\nx\n\n## B\n\ny\n");
    const b = splitSections("## A\r\n\r\nx\r\n\r\n## B\r\n\r\ny\r\n");
    assert.deepEqual(b.map((x) => [x.heading, x.body]), a.map((x) => [x.heading, x.body]));
  });
});

describe("classifySection", () => {
  const sec = (heading, body) => ({ heading, body, raw: `## ${heading}\n\n${body}`, title: null });

  test("rules, docs and kept", () => {
    assert.equal(classifySection(sec("Testing rules", "- Run tests.")).bucket, "rule");
    assert.equal(classifySection(sec("Architecture", "The API owns the database.")).bucket, "doc");
    assert.equal(classifySection(sec("License", "MIT")).bucket, "kept");
    assert.equal(classifySection(sec("Notes", "")).bucket, "kept");
    assert.equal(classifySection({ heading: null, title: null, body: "@AGENTS.md", raw: "@AGENTS.md" }).bucket, "kept");
    assert.equal(classifySection(sec("Anything", "<!-- logbook:keep -->\nStays.")).bucket, "kept");
  });

  test("with no telling heading, mostly instructions is a rule and mostly prose a doc", () => {
    assert.equal(classifySection(sec("Pull requests", "- Never force-push.\n- Always link the log.")).bucket, "rule");
    assert.equal(classifySection(sec("Payments", "Stripe handles payments. Webhooks land in api/stripe.")).bucket, "doc");
  });

  test("hard-wrapped prose is read as whole sentences", () => {
    const body = "Every migration must be backward-compatible with the\ncode that is deployed, because migrations run during\nthe build and the old code keeps serving.";
    assert.equal(classifySection(sec("Deploys", body)).bucket, "rule");
  });
});

describe("planImport", () => {
  const files = [
    { path: "CLAUDE.md", text: CLAUDE_MD },
    { path: "AGENTS.md", text: AGENTS_MD },
  ];

  test("every section lands in exactly one bucket, and the report accounts for each once", () => {
    const plan = planImport({ files, harness: HARNESS, date: DATE });
    const expected = files.reduce((n, f) => n + splitSections(f.text).length, 0);
    assert.equal(plan.sections.length, expected);
    const ids = plan.sections.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const s of plan.sections) assert.ok(["rule", "doc", "kept"].includes(s.bucket), s.id);
    assert.equal(plan.counts.rule + plan.counts.doc + plan.counts.kept, plan.counts.sections);

    // Each non-kept section is either created once or held, never both.
    for (const s of plan.sections.filter((x) => x.bucket !== "kept")) {
      const created = plan.creates.filter((c) => c.source === s.id).length;
      assert.equal(created + (s.held ? 1 : 0), 1, s.id);
    }
    for (const id of plan.kept) assert.ok(!plan.creates.some((c) => c.source === id));

    const table = renderImportReport(plan).split("\n\n")[0];
    for (const id of ids) assert.equal(table.split(`\`${id}\``).length - 1, 1, `${id} once in the table`);
  });

  test("buckets and stages for the fixture", () => {
    const plan = planImport({ files, harness: null, date: DATE });
    const by = Object.fromEntries(plan.sections.map((s) => [s.heading, s]));
    assert.equal(by["Pantry — agent notes (title)"].bucket, "kept");
    assert.equal(by["Architecture"].bucket, "doc");
    assert.equal(by["Testing rules"].bucket, "rule");
    assert.ok(by["Testing rules"].stages.includes("build"));
    assert.equal(by["Design conventions"].bucket, "rule");
    assert.ok(by["Design conventions"].stages.includes("design"));
    assert.equal(by["License"].bucket, "kept");
    assert.equal(by["Old notes"].bucket, "kept");
    // A short rule about nothing stage-specific goes to the always-on core.
    assert.equal(by["Be kind in reviews"].core || by["Be kind in reviews"].stages.length > 0, true);
  });

  test("a duplicate and a contradiction are listed and held; none is resolved", () => {
    const plan = planImport({ files, harness: HARNESS, date: DATE });
    const by = Object.fromEntries(plan.sections.map((s) => [s.id, s]));

    // "Architecture" has the same title as harness entry #5.
    const arch = plan.sections.find((s) => s.heading === "Architecture");
    assert.ok(arch.held);
    assert.deepEqual(arch.duplicates.map((d) => d.entry), [5]);

    // "Always squash commits" contradicts #3 "Never squash commits".
    const squash = plan.sections.find((s) => s.heading === "Commit hygiene");
    assert.ok(squash.held);
    assert.equal(squash.contradictions[0].entry, 3);
    assert.match(squash.contradictions[0].ours, /Always squash commits/);
    assert.match(squash.contradictions[0].theirs, /Never squash commits/);
    // The retired #9 with the same title is not a duplicate.
    assert.ok(!squash.duplicates.some((d) => d.entry === 9));

    // AGENTS.md repeats CLAUDE.md's testing rules: the later one is held.
    const again = by["AGENTS.md#1"];
    assert.ok(again.held);
    assert.equal(again.duplicates[0].section, "CLAUDE.md#3");
    assert.ok(!by["CLAUDE.md#3"].held);

    // Held sections are not created, and nothing records a choice for them.
    for (const id of plan.held) {
      assert.ok(!plan.creates.some((c) => c.source === id));
      assert.equal(by[id].resolution, undefined);
      // What it would create is ready, should the person choose to.
      const ready = plan.held_entries.filter((e) => e.source === id);
      assert.equal(ready.length, 1);
      assert.equal(entryProblem(ready[0]), null);
    }
    const report = renderImportReport(plan);
    assert.match(report, /Needs your decision/);
    assert.match(report, /duplicates harness #5 "Architecture"/);
    assert.match(report, /contradicts harness #3 "Keep history"/);
  });

  test("every entry to create is one the server accepts", () => {
    const plan = planImport({ files, harness: HARNESS, date: DATE });
    assert.ok(plan.creates.length > 0);
    for (const e of plan.creates) {
      assert.equal(entryProblem(e), null, e.title);
      assert.ok(e.kind === "rule" ? e.tier === "judgement" : e.tier === undefined);
      assert.match(e.note, /Imported by \/logbook:harness import from (CLAUDE|AGENTS)\.md/);
    }
  });

  test("long or overflowing general rules go to stages, not the core", () => {
    const longRule = "## Ground rules\n\n" + "- Always explain the reason for a change in its message.\n".repeat(40);
    const p1 = planImport({ files: [{ path: "CLAUDE.md", text: longRule }], date: DATE });
    assert.equal(p1.sections[0].core, false);
    assert.deepEqual(p1.sections[0].stages, ["build", "review"]);

    const shortRule = "## Ground rules\n\n- Always explain why.\n";
    const full = { entries: [{ number: 1, kind: "rule", title: "Big", core: true, status: "active", chars: CORE_MAX - 5 }] };
    const p2 = planImport({ files: [{ path: "CLAUDE.md", text: shortRule }], harness: full, date: DATE });
    assert.equal(p2.sections[0].core, false);
    assert.match(p2.sections[0].reason, /core would pass/);

    const p3 = planImport({ files: [{ path: "CLAUDE.md", text: shortRule }], date: DATE });
    assert.equal(p3.sections[0].core, true);
    assert.ok(p3.core.used + p3.core.added <= CORE_MAX);
  });
});

describe("the core budget, as the server renders core.md", () => {
  const board = { name: "Pantry", slug: "pantry" };

  test("header and entry blocks match delivery.ts word for word", () => {
    assert.equal(
      coreHeader(board),
      "# Harness core: Pantry\n\nThe always-on rules and docs for every agent session on the Logbook board `pantry`. " +
        "Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.\n",
    );
    assert.equal(
      renderEntry({ kind: "rule", number: 3, version: 2, tier: "judgement", title: "Keep history", body: " Never squash.\n\n" }),
      "## Keep history\n\n*rule #3 · v2 · tier: judgement*\n\nNever squash.\n",
    );
    assert.equal(renderEntry({ kind: "doc", number: 4, version: 1, tier: null, title: "Map", body: "x" }), "## Map\n\n*doc #4 · v1*\n\nx\n");
  });

  // assembleCore's no-overflow path: header and blocks joined by newlines.
  const serverCore = (entries) => [coreHeader(board), ...entries.map((e) => renderEntry(e))].join("\n");
  const existing = [1, 2, 3, 4, 5].map((n) => ({
    number: n, kind: "rule", title: `House rule ${n}`, tier: "judgement", version: 1, core: true, status: "active",
    stages: [], body: `- Always keep rule ${n} in mind. `.repeat(46).trim(), // ~1,380 characters each
  }));

  test("a section that fits by body length but not as rendered goes to stages", () => {
    const bodies = existing.reduce((n, e) => n + e.body.length, 0);
    const section = "- Always explain why a change is needed in its message. ".repeat(16).trim(); // ~880
    assert.ok(bodies + section.length <= CORE_MAX, "fits if only bodies counted");
    const asNew = { number: 6, kind: "rule", title: "Ground rules", tier: "judgement", version: 1, body: section };
    assert.ok(serverCore([...existing, asNew]).length > CORE_MAX, "does not fit as rendered");

    const plan = planImport({ files: [{ path: "CLAUDE.md", text: `## Ground rules\n\n${section}\n` }], harness: { entries: existing }, date: DATE, board });
    assert.equal(plan.sections[0].core, false);
    assert.match(plan.sections[0].reason, /core would pass/);
    assert.equal(plan.core.used, serverCore(existing).length);
  });

  test("what the plan admits to the core, the server serves in full", () => {
    const small = "- Always say which rule you followed.";
    const plan = planImport({ files: [{ path: "CLAUDE.md", text: `## Citations\n\n${small}\n` }], harness: { entries: existing }, date: DATE, board });
    assert.equal(plan.sections[0].core, true);
    const rendered = serverCore([...existing, { number: 6, version: 1, ...plan.creates[0] }]).length;
    assert.ok(rendered <= CORE_MAX);
    // The plan's count is never below the server's.
    assert.ok(plan.core.used + plan.core.added >= rendered);
  });

  test("Replace harness #n never takes the core past its cap as the server renders it", () => {
    // Core entries filling most of the budget, one titled like the section to import.
    const core = [...existing.slice(0, 4), { ...existing[4], title: "Ground rules", body: "- Always explain why.", version: 3 }];
    const room = CORE_MAX - serverCore(core).length;
    assert.ok(room > 0 && room < 2_000, `room ${room}`);
    const replaceWith = (body) => {
      const plan = planImport({ files: [{ path: "CLAUDE.md", text: `## Ground rules\n\n${body}\n` }], harness: { entries: core }, date: DATE, board });
      assert.deepEqual(plan.held, ["CLAUDE.md#1"]);
      const [x] = plan.held_entries[0].replaces;
      assert.equal(x.entry, 5);
      // The server's core after the update: #5 with the new body, one version on.
      const updated = core.map((e) => (e.number === 5 ? { ...e, body: x.update.body, version: e.version + 1, core: x.update.core ?? e.core } : e));
      return { plan, x, after: serverCore(updated.filter((e) => e.core)).length };
    };

    // A little longer: it fits, the update is the body alone, and the plan reserved the growth.
    const small = replaceWith("- Always explain why a change is needed, in its message.");
    assert.equal(small.x.fits_core, true);
    assert.deepEqual(Object.keys(small.x.update), ["body"]);
    assert.ok(small.after <= CORE_MAX, `core is ${small.after}`);
    assert.ok(small.plan.core.used + small.plan.core.added >= small.after);

    // Longer than the room left: replacing would overflow, so the update takes #5 out of the core.
    const long = "- Always explain why a change is needed in its message. ".repeat(Math.ceil(room / 50) + 2).trim();
    const asCore = serverCore(core.map((e) => (e.number === 5 ? { ...e, body: long, version: e.version + 1 } : e))).length;
    assert.ok(asCore > CORE_MAX, "the body alone would overflow the core");
    const big = replaceWith(long);
    assert.equal(big.x.fits_core, false);
    assert.deepEqual(big.x.update, { body: big.plan.held_entries[0].body, core: false, stages: ["build", "review"] });
    assert.ok(big.after <= CORE_MAX, `core is ${big.after}`);
    assert.match(renderImportReport(big.plan), /Replacing harness #5 with it would take the core past 8,000 characters, so that choice also moves #5 out of the core, to build, review\./);

    // An entry outside the core: the body alone, whatever its length.
    const stageOnly = core.map((e) => (e.number === 5 ? { ...e, core: false, stages: ["build"] } : e));
    const p = planImport({ files: [{ path: "CLAUDE.md", text: `## Ground rules\n\n${long}\n` }], harness: { entries: stageOnly }, date: DATE, board });
    assert.deepEqual(p.held_entries[0].replaces, [{ entry: 5, fits_core: true, update: { body: p.held_entries[0].body } }]);
  });

  test("a core section is created or replaces #n, not both: only the larger share is reserved", () => {
    const core = [...existing.slice(0, 4), { ...existing[4], title: "Ground rules", body: "- Always explain why.", version: 1 }];
    const room = CORE_MAX - serverCore(core).length;
    // A short general rule: it fits the core as a new entry, and as #5's new body, but not as both.
    const body = "- Always explain why " + "the change matters to the reader. ".repeat(Math.ceil((room * 0.6) / 34)).trim();
    const plan = planImport({ files: [{ path: "CLAUDE.md", text: `## Ground rules\n\n${body}\n` }], harness: { entries: core }, date: DATE, board });
    const [held] = plan.held_entries;
    assert.equal(held.core, true, "joins the core if created");
    const create = serverCore([...core, { number: 6, version: 1, ...held }]).length;
    const [x] = held.replaces;
    const replace = serverCore(core.map((e) => (e.number === 5 ? { ...e, body: x.update.body, version: 2 } : e))).length;
    assert.ok(create <= CORE_MAX && replace <= CORE_MAX, "each choice alone fits");
    assert.ok(create - serverCore(core).length + (replace - serverCore(core).length) > room, "both together would not");
    assert.equal(x.fits_core, true);
    assert.deepEqual(Object.keys(x.update), ["body"]);
    // The plan's count covers whichever the person picks, and stays inside the cap.
    const total = plan.core.used + plan.core.added;
    assert.ok(total >= Math.max(create, replace) && total <= CORE_MAX, `total ${total}`);
  });

  test("two replaces that each fit alone can't overflow the core together", () => {
    const core = [
      ...existing.slice(0, 3),
      { ...existing[3], title: "Ground rules", body: "- Always explain why.", version: 1 },
      { ...existing[4], title: "Review manners", body: "- Always be kind.", version: 1 },
    ];
    const room = CORE_MAX - serverCore(core).length;
    const grow = (lead) => `${lead} ` + "and say why it matters to the reader. ".repeat(Math.ceil((room * 0.7) / 38)).trim();
    const text = `## Ground rules\n\n${grow("- Always explain why")}\n\n## Review manners\n\n${grow("- Always be kind")}\n`;
    const plan = planImport({ files: [{ path: "CLAUDE.md", text }], harness: { entries: core }, date: DATE, board });
    assert.equal(plan.held.length, 2);
    const choices = plan.held_entries.map((h) => h.replaces[0]);
    assert.deepEqual(choices.map((x) => x.fits_core), [true, false]);
    // Both replaced, as the plan says to send them: still inside the cap.
    const updated = core.map((e) => {
      const x = choices.find((c) => c.entry === e.number);
      return x ? { ...e, body: x.update.body, version: e.version + 1, core: x.update.core ?? e.core } : e;
    });
    assert.ok(serverCore(updated.filter((e) => e.core)).length <= CORE_MAX);
  });

  test("without the board's name, a long header is reserved", () => {
    assert.ok(coreUsed(null) > coreUsed(null, board));
    assert.ok(coreUsed(null) >= coreHeader({ name: "n".repeat(80), slug: "s".repeat(64) }).length);
  });
});

describe("similarity", () => {
  test("opposite directives on the same subject contradict; unrelated ones don't", () => {
    assert.equal(contradictionsBetween("Always run the tests in CI.", "Never run the tests in CI.").length, 1);
    assert.equal(contradictionsBetween("Always run the tests.", "Never edit a committed migration.").length, 0);
    assert.equal(contradictionsBetween("Always run the tests.", "Always run the tests.").length, 0);
  });

  test("duplicates by title or by most of the words", () => {
    assert.ok(duplicateOf({ title: "Testing", body: "x" }, { title: "testing", body: "y" }));
    const body = "Run the unit tests and the lint before every push to the remote.";
    assert.ok(duplicateOf({ title: "A", body }, { title: "B", body: body.replace("every", "each") }));
    assert.equal(duplicateOf({ title: "A", body }, { title: "B", body: "Stripe handles payments for the shop." }), null);
  });
});

// Every section of CLAUDE_MD that can move: #2 Architecture … #6 Be kind.
const ALL_MOVED = ["CLAUDE.md#2", "CLAUDE.md#3", "CLAUDE.md#4", "CLAUDE.md#5", "CLAUDE.md#6"];

describe("trimFile", () => {
  test("shrinks the file to a pointer and keeps the kept sections word for word", () => {
    const t = trimFile({ path: "CLAUDE.md", text: CLAUDE_MD, board: "pantry", date: DATE, moved: ALL_MOVED });
    assert.ok(t.changed);
    assert.deepEqual(t.removed, ALL_MOVED);
    assert.match(t.text, /^# Pantry — agent notes\n/);
    assert.match(t.text, /Logbook harness of the\n> `pantry` board/);
    assert.match(t.text, /@AGENTS\.md/);
    assert.match(t.text, /## License\n\nMIT, see LICENSE\./);
    assert.match(t.text, /## Old notes\n<!-- logbook:keep -->\nThese stay in the file on purpose\./);
    assert.doesNotMatch(t.text, /Testing rules|squash|Architecture/);
    assert.ok(t.text.length < CLAUDE_MD.length);
    // The pointer itself is short, and says the plugin loads the harness into each session.
    const pointer = t.text.split("\n").filter((l) => l.startsWith(">")).join("\n");
    assert.ok(pointer.length < 500, `pointer is ${pointer.length} characters`);
    assert.match(pointer.replace(/\n> /g, " "), /the logbook plugin loads them into each session/);
  });

  test("only moved sections go: one that never reached the harness stays", () => {
    // A partial write: #5 was held (or its create was refused), so it isn't moved.
    const t = trimFile({ path: "CLAUDE.md", text: CLAUDE_MD, board: "pantry", date: DATE, moved: ALL_MOVED.filter((id) => id !== "CLAUDE.md#5") });
    assert.match(t.text, /## Commit hygiene\n\nAlways squash commits before merging\./);
    assert.ok(t.kept.includes("CLAUDE.md#5"));
    assert.ok(!t.removed.includes("CLAUDE.md#5"));
  });

  test("with nothing moved, the file is left as it is", () => {
    const t = trimFile({ path: "CLAUDE.md", text: CLAUDE_MD, board: "pantry", date: DATE });
    assert.equal(t.changed, false);
    assert.equal(t.text, CLAUDE_MD);
    // A kept section can't be moved.
    assert.equal(trimFile({ path: "CLAUDE.md", text: "@AGENTS.md\n", board: "p", date: DATE, moved: ["CLAUDE.md#1"] }).changed, false);
  });
});

describe("include lines (@file) inside a section", () => {
  const TEXT = "# Notes\n\n## Rules\n\n@docs/rules.md\n- Always run the tests before a push.\n\n```py\n@app.route\n```\n";

  test("stay out of the entry, and the report says they stay in the file", () => {
    const plan = planImport({ files: [{ path: "CLAUDE.md", text: TEXT }], date: DATE });
    const row = plan.sections.find((r) => r.heading === "Rules");
    assert.deepEqual(row.includes, ["@docs/rules.md"]);
    assert.match(renderImportReport(plan), /include line \(@docs\/rules\.md\) stays in the file/);
    const entry = plan.creates.find((e) => e.source === row.id);
    assert.doesNotMatch(entry.body, /@docs\/rules\.md/);
    assert.match(entry.body, /Always run the tests/);
    // A decorator in a code block is code, not an include.
    assert.match(entry.body, /@app\.route/);
  });

  test("the trim carries them over, so the file still pulls them in", () => {
    const t = trimFile({ path: "CLAUDE.md", text: TEXT, board: "pantry", date: DATE, moved: ["CLAUDE.md#2"] });
    assert.ok(t.changed);
    assert.deepEqual(t.includes, ["@docs/rules.md"]);
    assert.match(t.text, /^@docs\/rules\.md$/m);
    assert.doesNotMatch(t.text, /Always run the tests|@app\.route/);
  });
});

// ---------------------------------------------------------------------------
// The command line, on throwaway repos with a local bare "origin".

let scratch;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "harness-import-test-"));
});
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  // The person's own git config (signing, hooks, default branch) stays out of the test repos.
  GIT_CONFIG_GLOBAL: "/dev/null",
};

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

let counter = 0;
// A clone of a bare origin whose main holds CLAUDE.md and AGENTS.md.
function newRepo() {
  const n = ++counter;
  const origin = join(scratch, `origin-${n}.git`);
  const repo = join(scratch, `repo-${n}`);
  git(scratch, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "CLAUDE.md"), CLAUDE_MD);
  writeFileSync(join(repo, "AGENTS.md"), AGENTS_MD);
  writeFileSync(join(repo, "app.js"), "console.log(1);\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "main");
  return repo;
}

function run(args, cwd = scratch) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: GIT_ENV });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const state = (repo) => ({
  status: git(repo, "status", "--porcelain", "--untracked-files=all"),
  branches: git(repo, "branch", "--list", "--format=%(refname:short)"),
  worktrees: git(repo, "worktree", "list", "--porcelain"),
});

describe("harness-scan import / trim", () => {
  test("import reads both files and writes nothing (declining the trim changes nothing)", () => {
    const repo = newRepo();
    const harnessFile = join(scratch, "harness.json");
    writeFileSync(harnessFile, JSON.stringify(HARNESS));
    const before = state(repo);
    const r = run(["import", repo, "--harness", harnessFile, "--date", DATE, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.deepEqual(plan.files, ["CLAUDE.md", "AGENTS.md"]);
    assert.ok(plan.held.includes("AGENTS.md#1"));
    assert.ok(plan.trim_preview.find((t) => t.path === "CLAUDE.md").changed);
    assert.deepEqual(state(repo), before);
  });

  test("accepting the trim makes one branch with one commit holding only the trimmed file", () => {
    const repo = newRepo();
    const before = state(repo);
    const moved = ALL_MOVED.flatMap((id) => ["--moved", id]);
    const r = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", ...moved, ...EXPECT, "--date", DATE, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.branch, `harness/trim-${DATE}`);
    assert.equal(out.base, "main");

    // The person's checkout is untouched.
    assert.equal(state(repo).status, before.status);
    assert.equal(readFileSync(join(repo, "CLAUDE.md"), "utf8"), CLAUDE_MD);

    // One commit on top of origin/main, touching CLAUDE.md alone.
    assert.equal(git(repo, "rev-list", "--count", `origin/main..${out.branch}`), "1");
    assert.equal(git(repo, "diff", "--name-only", `origin/main...${out.branch}`), "CLAUDE.md");
    const trimmed = git(repo, "show", `${out.branch}:CLAUDE.md`);
    assert.match(trimmed, /Logbook harness of the\n> `pantry` board/);
    assert.ok(trimmed.length < CLAUDE_MD.length);
    assert.doesNotMatch(trimmed, /Testing rules|Design conventions/);
    // Its worktree is clean and the branch does not track main.
    assert.equal(git(out.worktree, "status", "--porcelain"), "");
    assert.equal(spawnSync("git", ["rev-parse", "--abbrev-ref", `${out.branch}@{upstream}`], { cwd: repo }).status === 0, false);
    // Nothing was pushed.
    assert.equal(git(repo, "ls-remote", "--heads", "origin", out.branch), "");

    // A second trim the same day gets its own branch and folder.
    const again = JSON.parse(run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", ...moved, ...EXPECT, "--date", DATE, "--json"]).stdout);
    assert.equal(again.branch, `harness/trim-${DATE}-2`);
    assert.ok(existsSync(again.worktree));
  });

  test("trim refuses when the working copy differs from the base", () => {
    const repo = newRepo();
    const edited = CLAUDE_MD + "\n## New\n\n- Always lint.\n";
    writeFileSync(join(repo, "CLAUDE.md"), edited);
    // Even imported as edited, the trim is cut from the base, which differs.
    const r = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#3", "--expect", `CLAUDE.md=${sha(edited)}`, "--date", DATE]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /differs from origin\/main/);
    assert.equal(git(repo, "branch", "--list", "harness/*"), "");
  });

  test("trim refuses a file that changed since import, and needs its hash", () => {
    const repo = newRepo();
    const empty = join(scratch, "empty-harness.json");
    writeFileSync(empty, JSON.stringify({ stages: [], entries: [] }));
    const plan = JSON.parse(run(["import", repo, "--harness", empty, "--date", DATE, "--json"]).stdout);
    assert.equal(plan.file_hashes["CLAUDE.md"], sha(CLAUDE_MD));
    assert.equal(plan.trim_preview.find((t) => t.path === "CLAUDE.md").sha256, sha(CLAUDE_MD));

    // Someone adds a section above "Testing rules" and it reaches main: every
    // id after it shifts, so CLAUDE.md#3 would now name a section never imported.
    const changed = CLAUDE_MD.replace("## Testing rules", "## Secrets\n\n- Never commit secrets.\n\n## Testing rules");
    writeFileSync(join(repo, "CLAUDE.md"), changed);
    git(repo, "commit", "-q", "-am", "add secrets rule");
    git(repo, "push", "-q", "origin", "main");
    const r = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#3", "--expect", `CLAUDE.md=${plan.file_hashes["CLAUDE.md"]}`, "--date", DATE]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /CLAUDE\.md changed since it was imported/);

    const missing = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#3", "--date", DATE]);
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /trim needs --expect CLAUDE\.md=<sha256>/);
    assert.equal(run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#3", "--expect", "CLAUDE.md=nothex", "--date", DATE]).code, 3);
    assert.equal(git(repo, "branch", "--list", "harness/*"), "");
  });

  test("import refuses to run without the board's harness", () => {
    const repo = newRepo();
    const r = run(["import", repo, "--date", DATE]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /import needs --harness <file>: save get_harness's answer first/);
  });

  test("trim refuses without --moved, and on an id that names no imported section", () => {
    const repo = newRepo();
    const none = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--date", DATE]);
    assert.equal(none.code, 3);
    assert.match(none.stderr, /trim needs --moved/);
    const typo = run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#99", ...EXPECT, "--date", DATE]);
    assert.equal(typo.code, 3);
    assert.match(typo.stderr, /CLAUDE\.md#99: no such imported section/);
    // A kept section can't be moved either.
    assert.equal(run(["trim", repo, "--board", "pantry", "--file", "CLAUDE.md", "--moved", "CLAUDE.md#7", ...EXPECT, "--date", DATE]).code, 3);
    assert.equal(git(repo, "branch", "--list", "harness/*"), "");
  });

  test("a linked folder leading out of the repo is not read", () => {
    const repo = newRepo();
    const outside = join(scratch, `outside-${counter}`);
    mkdirSync(outside);
    writeFileSync(join(outside, "CLAUDE.md"), "## Secret\n\n- Never share this.\n");
    symlinkSync(outside, join(repo, ".claude"));
    const empty = join(scratch, "empty-harness.json");
    writeFileSync(empty, JSON.stringify({ stages: [], entries: [] }));
    const plan = JSON.parse(run(["import", repo, "--harness", empty, "--date", DATE, "--json"]).stdout);
    assert.deepEqual(plan.files, ["CLAUDE.md", "AGENTS.md"]);
    assert.equal(run(["import", repo, "--harness", empty, "--file", ".claude/CLAUDE.md"]).code, 3);
  });

  test("bad input cannot run", () => {
    const repo = newRepo();
    const empty = join(scratch, "empty-harness.json");
    writeFileSync(empty, JSON.stringify({ stages: [], entries: [] }));
    assert.equal(run(["trim", repo, "--moved", "CLAUDE.md#3"]).code, 3); // no --board
    assert.equal(run(["import", repo, "--harness", empty, "--file", "../outside.md"]).code, 3);
    assert.equal(run(["import", repo, "--harness", join(scratch, "nope.json")]).code, 3);
    assert.equal(run(["nonsense"]).code, 3);
  });
});
