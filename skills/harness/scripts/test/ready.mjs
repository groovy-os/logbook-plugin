// Who calls a log's run ready for review, and when: every way a builder is started, with
// and without what the server and the session offer. Written by hand from the rule in
// skills/_shared/run-session.md; recorded-ready.json is each of them played on a real
// Logbook, and skills-ready.test.mjs holds the two and the pages together.
//
//   way      who starts the builder, and so who has its pull request reviewed
//   review   report_run's schema has `review` with `commit`; role: it has `role`
//   session  the agent has a session id
//   join     the dispatcher's place on the run: "lands"; "lost" (its first call never
//            arrived); "refused" (for good: a person holds at most 20 sessions on a run);
//            "none" (no call can be made)
//   told     what the dispatcher tells the builder: "pass" (the pass calls the run ready),
//            "you" (call it ready yourself), or null (it says neither)
//   says     who then says `ready_for_review`, and when
//   as       how the review is told: "verdict", "step", or null for nowhere

import { COMMIT } from "./verdicts.mjs";

const NEW = { review: true, role: true, session: true };
const OLD = { ...NEW, review: false };
const NO_ID = { ...NEW, session: false };
const PASS = "the pass";
const BUILDER = "the builder, when its pull request opens";
const LAST = "autopilot, in its last stage";
const PASS_LAST = "the pass, which autopilot sends in its last stage";

export const WAYS = [
  { way: "loop", ...NEW, join: "lands", told: "pass", says: PASS, as: "verdict" },
  { way: "loop", ...NEW, join: "lost", told: "pass", says: PASS, as: "verdict" },
  { way: "loop", ...NEW, join: "refused", told: "pass", says: PASS, as: "verdict" },
  { way: "loop", ...NEW, role: false, join: "lands", told: "pass", says: PASS, as: "verdict" },
  { way: "loop", ...OLD, join: "lands", told: "you", says: BUILDER, as: "step" },
  { way: "loop", ...NO_ID, join: "lands", told: "you", says: BUILDER, as: "step" },
  { way: "by hand", ...NEW, join: "lands", told: "pass", says: PASS, as: "verdict" },
  { way: "by hand", ...NEW, join: "lost", told: "pass", says: PASS, as: "verdict" },
  { way: "by hand", ...NEW, join: "refused", told: "pass", says: PASS, as: "verdict" },
  { way: "by hand", ...NEW, role: false, join: "none", told: "you", says: BUILDER, as: null },
  { way: "by hand", ...OLD, join: "lands", told: "you", says: BUILDER, as: "step" },
  { way: "by hand", ...OLD, join: "lost", told: "you", says: BUILDER, as: null },
  { way: "by hand", ...OLD, role: false, join: "none", told: "you", says: BUILDER, as: null },
  { way: "by hand", ...NO_ID, join: "none", told: "you", says: BUILDER, as: null },
  { way: "own reviewer", ...NEW, told: null, says: PASS, as: "verdict" },
  { way: "own reviewer", ...OLD, told: null, says: BUILDER, as: "step" },
  { way: "own reviewer", ...NO_ID, told: null, says: BUILDER, as: "step" },
  { way: "autopilot", ...NEW, told: null, says: PASS_LAST, as: "verdict" },
  { way: "autopilot", ...OLD, told: null, says: LAST, as: "step" },
  { way: "autopilot", ...NO_ID, told: null, says: LAST, as: "step" },
  { way: "own reviewer, a project's driver watching", ...NEW, told: null, says: PASS, as: "verdict" },
  { way: "own reviewer, a project's driver watching", ...OLD, told: null, says: BUILDER, as: "step" },
  { way: "autopilot, a project's driver watching", ...NEW, told: null, says: PASS_LAST, as: "verdict" },
  { way: "autopilot, a project's driver watching", ...OLD, told: null, says: LAST, as: "step" },
];
/** What the reviewer returns, round by round; "none": no reviewer could be started. */
export const ENDS = { "READY at once": ["pass"], "one fix, then READY": ["changes_requested", "pass"], "no reviewer could be started": ["none"] };

const lacks = (w) => [!w.review && "no `review`", !w.role && "no `role`", !w.session && "no session id"].filter(Boolean).join(", ");
export const nameOf = (w) => `${w.way}: ${lacks(w) || "all there"}${w.join ? `, join ${w.join}` : ""}`;

const verdict = (round, what) => ({ review: { round, verdict: what, summary: `From the reviewer of PR #34: ${what === "pass" ? "every criterion is met" : "nothing shows when the list is empty"}.`, ...(what !== "pass" && { required_changes: ["No empty state."] }), commit: COMMIT } });
const step = (round, what, state) => ({ state, steps: [{ kind: "review", key: `LOG-1:review:pr34:round${round}`, text: `Review round ${round} of PR #34: ${what === "pass" ? "READY FOR HUMAN REVIEW, 0 blocking findings." : "CHANGES REQUESTED, 1 blocking finding. First: No empty state."}` }] });
const note = (id, text) => ({ steps: [{ kind: "note", key: `LOG-1:note:${id}`, text }] });

/**
 * The reports that the pages ask for, in order: [who, what]. "lead" is the dispatcher,
 * and "driver" a project's. `told` is another thing said to the builder than the rule has.
 */
export function reports(w, ends, told = w.told) {
  const auto = w.way.startsWith("autopilot");
  const sent = w.way === "loop" || w.way === "by hand";
  const out = [];
  if (w.way.endsWith("watching")) out.push(["driver", { role: "lead" }]);
  if (sent && w.join === "lands") out.push(["lead", w.way === "loop" ? { state: "working" } : {}]);
  const opens = told === "pass" ? "working" : told === "you" ? "ready_for_review" : auto || w.as === "verdict" ? "working" : "ready_for_review";
  out.push(["builder", { state: opens, steps: [{ kind: "pr_opened", key: "LOG-1:pr_opened", text: "#34 The list" }] }]);
  const who = sent ? "lead" : "builder";
  const ended = w.session && { session_ended: true }; // the tool takes it only with a session
  /** One report of the dispatcher's; refused for good under its own id, it goes out under the builder's. */
  const says = (what) => out.push([who, what], ...(w.join === "refused" ? [["builder", what]] : []));
  for (const [i, what] of ends.entries()) {
    if (what === "none") {
      if (auto) return [...out, ["builder", { state: "waiting_on_person", ...note("review-failed", "Nobody could review this."), ...ended }]];
      if (w.as === "verdict") says({ state: "ready_for_review", ...note("unreviewed", "Nobody reviewed this.") });
      return out;
    }
    if (w.as === "verdict") says(verdict(i + 1, what));
    if (w.as === "step") says(step(i + 1, what, what === "pass" && !auto ? "ready_for_review" : "working"));
    if (what !== "pass") out.push(["builder", note(`pr34:fix${i + 1}`, `Fix round ${i + 1} pushed to PR #34: the empty state.`)]);
  }
  if (auto) out.push(["builder", { state: "ready_for_review", summary: "The list says so when it is empty.", ...ended }]);
  return out;
}

/** What the pages said before: every builder that is reviewed is told that the pass calls its run ready. */
export const WRONG = WAYS.filter((w) => w.told === "you");
