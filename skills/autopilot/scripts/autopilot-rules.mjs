// What logbook:autopilot does not leave to prose, as constants and pure
// functions: no network, no disk, no environment. SKILL.md says what each
// answer means; autopilot.mjs is the command line over this file. An agent
// follows both alone, so whatever these can't tell is answered with the
// careful choice: not built, not passed, not sent round again.

/** The stages of a run, in order. The keys are fixed: a plan's stages carry them, each with the kind of the same name. */
export const STAGES = Object.freeze(["readiness", "research", "plan", "build", "verify", "review", "package"]);

/** The stages that may move while a plan waits for approval, or before there is one. No code changes in them. */
export const BEFORE_APPROVAL = Object.freeze(STAGES.slice(0, STAGES.indexOf("build")));

/** Without every one of these the skill hands the log to logbook:build. */
export const PLAN_TOOLS = Object.freeze(["report_run", "write_plan", "read_plan"]);

/** Fix rounds after a review that asked for changes. The one after the last is reviewed too, so at most four reviews. */
export const FIX_ROUND_CAP = 3;

/** How often a waiting run asks for the decision. */
export const WAIT_INTERVAL_MINUTES = 10;
/** How long it waits in all, from when the version that waits was written. */
export const WAIT_LIMIT_HOURS = 12;
/** One wait, in one shell call: just under the interval, and under the ten minutes a shell call may last in Claude Code. */
export const WAIT_CALL_SECONDS = 570;

/** A session of the person's own that has not been heard from for this long is taken to have ended. */
export const QUIET_HOURS = 2;

// ---------------------------------------------------------------------------
// Sizes

const SIZES = ["S", "M", "L", "XL"];

/**
 * What a log of this size needs: { size, refused, plan: "short" | "full" |
 * null, critique }. Given several (the log's own size and the tier its brief
 * names), the larger counts. Null when there is none, or one it doesn't know:
 * the size is then worked out from the brief, never taken as small.
 */
export function sizeNeeds(...given) {
  const named = given.filter((g) => g != null && String(g).trim() !== "").map((g) => SIZES.indexOf(String(g).trim().toUpperCase()));
  if (!named.length || named.includes(-1)) return null;
  const size = SIZES[Math.max(...named)];
  if (size === "XL") return { size, refused: true, plan: null, critique: false };
  return { size, refused: false, plan: size === "S" ? "short" : "full", critique: size !== "S" };
}

// ---------------------------------------------------------------------------
// Where a run goes on

/** Every word nextStep answers with (`stage` is followed by `:<key>`). */
export const NEXT_WORDS = Object.freeze(["readiness", "wait", "new-version", "own-version", "stage", "finish", "hold"]);

const MAY_BUILD = ["approved", "not_needed"];
const WRITE_ANOTHER = {
  sent_back: "a person sent this version back",
  closed: "this version waited in a run that is over and was never approved",
  superseded: "a newer version replaced this one",
};
const STATES = ["started", "done", "failed", "skipped"];

const time = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);

/**
 * The one thing to do next, from what a reply says of the log's newest plan:
 *
 *   plan        null when the log has none, else { approval, stages: [{ key,
 *               state | null }] in the plan's order, writtenAt }
 *   sentBackAt  when a person last sent the run back, if they did
 *
 * Returns { next, why }. A send back later than the plan needs a new version,
 * whatever the plan's approval says; one that can't be compared is not dropped.
 */
export function nextStep({ plan = null, sentBackAt = null } = {}) {
  const say = (next, why) => ({ next, why });
  if (!plan) return say("readiness", "the log has no plan yet");
  const { approval, writtenAt = null } = plan;
  if (sentBackAt && !(time(writtenAt) >= time(sentBackAt))) return say("new-version", "a person sent the run back after this version was written");
  if (approval === "waiting") return say("wait", "this version waits for a person's approval");
  if (Object.hasOwn(WRITE_ANOTHER, String(approval))) return say("new-version", WRITE_ANOTHER[approval]);
  if (!MAY_BUILD.includes(approval)) return say("hold", `the approval "${approval ?? ""}" is not one this skill knows, so it is not a yes`);

  const stages = Array.isArray(plan.stages) ? plan.stages : [];
  if (!stages.length || stages.some((s) => s.state !== null && !STATES.includes(s.state))) return say("hold", "the plan's stages could not be read");
  if (approval === "not_needed" && stages.every((s) => s.state === null)) return say("own-version", "nothing of this version was reported in this run, so an earlier run wrote it");
  const open = stages.find((s) => s.state !== "done" && s.state !== "skipped");
  if (open) return say(`stage:${open.key}`, open.state ? `it is ${open.state}` : "it is the first stage not reported");
  return say("finish", "every stage is done or skipped");
}

/** `readiness=done,build=started,verify` as [{ key, state }]; a bare key, `=null` or `=none` is a stage not reported. */
export function parseStages(text) {
  return String(text ?? "")
    .split(",")
    .map((part) => part.split("=").map((x) => x.trim()))
    .filter(([key]) => key)
    .map(([key, state = ""]) => ({ key, state: ["", "null", "none"].includes(state) ? null : state }));
}

// ---------------------------------------------------------------------------
// The review's rounds

/** After a review: "package", "fix" (one more round), or "stop" (the cap, or a count that can't be read). */
export function afterReview({ ready, fixRounds }) {
  if (ready === true) return "package";
  return Number.isInteger(fixRounds) && fixRounds >= 0 && fixRounds < FIX_ROUND_CAP ? "fix" : "stop";
}

// ---------------------------------------------------------------------------
// The wait for an approval

/**
 * One wait, in milliseconds since the epoch: { until, then }. `since` is when
 * the version that waits was written, so a resumed session goes on with the
 * same limit. `then` is "report", or "last-report" once the limit is reached:
 * a decision may have come during the last interval.
 */
export function waitFor({ since, now }) {
  const limit = since + WAIT_LIMIT_HOURS * 3_600_000;
  const until = now + WAIT_CALL_SECONDS * 1_000;
  return until < limit ? { until, then: "report" } : { until: Math.max(now, limit), then: "last-report" };
}

/**
 * Sleep until `until` by the clock, in short naps, so a machine that slept
 * meanwhile wakes to a report and not to the rest of the wait. The naps are
 * counted as well: a clock set back can't make it longer.
 */
export async function waitUntil(until, { now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), nap = 15_000 } = {}) {
  let left = until - now();
  while (left > 0 && now() < until) {
    const ms = Math.min(nap, left, until - now());
    await sleep(ms);
    left -= ms;
  }
}
