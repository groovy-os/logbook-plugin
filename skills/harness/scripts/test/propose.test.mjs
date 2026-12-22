// When the harness learns (logbook LOG-223): the same kind of failure sent back
// twice becomes one add or edit candidate citing both; a rule that contradicts
// another, or the code, becomes an edit or a retirement; with no harness,
// nothing. And build, review and ux say what they report and propose, only when
// their stage printed rules and the session lists the tool.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { conflictProposal, entryVersions, repeatedFailures, reviewFindings } from "../harness-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS = join(HERE, "..", "..", "..");
const LEARN = join(HERE, "..", "harness-learn.mjs");
const read = (...p) => readFileSync(join(SKILLS, ...p), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

const HARNESS = "# Review\n\n## Migrations\n\n*rule #9 · v3 · tier: must*\n\nNever edit a committed migration.\n";
const comment = (ref, round, mustFix, { verdict = "CHANGES REQUESTED", association = "MEMBER" } = {}) => ({
  authorAssociation: association,
  body: [
    `## Review — ${ref} — round ${round}`,
    "",
    `**Verdict: ${verdict}**`,
    "",
    "### Must fix (blocks readiness)",
    ...mustFix.map((m) => `- ${m}`),
    "",
    "### Should consider (non-blocking)",
    "- `a.ts:1` — a nit [kind: nit]",
  ].join("\n"),
});
const pr = (number, ...comments) => ({ number, comments });
const candidates = (prs, harness = HARNESS) => repeatedFailures({ findings: reviewFindings(prs), harness });

test("two send-backs of one kind yield one add candidate citing both rounds", () => {
  const got = candidates([
    pr(12, comment("LOG-4", 1, ["`a.ts:3` — no 404 test [kind: missing-tenancy-test]"]), comment("LOG-4", 2, ["`b.ts:8` — still no 404 test [kind: missing-tenancy-test]"])),
  ]);
  assert.deepEqual(got, [
    {
      action: "add",
      failure: "missing-tenancy-test",
      evidence: [
        { kind: "review", ref: "LOG-4", quote: "Round 1 of PR #12: `a.ts:3` — no 404 test" },
        { kind: "review", ref: "LOG-4", quote: "Round 2 of PR #12: `b.ts:8` — still no 404 test" },
      ],
    },
  ]);
});

test("a failure a rule already covers is an edit of that rule, at the version loaded", () => {
  const got = candidates([
    pr(12, comment("LOG-4", 1, ["`d.sql` — edited again [kind: edited-migration · rule #9]"])),
    // the second reviewer named no rule: the kind ties them together
    pr(15, comment("LOG-7", 1, ["`e.sql` — edited after commit [kind: edited-migration]"])),
  ]);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].action, got[0].number, got[0].expected_version], ["edit", 9, 3]);
  assert.deepEqual(got[0].evidence.map((e) => e.ref), ["LOG-4", "LOG-7"]);
});

test("a repeat is of a kind, not of a rule: a broad rule named by two kinds is no repeat, one kind under two rules is", () => {
  const broad = [pr(1, comment("LOG-1", 1, ["x [kind: orange-link · rule #9]"]), comment("LOG-1", 2, ["y [kind: missing-empty-state · rule #9]"]))];
  assert.deepEqual(candidates(broad), []);
  const moved = [pr(1, comment("LOG-1", 1, ["x [kind: k · rule #9]"]), comment("LOG-1", 2, ["y [kind: k · rule #12]"]))];
  assert.deepEqual(candidates(moved).map((c) => [c.action, c.number, c.evidence.length]), [["edit", 12, 2]], "the rule named last");
  const mostly = [pr(1, comment("LOG-1", 1, ["x [kind: k · rule #9]"]), comment("LOG-1", 2, ["y [kind: k · rule #9]"]), comment("LOG-1", 3, ["z [kind: k · rule #12]"]))];
  assert.deepEqual(candidates(mostly).map((c) => c.number), [9], "the rule named most");
});

