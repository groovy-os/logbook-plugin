// The decisions logbook:autopilot does not leave to prose: the stages and
// their order, what each size needs, where a run goes on, the round cap and
// the wait for an approval. All pure functions, and the command line over them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterReview,
  BEFORE_APPROVAL,
  CODE_STAGES,
  FIX_ROUND_CAP,
  NEXT_WORDS,
  nextStep,
  parseStages,
  PLAN_TOOLS,
  QUIET_HOURS,
  sizeNeeds,
  STAGES,
  STEPS_FILE,
  waitFor,
  waitUntil,
  WAIT_CALL_SECONDS,
  WAIT_INTERVAL_MINUTES,
  WAIT_LIMIT_HOURS,
} from "../autopilot-rules.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "autopilot.mjs");
const run = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 20_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const HOUR = 3_600_000;
const T0 = Date.parse("2030-03-01T08:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

const all = (state) => STAGES.map((key) => ({ key, kind: key, state }));
const upTo = (last, then) => {
  const at = STAGES.indexOf(last);
  return STAGES.map((key, i) => ({ key, kind: key, state: i < at ? "done" : i === at ? then : null }));
};
// A plan as a reply gives it: the count is the server's, the list is what the agent typed.
const plan = (approval, stages, more = {}) => ({ approval, stages, count: stages?.length === undefined ? 7 : Math.max(7, stages.length), writtenAt: iso(T0), decidedAt: iso(T0 + 2 * HOUR), ...more });
const next = (approval, stages, more, rest = {}) => nextStep({ plan: plan(approval, stages, more), ...rest }).next;

// ---------------------------------------------------------------------------
// The stages

test("seven stages, in this order", () => {
  assert.deepEqual(STAGES, ["readiness", "research", "plan", "build", "verify", "review", "package"]);
  assert.ok(Object.isFrozen(STAGES));
});

test("only the first three may move before an approval", () => {
  assert.deepEqual(BEFORE_APPROVAL, STAGES.slice(0, STAGES.indexOf("build")));
});

test("the plan tools the skill cannot do without", () => {
  assert.deepEqual(PLAN_TOOLS, ["report_run", "write_plan", "read_plan"]);
});

// ---------------------------------------------------------------------------
// Sizes

test("a small log gets a short plan and no critique; medium and large get both; extra-large is refused", () => {
  assert.deepEqual(sizeNeeds("S"), { size: "S", refused: false, plan: "short", critique: false });
  assert.deepEqual(sizeNeeds("M"), { size: "M", refused: false, plan: "full", critique: true });
  assert.deepEqual(sizeNeeds("L"), { size: "L", refused: false, plan: "full", critique: true });
  assert.deepEqual(sizeNeeds("XL"), { size: "XL", refused: true, plan: null, critique: false });
});

test("two sizes that disagree: the larger one counts, whichever comes first", () => {
  assert.equal(sizeNeeds("S", "L").size, "L");
  assert.equal(sizeNeeds("L", "S").size, "L");
  assert.equal(sizeNeeds("M", "XL").refused, true);
  assert.equal(sizeNeeds(" m ").size, "M");
  assert.equal(sizeNeeds(null, "S", undefined).size, "S");
});

test("no size, or one it doesn't know, is no size: never a small log by default", () => {
  assert.equal(sizeNeeds(), null);
  assert.equal(sizeNeeds("", null), null);
  assert.equal(sizeNeeds("tiny"), null);
  // A word it doesn't know beside one it does is not waved through either.
  assert.equal(sizeNeeds("S", "huge"), null);
});

// ---------------------------------------------------------------------------
// Where a run goes on: every combination

const APPROVALS = [null, "waiting", "approved", "not_needed", "sent_back", "closed", "superseded", "unknown", undefined, ""];
const LISTS = {
  "nothing reported in this run": all(null),
  "readiness started": upTo("readiness", "started"),
  "readiness done": upTo("research", null),
  "research started": upTo("research", "started"),
  "research failed": upTo("research", "failed"),
  "before the code": upTo("plan", "started"),
  "plan done": upTo("build", null),
  "in build": upTo("build", "started"),
  "verify failed": upTo("verify", "failed"),
  "in review": upTo("review", "started"),
  "review skipped": STAGES.map((key) => ({ key, kind: key, state: key === "review" ? "skipped" : "done" })),
  "all done": all("done"),
  // What a hand-typed list can lose.
  "shortened to the first three": all("done").slice(0, 3),
  "without the review": all("done").filter((x) => x.key !== "review"),
  "one stage twice": [...all("done").slice(0, 6), all("done")[0]],
  "a key it doesn't know": [{ key: "bogus", kind: null, state: "done" }],
  "a state it doesn't know": all("done").map((x) => (x.key === "verify" ? { ...x, state: "half" } : x)),
  empty: [],
};
const FULL = new Set(["nothing reported in this run", "readiness started", "readiness done", "research started", "research failed", "before the code", "plan done", "in build", "verify failed", "in review", "review skipped", "all done"]);
// Plans other agents wrote, whole: [the list as typed, whether it has a build, a verify and a review].
const OTHERS = {
  "theirs, nothing reported": ["schema:build,screen:build,tests:verify,eyes:review", true],
  "theirs, in build": ["schema:build=done,screen:build=started,tests:verify,eyes:review", true],
  "theirs, all done": ["schema:build=done,screen:build=done,tests:verify=done,eyes:review=done", true],
  "theirs, no review": ["schema:build,screen:build,tests:verify", false],
  "theirs, no review, all done": ["schema:build=done,screen:build=done,tests:verify=done", false],
  "theirs, without the kinds": ["schema=done,screen=done,tests=done,eyes=done", false],
};
const BEFORE = iso(T0 - HOUR); // asked before the plan was written
const WITH = iso(T0 + HOUR); // after it was written, before a decision on it
const AFTER = iso(T0 + 3 * HOUR); // after the decision too

const everything = function* () {
  const lists = [...Object.entries(LISTS).map(([list, stages]) => [list, stages, 7]), ...Object.entries(OTHERS).map(([list, [text]]) => [list, parseStages(text), text.split(",").length])];
  for (const approval of APPROVALS)
    for (const [list, stages, count] of lists)
      for (const planTools of [true, false])
        for (const gate of [true, false])
          for (const personAskedAt of [null, BEFORE, WITH, AFTER, "yesterday"])
            for (const noteChangesScope of [false, true])
              for (const reviewOpen of [false, true])
                for (const [roundUnread, packaged] of [[false, false], [false, true], [true, false]]) {
                  const given = { planTools, gate, personAskedAt, noteChangesScope, reviewOpen, roundUnread, packaged };
                  yield { approval, list, ...given, got: nextStep({ plan: approval === null ? null : plan(approval, stages, { count }), ...given }) };
                }
};
const told = ({ got, ...c }) => `${JSON.stringify(c)} → ${JSON.stringify(got)}`;
// Whether a person wants something this version doesn't have: asked after it, and, when they approved it, after that.
const wants = (c) => c.personAskedAt === "yesterday" || c.personAskedAt === AFTER || (c.personAskedAt === WITH && c.approval !== "approved") || (c.approval === "approved" && c.noteChangesScope);

test("the only way to code is an approval, or a reply that says none is needed", () => {
  let yes = 0;
  for (const c of everything()) {
    if (!c.got.code) continue;
    yes++;
    // No plan: only when there are no plan tools, and the reply doesn't say this run's plans wait.
    if (c.approval === null) assert.ok(!c.planTools && !c.gate, told(c));
    else assert.ok(["approved", "not_needed"].includes(c.approval) && !wants(c), told(c));
    // Nothing reported in this run: whatever the plan is, and whatever its stages are called, readiness comes first.
    if (c.approval !== null && c.planTools) assert.doesNotMatch(c.list, /nothing reported|^theirs, no review$/, told(c));
    // "Not needed" was said of the run the plan was written in.
    if (c.approval === "not_needed") assert.doesNotMatch(c.list, /nothing reported|^theirs, no review$/, told(c));
    assert.ok(!c.roundUnread, told(c));
  }
  assert.ok(yes > 0);
});

test("the only way to finish is a build, a verify and a review that are done, in a list that is whole", () => {
  let finished = 0;
  for (const c of everything()) {
    if (c.got.next !== "finish" && c.got.next !== "stage:package") continue;
    finished++;
    assert.ok(["approved", "not_needed"].includes(c.approval) && !wants(c), told(c));
    assert.ok(["all done", "theirs, all done"].includes(c.list), told(c));
    assert.ok(!c.reviewOpen && !c.roundUnread, told(c));
    // A plan without a package stage can't say that package is done: the agent does, with its last report's reply.
    if (c.list === "theirs, all done") assert.equal(c.got.next, c.packaged ? "finish" : "stage:package", told(c));
    else assert.equal(c.got.next, "finish", told(c));
  }
  assert.ok(finished > 0);
});

test("a plan without a package stage is packaged all the same, once, before the run finishes", () => {
  const theirs = (text, more) => nextStep({ plan: plan("approved", parseStages(text), { count: text.split(",").length }), ...more });
  const done = OTHERS["theirs, all done"][0];
  const owed = theirs(done);
  assert.deepEqual([owed.next, owed.code, owed.store, owed.rules, owed.steps], ["stage:package", false, false, "build", STEPS_FILE.code]);
  assert.match(owed.why, /no package stage.*report no stage for it.*--packaged/);
  assert.equal(theirs(done, { packaged: true }).next, "finish");
  // Saying so early doesn't skip anything, and a plan that has the stage goes by the stage.
  assert.equal(theirs(OTHERS["theirs, in build"][0], { packaged: true }).next, "stage:screen");
  assert.equal(theirs(done, { packaged: true, reviewOpen: true }).next, "stage:eyes");
  assert.equal(theirs(`${done},wrap:package`, { packaged: true }).next, "stage:wrap");
  assert.equal(theirs(`${done},wrap:package=done`).next, "finish");
  assert.equal(next("approved", all("done")), "finish");
});

test("a version a person approved is never written over, unless they want something it doesn't have", () => {
  for (const c of everything()) {
    if (c.approval !== "approved") continue;
    if (c.got.store) assert.ok(wants(c) && c.planTools, told(c));
    if (!wants(c)) assert.ok(!["new-version", "own-version", "readiness"].includes(c.got.next), told(c));
  }
});

// The rule for a change of scope: it takes another version, and none is written
// before this run has done readiness and research. The plan's own list says
// whether it has. `new-version` goes back to plan; the others start at readiness.
const LOOK = "look:readiness=done,read:research=done,schema:build=started,tests:verify,eyes:review";
const SCOPE_CHANGE = [
  // where the run stands                               approval       the list                      next
  ["no plan yet", null, null, "readiness"],
  ["written, not approved: this run's", "waiting", upTo("build", null), "new-version"],
  ["written, not approved: an earlier session's", "waiting", all(null), "own-version"],
  ["written, needs no approval: this run's", "not_needed", upTo("build", null), "new-version"],
  ["written, needs no approval: only readiness started", "not_needed", upTo("readiness", "started"), "own-version"],
  ["approved, nothing done", "approved", all(null), "own-version"],
  ["approved, only readiness started", "approved", upTo("readiness", "started"), "own-version"],
  ["approved, readiness failed", "approved", upTo("readiness", "failed"), "own-version"],
  ["approved, only readiness done", "approved", upTo("research", null), "own-version"],
  ["approved, research started", "approved", upTo("research", "started"), "own-version"],
  ["approved, research failed", "approved", upTo("research", "failed"), "own-version"],
  ["approved, research skipped", "approved", upTo("build", null).map((x) => (x.key === "research" ? { ...x, state: "skipped" } : x)), "own-version"],
  ["approved, research done but readiness failed", "approved", upTo("plan", null).map((x) => (x.key === "readiness" ? { ...x, state: "failed" } : x)), "own-version"],
  ["approved, research done", "approved", upTo("plan", null), "new-version"],
  ["approved, plan done", "approved", upTo("build", null), "new-version"],
  ["approved, build started", "approved", upTo("build", "started"), "new-version"],
  ["approved, all done", "approved", all("done"), "new-version"],
  ["approved, another agent's stages: nothing done", "approved", parseStages(OTHERS["theirs, nothing reported"][0]), "own-version"],
  ["approved, another agent's stages: build started", "approved", parseStages(OTHERS["theirs, in build"][0]), "own-version"],
  ["approved, another agent's stages, with a research of its own", "approved", parseStages(LOOK), "own-version"],
  ["sent back, research done", "sent_back", upTo("build", null), "new-version"],
  ["sent back, only readiness started", "sent_back", upTo("readiness", "started"), "own-version"],
];

test("a change of scope, wherever the run stands: another version, and never without this run's research", () => {
  for (const [where, approval, stages, expected] of SCOPE_CHANGE) {
    const p = approval && plan(approval, stages, { count: stages.length });
    // Asked in a message, and, on an approved plan, in the note that came with the approval.
    for (const asked of [{ personAskedAt: AFTER }, ...(approval === "approved" ? [{ noteChangesScope: true }] : [])]) {
      const got = nextStep({ plan: p, ...asked });
      assert.deepEqual([got.next, got.code, got.store, got.rules, got.steps], [expected, false, true, "plan", STEPS_FILE.before], `${where}, ${JSON.stringify(asked)}`);
    }
  }
});

test("back to plan is only for a run whose readiness and research are done", () => {
  let seen = 0;
  for (const c of everything()) {
    if (c.got.next !== "new-version") continue;
    seen++;
    for (const key of ["readiness", "research"]) assert.equal(LISTS[c.list]?.find((x) => x.key === key).state, "done", told(c));
  }
  assert.ok(seen > 0);
});

test("an approval with a note is an approval; what was asked before the decision is part of it", () => {
  const at = (personAskedAt, more = {}) => nextStep({ plan: plan("approved", upTo("build", null)), personAskedAt, ...more });
  assert.equal(at(iso(T0 + 2 * HOUR)).next, "stage:build", "the decision's own note");
  assert.equal(at(WITH).next, "stage:build", "a message sent while it waited");
  assert.equal(at(AFTER).next, "new-version", "a message sent after the approval");
  // Only a note that changes the scope costs the approval, and the answer says to tell the person.
  const scope = at(null, { noteChangesScope: true });
  assert.deepEqual([scope.next, scope.store, scope.code], ["new-version", true, false]);
  assert.match(scope.why, /needs an approval of its own: say so on the run, and why/);
  // It is about an approval: a version that waits has no such note yet, so it can't go round again.
  assert.equal(nextStep({ plan: plan("waiting", upTo("build", null)), noteChangesScope: true }).next, "wait");
  // A request nobody can place in time is not dropped.
  assert.equal(nextStep({ plan: plan("approved", upTo("build", null), { decidedAt: undefined }), personAskedAt: WITH }).next, "new-version");
});

test("a list that isn't the whole plan is held, whatever the approval; a wait stays a wait", () => {
  for (const c of everything()) {
    if (c.approval === null || FULL.has(c.list) || c.list.startsWith("theirs") || !c.planTools) continue;
    assert.equal(c.got.next, c.approval === "waiting" && !wants(c) ? "wait" : "hold", told(c));
  }
});

test("only a plan that is kept has to have the right shape", () => {
  const theirs = (approval, text, more) => nextStep({ plan: plan(approval, parseStages(text), { count: text.split(",").length }), ...more });
  for (const [list, [text]] of Object.entries(OTHERS)) {
    // Nobody approved it: this run writes its own, whatever that one looks like.
    for (const approval of ["not_needed", "sent_back", "closed"]) assert.equal(theirs(approval, text).next, "own-version", `${approval}, ${list}`);
    assert.equal(theirs("approved", text, { personAskedAt: AFTER }).next, "own-version", list);
  }
  // Approved, and nothing reported in this run: readiness first, though the plan has no such stage. Then it is kept.
  const first = theirs("approved", "schema:build,screen:build,tests:verify,eyes:review");
  assert.deepEqual([first.next, first.code, first.store, first.rules], ["keep-plan", false, false, "plan"]);
  const then = theirs("approved", "schema:build=started,screen:build,tests:verify,eyes:review");
  assert.deepEqual([then.next, then.code], ["stage:schema", true]);
  // Approved without a review: only a person can change that, so it doesn't wait twenty minutes to find out.
  const none = theirs("approved", "schema:build,screen:build,tests:verify");
  assert.deepEqual([none.next, none.code, none.store], ["stop", false, false]);
  assert.match(none.why, /no review stage/);
  // Kinds left out are the agent's slip: asked again, with what to add.
  const slip = theirs("approved", "schema,screen,tests,eyes");
  assert.equal(slip.next, "hold");
  assert.match(slip.why, /key:kind=state/);
});

test("a round whose asks could not be read is asked again, not built past", () => {
  for (const c of everything()) if (c.roundUnread) assert.equal(c.got.next, c.approval === "waiting" && !wants(c) && c.planTools ? "wait" : "hold", told(c));
});

test("without plan tools there are two answers, and none of them stores", () => {
  for (const c of everything()) {
    if (c.planTools || c.roundUnread) continue;
    assert.ok(["build-skill", "stop"].includes(c.got.next), told(c));
    assert.equal(c.got.store, false);
  }
});

test("a run that starts over checks readiness first; it never lands in the middle of planning", () => {
  for (const approval of ["closed", "sent_back", "not_needed"]) assert.equal(next(approval, all(null)), "own-version", approval);
  // Nobody decided before the run ended: that is an earlier run's plan, whatever was reported.
  assert.equal(next("closed", upTo("build", null)), "own-version");
  // Sent back in this run: readiness and research are done, so straight to the next version.
  assert.equal(next("sent_back", upTo("build", null)), "new-version");
  assert.equal(next("approved", all("done"), {}, { personAskedAt: AFTER }), "new-version");
  assert.equal(next("approved", all(null), {}, { personAskedAt: AFTER }), "own-version");
});

test("an approved plan picked up by a new run: readiness and research, then kept as it is", () => {
  const fresh = nextStep({ plan: plan("approved", all(null)) });
  assert.deepEqual([fresh.next, fresh.store, fresh.code, fresh.rules, fresh.steps], ["keep-plan", false, false, "plan", STEPS_FILE.before]);
  assert.match(fresh.why, /readiness/);
  assert.equal(next("approved", upTo("research", null)), "stage:research");
  assert.equal(next("approved", upTo("plan", "started")), "keep-plan");
  assert.equal(next("approved", upTo("build", null)), "stage:build");
  // One this run wrote and nobody has to approve may still be revised after its critique.
  const own = nextStep({ plan: plan("not_needed", upTo("plan", "started")) });
  assert.deepEqual([own.next, own.store, own.code], ["stage:plan", true, false]);
});

test("a newer version replaced this one: ask again, since the newer one may be approved", () => {
  assert.deepEqual([next("superseded", all("done")), nextStep({ plan: plan("superseded", all("done")) }).store], ["hold", false]);
});

test("build, verify and review can't be skipped; a failed one is not behind the run", () => {
  for (const key of CODE_STAGES) assert.equal(next("approved", all("done").map((x) => (x.key === key ? { ...x, state: "skipped" } : x))), `stage:${key}`);
  assert.equal(next("approved", all("done").map((x) => (x.key === "research" ? { ...x, state: "skipped" } : x))), "finish");
  assert.equal(next("approved", upTo("verify", "failed")), "stage:verify");
  assert.equal(next("approved", upTo("package", null)), "stage:package");
});

test("a reviewer's round that is still open goes back to review, not to package", () => {
  for (const list of [upTo("package", null), all("done")]) assert.equal(next("approved", list, {}, { reviewOpen: true }), "stage:review");
  // Work before the review still comes first.
  assert.equal(next("approved", upTo("verify", null), {}, { reviewOpen: true }), "stage:verify");
});

test("the count is the server's: a list that is one short or one over is not the plan", () => {
  for (const count of [6, 8, 0, NaN, undefined]) assert.equal(next("approved", all("done"), { count }), "hold", String(count));
});

test("no plan tools: a gate, a plan that waits, or one that says nothing about this run stops it", () => {
  const bare = (p, rest = {}) => nextStep({ plan: p, planTools: false, ...rest }).next;
  assert.equal(bare(null, { gate: false }), "build-skill");
  assert.equal(bare(null, { gate: true }), "stop");
  for (const approval of ["waiting", "sent_back", "closed", "superseded", "unknown"]) assert.equal(bare(plan(approval, upTo("build", null))), "stop", approval);
  assert.equal(bare(plan("approved", all(null))), "build-skill");
  assert.equal(bare(plan("not_needed", upTo("build", null))), "build-skill");
  // A queue may have started this run: an earlier run's "not needed" isn't an answer for it.
  assert.equal(bare(plan("not_needed", all(null))), "stop");
  assert.equal(bare(plan("approved", upTo("build", null)), { noteChangesScope: true }), "stop");
});

test("every answer is one of the words the skill explains, says why, and names the file with its steps", () => {
  const seen = new Set();
  for (const c of everything()) {
    const word = c.got.next.split(":")[0];
    seen.add(word);
    assert.ok(NEXT_WORDS.includes(word), told(c));
    assert.ok(c.got.why, told(c));
    assert.ok(Object.values(STEPS_FILE).includes(c.got.steps), told(c));
  }
  assert.deepEqual([...seen].sort(), [...NEXT_WORDS].sort());
});

test("the rules to have loaded: the plan stage's up to the plan, the build stage's from then on", () => {
  for (const c of everything()) {
    if (c.got.code || ["finish", "stage:package"].includes(c.got.next)) assert.equal(c.got.rules, "build", told(c));
    else if (["hold", "stop"].includes(c.got.next)) assert.equal(c.got.rules, "none", told(c));
    else assert.equal(c.got.rules, "plan", told(c));
  }
});

// An agent that does what each answer says, against a log that answers as
// Logbook does: a version is judged by the run it was written in, stage states
// belong to one version in one run, and any report takes an end mark back.
const follow = ({ versions = [], gated, person = [], planTools = true, reported }) => {
  const log = { versions: versions.map((v) => ({ keys: STAGES, ...v, states: { ...v.states } })), clock: 0, asked: null, scope: false, over: [], words: [], ended: false, reply: null, packaged: false };
  log.researched = Boolean(log.versions.at(-1)?.states.readiness === "done" && log.versions.at(-1).states.research === "done");
  const newest = () => log.versions.at(-1);
  // Every report answers with the plan as it then stands: the script is asked with that answer.
  const report = ({ done = [], started = [], end = false } = {}) => {
    for (const k of started) newest().states[k] = "started";
    for (const k of done) newest().states[k] = "done";
    log.ended = end;
    log.packaged = false; // it is said of one reply only
    const v = newest();
    log.reply = v ? { approval: v.approval, count: v.keys.length, writtenAt: iso(T0 + v.at * 1000), decidedAt: v.decided && iso(T0 + v.decided * 1000), stages: v.keys.map((name) => ({ ...parseStages(name)[0], state: v.states[name] ?? null })) } : null;
  };
  const store = () => {
    assert.ok(log.researched, `a version without this run's research: ${log.words.join(" ")}`);
    if (newest()?.approval === "approved") log.over.push(log.asked ?? (log.scope ? "scope" : null));
    log.versions.push({ keys: STAGES, approval: gated ? "waiting" : "not_needed", at: ++log.clock, states: {} });
    log.scope = false; // the note was on the version before
    report({ done: ["readiness", "research", "plan"] });
  };
  const end = () => (log.reply && log.ended ? log : (report({ end: true }), log));
  report(); // the claim
  for (let i = 0; i < 60; i++) {
    const a = nextStep({ plan: log.reply, gate: gated, planTools, personAskedAt: log.asked ? iso(T0 + log.asked * 1000) : null, noteChangesScope: log.scope, packaged: log.packaged });
    log.words.push(a.next);
    if (["finish", "stop", "hold", "build-skill"].includes(a.next)) return end();
    if (["readiness", "own-version", "new-version"].includes(a.next)) {
      if (a.next !== "new-version") log.researched = true; // these two start at readiness
      store();
    } else if (a.next === "keep-plan" && person[0] === "ask-early") {
      // Readiness has only started when a person asks for something else.
      person.shift();
      report({ started: [newest().keys[0]] });
      log.asked = ++log.clock;
    } else if (a.next === "keep-plan") {
      log.checked = log.researched = true;
      const before = newest().keys.filter((k) => ["readiness", "research", "plan"].includes(k));
      report(before.length ? { done: before } : { started: [newest().keys[0]] });
    } else if (a.next === "wait") {
      const say = person.shift();
      if (!say) return end(); // twelve hours, no answer
      const [decision, note] = say.split("+");
      Object.assign(newest(), { approval: decision, decided: ++log.clock });
      log.scope = note === "scope";
      if (note === "detail") log.asked = newest().decided; // its note, taken for a message
      report();
    } else {
      const key = newest().keys.find((k) => parseStages(k)[0].key === a.next.slice(6));
      report({ done: key ? [key] : [], end: a.next === "stage:package" });
      log.packaged = a.next === "stage:package";
      // Once, in the middle of the build, a person asks for something else.
      if (a.next === "stage:build" && person[0] === "ask") person.shift(), (log.asked = ++log.clock);
    }
  }
  assert.fail(`it goes round in a circle: ${log.words.join(" ")}`);
};
const earlier = (approval, states = {}, keys = STAGES) => [{ approval, at: 0, decided: 0, states, keys }];
const THEIRS = ["schema:build", "screen:build", "tests:verify", "eyes:review"];

test("followed from every start, the run ends, stores over an approval only for a person, and its last report is its end", () => {
  const starts = [[]];
  for (const approval of ["waiting", "approved", "not_needed", "sent_back", "closed", "superseded"])
    for (const keys of [STAGES, THEIRS, THEIRS.slice(0, 3)]) for (const states of [{}, Object.fromEntries(keys.slice(0, 3).map((k) => [k, "done"]))]) starts.push(earlier(approval, states, keys));
  const people = [[], ["approved"], ["approved+detail"], ["approved+scope", "approved"], ["sent_back", "approved"], ["approved", "ask", "approved"], ["ask-early", "approved"], ["ask-early", "ask", "sent_back"], ["sent_back", "sent_back"], ["approved+scope", "approved+scope", "approved+scope"]];
  for (const versions of starts)
    for (const gated of [true, false])
      for (const planTools of [true, false])
        for (const person of people) {
          const log = follow({ versions, gated, planTools, person: [...person] });
          assert.ok(log.over.every((why) => why !== null), log.words.join(" "));
          assert.ok(log.ended, `still looks alive: ${log.words.join(" ")}`);
        }
});

test("the cases on paper", () => {
  const code = ["stage:build", "stage:verify", "stage:review", "stage:package", "finish"];
  // A small log somebody starts by hand.
  assert.deepEqual(follow({ gated: false }).words, ["readiness", ...code]);
  // A queue's run whose plan waits: sent back once, then approved.
  assert.deepEqual(follow({ gated: true, person: ["sent_back", "approved"] }).words, ["readiness", "wait", "new-version", "wait", ...code]);
  // Approved at ten in the evening with "yes, but call it Archive": built that night.
  assert.deepEqual(follow({ gated: true, person: ["approved+detail"] }).words, ["readiness", "wait", ...code]);
  // "Yes, and add an export too": a version of its own, and an approval of its own.
  assert.deepEqual(follow({ gated: true, person: ["approved+scope", "approved"] }).words, ["readiness", "wait", "new-version", "wait", ...code]);
  // Approved after that run had ended: checked first, kept, built.
  assert.deepEqual(follow({ gated: true, versions: earlier("approved") }).words, ["keep-plan", ...code]);
  // The same with stages another agent chose.
  const theirs = follow({ gated: true, versions: earlier("approved", {}, THEIRS) });
  assert.deepEqual([theirs.checked, theirs.words], [true, ["keep-plan", "stage:schema", "stage:screen", "stage:tests", "stage:eyes", "stage:package", "finish"]]);
  // Approved earlier, and a person adds work while readiness is still going: this run's research first, then an approval of its own.
  for (const keys of [STAGES, THEIRS]) assert.deepEqual(follow({ gated: true, versions: earlier("approved", {}, keys), person: ["ask-early", "approved"] }).words, ["keep-plan", "own-version", "wait", ...code]);
  // A plan with no review that nobody had to approve doesn't stand in the way.
  assert.deepEqual(follow({ gated: false, versions: earlier("not_needed", {}, THEIRS.slice(0, 3)) }).words, ["own-version", ...code]);
  // No plan tools: built, unless the plan has to wait.
  assert.deepEqual(follow({ gated: false, planTools: false }).words, ["build-skill"]);
  assert.deepEqual(follow({ gated: true, planTools: false }).words, ["stop"]);
});

// ---------------------------------------------------------------------------
// The review's rounds

const FIX = { do: "fix", state: "working" };
const STOP = { do: "stop", state: "waiting_on_person" };

test("three fix rounds, each reviewed, then stop with the pull request open", () => {
  assert.equal(FIX_ROUND_CAP, 3);
  for (const reviews of [1, 2, 4]) assert.deepEqual(afterReview({ verdict: "ready", reviews }), { do: "package", state: "ready_for_review" });
  for (const reviews of [1, 2, 3]) assert.deepEqual(afterReview({ verdict: "changes", reviews }), FIX);
  for (const reviews of [4, 9]) assert.deepEqual(afterReview({ verdict: "changes", reviews }), STOP);
});

test("a check that is red because of the change is a fix round like any other", () => {
  for (const verdict of ["ready", "changes"])
    for (const leftOnly of [false, true]) {
      for (const reviews of [1, 2, 3]) assert.deepEqual(afterReview({ verdict, leftOnly, reviews, checksRed: true }), FIX);
      assert.deepEqual(afterReview({ verdict, leftOnly, reviews: 4, checksRed: true }), STOP);
    }
});

test("whatever the reviewers and the checks say, there are at most four reviews and three fixes", () => {
  const says = [{ verdict: "changes" }, { verdict: "ready", checksRed: true }, { verdict: "changes", leftOnly: true, checksRed: true }, { verdict: "ready" }, { verdict: "ready", leftOnly: true }, { verdict: "changes", leftOnly: true }];
  const walk = (reviews, fixes) => {
    assert.ok(reviews <= FIX_ROUND_CAP + 1 && fixes <= FIX_ROUND_CAP, `${reviews} reviews, ${fixes} fixes`);
    for (const s of says) if (afterReview({ ...s, reviews }).do === "fix") walk(reviews + 1, fixes + 1);
  };
  walk(1, 0);
});

test("what was left to a person goes to package, and is never called ready, whatever the verdict", () => {
  for (const verdict of ["ready", "changes"]) for (const reviews of [1, 3, 4]) assert.deepEqual(afterReview({ verdict, reviews, leftOnly: true }), { do: "package", state: "waiting_on_person" });
});

test("a verdict or a count it can't read is no answer: not a stop, and not a package", () => {
  for (const verdict of [undefined, null, "", "yes", true]) assert.equal(afterReview({ verdict, reviews: 1 }), null, String(verdict));
  for (const verdict of ["ready", "changes"]) for (const reviews of [undefined, NaN, 0, -1, 1.5, "2"]) assert.equal(afterReview({ verdict, reviews }), null, String(reviews));
});

// ---------------------------------------------------------------------------
// The wait

test("ten minutes between reports, twelve hours at most, and one wait fits in one shell call", () => {
  assert.equal(WAIT_INTERVAL_MINUTES, 10);
  assert.equal(WAIT_LIMIT_HOURS, 12);
  // A shell call lasts at most ten minutes in Claude Code: the wait ends inside it.
  assert.ok(WAIT_CALL_SECONDS < 600);
  assert.ok(WAIT_INTERVAL_MINUTES * 60 - WAIT_CALL_SECONDS <= 30);
  assert.ok(QUIET_HOURS > 1);
});

test("a wait lasts one interval, then a report is due", () => {
  assert.deepEqual(waitFor({ since: T0, now: T0 + HOUR }), { until: T0 + HOUR + WAIT_CALL_SECONDS * 1000, then: "report" });
});

test("the last wait is cut to the limit, and one last report follows it", () => {
  const limit = T0 + WAIT_LIMIT_HOURS * HOUR;
  assert.deepEqual(waitFor({ since: T0, now: limit - 60_000 }), { until: limit, then: "last-report" });
  // Past the limit (a machine that slept, a session resumed the next day): at once, and still one report.
  assert.deepEqual(waitFor({ since: T0, now: limit + 5 * HOUR }), { until: limit + 5 * HOUR, then: "last-report" });
});

test("a wait that was cut off goes on to the same end, and a wrong end never makes it longer", () => {
  const { until } = waitFor({ since: T0, now: T0 });
  assert.deepEqual(waitFor({ since: T0, now: T0 + 180_000, until }), { until, then: "report" });
  assert.equal(waitFor({ since: T0, now: until + 5, until }).until, until + 5);
  assert.equal(waitFor({ since: T0, now: T0, until: T0 + 9 * HOUR }).until, T0 + WAIT_CALL_SECONDS * 1000);
});

test("a server clock ahead of this one doesn't lengthen the wait past an interval", () => {
  assert.equal(waitFor({ since: T0 + HOUR, now: T0 }).until, T0 + WAIT_CALL_SECONDS * 1000);
});

test("the whole wait: a report every interval, never faster, and it ends", () => {
  let now = T0;
  const gaps = [];
  let reports = 0;
  for (;;) {
    const w = waitFor({ since: T0, now });
    gaps.push(w.until - now);
    now = w.until;
    reports++;
    if (w.then === "last-report") break;
    now += 5_000; // the report itself
    assert.ok(reports < 200, "it ends");
  }
  assert.ok(now >= T0 + WAIT_LIMIT_HOURS * HOUR);
  assert.ok(gaps.slice(0, -1).every((g) => g === WAIT_CALL_SECONDS * 1000));
  assert.ok(reports <= 1 + (WAIT_LIMIT_HOURS * 3600) / WAIT_CALL_SECONDS);
});

test("the sleep goes by the clock: a machine that slept through it wakes to a report", async () => {
  let now = T0;
  let naps = 0;
  await waitUntil(T0 + 9 * 60_000, {
    now: () => now,
    sleep: async (ms) => {
      naps++;
      now += naps === 2 ? 3 * HOUR : ms; // the lid was closed during the second nap
    },
  });
  assert.equal(naps, 2);
});

test("a clock set back doesn't hold the wait for ever", async () => {
  let now = T0;
  let slept = 0;
  await waitUntil(T0 + 9 * 60_000, {
    now: () => now,
    sleep: async (ms) => {
      slept += ms;
      now -= HOUR;
      assert.ok(slept < 11 * 60_000, "it ends");
    },
  });
  assert.ok(slept >= 9 * 60_000);
});

// ---------------------------------------------------------------------------
// The command line

test("stages on the command line: keys in order, a bare key is one not reported, a kind after a colon", () => {
  assert.deepEqual(parseStages("readiness=done,research=started,plan"), [
    { key: "readiness", kind: "readiness", state: "done" },
    { key: "research", kind: "research", state: "started" },
    { key: "plan", kind: "plan", state: null },
  ]);
  assert.deepEqual(parseStages("build=null,schema:build=none, review = done ,odd"), [
    { key: "build", kind: "build", state: null },
    { key: "schema", kind: "build", state: null },
    { key: "review", kind: "review", state: "done" },
    { key: "odd", kind: null, state: null },
  ]);
  assert.deepEqual(parseStages(""), []);
});

const LIST = "readiness=done,research=done,plan=done,build=started,verify,review,package";
const PLAN = ["--approval", "approved", "--count", "7", "--stages", LIST, "--written-at", iso(T0)];
const DECIDED = ["--decided-at", iso(T0 + 2 * HOUR)];

test("next: what to do, why, whether code or a plan may be written, and the files to read", () => {
  const r = run("next", ...PLAN);
  assert.equal(r.code, 0, r.err);
  const lines = Object.fromEntries(r.out.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  assert.deepEqual(Object.keys(lines), ["next", "why", "code", "store", "rules", "steps", "page"]);
  assert.deepEqual([lines.next, lines.code, lines.store, lines.rules], ["stage:build", "yes", "no", "build"]);
  assert.ok(existsSync(lines.steps), lines.steps);
  // The page itself, for a session that was resumed or compacted.
  assert.match(lines.page, /^(\/.+\/autopilot\/SKILL\.md) \(.*resumed or compacted.*\)$/);
  assert.ok(existsSync(lines.page.split(" (")[0]));

  assert.match(run("next", "--no-plan", "--gate", "no").out, /^next=readiness\n/);
  assert.match(run("next", "--no-plan", "--gate", "yes", "--no-plan-tools").out, /^next=stop\n[\s\S]*code=no\n/);
  assert.match(run("next", "--no-plan", "--gate", "no", "--no-plan-tools").out, /^next=build-skill\n/);
  assert.match(run("next", ...PLAN, ...DECIDED, "--person-asked-at", AFTER).out, /^next=new-version\n/);
  assert.match(run("next", ...PLAN, ...DECIDED, "--person-asked-at", WITH).out, /^next=stage:build\n/);
  assert.match(run("next", ...PLAN, "--note-changes-scope").out, /^next=new-version\n/);
  assert.match(run("next", ...PLAN, "--round-unread").out, /^next=hold\n/);
  const theirs = ["--approval", "approved", "--count", "3", "--stages", "schema:build=done,tests:verify=done,eyes:review=done", "--written-at", iso(T0)];
  assert.match(run("next", ...theirs).out, /^next=stage:package\n/);
  assert.match(run("next", ...theirs, "--packaged").out, /^next=finish\n/);
  assert.match(run("next", ...PLAN.slice(0, 5), "readiness=done,research=done,plan=done", ...PLAN.slice(6)).out, /^next=hold\n/);
});

test("next with something left out refuses: it never fills in a plan, a gate or a count", () => {
  const without = (flag) => PLAN.filter((_, i) => i !== PLAN.indexOf(flag) && i !== PLAN.indexOf(flag) + 1);
  for (const args of [[], ["--no-plan"], ["--no-plan", "--gate", "maybe"], ["--gate", "no"], ["--no-plan", "--gate", "no", ...PLAN], without("--approval"), without("--count"), without("--stages"), without("--written-at"), [...PLAN, "--aproval", "x"], ["--approval"], [...PLAN, "--person-asked-at", AFTER]]) {
    const r = run("next", ...args);
    assert.equal(r.code, 3, args.join(" "));
    assert.equal(r.out, "");
    assert.match(r.err, /usage:/);
  }
});

test("size and review answer from the same rules", () => {
  assert.equal(run("size", "S").out, "size=S\nplan=short\ncritique=no\n");
  assert.equal(run("size", "S", "M").out, "size=M\nplan=full\ncritique=yes\n");
  assert.equal(run("size", "XL").out, "size=XL\nrefused=yes\n");
  const review = (verdict, reviews, checks, ...rest) => run("review", "--verdict", verdict, "--reviews", String(reviews), "--checks", checks, ...rest).out;
  assert.equal(review("ready", 1, "ok"), "do=package\nstate=ready_for_review\n");
  assert.equal(review("ready", 1, "red"), "do=fix\nstate=working\n");
  assert.equal(review("ready", 4, "red"), "do=stop\nstate=waiting_on_person\n");
  assert.equal(review("changes", 3, "ok"), "do=fix\nstate=working\n");
  assert.equal(review("changes", 4, "ok"), "do=stop\nstate=waiting_on_person\n");
  for (const verdict of ["ready", "changes"]) assert.equal(review(verdict, 2, "ok", "--left-only"), "do=package\nstate=waiting_on_person\n");
  for (const args of [["size"], ["size", "tiny"], ["review"], ["review", "--verdict", "changes", "--checks", "ok"], ["review", "--verdict", "ready", "--reviews", "1"], ["review", "--verdict", "ready", "--reviews", "1", "--checks", "maybe"], ["review", "--verdict", "fine", "--reviews", "1", "--checks", "ok"]]) assert.equal(run(...args).code, 3, args.join(" "));
});

test("a value outside a fixed set, or a count that is no count, is refused, and the message says what may stand there", () => {
  const given = (flag, value) => PLAN.map((x, i) => (PLAN[i - 1] === flag ? value : x));
  const refused = [
    ...["nonsense", "0", "-1", "1.5", "1e1", "0x2", "", " "].flatMap((n) => ["ready", "changes"].map((v) => [["review", "--verdict", v, "--reviews", n, "--checks", "ok"], /--reviews is how many verdicts there are so far, this one included: a whole number from 1/])),
    [["review", "--verdict", "fine", "--reviews", "1", "--checks", "ok"], /--verdict is one of ready, changes/],
    [["review", "--verdict", "ready", "--reviews", "1", "--checks", "maybe"], /--checks is one of ok, red/],
    [["next", ...given("--approval", "aproved")], /--approval is one of not_needed, waiting, approved, sent_back, superseded, closed, unknown/],
    [["next", ...given("--count", "seven")], /--count is the reply's plan\.stages: a whole number from 1, or unknown/],
    [["next", ...given("--count", "7.5")], /--count/],
    [["next", ...given("--stages", LIST.replace("build=started", "build=finished"))], /a stage's state is one of started, done, failed, skipped, unknown/],
    [["next", ...given("--count", "3"), "--stages", "a:bild,b:verify,c:review"], /a stage's kind is one of readiness, research, plan, build, verify, review, package/],
    [["next", ...PLAN, "--gate", "maybe"], /--gate is one of yes, no/],
    [["next", "--no-plan", "--gate", "maybe"], /--gate is one of yes, no/],
    [["size", "S", "huge"], /no size it knows/],
  ];
  for (const [args, says] of refused) {
    const r = run(...args);
    assert.deepEqual([r.code, r.out], [3, ""], args.join(" "));
    assert.match(r.err, says, args.join(" "));
    assert.match(r.err, /usage:/);
  }
  // What the reply lacks is written `unknown`: an answer, and never a yes.
  for (const args of [given("--approval", "unknown"), given("--count", "unknown"), given("--stages", LIST.replace("build=started", "build=unknown"))]) assert.match(run("next", ...args).out, /^next=hold\n[\s\S]*code=no\nstore=no\n/, args.join(" "));
  for (const approval of APPROVALS.filter((a) => a && a !== "unknown")) assert.equal(run("next", ...given("--approval", approval)).code, 0, approval);
  // A count over the cap is one it can read.
  assert.match(run("review", "--verdict", "changes", "--reviews", "12", "--checks", "ok").out, /^do=stop\n/);
});

test("wait: past the limit it answers at once; a time it can't read is refused", () => {
  const past = run("wait", "--since", iso(Date.now() - 13 * HOUR));
  assert.equal(past.code, 0, past.err);
  assert.match(past.out, /^since=.+\nuntil=.+\ndo=last-report\n$/);
  // Picked up again after its end: nothing left to sleep.
  assert.match(run("wait", "--since", "now", "--until", iso(Date.now() - 1000)).out, /\ndo=report\n$/);
  for (const args of [["wait"], ["wait", "--since", "soon"], ["wait", "--since"], ["wait", "--since", "now", "--until", "later"], ["nap"], []]) {
    const r = run(...args);
    assert.equal(r.code, 3, args.join(" "));
    assert.equal(r.out, "");
  }
});
