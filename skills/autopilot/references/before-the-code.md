# Before the code: readiness, research, plan

Nothing in the repository changes in these three stages. "Stop" is the page's "Ending".

### 1. readiness

**In:** the ref and your brief.

1. **Read the log without claiming it:** `pull_item(ref, board, session)`. Stop here, unclaimed, with a note on the log saying why, when it is done already; when "Sizes" refuses it; when it is `in_progress` or `stuck` and its assignees do not include your person (`whoami`); or when "Two agents, one log" says to stop.
2. **Claim it** (build steps 0 and 1, with your `session` and `base_branch`) and send `claimed` with the start of this stage. If the reply carries `plan`, ask the script now: this may not be a fresh start. **Going on with a plan this session did not write** (`keep-plan`, `wait` or a `stage:`)? It opens with an earlier brief's limits. Before anything else, put yours in a note on the log: `Brief: <your limits, or "none">`.
3. **Can it be built alone?**
   - It has acceptance criteria someone else could check.
   - It is about this repository: any repository it names is this one (`git remote get-url origin`), and the files it says to change are here.
   - Every log it is `blocked_by` is done, or its change is already on the base branch.
   - A log with a user-facing surface has its `ux-spec.md`. If not, run `logbook:ux`, as build step 1 says, before you go on.
4. **Load the harness's `plan` stage,** as the page says.
5. **Cut the branch and the worktree** (build step 2, its worktree guard included), unless your brief says which branch is checked out, or this run already has one (`git worktree list`, and the log's `branch:` link).

**Out:** a claimed log, the rules, a branch. **Done when** every check passed.
**If one fails:** the log is not ready. Ask on the run for what is missing, with what you would suggest, then stop. Do not write criteria yourself.
**A claim that is refused** (`conflict`, `not_found`) stays refused: stop. One that gets no answer: "When Logbook can't be reached" in [waiting.md](waiting.md).

### 2. research

**In:** the ready log.

1. Read the code the log names and its nearest neighbour of the same shape; `.logbook/map/` when the repo has one; `history_for_files` for the files you expect to change. Check what the brief cites against today's code.
2. Run the tests your change will touch, on the untouched branch. **Tests that are red now are not yours:** write down their names. You don't fix, skip or delete them unless the log is about them.

**Out:** a research summary, as [plan-format.md](plan-format.md) lays it out.
**Done when** you can name each file that will change, and say for each criterion how it will be shown.
**If it fails:** where the brief is out of date, follow what is true and write down the difference. If the work is already there, or the difference takes the point out of the log, ask on the run and stop.

### 3. plan

**In:** the research summary. **The plan is stored before any code changes.**

1. **Ask the script first,** when the log already has a plan. `next=keep-plan` means that a person approved it: read it, report `plan` done, and go on. `next=stage:plan` means that this run has stored its version already: go on at 3. Any other answer with `store=yes`: go on at 2, once this run has done readiness and research, and has researched what a person's change adds. **You never write over an approved plan of your own accord,** not even to correct it. What you find wrong with it is a question on the run; what it can't meet goes under **Not done**.
2. **Write it** as [plan-format.md](plan-format.md) says: short for a small log, full for a medium or large one. Store it with `write_plan`. Then report `readiness` and `research` done and `plan` started, on that version: until that report lands, the script takes it for an earlier run's.
3. **Medium and large: one critique by a fresh agent,** given only what [critique-brief.md](critique-brief.md) says. It is owed when the plan (`read_plan`) has no critique, and its research no **Critique** and no **Answers** line. Store the text it returns with `critique_plan` on that version. Then settle it, point by point:
   - **It may cut, never add.** Take a cut unless a criterion needs what it cuts. A cut never removes an acceptance criterion: when the critique says one is wrong, ask on the run and keep it meanwhile.
   - A criterion the plan misses, a harness rule it breaks or a fact it has wrong is a fault: correct it.
   - Anything else it wants added is declined. A real gap outside the log goes under **Not done**, and on a log with a `work_project` [stage 4](code-to-pull-request.md) says where else it goes.
   - Where you and the critique disagree, you decide, and the plan says why.
4. **If that changed the plan,** report, ask the script again, and store the new version if it still says `store=yes`. If a person has approved the one that is there, build that one. **One critique, one revision, then go on.**
5. Report `plan` done, and ask the script: build, or wait.

**Out:** a stored version, its critique settled.
**Done when** the newest version is the one you mean to build. Waiting for approval comes after this stage, not in it.
**If it fails:** on `validation_failed`, fix what the message names, three tries in all; any other refusal: stop. No way to start a fresh agent, or no text back from two: go on without a critique, and say so in the pull request. No `critique_plan`: put the critique in the next version's research.
