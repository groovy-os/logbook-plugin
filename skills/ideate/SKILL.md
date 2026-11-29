---
name: ideate
description: Turns an idea into an epic and build-ready logs through a short guided session in the terminal — reads the repo's architecture map and the code first, shows where the idea lands (touched nodes by area, contracts, shared hubs, risks, other repos), asks only the decisions the code cannot settle (rounds of at most four, each with a recommendation), keeps a readiness checklist and a saved draft, then files the epic and its logs on the board after the person approves. Use when the user types "/logbook:ideate", says "ideate this", "let's spec this feature", "turn this idea into logs", "plan this feature properly", "I have an idea for…" and wants it filed for a build, or "resume my ideate draft". Read-only on code: it writes only its draft file and, through MCP, the board.
argument-hint: "[feature] [--depth quick|standard|deep] <the idea in your words> | resume [slug]"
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

**The terminal is the whole experience, and you lead it.** The session runs as six numbered
steps the person can see. Each step starts with a one-line banner and ends with a short plain
summary before the next begins. There is no other UI to rely on.

## Read-only on code

This skill **never edits the repo**: no source, no tests, no config, no map files, no
commits. It writes exactly two things: its **draft file** (outside the repo) and, after
approval, **items on the board** through the logbook MCP tools.

If the person asks mid-session to "just build it", say no in one line and point forward:
*"I only plan here. Once it's filed, `/logbook:loop LOG-NN` builds it."* Then carry on from
where you were, or file now if they want that.

## Invocation

```
/logbook:ideate [mode] [--depth quick|standard|deep] <the idea in the person's words>
/logbook:ideate resume [slug]
```

- **`mode`** is the first word when it names a file in `references/modes/` (`feature` today).
  When the first word is not a mode, the mode is `feature` and the whole text is the idea.
  When it names a planned mode that has no file yet (`security`, `cleanup`, `e2e`,
  `frontend`, `backend`), say in one line that the mode is not built yet and offer
  `feature`.
- **`--depth`**: `standard` unless given. The person may also say "quick" or "go deep" at any
  point; switch and say so in one line. What each depth does is in the mode file.
- **No idea given**: ask for it in one line ("What's the idea, in a sentence or two?") and
  wait.
- **`resume`**: see **Resuming** below.

## Before step 1

1. **Read the mode file** (`references/modes/<mode>.md`) in full: its checklist, its depth
   rules, what it files. Read `references/interview.md` (how to ask) and
   `references/draft-format.md` (the draft) once per session. The log template, the feature
   spec template and the UX spec template are read at step 5.
2. **Where you are.** `git rev-parse --show-toplevel`; `git remote get-url origin` reduced to
   `owner/name` (the draft's `repo`; `null` with no remote).
3. **Start the draft.** Make a slug from the idea (kebab-case, a few words, at most 60
   characters; it never changes), then get its path:

   ```bash
   node <skill dir>/scripts/draft.mjs path <slug>
   ```

   (`<skill dir>` is the base directory shown when this skill loads.) If a draft already
   exists there, ask whether to resume it or start fresh under a new slug. Save the first
   draft now with `status: "understanding"`.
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
| Step 1 summary | The two-line restatement, one line on who it's for, then the confirm question |
| Step 2 summary | At most 5 lines |
| Step 3 picture | At most about 30 lines, then at most 2 lines of summary |
| A question round | One intro line, then the question tool; after it, the readiness list (one line per item) and one line on what's next |
| Step 5 plan | The table, at most 6 lines of assumptions, then the approval question |
| Step 6 | The refs (one line each), the next command, and a plain paragraph of at most 80 words |

Plain words throughout. No walls of text, no headings inside a message, no restating what
the person just said. If you need more than the budget, the content is wrong, not the
budget.

## The six steps

The banner names the step and the count: `Step 1 of 6 · Understanding the idea`,
`Step 2 of 6 · Reading your code`, `Step 3 of 6 · Where it lands`,
`Step 4 of 6 · Questions`, `Step 5 of 6 · The plan`, `Step 6 of 6 · Filing`.

### Step 1 of 6 · Understanding the idea

Restate the idea in two plain lines — what it does, and the job it does for whom — and ask
one confirm question with the question tool (AskUserQuestion in Claude Code):

- "Yes, that's it" (Recommended)
- "Close, but…" (they type the correction)

Read nothing yet beyond what you need to restate it. Fold a correction in and restate once
more only if it changed the job. Save: `title`, `pitch`, `readiness` with every item of the
mode's checklist (in its order, all `open`) except `who-and-job`, which is now `person`, and
`status: "reading"`.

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
     `git -C <path> symbolic-ref --short refs/remotes/origin/HEAD`, or
     `git -C <path> ls-remote --symref origin HEAD`). If it is not readable, the other repo
     stays one node and you say so.
   - **No map.** Say so in one line — "No map in this repo; working from the code. `/logbook:map
     init` would draw one." — and carry on: find the touched code by search, and record
     touches with `node: null` and `paths`.
2. **The code behind the touched nodes** — their paths, the nearest existing feature of the
   same shape, and what the mode file's Reading section asks for. This is where most
   checklist items get settled from the code: mark each one `code` with its evidence
   (`file:line`).
3. **The board.** `list_backlog` (filtered by the touched areas' labels, open and recently
   done) and `pull_items(search: …)` with the idea's distinctive words: prior art, an open
   log that already covers part of it, a done one it would undo. `history_for_files` on the
   touched nodes' paths, where the server offers it, for why they are the way they are.
4. **The repo's rules.** `CLAUDE.md` / `AGENTS.md` and contributor docs: migration rules,
   UX gates, docs to update. These are facts the logs must meet, never questions.

**Larger repos.** When the idea touches more than about three areas or another repo, fan the
reading out: you are the single writer of the draft and the only one who talks to the person.
Route each worker to the cheapest model that fits (the Agent tool's `model:` option); the
tiers are relative capability, not product names — map them onto whatever your harness
exposes, and collapse them if it exposes one.

| Role | Model class | Work |
|---|---|---|
| **Board scout** | a fast, cheap model | Board search, related open and done logs, `history_for_files`. Returns refs and one-liners. |
| **Area reader** | a mid-tier coding model | One area or one other repo: the code behind its touched nodes, which checklist items the code settles (with `file:line`), what the mode's Reading asks for. Read-only. |
| **Director** | you | The touches, the picture, every question, the draft, the plan, the filing. |

Give each area reader its node ids and paths, the checklist items with their "settled when",
and the rule that every claim carries `file:line`. Dispatch them as parallel `Agent` calls in
one message.

**Summary (at most 5 lines):** what you read, what the code already settles ("the code
answers 6 of 11"), related logs found (by ref), and whether there is a map. Save:
`touches`, `proposed`, `risks`, readiness from the code, `map`, `status: "reading"`.

If an open log already covers the idea, stop and say so: offer to enrich that log
(`logbook:add` style, `add_note`) instead of planning a twin.

### Step 3 of 6 · Where it lands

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

~ changed   + new   · read only
```

