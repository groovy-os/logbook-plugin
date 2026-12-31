# The ideate draft (version 1)

The draft is the session's memory and the only file this skill writes. It holds the idea,
what it touches, what was asked and answered, what is still assumed, and the proposed epic
and logs. A viewer (Flight Deck's Lab tab) starts sessions and watches the draft while they
run, drawing the touched nodes lit and the proposed ones as ghosts; `resume` reads it to carry
on. What a viewer may rely on is under **For viewers** at the end.

## Where it lives

- **Always `~/.logbook/ideate/<repo name>/<slug>/draft.json`.** `<repo name>` is the name
  part of the `origin` remote (`acme/pantry` → `pantry`), so every worktree and clone of
  one repo shares its drafts; with no remote, the top-level directory's name (a name
  starting with `.`, such as `.work`, is used as it is; `.` and `..` are refused).
- **A path handed in.** `--draft <absolute path>` on the invocation, else `$LOGBOOK_DRAFT`;
  the flag wins when both are set. The path must have the shape above, and **the slug is
  the name of the draft file's folder**
  (`/Users/a/.logbook/ideate/pantry/session-20261129-143210/draft.json` →
  `session-20261129-143210`), not one made from the idea, so the viewer knows the path
  before the session starts.
- **Never inside the repo, nor anywhere else.** A draft is not part of the code and is never
  committed. The script enforces it: `path` and `save` both refuse any path that is not
  exactly `~/.logbook/ideate/<repo name>/<slug>/draft.json` — a relative path, a `.` or
  `..` segment, a path outside that folder, one folder too few or too many, or a file not
  named `draft.json`.

Get the path from the script rather than building one by hand:

```bash
node <skill dir>/scripts/draft.mjs path <slug> --json                # made from the idea
node <skill dir>/scripts/draft.mjs path --draft "<path>" --json      # handed in
```

Both print `{ "path": …, "slug": …, "given": true|false }` (without `--json`, just the path).
With `$LOGBOOK_DRAFT` set, `path --json` alone checks that path. A handed-in path not of the
shape above, or whose folder is not a valid slug, is refused (exit `3`).

## Writing it

Always through the script, after every step and whenever anything in it changes:

```bash
node <skill dir>/scripts/draft.mjs save "<path>" <<'JSON'
{ …the whole draft… }
JSON
```

`save` checks the draft first and refuses an invalid one (exit `1`, nothing written, the
errors on stderr). A valid one is written **atomically** — a temp file beside it, then a
rename — so a viewer never reads half a draft. Warnings are printed and do not stop the
save; one of them (`slug-not-folder`) says the slug differs from the folder it is saved in. The file is laid out as `JSON.stringify(value, null, 2)` plus a newline, keys in the
order below.

`node <skill dir>/scripts/draft-check.mjs <path> [--json]` checks a draft without writing
(exit `0` valid, `1` errors, `3` could not run).

## The shape

Every key is required unless marked optional. Keys in this order.

```json
{
  "version": 1,
  "mode": "feature",
  "depth": "standard",
  "slug": "pdf-invoices",
  "repo": "acme/pantry",
  "source": "LOG-46",
  "source_seen": { "status": "backlog", "assignees": [], "prs": [], "blocked_by": [], "blocks": [], "seen_at": "2026-11-28T15:00:00.000Z" },
  "title": "PDF invoices for each payment",
  "pitch": "Account owners can download a PDF invoice for every payment, so their accountant stops asking for screenshots.",
  "said": ["Our accountant keeps asking for screenshots of Stripe emails every month…"],
  "status": "asking",
  "updated_at": "2026-11-28T15:04:05.000Z",
  "map": true,
  "ui_label": "front-end",
  "touches": [],
  "reading": [],
  "proposed": { "nodes": [], "edges": [] },
  "questions": [],
  "readiness": [],
  "assumptions": [],
  "risks": [],
  "plan": null,
  "filed": null
}
```

