# Waiting

## When the plan waits

Logbook decides whether a plan waits, not you: it does in a run the Autopilot queue started, for a person whose settings make plans wait. A run someone starts by hand doesn't wait. The reply says which: `plan_gate` before there is a plan, `plan.approval: "waiting"` after.

You stop after planning: no code changes, no branch pushed, no `build` stage started. More research is fine, and so is the critique, if one is still owed.

Nothing wakes a waiting session. A decision comes only in the reply to a `report_run` (the plugin's hooks bring other agents' notes and warnings between turns, never an approval). So:

1. Report `state: "waiting_on_person"` once, with a step `note` saying which version waits.
2. **Wait ten minutes, in the foreground,** with the longest timeout your shell takes (600000 ms in Claude Code). Never schedule a wake-up, and never end your turn instead.

   ```bash
   node "<skill dir>/scripts/autopilot.mjs" wait --since <plan.written_at>
   ```

   **If your shell cuts it off, or moves it to the background,** it isn't over: run it again with `--until <the until= it printed>` (in the output file, when it was moved). It sleeps only what is left. If it can't run here at all, use `sleep` for ten minutes, and count the twelve hours yourself.
3. `do=report`: call `report_run` with `ref`, `session` and the board alone, and **ask the script again with that reply.** Its answer is the decision:
   - `stage:build`: approved. Report `state: "working"`. A note with the approval (`plan.decision`) is direction.
   - `new-version`: sent back. Answer the note in `plan.decision`; that version may wait in its turn, with a limit of its own.
   - `wait`, or the call failed: wait again. **No answer is never a yes.** A `plan_decision` message that names an older version decides nothing about this one.
4. `do=last-report`: the limit, **12 hours** from when the version was written. Report and ask once more as in 3. Still `wait`: stop, with "Stopped waiting after 12 hours; version <n> still needs approval. Approve it, then start `/logbook:autopilot LOG-N` again." (When the first wait says `last-report` though the version is new, this machine's clock is wrong: count the hours yourself.)

An open question does not make you wait; only a plan does.

**Ten minutes anywhere else** in this skill is the same command, with `--since now`.

## When Logbook can't be reached

No answer, a timeout, a server error. A refusal with a reason is an answer: it won't change by asking again.

- **A report:** carry on with the work, and send it with the next one.
- **The claim, or `write_plan`:** nothing goes ahead without them. Wait as above, with `--since now` the first time and the `since=` it printed after that, and send the same call again: the same plan stored twice changes nothing. At the limit, stop.
- **A push or `gh`:** the commits are safe. Try again after ten minutes, three times; then report the stage failed and stop.
