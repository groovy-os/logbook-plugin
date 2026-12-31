// Who calls a log's run ready for review, and what a queue makes of it: every way a builder
// is started, times the last word on the run, times how the next review ends. Written by
// hand from the rule in skills/_shared/run-session.md; recorded-ready.json is each of them
// played on a real Logbook, and skills-ready.test.mjs holds the two and the pages together.
//
//   way      who starts the builder, and so who has its pull request reviewed
//   review   report_run's schema has `review` with `commit`; role: it has `role`
//   session  the agent has a session id
//   join     the dispatcher's place on the run: "lands"; "lost" (its first call never
//            arrived); "refused" (for good: a person holds at most 20 sessions on a run);
//            "none" (no call can be made)
//   told     what the dispatcher tells the builder: "pass" (the pass calls the run ready),
//            "you" (call it ready yourself), or null (it says neither)
//   as       how the review is told: "verdict", "step", or null for nowhere

import { COMMIT } from "./verdicts.mjs";

const NEW = { review: true, role: true, session: true };
const OLD = { ...NEW, review: false };
const NO_ID = { ...NEW, session: false };

export const WAYS = [
  { way: "loop", ...NEW, join: "lands", told: "pass", as: "verdict" },
  { way: "loop", ...NEW, join: "lost", told: "pass", as: "verdict" },
  { way: "loop", ...NEW, join: "refused", told: "pass", as: "verdict" },
  { way: "loop", ...NEW, role: false, join: "lands", told: "pass", as: "verdict" },
  { way: "loop", ...OLD, join: "lands", told: "you", as: "step" },
  { way: "loop", ...NO_ID, join: "lands", told: "you", as: "step" },
  { way: "by hand", ...NEW, join: "lands", told: "pass", as: "verdict" },
  { way: "by hand", ...NEW, join: "lost", told: "pass", as: "verdict" },
  { way: "by hand", ...NEW, join: "refused", told: "pass", as: "verdict" },
  { way: "by hand", ...NEW, role: false, join: "none", told: "you", as: null },
  { way: "by hand", ...OLD, join: "lands", told: "you", as: "step" },
  { way: "by hand", ...OLD, join: "lost", told: "you", as: null },
  { way: "by hand", ...OLD, role: false, join: "none", told: "you", as: null },
  { way: "by hand", ...NO_ID, join: "none", told: "you", as: null },
  { way: "own reviewer", ...NEW, told: null, as: "verdict" },
  { way: "own reviewer", ...OLD, told: null, as: "step" },
  { way: "own reviewer", ...NO_ID, told: null, as: "step" },
  { way: "autopilot", ...NEW, told: null, as: "verdict" },
  { way: "autopilot", ...OLD, told: null, as: "step" },
  { way: "autopilot", ...NO_ID, told: null, as: "step" },
  { way: "own reviewer, a project's driver watching", ...NEW, told: null, as: "verdict" },
  { way: "own reviewer, a project's driver watching", ...OLD, told: null, as: "step" },
  { way: "autopilot, a project's driver watching", ...NEW, told: null, as: "verdict" },
  { way: "autopilot, a project's driver watching", ...OLD, told: null, as: "step" },
];
const lacks = (w) => [!w.review && "no `review`", !w.role && "no `role`", !w.session && "no session id"].filter(Boolean).join(", ");
export const nameOf = (w) => `${w.way}: ${lacks(w) || "all there"}${w.join ? `, join ${w.join}` : ""}`;

const PASS = "the pass"; // autopilot sends it in its last stage
const RECORDER = "whoever was to record it, with a note that nobody reviewed it";
const NOBODY = "nobody";
const STOPS = "nobody: everybody stops, and a person has it";

/** How the next review ends, once somebody has it reviewed. */
export const NEXT = ["READY", "changes requested", "nobody to be had", "one dies, the next says READY", "a call over a limit, then READY", "READY for a round that is over"];
/**
 * Where reviews are recorded as verdicts: who then says `ready_for_review`, and where the
 * queue has the log, by the last word on the run and in the order of NEXT. `done` counts as
 * finished, in a project's build too, so no row but the first two has it without a pass.
 */
