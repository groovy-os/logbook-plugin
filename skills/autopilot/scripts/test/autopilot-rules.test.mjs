// The decisions logbook:autopilot does not leave to prose: the stages and
// their order, what each size needs, where a run goes on, the round cap and
// the wait for an approval. All pure functions, and the command line over them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterReview,
  BEFORE_APPROVAL,
  FIX_ROUND_CAP,
  NEXT_WORDS,
  nextStep,
  parseStages,
  PLAN_TOOLS,
  QUIET_HOURS,
  sizeNeeds,
  STAGES,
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

const all = (state) => STAGES.map((key) => ({ key, state }));
const upTo = (last, then) => {
  const at = STAGES.indexOf(last);
  return STAGES.map((key, i) => ({ key, state: i < at ? "done" : i === at ? then : null }));
};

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
// Where a run goes on

test("no plan stored: from the start", () => {
  assert.equal(nextStep({ plan: null }).next, "readiness");
  assert.equal(nextStep({}).next, "readiness");
});

test("a plan that waits is waited for, whatever its stages say", () => {
  for (const stages of [all(null), upTo("build", null), all("done")])
    assert.equal(nextStep({ plan: { approval: "waiting", stages } }).next, "wait");
});

test("sent back, closed or superseded: a new version, never the old one", () => {
  for (const approval of ["sent_back", "closed", "superseded"])
    for (const stages of [all(null), upTo("build", "started"), all("done")])
      assert.equal(nextStep({ plan: { approval, stages } }).next, "new-version", approval);
});

test("an approval it doesn't know, or none, is not an approval", () => {
  for (const approval of [undefined, null, "", "pending", "maybe", "Approved?"]) {
    const { next } = nextStep({ plan: { approval, stages: upTo("build", null) } });
    assert.equal(next, "hold", String(approval));
  }
});

test("approved or not needed: the first stage not done", () => {
  for (const approval of ["approved", "not_needed"]) {
    assert.equal(nextStep({ plan: { approval, stages: upTo("build", null) } }).next, "stage:build");
    assert.equal(nextStep({ plan: { approval, stages: upTo("verify", "started") } }).next, "stage:verify");
    assert.equal(nextStep({ plan: { approval, stages: upTo("review", "failed") } }).next, "stage:review");
  }
});

test("a skipped stage is behind the run, a failed one is not", () => {
  const stages = STAGES.map((key) => ({ key, state: key === "review" ? "skipped" : key === "package" ? null : "done" }));
  assert.equal(nextStep({ plan: { approval: "not_needed", stages } }).next, "stage:package");
  const failed = STAGES.map((key) => ({ key, state: key === "readiness" ? "failed" : null }));
  assert.equal(nextStep({ plan: { approval: "approved", stages: failed } }).next, "stage:readiness");
});

test("every stage done: only the last report is left to check", () => {
  assert.equal(nextStep({ plan: { approval: "approved", stages: all("done") } }).next, "finish");
});

test("a plan with nothing reported in this run is an earlier run's: this run writes its own", () => {
  assert.equal(nextStep({ plan: { approval: "not_needed", stages: all(null) } }).next, "own-version");
  // One a person approved is good in any run; it is still worked from its first stage.
  assert.equal(nextStep({ plan: { approval: "approved", stages: all(null) } }).next, "stage:readiness");
});

test("a person's send back after the plan was written needs a new version; an older one is dealt with", () => {
  const plan = (at) => ({ approval: "approved", stages: all("done"), writtenAt: iso(at) });
  assert.equal(nextStep({ plan: plan(T0), sentBackAt: iso(T0 + HOUR) }).next, "new-version");
  assert.equal(nextStep({ plan: plan(T0 + 2 * HOUR), sentBackAt: iso(T0 + HOUR) }).next, "finish");
  // Even while that plan waits: it was written before the person asked.
  assert.equal(nextStep({ plan: { ...plan(T0), approval: "waiting" }, sentBackAt: iso(T0 + HOUR) }).next, "new-version");
  // The version that answers it waits like any other.
  assert.equal(nextStep({ plan: { ...plan(T0 + 2 * HOUR), approval: "waiting" }, sentBackAt: iso(T0 + HOUR) }).next, "wait");
});

test("a send back whose time can't be compared is not dropped", () => {
  const plan = { approval: "approved", stages: all("done") };
  assert.equal(nextStep({ plan, sentBackAt: iso(T0) }).next, "new-version");
  assert.equal(nextStep({ plan: { ...plan, writtenAt: iso(T0) }, sentBackAt: "yesterday" }).next, "new-version");
});