test("a finding is its whole bullet: wrapped, with sub-points, its tag in backticks or followed by a full stop", () => {
  const shapes = [
    "`a.ts:3` — it wraps\n  onto a second line [kind: k]",
    "`a.ts:3` — lazily wrapped\nwith no indent [kind: k · rule #9]",
    "one line, `[kind: k]`",
    "one line [kind: k].",
    "tag first [kind: k]\n  then more words",
    "a point\n  - and a sub-point\n\n  and a paragraph `[kind: k · rule #9]`.",
    "other spacing [Kind: k, rule #9]",
  ];
  for (const shape of shapes) {
    const [f, ...more] = reviewFindings([pr(1, comment("LOG-1", 1, [shape, "`b.ts:1` — untagged"]))]);
    assert.deepEqual([f?.failure, more.length], ["k", 0], shape);
    assert.ok(!/kind:/i.test(f.quote) && !f.quote.includes("untagged"), f.quote);
  }
  // numbered findings, and a tag naming two rules (the first is the one)
  const numbered = { authorAssociation: "OWNER", body: comment("LOG-1", 1, []).body.replace("### Should", "1. first\n   wraps [kind: a]\n2) second [kind: b · rule #9, #12]\n10. third [kind: c, rules #3 and #4]\n\n### Should") };
  assert.deepEqual(reviewFindings([pr(1, numbered)]).map((f) => [f.failure, f.rule, f.quote]), [["a", null, "first wraps"], ["b", 9, "second"], ["c", 3, "third"]]);
  // a tag quoted mid-sentence is words, not a tag
  assert.deepEqual(reviewFindings([pr(1, comment("LOG-1", 1, ["the text `[kind: x]` is wrong here"]))]), []);
});

test("a huge comment costs nothing: an outsider's is never parsed, a reviewer's is read in one pass", () => {
  const body = `## Review — ${"A-1 ".repeat(16_000)}`;
  const t = performance.now();
  reviewFindings([pr(1, { authorAssociation: "NONE", body }, { authorAssociation: "MEMBER", body }, { authorAssociation: "MEMBER", body: "## Review — ".repeat(5_000) })]);
  assert.ok(performance.now() - t < 200, `${performance.now() - t} ms`);
});

test("a rule of a stage not loaded here is still an edit, with no version to claim", () => {
  const [c] = candidates([pr(1, comment("LOG-1", 1, ["x [kind: k · rule #18]"]), comment("LOG-1", 2, ["y [kind: k · rule #18]"]))]);
  assert.deepEqual([c.action, c.number, "expected_version" in c], ["edit", 18, false]);
});

test("once is not twice: one send-back, one round with two of a kind, or two kinds yield nothing", () => {
  assert.deepEqual(candidates([pr(1, comment("LOG-1", 1, ["x [kind: k]"]))]), []);
  assert.deepEqual(candidates([pr(1, comment("LOG-1", 1, ["x [kind: k]", "y [kind: k]"]))]), []);
  assert.deepEqual(candidates([pr(1, comment("LOG-1", 1, ["x [kind: k]"]), comment("LOG-1", 2, ["y [kind: other]"]))]), []);
});

test("only a send-back by someone who can write to the repo counts, and only its Must fix lines", () => {
  const second = (o) => [pr(1, comment("LOG-1", 1, ["x [kind: k]"]), comment("LOG-1", 2, ["y [kind: k]"], o))];
  assert.equal(candidates(second({})).length, 1);
  assert.deepEqual(candidates(second({ verdict: "READY FOR HUMAN REVIEW" })), []);
  for (const association of ["NONE", "CONTRIBUTOR", undefined, "FIRST_TIMER"]) assert.deepEqual(candidates(second({ association: association ?? "" })), [], String(association));
  // the nit under "Should consider" is in both rounds and never counts; an untagged line has no kind
  assert.deepEqual(candidates([pr(1, comment("LOG-1", 1, ["x"]), comment("LOG-1", 2, ["x"]))]), []);
  assert.deepEqual(candidates([pr(1, { authorAssociation: "OWNER", body: "Just a comment [kind: k]" }), { number: 2 }]), []);
});