const SENT_BACK = [[PASS, "done"], [NOBODY, "running"], [STOPS, "running"], [PASS, "done"], [PASS, "done"], [NOBODY, "running"]];
export const CELLS = {
  nothing: [[PASS, "done"], [NOBODY, "running"], [RECORDER, "done"], [PASS, "done"], [PASS, "done"], [NOBODY, "running"]],
  // a pass is the end: a review after it, which a person may ask for, takes nothing back
  "a pass": NEXT.map(() => [PASS, "done"]),
  "changes requested": [[PASS, "done"], [NOBODY, "running"], [STOPS, "held review_failed"], [PASS, "done"], [PASS, "done"], [NOBODY, "running"]],
  "a person's send back, after three refusals": SENT_BACK,
  "a person's send back, after a pass": SENT_BACK,
  "the driver's send back, after a refusal": SENT_BACK,
};
export const LAST = Object.keys(CELLS);
/** The cell of a way: autopilot never says ready without a review, and the driver's seat keeps a refused log running for its hour. */
export function cellOf(w, last, next) {
  const [says, queue] = CELLS[last][NEXT.indexOf(next)];
  if (says === RECORDER && w.way.startsWith("autopilot")) return [STOPS, "running"];
  return [says, queue === "held review_failed" && w.way.endsWith("watching") ? "running" : queue];
}

/**
 * Told as a step, or nowhere, it stays as it was before there were verdicts: the builder says
 * ready when its pull request opens, and the queue has let go by the time of any review.
 * Autopilot says it in its last stage, and stops when nobody reviews.
 */
export const STEP_LAST = ["nothing", "changes requested"];
export const STEP_NEXT = NEXT.slice(0, 4);
export const BUILDER = "the builder, when its pull request opens";
export const AUTOPILOT = "autopilot, in its last stage";
export const stepCellOf = (w, next) => (!w.way.startsWith("autopilot") ? [BUILDER, "done"] : next === "changes requested" ? [NOBODY, "running"] : next === "nobody to be had" ? [STOPS, "running"] : [AUTOPILOT, "done"]);

export const cellsOf = (w) => (w.as === "verdict" ? LAST : STEP_LAST).flatMap((last) => (w.as === "verdict" ? NEXT : STEP_NEXT).map((next) => [last, next]));

const verdict = (round, what, more) => ({ review: { round, verdict: what, summary: `From the reviewer of PR #34: ${what === "pass" ? "every criterion is met" : "nothing shows when the list is empty"}.`, ...(what !== "pass" && { required_changes: ["No empty state."] }), commit: COMMIT, ...more } });
const step = (round, what, state) => ({ state, steps: [{ kind: "review", key: `LOG-1:review:pr34:round${round}`, text: `Review round ${round} of PR #34: ${what === "pass" ? "READY FOR HUMAN REVIEW, 0 blocking findings." : "CHANGES REQUESTED, 1 blocking finding. First: No empty state."}` }] });
const note = (id, text) => ({ steps: [{ kind: "note", key: `LOG-1:note:${id}`, text }] });
export const UNREVIEWED = { state: "ready_for_review", ...note("unreviewed", "Nobody reviewed this.") };

/**
 * The reports that the pages ask for, in order: [who, what]. "lead" is the dispatcher,
 * "driver" a project's, "direct" a reviewer whom a person asked. ["press", x] is no report:
 * a person's or the driver's send back, after which the app starts the builder again.
 * `wrong` plays what the pages must not say: "told" (the builder is told that the pass says
 * it, where none will be recorded), "ready" (ready with a note, though the work was refused
 * or sent back), "again" (a verdict on a round that is over, sent for the one that is open),
 * "package" (autopilot's last report, though a send back had closed the round it passed).
 */
