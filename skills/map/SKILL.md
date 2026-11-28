---
name: map
description: Draws and maintains the repo's architecture map in `.logbook/map/` — screens, routes, modules, jobs, tables, stores, libraries and outside services as nodes in bands, the edges between them, and the few flows a newcomer most needs — and checks it against the code. `init` writes the first map, `refresh` reconciles an existing map with the code and fixes drift, `check` runs the deterministic check and reports. Use when the user says "map this repo", "draw the architecture", "make a map", "refresh the map", "the map is stale", "update the map", "check the map", or runs /logbook:map. A repo without `.logbook/map/` is left alone unless someone asks for `init`.
argument-hint: "init | refresh | check [--ref <ref>]"
---

# Mapping a codebase

People are further from their code than they used to be: agents write most of it, and
nobody reads all of it anymore. They still need to know what the parts are, where data is
stored, which outside services it leans on, and where it is fragile. The map is that
picture, kept **in the repo** as small JSON files under `.logbook/map/`, so it is branched,
reviewed and merged with the code it describes. A viewer (Flight Deck's Map tab, in progress) draws it;
this skill writes it and keeps it true.

A map that lies is worse than none. That is why the map ships with a **check** — a
deterministic script, no model involved — and why every node, edge and risk you write must
come from code you actually opened.

## Before you start

- **Read `references/format.md` in full** before writing or changing any map file. It is
  the whole format — every key, the glob rules, the size limits, what the check reports —
  with a complete example. This file is about how to fill it well.
- **The check** is `scripts/map-check.mjs` in this skill's directory (the base directory
  shown when the skill loads). It needs only Node:

  ```bash
  node <skill dir>/scripts/map-check.mjs [repo] [--ref <ref>] [--json]
  ```

  Exit `0` clean, `1` errors, `2` drift only, `3` could not run. Without `--ref` it checks
  the working tree, including new files not yet added to git; with `--ref` it reads the map
  and file list from git at that ref without checking anything out.
- **No logbook tool is needed.** If a logbook MCP server is connected, `history_for_files`
  is useful context for descriptions and risks — it returns the logs and resolutions that
  shaped a set of paths (exact files, or directories with a trailing `/`; up to 20 per call;
  pass `api/jobs/` rather than `api/jobs/**`). Use it when it is there; never stall when it
  is not.

## Which sub-command

| Invocation | Does | Writes |
|---|---|---|
| `/logbook:map init` | Reads the repo and writes the first map. | `.logbook/map/` |
| `/logbook:map refresh` | Reconciles the map with the code: fixes drift, updates what changed. | Changed map files only |
| `/logbook:map check [--ref <ref>]` | Runs the check and reports. | Nothing |
| `/logbook:map` | `check` when a map exists (then offers `refresh` if it found anything); otherwise explains the map and offers `init`. Never runs `init` unasked. | Nothing |

## Step 0 — Where you are (before `init` or `refresh`)

- **Repo root and worktree.** `pwd && git rev-parse --show-toplevel`. If you are in a git
  worktree, every path you write starts with that root — never edit another checkout
  (the same guard `logbook:build` follows).
- **Base branch.** `git symbolic-ref --short refs/remotes/origin/HEAD | sed 's|^origin/||'`;
  if unset, the plugin's `baseBranch` setting (default `main`). Say which you used.
- **The map on the base branch changes only through review.** If you are on the base
  branch, do not commit the map there. Work in a new worktree on a new branch cut from the
  remote tip:

  ```bash
  git fetch origin <base>
  git worktree add -b map/<init|refresh>-<yyyy-mm-dd> ../<repo>-map origin/<base>
  ```

  On a feature branch, work where you are.
- **Commit only the map.** `git add .logbook/map` — never sweep unrelated changes in the
  working tree into a map commit.

## `check`

1. Run the check. For a ref, fetch first: `git fetch origin <base>`, then
   `--ref origin/<base>`. Use `--json` when you will act on the result.
