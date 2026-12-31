// What logbook:autopilot does not leave to prose, as constants and pure
// functions: no network, no disk, no environment. SKILL.md says what each
// answer means; autopilot.mjs is the command line over this file. An agent
// follows both alone, so whatever these can't tell is answered with the
// careful choice: no code, no version stored, not called ready.

/** The stages of a run, in order. The keys are fixed: a plan's stages carry them, each with the kind of the same name. */
export const STAGES = Object.freeze(["readiness", "research", "plan", "build", "verify", "review", "package"]);

/** The stages that may move while a plan waits for approval, or before there is one. No code changes in them. */
export const BEFORE_APPROVAL = Object.freeze(STAGES.slice(0, STAGES.indexOf("build")));

/** The stages in which code may change. None of them can be skipped: a run is finished only when all three are done. */
export const CODE_STAGES = Object.freeze(["build", "verify", "review"]);

/** Without every one of these the skill has no plan to store or wait on, and follows logbook:build. */
export const PLAN_TOOLS = Object.freeze(["report_run", "write_plan", "read_plan"]);

/**
 * Reviews of one log that may ask for changes before a person has it, a check
 * that is red because of the change counted as one: Logbook's own number
 * (`to_person` in its reply). So there are at most two fixes between them.
 */
export const REVIEW_CAP = 3;
/** Fixes that verify may ask for, before there is a review. */
export const VERIFY_FIXES = 3;

/** Whatever is tried again ten minutes apart (a harness, a push, a refusal, a `hold`) is tried this often in all. */
export const TRIES = 3;
/** Fresh agents started for one critique or one review before going on without a word from them. */
export const AGENT_TRIES = 2;
/** The same check failing this often for the same reason is stuck. */
export const SAME_FAILURE = 3;
/** How long checks that still run are waited for before package. */
export const CHECKS_WAIT_MINUTES = 30;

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

/** Every word nextStep answers with (`stage` is followed by `:<key>`). `build-skill` only without plan tools. */
export const NEXT_WORDS = Object.freeze(["readiness", "own-version", "new-version", "keep-plan", "wait", "stage", "finish", "hold", "stop", "build-skill"]);

/** The file with the steps for an answer, from the skill's own directory. */
export const STEPS_FILE = Object.freeze({
  before: "references/before-the-code.md",
  code: "references/code-to-pull-request.md",
  wait: "references/waiting.md",
  build: "../build/SKILL.md",
  page: "SKILL.md",
});

/** Every approval and every stage state a reply can give. Any other word is not a yes. */
export const APPROVALS = Object.freeze(["not_needed", "waiting", "approved", "sent_back", "superseded", "closed"]);
export const STATES = Object.freeze(["started", "done", "failed", "skipped"]);
/** What a reviewer can say. */
export const VERDICTS = Object.freeze(["ready", "changes"]);

const time = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);

/** Why this list of stages can't be the whole plan, or null. `count` is the reply's own number of stages. */
function listProblem(stages, count) {
  if (!Array.isArray(stages) || !stages.length) return "no stages were given";
  if (!Number.isInteger(count)) return "the number of stages in the plan is not known";
  if (stages.length !== count || new Set(stages.map((s) => s.key)).size !== count) return `the plan has ${count} stages, and the list doesn't name each of them once`;
  return stages.some((s) => s.state !== null && !STATES.includes(s.state)) ? "a stage has a state this skill doesn't know" : null;
}

/** Whether these are the seven stages this skill writes. */
const isOwn = (stages) => stages.length === STAGES.length && stages.every((s) => STAGES.includes(s.key) && s.kind === s.key);

