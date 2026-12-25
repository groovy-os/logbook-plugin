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
const plan = (approval, stages, more = {}) => ({ approval, stages, count: 7, writtenAt: iso(T0), ...more });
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
const FULL = new Set(["nothing reported in this run", "before the code", "plan done", "in build", "verify failed", "in review", "review skipped", "all done"]);

const everything = function* () {
  for (const approval of APPROVALS)
    for (const [list, stages] of Object.entries(LISTS))
      for (const planTools of [true, false])
        for (const gate of [true, false])
          for (const personAskedAt of [null, iso(T0 - HOUR), iso(T0 + HOUR), "yesterday"])
            for (const reviewOpen of [false, true]) {
              const p = approval === null ? null : plan(approval, stages);
              yield { approval, list, planTools, gate, personAskedAt, reviewOpen, got: nextStep({ plan: p, planTools, gate, personAskedAt, reviewOpen }) };
            }
};
const told = ({ got, ...c }) => `${JSON.stringify(c)} → ${JSON.stringify(got)}`;

test("the only way to code is an approval, or a reply that says none is needed", () => {
  let yes = 0;
  for (const c of everything()) {
    if (!c.got.code) continue;
    yes++;
    // No plan: only when there are no plan tools, and the reply doesn't say this run's plans wait.
    if (c.approval === null) assert.ok(!c.planTools && !c.gate, told(c));
    else assert.ok(["approved", "not_needed"].includes(c.approval), told(c));
    // "Not needed" was said of the run the plan was written in: with nothing reported in this one, it says nothing here.
    if (c.approval === "not_needed") assert.notEqual(c.list, "nothing reported in this run", told(c));
    // What a person asked for after the plan was written goes into a version first.
    if (c.approval !== null) assert.ok(c.personAskedAt === null || c.personAskedAt === iso(T0 - HOUR), told(c));
  }
  assert.ok(yes > 0);
});

test("the only way to finish is a build, a verify and a review that are done, in a list that is whole", () => {
  let finished = 0;
  for (const c of everything()) {
    if (c.got.next !== "finish" && c.got.next !== "stage:package") continue;
    finished++;
    assert.ok(["approved", "not_needed"].includes(c.approval), told(c));
    assert.equal(c.list, "all done", told(c));
    assert.ok(!c.reviewOpen, told(c));
  }
  assert.ok(finished > 0);
});

test("a version a person approved is never written over, unless a person asked for something since", () => {
  for (const c of everything()) {
    if (c.approval !== "approved") continue;
    const asked = c.personAskedAt === iso(T0 + HOUR) || c.personAskedAt === "yesterday";
    if (c.got.store) assert.ok(asked && c.planTools, told(c));
    if (!asked) assert.ok(!["new-version", "own-version", "readiness"].includes(c.got.next), told(c));
  }
});

test("a list that isn't the whole plan is held, whatever the approval; a wait stays a wait", () => {
  for (const c of everything()) {
    if (c.approval === null || FULL.has(c.list) || !c.planTools) continue;
    assert.equal(c.got.next, c.approval === "waiting" && ![iso(T0 + HOUR), "yesterday"].includes(c.personAskedAt) ? "wait" : "hold", told(c));
  }
});