2. Report in a few lines: the result (clean / drift / errors), coverage, and the findings —
   errors as the check words them; unclaimed files grouped by directory when there are
   many; dead paths with their node; unmatched flow steps with their flow. Info only when it
   points at something real.
3. Do not fix anything. If there is drift or an error, offer `refresh`.
4. Exit `3` means the check could not run: say why (not a git repo, unknown ref).

## `init`

### 1. Preconditions

- If `.logbook/map/map.json` already exists, stop: `init` never overwrites a map. Offer
  `refresh`.
- Apply Step 0.

### 2. Survey before reading code

Cheap commands first; they tell you the shape and whether to fan out.

```bash
git ls-files | wc -l
git ls-files | awk -F/ 'NF>1{print $1}' | sort | uniq -c | sort -rn | head -20
git ls-files | grep -Ei '(^|/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|mix\.exs|Package\.swift|[^/]*\.csproj|pubspec\.yaml|deno\.json)$'
```

Read the repo's own guides — `README`, `CLAUDE.md` / `AGENTS.md`, any `ARCHITECTURE` or
`docs/` overview. They often name the parts outright. Then decide: small enough to read
yourself, or fan out (see **Larger repos** below).

### 3. Find the parts, in any stack

Do not assume a framework from memory. Find each kind of part by its signals, then confirm
by opening one example of each.

| Part | Where to look | Signals |
|---|---|---|
| **Entry points** | Process starts | `main` / `bin` in the manifest, `cmd/*/main.go`, `src/main.rs`, `__main__.py`, `manage.py`, `Procfile`, a `Dockerfile` `CMD`, serverless or platform config. |
| **Routes / RPC** | Where requests land | File-based routers (`app/**/route.ts`, `pages/api/`, `+server.ts`, `server/api/`, `routes/`); decorators (`@app.get`, `@router.post`, `@Controller`, `@RestController`, `@GetMapping`); registries (`router.get(`, `config/routes.rb`, `urls.py`, `HandleFunc`, chi/gin/echo groups, a Phoenix router); RPC (`.proto`, tRPC routers, GraphQL schema and resolvers); MCP tool registrations; a CLI's command table. |
| **Surfaces** | What people see | Page and screen directories, layouts, SwiftUI `View`s, Android activities and composables, templates (`templates/`, `views/`). Group by area a person would name ("Board", "Settings"), not by component. |
| **Domain modules** | The logic between | `lib/`, `services/`, `domain/`, `core/`, `internal/`, `app/models` with behaviour, packages in a monorepo. A module is a unit someone would change as one piece. |
| **Data model** | What is stored | ORM schemas (Drizzle `schema.ts`, `schema.prisma`, TypeORM / Sequelize models, SQLAlchemy / Django `models.py`, ActiveRecord `app/models` with `db/schema.rb`, Ecto schemas, GORM structs, Diesel `schema.rs`, Core Data / SwiftData models); migration directories (`migrations/`, `drizzle/`, `alembic/`, `db/migrate/`, `prisma/migrations/`, `supabase/migrations/`); raw `.sql`. |
| **Jobs and webhooks** | Work nobody clicked | Cron config (`vercel.json` `crons`, `crontab`, Kubernetes `CronJob`, scheduled CI workflows, platform schedulers); queue workers (BullMQ, Sidekiq, Celery, RQ, Oban, Temporal, Inngest, trigger.dev); webhook handlers (routes named `webhook`, signature checks like `constructEvent`, `verifyWebhook`, `svix`, HMAC compares). |
| **Stores** | Non-table state | Redis / KV, blob and object storage (S3, R2, Vercel Blob, GCS), queues, search indexes, caches — from SDK imports, env names and `docker-compose` services. |
| **Outside services** | What it calls | Env examples (`.env.example`, `.env.sample`, config schemas) — names like `STRIPE_*`, `CLERK_*`, `RESEND_*`, `OPENAI_*`; SDK packages in the manifest; HTTP base URLs in config; `docker-compose` and infra-as-code. One node per service the code actually calls. |
| **Libraries worth showing** | The few that shape it | The dependency list, filtered hard (below). |

