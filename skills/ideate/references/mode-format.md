# Writing a mode

A mode is one file, `references/modes/<mode>.md`. Adding a mode is adding a file: SKILL.md
reads whatever mode the person names and follows it, and does not change. The mode id is
the file name (kebab-case) and is what the person types: `/logbook:ideate security …`.

## The two shapes

- **Interview-led** (`feature`; later `frontend`, `backend`). The agent reads, shows where
  the idea lands, asks, then drafts. SKILL.md's six steps run as written; the mode supplies
  the checklist, the extra reading, the questions it is prone to, and the documents filed.
- **Audit-led** (`security`; later `cleanup`, `e2e`). The agent investigates first, then
  the person triages what it found into logs. The mode file replaces steps 3 and 4 with its
  own (for `security`, "Findings" and "Triage"), keeping the same step banner, draft and
  filing. SKILL.md runs a mode's own steps when the mode says `Shape: audit-led` (its
  **Audit-led modes** section); the draft keeps the run in `audit`, and the mode's id is
  listed in `MODES_AUDIT` in `scripts/draft-rules.mjs` so the check knows it.

## Sections, in this order

Every mode file has these headings, so the agent can find each part without guessing.

```markdown
# Mode: <name>

Shape: interview-led | audit-led
Status: built | planned
Name: <the plain name the session opener shows, e.g. "A new feature or a change">

## What it is for
Two or three sentences: which ideas this mode is for, and which it is not (and what to use
instead).

## Reading
What to read in step 2 beyond what SKILL.md always reads. Name kinds of evidence, not
files from one repo.

## Readiness checklist
A table, one row per item:
| id | Item | Settled when | quick | standard | deep |
`id` is kebab-case and is what the draft records. The three depth columns say, for each
depth, whether the item may be **assumed** without asking (`assume`), must be **settled**
by the code or the person (`settle`), or may be assumed only when the code gives a strong
default (`default`). Every item ends in one of four states: from the code, from you,
assumed, open.

## Questions this mode raises
Beyond the map triggers in SKILL.md: the questions this kind of idea usually needs, each
tied to a checklist id, each as a decision with a typical recommendation.

## Steps (audit-led only)
The mode's replacement for steps 3 and 4, under the headings `### Step 3 of 6 · <name>` and
`### Step 4 of 6 · <name>`: what is shown, how findings are triaged, and how a finding
becomes a log. Interview-led modes write `N/A — <why>`.

## What is filed
The shape of the plan: epic or single log, how logs are usually split, what document is
attached to the epic and its template, and anything each log must carry beyond the shared
log template.

## Done well looks like
A short list the agent checks its draft against before showing it.
```

A mode may add sections after these; it may not drop one (write `N/A — <why>`).