| Key | Type | Rule |
|---|---|---|
| `version` | number | Always `1`. |
| `mode` | string or null | The mode's id (kebab-case), e.g. `feature`. A `project`'s draft differs in a few keys: **A project's draft**, below. `null` only at `understanding`, before the person has said what kind of session it is. An id this version does not know is a warning. |
| `depth` | string | `quick`, `standard` or `deep`. |
| `slug` | string | Kebab-case, at most 60 characters, and **never changed** once the draft exists: it is the folder name and part of every item's external id. Made from the idea, or, when a path is handed in, the folder's name (which need not describe the idea: `session-20261129-143210` is fine; the title carries the meaning). |
| `repo` | string or null | This repo as `owner/name` (from the `origin` remote), or `null` when there is no remote. |
| `source` | string or null | **Optional.** The log the session started from (`/logbook:ideate LOG-46`), as its board ref. Absent or `null` otherwise. |
| `source_seen` | object or null | **Optional; required from `ready` on when there is a `source`.** Where the source log stood when the session last read it (see below). Only with a `source`. |
| `title` | string | Short, plain: what the feature is called. May be `""` only at `understanding`. |
| `pitch` | string | The two-line restatement from step 1: what it does, for whom. May be `""` until step 1 ends. |
| `said` | array | **Optional.** What the person typed, verbatim: the opener, the follow-up, corrections and free-text answers, one string each, saved as soon as they are typed. At most 4,000 characters an entry and 20,000 in all (keep the parts that carry intent, word for word). Anything in it is never asked again. |
| `status` | string | `understanding`, `reading`, `asking`, `drafting`, `ready`, `filed` — the step the session is in (see below). |
| `updated_at` | string | ISO 8601 time of this save. |
| `map` | boolean | Whether this repo has a `.logbook/map/`. |
| `ui_label` | string or null | **Optional.** The board label that marks UI work (the one that makes `logbook:loop` require a UX spec), found in step 2; `null` when the board has none. Absent until the labels are read. |
| `touches` | array | What the idea touches. See below. |
| `reading` | array | **Optional.** What step 2 read, per repo and area, kept for the brief writers in step 6. See below. |
| `proposed` | object | `{ "nodes": [...], "edges": [...] }`: the map changes the idea would make. See below. |
| `questions` | array | Every question asked, with its recommendation and answer. |
| `readiness` | array | The mode's readiness checklist, item by item. |
| `assumptions` | array | What was assumed instead of asked. |
| `risks` | array | Recorded map risks the idea touches, and new ones it brings. |
| `audit` | object or null | **Optional; only in an audit-led mode (`security`), and required there from `asking` on.** The audit's run: where its folder is, and whether it is in the store yet. Never a finding. See below. |
| `plan` | object or null | The proposed epic and logs; `null` until step 5. |
| `filed` | object or null | The board refs once filed; `null` until then. |

**Status follows the steps**: `understanding` (step 1, including the opener), `reading` (steps 2 and 3),
`asking` (step 4), `drafting` (step 5, the plan is shown), `ready` (the person approved
the plan), `filed` (the items exist). In an audit-led mode, `reading` covers step 2 and the
audit itself (step 3, Findings) and `asking` is triage (step 4); `audit.stage` says whether
the run is still going (`running`: its own ledger says where) or in the store (`stored`). At `ready` and `filed` the check requires a plan with
at least one log, acceptance criteria on every log, and **no readiness item left `open`**
— anything still open when the person says "file it" is turned into an assumption first.
At `filed` it requires a ref for every log, and for the epic when the plan has one.

### `touches[]`

```json
{ "repo": "acme/pantry", "node": "billing", "change": "changed", "why": "creates an invoice when a payment succeeds" }
```

- `repo`: `owner/name`, or `null` for this repo when it has no remote.
- `node`: a map node id (kebab-case). In a repo with no map, `node` is `null` and the touch
  carries `paths` instead: `"paths": ["lib/billing.ts"]`.
- `change`: `changed` (the idea modifies it), `new` (the idea adds it; it also appears in
  `proposed.nodes`), or `read` (the idea reads it or must not break it, but does not change
  it).
- `why`: one plain line.

A node in another repo is a touch with that repo's `owner/name` and that map's node id. A
file in another repo with no map is a touch with that repo's `owner/name`, `node: null` and
`paths`.

### `reading[]` (optional)

```json
{ "repo": "acme/pantry", "area": "billing", "notes": "Payments arrive through app/api/stripe/route.ts:31, which calls recordPayment (lib/billing.ts:88). Tests: lib/billing.test.ts, npm test -- billing. Nearest feature of the same shape: receipts (lib/receipts.ts:12)." }
```

Step 2 fills it from the area readers' reports (or from your own reading when you did not fan
out), one entry per repo and area read. It is what lets the brief writers in step 6 work
without reading the code again.

