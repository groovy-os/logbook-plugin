# The plan on the back of a log

`write_plan(ref, research, stages, session, board)`. A person decides from it, a fresh agent
picks it apart, and after a compaction it is all you have. Plain words, no filler. Over a
limit is refused, never cut; the limits are in the tool's description.

## `research`

In this order, so that what matters most is first:

```
Brief: <the limits the brief you were started with sets: branch, push, pull request, where
  reports go; or "none">
Branch: <branch>, from <base> at <commit>
What I found: <how it works today, and what the log needs changed, with file:line>
What the log says that is no longer true: <each, or "nothing">
Files that will change: <paths>
Red before I started: <test names, or "none">, from <command>
Choices: <each one that mattered: what I chose, what else there was, why>
Assumed: <each, with the question's id when it was asked; or "nothing">
Critique of version <n>: <each point, taken or declined, and why; only on a revision>
Answers: <the person's note this version answers, in their words; only after one>
```

Carry a **Critique** or **Answers** line on into every later version: they say the plan has
been looked at, so nobody orders a second critique.

A small log needs one line for each, and no **Choices** when there was none to make.

## `stages`

Exactly these seven, in this order, `key` and `kind` the same word. Each also has a `title`:
its outcome in this log, in one line. `does` is what happens in
this log, not what the stage is for. `check` is something a person could run or look at.

| key | `does` | `check` |
|---|---|---|
| `readiness` | what was checked | each check, and that it passed |
| `research` | what was read and run | the files and the test command |
| `plan` | the size, and whether a critique follows | the critique, or "small log: none" |
| `build` | the pieces in order, one line each, with their files, tests first | the scoped test command |
| `verify` | the log's verification steps | one line for each criterion: how it will be shown |
| `review` | a fresh reviewer, at most three fix rounds | the verdict on the pull request |
| `package` | what the pull request will say is left out | the pull request, and the run's state |

- **Small:** the title and one or two sentences a stage.
- **Medium and large:** `build` names every piece. A piece no criterion needs isn't in it.
- **After a send back:** only what the person's note asks for.
- **Nothing a person must decide is settled here in silence:** it is a question on the run,
  and a line under **Assumed**.