test("evidence is what the tool takes: 2 to 10 pieces, the newest, each its own and within 1,000 characters", () => {
  const rounds = Array.from({ length: 13 }, (_, i) => comment("LOG-1", i + 1, [`${"long ".repeat(400)} [kind: k]`]));
  const [c] = candidates([pr(1, ...rounds)]);
  assert.equal(c.evidence.length, 10);
  assert.match(c.evidence.at(-1).quote, /^Round 13 of PR #1: /);
  assert.ok(c.evidence.every((e) => e.quote.length <= 1000));
  assert.equal(new Set(c.evidence.map((e) => e.quote)).size, 10);
});

test("a contradiction yields an edit when new words are given, else a retirement: never silence", () => {
  const rule = { number: 9, quote: "Never edit a committed migration." };
  const other = { where: "rule #14", quote: "Fix a bad migration in place." };
  const edit = conflictProposal({ harness: HARNESS, rule, against: other, body: "New words." });
  assert.deepEqual([edit.action, edit.number, edit.expected_version, edit.body], ["edit", 9, 3, "New words."]);
  const retire = conflictProposal({ harness: HARNESS, rule, against: { where: "scripts/migrate.mjs:4", quote: "// edits are fine" } });
  assert.deepEqual([retire.action, retire.number, "body" in retire], ["retire", 9, false]);
  assert.match(retire.reason, /#9 contradicts scripts\/migrate\.mjs:4/);
  assert.deepEqual(retire.evidence, [
    { kind: "session", quote: "Rule #9: Never edit a committed migration." },
    { kind: "session", quote: "scripts/migrate.mjs:4: // edits are fine" },
  ]);
  const long = conflictProposal({ harness: HARNESS, rule: { number: 9, quote: "a ".repeat(400) }, against: other });
  assert.ok(long.evidence.every((e) => e.quote.length <= 300));
  for (const bad of [{ rule: { number: 0, quote: "x" }, against: other }, { rule, against: { where: "", quote: "x" } }, { rule, against: { where: "a:1", quote: " " } }, {}])
    assert.throws(() => conflictProposal({ harness: HARNESS, ...bad }), /needs/);
});

test("no harness, nothing emitted", () => {
  const prs = [pr(1, comment("LOG-1", 1, ["x [kind: k]"]), comment("LOG-1", 2, ["y [kind: k]"]))];
  for (const none of ["", "> **Harness unavailable.** Logbook did not answer in time.", "> **Harness not loaded.** x", "# Review\n\n*No entries in this stage yet.*\n"]) {
    assert.deepEqual(candidates(prs, none), [], none);
    assert.equal(conflictProposal({ harness: none, rule: { number: 9, quote: "q" }, against: { where: "a:1", quote: "r" } }), null);
  }
  assert.deepEqual([...entryVersions(HARNESS)], [[9, 3]]);
});

// The runner, with a stand-in `gh` and a stand-in loader.
const run = (args, { prs = [], view = { number: 3, comments: [] }, harness = HARNESS, ghFails = false, needRepo = "", input = "", all = false } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "harness-learn-"));
  try {
    writeFileSync(join(dir, "list.json"), JSON.stringify(prs));
    writeFileSync(join(dir, "view.json"), JSON.stringify(view));
    writeFileSync(join(dir, "gh"), `#!/bin/sh\n${needRepo ? `case "$*" in *"--repo ${needRepo}"*) ;; *) echo no repo >&2; exit 1;; esac\n` : ""}${ghFails ? "echo nope >&2; exit 1" : `[ "$2" = list ] && cat "${dir}/list.json" || cat "${dir}/view.json"`}\n`);
    chmodSync(join(dir, "gh"), 0o755);
    writeFileSync(join(dir, "load.mjs"), `process.stdout.write(process.argv[2] === "core" ? "" : ${JSON.stringify(harness)});`);
    const r = spawnSync(process.execPath, [LEARN, ...args], {
      input,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, HARNESS_LEARN_LOADER: join(dir, "load.mjs") },
    });
    assert.equal(r.status, 0, r.stderr);
    return all ? r.stdout + r.stderr : r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("harness-learn repeats: reads this pull request and the recent ones, prints the candidates", () => {
  const other = pr(12, comment("LOG-4", 1, ["x [kind: k]"]));
  const mine = pr(3, comment("LOG-5", 1, ["y [kind: k]"]));
  const out = JSON.parse(run(["repeats", "--pr", "3"], { prs: [other], view: mine }));
  assert.deepEqual(out.map((c) => c.evidence.map((e) => e.ref)), [["LOG-5", "LOG-4"]]);
  // this pull request is in the recent list too: counted once
  assert.equal(run(["repeats", "--pr", "3"], { prs: [mine], view: mine }), "[]\n");
  // a repeat this pull request had no part in is not this review's to file
  const old = pr(9, comment("LOG-8", 1, ["a [kind: z]"]), comment("LOG-8", 2, ["b [kind: z]"]));
  assert.equal(run(["repeats", "--pr", "3"], { prs: [old], view: mine }), "[]\n");
});