**Which libraries earn a node.** Usually two to five. Show a library when at least one is
true: most of the code is shaped by it (the web framework, the ORM); replacing it would be
a project in itself; or it carries a risk worth seeing (pinned to an old major, deprecated,
licence terms, a known bottleneck). Never utilities — validation, date, class-name, logging
or test libraries — however many files import them. Put a library in the band of the layer
it serves (an ORM in data, a UI framework in client) or in the outside band.

### 4. Choose the bands

Start from the default five — `client`, `routes`, `domain`, `data`, `external` — and change
them only when they do not fit: a CLI or library has no client; a mobile app might use
`screens`, `state`, `sync`, `storage`, `external`. 3 to 7 bands. They are hard to change
later, so decide now.

### 5. Choose the nodes: top level versus children

The test for a **top-level node**: would a new person need to know this part exists to
understand how the system works or to plan a change? If yes, it is top-level. A
**child** is a part of a top-level node that a change would target on its own — one table
inside "Database", one screen inside "Settings", one tool family inside "MCP endpoint".

- Make a parent only when it has at least two children worth naming. Never nest to fit a
  limit by hiding things nobody will open.
- One node per outside service called and per store used.
- Tables: with about six or fewer that matter, make each a top-level `table` node in the
  data band. With more, make a `database` parent that claims the schema and migrations,
  and the important tables its children (up to 12); name the rest in its description.
- A good first map has **15 to 30 top-level nodes**. The hard limits are 12 top-level per
  band; 40 top-level overall, not counting `library` and `service` nodes, which have their
  own limit of 20; 12 children per parent.
- **Staying within the limits** — in this order: group siblings into one node with a
  broader glob; move the detail into the description; make a parent with children. Never
  stay within a limit by leaving files unclaimed.
- `order`: 10, 20, 30… in reading order within each band — the entry point or most-used
  part first.
- `id`: short, kebab-case, named for what the part *is* (`billing`, `items-table`,
  `stripe-webhook`), not for a file. Ids are permanent.

### 6. Claim the files

- **Claim by directory** (`api/jobs/`, `app/settings/`) where the directory is the part;
  list single files only for singletons. Directory globs keep claiming new files, so the
  map drifts less.
- **Tests go with the code they test** when they sit beside it. A separate end-to-end suite
  either joins the node it mostly exercises or is ignored — decide once, say which in the
  report.
- **Ignore what is not architecture**: prose (`**/*.md`, `docs/**`), lockfiles, generated
  output, vendored code, static assets, editor and CI config, `.env.example`, repo tooling
  config. Config that changes behaviour belongs to its node instead (a crons file to the
  job, a migration config to the database).
- **Target: zero unclaimed.** A file that fits nowhere means a missing node or a file that
  should be ignored. Never make a "misc" or "other" node.
- A file claimed by two nodes is reported as info. Fine for a genuinely shared file;
  otherwise give it to one.

### 7. Draw the edges

- Edges come from imports and calls you read, stored on the node that depends.
- `how`: `calls` (invokes its functions, endpoints or SDK), `reads` / `writes` (data in a
  table or store — both edges if both), `renders` (a surface shows another surface),
  `emits` (publishes an event, enqueues a job, sends a webhook), `imports` (built on a
  library).
- Point at the most specific node that is true: `items-table`, not `database`. The viewer
  rolls it up while the parent is closed.
- Leave out edges everything has (every node logs; every route uses the auth helper — show
  that once, on the node where it matters). Use `note` for the one thing worth knowing
  about an edge ("through queries only").

### 8. Write for someone who does not read code

The reader may be a founder, a designer or an operator. Write every `summary`,
`description` and `risk` so they can follow it.

- **`summary`** (≤ 80 characters): what the part does for people or for the system. No
  file names; no framework names unless the node *is* the library.
  - Good: "Takes card payments and keeps each account's plan in step."
  - Bad: "Stripe SDK wrapper + webhook utils (lib/billing.ts)."
