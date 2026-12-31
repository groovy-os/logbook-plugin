# Telling a review as a step

Read this once a reviewer is about to be started, and only where `run-session.md` ("How a review
is told, and who calls the run ready") sends you here: a server that records no verdicts, or no
session id of your own. It is for whoever dispatched the reviewer, and for one whom a person asked
directly. A dispatched reviewer reports nothing. What you send is your word about what a reviewer
found: never call it proof.

One call, when the reviewer returns: a step of kind `review`, the `state`, the criteria (as the
section "Criteria" of `review-report.md` says) and the risks.

| The reviewer returns | The step's `text` | `state` |
|---|---|---|
| CHANGES REQUESTED | `Review round <n> of PR #<PR number>: CHANGES REQUESTED, <k> blocking findings. First: <the first Must fix line>` | `working` |
| READY FOR HUMAN REVIEW | `Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW, 0 blocking findings.` | `ready_for_review` (`logbook:autopilot`: `working`) |

- **The key** is `<ref>:review:pr<PR number>:round<n>`. `<k>` is the count of Must fix items; one
  reads `1 blocking finding`. The text is one line of at most 300 characters: cut the quoted finding,
  never the verdict, the round or the count.
- **Stop after three failed reviews,** or at the limit you were given. The same call then has
  `state: "waiting_on_person"` in place of `working`, and a step `note` last in its `steps` that says
  what is unresolved (key `<ref>:note:pr<PR number>:stuck`), so it is the run's newest step. That one
  call is the whole stop: no second note, and no `session_ended`.
- **Risks:** each Should consider line and each Must fix that names no criterion, one string each,
  opening `Review: `, cut to 500 characters. `risks` replaces the stored list and the builder's own are
  in it, so read them just before: call `report_run` with that log's `ref` and who is reporting, and
  nothing else, take the `risks` in the reply, drop those that open `Review: ` (an earlier round's), and add this round's. At most 50;
  the builder's come first. If the read did not land, leave `risks` out: never send a list that would
  drop the builder's. Say then which log and round it was.
- **In a fused cluster** one shared run gets the step, the risks and the state once, on the first log's
  `ref`: a second list would replace the first. Where each log has its own run, every one gets the step
  (its own ref in the key), the state, and the round's whole list after its own stored risks.
