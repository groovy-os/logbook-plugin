# The ideate draft (version 1)

The draft is the session's memory and the only file this skill writes. It holds the idea,
what it touches, what was asked and answered, what is still assumed, and the proposed epic
and logs. A viewer (Flight Deck's Ideate tab, later) watches it while the session runs and
draws the touched nodes lit and the proposed ones as ghosts; `resume` reads it to carry on.

## Where it lives

- `$LOGBOOK_DRAFT` when that is set (a viewer hands the path in).
- Otherwise `~/.logbook/ideate/<repo name>/<slug>/draft.json`. `<repo name>` is the name
  part of the `origin` remote (`acme/pantry` → `pantry`), so every worktree and clone of
  one repo shares its drafts; with no remote, the top-level directory's name.
- **Never inside the repo.** A draft is not part of the code and is never committed.

`node <skill dir>/scripts/draft.mjs path <slug>` prints the path; use it rather than
building one by hand.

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
save. The file is laid out as `JSON.stringify(value, null, 2)` plus a newline, keys in the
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
  "title": "PDF invoices for each payment",
  "pitch": "Account owners can download a PDF invoice for every payment, so their accountant stops asking for screenshots.",
  "status": "asking",
  "updated_at": "2026-11-28T15:04:05.000Z",
  "map": true,
  "touches": [],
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
| `mode` | string | The mode's id (kebab-case), e.g. `feature`. |
| `depth` | string | `quick`, `standard` or `deep`. |
| `slug` | string | Kebab-case, at most 60 characters, made from the title when the session starts and **never changed** afterwards: it is the folder name and part of every item's external id. |
| `repo` | string or null | This repo as `owner/name` (from the `origin` remote), or `null` when there is no remote. |
| `title` | string | Short, plain: what the feature is called. |
| `pitch` | string | The two-line restatement from step 1: what it does, for whom. May be `""` until step 1 ends. |
| `status` | string | `understanding`, `reading`, `asking`, `drafting`, `ready`, `filed` — the step the session is in (see below). |
| `updated_at` | string | ISO 8601 time of this save. |
| `map` | boolean | Whether this repo has a `.logbook/map/`. |
| `touches` | array | What the idea touches. See below. |
| `proposed` | object | `{ "nodes": [...], "edges": [...] }`: the map changes the idea would make. See below. |
| `questions` | array | Every question asked, with its recommendation and answer. |
| `readiness` | array | The mode's readiness checklist, item by item. |
| `assumptions` | array | What was assumed instead of asked. |
| `risks` | array | Recorded map risks the idea touches, and new ones it brings. |
| `plan` | object or null | The proposed epic and logs; `null` until step 5. |
| `filed` | object or null | The board refs once filed; `null` until then. |

**Status follows the steps**: `understanding` (step 1), `reading` (steps 2 and 3),
`asking` (step 4), `drafting` (step 5, the plan is shown), `ready` (the person approved
the plan), `filed` (the items exist). At `ready` and `filed` the check requires a plan with
at least one log, acceptance criteria on every log, and **no readiness item left `open`**
— anything still open when the person says "file it" is turned into an assumption first.
At `filed` it requires a ref for the epic and every log.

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

A node in another repo is a touch with that repo's `owner/name` and that map's node id.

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
`new-data`, `other-repo`, `surface`) or `checklist`. `answer` is the person's choice in
their words, or `null` until answered — a question left unanswered when the person says
"file it" stays `null` and its readiness item becomes `assumed` with the recommendation as
the assumption.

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
      "labels": ["backend", "billing"],
      "touches": [{ "repo": "acme/pantry", "node": "invoices-table" }],
      "blocked_by": [],
      "acceptance": ["Each account's invoice numbers start at 1 and have no gaps"],
      "ux": "none"
    }
  ]
}
```

- `epic` is `null` when the idea is a single log (then `logs` has one entry).
- `key`: kebab-case, unique in the plan, stable once shown — it makes the item's external
  id (`ideate:<slug>:<key>`, at most 200 characters), so a retried filing finds the item
  instead of filing a twin. Never renumber or rename keys after the person has seen the
  plan.
- `size`: `S`, `M`, `L` or `XL` (XL is a warning: split it).
- `summary`: at most 120 characters, imperative, as `logbook:add` requires.
- `labels`: names that exist on the board (`list_labels`), checked before filing.
- `touches`: entries of the draft's `touches`, by repo and node (one not listed there is a
  warning).
- `blocked_by`: indexes into `logs` of the logs that must land first; no self, no cycles.
- `acceptance`: the checkable criteria, the same strings that become the log's tasks.
- `ux`: `none` (no surface), `at-build` (`logbook:ux` will run when it is built) or
  `attached` (a `ux-spec.md` is filed with it). A log labelled `front-end`, `frontend` or
  `ui` with `none` is a warning.

### `filed`

```json
{ "epic": "LOG-50", "logs": [{ "key": "invoices-table", "ref": "LOG-51" }] }
```

`epic` is `null` when there was no epic. Write each ref as soon as the server returns it, so
a retry after a failure knows what already exists.
