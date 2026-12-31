// Every way a log's run can stand and end, in the words this plugin's own skills
// report it with: logbook:autopilot, logbook:build and logbook:loop, then other
// agents' real verdicts, and what an app or a teammate makes of a log's place.
//
// Each row is played twice: on a real Logbook, which gave recorded-ways.json, and on
// the project in memory. project-endings.test.mjs says what a driver makes of each,
// and holds every sentence it posts to what Logbook answers in that state.
//
//   does    what happens, in order: { report, as } (report_run, by the builder, a
//           reviewer, the loop, or Bo's builder), { status }, { plan }, { approve },
//           { later: minutes }, { press } (a person, an app or the driver). Whoever is
//           started reports that it works, unless the row says that it is `silent`
//   stands  what the driver makes of it: at once, and once it has looked closely
//   failed  how many reviews asked for changes since a person last had it built again
//   untold  nothing tells a driver that comes later that a person did
//   alone   what is pressed is for the whole build

const STAGES = ["readiness", "research", "plan", "build", "verify", "review", "package"];
const PR = "https://github.com/acme/plots/pull/34";
/** The text of a review's step, word for word as skills/_shared/review-report.md fixes it. */
export const reviewText = (n, said, first = "The empty page is missing.") =>
  said === "ready" ? `Review round ${n} of PR #34: READY FOR HUMAN REVIEW, 0 blocking findings.` : `Review round ${n} of PR #34: CHANGES REQUESTED, 1 blocking finding. First: ${first}`;
const step = (kind, text, key) => ({ kind, text, key: `LOG:${kind}:${key}` });
const reviewed = (n, said) => step("review", reviewText(n, said), `pr34:round${n}`);

const says = (report, as = "builder") => ({ report, as });
/** Autopilot's plan, and its stages done up to one: Logbook keeps a stage that is done as done. */
const upTo = (stage) => [{ plan: STAGES }, says({ state: "working", stages: STAGES.slice(0, STAGES.indexOf(stage)).map((key) => ({ key, state: "done" })) })];
const planned = upTo("review");
/** Reviews one after the other, each with the state that goes with it; a fix comes between two. */
const reviews = (saids, as) => saids.map((said, i) => says({ steps: [reviewed(i + 1, said)], ...(said === "changes" && { state: "working" }) }, as));
/** The cap, where reviews are steps: the last one and the words about it in one call. */
const capped = (more, as, n = 3) => says({ steps: [reviewed(n, "changes"), step("note", STUCK, "pr34:stuck")], state: "waiting_on_person", ...more }, as);
const packed = (state, summary) => says({ state, summary, pr: PR, stages: [{ key: "review", state: "done" }, { key: "package", state: "done" }], session_ended: true });
/** Stopping before the end: the stage it is in failed, and the same words as a step. */
const stopped = (stage, words) => says({ state: "waiting_on_person", ...(stage && { stages: [{ key: stage, state: "failed" }] }), steps: [step("note", words, "stopped")], session_ended: true });
const asks = says({ questions: [{ id: "cur", question: "Which currency do prices show?", context: "Only euros are stored.", options: ["Euro", "The visitor's own"], recommended: "Euro" }] });
const LEFT = "Put the mail service's key into the settings. Then it can be merged.";
const STUCK = "Stuck at the fix-round cap after 3 rounds on PR #34: the empty page is still missing.";
const review = (round, verdict) => ({ review: { round, verdict, summary: "From the reviewer of PR #34: read.", ...(verdict !== "pass" && { required_changes: ["Show the empty page."] }), commit: "0123456789abcdef0123456789abcdef01234567" } });
const verdict = (round, said) => says(review(round, said), "reviewer");
/** Reviews recorded as verdicts, one a round from `first` on, by whoever dispatched the reviewer; `state` only where a watched batch goes on after the third. */
const refused = (first, last, { as, state } = {}) => Array.from({ length: last - first + 1 }, (_, i) => says({ ...review(first + i, "changes_requested"), ...(state && first + i === last && { state }) }, as));
const passed = (round, as) => says(review(round, "pass"), as);
const opened = says({ state: "working", steps: [step("pr_opened", PR, "pr34")], pr: PR });
/** The stop after that: with no state where Logbook gave the log to a person, else with one. */
const halts = (more = {}, as, key = "stuck") => says({ steps: [step("note", STUCK, `pr34:${key}`)], ...more, session_ended: true }, as);
const WAITS = { state: "waiting_on_person" };
const gone = says({ session_ended: true });
const ready = says({ state: "ready_for_review", session_ended: true });
const HOUR = { later: 70 };
const STARTS = { press: "start", silent: true };
const GAVE_UP = [...upTo("build"), stopped("build", "Say which page the list belongs on: the brief names two."), { status: "stuck" }];
const FAILED = { stages: [{ key: "review", state: "failed" }], session_ended: true };