- **`description`** (one to four sentences): what it is for, and what someone should know
  before changing it — the rule that is not obvious, the source of truth, the limit. Code
  names in backticks, sparingly.
- **`risks`** — only with evidence you found, each saying **what would go wrong** in plain
  words.
  - `high`: breaking it hurts people, money or data, or breaks a contract others depend on
    (public API or webhook shapes, MCP tool responses, auth and tenancy checks, payments,
    migrations that run on deploy).
  - `watch`: a bottleneck or fragile spot — unbounded or per-row queries, rate limits of an
    outside service, a hand-kept copy of someone else's data, missing idempotency, a
    `TODO` / `FIXME` with real substance, a file every change touches.
  - `info`: a restriction worth knowing (runs only in production, a 30-second limit).
  - Never generic ("could have bugs", "needs tests"). An empty `risks` is better than an
    invented one.

### 9. Pick the flows (3 to 8)

The walks a new person most needs, in roughly this order: signing in; the main thing the
product exists for (its main write path); the main background job; anything money touches;
anything that arrives from outside (a webhook).

Trace each one in the code: start at the entry point and follow the calls. Every step must
cross an edge in `uses`, in either direction. If a real step has no edge, the map is missing
that edge — add it. `label` says what happens in plain words ("check the free-plan limit",
not "validateQuota()"); `carries` says what data moves.

### 10. Write, check, read it back

1. Write every file exactly as `references/format.md` lays it out: the value serialised
   with `JSON.stringify(value, null, 2)` plus a trailing newline, keys in the documented
   order, so every path, edge, risk and step sits on its own line.
2. Run the check. Fix and re-run until it exits `0`. If a size limit bites, regroup (step
   5) — do not delete coverage.
3. Read it back as a newcomer: just `map.json` and the top-level summaries. Do they tell
   the story of the system? Are its riskiest places marked? Would you know where a "change
   how billing works" feature lands?
4. Commit: `git add .logbook/map && git commit -m "map: first map of <repo>"`. Push or open
   a pull request only when the user asks.
5. Report: bands; node count (top-level and children); the flows; the high risks; coverage;
   what you chose to ignore and why; anything you were unsure of.

### Larger repos: readers fan out, one writer

Above about 400 files after ignores, or more than about five distinct areas (apps or
packages in a monorepo, top-level directories with separate purposes), split the reading.

**You are the DIRECTOR and the single writer** — workers read and return structured
proposals; only you write files under `.logbook/map/`. Two agents writing node files is how
ids collide and edges point at nothing.

