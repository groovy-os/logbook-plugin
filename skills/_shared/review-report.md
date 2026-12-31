# Reporting a review into the run

Read this once a reviewer is about to be started, and only when your session lists
`report_run`. It is for whoever dispatches a reviewer (`logbook:loop`, `logbook:build`,
`logbook:autopilot`, or an agent in no skill), who reports from the block the reviewer returns;
and for a reviewer whom a person asked directly, who reports its own. A dispatched reviewer
reports nothing.

What you send is your word about what a reviewer found. Never call it proof, here or anywhere.

## Which form

- **As a verdict:** `report_run`'s schema has `review`, with `commit` among its fields, **and**
  you have a session id (`run-session.md`).
- **As a step** (the last section): in every other case, on an older server or without a session
  id. Then nothing about verdicts below applies, and you mention them nowhere.

Read the schema; never test by calling. Each review is told in one form, once.

## The verdict

**When you start the reviewer,** keep the `round` in the reply to your step `subagent` (1 when it
has none). That is the run's round, and the verdict is about it, whatever number the reviewer's
comment carries.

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

**Never say `ready_for_review` while a review is still to come.** A queue takes it as finished, for
good. The state stays `working`; the pass changes it.

**A pass is the end.** The queue lets go of the log and people may merge it. Send it only when
nothing is left to fix. If it can't be sent yet (a check is red because of the change), say so in a
step `note`, fix it, and have the same round reviewed again.

**Two reviewers in one round** are one verdict: both lists together, and `changes_requested` if
either asked for changes. A second one from your session would replace the first.

## What follows

| `reported.review` in the reply | Do |
|---|---|
| `opened` | fix it, then start a new reviewer, for the round it names |
| `to_person: true` | **stop:** Logbook hands the log to a person after three failed reviews in a row, counted from when it was last sent back |
| neither, after a pass | done |
| `recorded: "unchanged"`, for changes requested | it had arrived before: a `round` in the reply above the one you reviewed means `opened`, the same one means `to_person` |

A reviewer whom a person asked directly tells them what the reply says, and does none of it.

- **The reply decides,** not your own count. A lower limit of your own still stops you sooner.
- **No answer, or a timeout:** send the same call again, word for word. It is kept once.
- **`round_closed`:** the log was sent back, or reviewed, while your reviewer read. Its verdict is
  about work that is over: never send it for another round. `run.round` says what is asked now.
- **`no_such_round`:** the message names the run's round. Send it once more with that.
- **Going on after the third** is only for a batch started with `--max-rounds` above 3: from the
  third failed review on, each one that you will fix carries `state: "working"` in the same call.
  Never send `working` in a later report to get past `to_person`.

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
gets the verdict, the stop and its own criteria, each with that run's own round: read it with the
`ref` alone when you start the reviewer.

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

## As a step

One call: a step of kind `review`, the `state`, the criteria and the risks.

| The reviewer returns | The step's `text` | `state` |
|---|---|---|
| CHANGES REQUESTED | `Review round <n> of PR #<PR number>: CHANGES REQUESTED, <k> blocking findings. First: <the first Must fix line>` | `working` |
| READY FOR HUMAN REVIEW | `Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW, 0 blocking findings.` | `ready_for_review` |

- **The key** is `<ref>:review:pr<PR number>:round<n>`. `<k>` is the count of Must fix items; one
  reads `1 blocking finding`. The text is one line of at most 300 characters: cut the quoted finding,
  never the verdict, the round or the count.
- **When you stop there,** the same call has `state: "waiting_on_person"` in place of `working`, and
  the stuck `note` last in its `steps`, so what is unresolved is the run's newest step.
- **Risks:** each Should consider line and each Must fix that names no criterion, one string each,
  opening `Review: `, cut to 500 characters. `risks` replaces the stored list and the builder's own are
  in it, so read them just before: call `report_run` with that log's `ref` alone, take the `risks` in
  the reply, drop those that open `Review: ` (an earlier round's), and add this round's. At most 50;
  the builder's come first. If the read did not land, leave `risks` out: never send a list that would
  drop the builder's. Say then which log and round it was.
- **In a fused cluster** one shared run gets the step, the risks and the state once, on the first log's
  `ref`: a second list would replace the first. Where each log has its own run, every one gets the step
  (its own ref in the key), the state, and the round's whole list after its own stored risks.