test("another agent's plan keeps its own keys and order", () => {
  const stages = [{ key: "schema", state: "done" }, { key: "screen", state: null }, { key: "review", state: null }];
  assert.equal(nextStep({ plan: { approval: "approved", stages } }).next, "stage:screen");
});

test("a plan whose stages can't be read is held, not restarted or finished", () => {
  assert.equal(nextStep({ plan: { approval: "approved", stages: [] } }).next, "hold");
  assert.equal(nextStep({ plan: { approval: "approved", stages: [{ key: "build", state: "half" }] } }).next, "hold");
});

test("every answer is one of the words the skill explains", () => {
  const seen = new Set();
  for (const approval of ["waiting", "approved", "not_needed", "sent_back", "closed", "superseded", "?"])
    for (const stages of [all(null), all("done"), upTo("build", "started"), []])
      for (const sentBackAt of [undefined, iso(T0)]) seen.add(nextStep({ plan: { approval, stages, writtenAt: iso(T0 - 1) }, sentBackAt }).next.split(":")[0]);
  seen.add(nextStep({}).next);
  for (const word of seen) assert.ok(NEXT_WORDS.includes(word), word);
  for (const word of NEXT_WORDS) assert.ok(seen.has(word), `${word} is reached`);
});

// ---------------------------------------------------------------------------
// The review's rounds

test("three fix rounds, then stop with the pull request open", () => {
  assert.equal(FIX_ROUND_CAP, 3);
  assert.equal(afterReview({ ready: true, fixRounds: 0 }), "package");
  assert.equal(afterReview({ ready: true, fixRounds: 3 }), "package");
  assert.equal(afterReview({ ready: false, fixRounds: 0 }), "fix");
  assert.equal(afterReview({ ready: false, fixRounds: 2 }), "fix");
  assert.equal(afterReview({ ready: false, fixRounds: 3 }), "stop");
  assert.equal(afterReview({ ready: false, fixRounds: 9 }), "stop");
});

test("a verdict or a count it can't read never starts another round, or passes", () => {
  assert.equal(afterReview({ ready: undefined, fixRounds: 1 }), "fix");
  assert.equal(afterReview({ ready: "yes", fixRounds: 3 }), "stop");
  assert.equal(afterReview({ ready: false, fixRounds: NaN }), "stop");
  assert.equal(afterReview({ ready: false }), "stop");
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

test("stages on the command line: keys in order, a bare key is one not reported", () => {
  assert.deepEqual(parseStages("readiness=done,research=started,plan"), [
    { key: "readiness", state: "done" },
    { key: "research", state: "started" },
    { key: "plan", state: null },
  ]);
  assert.deepEqual(parseStages("build=null,verify=none, review = done "), [
    { key: "build", state: null },
    { key: "verify", state: null },
    { key: "review", state: "done" },
  ]);
  assert.deepEqual(parseStages(""), []);
});

test("next: one word, and why, from what a reply said", () => {
  const r = run("next", "--approval", "approved", "--stages", "readiness=done,research=done,plan=done,build=started,verify,review,package");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^next=stage:build\nwhy=.+\n$/);
  assert.match(run("next", "--no-plan").out, /^next=readiness\n/);
  assert.match(run("next", "--approval", "waiting", "--stages", "readiness=done").out, /^next=wait\n/);
  const back = run("next", "--approval", "approved", "--stages", "package=done", "--written-at", iso(T0), "--sent-back-at", iso(T0 + HOUR));
  assert.match(back.out, /^next=new-version\n/);
});

test("next with nothing to go by refuses: it never reads as 'no plan yet'", () => {
  for (const args of [["next"], ["next", "--stages", "build=done"], ["next", "--approval"], ["next", "--approvals", "approved"], ["next", "--no-plan", "--approval", "approved"]]) {
    const r = run(...args);
    assert.equal(r.code, 3, args.join(" "));
    assert.equal(r.out, "");
    assert.match(r.err, /usage:/);
  }
});

test("wait: past the limit it answers at once; a time it can't read is refused", () => {
  const past = run("wait", "--since", iso(Date.now() - 13 * HOUR));
  assert.equal(past.code, 0, past.err);
  assert.match(past.out, /^do=last-report\n$/m);
  for (const args of [["wait"], ["wait", "--since", "soon"], ["wait", "--since"], ["nap"], []]) {
    const r = run(...args);
    assert.equal(r.code, 3, args.join(" "));
    assert.equal(r.out, "");
  }
});
