# Who is reporting: your session id, where you work, and your role

A log's run records each agent working on it as a participant: one per session. The skills
that write into a run (`logbook:build`, `logbook:loop`, and `logbook:review` when a person
asked for the review directly) say who is reporting, so that two agents on one log are never
taken for one, and a person reading the run sees who works where.

Read this file only when your session lists `report_run`. Without the tool, none of it
applies.

## Send only what the schema takes

Every argument named here is sent only when the tool's schema, as your session lists it, has
that argument. Read the schema (a deferred tool's schema is fetched with ToolSearch); never
test by calling the tool. An argument the schema does not have is left out, and the skill
runs exactly as it did before that argument existed.

- `report_run` may take `session`, `client`, `machine` and `branch`.
- `pull_item`, `pull_items` and `get_item` may take `session`.
- `report_run` on a newer server may also take `role`, `worktree` and `scope`. When its
  schema has no `role`, there are no roles: send none, and mention roles nowhere (not in a
  step, a note, a pull request or your report).

## Which session id

The first that applies:

1. **An id your orchestrator handed you in its dispatch.** `logbook:loop` gives each builder
   one of its own. Use it as given.
2. **`LOGBOOK_SESSION_ID`**, when the environment variable is set and not empty. Read it with
   `printenv LOGBOOK_SESSION_ID`. Flight Deck sets it for the agents it starts, and it stays
   the same through `/clear` and a resumed session.
3. **The Claude session id.** The skill that sent you here gives it, in its line "This
   session's Claude session id". Claude Code fills that line in when the skill loads. If the
   line still shows a placeholder (a dollar sign and a name in braces) or nothing at all, you
   have none. What a subagent is given here is not documented: it may be its parent's id,
   which is why a dispatched builder is handed an id (1) and never relies on this one.
4. **None.** Leave `session` out. Never make an id up.

**An id longer than 200 characters is none.** The tools refuse it. Leave `session` out, and
hand no builder an id made from it.

**Use one id throughout.** The same id goes on the claim, on every `report_run`, and on every
later `pull_item` or `get_item` of the log. A call with a different id, or with none after
you sent one, is recorded as a second participant of yours.

**Never write a session id anywhere else.** It goes in the `session` argument, and in the
dispatch of a builder you start. It is never put in a step, a summary, a note, a pull
request, a commit, a file or your report to the person.

## Where you work

- `client`: `cloud` when the environment variable `CLAUDE_CODE_REMOTE` is `true`, otherwise
  `local`.
- `machine`: what `hostname` prints.
- `branch`: the branch you build on (`git branch --show-current` in your worktree), once you
  have cut it. An agent that builds on no branch sends none.
- `worktree` (when the schema has it): the folder you work in, as
  `git rev-parse --show-toplevel` prints it in your worktree, at most 300 characters. An
  agent that edits no files sends none.
- `scope` (when the schema has it): the part of the log you do, in a few plain words, at most
  200 characters. Send it only when you build a part of the log, not all of it.

Each of these stays on your participant until a later report names another, so send them in
your first report after the claim, and again when one changes (the branch, once it is cut).
What you cannot know, leave out.

## Roles (only when `report_run`'s schema has `role`)

- **No role** means you claimed the log and build it. A builder that claims sends no role,
  with one exception: a builder whose own session id already joined this log's run in a role.
  A claim or a report without a role never clears a role, so that builder sends
  `role: "contributor"` in its first report after the claim.
- **`lead`**: an orchestrator that drives the log through builders and reviewers and builds
  nothing itself. A lead may report run state and review rounds.
- **`contributor`**: an agent told to build a part of a log that another agent builds, or a
  builder whose session led, reviewed or watched the log before it was told to build it.
- **`reviewer`**: an agent reviewing the log's pull request, when it reports its own verdict.
- **`observer`**: an agent that only watches. No skill here uses it.

**A role needs a session id.** Send a role only when you have a session id. A report without
`session` is recorded on your person's one participant that has no session, and a builder
that claims without a session id is recorded on that same participant: a `lead` or `reviewer`
sent there would mark the builder as an agent that builds nothing. With no session id, do as
on a server without roles: send no role, hand no builder an id, and mention roles nowhere.

A `report_run` that carries a role, on a log whose run is already open, joins that run without
claiming the log: the log's assignees and status do not change. A role stays until a later
report names another. Sending the same role again changes nothing.

Only participants with no role, or `contributor`, count as working on the log. A lead, a
reviewer or an observer holds nothing: a teammate's queue does not wait for them.

In a reply's `others_on_run` block, each participant's `reported` entry carries its `role`,
`worktree` and `scope`, each only when that agent set it.