test("harness-learn kinds: the slugs already in use, most used first; --repo names the repo", () => {
  const prs = [pr(12, comment("LOG-4", 1, ["x [kind: b-kind]", "y [kind: a-kind]"])), pr(9, comment("LOG-2", 1, ["z [kind: a-kind · rule #9]"]))];
  assert.equal(run(["kinds"], { prs }), "a-kind\nb-kind\n");
  assert.equal(run(["kinds"], { prs: [] }), "none yet\n");
  assert.equal(run(["kinds"], { prs, harness: "" }), "none yet\n");
  assert.match(run(["args", "--repo", "o/r", "--pr", "3"], {}), /not checked/);
  assert.equal(run(["repeats", "--pr", "3", "--repo", "groovy-os/logbook"], { needRepo: "groovy-os/logbook" }), "[]\n");
  for (const bad of ["--help", "a b", "x"]) assert.match(run(["repeats", "--pr", "3", "--repo", bad]), /not checked: --repo/);
});

test("harness-learn kinds --pr: this pull request's own rounds count too, however old it is", () => {
  const mine = pr(3, comment("LOG-5", 1, ["y [kind: mine]"]));
  assert.equal(run(["kinds", "--pr", "3"], { prs: [pr(90, comment("LOG-6", 1, ["z [kind: theirs]"]))], view: mine }), "mine\ntheirs\n");
  assert.equal(run(["kinds", "--pr", "3"], { prs: [mine], view: mine }), "mine\n");
});

test("harness-learn refuses an argument it doesn't know, so a mistyped --repo never reads another repo", () => {
  for (const args of [["repeats", "--pr", "3", "--repo=o/r"], ["repeats", "--pr=3"], ["kinds", "o/r"], ["repeats", "--pr", "3", "--repo"], ["conflict", "x"]])
    assert.match(run(args), /^harness-learn: not checked: /, args.join(" "));
});

test("harness-learn says how many findings of the latest round it couldn't read a tag on", () => {
  const view = pr(3, comment("LOG-5", 1, ["old, untagged"]), comment("LOG-5", 2, ["a [kind: k]", "b **[kind: k]**", "c"]));
  assert.match(run(["repeats", "--pr", "3"], { view, all: true }), /^harness-learn: 2 of 3 Must fix findings in round 2 have no tag it can read/m);
  assert.doesNotMatch(run(["repeats", "--pr", "3"], { view: pr(3, comment("LOG-5", 1, ["a [kind: k]"])), all: true }), /harness-learn:/);
});

test("harness-learn says when no harness loaded where it ran, so [] is never mistaken for checked", () => {
  for (const args of [["repeats", "--pr", "3"], ["kinds"]])
    assert.match(run(args, { harness: "", all: true }), /^harness-learn: no harness loaded in this folder/m, args[0]);
  const input = JSON.stringify({ rule: { number: 9, quote: "a" }, against: { where: "x.ts:1", quote: "d" } });
  assert.match(run(["conflict"], { harness: "", input, all: true }), /^null\nharness-learn: no harness loaded in this folder/);
});

test("harness-learn never fails a review: no harness, no gh, bad arguments", () => {
  assert.equal(run(["repeats", "--pr", "3"], { harness: "" }), "[]\n");
  assert.match(run(["repeats", "--pr", "3"], { ghFails: true }), /^harness-learn: not checked: /);
  assert.match(run(["repeats"]), /^harness-learn: not checked: /);
  assert.match(run(["conflict"], { input: "not json" }), /^harness-learn: not checked: /);
});

