---
name: ideate
description: Turns an idea (or a rough existing log, by its ref) into an epic and build-ready logs through a short guided session in the terminal — opens by asking what kind of session it is and inviting the person to say as much as they like, reads the repo's architecture map and the code first, shows where the idea lands (touched nodes by area, contracts, shared hubs, risks, other repos), asks only the decisions the code cannot settle (rounds of at most four, each with a recommendation), keeps a readiness checklist and a saved draft, then files the epic and its logs on the board after the person approves. Use when the user types "/logbook:ideate", says "ideate this", "let's spec this feature", "turn this idea into logs", "plan this feature properly", "I have an idea for…" and wants it filed for a build, or "resume my ideate draft". Also runs a security audit (`/logbook:ideate security`, or "audit this app for security", "find the security holes", "is this app safe to ship"): reads the app door by door from its architecture map, has a fresh second reader try to disprove every finding, and triages what survives into fix logs. Also plans a whole project (`/logbook:ideate project PRJ-4`, "plan this project"): several epics and their logs, saved on the project after every step and put forward for people to accept, filing nothing itself. Read-only on code: it writes only its draft file, an audit's findings folder under ~/.logbook/security (never in the repo) and, through MCP, the board.
argument-hint: "[feature|security] [--depth quick|standard|deep] [--draft <path>] [the idea in your words, or LOG-NN] | project PRJ-N | resume [slug] [--draft <path>]"
---

# Ideate: from an idea to logs a builder can run with

Most weak builds trace back to a thin spec: the person gave too little, the builder guessed,
and the build needed extra rounds. This skill is the deliberate way to turn an idea into an
epic and rich logs. **You read first, show the person where the idea lands in their
architecture, ask only what you cannot work out, and file logs good enough for an unattended
builder** (`logbook:loop`, Autopilot).

Two constraints, both binding:

- **Not annoying.** Few questions, little typing. Every question is a choice with a
  recommendation, so agreeing is one keystroke. Nothing the code can answer is asked.
- **Not thin.** A readiness checklist decides when the spec is good enough, not a question
  count. Anything not asked is written down as an assumption the builder and reviewer can
  see.

**The more the person tells you up front, the better the logs and the fewer build rounds.**
A small input box gets a sentence; an open terminal gets paragraphs. So a session usually
opens with nothing but an invitation to talk, and everything the person says is kept, word
for word, and never asked again.

**The terminal is the whole experience, and you lead it.** The session runs as six numbered
steps the person can see. Each step starts with a one-line banner and ends with a short plain
summary before the next begins. There is no other UI to rely on. An **audit-led** mode
(`security`) keeps the six steps, their banners, the draft and the filing, and runs its own
steps 3 and 4 (see **Audit-led modes**).

## Read-only on code

This skill **never edits the repo**: no source, no tests, no config, no map files, no
commits. It writes exactly two things: its **draft file** (outside the repo) and, after
approval, **items on the board** through the logbook MCP tools. An audit-led mode writes a
third: its **findings**, in the findings folder under `~/.logbook/security/` (never in the
repo), only through the findings store's scripts. A `project` session writes its draft, its
specs and its plan **on that project** in Logbook, and files no items.

If the person asks mid-session to "just build it", say no in one line and point forward:
*"I only plan here. Once it's filed, `/logbook:loop LOG-NN` builds it."* Then carry on from
where you were, or file now if they want that.

## Invocation

```
/logbook:ideate [--draft <path>]
/logbook:ideate [mode] [--depth quick|standard|deep] [--draft <path>] <the idea in the person's words>
/logbook:ideate [mode] [--depth quick|standard|deep] [--draft <path>] LOG-NN
/logbook:ideate project PRJ-N [--depth quick|standard|deep] [--draft <path>]
/logbook:ideate resume [slug]
/logbook:ideate resume --draft <path>
```

- **`mode`** is the first word when it names a file in `references/modes/` (`feature`,
  `project` and `security` today). When the first word is not a mode, the mode is `feature`
  and the whole text is the idea. When it names a planned mode that has no file yet
  (`cleanup`, `e2e`, `frontend`, `backend`), say in one line that the mode is not built yet
  and offer `feature`. "Audit this app for security" and the like mean `security`.
- **`--depth`**: `standard` unless given; never asked up front. After the reading, suggest
  deep in one line when the idea touches money, permissions or another repo (step 2). The
  person may also say "quick" or "go deep" at any point; switch and say so in one line. What
  each depth does is in the mode file. In `security`, `deep` is not available yet: say so
  in one line and run `standard` (the mode file has the words).
- **A log ref as the idea** (the idea text is just `LOG-46`): start from that log. See
  **Starting from a log**, below.
- **A project's ref** (`PRJ-4`, with or without `project` before it) is a project on Logbook,
  **never a log**: don't `pull_item` it. The mode is `project`, and its file
  (`references/modes/project.md`) replaces "Start the draft" below, every save, step 6 and
  Resuming: its own script does all four. `project` is the mode only before such a ref or
  alone; "project templates for teams" is an idea.
