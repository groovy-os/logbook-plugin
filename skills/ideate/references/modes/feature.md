# Mode: feature

Shape: interview-led
Status: built
Name: A new feature or a change

## What it is for

A new capability or a meaningful change to one: something people will use, that a builder
should get right the first time. Not for a bug (use `logbook:add`, or `logbook:explore` when
it may be wider than one place), and not for a one-line tweak that `logbook:add` files in a
minute.

## Reading

Beyond the map, the touched nodes' code and the board (SKILL.md, step 2):

- **The nearest existing feature of the same shape.** The repo's way of doing this kind of
  thing — a list page, a webhook, a background job, a new table — is the default for every
  question about structure. Name it; it settles most "how" questions.
- **Data**: the schema or models for every table the idea reads or writes, how tenancy is
  carried on them (an org id, row security, a per-tenant database), and the migration tool
  and its rules (`CLAUDE.md` / `AGENTS.md` often state them — expand/contract, migrations in
  the build, no edits to committed migrations).
- **Permissions**: how the repo decides who may do what (roles, capabilities, an auth
  helper) and the one closest check to the new action.
- **Contracts**: for a touched node with `contract: true`, who calls it (another repo, a
  native app, a published plugin) and how versions are handled today.
- **Tests**: the test command and where tests for the touched area live.
- **The repo's own gates**: `CLAUDE.md` / `AGENTS.md` rules the feature must meet (UX
  gates, docs to update, review rules). They are facts, not questions.

## Readiness checklist

`settle`: settled by the code or the person before the plan is drafted. `default`: may be
assumed when the code gives a clear default (the nearest existing feature does it one way);
asked otherwise. `assume`: may be assumed, written down as an assumption.

| id | Item | Settled when | quick | standard | deep |
|---|---|---|---|---|---|
| `who-and-job` | Who and what job | The people it is for and the outcome they want, in a sentence (step 1's restatement, confirmed). | settle | settle | settle |
| `where-it-lives` | Where it lives | The touched and new nodes are named, with the code behind them read. Always from the code. | settle | settle | settle |
| `data-and-migrations` | Data and migrations | New or changed tables and data files are listed, with the migration, tenancy column and any backfill decided. | settle | settle | settle |
| `permissions-and-tenancy` | Permissions and tenancy | Who may see and do each new thing, and that nothing crosses a tenant. | settle | settle | settle |
| `states-and-edges` | States and edge cases | Empty, error, partial and limit behaviour, retries and duplicates for anything that runs twice. | assume | default | settle |
| `contracts-and-compat` | Contracts and compatibility | For each touched contract node or edge: the shape change is additive, or how existing callers keep working. | default | settle | settle |
| `ui-depth` | UI depth | Where there is a surface: the job, the main states and the primary action are known, or the log says `logbook:ux` runs at build. | assume | default | settle |
| `out-of-scope` | Out of scope | What this does not do, in a line or two. | assume | default | settle |
| `done-when` | How we know it is done | Checkable acceptance criteria per log. | settle | settle | settle |
| `rollout-and-sequencing` | Rollout and sequencing | Order across logs and repos, flags or staged release, what ships first. | assume | default | settle |
| `tests` | Tests | The tests to add per log and the command to run them. Usually from the code. | assume | default | settle |

What each depth means in practice:

- **quick** — at most one round. Ask only the `settle` items the code leaves open (usually
  data, permissions, and done-when if it is unclear). Everything marked `assume` becomes a
  written assumption. Map-raised questions are asked only when they hit a `settle` item.
- **standard** (the default) — up to three rounds, usually two. `settle` items are always
  settled; `default` items are assumed when the nearest existing feature or the map gives a
  clear default, and asked when it does not. Every map-raised question whose answer the
  code does not settle is asked.
- **deep** — no item may be assumed; every item ends `code` or `person`. Rounds continue
  until the list is clear (still at most four questions a round). Use it for anything
  touching money, permissions or another repo, or when the person asks.

The person can say "file it" at any depth; open items then become assumptions, whatever
the column says.

## Questions this mode raises

Beyond the map triggers in SKILL.md, a feature usually needs these — ask one only when the
code and the map leave it open:

- `who-and-job`: "Is this for <role A> or also <role B>?" — recommend the narrower group
  the code already serves.
- `data-and-migrations`: "Backfill existing records, or only new ones?" — recommend only
  new ones unless the feature is useless without history.
- `permissions-and-tenancy`: "Who can <do the new thing>?" — recommend the role the closest
  existing action uses.
- `states-and-edges`: "When <limit> is reached, block or warn?" — recommend what the
  nearest existing feature does.
- `out-of-scope`: "Leave <adjacent thing> for later?" — recommend yes when it would add a
  log of its own.
- `rollout-and-sequencing`: "Behind a flag, or on for everyone?" — recommend a flag only if
  the repo already has a flag mechanism.

## Steps (audit-led only)

N/A — this mode is interview-led; SKILL.md's six steps run as written.

## What is filed

- **An epic with logs** when the work needs more than one pull request; a **single log**
  (no epic, `plan.epic: null`) when one pull request closes it. The test is `logbook:add`'s:
  if one pull request could close it, it is a log.
- **Splitting**: one log per independent change that can land on its own — typically data
  first (table, migration), then the logic that writes it, then each surface that shows it,
  then anything in another repo. Each log S or M where possible; L only for a real reason;
  never XL (split it). Logs in different repos are separate logs, each with its `repo` set
  to where it is built.
- `blocked_by` follows the split: logic is blocked by its data, a surface by the logic it
  shows, another repo's log by the contract it consumes (or the reverse, as the
  sequencing answer said).
- **The epic** carries `feature-spec.md` (template: `references/feature-spec-template.md`).
- **Each log** follows `references/log-template.md`, with its Touches and Assumptions
  sections filled.
- **Logs with a surface**: `ux: attached` with a `ux-spec.md` from
  `references/ux-spec-template.md` when step 4 covered the job, the states and the primary
  action for that surface; otherwise `ux: at-build`, and the log says `logbook:ux` will run
  before it is built. `at-build` needs the board's UI label on the log; on a board with no
  UI label, every surface log is `attached`.
- **Started from a log**: by default that log stays open, linked to the epic (Recommended),
  or, for a single-log plan, is rewritten to match the plan. Replacing it (closing it as
  replaced, not finished) is only an explicit choice, never recommended, and a log someone
  is working on needs a second confirmation. SKILL.md step 5 is the rule; follow it.

## Done well looks like

- Every touched node in the Show step appears in at least one log's Touches.
- Every log built outside this repo says where (`repo`).
- Every proposed new table or data node has a log that creates it, with its migration.
- Every touched contract node has a compatibility line in some log's acceptance criteria.
- Every `assumed` readiness item is an assumption in the logs it affects.
- No log is XL; no log's acceptance criteria say "works correctly" or "handles errors".
- The plan reads in build order: nothing is blocked by something listed after it unless
  that is the point.