/**
 * The one thing to do next, from what the newest reply says:
 *
 *   plan              null when the log has none, else { approval, count, stages:
 *                     [{ key, kind, state | null }] in the plan's order,
 *                     writtenAt, decidedAt (when a person approved it) }
 *   planTools         false when this session can't store or read a plan
 *   gate              the reply carries plan_gate: plans of this run wait
 *   personAskedAt     when a person last sent the run back, or asked for a
 *                     change of scope, if they did
 *   noteChangesScope  the note that came with the approval changes the scope
 *   reviewOpen        a reviewer's round on the run still has something unanswered
 *   roundUnread       the reply says that the round's asks could not be read
 *   packaged          the reply is the one to package's last report: said for a
 *                     plan without a package stage, whose list can't say it
 *
 * Returns { next, why, code, store, rules, steps }: `code` is whether code may
 * change now, `store` whether a version may be stored now, `rules` the harness
 * stage to have loaded, `steps` the file that says how. Three things hold for
 * every input:
 *
 *   `code` is true only for a plan that is approved, or that a reply says needs
 *   no approval in this run (or with no plan, no gate and no plan tools), and
 *   never before something was reported on that plan in this run: readiness
 *   comes first, whatever the plan's stages are called;
 *   an approved version is stored over only when a person wants something it
 *   doesn't have: asked after they approved it, or in a note that changes the
 *   scope. What they asked before the decision, and any other note, is part of
 *   what they approved;
 *   only an approved plan is kept in a shape that isn't this skill's own.
 *
 * A change of scope takes another version, and none is written before this run
 * has done readiness and research. The plan's own list says whether it has, so
 * where the run stands settles where it goes on (with code=no, always):
 *
 *   no plan yet                                      readiness
 *   written, not approved: both are done             new-version (back to plan)
 *   written, not approved: they are not              own-version (from readiness)
 *   approved, nothing done                           own-version
 *   approved, readiness started or done, no more     own-version
 *   approved, research started, failed or skipped    own-version
 *   approved, research done                          new-version
 *   approved, build started, or anything after it    new-version
 *   approved, with another agent's stages            own-version: their list
 *                                                    can't say what this run did
 *
 * A version that was sent back goes by the same rule.
 */
export function nextStep({ plan = null, planTools = true, gate = false, personAskedAt = null, noteChangesScope = false, reviewOpen = false, roundUnread = false, packaged = false } = {}) {
  const say = (next, why, { code = false, store = false, rules = "none", steps = STEPS_FILE.page } = {}) => ({ next, why, code, store, rules, steps });
  const planning = { store: true, rules: "plan", steps: STEPS_FILE.before };

  const approval = plan?.approval;
  const settledAt = approval === "approved" ? Math.max(time(plan.writtenAt), time(plan.decidedAt)) : time(plan?.writtenAt);
  const later = Boolean(plan && personAskedAt && !(settledAt >= time(personAskedAt)));
  const wider = approval === "approved" && noteChangesScope;
  const wants = later || wider;
  const problem = plan && listProblem(plan.stages, plan.count);
  const reported = Boolean(plan && !problem && plan.stages.some((s) => s.state !== null));

  if (planTools && approval === "waiting" && !wants) return say("wait", "this version waits for a person's approval", { ...planning, steps: STEPS_FILE.wait });
  if (roundUnread) return say("hold", "a person or a reviewer sent the run back, and the reply could not say what they ask: report again");

  if (!planTools) {
    const stop = (why) => say("stop", `${why}, and this session can't store or wait on a plan`);
    const build = (why) => say("build-skill", why, { code: true, rules: "build", steps: STEPS_FILE.build });
    if (!plan) return gate ? stop("plans of this run wait for a person's approval") : build("no plan tools, no plan, and nothing says one has to wait");
    if (wants) return stop("a person wants something this plan doesn't have");
    if (approval === "approved") return build("a person approved the plan: follow it");
    if (approval === "not_needed" && reported) return build("the plan of this run needs no approval: follow it");
    return stop(approval === "not_needed" ? "the plan is from an earlier run, which says nothing about this one" : `the plan's approval is "${approval ?? ""}"`);
  }

  if (!plan) return say("readiness", gate ? "the log has no plan yet; the one you store will wait for approval" : "the log has no plan yet", planning);
  if (approval === "superseded") return say("hold", "a newer version replaced this one, and a person may have approved it: report again and go by the newest");
  if (!APPROVALS.includes(approval)) return say("hold", `the approval "${approval ?? ""}" is not one this skill knows, so it is not a yes`);
  if (problem) return say("hold", problem);

  const { stages } = plan;
  const own = isOwn(stages);
  // Another version is needed: straight away when this run has done readiness and research, else from the start.
  const researched = own && ["readiness", "research"].every((key) => stages.find((s) => s.key === key).state === "done");
  const another = (why) => (researched ? say("new-version", why, planning) : say("own-version", `${why}; readiness and research are not done in this run, so it starts there`, planning));
  if (approval === "closed") return say("own-version", "this version waited in a run that is over, and nobody decided on it", planning);
  if (approval === "sent_back") return another("a person sent this version back");
  if (wider) return another("the note with the approval changes the scope, so the version with it needs an approval of its own: say so on the run, and why");
  if (later) return another("a person asked for something after this version was settled");
  if (approval === "not_needed" && !(reported && own)) return say("own-version", reported ? "nobody approved this version, and its stages are not this skill's" : "nothing of this version was reported in this run, so an earlier run wrote it", planning);

  // From here the plan is kept, so its shape matters. This skill's own always passes.
  if (stages.some((s) => !STAGES.includes(s.kind))) return say("hold", "a stage's kind is missing: read_plan gives it, and it is written key:kind=state");
  const missing = CODE_STAGES.filter((kind) => !stages.some((s) => s.kind === kind));
  if (missing.length) return say("stop", `a person approved this plan, and it has no ${missing.join(" and no ")} stage, so this skill can't finish it. Only a person can change that: ask them to send it back, and it is written again`);
  const keep = { ...planning, store: false };
  if (!reported) return say("keep-plan", "a person approved this version, and nothing of it was reported in this run: readiness and research first", keep);

  const behind = (s) => s.state === "done" || (s.state === "skipped" && !CODE_STAGES.includes(s.kind));
  const working = { code: true, rules: "build", steps: STEPS_FILE.code };
  if (reviewOpen && stages.every((s) => behind(s) || !CODE_STAGES.includes(s.kind))) return say(`stage:${stages.findLast((s) => s.kind === "review").key}`, "a reviewer's round on the run is still open", working);
  const open = stages.find((s) => !behind(s));
  if (!open && !packaged && !stages.some((s) => s.kind === "package")) return say("stage:package", "the plan has no package stage, and that work is still owed: do it, report no stage for it, and ask with its last report's reply and --packaged", { ...working, code: false });
  if (!open) return say("finish", "build, verify and review are done, and so is the rest", { ...working, code: false });
  const why = open.state ? `it is ${open.state}` : "it is the first stage not reported";
  if (CODE_STAGES.includes(open.kind)) return say(`stage:${open.key}`, why, working);
  if (open.kind === "package") return say(`stage:${open.key}`, why, { ...working, code: false });
  if (approval === "approved" && open.kind === "plan") return say("keep-plan", "a person approved this version, so no other is written", keep);
  return say(`stage:${open.key}`, why, { ...planning, store: approval !== "approved" });
}