- **`--draft <absolute path>`**: a viewer (Flight Deck's Lab tab) chose the draft's folder,
  under `~/.logbook/ideate/<repo name>/` like every draft. It means the same as
  `$LOGBOOK_DRAFT`; when both are set, the flag wins. The slug is then the name of the draft
  file's folder, never one you make. The script refuses a path of any other shape: say so
  and stop, rather than writing the draft somewhere else.
- **Nothing given** (`/logbook:ideate`, or `/logbook:ideate --draft <path>` as Flight
  Deck's Lab tab starts every session): the main way in. You open the session yourself; see
  **Opening the session**, in step 1.
- **`resume`**: see **Resuming** below.

## Before step 1

1. **Read the mode file** (`references/modes/<mode>.md`) in full: its checklist, its depth
   rules, what it files. Its `Shape:` line decides the steps: `audit-led` runs the mode's own
   steps 3 and 4 (**Audit-led modes**, below), and **checks for the map before anything is
   saved**. Read `references/interview.md` (how to ask) and `references/draft-format.md`
   (the draft) once per session. The log template, the feature spec template and the UX
   spec template are read at step 5.
2. **Where you are.** `git rev-parse --show-toplevel`; `git remote get-url origin` reduced to
   `owner/name` (the draft's `repo`; `null` with no remote).
3. **Start the draft.** (`<skill dir>` is the base directory shown when this skill loads.)
   - **A path was handed in** (`--draft`, or `$LOGBOOK_DRAFT`): check it and take the slug
     it gives —

     ```bash
     node <skill dir>/scripts/draft.mjs path --draft "<path>" --json
     ```

     (with only `$LOGBOOK_DRAFT` set, `path --json` alone). If a draft already exists there,
     ask: "Resume it" (Recommended) or "Start over here" (replaces it). Once that draft has
     reached `ready` (the plan was approved, so filing may have begun) or `filed`, offer
     only "Resume it", **even when `filed` is still `null`**: a run that stopped between
     `create_items` and saving the refs (step 6.4) has already created items under this
     slug. Say that a fresh idea needs a new session (in Flight Deck, the Lab's New
     session): the slug is part of every `external_id`, so a new plan filed under it would
     hand back the old items instead of filing new ones. Resuming reconciles: step 6 runs
     again, and `create_items` returns the items that already exist by `external_id`. The
     folder's name need not describe the idea (`session-20261129-143210`); the title will.
   - **Otherwise** make a slug from the idea, or from the source log's title when you start
     from a log (kebab-case, a few words, at most 60 characters; it never changes), then
     get its path:

     ```bash
     node <skill dir>/scripts/draft.mjs path <slug>
     ```

     If a draft already exists there, ask whether to resume it or start fresh under a new
     slug. With nothing given and no path handed in, there is no idea to make a slug from
     yet: open the session first, and make the slug from what the person says.

   **Save the first draft at once**, before asking anything, so a viewer can list the session
   from its first second: `status: "understanding"`, `mode` (or `null` when not given yet),
   `depth`, `title: ""` and `pitch: ""` until step 1 settles them, `said: []`, `map: false`
   until step 2, and every list empty.
4. **The logbook tools.** If no logbook MCP server is connected, say so in one line: you can
   still read, show and ask, and the draft is saved, but nothing can be filed until it is
   connected. Resume later to file.

### The draft is saved after every step

After each step, and after each question round, save the whole draft:

```bash
node <skill dir>/scripts/draft.mjs save "<path>" <<'JSON'
{ …the whole draft, keys in the documented order… }
JSON
```

`save` refuses an invalid draft (fix it and save again) and writes atomically, because a
viewer may be reading it while you work. Never write the draft any other way.

### How long each message may be

| Moment | Length |
|---|---|
| Step banner | One line: `Step 2 of 6 · Reading your code` |
| The opener | The kind-of-session question; then the invitation, about 10 lines, exactly as below |
| Step 1 summary | The two-line restatement, one line on who it's for, then the confirm question |
| Step 2 summary | At most 5 lines |
| Step 3 picture | At most about 30 lines (at most 6 file lines per repo with no map), then at most 2 lines of summary |
| Step 3 findings (audit-led) | At most about 30 lines, the coverage line first, as the mode file shows |
| A question round | One intro line, then the question tool; after it, the readiness list (one line per item) and one line on what's next |
| Step 5 plan | The table (with a Repo column when the plan spans repos), at most 6 lines of assumptions, then the approval question (which says what happens to a source log) |
| Step 6 | The refs (one line each), the next command (one line per repo when the logs span repos), and a plain paragraph of at most 80 words |

Plain words throughout. No walls of text, no headings inside a message, no restating what
the person just said. If you need more than the budget, the content is wrong, not the
budget.

## The six steps

The banner names the step and the count: `Step 1 of 6 · Understanding the idea`,
`Step 2 of 6 · Reading your code`, `Step 3 of 6 · Where it lands`,
`Step 4 of 6 · Questions`, `Step 5 of 6 · The plan`, `Step 6 of 6 · Filing`.

### Step 1 of 6 · Understanding the idea

#### Opening the session

When no idea was given, open the session yourself, warmly and briefly. Show the banner, then:

**a. What kind of session.** Skip this when the first word of the invocation named a mode, or
an idea or a log ref was given (then the mode is `feature`). Otherwise one question with the
question tool, header "Session":

> **What kind of session is this?**
>
> - A new feature or a change
> - A security audit
> - UI and UX work (not built yet)
> - Cleanup or tests (not built yet)

Built modes come first, by the plain name in their mode file (`Name:`); planned ones fill the
remaining places, marked "not built yet" (`frontend`; `cleanup` and `e2e`). As
more modes are built they take places first; the question tool allows four, and "Other" is
always there. `project` is never one of them: it starts from a project's ref. **This is the
one question with no recommendation**: only the person knows what they came to do. Choosing a planned mode: say in one line that it is not built yet, and ask
"Run it as a feature session" (Recommended) or "Stop here". Save the `mode` (`feature` when
they run it as one; the planned id when they stop, so the draft records what they wanted).
Choosing an audit-led mode (**A security audit**): read its mode file and go on as
**Audit-led modes** says, from its map check. The draft already saved (`mode: null`) is
kept, at its path and under its slug, whether that slug was made here or handed in with a
path: with no map, it is left exactly as it was (nothing more is saved); with a map, it is
saved with `mode: "security"` and the audit goes on in it.

**b. The invitation.** In plain text, not the question tool, then wait:

```
Tell me about it, in as much detail as you like. Long and messy is fine; nothing needs
structuring. The more you say now, the fewer questions later and the better the logs.
Things that help:

  - who it's for, and what they do today instead
  - what prompted it: a customer, a bug, a hunch
  - anything you've already decided
  - what worries you about it
  - anything to paste: notes, a customer's message, a screenshot path
```

Skip it when an idea or a log ref was given: that is what they chose to say.

**c. Then the restatement**, below.

#### Keep their words

Everything the person types in free text (the answer to the invitation, the follow-up, a
"Close, but…" correction, an answer typed under "Other") is appended to `said`, **verbatim**,
and the draft saved at once. Read a screenshot path or pasted notes they give, and keep their
words about it, not the file. `said` goes to the area readers in step 2 and the brief writers
in step 6, and the feature spec quotes it under "In their words".

**Anything the person already said is never asked again.** When their words settle a
checklist item, mark it `person` with the short quote as its evidence
(`"owners and admins, not regular members"`), at step 1 and whenever the reading confirms it.

#### The restatement

If what the person said is thin (a sentence or less, whether typed after the invitation or
given with the command), first ask **one** open follow-up in plain text, fitted to what is
missing ("What made you want this now?"), and never more than one. After that, the reading
and the choice questions take over.

Restate the idea in two plain lines — what it does, and the job it does for whom — and ask
one confirm question with the question tool (AskUserQuestion in Claude Code):

- "Yes, that's it" (Recommended)
- "Close, but…" (they type the correction)

Read nothing yet beyond what you need to restate it. Fold a correction in and restate once
more only if it changed the job. Save: `mode`, `title`, `pitch`, `said`, `source` and `source_seen` (when you
started from a log), `readiness` with every item of the mode's checklist (in its order, all
`open`, except the items their words settled) with `who-and-job` now `person`, and
`status: "reading"`.

#### Starting from a log

When the idea is a log ref (`/logbook:ideate LOG-46`), `pull_item` it before you make the
slug. Its title, problem and description are the idea: restate them in step 1 as you would
the person's words, and save its ref as the draft's `source`. Its notes and links are context
for step 2; its tasks (its checklist) matter at step 5, when a single-log plan rewrites it.
That log is where the idea came from, so it is never treated as a duplicate.

**Record where it stands** as the draft's `source_seen`, from the same `pull_item` (plus
`linked_logs` for the open logs waiting on it, where the server offers it): its `status`,
its assignees, the pull requests linked to it, the logs it is `blocked_by` and the logs it
`blocks`, and when you looked. Someone may be working on it. **It is live** when any of
these holds: it is `in_progress` or `stuck`, someone is assigned to it, a pull request is
linked to it, or another log waits on it (`blocks`). A live log is never closed without
the person confirming it by name (step 5), and resume compares the board with this record
before it changes the log (step 6.8).

- **Not found**, or no logbook tools connected: say so in one line and ask for the idea in
  words.
- **Already done**: say so in one line and ask whether to plan a follow-up to it. If yes, it
  is prior art the briefs name in Context, not a `source`.
- **An open log** (`backlog`, `in_progress` or `stuck`): carry on, live or not. What happens
  to it is part of the plan's approval in step 5; by default it stays open.

### Step 2 of 6 · Reading your code

Read before you ask anything.

1. **The map.** If `.logbook/map/` exists, read `map.json` and the nodes the idea plausibly
   touches: by area (`feature`), by the words of the idea, then along their edges one hop.
   Note for each touched node its kind, area, `contract`, `shared`, edge `contract`s, and
   risks (with ids).
   - **Other repos.** For each `service` node with a `repo` that the idea touches, look for
     that repo's map: a sibling checkout the person has named, or `../<name>` if it exists
     and its `origin` is that repo. Read it at its remote default branch, not its working
     tree (`git -C <path> fetch origin`, then
     `git -C <path> show origin/<default>:.logbook/map/...`; find `<default>` with
     `git -C <path> symbolic-ref --short refs/remotes/origin/HEAD | sed 's|^origin/||'`
     (it prints `origin/main`; keep only `main`), or
     `git -C <path> ls-remote --symref origin HEAD`). If it is not readable, the other repo
     stays one node and you say so. Note the branch work there starts from (its remote
     default branch, unless the person or that repo's docs say otherwise); the briefs name it.
   - **No map.** Say so in one line — "No map in this repo; working from the code. `/logbook:map
     init` would draw one." — and carry on: find the touched code by search, and record
     touches with `node: null` and `paths`.
2. **The code behind the touched nodes** — their paths, the nearest existing feature of the
   same shape, and what the mode file's Reading section asks for. This is where most
   checklist items get settled from the code: mark each one `code` with its evidence
   (`file:line`).
3. **The board.** Resolve which one first, as `../_shared/board.md` (from this skill's
   directory) says, and pass it as `board` to every call that takes one, here and at
   filing. On a board that isn't the connection's, that file's hard rule applies: read the
   source log and prior art with `pull_item(board, …)` and `list_backlog(board, …)` only,
   skip `history_for_files`, and never retry a refused `board` call without `board`.
   `list_backlog` by the touched areas' labels, and once for each of the idea's distinctive words
   (`search`), both with `include_done: true` and `include_archived: true`: what was done more
   than a week ago is archived, and neither `pull_items(search: …)` nor a call without both flags
   finds it. You look for prior art: an open log that already covers part of it, a done one it
   would undo, one that was turned down (the `source` log is none of these).
   `history_for_files` on the touched nodes' paths, where the server offers it, for why they are
   the way they are.
   **`list_labels`**, and find the label that marks UI work: `front-end`, `frontend` or
   `ui`, compared case-insensitively. Save its name as `ui_label`, or `null` when there is
   none; `logbook:loop` requires a UX spec only on logs carrying that label.
4. **The repo's rules.** `CLAUDE.md` / `AGENTS.md` and contributor docs: migration rules,
   UX gates, docs to update. These are facts the logs must meet, never questions.
5. **The board's harness: the plan stage.** Run
   `LOGBOOK_BOARD=<board> node "<skill dir>/../harness/scripts/harness-load.mjs" plan`
   (leave off `LOGBOOK_BOARD=<board>` when the board is the connection's default). **If it
   prints nothing (the board has no harness) or only a "Harness unavailable" line (it
   can't be loaded and there is no cached copy) or a "Harness not loaded" line (the
   repo's `.logbook/logbook.json` names a server your key isn't for): skip this item and
   carry on exactly as below.** If it prints the plan stage (its rules and guiding docs,
   `product.md` among them, plus any custom stage attached to `plan`), treat it like the
   repo's rules: facts the logs must meet, never questions. A product decision a doc
   already makes is settled: mark that checklist item `code`, with the entry's number as
   its evidence (`harness #4`). When a log must meet a harness rule, its brief names the
   rule by number. A file that opens with "cached copy … (stale)" is the last copy fetched:
   use it, and say once that it may be out of date.

   Nothing printed has three causes: the board has no harness; its plan stage has no
   entries yet; or the script found no key for this folder (the person's `logbook` entry is
   kept under another folder, or is a connector the script cannot read). Do not guess which.
   When this session opened with the board's harness core, run the command once more with
   `LOGBOOK_HARNESS_DEBUG=1`: only when stderr says `no-key`, `no-server` or `no-board`, say
   once that the plan stage's rules could not be loaded here. Carry on either way.

**Larger repos.** When the idea touches more than about three areas or another repo, fan the
reading out: you are the single writer of the draft and the only one who talks to the person.
Route each worker to the cheapest model that fits (the Agent tool's `model:` option); the
tiers are relative capability, not product names — map them onto whatever your harness
exposes, and collapse them if it exposes one.

| Role | Model class | Work |
|---|---|---|
| **Board scout** | a fast, cheap model | Board search, related open and done logs, `history_for_files`. Returns refs and one-liners. |
| **Area reader** | a mid-tier coding model | One area or one other repo: the code behind its touched nodes, which checklist items the code settles (with `file:line`), what the mode's Reading asks for. Read-only. |
| **Brief writer** | a mid-tier coding model | Step 6, plans of more than three logs: one log's brief and overview, returned as text. See step 6. |
| **Finder** | a mid-tier or better coding model | Audit-led modes, step 3: one lane of the audit (a door, or a cross-cutting kind). Reads code; writes only into its own slot folder under the run folder's `work/`. See `references/security/audit.md`. |
| **Second reader** | the strongest model available | Audit-led modes, step 3 (and Look closer in step 4): a fresh worker that tries to disprove a batch of at most eight findings from the code, and grades what it cannot. Writes only its verdicts file, in its own slot folder. |
| **Director** | you | The touches, the picture, every question, the draft, the plan, checking every brief, the filing; in an audit, the lanes, accepting or giving up each worker's work through `security-run.mjs`, and every decision. |

Give each area reader its node ids and paths, the checklist items with their "settled when",
the person's words (`said`), and the rule that every claim carries `file:line`. Ask it to end its report with a **reading
note** of at most 2,000 characters for whoever writes the briefs: the files that will change,
the nearest pattern to copy, the test command and where tests live, rules that apply, what
must not be touched, each with its `file:line`. Dispatch them as parallel `Agent` calls in
one message. Readers never write the draft; you do.

**Keep the reading.** Save one `reading` entry per repo and area read (`repo`, `area`,
`notes`): the readers' notes, or your own when you read alone. The briefs in step 6 are
written from them, so they must survive the session, including a resume.

**Summary (at most 5 lines):** what you read, what the code and their words already settle
("6 of 11 settled already"), related logs found (by ref), and whether there is a map. When the
depth is `standard` and the idea touches money, permissions or another repo, one of the lines
suggests deep: "This touches billing and another repo; say "go deep" and I'll settle every
item instead of assuming some." It is a suggestion, not a question. Save:
`touches`, `reading`, `ui_label`, `proposed`, `risks`, readiness from the code, `map`,
`status: "reading"`.

If an open log already covers the idea (other than the log you started from), stop and say
so: offer to enrich that log (`logbook:add` style, `add_note`) instead of planning a twin.

### Step 3 of 6 · Where it lands

*An audit-led mode runs its own step 3 here (`Step 3 of 6 · Findings` for `security`); see
**Audit-led modes**.*

Show the picture: what the idea changes in the architecture. Plain text that reads well in a
monospace terminal, at most about 30 lines. No boxes, no box-drawing characters, no lines
wider than about 90 characters.

The format:

```
Step 3 of 6 · Where it lands

<Area title>
  <mark> <node id padded>  <kind padded>  <changed|new|read>  <marks, separated by " · ">
  …
<Area title>
  …

New edges
  <from> → <to>   <how>
  …

Other repos
  <owner/name>: <node id> (<changed|new|read>) · …      or "none"

<owner/name> (no map)
  <mark> <file or folder>
  …
  +<N> more
No map in <name>, …; /logbook:map init in each would draw one.

~ changed   + new   · read only
```

- One line per touched node, grouped by the map's areas (`features`, in the map's order);
  nodes without an area under "Other". Children are shown as their own lines, under their
  parent's area.
- `mark`: `~` changed, `+` new, `·` read.
- Marks, only those that apply: `contract` (others depend on its shape),
  `relies on <x>'s shape` (an edge `contract` the idea uses), `shared`, each recorded risk as
  `risk <id> (<level>)`, `under <parent>` for a new child, `UI: logbook:ux gates the build`
  for a surface (`UI: spec filed with it` when the board has no UI label).
- **A repo with no map** (this one or another) gets its own block, under its name and
  "(no map)": one line per touched file or folder (the touches' `paths`), with the same
  marks, at most six lines per repo, then "+N more". Prefer a folder line to six files in
  it. One line at the end names every repo with no map and suggests `/logbook:map init`
  there. Leave "Other repos" out when every other repo is shown this way.

An example, for an idea spanning a mapped server and two repos without maps:

```
Step 3 of 6 · Where it lands

Data
  ~ item-content-table   table    changed  shared
  · items-table          table    read
Server
  ~ mcp-endpoint         route    changed  contract · risk tool-reply-contract (high)
  ~ desktop-api          route    changed  contract · risk response-shape-contract (high)

groovy-os/logbook-plugin (no map)
  ~ skills/map/references/format.md
  ~ skills/map/scripts/
  ~ skills/build/SKILL.md
  ~ skills/review/SKILL.md
  ~ skills/add/SKILL.md
  ~ skills/ideate/SKILL.md
  +1 more
groovy-os/logbook-mac (no map)
  ~ Sources/FlightDeckCore/Map/MapLoader.swift
  ~ Sources/FlightDeck/MapNodePanel.swift
  ~ Sources/LogbookCore/LogbookAPI.swift
No map in logbook-plugin or logbook-mac; /logbook:map init in each would draw one.

~ changed   + new   · read only
```

Then at most two lines: how many decisions remain and roughly how many rounds ("4 decisions,
one round"), or "Nothing to ask — going straight to the plan" when the code settled
everything the depth requires.

### Step 4 of 6 · Questions

*An audit-led mode runs its own step 4 here (`Step 4 of 6 · Triage` for `security`).*

**The map writes the questions.** Each touched node or edge raises a question of a known
kind — and the question is asked **only if the code and the map do not already settle it**:

| In the map | The question it raises | Checklist item |
|---|---|---|
| A touched node with `contract: true` | **Compatibility**: is the change additive, or do existing callers (named from the map) need a new version or a migration path? | `contracts-and-compat` |
| A touched edge with `contract: true` (we depend on their shape) | **The other side changing**: what happens when <x> changes or sends something unexpected — fail loudly, skip and log, or tolerate? | `contracts-and-compat` |
| A touched `shared` node | **Blast radius**: change the hub for everyone, or add beside it so its other users are untouched? | `rollout-and-sequencing` |
| A recorded `risk` on a touched node | **Surfaced** in the picture always; a question only when the plan has a real choice about it (fix it in this epic, work around it, or leave it). Never ask "should we be careful?". | the item the risk is about |
| A new `table` or `data` node | **Migration, tenancy, backfill**: how rows are scoped to a tenant, whether existing records are backfilled, and anything the repo's migration rules require deciding. | `data-and-migrations`, `permissions-and-tenancy` |
| A touched node in another repo | **Sequencing**: which repo ships first, and does the first one have to work alone? | `rollout-and-sequencing` |
| A touched `surface` node | **UI depth**: the job, the main states and the primary action — and the note that `logbook:ux` gates the build of any surface log carrying the board's UI label. Ask only what the plan needs; the UX spec is `logbook:ux`'s job. With no UI label on the board, these must be settled here (below). | `ui-depth` |
| A changed or new `surface` (or UI code in a repo with no map), and `ui_label` is `null` | **Which label marks UI work?** Once, in the first round: up to three of the board's labels that might (`web`, `mac`, …), and "None of them: attach the UX spec now" (Recommended). Never offer to create a label. | `ui-depth` |

Then the mode's own questions (its "Questions this mode raises"), for checklist items still
open that the depth says must be settled.

**When the board has no UI label.** If the person names a label, save it as `ui_label` and
carry on as usual. If they choose "None of them", nothing will run `logbook:ux` before a
surface log is built, so every surface log is filed `ux: "attached"`, with a UX spec written
from this session. That needs each surface's job, main states and primary action settled
(`ui-depth` from the code or the person, whatever the depth says). If the rounds have not
covered them, run one short round for them before step 5.

**How a round runs** (the rules and examples are in `references/interview.md`):

- One intro line: `Round 1 of about 2 · 4 decisions`.
- Then **one** call to the question tool with at most four questions. Each: a short header
  (a word or two), the question in plain words ending with a one-line reason for the
  recommendation, and two to four options with the **recommended option first, its label
  ending "(Recommended)"**. Single choice unless the decision is genuinely "pick any".
- Never a question the code or map answers, or that the person already answered in their
  own words (`said`); never an open "tell me more"; never one without a recommendation (the
  opener in step 1 is the only exception).
- Record each question in the draft (`round`, `readiness`, `trigger`, `text`, `options`,
  `recommended`, `reason`, `answer`), update the readiness items it settles to `person`,
  and save.

**After each round, show the readiness list**, one line per checklist item, state first:

```
Readiness · 8 of 11 settled
  code      Where it lives            billing, stripe-webhook, billing-api, pantry-ui
  you       Permissions and tenancy   owners and admins
  assumed   Tests                     unit tests per log; see assumptions
  open      States and edge cases
  …
Next: one short round on the billing page's empty state and errors.
```

States: `code` (from the code), `you` (from the person), `assumed`, `open`. Then the next
round, or "That's enough to plan" and step 5. A typical feature takes one to three rounds;
the depth decides which open items may become assumptions instead of questions.

### Step 5 of 6 · The plan

Draft the epic and its logs (the mode file's "What is filed" says how to split them) and
show them as one short table, then the assumptions. In an audit-led mode the plan is the
triage's **File a log** choices: one log per fix, each naming the findings it closes
(`closes`, by fingerprint):

```
Step 5 of 6 · The plan

Epic: PDF invoices

 #  Log                                         Size  Touches                       Blocked by
 1  Invoices table and numbering                M     invoices-table                —
 2  Create an invoice when a payment succeeds   M     billing, stripe-webhook       1
 3  Invoices list on the billing page           S     pantry-ui, billing-api        2

Assumptions
  - Only payments after release get an invoice; no backfill.
  - Invoice PDFs are kept as long as the account exists.
```

**Logs in other repos.** Set each log's `repo` to where it is built (`owner/name`; leave it
out for this repo). When the plan spans more than one repo, add a **Repo** column after Log,
with the repo's name part (`logbook-plugin`), or `owner/name` when two repos share a name:

```
 #  Log                                   Repo            Size  Blocked by
 1  Map format: a document per part       logbook-plugin  M     —
 2  A log records the parts it touches    logbook         M     —
 3  The node panel shows the document     logbook-mac     S     1, 2
```

Drop the Touches column when the Repo column would push lines past about 90 characters; the
briefs carry the touches.

Then one question with the question tool: "File these?" — "File it" (Recommended),
"Change something" (they type what), "Not now" (the draft stays saved; tell them
`/logbook:ideate resume <slug>` picks it up). Apply changes and show the table again; no
new round of questions unless a change opens a checklist item that must be settled (then
`status` goes back to `asking` for that round).

**With a source log**, the same question says what happens to it, so no separate question
is needed. `pull_item` the source again first and refresh `source_seen`: what you show must
be the board as it is now.

- **A single log: update the source log to match the plan (the default).** "File this? It
  rewrites LOG-46 to match the plan, instead of filing a new log." Options: "File it"
  (Recommended), "Change something", "Not now", and the replacement option below. Save
  `plan.source: "update"`.
  - **Its tasks.** The source's task list should end up as the plan's acceptance criteria
    (build and review both read the tasks). Compare its tasks with the criteria. A task that
    still holds goes into the criteria word for word, so it stays. A task that does not is a
    **task that no longer applies**. When the loaded tool schemas (read as step 6.2 says)
    offer a way to remove or replace tasks (an `update_item` that takes `tasks`, or a tool
    that deletes one), it comes off at filing. When they do not (no logbook server offers it
    today), it stays on the list, and filing marks it with a note and a "Tasks that no
    longer apply" list in the brief (step 6.3), so nobody builds it or reads it as done. Say
    so in the question: "2 of its old tasks no longer apply; the board can't delete tasks,
    so they stay on its list marked 'not part of this log'." Save them, word for word, as
    `plan.superseded_tasks`.
  - **Someone on it.** When the source is live (`source_seen`, above), the question says
    whose work changes under them: "LOG-46 is in progress (Ana, PR #12); its brief and tasks
    change under them."
  - **Never** tick off a task that was not done, and never close the source by default.
- **An epic.** The source stays open unless the person chooses otherwise: "File these?
  LOG-46 stays open, linked to the new epic." Options: "File it" (Recommended; save
  `plan.source: "keep"`), "Change something", "Not now", and the replacement option below.

**Replacing the source** is never the recommendation and never automatic. It is one option
in the same question, in plain words: "Replace LOG-46: close it as replaced (not finished);
the new log takes over what LOG-46 was waiting on, what was waiting on it, its links and its
people" (for an epic, "the new epic's logs take over…"). Save `plan.source: "close"`. Step 6.8
then hands all of that to the replacement, notes it on the source, and only then closes it.
Before the plan is filed the new items have no numbers: name them by title, never "LOG-NN".

- **Not offered at all** when the board cannot hand that over: the source has blockers or
  logs waiting on it and `update_item` takes no `blocked_by`. Closing it then would leave
  the logs waiting on it looking ready.
- **A live source** (`source_seen`, above) **needs a second, explicit confirmation** that
  names every consequence before you save `close`. One question: "LOG-46 is in progress,
  assigned to Ana, has PR #12 linked, and LOG-87 and LOG-89 wait on it. Replacing it hands
  all of that to the new log (<its title>) and closes LOG-46 as replaced. It will show as
  done, though it was not built. Replace it?" Options: "No, keep LOG-46" (Recommended),
  "Yes, replace LOG-46". Name only what holds. On yes, save `plan.replace_confirmed: true`
  with `close`; on no, go back to the approval question without the replacement option.
  The check refuses `close` on a live source without it.

Check the draft against the mode's "Done well looks like" before showing it. Save with the
`plan`, `status: "drafting"`; on approval, `status: "ready"`.

### Step 6 of 6 · Filing

Only after the person approved in step 5 (or said "file it", below). Write each log's brief
from `references/log-template.md` — `logbook:add`'s template plus **Touches** and
**Assumptions** — and, when the plan has an epic, the epic's `feature-spec.md` from
`references/feature-spec-template.md`. A single-log plan has no epic and no feature spec:
its brief carries everything.

**Logs built in other repos.** When the plan spans more than one repo, each brief's Context
starts with a bold line naming the repo to build in, and the branch to start from when step 2
found it: **Build in groovy-os/logbook-mac, from `main`.** `logbook:loop` builds only in the
repo it is run from, so this line is what tells a person or an agent where to start it.

**Writing the briefs in parallel.** Writing many full briefs one after another is the slow
part of a session. When the plan has more than three logs, dispatch one **brief writer** per
log (a mid-tier coding model; see the roles in step 2), as parallel `Agent` calls in one
message. Give each:

- the draft's path (read-only) and the log's `key`; the person's words are in it (`said`),
  for the Problem and Context;
- the path to `references/log-template.md`, and whether the server takes `overview` (so it
  writes one or not);
- the `reading` entries for that log's repo, and the rule that it may open the files they
  name to confirm a line, read-only, and nothing else;
- the rules: every section of the template is filled; the Acceptance criteria are the log's
  `acceptance`, word for word, in order; Touches are the log's `touches`; Assumptions are the
  draft's assumptions that affect this log; in a plan spanning repos, Context starts with the
  repo line above.

Each returns the filled brief and the overview as text. It never calls a board tool and
never writes the draft or any file. While they work, write `feature-spec.md` yourself. Then
check every brief before filing: every section present, the criteria word for word, the
Touches and Assumptions right, the overview's Done-when list the same criteria. Fix small
gaps yourself; write a brief yourself if one comes back badly wrong. With three logs or
fewer, write the briefs yourself.

Then, in this order:

1. **Labels — mandatory.** `list_labels` again (it may have changed since step 2). Every
   label on every log must exist on the board: pick the closest existing one. Never create a
   label unasked; if a new one is truly needed, ask once (a recommendation and a reason, as
   any question). Surface logs carry the board's UI label (`ui_label`) when there is one,
   since that label is what makes `logbook:loop` require a UX spec. With `ui_label: null`,
   every surface log is `ux: "attached"` (step 4).
2. **Read the tool schemas as loaded in this session** — never probe by sending an argument.
   Note whether `create_items` entries take `external_id`, `epic_index`, `epic` (a ref, for
   logs that go under an epic the board already has), `overview` and `links`, and whether `update_item` takes `blocked_by`. What follows uses each only when it
   is there.
   **On a board that isn't the connection's** (`../_shared/board.md`): `create_items(board)`
   still files the epic and the logs, but every other write in this list takes a number and
   no board (`update_item`, `add_task`, `link_items`, `add_note`, `attach_document`). Make
   none of them; list each, with its text, under **Writes not made** in the hand-off, and
   keep them in the draft. A plan that only rewrites the source log (`plan.source:
   "update"`) or replaces it (`"close"`) can't be filed there: say so at step 5, before
   approval, and offer filing a new log instead.
3. **One `create_items` call** (with the resolved `board`): the epic first (`kind: "epic"`, title, summary, problem,
   description; **no size**), then each log (`title`, `summary`, `size`, `problem`,
   `description` = the filled template, `priority`, `tasks` = its acceptance criteria word
   for word, `labels`, `epic_index: 0`). Add `external_id: "ideate:<slug>:<key>"` to every
   entry (the epic's key is `epic`) when entries take it, so a retry returns the existing
   items instead of filing twins. Add each log's `overview` (derived as the log template's
   overview section says; the epic's has no Done-when list) only when entries take it. When
   the plan spans more than one repo and entries take `links`, give each log
   `links: [{ "kind": "url", "value": "https://github.com/<owner>/<name>" }]` for the repo
   it is built in. A single-log plan files one log and no epic.
   **A single-log plan from a source log** (`plan.source: "update"`) files nothing new:
   `update_item` the source log with the new `description`, `problem`, `summary`, `size`,
   `labels` and `overview` (when the tool takes it). `labels` replaces the whole set, so
   pass the source's current labels (from `pull_item`) together with the plan's: a label
   someone put on it (a customer, an area) is never dropped. When `plan.superseded_tasks`
   is not empty, the description's Context ends with a list headed **"Tasks that no longer
   apply"** — "not done, and not part of this log; do not build or tick them" — naming
   each. Then the task list: `pull_item` it and `add_task` each criterion it does not
   already have. Each task that no longer applies: remove it, when step 5 found a tool that
   can; otherwise leave it, and `add_note` once on the log (unless `pull_item` shows it
   there already): "Tasks that no longer apply, after the plan of <date> (/logbook:ideate
   <slug>): not done, and not part of this log. - <task> - <task>". Never `complete_task`
   one of them. Its `filed` ref is the source's own. (With
   `plan.source: "close"`, a single-log plan files its one log as above, and step 8
   replaces the source.)
4. **Save the refs at once** into `filed` (the epic's ref and each log's by key), before
   anything else can fail.
5. **Blockers between siblings.** Their numbers exist only now, so set them after the batch:
   for each log with `blocked_by`, `update_item(number, blocked_by: [<numbers>])` when
   `update_item` takes it (it replaces the set). Otherwise `link_items` each pair and
   `add_note` on the blocked log: "Blocked by LOG-NN (<title>) — build that first." (unless
   `pull_item` shows that note already there). Each brief's Context already names its
   blockers by title. **When the plan replaces the source** (`close`), the source's own
   blockers come too: `pull_item` the source, and give every new log the set of its sibling
   blockers plus every log the source is `blocked_by` (other than the new logs). The
   source's own `blocked_by` is never changed, so this set comes out the same every time it
   is computed.
6. **`attach_document(<epic>, "feature-spec.md", …)`** with the refs filled into its Plan
   table — only when the plan has an epic (`plan.epic` is not `null`). A single-log plan
   attaches no feature spec; skip this step.
7. **Surface logs.** `ux: "attached"`: `attach_document(<log>, "ux-spec.md", …)` from
   `references/ux-spec-template.md`, written from what step 4 settled about that surface's
   job, states and primary action. `ux: "at-build"` (only when the board has a UI label):
   nothing to attach — the brief says plainly that `logbook:ux` will run before it is built,
   and the UI label makes the loop enforce it.

   **Documents never overwrite someone's work.** Attach both with `replace: false` when the
   tool takes it, and record each one you attach in `filed.documents` (`ref`, `name`, and
   the `size` in bytes the tool reports) and save at once. If the document is already
   there (the tool refuses, or `pull_item` lists it), look before writing: one recorded in
   `filed.documents` that `get_document` shows at the recorded size is this session's own,
   so it is done; skip it. Anything else was changed or written since (`/logbook:ux` refines
   `ux-spec.md`, a person edits it): ask, "Keep the current <name>" (Recommended) or
   "Replace it with this session's".
8. **The source log**, when there is one and the plan did not update it (`update`).
   - **`keep`**: `link_items` it with the epic (or the one log) and `add_note` on it:
     "Planned as LOG-47 (<title>)." (unless `pull_item` shows that note already there),
     adding, when a replacement was started and then called off (8.1), which logs now wait
     on LOG-47 instead. Nothing else about it changes.
   - **`close`: the replacement takes the source's place, then the source closes.** The
     replacement is the one log (single-log plan) or the epic's logs, with the epic as the
     home for links. In this order, and only in this order:
     1. **Look first.** `pull_item` the source and compare it with the draft:
        - `done`, and `filed.source_closed` is `true`: this session closed it; the
          replacement is complete, go on to step 9.
        - `done`, `filed.source_closed` not saved, but its resolution is this session's
          ("Replaced by LOG-47 … planned in full by /logbook:ideate from this log"): this
          session closed it and stopped before saving. Save `filed.source_closed: true` and
          go on to step 9.
        - `done`, but not by this session: someone closed it meanwhile. Say so in one line
          and ask whether the replacement should still take over the logs waiting on it
          and its links (sub-steps 3 to 5); never close it again.
        - Open, but `filed.source_closed` is `true`: someone reopened it. Stop and ask
          before touching it: leave it open (Recommended), or replace it again.
        - Open, and its status or assignees differ from `source_seen` (work started on it,
          or someone took it, after the plan was approved): show what changed and ask again
          whether to replace it, as step 5's confirmation does. On yes, refresh
          `source_seen`, set `plan.replace_confirmed: true` and save. On no, save
          `plan.source: "keep"`, **remove `plan.replace_confirmed`** (the check refuses a
          confirmation without a replacement), and do the `keep` steps instead: nothing is
          closed. Anything an earlier run already handed over stays with the new log. To
          see what that was, compare the source's `blocks`, links and assignees now with
          `source_seen`, and the replacement's against the same. Say so in the `keep` note
          and to the person: "LOG-87 and LOG-89 now wait on LOG-47, not LOG-46; its links
          were copied there too." For a single-log plan this leaves two logs side by side,
          so the check's `source-twin` warning is expected here: it was the person's
          choice, so mention it and carry on.
     2. **Its blockers**: already on the replacement, from step 5.
     3. **The logs waiting on it.** For each log in its `blocks` that is not `done`:
        `pull_item` it and `update_item(<it>, blocked_by: <its set without the source, plus
        the replacement logs>)`. One call swaps them, so that log is never left waiting on
        nothing.
     4. **Its links and people.** `update_item(<replacement>, add_links: <the source's
        links: pull requests, branches, files, urls>)`, onto the one log or the epic. Pass
        each as `{ "kind", "value" }` with the bare value: `pull_item` shows a pull request
        as `pr:<url> (open)`, and the state in brackets is not part of it (a link with it
        is a new, broken link the server will not recognise as the same one). For a
        single log, also `assignee_emails`: the source's assignees together with any the
        log already has, when `pull_item` gives their emails (otherwise name them in the
        note below).
     5. **The link and the note.** `link_items` the source with the replacement (the log,
        or the epic), then `add_note` on the source, unless `pull_item` shows it there
        already: "Replaced by LOG-47 (<title>) on <date>, planned by /logbook:ideate from
        this log. Its blockers, the logs waiting on it (LOG-87, LOG-89), its links and its
        assignees moved there."
     6. **Only now, close it**: `update_item(status: "done", resolution: "Replaced by LOG-47
        (<title>), planned in full by /logbook:ideate from this log. Not built here.")`.
        Save `filed.source_closed: true` at once.

     **If a step fails midway**, fix what it names and run the list again from sub-step 1.
     Nothing in it removes anything until the source is closed last: until then a log
     that waited on the source waits on the source or on the replacement, never on
     nothing, so nothing looks ready early. Every sub-step is safe to repeat: `blocks`
     shrinks as dependents move, links are deduplicated, `link_items` reports a pair
     already linked, the note and the close each look first.
9. **An audit's decisions** (audit-led modes only). For each log and each fingerprint in its
   `closes`, record the decision with the log's ref:

   ```bash
   node <skill dir>/../_shared/scripts/security-store.mjs decide --server <audit.server> \
     --board <audit.board> --repo <owner/name> --fingerprint "<fp>" --decision filed \
     --log <its ref> --by "<the person's name>"
   ```

   The same decision recorded again changes nothing, so this is safe to repeat. A log's
   `not_a_problem` fingerprints record nothing here: their decision was recorded at
   triage.

   **If a `decide` fails** (exit 1 or 3), the log is already filed: **never file it
   again**. Run the other `decide` calls, then tell the person, one line per failure, which
   decision was not recorded, why (the script's message), and the exact command that
   records it once the cause is fixed, e.g. "Not recorded: LOG-51 closes
   access-control:lib/reports.ts#loadReports (findings.json is locked by another merge).
   To record it: node …/security-store.mjs decide … --decision filed --log LOG-51 --by
   \"Sam\"". Until then the finding shows as `open` in the store; resuming this draft runs
   step 9 again and records it.
10. Save with `status: "filed"`.

**If a call fails**: fix what it names and retry the same call. With `external_id`, a retry
is safe as it is. Without it, first search the board for the titles (`list_backlog(board,
search: …, include_done: true, include_archived: true)`: a twin may be done and archived by now)
and the refs already in `filed`; never file a title twice.

**Steps 3 to 9 are safe to run again**, which is what a resume does. `create_items` with
`external_id` returns the items that exist instead of filing twins; the in-place update
writes the same fields and only adds missing tasks; `blocked_by` replaces the set, and the
set is computed from things the run never changes; `link_items` says a pair is already
linked; `add_links` skips a link already there. The steps that could repeat or overwrite
look first: every note checks `pull_item` for itself, documents are attached with
`replace: false` and compared with `filed.documents`, and the source is closed only after
step 8's checks (never re-closed once someone reopened it).

**Hand-off** (the last message). One repo:

```
Filed
  LOG-50  PDF invoices (epic)
  LOG-51  Invoices table and numbering
  LOG-52  Create an invoice when a payment succeeds
  LOG-53  Invoices list on the billing page — logbook:ux runs before it is built
  LOG-46  stays open, linked to LOG-50

Next: /logbook:loop LOG-50
```

A single log that updated its source shows that log ("LOG-46  updated to match the plan;
2 old tasks marked as no longer applying"). A replaced source shows "LOG-46  closed as
replaced by LOG-50 (not built); LOG-87 and LOG-89 now wait on LOG-51…LOG-53".

When the logs are built in more than one repo, group the next commands by repo, in build
order, and say that each runs from inside that repo:

```
Filed
  LOG-47  Living documents for map parts (epic)
  LOG-48  Map format: a document per part
  …
  LOG-46  stays open, linked to LOG-47

Next, each from inside its repo:
  In groovy-os/logbook-plugin: /logbook:loop LOG-48 LOG-49 LOG-52 LOG-53
  In groovy-os/logbook:        /logbook:loop LOG-50 LOG-51
  In groovy-os/logbook-mac:    /logbook:loop LOG-54 LOG-55 LOG-56
```

Then one plain paragraph (at most 80 words) a non-developer could read: what will be built,
for whom, what was assumed, and what happens next.

## Audit-led modes

A mode whose file says `Shape: audit-led` (`security` today) investigates first, then the
person triages what it found. It keeps the six steps, their banners, the draft and the
filing; its file's **Steps** replace steps 3 and 4. Read `references/security/audit.md` with
its mode file. Everything above applies except where this section says otherwise.

- **A map first.** An audit takes its scope from the map. Before the first draft is saved
  (when the invocation named the mode) or anything more is saved (when it was picked in the
  opener), check: `node <skill dir>/scripts/security-scope.mjs "<repo root>" --text`. Exit 1
  means there is no `.logbook/map/`. Say so in one line: "A security audit needs this
  repo's architecture map: it is how I find every way in. `/logbook:map init` draws one;
  then run `/logbook:ideate security` again." Then stop, and **write nothing**: no draft
  save, no run folder, nothing on the board. (`/logbook:map` is its own session; do not
  start it from here.)
- **The slug.** An audit session's slug is `security-audit-<YYYYMMDD>` (the day it starts,
  e.g. `security-audit-20261219`), with `-2`, `-3` … added when that folder already holds a
  draft the person does not resume. A path handed in keeps its own slug, as for any session.
- **Step 1 · Understanding the idea.** The invitation, in plain text: "Anything I should
  know before I start? What worries you, what is public on purpose, what to leave out. Or
  just say go." Their words go to `said`, as always. The restatement says what will be
  audited, in two lines: the repo and its commit (`git rev-parse --short HEAD`), the depth
  (`standard` unless they said otherwise), and the scope (the whole repo, unless they named
  a door, a kind or a branch's changes). One confirm question: "Start the audit"
  (Recommended) or "Change the scope". Save `title` ("Security audit of <repo name>"),
  `pitch` (the two lines), `readiness` with the mode's checklist, `status: "reading"`.
- **Step 2 · Reading your code** runs as written (the map, the board, the repo's rules, the
  harness's plan stage) plus the mode file's Reading. The board resolved here is where the
  run's findings are kept and where fix logs are filed. No area readers: the audit's own
  workers read. Then, before the run starts, at most one round of the mode's **Questions
  this mode raises**, only for checklist items the depth says to settle that the code and
  the docs left open; the rest become assumptions. Show the readiness list after it, as
  step 4 does.
- **Step 3 · Findings** is the mode's step 3: `references/security/audit.md`, from the run
  folder to `security-run.mjs store` (which keeps the run in the findings store), then the findings shown. The draft's `audit` record keeps the
  run folder (`stage: "running"`, then `"stored"`); the run's own ledger keeps how far it
  got; **the draft never holds a finding's text**. Status stays `reading`. Once the run is stored, mark `coverage` (the summary's
  first line) and `second-reader` (the batches read) `code` in `readiness`.
- **Step 4 · Triage** is the mode's step 4, `status: "asking"`. Rounds of at most four, each
  with a recommendation, through the question tool. Record each decision the moment it is
  made, through the store script (never by writing the file yourself):

  ```bash
  node <skill dir>/../_shared/scripts/security-store.mjs decide --server <audit.server> \
    --board <audit.board> --repo <owner/name> --fingerprint "<fp>" \
    --decision accepted|not-a-problem --reason "<their words>" --by "<the person's name>"
  ```

  Which findings to ask about comes from `security-run.mjs triage` (`references/security/
  audit.md`, the end of section 7), never from `last_run`: pass `--also` with each id in
  `audit.closer_runs`. A resumed triage runs it again and goes on with `to_decide`. When
  its `also_not_in_store` names a closer-look run (cut short before it was stored), tell the
  person that closer look did not finish and offer to look again (`references/security/
  audit.md`, **A closer look cut short**); never drop it quietly.

  The person's name is the one Logbook shows (`whoami`, or `list_team`). **File a log** is
  recorded at filing (step 6.9). After each round, show the readiness list and what is left
  ("6 decided, 2 to go"). Exit 0 is recorded or unchanged; exit 1 is refused: say why, in
  one line, and ask again.
- **Step 5 · The plan** is built from the File a log choices (the mode's **What is filed**):
  one log per fix, `closes` naming its findings, an epic over more than three, or no new
  epic at all when the person names one that exists: the logs go under it (`epic: "<ref>"`
  on each `create_items` entry, in place of `epic_index`). **A "Not a
  problem" doc line enters here**: when the person accepted the offer to write the reason
  into the repo's docs (step 4), the plan gets one more log, "Document what is public on
  purpose" (or similar), that adds those lines to the doc the repo keeps for it. It names
  the findings in `not_a_problem`, not `closes`, so filing records nothing new for them;
  one log holds every such line of the session. When the person declined, there is no such
  log. The touches
  are the map nodes the fixes change. The approval question is the same.
- **The saves a short session still makes.** The draft's check looks at what a status
  needs, not at the statuses a draft passed through, so a session in which the person
  takes every default in one answer may go from `reading` to `ready` without an `asking`
  or a `drafting` save. Three saves are never skipped: the one right after `new-run`
  (`audit.run`, so a stopped session finds its run); the one once the run is stored
  (`audit.stage: "stored"`); and `ready`, with the approved plan, **before the first
  `create_items` call**, so a session that stops while filing goes on with filing. Never
  save `filed` from `reading` in one step.
- **Step 6 · Filing** runs as written. Each brief is written from the store's
  `findings.json` entries of its `closes` (who can do what, the steps, the evidence with
  `file:line`, the finding ids) and the mode's **What is filed**; never a secret's value.
  A documentation log's brief is written from its `not_a_problem` findings and the reasons
  `triage.json` holds for them. Then step 6.9 records each `filed` decision.
- **Workers never write to the board.** Finders and second readers get the ground rules of
  `references/security/audit.md`, word for word, in every brief, and return text; they never
  call a Logbook tool. You are the only writer to the board, the draft, the run's files and
  `triage.json`.
- **"File it" at any step** files only what the person chose to file: nothing they have not
  decided becomes a log. Findings not decided stay `open` in the store, to triage later.

## "File it" at any step

The person can say "file it" (or "that's enough", "just file it") at any point:

- Every checklist item still `open` becomes `assumed`: its recommendation (or the obvious
  default from the code) is written as an assumption, and any unanswered question keeps
  `answer: null`.
- If there is no plan yet, draft it (step 5), show the table once with the assumptions, and
  ask the one approval question — filing always follows an approval of the plan the person
  has seen. If the plan was already shown, file.
- Say in one line how many items were assumed, so the person knows what they skipped.
- One exception: when the board has no UI label and a surface's job, states and primary
  action are still open, ask that one short round first and say why in one line: nothing
  else will ask them before the build.

## Resuming

`/logbook:ideate resume [slug]` or `/logbook:ideate resume --draft <path>`:

- **A path handed in** (`--draft`, or `$LOGBOOK_DRAFT`): load that file; there is nothing to
  choose.
- **Otherwise**

  ```bash
  node <skill dir>/scripts/draft.mjs list
  ```

  lists this repo's saved drafts, newest first (slug, status, when, title). With no slug,
  show them and ask which (the question tool, the newest first and recommended). With a
  slug, load `~/.logbook/ideate/<repo>/<slug>/draft.json`.

Check it with `draft-check.mjs`, and continue from its `status` (a draft with `mode:
"project"` as `references/modes/project.md` says, **Coming back**):

| Status | Continue with |
|---|---|
| `understanding` | Step 1: with no `mode`, the opener from **a**; with a mode and empty `said`, the invitation (**b**); otherwise the restatement |
| `reading` | Step 2 — re-read: the code may have moved since |
| `asking` | Step 3 (show the picture again, briefly), then the next round |
| `drafting` | Step 5: show the plan and ask for approval |
| `ready` | Step 6 from its step 1, every step run again, refs in `filed` or not (below) |
| `filed` | Show the refs and the next command(s); nothing to do |

`node <skill dir>/scripts/draft.mjs next "<path>"` prints where to go on (`next=`), from
the table above. **For an audit-led draft** still running (`audit.stage` `running`) it prints
`next=audit`: run `node <skill dir>/scripts/security-run.mjs status <audit.run>` and do what
its `next` says (`references/security/audit.md`, **Where the run stands**), so a session that
stopped anywhere goes on from there, not back to the start. Once stored, `findings` (show
them), and `triage` at `asking`. Never start a second run for a draft that has one: the run
folder is kept, and so is its id.

**Resuming at `ready`.** The draft does not record how far filing got: refs are saved at
step 6.4, before the blockers, documents and source log (6.5 to 6.8), so a session that
stopped anywhere after 6.3 resumes with some refs in `filed` and some of the rest undone.
Run step 6 again from its step 1, refs or not; do not skip a step because its refs are
there. Re-running `create_items` with the same `external_id`s reconciles: it hands back
the items that exist (and files any the earlier run did not reach), so save the refs it
returns over `filed`. Steps 5 to 9 then run in full, step 9 included (an audit's `decide`
calls, which a session that stopped before them never made); they are safe to repeat
(**Steps 3 to 9 are safe to run again**, in step 6), and where the board may have changed since (a document
refined, the source reopened or started) they compare it with the draft's record and ask
before changing anything. Without `external_id`, reconcile by searching the board for the
titles and the refs in `filed` first, as **If a call fails** says.

Before continuing a draft older than a day, re-read the touched nodes' code, refresh the
`reading` notes it changes, and say in one line if anything that settled a checklist item has
changed. With a `source`, `pull_item` it again; if it was closed or rewritten meanwhile, say
so before going on.

## Anti-patterns

- **Asking what the code answers.** The commonest failure, and the one that makes this
  annoying. Read first.
- **Asking what they already told you.** Read `said` before every round. A question whose
  answer is in their opening paragraphs tells them nobody listened.
- **A form before the conversation.** Do not open with a list of fields, a depth question or
  several choices at once: one kind-of-session question, then the open invitation.
- **Questions without recommendations**, or open questions ("anything else?"). The person
  should be able to agree with one key. The opener (the kind of session, the invitation and
  at most one follow-up) is the only exception.
- **Filing before approval**, or filing labels that do not exist.
- **Assuming a UI label.** Find the board's own in step 2. Never create one unasked; with
  none, surface logs carry their UX spec from the start.
- **A twin of the log you started from.** By default the source is updated to match the
  plan (a single log) or kept open and linked (an epic). It is replaced only when the person picks
  that option, and confirms by name when someone is on it; a single log is never left open
  beside a new log for the same work, and the source is never stopped on as a duplicate.
- **Closing live work.** Closing a source marks it done: the logs waiting on it look ready,
  and its claim and pull request are stranded. Replace it only through step 6.8's order,
  never by just closing it, and never tick off a task that was not done.
- **Next commands without a repo.** When logs are built in different repos, every brief
  names its repo and the hand-off groups the commands by repo: `logbook:loop` builds in the
  repo it is run from.
- **Workers writing.** Area readers and brief writers return text; finders and second
  readers write only their claims (findings, coverage, notes, verdicts), each into its own
  slot folder under the run folder's `work/`. The run's ledger and its own files are
  written by `security-run.mjs`, never by hand: you run it. You are the only writer of the
  draft and the only caller of board tools; `triage.json` changes only through `decide`.
- **A finding in the draft, the repo or the map.** Findings live in the findings folder; the
  draft names the run folder, never a finding's text. A fix log carries the details.
- **"Secure".** An audit says what it checked and what it found. Never "secure", "passed" or
  "no issues"; never a coverage line rounded up.
- **An audit without a map**, or one that starts again from the scope when its draft
  already has a run. Resume where it stopped (`draft.mjs next`).
- **A picture that wraps**: boxes, long lines, more than about 30 lines.
- **Thin logs under a fat epic.** Every log carries the full template; the epic does not
  excuse a one-line child.
- **Hiding assumptions.** Every assumed item is in the logs it affects, under Assumptions.
- **Touching the repo.** No edits, no map refresh, no commits. The map is updated by the
  build that lands the change.
- **Writing the draft by hand** or into the repo, or making a slug when a draft path was
  handed in.

## Related skills

`logbook:add` (a single log, quickly; its template is the one ideate's logs use),
`logbook:ux` (the UX spec gate for surface logs), `logbook:map` (draws the map ideate reads),
`logbook:plan` and `logbook:loop` (batch and build what ideate files), `logbook:explore` (when
the idea is really a problem to investigate).