export const ENDINGS = [
  // -- logbook:autopilot ------------------------------------------------------
  { by: "autopilot", name: "at work", does: [...planned], stands: "running", failed: 0 },
  { by: "autopilot", name: "two reviews asked for changes, and the last fix is under way", does: [...planned, ...reviews(["changes", "changes"])], stands: "running", failed: 2 },
  { by: "autopilot", name: "asks, and carries on", does: [...planned, asks, { later: 16 }, says({ state: "working" })], stands: "asked", failed: 0 },
  { by: "autopilot", name: "asks in a fix round, and is ready a moment later", does: [...planned, ...reviews(["changes"]), asks, says({ steps: [reviewed(2, "ready")] }), packed("ready_for_review", "People can see the free plots."), { later: 16 }], stands: "settled", failed: 1 },
  { by: "autopilot", name: "its plan waits for approval", plansWait: true, does: [{ plan: STAGES }, says({ state: "waiting_on_person", steps: [step("note", "Version 1 of the plan waits for approval.", "plan")] })], stands: "need", failed: 0 },
  { by: "autopilot", name: "its plan waited twelve hours, and it stopped", plansWait: true, does: [{ plan: STAGES }, says({ state: "waiting_on_person" }), { later: 720 }, stopped(null, "Stopped waiting after 12 hours; version 1 still needs approval. Approve it, then start /logbook:autopilot again.")], stands: "need", failed: 0 },
  { by: "autopilot", name: "its plan was approved after it stopped", plansWait: true, does: [{ plan: STAGES }, says({ state: "waiting_on_person" }), stopped(null, "Stopped waiting after 12 hours; version 1 still needs approval."), { approve: true }], stands: "stuck", failed: 0 },
  { by: "autopilot", name: "reviewed, nothing left", does: [...planned, ...reviews(["changes", "ready"]), packed("ready_for_review", "People can see the free plots.")], stands: "review", failed: 1 },
  { by: "autopilot", name: "reviewed, a part left for a person", does: [...planned, ...reviews(["changes", "changes", "ready"]), packed("waiting_on_person", LEFT)], stands: "left", failed: 2 },
  { by: "autopilot", name: "changes asked for, and all of them left for a person", does: [...planned, ...reviews(["changes", "changes", "changes"]), packed("waiting_on_person", LEFT)], stands: "left", failed: 3 },
  { by: "autopilot", name: "asked, left that part out, and was reviewed", does: [...planned, asks, ...reviews(["ready"]), packed("waiting_on_person", "Say which currency prices show. The rest can be merged."), { later: 16 }], stands: "left", failed: 0 },
  { by: "autopilot", name: "asked, and stopped before the end", does: [...upTo("build"), asks, stopped("build", "Say which currency prices show: nothing can be built before that."), { later: 16 }], stands: "question", failed: 0 },
  { by: "autopilot", name: "gave up after three reviews", does: [...planned, ...reviews(["changes", "changes"]), capped(FAILED), { status: "stuck" }], stands: "aside", failed: 3 },
  { by: "autopilot", name: "gave up after three reviews, an hour ago", does: [...planned, ...reviews(["changes", "changes"]), capped(FAILED), HOUR], stands: "aside", failed: 3 },
  { by: "autopilot", name: "gave up after four reviews, as an older plugin does", does: [...planned, ...reviews(["changes", "changes", "changes"]), capped(FAILED, undefined, 4), { status: "stuck" }], stands: "aside", failed: 4 },
  { by: "autopilot", name: "gave up over a red check that every review had passed", does: [...planned, ...reviews(["changes", "ready", "ready"]), stopped("review", "Fix the check \"build\": it is red after three fixes.")], stands: "stuck", failed: 1 },
  { by: "autopilot", name: "gave up before any review", does: [...upTo("verify"), stopped("verify", "Say which page the list belongs on: the brief names two.")], stands: "stuck", failed: 0 },
  { by: "autopilot", name: "found no reviewer", does: [...planned, stopped("review", "Review it by hand: no reviewer could be started.")], stands: "stuck", failed: 0 },
  { by: "autopilot", name: "stopped because somebody else is at work", does: [...planned, says({ steps: [step("note", "Stopped: another agent works on this log.", "stopped")], session_ended: true })], stands: "running", failed: 0 },
  { by: "autopilot", name: "is gone without a word", does: [...planned, HOUR], stands: "stuck", failed: 0 },
  // -- logbook:build ------------------------------------------------------------
  { by: "build", name: "its pull request is open, before any review", does: [says({ state: "ready_for_review", steps: [step("pr_opened", PR, "pr34")], pr: PR })], stands: "review", failed: 0 },
  { by: "build", name: "its reviewer asked for changes, and it goes on", does: [says({ state: "ready_for_review", pr: PR }), ...reviews(["changes"])], stands: "stuck", waits: true, failed: 1 },
  { by: "build", name: "stuck at the cap", does: [says({ state: "ready_for_review", pr: PR }), ...reviews(["changes", "changes"]), capped(), { status: "stuck" }], stands: "aside", failed: 3 },
  { by: "build", name: "stops over a thin brief", does: [says({ state: "waiting_on_person", steps: [step("note", "Say what the list shows: the brief has no criteria.", "thin")] }), HOUR], stands: "stuck", failed: 0 },
  { by: "build", name: "reviewed", does: [says({ state: "ready_for_review", pr: PR }), ...reviews(["changes"]), says({ steps: [reviewed(2, "ready")], state: "ready_for_review" })], stands: "review", failed: 1 },
  // -- logbook:loop: the lead reports the reviews -------------------------------
  { by: "loop", name: "a fix round is on its way", does: [says({ state: "working" }), ...reviews(["changes"], "lead"), says({ steps: [step("note", "Fix round 1 pushed to PR #34", "pr34:fix1")] }, "lead")], stands: "running", failed: 1 },
  { by: "loop", name: "reviewed", does: [says({ state: "working" }), ...reviews(["changes"], "lead"), says({ steps: [reviewed(2, "ready")], state: "ready_for_review" }, "lead")], stands: "review", failed: 1 },
  { by: "loop", name: "stuck at the cap", does: [says({ state: "working" }), ...reviews(["changes", "changes"], "lead"), capped({}, "lead"), { status: "stuck" }], stands: "aside", failed: 3 },
  // -- logbook:build, its reviews recorded as verdicts ---------------------------
  { by: "build, recorded", name: "its pull request is open, and its reviewer reads", does: [opened], stands: "running", failed: 0 },
  { by: "build, recorded", name: "the first asked for changes, and it fixes that", does: [opened, ...refused(1, 1)], stands: "running", failed: 1 },
  { by: "build, recorded", name: "reviewed", does: [opened, ...refused(1, 1), passed(2), gone], stands: "review", failed: 1 },
  { by: "build, recorded", name: "reviewed, a part left for a person", does: [opened, passed(1), says({ ...WAITS, steps: [step("note", LEFT, "left")], session_ended: true })], stands: "left", failed: 0 },
  { by: "build, recorded", name: "stuck at the cap", does: [opened, ...refused(1, 3), halts(), { status: "stuck" }], stands: "aside", failed: 3 },
  { by: "build, recorded", name: "stopped at a cap of one", does: [opened, ...refused(1, 1), halts(WAITS)], stands: "stuck", failed: 1 },
  { by: "build, recorded", name: "sent back by a person after the cap, and one more asked for changes", does: [opened, ...refused(1, 3), halts(), { press: "send back" }, { press: "start" }, ...refused(4, 4)], stands: "running", failed: 1 },
  { by: "build, recorded", name: "sent back by the driver after a cap of one, and stopped again", does: [opened, ...refused(1, 1), halts(WAITS), HOUR, { press: "agent" }, { press: "start" }, ...refused(3, 3), halts(WAITS, undefined, "stuck-again")], stands: "stuck", failed: 2 },
  // -- logbook:loop, the same ----------------------------------------------------
  { by: "loop, recorded", name: "a batch somebody watches goes on after the third", does: [opened, ...refused(1, 3, { as: "lead", state: "working" })], stands: "running", failed: 3 },
  { by: "loop, recorded", name: "stuck at the cap, and only the lead has ended", does: [opened, ...refused(1, 3, { as: "lead" }), halts({}, "lead")], stands: "running", failed: 3 },
  { by: "loop, recorded", name: "the same, an hour ago", does: [opened, ...refused(1, 3, { as: "lead" }), halts({}, "lead"), HOUR], stands: "aside", failed: 3 },
  { by: "loop, recorded", name: "stuck at the cap, and both have ended", does: [opened, ...refused(1, 3, { as: "lead" }), halts({}, "lead"), gone, { status: "stuck" }], stands: "aside", failed: 3 },
  // -- logbook:autopilot, the same: a pass once nothing is left to fix -------------
  { by: "autopilot, recorded", name: "reviewed, nothing left", does: [...planned, ...refused(1, 2), passed(3), packed("ready_for_review", "People can see the free plots.")], stands: "review", failed: 2 },
  { by: "autopilot, recorded", name: "reviewed, a part left for a person", does: [...planned, ...refused(1, 1), passed(2), packed("waiting_on_person", LEFT)], stands: "left", failed: 1 },
  { by: "autopilot, recorded", name: "a refusal was recorded, and an older plugin told the READY as a step, an hour ago", does: [...planned, ...refused(1, 1), says({ steps: [reviewed(2, "ready")] }), packed("ready_for_review", "People can see the free plots."), HOUR], stands: "left", failed: 1 },
  { by: "autopilot, recorded", name: "gave up after three reviews", does: [...planned, ...refused(1, 3), halts({ stages: FAILED.stages }), { status: "stuck" }], stands: "aside", failed: 3 },
  // -- a verdict recorded as one, by any other reviewer, on a log that was called ready -------------------------
  { by: "a verdict", name: "the first asks for changes, and nobody goes on", does: [ready, verdict(1, "changes_requested")], stands: "stuck", failed: 1 },
  { by: "a verdict", name: "the third asks for changes", does: [ready, verdict(1, "changes_requested"), ready, verdict(2, "changes_requested"), ready, verdict(3, "changes_requested")], stands: "aside", failed: 3 },
  { by: "a verdict", name: "passed", does: [ready, verdict(1, "pass")], stands: "review", failed: 0 },
  // -- a person, a teammate, an app ----------------------------------------------
  { by: "a person", name: "sent it back after three reviews, and one more asked for changes", does: [...planned, ...reviews(["changes", "changes", "changes"]), ready, { press: "send back" }, { press: "start" }, says({ steps: [{ ...reviewed(1, "changes"), key: "LOG:review:pr34:round1:1229T101500Z" }], state: "working" }), HOUR], stands: "stuck", failed: 1 },
  { by: "a person", name: "closed its pull request", does: [says({ state: "ready_for_review", pr: PR, session_ended: true }), { press: "close" }], stands: "stuck", failed: 0 },
  { by: "a person", name: "took it out", does: [says({ session_ended: true }), { press: "take out" }], stands: "out", failed: 0 },
  { by: "a teammate", name: "built it, it was sent back, and it is held for its owner", does: [says({ session_ended: true }), says({ state: "ready_for_review" }, "bo"), verdict(1, "changes_requested"), says({ session_ended: true }, "bo"), { press: "agent" }], stands: "need", failed: 1 },
  { by: "a teammate", name: "sent it back", does: [ready, { press: "send back", who: "bo" }], stands: "need", failed: 0 },
  { by: "an app", name: "could not start it", does: [{ press: "hold", code: "plugin_missing", message: "The Logbook plugin is not installed where it would run. Install it, then resume it." }], stands: "need", failed: 0 },
  { by: "an app", name: "needs a person's consent", does: [{ press: "hold", code: "no_consent", message: "Unattended builds are not allowed in this project yet. Allow them once to let Autopilot start it." }], stands: "need", failed: 0 },
  // -- an agent has sent it back as often as it may -------------------------------
  { by: "the limit", name: "went quiet after three send backs", does: [...[1, 2, 3].flatMap(() => [says({ state: "working" }), HOUR, { press: "agent" }, { press: "start" }]), says({ state: "working" }), HOUR], stands: "aside", failed: 0 },
  { by: "the limit", name: "gave up after three send backs", does: [...[1, 2, 3].flatMap(() => [says({ state: "working" }), HOUR, { press: "agent" }, { press: "start" }]), stopped(null, "Say which page the list belongs on.")], stands: "aside", failed: 0 },
  { by: "the limit", name: "a verdict asked for changes after three send backs", does: [...[1, 2, 3].flatMap(() => [says({ state: "working" }), HOUR, { press: "agent" }, { press: "start" }]), ready, verdict(1, "changes_requested")], stands: "aside", failed: 1 },
  // -- started again: its run says what the builder before said until the new one reports --
  { by: "started again", name: "an app has taken it, and nobody is there yet", does: [...GAVE_UP, HOUR, { press: "agent" }, { press: "take" }], stands: "running", failed: 0 },
  { by: "started again", name: "after the driver sent it back", does: [...GAVE_UP, HOUR, { press: "agent" }, STARTS], stands: "running", failed: 0 },
  { by: "started again", name: "after a person resumed it, and its reviews had failed", does: [...planned, ...reviews(["changes", "changes"]), capped(FAILED), { status: "stuck" }, HOUR, { press: "resume" }, STARTS], stands: "running", failed: 0, untold: true },
  { by: "started again", name: "after a part was left for a person", does: [...planned, ...reviews(["ready"]), packed("waiting_on_person", LEFT), HOUR, { press: "resume" }, STARTS], stands: "running", failed: 0 },
  { by: "started again", name: "after it was reviewed, and a person queued it again", does: [...planned, ...reviews(["ready"]), packed("ready_for_review", "People can see the free plots."), { press: "queue again" }, STARTS], stands: "running", failed: 0 },
  { by: "started again", name: "after a new Go", alone: true, does: [...GAVE_UP, { press: "stop" }, { press: "go" }, STARTS], stands: "running", failed: 0 },
  { by: "started again", name: "and gone before it said a thing", does: [...GAVE_UP, HOUR, { press: "agent" }, STARTS, HOUR], stands: "stuck", failed: 0 },
];
export const nameOf = (e) => `${e.by}: ${e.name}`;