- `repo`: `owner/name`, or `null` for this repo when it has no remote.
- `area`: the map area or node, or the folder, that was read; a short name.
- `notes`: what a brief needs — the files that will change, the nearest pattern to copy, the
  test command and where tests live, rules that apply, anything that must not be touched —
  each claim with its `file:line`. At most 2,000 characters (more is an error: keep what a
  brief needs). A note with no `file:line` in it is a warning.

### `proposed`

`proposed.nodes[]` are new nodes **in the map's own node shape**, so a viewer can draw them
as ghosts beside the real ones and a later `logbook:map refresh` can adopt them. Required:
`id`, `title`, `kind`, `band`, `parent`, `summary` (at most 80 characters); everything else
the map allows (`feature`, `order`, `description`, `paths`, `uses`, `risks`, `contract`,
`shared`) is optional here. Use the map's kinds and the bands in its `map.json`.

`proposed.edges[]` are new edges, in the map's edge shape plus `from` — the node the edge
would be stored on: `{ "from": "billing", "to": "invoices-table", "how": "reads-writes" }`,
with optional `at`, `contract` and `note` exactly as in the map.

### `questions[]`

```json
{
  "round": 1,
  "readiness": "permissions-and-tenancy",
  "trigger": "shared",
  "text": "Who can download invoices?",
  "options": ["Account owners and admins", "Every member of the account"],
  "recommended": "Account owners and admins",
  "reason": "Invoices show card digits and the billing address.",
  "answer": "Account owners and admins"
}
```