- One line per touched node, grouped by the map's areas (`features`, in the map's order);
  nodes without an area under "Other". Children are shown as their own lines, under their
  parent's area.
- `mark`: `~` changed, `+` new, `·` read.
- Marks, only those that apply: `contract` (others depend on its shape),
  `relies on <x>'s shape` (an edge `contract` the idea uses), `shared`, each recorded risk as
  `risk <id> (<level>)`, `under <parent>` for a new child, `UI: logbook:ux gates the build`
  for a surface.
- No map: list the touched files grouped by directory instead, under "No map — files".

Then at most two lines: how many decisions remain and roughly how many rounds ("4 decisions,
one round"), or "Nothing to ask — going straight to the plan" when the code settled
everything the depth requires.

### Step 4 of 6 · Questions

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
| A touched `surface` node | **UI depth**: the job, the main states and the primary action — and the note that `logbook:ux` gates the build of any surface log. Ask only what the plan needs; the UX spec is `logbook:ux`'s job. | `ui-depth` |

Then the mode's own questions (its "Questions this mode raises"), for checklist items still
open that the depth says must be settled.

**How a round runs** (the rules and examples are in `references/interview.md`):

- One intro line: `Round 1 of about 2 · 4 decisions`.
- Then **one** call to the question tool with at most four questions. Each: a short header
  (a word or two), the question in plain words ending with a one-line reason for the
  recommendation, and two to four options with the **recommended option first, its label
  ending "(Recommended)"**. Single choice unless the decision is genuinely "pick any".
- Never a question the code or map answers; never an open "tell me more"; never one without
  a recommendation.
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
show them as one short table, then the assumptions:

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

Then one question with the question tool: "File these?" — "File it" (Recommended),
"Change something" (they type what), "Not now" (the draft stays saved; tell them
`/logbook:ideate resume <slug>` picks it up). Apply changes and show the table again; no
new round of questions unless a change opens a checklist item that must be settled.

Check the draft against the mode's "Done well looks like" before showing it. Save with the
`plan`, `status: "drafting"`; on approval, `status: "ready"`.

### Step 6 of 6 · Filing

Only after the person approved in step 5 (or said "file it", below). Write each log's brief
from `references/log-template.md` — `logbook:add`'s template plus **Touches** and
**Assumptions** — and the epic's `feature-spec.md` from
`references/feature-spec-template.md`. Then, in this order:

1. **Labels — mandatory.** `list_labels` first. Every label on every log must exist on the
   board: pick the closest existing one. Never create a label unasked; if a new one is truly
   needed, ask once (a recommendation and a reason, as any question). Surface logs carry the
   board's front-end label, since that label is what makes `logbook:loop` require a UX spec.
2. **Read the tool schemas as loaded in this session** — never probe by sending an argument.
   Note whether `create_items` entries take `external_id`, `epic_index` and `overview`, and
   whether `update_item` takes `blocked_by`. What follows uses each only when it is there.
3. **One `create_items` call**: the epic first (`kind: "epic"`, title, summary, problem,
   description; **no size**), then each log (`title`, `summary`, `size`, `problem`,
   `description` = the filled template, `priority`, `tasks` = its acceptance criteria word
   for word, `labels`, `epic_index: 0`). Add `external_id: "ideate:<slug>:<key>"` to every
   entry (the epic's key is `epic`) when entries take it, so a retry returns the existing
   items instead of filing twins. Add each log's `overview` (derived as the log template's
   overview section says; the epic's has no Done-when list) only when entries take it. A
   single-log plan files one log and no epic.
4. **Save the refs at once** into `filed` (the epic's ref and each log's by key), before
   anything else can fail.
5. **Blockers between siblings.** Their numbers exist only now, so set them after the batch:
   for each log with `blocked_by`, `update_item(number, blocked_by: [<numbers>])` when
   `update_item` takes it (it replaces the set). Otherwise `link_items` each pair and
   `add_note` on the blocked log: "Blocked by LOG-NN (<title>) — build that first." Each
   brief's Context already names its blockers by title.
6. **`attach_document(<epic>, "feature-spec.md", …)`** with the refs filled into its Plan
   table.
7. **Surface logs.** `ux: "attached"`: `attach_document(<log>, "ux-spec.md", …)` from
   `references/ux-spec-template.md`, only when step 4 covered that surface's job, states and
   primary action. `ux: "at-build"`: nothing to attach — the brief says plainly that
   `logbook:ux` will run before it is built, and the front-end label makes the loop enforce
   it.
8. Save with `status: "filed"`.

**If a call fails**: fix what it names and retry the same call. With `external_id`, a retry
is safe as it is. Without it, first search the board for the titles (`pull_items(search: …)`)
and the refs already in `filed`; never file a title twice.

**Hand-off** (the last message):

```
Filed
  LOG-50  PDF invoices (epic)
  LOG-51  Invoices table and numbering
  LOG-52  Create an invoice when a payment succeeds
  LOG-53  Invoices list on the billing page — logbook:ux runs before it is built

Next: /logbook:loop LOG-50
```

Then one plain paragraph (at most 80 words) a non-developer could read: what will be built,
for whom, what was assumed, and what happens next.

## "File it" at any step

The person can say "file it" (or "that's enough", "just file it") at any point:

- Every checklist item still `open` becomes `assumed`: its recommendation (or the obvious
  default from the code) is written as an assumption, and any unanswered question keeps
  `answer: null`.
- If there is no plan yet, draft it (step 5), show the table once with the assumptions, and
  ask the one approval question — filing always follows an approval of the plan the person
  has seen. If the plan was already shown, file.
- Say in one line how many items were assumed, so the person knows what they skipped.

## Resuming

`/logbook:ideate resume [slug]`:

```bash
node <skill dir>/scripts/draft.mjs list
```

lists this repo's saved drafts, newest first (slug, status, when, title). With no slug, show
them and ask which (the question tool, the newest first and recommended). With a slug, load
`~/.logbook/ideate/<repo>/<slug>/draft.json` (or `$LOGBOOK_DRAFT`), check it with
`draft-check.mjs`, and continue from its `status`:

| Status | Continue with |
|---|---|
| `understanding` | Step 1 |
| `reading` | Step 2 — re-read: the code may have moved since |
| `asking` | Step 3 (show the picture again, briefly), then the next round |
| `drafting` | Step 5: show the plan and ask for approval |
| `ready` | Step 6 |
| `filed` | Show the refs and the next command; nothing to do |

Before continuing a draft older than a day, re-read the touched nodes' code and say in one
line if anything that settled a checklist item has changed.

## Anti-patterns

- **Asking what the code answers.** The commonest failure, and the one that makes this
  annoying. Read first.
- **Questions without recommendations**, or open questions ("anything else?"). The person
  should be able to agree with one key.
- **Filing before approval**, or filing labels that do not exist.
- **A picture that wraps**: boxes, long lines, more than about 30 lines.
- **Thin logs under a fat epic.** Every log carries the full template; the epic does not
  excuse a one-line child.
- **Hiding assumptions.** Every assumed item is in the logs it affects, under Assumptions.
- **Touching the repo.** No edits, no map refresh, no commits. The map is updated by the
  build that lands the change.
- **Writing the draft by hand** or into the repo.

## Related skills

`logbook:add` (a single log, quickly; its template is the one ideate's logs use),
`logbook:ux` (the UX spec gate for surface logs), `logbook:map` (draws the map ideate reads),
`logbook:plan` and `logbook:loop` (batch and build what ideate files), `logbook:explore` (when
the idea is really a problem to investigate).