test("without plan tools there are two answers, and none of them stores", () => {
  for (const c of everything()) {
    if (c.planTools) continue;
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
  assert.equal(next("approved", all("done"), {}, { personAskedAt: iso(T0 + HOUR) }), "new-version");
  assert.equal(next("approved", all(null), {}, { personAskedAt: iso(T0 + HOUR) }), "own-version");
});

test("an approved plan picked up by a new run: readiness, research, then kept as it is", () => {
  assert.equal(next("approved", all(null)), "stage:readiness");
  assert.equal(next("approved", upTo("research", null)), "stage:research");
  const keep = nextStep({ plan: plan("approved", upTo("plan", null)) });
  assert.deepEqual([keep.next, keep.store, keep.code], ["keep-plan", false, false]);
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

test("another agent's plan: its own keys in its own order, each with its kind", () => {
  const theirs = parseStages("schema:build=done,screen:build,checks:verify,eyes:review");
  assert.equal(next("approved", theirs, { count: 4 }), "stage:screen");
  assert.equal(nextStep({ plan: plan("approved", theirs, { count: 4 }) }).code, true);
  // Without the kinds nobody can tell what is built; without a review it can't be finished.
  assert.equal(next("approved", parseStages("schema=done,screen,checks,eyes"), { count: 4 }), "hold");
  assert.equal(next("approved", parseStages("schema:build=done,checks:verify=done"), { count: 2 }), "hold");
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
// Logbook does: a version is judged by the run it was written in, and stage
// states belong to one version in one run.
const follow = ({ versions = [], gated, person = [], planTools = true }) => {
  const log = { versions: versions.map((v) => ({ ...v })), clock: 0, coded: null, over: [], words: [] };
  const newest = () => log.versions.at(-1);
  const done = (keys) => keys.forEach((k) => (newest().states[k] = "done"));
  const store = () => {
    if (newest()?.approval === "approved") log.over.push(log.asked ?? null);
    log.versions.push({ approval: gated ? "waiting" : "not_needed", at: ++log.clock, states: {} });
    done(["readiness", "research", "plan"]);
  };
  const ask = () => {
    const v = newest();
    const p = v && { approval: v.approval, count: 7, writtenAt: iso(T0 + v.at * 1000), stages: STAGES.map((key) => ({ key, kind: key, state: v.states[key] ?? null })) };
    return nextStep({ plan: p ?? null, gate: gated, planTools, personAskedAt: log.asked ? iso(T0 + log.asked * 1000) : null });
  };
  for (let i = 0; i < 40; i++) {
    const a = ask();
    log.words.push(a.next);
    if (a.code && a.next !== "build-skill") assert.ok(["approved", "not_needed"].includes(newest().approval));
    if (["finish", "stop", "hold", "build-skill"].includes(a.next)) return log;
    if (["readiness", "own-version", "new-version"].includes(a.next)) assert.ok(a.store), store();
    else if (a.next === "keep-plan") done(["plan"]);
    else if (a.next === "wait") {
      const say = person.shift();
      if (!say) return log; // twelve hours, no answer
      newest().approval = say;
    } else {
      done([a.next.slice(6)]);
      // Once, in the middle of the build, a person asks for something else.
      if (a.next === "stage:verify" && person[0] === "ask") person.shift(), (log.asked = ++log.clock);
    }
  }
  assert.fail(`it goes round in a circle: ${log.words.join(" ")}`);
};
const earlier = (approval, states = {}) => [{ approval, at: 0, states }];

test("followed from every start, the run ends, and stores over an approval only when a person asked", () => {
  const starts = [[], ...["waiting", "approved", "not_needed", "sent_back", "closed", "superseded"].flatMap((a) => [earlier(a), earlier(a, { readiness: "done", research: "done", plan: "done" })])];
  for (const versions of starts)
    for (const gated of [true, false])
      for (const planTools of [true, false])
        for (const person of [[], ["approved"], ["sent_back", "approved"], ["approved", "ask", "approved"], ["sent_back", "sent_back"]]) {
          const log = follow({ versions, gated, planTools, person: [...person] });
          assert.ok(log.over.every((asked) => asked !== null), log.words.join(" "));
        }
});

test("the three cases on paper", () => {
  const code = ["stage:build", "stage:verify", "stage:review", "stage:package", "finish"];
  // A small log somebody starts by hand.
  assert.deepEqual(follow({ gated: false }).words, ["readiness", ...code]);
  // A queue's run whose plan waits: sent back once, then approved.
  assert.deepEqual(follow({ gated: true, person: ["sent_back", "approved"] }).words, ["readiness", "wait", "new-version", "wait", ...code]);
  // Approved after that run had ended: checked again, kept, built.
  assert.deepEqual(follow({ gated: true, versions: earlier("approved") }).words, ["stage:readiness", "stage:research", "keep-plan", ...code]);
  // No plan tools: built, unless the plan has to wait.
  assert.deepEqual(follow({ gated: false, planTools: false }).words, ["build-skill"]);
  assert.deepEqual(follow({ gated: true, planTools: false }).words, ["stop"]);
});

// ---------------------------------------------------------------------------
// The review's rounds

test("three fix rounds, each reviewed, then stop with the pull request open", () => {
  assert.equal(FIX_ROUND_CAP, 3);
  for (const asked of [0, 1, 3]) assert.deepEqual(afterReview({ verdict: "ready", asked }), { do: "package", state: "ready_for_review" });
  for (const asked of [1, 2, 3]) assert.deepEqual(afterReview({ verdict: "changes", asked }), { do: "fix", state: "working" });
  for (const asked of [4, 9]) assert.deepEqual(afterReview({ verdict: "changes", asked }), { do: "stop", state: "waiting_on_person" });
});

test("a review that only asks for what was left to a person goes to package, and is never called ready", () => {
  for (const asked of [1, 3, 4]) assert.deepEqual(afterReview({ verdict: "changes", asked, leftOnly: true }), { do: "package", state: "waiting_on_person" });
});

test("a verdict it can't read is no answer; a count it can't read stops", () => {
  for (const verdict of [undefined, null, "", "yes", true]) assert.equal(afterReview({ verdict, asked: 1 }), null, String(verdict));
  for (const asked of [undefined, NaN, 0, -1, 1.5]) assert.equal(afterReview({ verdict: "changes", asked }).do, "stop", String(asked));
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
  assert.match(run("next", ...PLAN, "--person-asked-at", iso(T0 + HOUR)).out, /^next=new-version\n/);
  assert.match(run("next", ...PLAN.slice(0, 5), "readiness=done,research=done,plan=done", ...PLAN.slice(6)).out, /^next=hold\n/);
});

test("next with something left out refuses: it never fills in a plan, a gate or a count", () => {
  const without = (flag) => PLAN.filter((_, i) => i !== PLAN.indexOf(flag) && i !== PLAN.indexOf(flag) + 1);
  for (const args of [[], ["--no-plan"], ["--no-plan", "--gate", "maybe"], ["--gate", "no"], ["--no-plan", "--gate", "no", ...PLAN], without("--approval"), without("--count"), without("--stages"), without("--written-at"), [...PLAN, "--aproval", "x"], ["--approval"]]) {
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
  assert.equal(run("review", "--verdict", "ready", "--asked", "0").out, "do=package\nstate=ready_for_review\n");
  assert.equal(run("review", "--verdict", "changes", "--asked", "3").out, "do=fix\nstate=working\n");
  assert.equal(run("review", "--verdict", "changes", "--asked", "4").out, "do=stop\nstate=waiting_on_person\n");
  assert.equal(run("review", "--verdict", "changes", "--asked", "2", "--left-only").out, "do=package\nstate=waiting_on_person\n");
  for (const args of [["size"], ["size", "tiny"], ["review"], ["review", "--verdict", "changes"], ["review", "--verdict", "fine", "--asked", "1"]]) assert.equal(run(...args).code, 3, args.join(" "));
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
