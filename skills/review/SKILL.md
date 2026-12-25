---
name: review
description: Reviews a logbook item's pull request with fresh eyes. Dispatching it to a subagent yourself? Run logbook:dispatch first. It reads the item's spec, checks the diff against the acceptance criteria and the repo's own gates, and posts one structured PR comment carrying a READY FOR HUMAN REVIEW or CHANGES REQUESTED verdict. Use when logbook:loop dispatches a review round, or when the user asks for a fresh-eyes review of the PR for LOG-NNN.
---

# Fresh-eyes review of a logbook PR

This is the reviewer role in the gauntlet. It MUST run with **fresh context** — dispatched as a subagent that did **not** write the code. The whole point is an independent read; a reviewer carrying the builder's rationalizations isn't a reviewer.

**What "fresh eyes" means mechanically, so it isn't just a slogan:** you were started as a new agent whose entire input is the item ref(s), the PR number, and the round number. You do **not** have the builder's transcript, notes-to-self, or explanation of why it did what it did — and you must not ask for them. Re-derive the intent from the item spec and the diff alone. Every fix round gets a new reviewer for the same reason. If you find you *are* the agent that wrote this code, stop and say so: the loop is broken and the orchestrator needs to dispatch someone else.

## Inputs you need

- The logbook ref(s), the board, and the PR number. `pull_item("LOG-NNN", board)` for the spec (no board in your brief? resolve it as `../_shared/board.md`, from this skill's directory, says). On a board that isn't the connection's, read only with `pull_item(board, ref)`: never `pull_items` or `get_document`, and never retry a refused `board` call without `board`; the build completion note is then in the PR body under **Writes not made**, not on the item — especially **Acceptance criteria**, any **security / data-isolation considerations**, **Test plan**, and **Docs to update**. You review against the brief, not against your own idea of what the item should be. If you were handed a fused cluster, pull each ref: the diff must satisfy *all* of them. An item may also carry an `overview` — the short read a person sees in front of the brief. It is derived from the description and is not the spec: review against the description's criteria. If the overview is marked `overview_stale: true`, or its criteria are not the description's word for word, note that under "Should consider" so the orchestrator can refresh it — the person approving this PR is reading that list.
- Who asked for the review. **You are dispatched** when another agent started you: you run as a subagent, your task came as an agent's brief and not as words the person typed to you, or you are to hand your result back to an agent. `logbook:loop` and a builder hand you the round number; another session that starts you as a subagent ("get a fresh-eyes review of the PR for LOG-42") may hand you none. **The person asked you directly** only when they typed the request into the session you are, and you are not a subagent. When you cannot tell, you are dispatched. With no round number handed to you, the round is 1, or one more than the latest `## Review — LOG-NNN — round <n>` comment already on the PR. Whoever dispatched you is on the log's run itself, as the orchestrator that leads it or as its builder (`../_shared/run-session.md`, from this skill's directory, "Dispatching a builder or a reviewer"): that is why a dispatched reviewer is handed no session id and joins no run.
- The PR diff: `gh pr view <num> --json title,body,files,baseRefName` and `gh pr diff <num>`.
- The repo's own rules: `CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md`. These are gates, and they're the ones a generic reviewer can't know.
- The board's harness, review stage: run `LOGBOOK_BOARD=<board> node "<skill dir>/../harness/scripts/harness-load.mjs" review` (`<skill dir>` is this skill's base directory; leave off `LOGBOOK_BOARD=<board>` when the board is the connection's default). **If it prints nothing (the board has no harness) or only a "Harness unavailable" line (it can't be loaded and there is no cached copy) or a "Harness not loaded" line (the repo's `.logbook/logbook.json` names a server your key isn't for): skip every harness line below and review exactly as this skill says.** If it prints the review stage's rules (a custom stage attached to `review` is in the same file), they are gates alongside the house rules. A file that opens with "cached copy … (stale)" is the last copy fetched: use it, and say so under "Should consider".

## Process

1. **Run the engine, don't re-implement it.** If the repo or your CLI provides a general code-review command or skill, invoke it on the branch first for the correctness/simplification pass (use its heavyweight/multi-agent mode on high-risk items). Let it find the generic bugs so you can spend your attention on the project gates below. If no such tool exists, do that pass yourself, briefly.

2. **Then apply the project gate checklist** the generic reviewer doesn't know about:

   - [ ] **Every acceptance criterion** in the spec is satisfied by the diff (cite the file/line that satisfies each, or flag it missing).
   - [ ] **The build completion note** (an `add_note` on the item) exists and answers *"what problem were we solving?"* — and the diff actually delivers that. If the note is missing, or its stated problem doesn't match what the code does, that's a must-fix: the change may have drifted from the spec.
   - [ ] **The repo's house rules** (`CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md`) are honored — architecture boundaries, layering, naming, error handling, whatever it mandates.
   - [ ] **The harness's review rules** — only when the review stage printed rules: each one is honored. A broken rule is a Must fix that names it by number (`#9`); list the numbers you checked and found honored under Verified ✓.
   - [ ] **Authorization / data isolation**, where the project has such a model: cross-row foreign keys from request input are validated at the *service* layer (not just the route), returning **404 rather than 403** on a mismatch so existence doesn't leak; tenant/owner identifiers are derived from the authenticated principal, not accepted in request bodies or echoed in responses; new routes sit behind the project's authorization dependency rather than a raw current-user fetch; any new pre-auth path is justified and allowlisted.
   - [ ] **Tests:** scoped tests exist for the change and actually assert the behaviour (not just that nothing threw). If the project keeps integration/scenario tests, the high-value ones are present and follow the repo's existing naming and header conventions. Pay extra attention to modules whose *only* coverage is end-to-end — money paths and state machines must be covered there or nowhere.
   - [ ] **Docs in the same PR:** architecture/design doc + module README updated if the structure or surface changed; generated or frozen docs not hand-edited.
   - [ ] **Migrations:** if the project uses sequential migrations, the branch leaves a single head and its parent chains cleanly off the current head — not off another unmerged branch. The revision id and parent are recorded in the PR body for the merge planner. Any project-specific invariant (mirrored columns, committed schema snapshot, per-schema application) is satisfied.
   - [ ] **CI will pass:** no obvious format/lint/type violations in the diff, judged against the checks the repo's CI config actually runs.

3. **Render a verdict** and post ONE structured comment on the PR.

## The PR comment format

Post exactly one comment per review round (`gh pr comment <num> --body ...`). Lead with the verdict so the builder and orchestrator can parse it without reading the whole thing:

```
## Review — LOG-NNN — round <n>

**Verdict: CHANGES REQUESTED**   (or: **READY FOR HUMAN REVIEW**)

### Must fix (blocks readiness)
- `path/to/file:42` — <what's wrong, why it matters, which gate/criterion it fails>

### Should consider (non-blocking)
- <smaller correctness/clarity/efficiency notes>

### Verified ✓
- <acceptance criteria / gates that pass — gives the builder and a human confidence>

### Harness rules
- Checked: #3, #12 · Broken: #9 (`path/to/file:42`)
```

The **Harness rules** section appears only when the review stage printed rules; with no harness, leave it out and the comment is exactly as before. Name every rule by its number, applied or broken, so the team can see which rules pull their weight.

**Tag each Must fix with its kind**, only when the review stage printed rules and this session lists `propose_harness_change`: end the finding with `[kind: <slug>]`, or `[kind: <slug> · rule #9]` when a harness rule covers it. The slug names the kind of mistake, not this instance, in two to four lowercase words (`edited-migration`, `missing-tenancy-test`). Before you make one up, run `LOGBOOK_BOARD=<board> node "<skill dir>/../harness/scripts/harness-learn.mjs" kinds --pr <num>`, which prints the slugs that earlier rounds here and recent reviews in this repo used, and reuse one that fits: that is how a repeat is found. The tag goes in the comment only, not in the block below.

Return the same verdict line to whoever dispatched you; the orchestrator routes on it. Whenever you are dispatched (Inputs: another agent started you, with or without a round number), return this block under it, so whoever dispatched you can record the round without reading the PR comment again. A person who asked for the review directly gets the verdict as before, and no block:

```
VERDICT: CHANGES REQUESTED   (or: READY FOR HUMAN REVIEW)
ROUND: <n>
PR: <num>
MUST FIX: <count>
- criterion: "<the acceptance criterion it fails>" | <the Must fix line, as posted>
- criterion: none | <the Must fix line, as posted>
SHOULD CONSIDER: <count>
- <the Should consider line, as posted>
VERIFIED CRITERIA: <count>
- criterion: "<the acceptance criterion>" | <the file/line or test that satisfies it>
```

Every item of the comment's Must fix and Should consider sections is in the block, one line each, and the counts are theirs. Name a criterion word for word as the item's task checklist has it (`tasks` in the `pull_item` payload); in a fused cluster put its log's ref first (`criterion: LOG-NNN "<…>"`). A Must fix that fails no acceptance criterion (a house rule, a harness rule, a bug the brief did not foresee) is `criterion: none`. List under VERIFIED CRITERIA every acceptance criterion you found met this round, so one a previous round failed can be cleared. The block is what you return, never what you post: the PR comment format above is unchanged. Dispatched, you record none of it on the log yourself, whatever tools your session lists (`report_run` included): see Boundaries.

## Verdict rules

- **CHANGES REQUESTED** if *any* "Must fix" exists: an unmet acceptance criterion, an authorization/isolation gap, a missing test or doc gate, a real correctness bug, or a CI-breaking lint/type error.
- **READY FOR HUMAN REVIEW** only when every acceptance criterion is met, every gate passes, and there are no Must-fix items. This is the signal the loop terminates on — be honest; a false READY wastes the human's review slot, which is the scarce resource the whole system protects.
- Default to skepticism. If you're unsure whether something is a real problem, list it as Must-fix with your reasoning rather than waving it through — the builder can push back, and that exchange is cheaper than a bad merge.

## Reporting your verdict into the run

**Only when a person asked you for this review directly, and only when this session lists `report_run`.** Dispatched (Inputs says how you tell: you run as a subagent, or another agent started you), whether or not you were handed a round number: skip this section, make no run report, and return your verdict block to whoever dispatched you. A dispatched reviewer never reports, because the session id it would find may be its dispatcher's: `LOGBOOK_SESSION_ID` is the same in a subagent's shell as in its parent's, and what a subagent is given as its Claude session id is not documented. A report under that id would be recorded as the dispatcher's own, and a role sent with it would turn a builder or a lead into a reviewer. Whoever dispatched you reports your verdict, and you write nothing to the log, so nothing is reported twice. The tool counts when the session lists it among its tools, loaded or deferred by name: a deferred tool's schema is not loaded until you fetch it (with ToolSearch), so fetch it first, then use it. It is absent only when it is listed nowhere. Then the server has no runs yet: skip this section, review exactly as this skill says, and mention runs nowhere. Read the tool list; never test by calling it.

Once the PR comment is posted, report the same verdict into the log's run, so a person who reads the run sees the review without opening GitHub:

- **Who is reporting.** `../_shared/run-session.md` (from this skill's directory) says which session id is yours and which of `session`, `client` and `machine` you send: only those the tool's schema has. This session's Claude session id, which that file's order names third: `${CLAUDE_SESSION_ID}`. Pass the same `session` on both calls below. Never write the session id anywhere but that argument.
- **Your role, when the schema has `role`.** Only when `report_run`'s schema has `role` and you have a session id: send `role: "reviewer"` on both calls below. It joins the run without claiming the log, and a reviewer is not counted as working on it. When the schema has no `role`, or you have no session id, send none and mention roles nowhere: a report without a session id is recorded on the same participant as a builder that claimed without one, and a role sent there would mark that builder as a reviewer.
- **Never claim the log.** You read it with `pull_item` without `claim`. A `no_open_run` refusal means nobody has claimed the log, so there is no run to report into: carry on.
- **First read the stored risks.** Call `report_run` with the log's `ref` alone (plus who is reporting, and the role when the schema has it): it reads the run and reports nothing. Take the `risks` in the reply and drop the entries that open `Review: ` (an earlier round's).
- **Then one call** with:
  - a step of kind `review`, key `<ref>:review:pr<PR number>:round<n>`, and the text `Review round <n> of PR #<PR number>: CHANGES REQUESTED, <k> blocking findings. First: <the first Must fix line>` or `Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW, 0 blocking findings.` It is one line of at most 300 characters: cut the quoted finding to fit, never the verdict, the round or the count.
  - `criteria`: each Must fix that names an acceptance criterion as `{task, state: "not_met", evidence: "Review round <n>: <your line>"}`, and each criterion you verified as `{task, state: "met", evidence: "Review round <n>: <your line>"}`.
  - `risks`: the list you read, then each Should consider item and each Must fix that names no criterion, one string each, opening `Review: ` and cut to 500 characters. `risks` replaces the stored list, so if the read did not land, leave `risks` out: never send a list that would drop the builder's.
  - `state`: `working` on CHANGES REQUESTED, `ready_for_review` on READY FOR HUMAN REVIEW.
- **In a fused cluster**, each log's criteria go on that log's own `ref`, without the ref you put in front of them in the block. The `run.id` in the reply says whether the logs share one run. One shared run gets the step, the risks and the state once, on the first log's `ref`. Where each log has a run of its own, every log's run gets the step (with that log's ref in the key), all of this round's risks after its own stored ones, and the state.
- **On another board:** pass `board` when `list_boards`' `accepts_board` lists `report_run`. When it doesn't, make no run report, and tell the person the verdict is on the PR only.
- **A failed `report_run` never fails the review.** The PR comment is the verdict; the run is a copy. On `validation_failed`, fix what the message names and send it once more. On anything else, try once more at most, then tell the person in your reply that the verdict did not reach the run, and why.

## Tell the harness what you learned

**Only when the review stage printed rules**, once the PR comment is posted, dispatched or not. Read `../_shared/harness-learning.md` (from this skill's directory); each half runs only when this session lists its tool.

- **Report the rules you checked**: `report_harness_usage` with `stage: "review"`, the log's `ref`, the `round`, `cited` the numbers on your **Checked** line and `broken` those on **Broken**. Dispatched, the `session` is the Claude session id given under "Who is reporting" above (for this tool, and only this one, you send it); asked directly, the one you report the verdict under.
- **The same kind of failure sent back twice becomes a proposal.** On CHANGES REQUESTED, run `LOGBOOK_BOARD=<board> node "<skill dir>/../harness/scripts/harness-learn.mjs" repeats --pr <num>` (leave off `LOGBOOK_BOARD=<board>` when the board is the connection's default; add `--repo <owner/name>`, here and to `kinds`, when your folder is not a checkout of the pull request's repo). It reads the tagged Must fix findings on this pull request and the repo's recent ones, and prints a candidate for each kind sent back at least twice, with both as evidence. `[]` means none, unless it says no harness loaded: then run it from the folder your stage loaded in. When it says a finding has no tag it can read, fix the tag in your comment (`gh pr comment <num> --edit-last`) and run it once more. For each, write the rule's words and file it with `propose_harness_change`: an `edit` of the rule it names, or an `add`.
- **A rule that contradicts** another rule, the house rules or the code is proposed for an edit or a retirement, never left in place.
- **Say what you filed**: tell the person, or, dispatched, add one line under the block you return: `HARNESS PROPOSALS: #4 (edit #9, the same failure in rounds 1 and 2)`. Filed none: no line.

No harness, no change: nothing is tagged, run, reported or proposed, and the review is exactly as this skill says.

## Boundaries

- **You review and comment. You do not fix.** Fixing is the builder's job in the next round — keeping the roles separate is what makes "fresh eyes" mean something.
- **You do not write to logbook.** Read the item, post to GitHub, return your findings. Status changes, notes, and any spawned items are the orchestrator's writes — a reviewer editing the item it's judging is the same collapse of roles as fixing the code. The one exception is the verdict of a review a person asked you for directly, sent with `report_run` as "Reporting your verdict into the run" says. Beside the item, `report_harness_usage` and `propose_harness_change` write to the board's harness, never to the item you are judging, so they are yours to call, dispatched or not ("Tell the harness what you learned").
- **Review against the spec as written.** If the spec itself is wrong or incomplete, say so in the comment (the orchestrator can route it back to `logbook:add`) rather than silently reviewing against a different target.
- **Green build ≠ reviewed UI.** For a PR that changes a user-facing surface, note in your comment that a human visual pass is still required against the item's `ux-spec.md` depth bar — `logbook:loop` runs that gate before merge. Type-checkers cannot see a thin surface.