/**
 * What somebody can do about a log, each tried in every state above. "agent" is the
 * driver's own send back; "the driver, within the hour" is all it does to have a log
 * built again: it takes back what questions are open there, and waits until Logbook
 * has let go of the last builder.
 */
export const PRESSES = ["agent", "the driver, within the hour", "resume", "resume an hour later", "start anyway", "queue again", "send back", "take out", "answer", "approve", "merge"];

/**
 * Plays one row on log `n` (a number), whose first builder has just been started.
 * `on`: { tool(name, args, who), later(n, minutes), press(name, n, more) }, of either
 * Logbook. The times a press starts a builder, that one is the row's builder from then.
 * A row counts its rounds from 1; `on.round`: the one its run is on by then, when that
 * went through some before.
 */
export async function play(e, n, on, first) {
  const ref = `LOG-${n}`;
  let builder = first;
  const works = says({ state: "working" });
  const before = (on.round ?? 1) - 1;
  // each log has a pull request of its own
  const own = (v) => JSON.parse(JSON.stringify(v).replaceAll('"LOG:', `"${ref}:`).replaceAll("pull/34", `pull/${n}`).replaceAll("#34", `#${n}`).replaceAll("pr34", `pr${n}`));
  for (const d of [works, ...e.does.flatMap((x) => (x.press === "start" && !x.silent ? [x, works] : [x]))]) {
    if (d.report) {
      const [session, who, role] = { builder: [builder], reviewer: [`rev-${n}`, "ana", "reviewer"], lead: [`lead-${n}`, "ana", "lead"], bo: [`bo-${n}`, "bo"] }[d.as];
      if (d.as === "bo" && !on.claimed?.has(n)) (await on.tool("pull_item", { query: ref, claim: true, session }, who), (on.claimed ??= new Set()).add(n));
      const said = await on.tool("report_run", { ref, session, ...(role && { role }), ...own(d.report), ...(d.report.review && { review: { ...d.report.review, round: d.report.review.round + before } }) }, who);
      if (said?.error) throw new Error(`${nameOf(e)}: ${JSON.stringify(d.report)}: ${said.error}: ${said.message}`);
    } else if (d.plan) await on.tool("write_plan", { ref, session: builder, research: "The list has a page of its own.", stages: d.plan.map((key) => ({ key, kind: key, title: key, does: `Does ${key}.`, check: `${key} is done.` })) });
    else if (d.status) await on.tool("update_item", { number: n, status: d.status });
    else if (d.later) await on.later(n, d.later);
    else if (d.approve) await on.press("approve", n);
    else {
      const { press, silent: _, ...more } = d;
      const r = await on.press(press, n, more);
      if (press === "start") builder = r.session;
    }
  }
}