export function reports(w, last, next, wrong) {
  const auto = w.way.startsWith("autopilot");
  const sent = w.way === "loop" || w.way === "by hand";
  const watched = w.way.endsWith("watching");
  const who = sent ? "lead" : "builder";
  const told = wrong === "told" ? "pass" : w.told;
  const ended = w.session && { session_ended: true }; // the tool takes it only with a session
  const out = [];
  let round = 1;
  /** One report of the dispatcher's; refused for good under its own id, it goes out under the builder's. */
  const says = (what) => out.push([who, what], ...(w.join === "refused" ? [["builder", what]] : []));
  const fixed = () => out.push(["builder", note(`pr34:fix${round}`, `Fix pushed to PR #34 for round ${round}: the empty state.`)]);
  const stops = (what) => {
    says({ ...what, ...note(`pr34:stuck${round}`, "Unresolved: nothing shows when the list is empty."), ...ended });
    if (sent && w.join !== "refused") out.push(["builder", { session_ended: true }]);
    if (w.join === "refused") out.push(["lead", { session_ended: true }]); // it has no seat to end
  };
  const changes = () => {
    if (w.as === "verdict") says(verdict(round, "changes_requested"));
    if (w.as === "step") says(step(round, "changes_requested", "working"));
    round += 1;
  };
  const ready = () => {
    if (w.as === "verdict") says(verdict(round, "pass"));
    if (w.as === "step") says(step(round, "pass", auto ? "working" : "ready_for_review"));
    if (auto) out.push(["builder", { state: "ready_for_review", summary: "The list says so when it is empty.", ...ended }]);
  };
  const back = (by) => { out.push(["press", by]); round += 1; if (sent && w.join !== "refused") out.push(["lead", {}]); out.push(["builder", { state: "working" }]); fixed(); };

  if (watched) out.push(["driver", { role: "lead" }]);
  if (sent && w.join === "lands") out.push(["lead", w.way === "loop" ? { state: "working" } : {}]);
  const opens = told === "pass" ? "working" : told === "you" ? "ready_for_review" : auto || w.as === "verdict" ? "working" : "ready_for_review";
  out.push(["builder", { state: opens, steps: [{ kind: "pr_opened", key: "LOG-1:pr_opened", text: "#34 The list" }] }]);

  if (last === "a pass") ready();
  if (last === "changes requested") { changes(); fixed(); }
  if (last === "a person's send back, after three refusals") {
    changes(); fixed(); changes(); fixed(); changes();
    round -= 1; // the third opens no round: Logbook hands the log to a person
    stops({});
    back("a person's send back");
  }
  if (last === "a person's send back, after a pass") { ready(); back("a person's send back"); }
  if (last === "the driver's send back, after a refusal") { changes(); stops({ state: "waiting_on_person" }); back("the driver's send back"); }

  const seat = w.join === "refused" ? "helper-1" : "direct"; // no 21st session gets on the run
  const other = (r) => out.push([seat, { role: "reviewer", ...verdict(r, "changes_requested") }]);
  const over = last === "a pass"; // whoever asks for a review now, the agent's own work is over
  if (next === "READY" && !over) ready();
  if (next === "READY" && over) out.push([seat, { role: "reviewer", ...verdict(round, "pass") }]);
  if (next === "changes requested") { if (over) other(round); else { changes(); fixed(); } }
  if (next === "nobody to be had") {
    if (over) return out;
    if (wrong === "ready" || (w.as === "verdict" && last === "nothing" && !auto)) says(UNREVIEWED);
    else if (w.as === "verdict" || auto) stops({ state: "waiting_on_person" });
  }
  if (next === "one dies, the next says READY") {
    for (const n of [1, 2]) out.push([w.join === "refused" ? "builder" : who, { steps: [{ kind: "subagent", key: `LOG-1:subagent:${round}-${n}`, text: `Fresh-eyes reviewer for PR #34, round ${round}` }] }]);
    if (!over) ready();
  }
  if (next === "a call over a limit, then READY") {
    says(verdict(round, "pass", { advice: ["y".repeat(501)] }));
    if (!over) ready();
  }
  if (wrong === "package") {
    // a person asked for a review of their own, it passed, and they sent the log back with a wish
    out.push(["direct", { role: "reviewer", ...verdict(1, "pass") }], ["press", "a person's send back"]);
    return [...out, ["builder", verdict(1, "pass")], ["builder", { state: "ready_for_review", summary: "The list says so when it is empty.", ...ended }]];
  }
  if (next === "READY for a round that is over") {
    other(round);
    if (!over) says(verdict(round, "pass"));
    if (wrong === "again") says(verdict(round + 1, "pass"));
  }
  return out;
}

/** What the pages said before, or must not say: [way, last word, next review, wrong]. */
const by = (way, as) => WAYS.find((w) => w.way === way && w.as === as && [undefined, "lands"].includes(w.join));
export const WRONG = [
  ...WAYS.filter((w) => w.told === "you").map((w) => [w, "nothing", "READY", "told"]),
  ...["loop", "by hand", "own reviewer", "own reviewer, a project's driver watching"].flatMap((way) => LAST.slice(2).map((last) => [by(way, "verdict"), last, "nobody to be had", "ready"])),
  ...["loop", "own reviewer"].map((way) => [by(way, "verdict"), "nothing", "READY for a round that is over", "again"]),
  [by("autopilot", "verdict"), "nothing", "READY for a round that is over", "package"],
];
export const wrongName = ([w, last, next, wrong]) => `${wrong} | ${nameOf(w)} | ${last} | ${next}`;
