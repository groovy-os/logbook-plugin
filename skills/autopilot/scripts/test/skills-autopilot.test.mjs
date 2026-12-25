// logbook:autopilot is followed at night by an agent with nobody to ask, so
// what its SKILL.md says is the behaviour. These read the prose, like
// skills/harness/scripts/test/skills-run.test.mjs, and hold it against the
// constants in autopilot-rules.mjs: a number changed in one place only fails.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BEFORE_APPROVAL, FIX_ROUND_CAP, NEXT_WORDS, PLAN_TOOLS, QUIET_HOURS, sizeNeeds, STAGES, WAIT_INTERVAL_MINUTES, WAIT_LIMIT_HOURS } from "../autopilot-rules.mjs";

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = join(SKILL_DIR, "..", "..");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf8");
const skill = read("skills", "autopilot", "SKILL.md");
const format = read("skills", "autopilot", "references", "plan-format.md");
const critic = read("skills", "autopilot", "references", "critique-brief.md");
const flat = (text) => text.replace(/\s+/g, " ");
const WORDS = { 2: "two", 3: "three", 10: "ten", 12: "twelve" };

// One section, from its heading to the next heading of that level or above.
const section = (heading, mark = "##", text = skill) => {
  const at = text.indexOf(`\n${mark} ${heading}\n`);
  assert.ok(at >= 0, `there is a "${heading}" section`);
  const rest = text.slice(at + `\n${mark} ${heading}\n`.length);
  const end = rest.search(new RegExp(`^#{2,${mark.length}} `, "m"));
  return flat(end < 0 ? rest : rest.slice(0, end));
};
const stage = (key) => section(`${STAGES.indexOf(key) + 1}. ${key}`, "###");

// ---------------------------------------------------------------------------
// The command and the stages

test("the skill is a command that takes a ref, and its description says what it won't do", () => {
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/)[1];
  assert.match(front, /^name: autopilot$/m);
  assert.match(front, /^argument-hint: LOG-NN$/m);
  assert.match(front, /never in the terminal/);
  assert.match(front, /never merges/);
});

