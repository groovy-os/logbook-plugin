// What a recorded review does, and what whoever sent it does next. Written by hand, from
// skills/_shared/review-report.md; recorded-verdicts.json is the same played on a real
// Logbook, and skills-review-report.test.mjs holds the two and the page together.
//
//   does   [who, what they report, what then stands], or [a press, its details]
//          what then stands: [next, the run's state, its round, the log's place in the
//          queue, the round and the verdict Flight Deck shows beside the session]
//   next   "fix", "stop" or "done" by the page's own table; "refused <code>"; "" when
//          the report carries no verdict

export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const review = (round, verdict, summary, more) => ({ review: { round, verdict, summary: `From the reviewer of PR #34: ${summary}`, ...more, commit: COMMIT } });
const fail = (round, more) => ({ ...review(round, "changes_requested", "nothing shows when the list is empty.", { required_changes: ["No empty state."], advice: ["The two loops can be one."] }), ...more });
const pass = (round, more) => ({ ...review(round, "pass", "every criterion is met."), ...more });
const ON = { state: "working" };
const stuck = (more) => ({ steps: [{ kind: "note", key: "LOG-1:note:pr34:stuck", text: "Stuck after 3 failed reviews of PR #34: no empty state." }], ...more, session_ended: true });
const fixed = (n) => ({ steps: [{ kind: "note", key: `LOG-1:note:pr34:fix${n}`, text: `Fix round ${n} pushed to PR #34: the empty state.` }] });
const WAITS = { state: "waiting_on_person" };
const HELD = "held review_failed";

const once = ["b1", fail(1), ["fix", "working", 2, "running", "2 none"]];
const twice = [once, ["b1", fail(2), ["fix", "working", 3, "running", "3 none"]]];
const third = ["b1", fail(3), ["stop", "ready_for_review", 3, "running", "3 changes_requested"]];
const toThePerson = [...twice, third, ["b1", stuck(), ["", "ready_for_review", 3, HELD, "3 changes_requested"]]];
const again = [["start", { session: "b2" }], ["b2", ON, ["", "working", 4, "running", "4 none"]]];

/** As the page has it. */
export const CASES = [
  { name: "passes at once", does: [["b1", pass(1), ["done", "ready_for_review", 1, "done", "1 pass"]], ["b1", { session_ended: true }, ["", "ready_for_review", 1, "done", "1 pass"]]] },
  { name: "fails twice, and then passes", does: [once, ["b1", fixed(1), ["", "working", 2, "running", "2 none"]], ["b1", fail(2), ["fix", "working", 3, "running", "3 none"]], ["b1", pass(3), ["done", "ready_for_review", 3, "done", "3 pass"]]] },
  { name: "fails three times", does: toThePerson },
  { name: "--max-rounds 1", does: [once, ["b1", stuck(WAITS), ["", "waiting_on_person", 2, HELD, "2 none"]]] },
  { name: "--max-rounds 2", does: [...twice, ["b1", stuck(WAITS), ["", "waiting_on_person", 3, HELD, "3 none"]]] },
  { name: "--max-rounds 5, in a batch somebody watches", does: [...twice, ["b1", fail(3, ON), ["fix", "working", 4, "running", "4 none"]], ["b1", fail(4, ON), ["fix", "working", 5, "running", "5 none"]], ["b1", fail(5), ["stop", "ready_for_review", 5, "running", "5 changes_requested"]], ["b1", stuck(), ["", "ready_for_review", 5, HELD, "5 changes_requested"]]] },
  { name: "a person sends it back after the third, and it is counted anew", does: [...toThePerson, ["send back", {}], ...again, ["b2", fail(4), ["fix", "working", 5, "running", "5 none"]], ["b2", fail(5), ["fix", "working", 6, "running", "6 none"]], ["b2", fail(6), ["stop", "ready_for_review", 6, "running", "6 changes_requested"]]] },
  { name: "the agent that drives its project sends it back after the third", does: [...toThePerson, ["driver", {}], ...again, ["b2", fail(4), ["fix", "working", 5, "running", "5 none"]], ["b2", pass(5), ["done", "ready_for_review", 5, "done", "5 pass"]]] },
  { name: "passes, with a part left for a person", does: [["b1", pass(1), ["done", "ready_for_review", 1, "done", "1 pass"]], ["b1", { ...WAITS, summary: "Enter the mail service's key.", session_ended: true }, ["", "waiting_on_person", 1, "done", "1 pass"]]] },
  { name: "asks for changes, and all of them are a person's", does: [once, ["b1", { ...WAITS, summary: "Enter the mail service's key.", session_ended: true }, ["", "waiting_on_person", 2, HELD, "2 none"]]] },
  { name: "the answers are lost, and each is sent again", does: [once, once, ["b1", fail(2), ["fix", "working", 3, "running", "3 none"]], third, third] },
  { name: "the answer to a pass is lost", does: [...[1, 2].map(() => ["b1", pass(1), ["done", "ready_for_review", 1, "done", "1 pass"]])] },
  { name: "the answer to the third is lost, and it goes on", does: [...twice, ...[1, 2].map(() => ["b1", fail(3, ON), ["fix", "working", 4, "running", "4 none"]])] },
  { name: "a lead reports for a builder with an id of its own", lead: true, does: [["lead", fail(1), ["fix", "working", 2, "running", "2 none"]], ["lead", fail(2), ["fix", "working", 3, "running", "3 none"]], ["lead", fail(3), ["stop", "ready_for_review", 3, "running", "3 changes_requested"]], ["lead", stuck(), ["", "ready_for_review", 3, "running", "3 changes_requested"]], ["b1", { session_ended: true }, ["", "ready_for_review", 3, HELD, "3 changes_requested"]]] },
  { name: "it was sent back while the reviewer read", does: [...toThePerson, ["send back", {}], ...again, ["b2", { ...review(3, "pass", "all is met.") }, ["refused round_closed", "working", 4, "running", "4 none"]]] },
  { name: "a round that isn't there yet", does: [["b1", fail(4), ["refused no_such_round", "working", 1, "running", "1 none"]], once] },
];