test("harness-learn conflict: the arguments for the tool, from JSON on stdin", () => {
  const input = JSON.stringify({ rule: { number: 9, quote: "a `b` $(c)" }, against: { where: "x.ts:1", quote: "d" } });
  const out = JSON.parse(run(["conflict"], { input }));
  assert.deepEqual([out.action, out.number, out.evidence[0].quote], ["retire", 9, "Rule #9: a `b` $(c)"]);
});

// ── The prose ──────────────────────────────────────────────────────

const SHARED = "../_shared/harness-learning.md";
const STAGE = { build: "build", review: "review", ux: "design" };

for (const [skill, stage] of Object.entries(STAGE)) {
  test(`${skill}: reports the rules it cited or found broken, and proposes; no harness, no change`, () => {
    const text = flat(read(skill, "SKILL.md"));
    const at = text.search(/(\*\*|## )Tell the harness what you learned/);
    assert.ok(at > 0, "the section is there");
    const part = text.slice(at, at + 2600);
    assert.match(part, /Only when the (build|review|design) stage printed rules/);
    assert.ok(part.includes(SHARED));
    assert.match(part, new RegExp(`\`stage: "${stage}"\``));
    assert.match(part, /`cited`/);
    assert.match(part, /`broken`/);
    assert.match(part, /contradicts/);
    assert.match(part, /No harness, no change/);
  });
}

test("review: a send-back is tagged with its kind, checked for a repeat, and proposed citing both", () => {
  const text = flat(read("review", "SKILL.md"));
  assert.match(text, /\[kind: <slug>\]/);
  assert.match(text, /\[kind: <slug> · rule #9\]/);
  assert.match(text, /harness-learn\.mjs" repeats --pr <num>/);
  assert.match(text, /propose_harness_change/);
  assert.match(text, /HARNESS PROPOSALS:/);
});

test("the shared rules: per tool, never decided or applied by the skill, never fatal", () => {
  const text = flat(read("_shared", "harness-learning.md"));
  assert.match(text, /only when this session lists `report_harness_usage`/i);
  assert.match(text, /only when this session lists `propose_harness_change`/i);
  assert.match(text, /never test by calling/i);
  assert.match(text, /Never call `decide_harness_proposal`/);
  assert.match(text, /list_harness_proposals/);
  assert.match(text, /never fails/);
  assert.match(text, /No secrets and no customer data/);
});

test("loop: a builder and a reviewer may call the two harness tools, said the same everywhere it says who writes", () => {
  const loop = read("loop", "SKILL.md");
  const TOOLS = "`report_harness_usage` and `propose_harness_change`";
  const lines = loop.split("\n").filter((l) => /read-only against logbook/.test(l));
  assert.equal(lines.length, 3, "the single-writer rule, the reviewer's session, and who sends the verdict");
  for (const line of lines) assert.ok(line.includes(TOOLS), line.slice(0, 120));
  const single = lines.find((l) => l.startsWith("**Single-writer rule.**"));
  assert.match(single, /builder or a reviewer may also call/);
  assert.match(flat(loop), /harness proposals/i);
});

test("review: tags only when there is a harness and the tool to propose with; which session id, when", () => {
  const text = flat(read("review", "SKILL.md"));
  assert.match(text, /only when the review stage printed rules and this session lists `propose_harness_change`/);
  assert.match(text, /harness-learn\.mjs" kinds --pr <num>/);
  assert.match(text, /Dispatched, the `session` is the Claude session id/);
  assert.match(text, /asked directly, the one you report the verdict under/);
});

test("the shared rules: nothing to report is no call, a retired rule is an add, and where a reviewer says what it couldn't", () => {
  const text = flat(read("_shared", "harness-learning.md"));
  assert.match(text, /Nothing cited and nothing broken: skip the call/);
  assert.match(text, /has been retired since: file an `add`/);
  assert.match(text, /A reviewer has no such list/);
});