test("the stages stand in order, each with what goes in, what comes out, when it is done and what to do when it fails", () => {
  const headings = [...skill.matchAll(/^### \d+\. (\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings, [...STAGES]);
  for (const key of STAGES) {
    const text = stage(key);
    assert.match(text, /\*\*In:\*\*/, `${key}: in`);
    assert.match(text, /\*\*Out(:\*\*| and done when:\*\*)/, `${key}: out`);
    assert.match(text, /[Dd]one when/, `${key}: done when`);
    assert.match(text, /\*\*If (it fails|one fails|a check fails|the report fails):\*\*/, `${key}: when it fails`);
  }
  // The key list in the reporting section is the same, in the same order.
  assert.ok(section("Reporting a stage").includes(STAGES.map((k) => `\`${k}\``).join(", ")));
});

test("the plan's stages in the format file are the same seven", () => {
  const table = format.slice(format.indexOf("| key |"));
  assert.deepEqual([...table.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]), [...STAGES]);
});

test("every stage is reported at its start and end; before a plan is stored, as steps", () => {
  const text = section("Reporting a stage");
  assert.match(text, /Report each when it starts and when it ends/);
  assert.match(text, /`stages: \[\{key, state, evidence\}\]` with `plan_version`/);
  assert.match(text, /\*\*Before that, the server has nowhere to put a stage\.\*\*/);
  assert.match(text, /\*\*`state: "ready_for_review"` is said once, in package\.\*\*/);
  assert.match(stage("package"), /`package` done, `state: "ready_for_review"`, `session_ended: true`/);
  assert.match(stage("verify"), /The run's state stays `working`/);
});

// ---------------------------------------------------------------------------
// The plan

test("the plan is stored before any code changes", () => {
  assert.match(section("What binds you"), /\*\*No code changes before a plan is stored, and none while it waits for approval\.\*\*/);
  assert.match(stage("plan"), /\*\*The plan is stored before any code changes\.\*\*/);
  assert.match(stage("research"), /\*\*Nothing in the repository changes in this stage\.\*\*/);
  assert.match(section("When Logbook can't be reached"), /\*\*The claim, or `write_plan`:\*\* nothing goes ahead without them/);
});

test("the size table says what the rules say", () => {
  const text = section("Sizes");
  assert.deepEqual([sizeNeeds("S").plan, sizeNeeds("S").critique], ["short", false]);
  assert.match(text, /\| S \| short \| none \|/);
  assert.deepEqual([sizeNeeds("M"), sizeNeeds("L")].map((n) => [n.plan, n.critique]), [["full", true], ["full", true]]);
  assert.match(text, /\| M, L \| full \| one, by a fresh agent \|/);
  assert.equal(sizeNeeds("XL").refused, true);
  assert.match(text, /\| XL \| \*\*refused\*\* \| \|/);
  assert.match(text, /where they differ, the larger/);
});

test("the critique may cut and may not add, and never costs a criterion", () => {
  const text = stage("plan");
  assert.match(text, /\*\*Medium and large: one critique by a fresh agent\*\*/);
  assert.match(text, /\*\*It may cut, never add\.\*\*/);
  assert.match(text, /A cut never removes an acceptance criterion/);
  assert.match(text, /\*\*One critique, one revision, then go on\.\*\*/);
  assert.match(flat(critic), /You may cut scope\. You may not add any/);
  assert.match(flat(critic), /change no file, write nothing to Logbook, start no other agent/);
});

test("an extra-large log is refused with the reason, before it is claimed, and pointed to ideate", () => {
  const text = section("Sizes");
  assert.match(text, /\*\*An extra-large log is refused, before it is claimed\.\*\*/);
  assert.match(text, /LOG-N is extra large \(<why>\)/);
  assert.match(text, /`\/logbook:ideate LOG-N`/);
  assert.match(stage("readiness"), /\*\*Stop here, unclaimed\*\*.*when "Sizes" refuses it/);
});

// ---------------------------------------------------------------------------
// Waiting

test("a plan that waits stops the run after planning, and only the newest reply's approval ends the wait", () => {
  const text = section("When the plan waits");
  assert.match(text, /`approval: "waiting"` means you stop after planning: no code changes, no branch pushed, no `build` stage started/);
  assert.match(text, /`state: "waiting_on_person"`/);
  assert.match(text, /`approved`: `state: "working"`, and on to \*\*build\*\*/);
  assert.match(text, /`sent_back`: go back to \*\*plan\*\* for a new version/);
  assert.match(text, /\*\*No answer is never a yes\.\*\*/);
  assert.match(text, /names an older version decides nothing about this one/);
  assert.match(text, /An open question does not make you wait; only a plan does\./);
  assert.match(stage("build"), /\*\*In:\*\* a version whose `approval` is `approved` or `not_needed`/);
});

test("the interval and the limit in the text are the ones in the rules", () => {
  const text = section("When the plan waits");
  assert.ok(text.includes(`Wait ${WORDS[WAIT_INTERVAL_MINUTES]} minutes, in the foreground`));
  assert.ok(text.includes(`**${WAIT_LIMIT_HOURS} hours** from when the version was written`));
  assert.ok(text.includes(`Stopped waiting after ${WAIT_LIMIT_HOURS} hours`));
  assert.ok(text.includes(`count the ${WORDS[WAIT_LIMIT_HOURS]} hours yourself`));
  assert.match(text, /Never schedule a wake-up, and never end your turn instead/);
  assert.match(text, /`do=report`/);
  assert.match(text, /`do=last-report`/);
  assert.ok(section("Two agents, one log").includes(`not heard from for ${QUIET_HOURS} hours`));
});

test("each word the script can answer has its row, and no other", () => {
  const rows = [...skill.slice(skill.indexOf("| `next=` |"), skill.indexOf("\n4. Read what")).matchAll(/^ {3}\| `([a-z-]+)(?::<key>)?` \|/gm)].map((m) => m[1]);
  assert.deepEqual([...rows].sort(), [...NEXT_WORDS].sort());
});

test("the commands in the text are ones the script takes", () => {
  const cli = read("skills", "autopilot", "scripts", "autopilot.mjs");
  const used = [...skill.matchAll(/autopilot\.mjs" (\w+) ([^\n]+)/g)];
  assert.deepEqual(used.map((m) => m[1]).sort(), ["next", "wait"]);
  for (const [, , args] of used) for (const flag of args.match(/--[a-z-]+/g)) assert.ok(cli.includes(`"${flag}"`), flag);
  for (const flag of skill.match(/--(sent-back-at|no-plan)/g)) assert.ok(cli.includes(`"${flag}"`), flag);
  // The example names the stages in their order.
  assert.deepEqual(used[0][2].match(/--stages (\S+)/)[1].split(",").map((s) => s.split("=")[0]), [...STAGES]);
});

// ---------------------------------------------------------------------------
// Nobody to ask

test("nobody answers in the terminal: no question there, no dialog, no ended turn", () => {
  const text = section("What binds you");
  assert.match(text, /\*\*Nobody answers in the terminal\.\*\* Never ask there, never open a question dialog or plan mode, and never end your turn while a stage is open or a plan waits/);
  assert.match(text, /\*\*A person's message is direction; an agent's is information\.\*\*/);
  assert.match(text, /\*\*Your brief wins\.\*\*/);
  assert.match(text, /It never loosens rules 2 to 6\./);
});

test("a person's decision is asked on the run, the rest carries on, and what went unanswered is listed", () => {
  const text = section("A decision only a person can make");
  assert.match(text, /Ask on the run: `report_run`'s `questions`/);
  assert.match(text, /yours as `recommended`/);
  assert.match(text, /\*\*carry on with everything that does not depend on the answer\*\*/);
  assert.match(text, /can't be undone \(rule 5\) \| leave that part out/);
  assert.match(stage("package"), /\*\*Assumed\*\* \(every question still unanswered, with what you assumed\)/);
});

test("it never merges, closes, forces, or does what can't be undone", () => {
  const text = section("What binds you");
  assert.match(text, /\*\*You never merge, never close the log, never force a push\*\*/);
  assert.match(text, /\*\*Never do, or guess at, what can't be undone\.\*\*/);
  assert.match(text, /leave the act to a person, and list it under \*\*Not done\*\*, even when the log asks for it/);
  assert.match(stage("package"), /Leave the log open and the pull request unmerged/);
});

// ---------------------------------------------------------------------------
// Review

test("a fresh reviewer, at most three fix rounds, and the cap leaves the pull request open", () => {
  const text = stage("review");
  assert.match(text, /\*\*You never review your own work\.\*\*/);
  assert.match(text, /Start a \*\*new\*\* agent with `logbook:review`/);
  assert.ok(text.includes(`**At most ${WORDS[FIX_ROUND_CAP]} fix rounds.**`));
  assert.match(text, /report what is unresolved/);
  assert.match(text, /\*\*leave it open\*\*, and stop as \"Stopping\" says\. No fourth fix\./);
});

// ---------------------------------------------------------------------------
// By reference

test("the build, review and loop rules are named by file and heading, and each is there", () => {
  const table = skill.slice(skill.indexOf("| File |"), skill.indexOf("**Check the tools**"));
  const files = [...table.matchAll(/`(\.\.\/[^`]+\.md)`/g)].map((m) => m[1]);
  assert.deepEqual(files, ["../build/SKILL.md", "../loop/SKILL.md", "../_shared/run-session.md", "../_shared/board.md"]);
  for (const f of files) assert.ok(existsSync(resolve(SKILL_DIR, f)), f);
  for (const m of skill.matchAll(/\]\((references\/[^)]+)\)/g)) assert.ok(existsSync(join(SKILL_DIR, m[1])), m[1]);

  const loop = read("skills", "loop", "SKILL.md");
  assert.match(loop, /Step 1\.5/);
  assert.match(loop, /Reporting the review into the run/);
  assert.ok(loop.includes("Step 3 — The per-unit loop"));
  const build = read("skills", "build", "SKILL.md");
  for (const name of ["Reporting into the run", "Others on the run", "Messages to the run", "Handoff"]) assert.ok(build.includes(name), name);
  for (let n = 1; n <= 9; n++) assert.match(build, new RegExp(`^${n}\\. \\*\\*`, "m"), `build step ${n}`);
});

test("none of the build, review or loop text is copied", () => {
  const mine = new Set(flat([skill, format, critic].join(" ")).split(/(?<=[.:;]) /).filter((s) => s.length >= 60));
  for (const name of ["build", "review", "loop"]) for (const s of flat(read("skills", name, "SKILL.md")).split(/(?<=[.:;]) /)) assert.ok(!mine.has(s), `${name}: ${s}`);
});

// ---------------------------------------------------------------------------
// Without plan tools, without a harness

test("without the plan tools it says so and follows the build skill", () => {
  const text = section("Before the first stage");
  for (const tool of PLAN_TOOLS) assert.ok(text.includes(`\`${tool}\``), tool);
  assert.match(text, /never by calling one/);
  assert.match(text, /> Autopilot: this Logbook has no plan tools, so LOG-N is built with logbook:build, with no stored plan\./);
  assert.match(text, /follow `\.\.\/build\/SKILL\.md` from its Step 0 to its Handoff/);
  assert.match(text, /and the \*\*review\*\* stage still hold/);
});

test("a harness that can't be loaded stops the run; no harness changes nothing", () => {
  const text = stage("readiness");
  assert.match(text, /harness-load\.mjs" plan/);
  assert.match(text, /\*\*Nothing is printed:\*\*.*there is no harness, and everything runs exactly as without one/);
  assert.match(text, /\*\*Only a "Harness unavailable" or a "Harness not loaded" line:\*\*.*the log is not ready/);
  assert.match(text, /Do not write criteria yourself/);
});

test("three things a run can lose: nothing goes out before the claim, a new session loads the rules, an approval isn't thrown away", () => {
  assert.match(section("Reporting a stage"), /\*\*Nothing is reported before the claim:\*\*/);
  assert.match(section("Find your place"), /a new or compacted session runs build Step 0 again before it changes code/);
  assert.match(stage("plan"), /Read `plan\.approval` once more just before you store it/);
});

test("the stages a waiting plan allows are the ones before build", () => {
  assert.deepEqual([...BEFORE_APPROVAL], ["readiness", "research", "plan"]);
  assert.match(section("Reporting a stage"), /`build` and later are refused until that version may be built/);
});

// ---------------------------------------------------------------------------
// The README and the release

test("the README has the command and the numbers the rules have", () => {
  const readme = read("README.md");
  assert.match(readme, /^\| `\/logbook:autopilot LOG-N` \| .+ \| .+ \|$/m);
  const text = section("Autopilot: one log, nobody to ask", "##", readme);
  assert.ok(text.includes(STAGES.join(" → ")));
  assert.ok(text.includes(`every ${WORDS[WAIT_INTERVAL_MINUTES]} minutes`));
  assert.ok(text.includes(`after ${WAIT_LIMIT_HOURS} hours`));
  assert.ok(text.includes(`At most ${WORDS[FIX_ROUND_CAP]} fix rounds`));
});

test("the three version fields are the same, and past the release before this skill", () => {
  const plugin = JSON.parse(read(".claude-plugin", "plugin.json"));
  const market = JSON.parse(read(".claude-plugin", "marketplace.json"));
  assert.equal(market.metadata.version, plugin.version);
  assert.equal(market.plugins[0].version, plugin.version);
  const [major, minor] = plugin.version.split(".").map(Number);
  assert.ok(major > 0 || minor >= 25, plugin.version);
});