/** What the page forbids, and what comes of it: { says } is its sentence. */
export const TRAPS = [
  { name: "ready for review while the review is still to come", says: "**Never say `ready_for_review` while a review is still to come.** The pass says it.", does: [["b1", { state: "ready_for_review" }, ["", "ready_for_review", 1, "done", "1 none"]], ["b1", fail(1), ["fix", "working", 2, "done", "2 none"]]] },
  { name: "two reviewers in one round, each sent by itself", says: "**Two reviewers in one round** are one verdict: both lists together, and `changes_requested` if either asked for changes. A second one from your session would replace the first.", does: [["b1", pass(1), ["done", "ready_for_review", 1, "done", "1 pass"]], ["b1", fail(1), ["fix", "working", 2, "done", "2 none"]]] },
  { name: "a pass told as a step, after a refusal that was recorded", says: "Each review is told once, in one form", does: [once, ["b1", { state: "ready_for_review", steps: [{ kind: "review", key: "LOG-1:review:pr34:round2", text: "Review round 2 of PR #34: READY FOR HUMAN REVIEW, 0 blocking findings." }] }, ["", "ready_for_review", 2, "running", "2 none"]], ["b1", { session_ended: true }, ["", "ready_for_review", 2, HELD, "2 none"]]] },
  { name: "waiting on a person, beside the verdict", says: "**Nothing else goes in this call:** no `state`, no `review` step, no `risks`.", does: [["b1", fail(1, WAITS), ["refused validation_failed", "working", 1, "running", "1 none"]], ["b1", pass(1, WAITS), ["refused validation_failed", "working", 1, "running", "1 none"]]] },
  { name: "a pass while something is left to fix", says: "Send it only when nothing is left to fix.", does: [["b1", pass(1), ["done", "ready_for_review", 1, "done", "1 pass"]], ["b1", fixed(1), ["", "ready_for_review", 1, "done", "1 pass"]]] },
  { name: "the stop before the verdict", says: "**Send the verdict first, if there is one,** then one more call", does: [["b1", stuck(WAITS), ["", "waiting_on_person", 1, "running", "1 none"]], ["b1", fail(1), ["fix", "working", 2, "running", "2 none"]]] },
  { name: "working, in a report after the third", says: "Never send `working` in a later report to get past `to_person`.", does: [...twice, third, ["b1", ON, ["", "working", 3, "running", "3 changes_requested"]], ["b1", { session_ended: true }, ["", "working", 3, "running", "3 changes_requested"]]] },
];
