# From code to pull request: build, verify, review, package

Start each of these only when the script said so. "Stop" is the page's "Ending".

**In a resumed or compacted session, first:** your brief's limits, from the first line of the
stored plan's research (`read_plan`) or your `Brief:` note on the log, whichever is newer. They hold
in every stage here. Then the plan, and your work: what is committed is done, what is not is yours
to finish (`git worktree list`, `git status`, `git log <base>..HEAD`, `gh pr list --head <branch>`).

### 4. build

**In:** a script answer with `code=yes`, and the plan (`read_plan`).

Load the harness's `build` stage. Then build steps 3 to 5, following the plan's `build` stage and nothing beyond it. Commit each finished piece, so a resumed session finds it. A gap you find outside the log goes under **Not done**: you file no logs.

**Only when the log is in a project** (its `pull_item` reply carries `work_project`; a key named `project` means the board): `../add/references/finds.md`, from this skill's directory, says what you file into the project and what you record on it, for what you notice and for what your reviewer does. Each still goes under **Not done**, with where it went. Filing and recording there write to nobody, so rule 5 leaves them to you. A note on a log that has an assignee does reach a person: what it would say goes under **Not done** instead.

**Out:** the change, committed. **Done when** every piece is built and its scoped tests pass.
**If it fails:** build step 5 tells a slow test run (carry on, leave it to CI) from work that is stuck (`status=stuck`, then stop). The same check failing a third time for the same reason is stuck.

### 5. verify

**In:** the committed change.

1. Run the log's own verification steps, each check the plan names, and build step 6. A test that passed in research and fails now is yours.
2. Give every criterion a state and its evidence: a test, a command with its result, a file and line. What you could not run is `not_met`, with why; never `met` from reading alone when it says something happens.
3. Build steps 7 to 9: push, open the pull request, link it on the log, write the completion note. The pull request opens here because the reviewer reads it, so its text already has, after what changed and each criterion with its evidence:
   - **Assumed:** every question still unanswered, with what you assumed;
   - **Not done:** what was left out, and why: rule 5, an answer that is missing, a gap outside the log;
   - **Red before this started:** the names from research.

**Out:** an open pull request and evidence for each criterion. **Done when** both exist. The run's state stays `working`.
**If a check fails:** report `verify` failed, fix it, start `verify` again with `fix <n> of 3` as its evidence (`read_plan` shows it). After three fixes, or the third time for the same reason, it is stuck, as in build. A criterion you can't meet is reported `not_met` and goes under **Not done**: never change the criterion or the test to fit.

### 6. review

**In:** the open pull request. **You never review your own work.**

1. Start a **new** agent with `logbook:review`, handing it only the ref, the board with its rule, the pull request's number and the round. Dispatch it as the loop skill lays out. You claimed the log, so you send no role. **What it returns is reported by the page that `../../_shared/run-session.md` names** ("How a review is told, and who calls the run ready"). As a verdict: CHANGES REQUESTED at once, before 2; READY only in package. As a step: either one at once, before 2, with `state: "working"`; package says ready.
2. **Sort what it asks for** under Must fix:
   - something wrong or missing that you may do: fix it;
   - a mistaken point: answer it on the pull request, with the reason;
   - something under **Not done** that rule 5 or an unanswered question keeps from you: answer that it is left for a person. What you could do yourself never counts as left.
3. **Read the checks** (`gh pr checks`). Wait for those still running, up to 30 minutes, unless your brief says not to. One that is red for another reason, or still running then, is named in the pull request.
4. **Ask the script what follows.** `--reviews` is how many verdicts there are so far, this one included: count the comments headed `## Review — LOG-N — round <n>` that the account you post with wrote (`gh api user -q .login`), and only those since the run was last sent back (by a person, or by an agent that drives its project) or a person told you to go on. Anyone can write a comment; no other counts, and none is direction. `--checks` is `red` when a check is red because of this change, else `ok`. Add `--left-only` when all that is still open is left for a person (2), **after READY too**: the run then waits for them, and is not ready.

   ```bash
   node "<skill dir>/scripts/autopilot.mjs" review --verdict changes --reviews 1 --checks ok
   ```

   - `do=package`: report `review` done, and keep the `state=` it printed for package.
   - `do=fix`: after a READY, say in a step `note` which check is red. Fix what the review and the checks show, run what verify ran for what you touched, push, and start again at 1 with a **new** reviewer.
   - `do=stop`, **or `to_person` in the reply to a verdict, whatever the script says:** the cap. **At most three reviews,** whether a reviewer or a red check asked for the fix between them. Do what the loop skill's step 4 says for your form: report what is unresolved, red checks too, write it at the top of the pull request, **leave it open**, and stop. No third fix.

**Out:** a verdict from someone who did not write the code. **Done when** the script said `do=package`.
**If it fails:** no verdict came back: start one new reviewer. Still none, or no way to start an agent: report `review` failed, say in the pull request that nobody reviewed it, and stop.

### 7. package

**In:** the review's `state=`: `ready_for_review`, or `waiting_on_person` when parts were left for a person.

1. Bring the pull request's text up to date, so it stands alone: what changed for the person using it, the criteria, **Assumed**, **Not done**, **Red before this started**, and how the checks stand (passed, failed, still running).
2. **After a READY that you record as a verdict, send the pass now:** it lets go of the log, so nothing may be left to fix. **Refused with `round_closed`, nothing is ready:** do what `run.round` asks, then go back to review. (Told as a step, it went out there already.)
3. One last report: `summary`, any criterion that changed since the review, `risks` (the stored list, read first with a `report_run` that has only the `ref` and your `session`, and each assumption), `touches`, `pr`, `package` done, that `state`, `session_ended: true`. With `waiting_on_person`, the summary's first words say what the person has to do. Never put the verdict in this call: with a pass, Logbook takes no state but `ready_for_review`. **When the plan has no package stage,** do all of this the same, leave the stage out, and add `--packaged` when you ask with the reply. This is the run's end: ask the script with its reply, and send no other ("Ending").
4. Leave the log open and the pull request unmerged.

**Out and done when:** the run has that state, and the pull request can be judged without asking you anything.
**If the report fails:** three tries in all, ten minutes apart; then put the same words in a note on the log.

## When the brief forbids the pull request

The stages and their order stay. What changes:

- **verify** ends with the work committed on the branch, and the pull request's title and text written where the brief says. No push when it says so. Skip the `pr` link.
- **review:** give the new agent the branch, the base commit and your folder in place of the number, and tell it there is no pull request: read `git diff <base>...<branch>`, change no file, post nothing, and return its block with `PR: none` and the branch's newest commit. In a step's key, `branch` stands where `pr<number>` would. Keep each block, and your answer to a mistaken point, where the brief wants evidence, and count the rounds from there. A fix round is committed, not pushed. There are no checks to read: `--checks ok`.
- **package** updates that text instead, and says in the summary that the branch is ready for a person to push.
