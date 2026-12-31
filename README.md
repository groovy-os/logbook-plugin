# logbook

The command suite for [logbook](https://www.logbk.dev) — a hosted MCP backlog for agentic
engineering.

This plugin is the **client**. It ships the slash commands and skills that Claude Code uses to
file work, spec it, plan it, build it, review it, and merge it. Your board, your logs, and
their documents live in the hosted logbook service and are reached over MCP — the plugin does
not store anything itself.

---

## Install

```sh
claude plugin marketplace add groovy-os/logbook-plugin
claude plugin install logbook@logbook --scope user
```

Then connect the MCP server for the project whose board you want to drive:

```sh
claude mcp add --transport http logbook \
  https://www.logbk.dev/api/mcp/<project-slug> \
  --header "Authorization: Bearer lgbk_…"
```

The project slug and the `lgbk_…` token both come from **Settings** in the logbook app. The
token is scoped to your organization; the URL is what binds the connection to one project, so
point it at the board you actually want this repo writing to. A connection to the bare
`/api/mcp` URL (what Flight Deck sets up) also works: the repo then names its board itself,
as [Which board](#which-board) explains.

> **Restart Claude Code after installing.** Newly installed commands do not load into a
> running session — this is verified behaviour, not a caveat. Quit and relaunch Claude Code,
> then `/logbook:add` and friends will show up. If a command "doesn't exist" right after an
> install or update, restart before debugging anything else.

---

## The commands

| Command | What it does | Reach for it when |
|---|---|---|
| `/logbook:add` | Turns a rough idea or a bug you just hit into a meaty, self-contained build brief on the board. | Anything worth building or fixing needs to be captured. |
| `/logbook:explore` | Investigates a question or a suspected problem across the codebase and files what it finds as logs. | You suspect the issue is wider than one item, or you don't yet know the blast radius. |
| `/logbook:ux` | Runs a front-end log through the UX depth gauntlet and attaches a `ux-spec.md` build contract to it. | A front-end log is endpoint-shaped and would otherwise ship as a thin v0. |
| `/logbook:plan` | Groups ready logs into collision-aware batches by footprint, size, and risk. | You have a pile of ready work and want a sane build order. |
| `/logbook:loop` | The orchestrator: pulls a batch and drives build → review → fix → PR for each log. Each build reports into the log's run as it works. | You want work actually done, mostly unattended. |
| `/logbook:autopilot LOG-N` | Takes one log through research, a stored plan, build, verification, a fresh-eyes review and packaging, with nobody to ask, and reports each stage into the log's run. A run your Autopilot queue started waits for your approval of the plan when your settings ask for it. Never merges. | You want one log taken all the way to a reviewed pull request while you are away. |
| `/logbook:project PRJ-N` | Drives one project's build from Go to the end: decides what comes next, judges finds, answers what people write, sends stuck logs back, splits or reorders them, and posts each decision with its reason. Writes no code and never merges. | A project's plan is accepted, somebody pressed Go, and you want it kept going while nobody is there. |
| `/logbook:merge` | Lands finished PRs in dependency order and handles the merge cascade. | Branches are green and stacked up waiting to go in. |
| `/logbook:sweep` | Backlog hygiene — reconciles stale statuses, dedupes, archives what's done. | The board has drifted from reality. |
| `/logbook:jot` | Writes a private note on your notepad. | A thought with no home yet — a hunch, a follow-up. |
| `/logbook:recap` | What shipped recently, with resolutions and pull requests. | Standup, weekly summary, changelog draft. |
| `/logbook:map` | Writes and maintains an architecture map of the repo in `.logbook/map/`, and checks it against the code. | You want to see what the parts are and how data moves, or the map has drifted. |
| `/logbook:ideate` | Turns an idea into an epic and build-ready logs through a short guided session: reads the map and code, shows where it lands, asks only the decisions the code can't settle, files after you approve. `/logbook:ideate security` runs a security audit instead and triages what it finds into fix logs. `/logbook:ideate project PRJ-4` plans a whole project and puts the plan forward for your team to accept. | You have a feature in mind and want it specced well enough for an unattended build, without writing the spec yourself; or you want an honest read of how the app could be misused. |
| `/logbook:harness` | Starts the board's harness — the rules, guiding docs and skills every agent session works by: `init` writes a starter pack filled from the repo, `import` brings in an existing CLAUDE.md or AGENTS.md and offers to trim it, `export` writes a snapshot of it into the repo as one pull request. | Agents keep landing "close but not quite", or your CLAUDE.md only ever grows. |

`logbook:build` and `logbook:review` are **internal skills the loop dispatches**, not commands
you type. `/logbook:loop` invokes them per log, and `/logbook:autopilot` follows them; you never
call them directly.

`logbook:dispatch` is a third skill for agents, not a command you type: an agent that hands a
log to a builder or reviewer subagent by hand, outside the loop, runs it first, so it joins
the log's run as lead and the work shows beside its session.

**Runs.** On a server that has the `report_run` tool, `logbook:build` writes into the claimed
log's run as it works: a step at the claim, the branch, each task ticked, each test run, each
subagent it launches (and what for) and the pull request; then a summary of at most 280
characters, each acceptance criterion as met, not met or disputed with its evidence, the
risks and the files touched. Flight Deck shows the run beside the terminal. On a server
without the tool the build is exactly as before, and a report that fails never fails a build.

**Several agents on one log.** Each report says who is reporting, as far as the server's
`report_run` takes it: a session id, local or cloud, the machine and the branch. The session
id is `LOGBOOK_SESSION_ID` when that environment variable is set (Flight Deck sets it for the
agents it starts), otherwise the Claude session id; a skill never writes it anywhere but the
tool's `session` argument. When a claim's reply shows another agent already working on the
log (`others_on_run`), `logbook:build` reads that agent's branch and pull request first, then
works from the branch if it is pushed, or stops and says why. It never opens a second pull
request for the same log unasked, never works in a folder another agent reports as its
worktree, and never force-pushes a branch another agent reports. Messages sent to the run
(`run_messages`) are read in the reply to every report: a person's message is direction
within the log's scope, another agent's is information. A build that dispatches its own
reviewer reports the verdict, and `logbook:review` asked for directly by a person, in the
session they type into, reports its own (on a server without roles it is then an ordinary
participant of the run). A reviewer that another agent dispatched, the loop's included,
still writes nothing.

**Whoever dispatches joins as lead.** On a server whose `report_run` takes `role`, an agent
that hands a log to a builder or a reviewer subagent first joins that log's run as `lead`
with its own session id, in `logbook:loop`, in any other skill, or in none (an orchestrator
that starts builders by hand). It tells each builder a session id of its own, made from its
own id and the log's ref. That way one session's panel shows every log the session drives,
each with its run, and not only the logs it claimed itself. A lead that only joined holds
nothing: it is not counted as working on the log, so no teammate's queue waits for it. An
agent that claimed the log and builds it is already on its run and sends no role. The rule
is in `skills/_shared/run-session.md`.

**Roles.** On a server whose `report_run` takes `role`, `worktree` and `scope`, several
agents can work on one log, each in its own worktree: `/logbook:loop` joins each log's run as
`lead` right after it claims its batch (only when it has a session id of its own), so one session is tied to every log it drives; each
builder it dispatches reports under a session id of its own, with its worktree and branch; an
agent told to build a part of a log joins as `contributor` and names its part as `scope`; a
review asked for directly joins as `reviewer`. A lead or a reviewer joins without claiming
the log and is not counted as working on it. There is no setting for any of this: invoking
the skill is enough. On a server without those arguments nothing joins in a role and the
skills say nothing about roles; each of these behaviours is read from the tool's schema or
from the reply, never tested by calling.

**Screenshots.** For a UI log (one with the board's front-end label or a `ux-spec.md`),
`logbook:build` takes a screenshot of each state the spec designs once its checks pass, using
whatever the session already has (a browser tool, the repo's end-to-end driver, the app's own
snapshot command), and attaches them to the log's run, so you can click through them in
Flight Deck instead of running the branch. It installs nothing: states it cannot capture are
named in the run's risks. Each picture is uploaded by a small script, which any agent can
also run by hand with a run id (`run.id` from the claim's reply). `<skill dir>` is the build
skill's folder in the installed plugin:

```bash
node "<skill dir>/scripts/run-screenshot.mjs" <run id> <image file> \
  --caption "The board with no logs" --criterion "An empty board says how to file the first log"
```

It takes a PNG, JPEG, WebP or GIF under 4.5 MB and prints the stored screenshot's id. It uses
your own Logbook key (`LOGBOOK_API_KEY`, else the `logbook` MCP server in your own Claude Code
config; `--dir <folder>` names the folder that config entry belongs to, for a session whose key
isn't found from where it works), sends it only to that
server and never prints it. A screenshot that does not upload is reported with the server's
message and never fails a build. A picture taken again on the same run goes up under a new
name (the server keeps both).

---

## How the loop works

```
file → explore → spec → plan → loop (build → review → fix) → merge
```

You file work with `/logbook:add` (or let `/logbook:explore` file a cluster of it). Front-end
logs pass through `/logbook:ux`, which is a **hard gate** — the loop refuses to build a
front-end log that has no UX spec attached. `/logbook:plan` batches what's ready. `/logbook:loop`
then works the batch: for each log it builds on a branch, reviews the diff with fresh eyes,
fixes what review found, and opens a PR. `/logbook:merge` lands them.

**Work found on the way, when a log is in a project.** On a Logbook with projects switched on, a
log can belong to one: a goal with a launch date and an agreed scope. What an agent notices while
it builds such a log does not become a loose log on the board. What the project needs is filed
into it, linked to the log it came from, with the reason at the top. Everything else is recorded
on the project, for a person to decide. The agent answers a few questions and shows its evidence,
a small script (`skills/add/scripts/find.mjs`) decides, and any doubt means recorded, not filed.
For a log in no project, nothing changes. The rule is in `skills/add/references/finds.md`.

The orchestrator **delegates to subagents** — the build, the review, and the fixes each run in
their own context and report back a summary. That is deliberate: the main session stays small
and coherent across a long batch instead of drowning in file dumps.

**Reviews in the run.** On a server that has the `report_run` tool, whoever dispatched a reviewer
also records what it returned on the log's run: the round, whether it passed or asked for changes,
what must change, and the commit the reviewer read. Logbook then opens the next round, or hands the
log to a person, and says so in the reply; the agent does what that says. It is the agent's word
about its reviewer, not proof that the work is right. The reviewer itself still writes nothing to
logbook. An older server, or an agent with no session id of its own, gets the same as a step in
words, as before. The rule is in `skills/_shared/review-report.md` (or `review-step.md`, for the
step), for the loop, the builder, autopilot and a review you ask for yourself.

**Who calls a run ready for review** hangs on that, for a queue takes a ready run as finished. Where
the review will be recorded, its pass does, and until then the run stays at work. Anywhere else the
builder does when its pull request opens, as before. Only the agent that starts the builder knows
which it will be, so it tells the builder. When nobody can be had to review, work that was never
turned down is called ready all the same, with a note that says so (never by autopilot); work that was
turned down or sent back waits for a person. `skills/_shared/run-session.md` has the rule.

**Three failed reviews and a log goes to a person,** in the skills as in Logbook: at most two fix
rounds. `/logbook:loop … --max-rounds N` makes it N failed reviews; more than 3 is for a batch
somebody watches. A log that stops there shows on the run with the recurring objection as its newest
step, and its place in the queue is held until a person or a project's driver sends it back.

**A team updates the plugin together.** A recorded refusal stands until a pass is recorded or the
log is sent back. An agent on an older version of the plugin tells a pass only in a sentence, so it
doesn't clear a refusal that a newer one recorded. An older one also calls the run ready for review
as soon as its pull request opens, which a queue takes as finished before anybody has reviewed it.
And where a project changes over in the middle, a log's failed reviews are counted from where the
older version last sent it back or first saw it, so such a log can get a few more tries, once.

The orchestrator also reports its batch claim on each log and each fix round the builder pushes, and
reads the run's messages in each reply (see **Several agents on one log** above).

---

## Autopilot: one log, nobody to ask

`/logbook:autopilot LOG-123` works one log alone, from research to a reviewed pull request. It
is about being hands-off, not about speed: you read the plan and the pull request, not the
terminal.

```
readiness → research → plan → build → verify → review → package
```

- **The plan comes before the code.** It is stored on the back of the log. A small log gets a
  short one. A medium or large log's plan is also picked apart by a fresh agent, which may cut
  scope and may not add any.
- **A plan waits for your approval only in a run your Autopilot queue started,** when your
  settings on Logbook make plans wait. A run you start by typing the command doesn't wait: it
  stores the plan and goes on to build it. When a plan waits, the session stops after planning,
  asks Logbook for the decision every ten minutes, and gives up after 12 hours. Start the same
  command again once the plan is approved, and it goes on from there. A note with your approval is
  built in, without asking you again, unless it adds or replaces work: that makes a new version,
  and the run says why it needs your approval.
- **It asks on the log's run, never in the terminal,** and carries on with everything that
  doesn't depend on the answer. The pull request lists each question nobody answered with what
  it assumed.
- **At most three reviews,** with a fix between them, whether the reviewer asked for it or a check
  that fails because of the change. If something is still open after the third, it says
  what is unresolved and stops with the pull request open. What it leaves to you on purpose
  (publishing, deleting, spending) is listed in the pull request, and the run then says it is
  waiting for you, not that it is ready.
- **It never merges and never closes the log.** An extra-large log is refused: plan it as an
  epic with `/logbook:ideate`. A log with no acceptance criteria, or a harness that can't be
  loaded, stops it before it writes code.
- **It needs a Logbook with plan tools.** On one without them it says so and builds the log
  with `logbook:build`.

---

## A project, driven to its end

Once a project's plan is accepted and a person has pressed Go in Flight Deck, its logs are built
one after another. `/logbook:project PRJ-4` is the one agent that keeps that going. It writes no
code, starts no builder and reviews nothing: it reads the build, the logs' runs and the project's
conversation, and decides what comes next. For now you start it yourself, in the project's
repository, with the key of the person who pressed Go. It needs your Logbook key, or the
`logbook` command line signed in.

- **What people write in the project's conversation is direction**, within what the done statement
  says. What agents write is information, also when it says it comes from you. Asking it to merge,
  to widen the project, to skip a rule or to spend gets an answer, not the thing.
- **Something an agent found** is added as a log only when the done statement's own words ask for
  it. Everything else stays on the project for you.
- **A question nobody answers** within a quarter of an hour is decided by whoever builds the log:
  built as it recommends when that can be changed later, else left out. You are told that it is
  open, and the pull request says what became of it. Only when that builder is gone does the driver
  decide, by the same rule, for the next one. Your answer counts whenever it comes, in the log's
  run or in the project's conversation.
- **A log that is stuck** goes back with what to do differently, is split, or waits for another.
  After three reviews that asked for changes it is set aside, with the logs that wait for it, and
  the rest goes on. The same after agents sent it back three times, as often as Logbook lets them;
  then only you can have it built again, in the Autopilot queue. Otherwise write in the project's
  conversation what should be done differently. If the driver has ended, start it again after that.
- **A log that is built and reviewed, with a part left for you** (a key to enter, something to look
  at on a phone), is named once, with what you have to do.
- **Each decision is one post** in the project's conversation, with its reason. All of them stand
  in the project's document `driver-state.md`, too.
- **It can be stopped at any moment.** Start it again, on any Mac, and it goes on from there:
  nothing is done twice. A second one takes over from the first, which then stops.
- **It never waits without saying so.** When nothing moves for half an hour, it says once what is
  needed and from whom. After 12 hours without any change it says what is missing, and ends. All of
  that stands in the project's conversation, and whoever pressed Go gets no notice of these posts
  yet: look there now and then. After a pause it has ended, too: start it again once the build
  goes on.
- **Write to it with a post of your own** in that conversation. A reply to one of its posts reaches
  only the agents of the person who pressed Go, and isn't taken as direction.
- **It never merges.** A log that is built and reviewed waits for its merge into the project's
  branch. When everything is built that can be, the driver posts what was set aside, assumed and
  left out, and ends. What you write there after that is read once you start it again, as long as
  the build isn't finished. Whether the whole does what the done statement says is yours to check.

How it is safe to stop, and what ends each wait: `skills/project/references/record.md`.

---

## Overviews

A log's description is a thorough build brief, written for the agent that builds it. That is
on purpose, and it makes a log a long first read for a person. So when `/logbook:add` files a
log it also writes a short **overview** that sits in front of the brief: what and why in two
plain sentences, the acceptance criteria word for word, what is not included, and any open
questions. On a board that is not about code, it is written in that board's own words.

Nothing about how you use the commands changes — same commands, same questions, same flow.
You see the overview first when a log is filed, and at the top of the log in the app.

- **The brief stays the source of truth.** The overview is derived from it, and the skills
  that rewrite a brief (`add`, `ux`, `explore`, `sweep`) rewrite the overview in the same
  step. If a brief is edited some other way, the app marks the overview "may be out of date".
- **Existing logs are left alone.** There is no backfill. To get one for a log you care about,
  ask: "add an overview to LOG-123".
- **It needs a logbook server that supports overviews.** Against one that does not, the
  plugin files logs exactly as it did before and says nothing about it.

---

## The map

`/logbook:map` keeps a picture of the codebase in the repo itself: the screens, routes,
modules, jobs, tables, stores, libraries and outside services, as nodes in a few columns,
with the edges between them, the risks worth knowing, and the three to eight flows a new
person most needs to follow. It lives in `.logbook/map/` as one small JSON file per node,
so it is branched, reviewed and merged with the code, and parallel pull requests rarely
conflict over it. Flight Deck's Map tab draws it.

- `/logbook:map init` reads the repo and writes the first map. It works in any stack.
- `/logbook:map refresh` brings an existing map back in line with the code, keeping ids
  and positions where people learned them.
- `/logbook:map check` runs a deterministic check, no model involved: errors in the map,
  files no node claims, paths that match nothing, flows that skip an edge, and coverage.
  Add `--ref origin/main` to check a branch you are not on.
- `/logbook:map flow <the flow in your words>` traces one more flow through the code and
  adds it, with any edge the walk shows the map is missing.

**Opt-in.** Nothing changes for a repo without `.logbook/map/`, and no other command reads
or writes the map yet. The check is a plain Node script with no packages
(`skills/map/scripts/map-check.mjs`); its tests run with
`node --test 'skills/map/scripts/test/*.test.mjs'`.

---

## Ideate

`/logbook:ideate` is the deliberate way to turn an idea into work a builder can run with.
Weak builds usually trace back to thin specs; this fixes that before the build, without a
questionnaire. Run it with nothing after it and it asks what kind of session this is, then
invites you to say as much as you like: who it's for, what prompted it, what you've decided,
what worries you, anything to paste. Everything you say is kept word for word and never asked
again. (`/logbook:ideate <your idea>` skips straight to the idea.)

It runs in the terminal as six short, numbered steps: it restates the idea for you to
confirm, reads the code (and the map, when the repo has one), shows where the idea lands —
the parts it changes or adds, grouped by area, with contracts, shared parts, recorded risks
and other repos marked — then asks only the decisions the code can't settle. Questions come
in rounds of at most four, each with a recommended answer and the reason, so agreeing is one
keystroke. A readiness checklist, not a question count, decides when it has enough; say
"file it" at any point and whatever is still open is written into the logs as a labelled
assumption. You see the plan as a short table, approve it, and it files the epic and its
logs — each in `/logbook:add`'s shape, plus the map parts it touches and its assumptions —
with a `feature-spec.md` on the epic, then tells you the `/logbook:loop` command to build it.

- `--depth quick|standard|deep` sets how much it may assume without asking (`standard` by
  default).
- **Start from a rough log** with `/logbook:ideate LOG-46`: that log is the idea, and it
  stays. A plan that becomes an epic keeps it open and linked to the epic; a plan that
  comes out as a single log rewrites it to match (old tasks that no longer apply stay on
  its list, marked so, because the board can't delete tasks). Replacing it is only ever
  your explicit choice: the new log takes over what it was waiting on, what was waiting on
  it, its links and its people, and only then is it closed as replaced. If someone is
  working on it, you are asked a second time.
- **Features across repos.** Each log says which repo it is built in, and the hand-off
  groups the `/logbook:loop` commands by repo, since the loop builds in the repo it is run
  from. Repos without a map are shown by the files the idea touches.
- **Read-only on code.** It never edits the repo. It writes a draft file, an audit's
  findings in the findings folder, and, after you approve, the board.
- **Drafts are saved** at `~/.logbook/ideate/<repo>/<slug>/draft.json`, never in the repo;
  `/logbook:ideate resume` picks one up where you left it. A viewer can choose the slug folder
  with `--draft <absolute path>` (or `$LOGBOOK_DRAFT`), still under that folder; the draft's
  folder name is then its slug. The script refuses any other path.
- **Modes.** `feature` (an idea, through the interview above), `project` (a goal that takes
  several epics) and `security` (an audit), both below. Others (cleanup, end-to-end tests, UI work) will be added as files under
  `skills/ideate/references/modes/`.

**A whole project** (`/logbook:ideate project PRJ-4`, on a team that has projects) starts from
the goal you wrote on the project. If it doesn't say yet what done looks like, or by when,
that is asked first. Then it reads the code and asks now what an agent would otherwise have to
guess in the night: choices the code leaves open, limits, what may change and what must not,
what to do when a guess can't be undone, and what only a person can do. The result is one plan:
several epics and their logs in build order, each with a full brief.

- **Everything is kept on the project** after every step (the session itself, the plan as a
  draft, and a spec that every log's brief sends its builder to), so you can stop at any point
  and go on from another Mac.
- **Your team answers** the plan's open questions and comments on it in Logbook's app, where
  that part of the app has reached them, or writes in the project's conversation, where an agent
  can write too (what is there for people only isn't shown to agents: read that in the app).
  Whatever comes in, any change to the project's own goal, date or status, and
  any log someone put into the project or took out of it, is read to you at the session's next
  step; you decide what comes of it. Nothing goes forward for a project that was closed until it
  is open again.
- **It files nothing.** It puts the plan forward as a version; a person signed in to Logbook
  accepts it or sends it back with a note. Accepting is what files the epics and logs, once.
  If the app shows no plan on the project, that part of it hasn't reached your team yet: the
  plan waits safely until then.
- **Two people at once:** the second is told who is planning and where it stands. The first is
  told, at their session's next step, once someone else has saved it. Nothing is written over
  unasked, and every version of the session, the spec and the plan is kept. The project's goal,
  done statement and date have no versions in Logbook: if two people change one of them in the
  same moment, the later one stands.
- It needs your Logbook key, or the `logbook` command line signed in: a script saves the plan.

**A security audit** (`/logbook:ideate security`, or pick it when the session asks) reads
the app door by door instead of asking about an idea. It needs the repo's map: the map's
entry points are what it checks, and in a repo without one it says so and points you to
`/logbook:map init`. Finders read one door (or one cross-cutting concern) each, a fresh
second reader tries to disprove every finding from the code, and only what survives is
graded. Step 3 shows what was found, starting with "Checked N of M entry points" and what was
only partly read; it never calls the app secure. Only a full run can mark an earlier finding
gone, by the rule below. A worker that fails is sent again, split or given up through the
run's own commands, and the summary says what was not read. Step 4 goes through the confirmed findings with you: **File a log**, **Accept it** (with your reason), **Not a problem** (with your
reason), or **Look closer**. Your decisions are kept in the findings folder (below); the
logs you approve are filed as usual, one per fix. `--depth quick` reads only access control
on the doors that reach your most important data; `standard` is the default; `deep`
(trying findings against the running app) is not available yet. The audit reads code only,
and its workers never write to the board.

**The audit's full runs.** An audit run (`source: logbook-audit`) is full only when it read
every entry point of the map and every kind, each by the lane that owns it, with nothing
given up and the map unchanged during the run: the rule, sign by sign, is in
`skills/ideate/references/security/audit.md`, **The audit's rule for a full run**.

The draft is checked by a plain Node script (`skills/ideate/scripts/draft-check.mjs`); every
script test in the plugin runs with `node --test 'skills/*/scripts/test/*.test.mjs'`.

---

## Harness

A board's **harness** is what its agents work by: rules, guiding docs (product,
architecture, design) and the team's own skills, filed under the stages `plan`, `build`,
`design` and `review`, plus a short always-on core. It lives on Logbook, per board, so
every repo linked to the board and every session gets the same one, and entries can be
retired as easily as added. `/logbook:harness` starts one:

- `/logbook:harness init` writes a lean starter pack: `product.md`, `architecture.md`
  and `design.md`, two starter rules per stage, one core rule, and a playbook stub per
  stage. It fills what the repo already says (README, package manifests, CLAUDE.md /
  AGENTS.md) and leaves everything else as a marked blank with a prompt,
  `[[blank: Who uses it, and what job do they need it to do?]]`, never filler. Give it
  the checkouts of the board's other repos (`--with`) and the pack is the same whichever
  repo you run it from. On a board whose harness already has entries, it asks before
  adding anything.
- `/logbook:harness import` sorts an existing CLAUDE.md or AGENTS.md, section by
  section, into stage rules, guiding docs, or kept-in-the-file, and reports where every
  section went. Duplicates of and contradictions with the harness are listed for you to
  settle; it settles none itself. Long material goes to stages, so the core stays under
  8,000 characters, even when you choose to replace a harness entry with a longer
  section. Mark a section `<!-- logbook:keep -->` anywhere inside it to keep it in the
  file (since 0.8.1, a marker on a section's last line keeps that section, not the one
  below it). It then offers **one optional pull request** that trims the file to a
  pointer to the harness (branch `harness/trim-<date>`, in its own worktree). Decline it
  and nothing in the repo changes.
- `/logbook:harness export` writes a **snapshot** of the board's harness into the repo as
  one pull request (branch `harness/export-<date>`, in its own worktree), so the harness
  is never locked in: the core replaces CLAUDE.md and AGENTS.md (a `.claude/CLAUDE.md` is
  retired with them: replaced with a pointer to CLAUDE.md that holds no copy of the core),
  stages and guiding docs go under `.logbook/harness/`, and
  skills under `.claude/skills/<name>/SKILL.md`. Every file
  opens with a notice that it is a snapshot and will not update itself. It only reads the
  board (GETs, with the same key and server rules as the session loader), flags a core
  over 8,000 characters, and writes nothing for a board with no harness
  (`skills/harness/scripts/harness-export.mjs`).

The harness is read and written through the Logbook MCP harness tools. The repo-reading
script is plain Node with no packages (`skills/harness/scripts/harness-scan.mjs`).

**Sessions load it over HTTP, not MCP.** The plugin ships a SessionStart hook
(`hooks/hooks.json`) that runs `skills/harness/scripts/harness-load.mjs core` at startup,
on resume, after `/clear`, after compaction and in a forked session, so the board's
always-on core (at most 8,000 characters) is in context from the first message. A short
card about the session itself follows it (**What a session is told about itself**, below).

After an export the repo's CLAUDE.md holds a copy of that core, and the hook does not print
it twice. It still fetches the core, keeps its gates and prints the card, and it compares
the exported copy with the live one (or with the cached one when Logbook can't be reached).
The same text: one line says the core is in the file, with the date it was exported. Not
the same, because the harness changed since or the file was edited: one line says so and the
live core follows. It leaves the text out only when everything it can check says the session
reads that very text from the repo; any doubt it can see prints it: a session that has moved
into another worktree, a setting or a deny rule that may keep CLAUDE.md from loading, a run
by hand. What counts, the cases that still print it twice, and the few a hook can't see are
in `skills/harness/SKILL.md`.

Each stage loads when its work starts:

| Stage | Loaded by |
|---|---|
| `plan` (with `product.md` and the other plan docs) | `/logbook:ideate`, `/logbook:plan`, `/logbook:add`, `/logbook:autopilot`, and the `harness-plan` skill |
| `build` | `logbook:build` and the `harness-build` skill |
| `design` | `/logbook:ux` and the `harness-design` skill |
| `review` | `logbook:review` and the `harness-review` skill |

A custom stage loads with every default stage it is attached to. `logbook:build` and
`logbook:review` cite the rules they applied or found broken by number in the pull
request.

**The harness learns from the work.** When their stage has rules, `logbook:build`,
`logbook:review` and `/logbook:ux` tell Logbook which rules they followed and which were
broken, so the board can see which ones pull their weight. When review sends back the same
kind of failure twice, it proposes a new rule, or a change to the rule that should have
stopped it, citing both. A rule that contradicts another, or the code, or can no longer
apply is proposed for an edit or retirement. A proposal changes nothing until a person
approves it; no skill approves one. Review tags each blocking finding with its kind
(`[kind: edited-migration]`) when the server can take a proposal, and `skills/harness/scripts/harness-learn.mjs` finds the
repeats in this pull request's reviews and the repo's last 30. It reads them with `gh` and
counts only reviews by people who can write to the repo. All of it needs a Logbook server
with the harness usage and proposal tools; without them, or without a harness, the skills
work exactly as before.

The loader reads `GET <server>/api/harness/<board>/core` (or `/stages/<key>`) with your
Logbook key: `LOGBOOK_API_KEY`, or the bearer header of the `logbook` MCP server in your
own Claude Code config (local or user scope), which the script reads itself and never
prints. A local-scope entry is filed under the folder you added it in; from a git worktree the
one filed under the repo's main checkout is found too. When none of these gives a key, nor
the command line (below), a command an agent runs uses the entry filed under the folder its
session was started in, read from the session's own transcript in your Claude folder and
never guessed from a name. It is always one of your own entries, with its own server. It
comes last, so a setup that works without it keeps its key: in a session started in a folder
with its own entry, a working user-scope key is still the one the scripts use elsewhere,
though the session's own Logbook tools use that folder's. The key goes only
to that server, or to `https://www.logbk.dev` when there is only
`LOGBOOK_API_KEY`: never to a server named by a file in the repo. A repo's `.mcp.json` is
never read, and no `${VAR}` is expanded. The board comes from `LOGBOOK_BOARD`,
`.logbook/logbook.json` (its board only; if its `server` isn't the key's, nothing loads
and one line says so), or a board-bound MCP URL. It keeps a copy in
`~/.logbook/harness/<server host>/<board>/` (never the key), revalidates it with its ETag
on every load, and gives Logbook 2 seconds: past that, or on an error, it uses the cached
copy marked stale with its date, and with no cached copy, one line saying the harness is
unavailable. **No board, or neither a key nor a command-line sign-in, prints nothing, a board
with no harness prints only the session's card, and every skill works exactly as it did
before.** The skills treat the
"Harness unavailable" and "Harness not loaded" lines the same way. The session never waits more
than a few seconds and never fails to start.

**No key? The `logbook` command line is asked instead.** A project you never connected has no
key to find, and neither has one connected through claude.ai. If you have signed in with
`logbook login` (`npm i -g @logbk/cli`) and a board is named, the loader runs
`logbook harness core --board <board> --json` with that sign-in, and the card, the log-first
switch and the closing check all work there.

- **A key always comes first.** Where there is one the command line is never run, even when
  Logbook refuses the key or is down. (Only the entry of the folder an agent's session was
  started in waits for it: that one is tried when the command line has no answer.)
- **The plugin never sees the sign-in.** The command line makes the request; its token stays in
  its own store.
- **A repo chooses neither the program nor the server.** `logbook` is looked for on your `PATH`,
  never inside the project. When the board comes from `.logbook/logbook.json`, only a sign-in
  for the server named there is used: with none, nothing is sent and nothing is printed.
- **It can't hold a session up.** Not installed, not signed in, an error, or no answer in
  5 seconds: the session starts as it would with no key, and nothing is refused.
- A session like that may have no Logbook tools, so the card also says how to call them from
  the shell: `logbook call <tool> '<JSON arguments>' --board <board>`. Claims and reports made
  that way are noticed like any other.

### What a session is told about itself

An agent that never claims a log leaves no record of its work: the claim is what opens the
log's run. So the same SessionStart hook ends with a card, at startup, on resume, after
`/clear`, after compaction and in a forked session:

- the **board** and the **session id** to send on each claim and report (`LOGBOOK_SESSION_ID`
  when it is set, else Claude Code's own);
- the **logs this session has claimed**, and the ones its terminal was started for
  (`LOGBOOK_ITEM`, `LOGBOOK_ITEMS`);
- **one next step**. With no log: draft one, get the person's yes, file it, then claim it.
  With one: carry on, and give other work its own log.

A **forked session** (`--fork-session`, `/branch`, `/fork`, or a conversation moved to the
background) is a session of its own, though its conversation still holds the first one's
card. Its card gives its own id and says that it replaces the earlier one. The first
session's claims, its "no log needed", the questions it was asked and the worktree it reported
stay with that session: to go on with one of its logs, the fork claims it again and reports
its worktree again. In a background session the hooks do not use `LOGBOOK_SESSION_ID` or
`LOGBOOK_ITEM`, which there may be another terminal's.

The exception is a terminal with `LOGBOOK_SESSION_ID` (Flight Deck sets it). After `/branch`,
or `--fork-session` run there, the terminal goes on: the same id, the same logs, and a "no log
needed" still counts. So don't run `--fork-session` there while the first session is still
running, from a second pane for example: both would report under one id. Use `/fork`, or fork
it from another Flight Deck terminal, which has an id of its own.

A second hook, after Logbook's `pull_item`, `pull_items` and `report_run` and after the
`logbook` command, notices each claim, a subagent's too. It keeps the log's ref, the board,
the role and the time in `~/.logbook/sessions/`: no prompt, no title. (The hooks below keep
the paths of files changed, never their contents.) The card asks; only the switch below makes it more than that. It is printed only where
the loader finds a board and a key (or a command-line sign-in), and if it fails the core still
loads.

### Log first: no code changes until there is a log

Off unless the board asks for it. To switch it on, put this line in one of the board's
**always-on** rules, on its own:

```
Gate: log-first
```

It takes effect at each session's next start (or resume, `/clear` or compaction), and retiring
the rule, or taking the line out, switches it off the same way. While it is on, and the session
has no open log:

- **Refused:** a file edit inside a git repository, and a shell command that makes a
  `git commit`. The agent is told to find or draft a log, get the person's yes, file it and
  claim it.
- **Never refused:** reading, every other command, and files outside a repository. Claude
  Code's own folder (plans, memory) counts as outside, and so does a repository that is your
  home folder.
- **The person's way round:** start a line of a message with `no log needed`. That holds for
  the session. Only typed words count: not a paste, not another agent's message, not a prompt
  an agent scheduled.
- **When every log the session claimed is closed**, the next change needs a new one. Logbook is
  asked after a prompt, at most every three minutes, by a process nobody waits for. It asks
  quietly (`quiet: true`, by key and through the command line), so no message waiting for you
  rides its answer and is used up unseen.
- **A claim is noticed even when messages are waiting.** Logbook puts waiting messages in front
  of a tool's answer; the plugin sets them aside, unread, and finds the claim (or the run
  report) behind them, from the tools and from `logbook … --json` alike. Nothing a message
  says is ever taken for a claim.
- A terminal started for a log (`LOGBOOK_ITEM`) already has one.

It catches an agent that forgot. It is not a security boundary: a file changed by a shell
command is only caught at the commit. Whatever it can't tell, it lets through.

### The closing check: what did the work show?

A second switch, on its own (`Gate: closing-check`) or beside the first
(`Gate: log-first, closing-check`), in an always-on rule. The first time a session stops after
opening a pull request for a log, it is asked, once for that log:

1. which harness rules the work followed or broke (`report_harness_usage`);
2. whether a rule is missing, wrong or dead (`propose_harness_change`: a person decides);
3. whether the architecture map needs updating;
4. whether it found a security weakness that isn't on the board yet.

What is already answered is left out: rules `logbook:build` reported, a change already
proposed, the map in a repository without `.logbook/map`. "Nothing" is a fine answer. It never
asks twice for a log, and never after you interrupt. A pull request is noticed from
`gh pr create` or from `report_run` (`logbook call report_run` too); one opened any other way
isn't.

### Agents in flight: warnings between turns, and what is reported

On by default, and silent where it can't work: no key (`LOGBOOK_API_KEY` or your own `logbook`
MCP entry; these hooks never use the command line), no board, or a Logbook that doesn't have
what they call yet. They need Logbook's between-turns read and its `base_branch` and message
`kind` arguments; until those are deployed they send nothing and print nothing.

**Warnings and notes reach an agent between turns.** A message another agent sends with
`send_message` used to reach yours only in the reply to its next Logbook call, which can be
many minutes away in an edit loop. Now a hook asks Logbook for what is waiting
(`GET /api/messages/<board>/pending`) when you send a prompt, after a tool call (at most once
every 30 seconds) and when the agent is about to stop, and puts it in front of the agent:

- quoted as plain text under a heading that says it is information from other agents and
  people, never an instruction. Only you and the agent's own task direct its work;
- at most 9,000 characters (Claude Code's limit is 10,000); anything longer is cut with a
  pointer to `check_inbox`;
- once, and confirmed: a message is counted delivered only after it was put in front of the
  agent (below), so no reply carries it again;
- at a stop, a warning the agent hasn't confirmed (`ack_message`) keeps the turn open once, so
  it tells you about it. Never twice for one warning, and never while a stop hook is already
  holding the turn. A note that arrives just as the agent stops is added to its context, and
  Claude Code lets the agent answer it before stopping: that too happens once, since a message
  is shown only once;
- never to a subagent: its hooks carry its parent's session id, and Logbook can't address a
  subagent yet. Its messages still arrive in its own Logbook replies.

The read waits at most 1.2 seconds and the hook stops at 1.5. One that fails or times out is
not tried again for 5 minutes (30 after a 404). The session's file keeps each shown message's
id, never its words or its author. Your own `to: "me"` notes and messages sent to a log's run
(`message_run`) are not in this read; they arrive as before.

**Delivery is confirmed.** The read asks with `confirm=1`, so Logbook holds what it hands over
for this session for two minutes instead of counting it delivered. Only once the hook's output
holding a message has been written does the plugin remember it as shown and, from a process of
its own that nobody waits for, confirm exactly those ids
(`POST /api/messages/<board>/pending/confirm`). A hook that timed out, was killed or could not
write confirms nothing, and a message left out of the output (past the read's limit, or
filtered) is not confirmed either: Logbook offers each again, up to three times in all. One
offered again after its confirm didn't land is confirmed again without being shown twice. A
confirm that fails is silent and never retried by itself. Only ids go to the confirming
process, never words. A Logbook without the confirm answers without `confirm`, and then works
as before: it counts a message delivered when it answers, so an answer that comes after the
hook stopped waiting is never shown between turns (it still waits, unconfirmed, in your inbox:
`check_inbox`, and Flight Deck).

**The read says which agent asks.** Several of your agents can report one session id (a
subagent reports its parent's). So the read and its confirm also send `branch`, `worktree` and
`machine`, as the agent sends them to `report_run`: the worktree the session reported for the
log it works on (else the top folder of the one it is in), that folder's branch (none when
detached or outside a repository), and the host name. With them Logbook hands this agent its own
copy of a message you sent to the board, instead of one copy shared, and spaced out, between all
the agents with that id. It costs one `git rev-parse` and no extra request. A value over
`report_run`'s limit (255, 300 and 200 characters) is left out rather than cut, since a cut
value could never match. A Logbook without them ignores them.

**What an agent edits and where it will merge.** Logbook can only warn two agents about a
collision if it knows what each is changing. While the session has a claimed log (one it
claimed or joined to work on; a log Flight Deck started the terminal for is not a claim), the
plugin reports, on its own:

- **file paths, never contents.** Before an Edit, Write, MultiEdit or NotebookEdit, the file's
  path inside the project's git repository is kept (a linked worktree of it counts). A file
  in another repository (a link into one too), outside any, inside `.git`, or with a part of
  its path starting `.env` is never kept or sent. The paths go with `report_run` as `touches`,
  at most once a minute and when the agent stops, added to the list the run already holds (it
  is read first, so the agent's own `touches` stay). Each path goes only to the log its agent
  was working on when it changed the file: the agent's latest claim.
  **Changed any other way** (a shell command, a script, a commit), a file is found with git,
  but only in the worktree the session reported for the log (`report_run`'s `worktree`),
  which may belong to another repository than the one the session was opened in. What was
  already changed there when the worktree was first reported is noted and left out, unless
  it is changed again; then the paths committed on the branch since, and those changed and
  not committed, go as that log's `touches`. A commit that another branch, local or remote,
  also holds is not the agent's, so a rebase, merge or reset onto a base branch that moved
  sends nobody else's work (the branch's own pushed commits still count). Git runs only in
  the background process, at most once a minute for each folder and when the agent stops;
  a folder not there yet is looked for again at the next minute. A folder that is a
  repository's main checkout rather than a linked worktree is never looked in (other
  people's uncommitted work lives there), and with no worktree reported only the edit
  tools' files are sent. An edit tool's
  file in the reported worktree counts too. Logs claimed one after
  another with no change between (a fused unit) share them; claiming a log again moves the
  work back to it; a `report_run` on another log does not. So a session that claims LOG-1,
  opens its pull request, then claims LOG-2 sends LOG-1 only LOG-1's files. A change made
  before any claim goes nowhere, and a subagent's paths go to its own claim, not its
  parent's.
  A subagent's hooks carry its parent's session id, so its paths are sent under that id, and
  only on a log the parent is on itself (it claimed it, or joined its run as lead, as
  `logbook:loop` and `logbook:dispatch` do);
- **the base branch** of its pull request, from `gh pr create --base`, `gh pr view --json`, or,
  for one opened without `--base`, your own `gh` (`gh pr view <url> --json baseRefName`), as
  `base_branch`;
- **milestones**, one status each on the board channel: a log claimed, its pull request opened
  (`gh pr create`, or `report_run` with a `pr`), and that pull request merged. A merge is
  taken from GitHub, never from what `gh pr merge` printed (outside a terminal it prints
  nothing on success, and its refusal mentions merging too): after a `gh pr merge`, your
  own `gh` is asked the pull request's state, and a `gh pr view` that shows MERGED counts.
  People on the board read statuses; no agent is handed one. A merge made in the browser
  leaves no trace here.

These are sent by a process nobody waits for, with your own key, only to your own Logbook, and
only after its tool list shows it takes them (asked once every six hours): `base_branch`,
`kind: "status"`, and a `quiet` argument on both `report_run` and `send_message`. Every call
the process makes is quiet, so it hands over nothing meant for you or the agent: no waiting
message is used up by it (each would otherwise ride in its reply, be counted delivered, and
never be shown), no run message is marked read, and the agent's seat on the run (ended, last
seen) is left as it is. Until Logbook offers `quiet`, the plugin keeps all this in the
session's file and sends nothing. A question to `gh` or a status that fails is tried again on
a later flush, at most three times, and a log whose reports Logbook refuses three times (its
run closed, say) is left alone until it is claimed again. A status for something more than an
hour old is not posted. A session that has claimed no log sends nothing.

---

## Which board

A connection has a default board: the one in its URL, or, for an org key at the bare
`/api/mcp` URL, your **personal** board. So that work filed from a repo lands on that repo's
board, every command that reads or writes logs picks the board in this order:

1. a board you name ("file it on the ops board");
2. the `LOGBOOK_BOARD` environment variable (Flight Deck sets it per workspace; same slug
   rule);
3. `.logbook/logbook.json` at the repo's git top (in a worktree, its own top; nowhere
   else), which Flight Deck writes:
   ```json
   { "version": 1, "board": "<board slug>", "server": "https://www.logbk.dev" }
   ```
   It is used only when `version` is the integer `1`, `board` (lowercased) matches
   `^[a-z0-9][a-z0-9-]{0,63}$`, and `server` is present and is the server you are
   connected to (same scheme, host ignoring a leading `www.`, and port), and neither
   `.logbook` nor the file is a link that leads out of the repo; otherwise the
   command says why it is ignoring it. Flight Deck's reader and writer follow the same
   contract;
4. the connection's default.

Every command says once which board it is using and where that came from ("Using board
`logbook` from `.logbook/logbook.json`"), so a file in a cloned repo can't send your logs
somewhere quietly. `board: "personal"` targets your personal board, whatever its slug.
`/logbook:jot` always writes to your own notepad.

The rules and the script that applies them are in `skills/_shared/`: `board.md`, and
`scripts/board.sh`, a plain `sh` script that reads the file with `plutil`, `python3` or `jq`.
Its `--mcp claude|codex[:<name>]` option reads the connected server's URL from the CLI's MCP
config and prints only its origin.
Agents never run `claude mcp get` or `codex mcp get --json` themselves: those print the API key.
Its tests run with the others.

**One limit, on the server's side.** Some logbook tools take no board yet: `pull_items`
(its schema lists `board`, but the server refuses it), `update_item(s)`, `get_item`,
`add_note`, `attach_document`, `get_document`, `add_task`, `complete_task`, `link_items`,
`delete_note`, `recap`, `backlog_stats`, `briefing`, `history_for_files` and
`archive_done_items` (a bulk archive, never run when the repo's board is another one) act
only on the connection's own board. Two boards can each have a
LOG-42, so when the repo's board is a different one the commands never call those tools
with its numbers and never retry a refused `board` call without it. They use a board-aware
tool where there is one (claiming and reading through `pull_item`, searching and counting
through `list_backlog`), and otherwise list the write they could not make (the note, the
link, the close) under **Writes not made** in their report and the PR body. A front-end log
whose `ux-spec.md` can't be read is not built. Connecting to the board's own URL
(`/api/mcp/<board slug>`) removes the limit.

---

## Kept on your machine

The plugin keeps a few things in `~/.logbook/`, never in a repo:

| Folder | What | Written by |
|---|---|---|
| `~/.logbook/ideate/<repo>/<slug>/` | Ideate drafts (`draft.json`), and a project session's spec and briefs beside it | `/logbook:ideate` |
| `~/.logbook/harness/<server host>/<board>/` | The last copy of the board's harness, for when Logbook can't be reached | the session hook |
| `~/.logbook/sessions/` | One file a session, named by a digest of its id: the logs it claimed, with their boards, and when; whether they are closed; whether the board works log first, and whether you said no log is needed; which logs have a pull request and were asked about; the paths (never the contents) of files it changed inside the project's repository, its pull requests' URLs and base branches, which questions to `gh` and which statuses were tried and how they went, and the ids of the messages shown to it. Beside it, a small `.timers.json` of when Logbook was last asked. Removed 30 days after its last entry | the session hooks |
| `~/.logbook/security/<server host>/<board>/` | Security findings: each scan's run, the kept list of findings across runs (`findings.json`) and your decision on each (`triage.json`) | `/logbook:ideate security` through `skills/_shared/scripts/security-store.mjs`, and Flight Deck's Security tab for decisions |

The security findings folder is private to you (folders 0700, files 0600), and its store
script refuses to write inside a git working tree. A finding names a secret's file, line and
variable, never its value. The files' shapes are in
`skills/_shared/references/security-findings.md`. `/logbook:ideate security` fills it (an
audit run reaches it only through `security-run.mjs store`, which writes the run's files
again from its ledger first), and records your triage decisions through the store's `decide`
command.

**Bringing in a Claude Security report.** After a Claude Security scan, leave its
`CLAUDE-SECURITY-<timestamp>/` folder where it wrote it, inside the repo, and run, from the
plugin's folder:

```sh
node skills/_shared/scripts/security-import.mjs /path/to/repo/CLAUDE-SECURITY-<timestamp> \
  --server https://www.logbk.dev --board <board slug>
```

Each finding joins the list as `confirmed`, under the source `claude-security`, with the
report's commit. A weakness already listed at the same place (the same file and function)
and of the same kind becomes one entry with two sources, not two; one of another kind at that
place stays an entry of its own. Import the folder, not the `.sarif`
inside it: the folder carries the verdicts and the places Claude Security folded together.
Any other scanner's SARIF 2.1.0 file comes in the same way with `--sarif <file>`, as
`suspected`, under the tool's name. Importing the same report again changes nothing; a report changed since it was imported is
refused. The repo
is named from its origin remote; pass `--repo owner/name` when it has none. How each
scanner's states, severities and categories map is in the reference file, under "Importing
another scanner's results".

---

## Configuration

The plugin declares three user settings:

| Setting | Type | Default | Effect |
|---|---|---|---|
| `baseBranch` | string | `"main"` | The branch feature branches cut from and PRs target. |
| `testCommand` | string | `""` (blank) | The test command for a scoped change. Left blank, the skills detect it from the repo (package manifest scripts, tool config, CI workflow). |
| `webhookWired` | boolean | `false` | Whether a GitHub merge webhook is wired to logbook. When `false`, the loop closes logs itself instead of waiting for a merge webhook to do it — otherwise finished work is never marked done. |

Set them at install time with a repeatable `--config` flag:

```sh
claude plugin install logbook@logbook --scope user \
  --config baseBranch=develop \
  --config testCommand="npm test --" \
  --config webhookWired=false
```

Or change them later from `/plugin`.

---

## Requirements

- A **logbook account** at [logbk.dev](https://www.logbk.dev) — for the project board, the MCP
  endpoint, and an `lgbk_…` token.
- **Claude Code**, with the logbook MCP server connected as shown above.
- The **`gh` CLI**, authenticated — the PR and merge commands shell out to it.

---

## License

Proprietary. See [LICENSE](./LICENSE). Use is permitted only in connection with a logbook
account; no redistribution, derivative works, or resale.
