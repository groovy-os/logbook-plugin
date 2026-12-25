// Each work skill loads only its own stage of the harness, says to carry on
// exactly as before when the loader prints nothing, or only its "Harness
// unavailable" or "Harness not loaded" line, and build and review cite
// rule numbers. The four stage skills each load one stage. These read the
// SKILL.md files: the skills are prose, and this keeps the prose honest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGE_SKILLS, DEFAULT_STAGE_KEYS, mismatchNote } from "../harness-rules.mjs";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (name) => readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
const LOAD_RE = /node "<skill dir>\/\.\.\/harness\/scripts\/harness-load\.mjs" ([a-z-]+)/g;
const loads = (text) => [...text.matchAll(LOAD_RE)].map((m) => m[1]);

// The loader's mismatch line opens with this; every skill names it in its guard.
const NOT_LOADED = "Harness not loaded";

test("the loader's mismatch line is the one the skills name", () => {
  assert.ok(mismatchNote("https://evil.example", "https://www.logbk.dev").startsWith(`> **${NOT_LOADED}.**`));
});

// The skill → stage map, from the stage → skills map the loader documents.
const SKILL_STAGE = Object.fromEntries(Object.entries(STAGE_SKILLS).flatMap(([stage, skills]) => skills.map((s) => [s, stage])));

test("the seven work skills and their stages", () => {
  assert.deepEqual(SKILL_STAGE, { ideate: "plan", plan: "plan", add: "plan", autopilot: "plan", build: "build", ux: "design", review: "review" });
});

// Autopilot works with nobody watching, so a harness it can't load stops it
// instead of being skipped. Its own guard is pinned in
// skills/autopilot/scripts/test/skills-autopilot.test.mjs.
const STOPS_WITHOUT = ["autopilot"];

for (const [skill, stage] of Object.entries(SKILL_STAGE)) {
  test(`${skill} loads the ${stage} stage, and only it`, () => {
    const text = read(skill);
    const stages = loads(text);
    assert.ok(stages.length >= 1, `${skill} runs the loader`);
    assert.deepEqual([...new Set(stages)], [stage]);
  });

  if (STOPS_WITHOUT.includes(skill)) continue;

  test(`${skill} with no harness: the step is skipped and the skill runs as before`, () => {
    const text = read(skill);
    // The guard sits with the loader step: nothing printed → skip, exactly as before.
    const at = text.search(LOAD_RE);
    const step = text.slice(at, at + 1200).replace(/\s+/g, " ");
    assert.match(
      step,
      /If it prints nothing \(the board has no harness\) or only a "Harness unavailable" line \(it can't be loaded and there is no cached copy\) or a "Harness not loaded" line \(the repo's `\.logbook\/logbook\.json` names a server your key isn't for\): skip/,
    );
    assert.ok(step.includes(`"${NOT_LOADED}"`));
    assert.match(step, /exactly as/);
    // The stale copy is named, so a skill never mistakes it for a fresh one.
    assert.match(step, /cached copy … \(stale\)/);
  });
}

test("build and review cite the rule numbers they applied or found broken", () => {
  const build = read("build");
  assert.match(build, /\*\*Harness rules\*\* line naming, by number, each rule you applied/);
  assert.match(build, /\*\*Harness rules:\*\* <only when the build stage printed rules/);
  assert.match(build, /No harness, no line\./);

  const review = read("review");
  assert.match(review, /A broken rule is a Must fix that names it by number/);
  assert.match(review, /### Harness rules\n- Checked: #3, #12 · Broken: #9/);
  assert.match(review, /with no harness, leave it out and the comment is exactly as before/);
});

test("the plan-stage skills read the product docs", () => {
  for (const skill of ["ideate", "add", "plan", "harness-plan"]) assert.match(read(skill), /`product\.md`/, skill);
});

test("four stage skills, one stage each, never design-ux", () => {
  for (const stage of DEFAULT_STAGE_KEYS) {
    const name = `harness-${stage}`;
    assert.ok(existsSync(join(SKILLS, name, "SKILL.md")), name);
    const text = read(name);
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: `));
    assert.deepEqual(loads(text), [stage]);
    assert.match(text, /It prints nothing/);
    assert.match(text, /"Harness unavailable"/);
    // The mismatch line is handled like no harness: carry on exactly as before.
    const bullet = text.replace(/\s+/g, " ").match(/\*\*It prints only a "Harness not loaded" line\*\*: [^*]+/);
    assert.ok(bullet, `${name} names the "${NOT_LOADED}" line`);
    assert.match(bullet[0], /\.logbook\/logbook\.json/);
    assert.match(bullet[0], /Carry on exactly as you would have/);
  }
  assert.ok(!existsSync(join(SKILLS, "harness-design-ux")));
  for (const skill of [...Object.keys(SKILL_STAGE), ...DEFAULT_STAGE_KEYS.map((s) => `harness-${s}`)])
    assert.ok(!loads(read(skill)).includes("design-ux"), skill);
});
