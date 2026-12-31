# Recording a review as a verdict

Read this once a reviewer is about to be started, and only where `run-session.md` ("How a review
is told, and who calls the run ready") sends you here. It is for whoever dispatches a reviewer
(`logbook:loop`, `logbook:build`, `logbook:autopilot`, or an agent in no skill), who reports from
the block the reviewer returns; and, down to "What follows", for a reviewer whom a person asked
directly, who reports its own. A dispatched reviewer reports nothing.

What you send is your word about what a reviewer found. Never call it proof, here or anywhere.

## The verdict

**When you start the reviewer,** keep the `round` in the reply to what you report then, your step
`subagent` or your join (1 when it has none). That is the run's round, and the verdict is about it,
whatever number the reviewer's comment carries.

**When it returns,** before you act on what it says, one call with your `session` (and your role,
if you have one):

```json
{
  "ref": "LOG-42",
  "review": {
    "round": 1,
    "verdict": "changes_requested",
    "summary": "From the reviewer of PR #34: the list works, and nothing shows when it is empty.",
    "required_changes": ["`app/list.tsx:42` — no empty state, so criterion 2 is not met"],
    "advice": ["`app/list.tsx:60` — the two loops can be one"],
    "commit": "0123456789abcdef0123456789abcdef01234567"
  },
  "criteria": [{ "task": "The list says so when it is empty", "state": "not_met", "evidence": "Review round 1: no empty state in app/list.tsx:42" }]
}
```

- `verdict`: `changes_requested` for CHANGES REQUESTED, `pass` for READY FOR HUMAN REVIEW.
- `summary`: what it found, opening `From the reviewer of PR #<num>: `. At most 1,000 characters.
- `required_changes`: **every** Must fix line, those that name a criterion too: the next builder is
  handed this list. At most 20. None with a pass.
- `advice`: every Should consider line. At most 10.
- `commit`: the block's `COMMIT:` line. Without one, leave it out; never put in one you looked up
  yourself.
- `criteria`: as "Criteria" below says.

A line may have 500 characters, and a call over any limit is refused whole: cut a line at its end,
and when there are too many, make the last one `<n> more in the pull request's comment`.

**Nothing else goes in this call:** no `state`, no `review` step, no `risks`. Logbook sets the
state, writes the round's steps and tells the project's conversation itself.

- **No answer, or a timeout:** send the same call again, word for word. It is kept once.
- **`round_closed`:** the log was sent back, or reviewed, while the reviewer read. The verdict is
  about work that is over: never send it for another round. `run.round` says what is asked now.
- **`no_such_round`:** the message names the run's round. Send it once more with that.

## Criteria

Each Must fix that names an acceptance criterion: `{task: "<the criterion, as the reviewer returned
it>", state: "not_met", evidence: "Review round <n>: <the reviewer's line>"}`. Each criterion it
verified: `{task, state: "met", evidence: "Review round <n>: <the reviewer's line>"}`, which is how one
that an earlier round set to `not_met` goes back to `met`. The opening words say whose evidence it is,
since it replaces the builder's. `evidence` is at most 2,000 characters.

In a fused cluster the reviewer returns a criterion with its log's ref in front (`criterion: LOG-NNN
"<the criterion>"`): strip the ref, and send the criterion on that log's `ref`. One the reply marks
`matched: false` matched no task: as a verdict it is among the required changes already; as a step,
send it as a risk.

## What follows

| `reported.review` in the reply | Do |
|---|---|
| `opened` | fix it, then start a new reviewer, for the round it names |
| `to_person: true` | **stop:** Logbook hands the log to a person after three failed reviews in a row, counted from when it was last sent back |
| neither, after a pass | done |
| `recorded: "unchanged"`, for changes requested | it had arrived before: a `round` in the reply above the one you reviewed means `opened`, the same one means `to_person` |

- **The reply decides,** not your own count. A lower limit of your own still stops you sooner.
- **Never say `ready_for_review` while a review is still to come.** The pass says it.
- **A pass is the end.** The queue lets go of the log and people may merge it. Send it only when
  nothing is left to fix. If it can't be sent yet (a check is red because of the change), say so in a
  step `note`, fix it, and have the same round reviewed again.
- **Two reviewers in one round** are one verdict: both lists together, and `changes_requested` if
  either asked for changes. A second one from your session would replace the first.
- **Going on after the third** is only for a batch started with `--max-rounds` above 3: from the
  third failed review on, each one that you will fix carries `state: "working"` in the same call.
  Never send `working` in a later report to get past `to_person`.
- **You dispatched the builder too, and your verdict won't land under your own id** (another
  refusal, or no answer twice): send it, and all you still report on this log, under the id you gave
  the builder, without a role, as it would for a reviewer of its own. The builder waits for the pass,
  so nobody else calls the run ready. If that doesn't land either, tell the person.

## Stopping

**Send the verdict first,** then one more call with a step `note` that says what is unresolved (key
`<ref>:note:pr<PR number>:stuck`) and `session_ended: true`:

- **after `to_person`: with no `state`.** The run already waits for a person, who can send it back.
- **at a limit of your own, when you are stuck, or with a part left for a person** (after a pass
  too): with `state: "waiting_on_person"`.

**The queue lets go of a refused log only when every agent of yours on it has ended.** If you handed
the builder a session id, send `report_run(ref, session: <that id>, session_ended: true)` for it too,
once it has returned.

## A fused cluster

Logs that share one run (`run.id` in a reply says so) get the verdict once, on the first log's `ref`;
on each other log's `ref` send only its criteria. Where each log has its own run, every log's `ref`
gets the verdict, the stop and its own criteria, each with that run's own round: read it, with the
`ref`, who is reporting and nothing else, when you start the reviewer.