`round` counts from 1; at most four questions per round (more is a warning). `readiness`
is the checklist item it settles, or `null`. `trigger` (optional) says what raised it: a map
trigger from SKILL.md (`contract`, `edge-contract`, `shared`, `risk:<node>/<id>`, `new-table`,
`new-data`, `other-repo`, `surface`, `ui-label`) or `checklist`. `answer` is the person's choice in
their words, or `null` until answered — a question left unanswered when the person says
"file it" stays `null` and its readiness item becomes `assumed` with the recommendation as
the assumption. `read` and `open_because` (optional; required in a project's draft): what was
read for it, with its place, and why that doesn't settle it.

### `readiness[]`

```json
{ "id": "permissions-and-tenancy", "title": "Permissions and tenancy", "state": "person", "evidence": "owners and admins only" }
```

One entry per item of the mode's checklist, ids as the mode file gives them. `state`:

- `code` — the repo or the map settled it; `evidence` says where (`lib/auth.ts:40`).
- `person` — the person answered; `evidence` is the answer, short.
- `assumed` — not asked; `evidence` is the assumption, and an entry in `assumptions` says it
  in full (a missing one is a warning).
- `open` — not settled yet. `evidence` may be `""`.

Every state but `open` needs a non-empty `evidence`.

### `assumptions[]`

```json
{ "readiness": "data-and-migrations", "text": "Only payments made after release get an invoice; no backfill." }
```

`readiness` is the item it stands in for, or `null` for an assumption outside the
checklist. Each assumption is written into the logs it affects, in their Assumptions
section.

### `risks[]`

```json
{ "repo": "acme/pantry", "node": "billing", "risk": "replay-doubles-period", "level": "watch", "note": "A replayed webhook must not create a second invoice." }
```

`repo`, `node` and `risk` (a map risk's id) are optional, for a risk the map records; a new
risk the idea brings has none of them. `level` is `info`, `watch` or `high`; `note` says
what would go wrong, in this feature's terms.

### `plan`

```json
{
  "epic": { "key": "epic", "title": "PDF invoices", "summary": "Account owners download a PDF invoice for every payment" },
  "logs": [
    {
      "key": "invoices-table",
      "title": "Invoices table and numbering",
      "summary": "Add the invoices table with gapless per-account numbers",
      "size": "M",
      "repo": "acme/pantry",
      "labels": ["backend", "billing"],
      "touches": [{ "repo": "acme/pantry", "node": "invoices-table" }],
      "blocked_by": [],
      "acceptance": ["Each account's invoice numbers start at 1 and have no gaps"],
      "ux": "none"
    }
  ],
  "source": "keep"
}
```

- `epic` is `null` when the idea is a single log (then `logs` has one entry).
- `key`: kebab-case, unique in the plan, stable once shown — it makes the item's external
  id (`ideate:<slug>:<key>`, at most 200 characters), so a retried filing finds the item
  instead of filing a twin. Never renumber or rename keys after the person has seen the
  plan.
- `size`: `S`, `M`, `L` or `XL` (XL is a warning: split it).
- `summary`: at most 120 characters, imperative, as `logbook:add` requires.
- `repo` (optional): the repo the log is built in, `owner/name` or `null`; defaults to the
  draft's `repo`. Set it on every log built somewhere else. A log whose touches are all in
  one repo other than the one it would be built in is a warning (`repo-unsaid`).
- `labels`: names that exist on the board (`list_labels`), checked before filing.
- `touches`: entries of the draft's `touches`. A map node is `{ "repo", "node" }`, matched by
  repo and node. A file in a repo with no map is `{ "repo", "node": null, "paths": [...] }`,
  matched by repo and path: each path must be one of that repo's no-map touched paths, or sit
  under one of them (a folder). One not listed there is a warning.
- `blocked_by`: indexes into `logs` of the logs that must land first; no self, no cycles.
- `acceptance`: the checkable criteria, the same strings that become the log's tasks.
- `ux`: `none` (no surface), `at-build` (`logbook:ux` will run when it is built) or
  `attached` (a `ux-spec.md` is filed with it). `at-build` works only through the board's UI
  label, so with `ui_label: null` it is an error from `ready` on (a warning before): attach
  the spec. A log carrying the UI label with `none`, or `at-build` without the label, is a
  warning. With `ui_label` absent the check says nothing about labels.
- `source` (optional, on the plan): what happens to the draft's `source` log, decided with
  the plan's approval. `update` (a single-log plan rewrites the source log in place; needs
  `epic: null` and one log) is the default for a single log, and `keep` (left open, linked
  to the epic) for an epic. `close` replaces the source: the new log, or the epic's logs,
  take over its blockers, the logs waiting on it, its links and its assignees, and only
  then is it closed as replaced (SKILL.md step 6.8). It is only ever the person's explicit
  choice. Required from `ready` on when the draft has a `source`; an error when it has
  none. A single-log plan with `keep` is a warning (`source-twin`): it would leave a twin
  of the source open.
- `replace_confirmed` (optional, on the plan): `true` when the person confirmed, in a
  second question naming the consequences, that a **live** source is to be replaced. A live
  source is one `source_seen` shows `in_progress` or `stuck`, assigned to someone, with a
  pull request linked, or blocking another log. From `ready` on, `source: "close"` on a
  live source without it is an error (`unconfirmed-replace`; a warning before). `true`
  without `source: "close"` is an error.
- `closes` (an audit-led mode's logs only): the fingerprints (`<kind>:<path>#<symbol>`) of
  the findings the log fixes. Filing records each one as `filed` in `triage.json`, with the
  log's ref. A fingerprint is how the store names a finding; the finding's text stays in the
  run folder.
- `not_a_problem` (an audit-led mode's logs only): on the one documentation log, the
  fingerprints of the findings decided "Not a problem" whose reason the person chose to add
  to the repo's docs. Filing records nothing for them; their decision is already
  `not-a-problem`. From `ready` on, every audit log names at least one finding in `closes`
  or `not_a_problem` (`incomplete` on `closes` otherwise), and a fingerprint is named by one
  log only, across both lists (`duplicate-id`). Only one log in a plan carries
  `not_a_problem` (a second is `duplicate-id`).
- `superseded_tasks` (optional, on the plan): the source's old tasks, word for word, that
  no longer apply. An update leaves them on its task list, listed under "Tasks that no
  longer apply" in the brief and in a note, because the board's tools
  cannot remove a task. Only with `source: "update"`; none may also be an acceptance
  criterion.

### `audit` (audit-led modes only)

```json
{
  "run": "/Users/sam/.logbook/security/www.logbk.dev/reports/runs/20261219T094000Z-logbook-audit-3f2a",
  "server": "https://www.logbk.dev",
  "board": "reports",
  "stage": "running",
  "closer_runs": []
}
```

The audit's findings live in its run folder, under the findings store
(`skills/_shared/references/security-findings.md`), and nowhere else: **the draft records
where they are, never what they say**. A draft carrying `findings`, `verdicts` or `merged` at
the top level is refused (`findings-in-draft`). **`audit` is a closed set of keys**: `run`,
`server`, `board`, `stage` and `closer_runs`. Any other key is refused (`findings-in-draft`),
so no title, note or finding text can be put in the draft. Everything else about the run (its
scope, lanes, batches, workers and coverage) is in the run's own ledger
(`<run folder>/work/ledger.json`, written only by `security-run.mjs`; `security-run.mjs
status <run folder>` reads it).

- `run`: the run folder `security-store.mjs new-run` made, as an absolute path ending
  `.logbook/security/<server host>/<board>/runs/<run id>`.
- `server`, `board`: the server origin (`https://host[:port]`, no path, query or
  credentials) and board slug the folder was made for. Every value in `audit` has a strict
  form like these, so a sentence fits in none of them.
- `stage`: `running` from the moment `new-run` made the folder, `stored` once the run is
  merged into the findings store.
- `closer_runs` (optional): the run ids (the run folder's last part) of the Look closer runs
  made in this session, each once. Triage selects their findings too
  (`security-run.mjs triage --also`), so a resumed triage finds them again.

From `asking` on (triage), an audit-led draft has an `audit` at `stage: "stored"`: triage
reads the findings from the store. The person's decisions are kept in the store's
`triage.json`, not here.

**Where a resumed session goes on**: `node <skill dir>/scripts/draft.mjs next "<path>"`
prints `next=` (and, for an audit, `run=`, and `closer_runs=` when there are any). For an
audit at `reading` it prints `next=audit` while `stage` is `running` (run `security-run.mjs
status` on `run` and follow its `next`), and `next=findings` once `stored` (show them, then
triage). Otherwise it follows `status`, as SKILL.md's resume table does (`asking` is
`triage` for an audit, `questions` otherwise).

### `source_seen`

```json
{
  "status": "in_progress",
  "assignees": ["ana@acme.test"],
  "prs": ["https://github.com/acme/pantry/pull/12"],
  "blocked_by": ["LOG-40"],
  "blocks": ["LOG-87", "LOG-89"],
  "seen_at": "2026-11-28T15:00:00.000Z"
}
```

From `pull_item` (and `linked_logs`) on the source: its `status` (`backlog`,
`in_progress`, `done` or `stuck`; another value is a warning), its assignees (names or
emails), the pull requests linked to it, the logs it is `blocked_by` and the logs it
`blocks` (board refs), and when it was read. Refreshed at step 5. Resume compares the board
with it before it changes the source. Every key is required.

### `filed`

```json
{
  "epic": "LOG-50",
  "logs": [{ "key": "invoices-table", "ref": "LOG-51" }],
  "documents": [{ "ref": "LOG-50", "name": "feature-spec.md", "size": 4210 }],
  "source_closed": false
}
```

`epic` is `null` when there was no epic. Write each ref as soon as the server returns it, so
a retry after a failure knows what already exists. When the plan updates the source log in
place, its one log's ref is the source's ref.

- `documents` (optional): each document this session attached (`ref`, `name`, and the
  `size` in bytes the tool reported), saved as soon as it is attached. A resume skips a
  document still at its recorded size, and asks before replacing anything else.
- `source_closed` (optional): `true` once this session closed the source, the last step of
  a replacement. Only with `source: "close"`. A resume that finds the source open again
  with this set knows someone reopened it, and asks. One that finds it closed with this
  session's resolution but this key unsaved (a stop right after the close) saves it then.

## A project's draft

`mode: "project"` (`/logbook:ideate project PRJ-4`). `project-plan.mjs` writes it, never
`draft.mjs`, and keeps a copy on the project after every save. What is different:

- `project` (required, only here): `{ "ref": "PRJ-4", "board": "plots", … }`. The script writes
  it: `server` (the Logbook it was started on, and the only one it is sent to), `specs` (the
  version of each spec this Mac last saw), `version`, `written_at` and `state` (of the plan on
  Logbook), `heard` (the number of the last answer that was weighed), `channel` (how far the
  project's conversation was weighed: Logbook's `cursor`, and `at`, when the last post told was
  written, or `null`; absent until there is one), `facts` (the project as it was then: its words, date, status,
  people and repos, its finds, its specs and the logs in it), `shown` (what of Logbook this Mac's
  session was last told), `sent` and `saved` (fingerprints of what was sent and last saved whole),
  `as_read` (what a plan another agent wrote says that a draft has no place for; it goes back as
  it was).
- `questions[].key`: required, kebab-case, never changed. An unanswered question is on the plan
  under it, where the team can answer, with `read` and `open_because` (required) in its reason.
- `assumptions[].logs` (optional): keys of the logs it is written into. Absent: into all.
- `plan.epic` is `null`, and `plan.epics` lists the epics: `{ "key", "title", "summary",
  "overview", "labels", "priority" }`, the last two optional.
- `plan.logs[]` also has `epic` (an epic's key, required) and `overview` (required to put the
  plan forward); optional `priority` (`low`, `medium`, `high`, `urgent`), and `model_class`,
  `model` and `effort`, which this session never sets and passes on unchanged, like `links` and
  `plan.jobs` (work that is no log). A touch here may have a `change` and `why` of its own. `blocked_by` may
  cross epics. `ux` is `none` or `at-build`. No `source` on the plan.
- `status: "ready"` means the plan is **put forward and waiting for people**, not that filing
  has begun; a change, or a send-back, returns it to `drafting`. `filed`: a person accepted it,
  and `filed` holds `epics` (`[{ "key", "ref" }]`) beside `logs`; `epic` is `null`.
- Beside `draft.json`: `project-spec.md`, `briefs/<key>.md`, `codebase-research.md` (what the
  code says; `research.mjs` writes it, and `research/`, which it makes again from that), and
  `before-<time>…`, this Mac's copy from before something newer took its place, made only where
  something would have been lost. Nothing reads one again: a person may delete it.

## For viewers

A viewer (Flight Deck's Lab tab) may start a session with a draft path it chose and watch
that file. It may rely on:

- **The path.** It passes `--draft <absolute path>` (or sets `$LOGBOOK_DRAFT`); the session
  writes there and nowhere else. The folder's name is the slug, so pick the path as
  `~/.logbook/ideate/<repo name>/<slug>/draft.json` (the repo name as above) with a
  kebab-case slug of at most 60 characters; it need not describe the idea
  (`session-20261129-143210`). Any other path is refused. The session saves the draft as its
  very first act, before asking anything, so the file exists within a second or two of
  the start.
- **The first second.** A session opened with no idea (`/logbook:ideate --draft <path>`)
  first saves `mode: null`, `title: ""`, `pitch: ""`, `said: []`, `status: "understanding"`,
  `depth: "standard"`, `map: false` and empty `touches`, `proposed`, `questions`,
  `readiness`, `assumptions` and `risks`, with `plan` and `filed` `null` (`map` is only
settled in step 2). Show it as a new,
  untitled session. `mode` is set when the person picks the kind of session, `said` grows as
  they type, and `title` and `pitch` arrive at the end of step 1. Past `understanding`,
  `mode` and `title` are always set.
- **Mode ids.** `feature`, `project` and `security` are built (`security` is audit-led: it
  carries `audit`; a `project`'s epics are in `plan.epics`, with `plan.epic` `null`). Planned ones a viewer may meet later: `cleanup`, `e2e`, `frontend`, `backend`.
  A draft an older plugin saved with `mode: "security"` at `understanding` (the person
  stopped when it was not built yet) is still valid. Show an id you do not know as it is.
- **`said`.** The person's own words, verbatim, in the order typed. A viewer may show them as
  the session's opening text.
- **Atomic saves.** Every save is a whole, valid draft written to a temp file beside it and
  renamed over it. Watch the folder (or the file by path, re-opening on change); a read never
  sees half a draft. Temp files start with `.` and end in `.tmp`; ignore them.
- **`status` and the steps.** `understanding` → step 1 (understanding the idea);
  `reading` → steps 2 and 3 (reading the code, where it lands); `asking` → step 4
  (questions); `drafting` → step 5 (the plan is shown, waiting for approval); `ready` →
  approved, step 6 (filing) in progress (a project's plan: put forward, waiting for people);
  `filed` → done, `filed` holds the refs. Status only
  moves forward, except that a change at step 5 may send it back to `asking`, and that a
  project's goes from `ready` back to `drafting` when the plan is changed or sent back. It may pass
  over a status when a step asked nothing (an audit whose every default was taken has no
  `asking` or `drafting` save), but `ready` is always saved, with the plan, before the
  first log is filed.
- **Unknown keys.** New optional keys may appear in a later release without a version change;
  ignore keys you do not know. `version` changes only when an existing key changes meaning.