/**
 * `readiness=done,build=started,verify` as [{ key, kind, state }]. A bare key,
 * `=null` or `=none` is a stage not reported. Another agent's plan has its own
 * keys, written `key:kind=state`; a key that is one of the seven is its own kind.
 */
export function parseStages(text) {
  return String(text ?? "")
    .split(",")
    .map((part) => part.split("=").map((x) => x.trim()))
    .filter(([name]) => name)
    .map(([name, state = ""]) => {
      const [key, kind = STAGES.includes(key) ? key : null] = name.split(":").map((x) => x.trim());
      return { key, kind, state: ["", "null", "none"].includes(state) ? null : state };
    });
}

// ---------------------------------------------------------------------------
// The review's rounds

/**
 * What follows a review: { do: "package" | "fix" | "stop", state } with the
 * run's state for package to report, or null when there is no verdict or no
 * count to go by.
 *
 *   verdict    "ready" or "changes"
 *   reviews    how many verdicts there are since the log was last sent back,
 *              this one included. Every fix round ends in one, whatever it was
 *              for, so this counts them all
 *   leftOnly   all that is still open was left to a person on purpose: no fix
 *              can answer that, and the run waits for them whatever the verdict
 *   checksRed  a check is red because of this change
 */
export function afterReview({ verdict, reviews, leftOnly = false, checksRed = false }) {
  if (!VERDICTS.includes(verdict) || !Number.isInteger(reviews) || reviews < 1) return null;
  if (!checksRed && leftOnly) return { do: "package", state: "waiting_on_person" };
  if (!checksRed && verdict === "ready") return { do: "package", state: "ready_for_review" };
  return reviews < REVIEW_CAP ? { do: "fix", state: "working" } : { do: "stop", state: "waiting_on_person" };
}

// ---------------------------------------------------------------------------
// The wait for an approval

/**
 * One wait, in milliseconds since the epoch: { until, then }. `since` is when
 * the version that waits was written, so a resumed session goes on with the
 * same limit. `until` is the end an earlier call named, when a shell cut that
 * call off: it is kept, and can only shorten the wait. `then` is "report", or
 * "last-report" once the limit is reached: a decision may have come during the
 * last interval.
 */
export function waitFor({ since, now, until = Infinity }) {
  const limit = since + WAIT_LIMIT_HOURS * 3_600_000;
  const end = Math.max(now, Math.min(until, now + WAIT_CALL_SECONDS * 1_000));
  return end < limit ? { until: end, then: "report" } : { until: Math.max(now, limit), then: "last-report" };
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