Route each role to the cheapest model that fits (the Agent tool's `model:` option). The
tiers are **relative capability**, not product names — map them onto whatever model classes
your harness exposes, and collapse tiers if it exposes only one.

| Role | Model class | Work |
|---|---|---|
| **Surveyor** | a fast, cheap model — mechanical retrieval, no judgement | The inventory: file counts by directory, manifests and dependency lists, env names from env examples, route and migration listings, cron and queue config. Returns lists, no opinions. Often one worker, or done inline. |
| **Area reader** | a mid-tier coding model — reads code, confirms claims | One area per worker (an app, a package, a top-level directory, a domain). Reads the code and returns proposed nodes (title, kind, band, paths, summary, description), edges with the `file:line` that shows each, risks with evidence, and flow fragments that cross the area's edge. Read-only. |
| **Director** | you, the orchestrator | Bands; the final node set and every id; the size limits; edges across areas; the flows; writing every file; the check. |

Give each area reader the band ids, the kind and `how` lists, its area's globs, and the
rules from steps 5 to 8 above (paste them — the worker has not read this skill). Ask it to
describe edges that leave its area in words ("writes the `users` table", "calls the Stripe
SDK"); you resolve them to ids. Worker ids are proposals; you choose the final ones.
Dispatch the readers as parallel `Agent` calls in a single message, then write after they
have all returned.

## `refresh`

`refresh` makes the map true again with the smallest diff that does it. It runs in two
places, and the difference is only where you work and what counts as "changed":

- **On a feature branch, as the last step of a build.** Work in the branch. The changes are
  this branch's: `git diff --name-status -M $(git merge-base origin/<base> HEAD)` plus
  anything uncommitted (`git status --porcelain`). The map update goes in the same pull
  request as the code.
- **As a catch-up on the base branch.** Step 0 applies: a new worktree on a new branch from
  `origin/<base>`. The changes are everything since the map last changed:
  `git diff --name-status -M $(git log -1 --format=%H -- .logbook/map)..HEAD`. It ends in
  one commit on that branch; push and open a pull request targeting the base branch when
  the caller asked for one (Flight Deck's Catch up does), otherwise report the branch.

`-M` reports renames as `R<score> old new` — use them; most dead paths are renames.

### 1. Run the check

`--json`, so you have every finding with its file, node and pattern.

### 2. Fix errors first

They are mechanical: the check names the file and key. A broken file is fixed, not
deleted.

### 3. Fix drift

- **Dead path.** Renamed → point the glob at the new location. Deleted → remove the
  pattern. If the node now claims nothing and is not a `library` or `service`, the part is
  gone: delete its file, remove every edge to it, re-parent or delete its children, and
  rewrite any flow that walked through it. Name each retired id in the report.
- **Unclaimed file.** Part of an existing node → widen that node's `paths` (a directory
  glob rather than one more file). A genuinely new part → a new node, written by `init`'s
  rules (steps 5 to 8), at an unused `order`. Not architecture → `ignore`, sparingly:
  `ignore` is not a way to silence drift.
- **Unmatched flow step.** The code shows the hop → add the missing edge. It no longer
  happens → fix the flow.

### 4. Update what the check cannot see

The check only knows files and ids. For every changed file, open its node or nodes and the
diff, and ask:

- a dependency added or removed → edges;
- behaviour changed → `description` (and `summary` only if what the part is *for* changed);
- a new contract, limit or bottleneck → a risk; a risk fixed → remove or lower it;
- a hop added or removed on a flow's path → that flow's steps, labels and `carries`;
- a new outside service (new env name, new SDK) → a `service` node; a new table or
  migration → a table node or child.

`history_for_files` on a node's paths, when available, shows why it is the way it is.

### 5. Keep it stable

- **Ids and `order` values stay as they are.** A new node takes an unused value in the gap
  where it belongs. Respace a band only when no gap is left, and only that band.
- **Titles may change; ids do not.** Change an id only when the node now means something
  else — and then it is a new node and the old one is retired.
- **Touch only files that need a change**, and keep their key order and layout
  (`JSON.stringify(value, null, 2)` plus a trailing newline). A refresh diff should read
  as a list of real changes, not a reformat.
- A refresh that would push a band past 12 top-level nodes groups siblings under a parent;
  it never drops coverage.

### 6. Check again and commit

Re-run the check until it exits `0`. If something cannot honestly be resolved (a file mid-
move on another branch), leave it, and say so. Commit only the map:
`git add .logbook/map && git commit -m "map: <what changed>"`. Report nodes added, changed
and retired; edges and risks that changed; flows touched; drift fixed; coverage before and
after.

## Guardrails

- **Map only.** This skill never edits source code, tests or config outside
  `.logbook/map/` (except adding a line to `ignore` inside it).
- **Read before you write.** Every node, edge and risk comes from code you opened. A missing
  edge is better than an invented one.
- **Never commit the map straight to the base branch.** It changes there through review.
- **Single writer.** Workers return proposals; only the director writes map files.
- **No silencing.** No catch-all node, no broad `ignore` glob (`**`, `src/**`) to make the
  check pass.
- **Stable by default.** Ids, `order` values and formatting change only when they must.

## Related skills

`logbook:explore` (the map's edges are a starting point for a blast-radius search, never a
substitute for one), `logbook:build` (builds the change the map describes), `logbook:plan`
(batching), `logbook:add` (filing work you notice while mapping — a missing auth check, an
unbounded query — instead of only writing it down as a risk).
