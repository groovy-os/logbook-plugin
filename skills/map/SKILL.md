---
name: map
description: Draws and maintains the repo's architecture map in `.logbook/map/` — screens, routes, modules, jobs, tables, stores, libraries and outside services as nodes in bands, the edges between them, and the few flows a newcomer most needs — and checks it against the code. `init` writes the first map, `refresh` reconciles an existing map with the code and fixes drift, `check` runs the deterministic check and reports, `flow` adds one flow to an existing map. Use when the user says "map this repo", "draw the architecture", "make a map", "refresh the map", "the map is stale", "update the map", "check the map", or runs /logbook:map. A repo without `.logbook/map/` is left alone unless someone asks for `init`.
argument-hint: "init | refresh | check [--ref <ref>] | flow [the flow in your words]"
---

# Mapping a codebase

People are further from their code than they used to be: agents write most of it, and
nobody reads all of it anymore. They still need to know what the parts are, where data is
stored, which outside services it leans on, and where it is fragile. The map is that
picture, kept **in the repo** as small JSON files under `.logbook/map/`, so it is branched,
reviewed and merged with the code it describes. A viewer (Flight Deck's Map tab) draws it;
this skill writes it and keeps it true.

A map that lies is worse than none. That is why the map ships with a **check** — a
deterministic script, no model involved — and why every node, edge and risk you write must
come from code someone actually opened: you, or a worker who cites the `file:line`.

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
  is not. It reads only the connection's board: if the repo's board is another one (see
  `../_shared/board.md`, from this skill's directory), skip it.

## Which sub-command

| Invocation | Does | Writes |
|---|---|---|
| `/logbook:map init` | Reads the repo and writes the first map. | `.logbook/map/` |
| `/logbook:map refresh` | Reconciles the map with the code: fixes drift, updates what changed. | Changed map files only |
| `/logbook:map check [--ref <ref>]` | Runs the check and reports. | Nothing |
| `/logbook:map flow [description]` | Adds one flow to an existing map, tracing it through the code. | One flow file, plus any edge or node the walk needs |
| `/logbook:map` | `check` when a map exists (then offers `refresh` if it found anything); otherwise explains the map and offers `init`. Never runs `init` unasked. | Nothing |

## Step 0 — Where you are (before `init`, `refresh` or `flow`)

- **Repo root and worktree.** `pwd && git rev-parse --show-toplevel`. If you are in a git
  worktree, every path you write starts with that root — never edit another checkout
  (the same guard `logbook:build` follows).
- **Base branch.** `git symbolic-ref --short refs/remotes/origin/HEAD | sed 's|^origin/||'`.
  If `origin/HEAD` is not set (common in worktrees and fresh clones), ask the remote:
  `git ls-remote --symref origin HEAD` prints `ref: refs/heads/<default>	HEAD`. Only if
  that fails, the plugin's `baseBranch` setting (default `main`). Say which you used.
- **This repo's name.** `git remote get-url origin`, reduced to `owner/name`
  (`https://github.com/acme/pantry.git` → `acme/pantry`). `init` always writes it as
  `repo` in `map.json`.
- **Commit convention.** Read `git log -20 --format=%s` and the repo's `CLAUDE.md` /
  `AGENTS.md` / `CONTRIBUTING`. Map commits follow that convention
  (`docs(map): …` in a conventional-commits repo); `map: …` is the default only when the
  repo has none.
- **The map on the base branch changes only through review.** If you are on the base
  branch, do not commit the map there. Work in a new worktree on a new branch cut from the
  remote tip. The branch is `map/init-<yyyy-mm-dd>`, `map/refresh-<yyyy-mm-dd>` or
  `map/flow-<flow id>` (for `flow`, settle the flow's kebab-case id first, as `flow` step
  4 describes it), and the folder is named after the branch, so two map actions never
  share one:

  ```bash
  git fetch origin <base>
  git worktree add --no-track -b map/refresh-2026-12-03 ../<repo>-map-refresh-2026-12-03 origin/<base>
  ```

  If that branch already exists here or on the remote, or the folder exists (a second map
  action of the same kind on the same day, a flow id used before:
  `git rev-parse --verify --quiet refs/heads/<branch>`,
  `git ls-remote --heads origin <branch>`, `ls -d ../<folder>`), add `-2`, `-3`, … to both
  the branch and the folder until none of them exists. Never reuse, reset or remove a
  worktree or branch that is already there. Then work in the new folder: every path you
  write starts there.

  `--no-track` matters: without it the new branch tracks `origin/<base>`, and a bare
  `git push` from it aims at the base branch. Push with an explicit
  `git push -u origin map/<…>` when the time comes. On a feature branch, work where you
  are.
- **Nothing else staged.** A map commit carries the map and nothing else, and the person's
  staged work is theirs to commit. Check the index, from the repo root:

  ```bash
  git diff --cached --name-only -- . ':(exclude).logbook/map'
  ```

  If it lists anything, stop before writing a file: name the staged paths and ask the
  person to commit or unstage them (`git restore --staged <path>`), then carry on. Never
  unstage, stash or commit them yourself. A new worktree starts with an empty index, so
  this matters on a feature branch. Run the same check again right before each commit:
  the index may change while you work.
- **Commit only the map**, always as one chained command with the path after `--`. First
  see whether the map changed at all:

  ```bash
  git status --porcelain --untracked-files=all --ignored -- .logbook/map
  ```

  The two flags matter: without them, map files git ignores (`.logbook/` in `.gitignore`)
  or hides (`status.showUntrackedFiles=no`) print nothing, and new files would be skipped
  as "up to date". With them, ignored files show as `!!`, so the add below runs and git
  refuses, which stops the action as it should. Empty means the map is already true (a `refresh` that found nothing to fix): there is
  nothing to commit, so skip the commit and report "the map was already up to date". This
  matters because on a branch with other changes `git commit -- .logbook/map` with an
  unchanged map says "no changes added to commit" and exits 1, which is not a failure.
  Otherwise:

  ```bash
  git add .logbook/map && git commit -m "<message>" -- .logbook/map
  ```

  The `-- .logbook/map` makes the commit take only the map (new, changed and deleted
  files under it), whatever else is in the index. A plain `git commit` takes everything
  staged. The `&&` matters: when `git add` refuses — `.logbook/` is in `.gitignore`, say —
  it can still stage some files, and a commit run anyway would take half a map. Every
  commit this skill makes is written this way. If `git add` or `git commit` refuses (an
  ignored path, a merge or rebase in progress), stop and say so; do not work around it
  with `git add -f` unless the person asks.

## `check`

1. Run the check. For a ref, fetch first: `git fetch origin <base>`, then
   `--ref origin/<base>`. Use `--json` when you will act on the result. When the map
   points at other repos (`service` nodes with `repo`) and the user has given you their
   checkouts, add `--with <path>` for each; those maps are read from their working trees.
2. Report in a few lines: the result (clean / drift / errors), coverage, and the findings —
   errors as the check words them; unclaimed files grouped by directory when there are
   many; dead paths with their node; unmatched flow steps with their flow. Info only when it
   points at something real.
3. Do not fix anything. If there is drift or an error, offer `refresh`.
4. Exit `3` means the check could not run: say why (not a git repo, unknown ref).

## `flow`

Adds one flow to a map that already exists (Flight Deck's **New flow** asks for this, with
the person's description and, sometimes, the node it starts at). No map → say so and offer
`init`; never write a lone flow into a repo without one. Step 0 applies.

1. **Know the flow.** Use the description you were given; if there is none, ask for it in
   one question. Read `references/format.md` for the flow format and `map.json` plus the
   nodes the walk is likely to cross.
2. **Trace it in the code**, as `init` step 9 says: start at the entry point (the given
   node, when there is one) and follow each call, read and write in order. Every step
   crosses an edge in `uses`; each step starts where the flow already is, or is marked
   `"meanwhile": true`.
3. **Mend the map, not the walk.** A real hop with no edge (or no node) is a gap in the
   map: add the edge, or the node by `init`'s rules (steps 5 to 8, an unused `order`). Never
   leave a step unmatched or skip a hop to fit the map as it is.
4. **Write** `.logbook/map/flows/<id>.json` with a kebab-case id no other flow uses, a
   title a newcomer would recognise, the actor and the steps, through a small script as in
   `init` step 10. The format suggests 3 to 8 flows; when this one makes more than 8, still
   write it (the person asked for it) and say which existing flow looks least needed.
5. **Check and commit.** Re-run the check until it exits `0`, or every remaining finding
   predates this change and you say so. Commit only the map, on its own, as Step 0 says:
   the index check, then
   `git add .logbook/map && git commit -m "map: flow <title>" -- .logbook/map`, with the
   message in the repo's convention and naming the flow. Report the steps, any edge or node
   you added, and the check's result.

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
`docs/` overview. They often name the parts outright. Then decide: read it yourself, or fan
out (see **Larger repos** below). Fan out when **either** threshold is met — more than 400
files after ignores, **or** more than five distinct areas. One is enough.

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
| **Outside clients** | What calls it | Routes whose only callers live elsewhere: an API for a native or desktop app, a runner or agent that polls for work, another service, a CLI. Look for token or API-key auth that is not the browser session, CORS rules, versioned paths, and docs or comments naming the caller. |
| **Run-time data** | Files the code loads | Prompt bundles, catalogs, reference tables, markdown or YAML read with `open()`, `readFileSync`, `importlib.resources`, `fs.readdir`, bundler `?raw` imports. These are `data` nodes, not prose to ignore. |
| **Libraries worth showing** | The few that shape it | The dependency list, filtered hard (below). |

**Python services** hide their shape in a few places worth checking first: entry points in
`pyproject.toml` (`[project.scripts]`, `[tool.poetry.scripts]`) and the ASGI/WSGI app
object; routers spread across files and joined with `include_router` or blueprints;
**import-time checks** — module-level code that reads env vars, loads models or raises,
so a missing setting stops the whole service at boot (a risk worth writing down); and
Pydantic models, which are usually the real request and response contract.

**Which libraries earn a node.** Usually two to five. Show a library when at least one is
true: most of the code is shaped by it (the web framework, the ORM); replacing it would be
a project in itself; or it carries a risk worth seeing (pinned to an old major, deprecated,
licence terms, a known bottleneck). Never utilities — validation, date, class-name, logging
or test libraries — however many files import them. Put a library in the band of the layer
it serves (an ORM in data, a UI framework in client) or in the outside band.

### 4. Choose the bands and the areas

Start from the default five — `client`, `routes`, `domain`, `data`, `external` — and change
them only when they do not fit: a CLI or library has no client; a mobile app might use
`screens`, `state`, `sync`, `storage`, `external`. 3 to 7 bands. They are hard to change
later, so decide now.

A **service with no client** (an API, a worker, a model service) fits a headless set:
`entry` (routes, CLI commands, queue consumers — where work arrives), `logic` (what it
does), `plumbing` (clients, config, auth, queues, the code that holds it together),
`data` (tables, stores, run-time data files) and `outside` (services and libraries).
**Scripts and tooling**: a script that operates the running system (a backfill, a
migration, an admin command) belongs to the node it acts on. Developer tooling — eval
harnesses, codegen, local helpers — gets a `tooling` band at the right when it is a real
part of how the team works, and is ignored when it is only repo upkeep.

Then the **areas** — `map.json`'s `features`. Bands cut the system by layer; areas cut it
the way people talk about the product, and the viewer's Areas view draws each one as a
region. **Every top-level node gets an area** (`feature`); a child inherits its parent's
unless it sets its own.

- **7 to 12 areas**, named the way people on the team talk about the product — "Billing",
  "Sign-in and teams", "Autopilot", "The board" — not after directories or layers. Listen
  for the words in the repo's guides, docs and log titles.
- **One shared area** ("Platform") for the hubs and framework pieces every area leans on:
  the data layer, auth plumbing, the framework, the database parent. Do not let it become
  a dumping ground: a node that clearly serves one area goes in that area.
- **Check the balance** once the nodes are chosen (step 5). An area with no top-level node
  of its own, or one area holding more than about a third of all top-level nodes, means
  the node level is off: merge the empty area into its neighbour or promote one of its
  children; split the crowded area's nodes into finer parts, or the area into two. As a
  rule of thumb each area has 2 to 8 top-level nodes.
- **Order matters**: the order of `features` is the order regions are drawn in. Put first
  the areas a newcomer should meet first — usually the thing the product exists for — and
  the shared area last.

### 5. Choose the nodes: top level versus children

The test for a **top-level node**: would a new person need to know this part exists to
understand how the system works or to plan a change? If yes, it is top-level. A
**child** is a part of a top-level node that a change would target on its own — one table
inside "Database", one screen inside "Settings", one tool family inside "MCP endpoint".

- Make a parent only when it has at least two children worth naming. Never nest to fit a
  limit by hiding things nobody will open.
- **A child sits in its parent's band** — the check rejects anything else. A part that
  spans bands (screens, routes, an engine and tables for one product feature) is not one
  parent with children scattered across bands: it is several top-level nodes, one per
  band, sharing a `feature` (below).
- One node per outside service called and per store used.
- **Outside clients get a node too.** A native app, a runner, another service or a CLI
  that calls the app's routes is a `service` node (usually in the outside band) with
  `uses` edges to the routes it calls, so a flow can start from it instead of from
  nowhere.
- Tables: with about six or fewer that matter, make each a top-level `table` node in the
  data band. With more, make a `database` parent that claims the schema and migrations,
  and the important tables its children (up to 12); name the rest in its description.
  One child may stand for a group of closely related tables (`board_columns` and
  `board_labels` as "Board config"); name every table it covers in its description.
- **`feature`** (the area, step 4) on every top-level node. An outside service goes in the
  area that uses it (Stripe in Billing); one used everywhere goes in the shared area. A
  child sets its own `feature` only when it belongs elsewhere than its parent (a table
  under "Database" that is Billing's).
- **`shared: true`** for a hub that many areas depend on — sign-in and tenancy, the data
  layer everything queries through, the framework. The viewer stops drawing every edge to
  it and shows a chip instead. A useful test: it is used from four or more other areas.
  Not for something important to one area; and a node is not shared just because it is
  big.
- **`contract: true`**: when callers outside the repo depend on the node's exact shape —
  a public API, MCP tool replies, an API a native app or runner calls, webhooks the app
  sends to others. Not for routes only this repo's own screens call: those change with
  their callers in one pull request. Set it from evidence (a second repo, a versioned
  path, a non-session token, a published schema) and still write the `high` risk that
  says what breaks.
- A good first map has **15 to 30 top-level nodes**, plus its libraries and services. The
  hard limits are 12 top-level per band; 60 top-level overall, not counting `library` and
  `service` nodes, which have their own limit of 20; 12 children per parent.
- **Staying within the limits** — in this order: group siblings into one node with a
  broader glob; move the detail into the description; make a parent with children. Never
  stay within a limit by leaving files unclaimed.
- `order`: 10, 20, 30… in reading order within each band — the entry point or most-used
  part first.
- `id`: short, kebab-case, named for what the part *is* (`billing`, `items-table`,
  `stripe-webhook`), not for a file. Ids are permanent.

**Products made of several repos.** Map each repo on its own, in its own repo; never copy
another repo's nodes into this map.

- Set `repo` in `map.json` to this repo's `owner/name` (from `git remote get-url origin`).
- The other repo is one `service` node here, with `repo` set to its `owner/name`, and edges
  to it from the nodes that call it (over HTTP, a queue, an event feed).
- Put `at` on those edges — the id of the node in the other repo's map where the call lands
  — only when that map exists and you can read it. The user gives you a sibling checkout
  path (`../brain`); read it **at its remote default branch**, never from its working
  tree, which may be on someone's feature branch or weeks stale:
  `git -C ../brain fetch origin`, find its default branch as in Step 0, then
  `git -C ../brain show origin/<default>:.logbook/map/nodes/<id>.json` (and `ls-tree` to
  list them). Take the ids from there. One node may land in several places: one edge per
  landing, each with its own `at`. An outside client's own edges (the service node's
  `uses`, pointing at routes here) may carry `at` too: there it names where the call
  comes from in the client's repo.
- Then run the check with `--with <that path>` to confirm every `at` resolves, and read its
  `one-sided-link` findings: the same call should be drawn in both maps. `--with` reads the
  sibling's working tree, so run it only when that checkout is on its default branch and
  up to date (`git -C ../brain status -sb`). Otherwise leave `at` off; never guess an id in
  a map you have not read.
- Set `repo` only on a service that is another repo of the same product (your own runner,
  your own backend), and only with a name you verified (a remote, a README, a package
  name). Stripe is a service with no `repo`.

### 6. Claim the files

- **Claim by directory** (`api/jobs/`, `app/settings/`) where the directory is the part;
  list single files only for singletons. Directory globs keep claiming new files, so the
  map drifts less.
- **Tests go with the code they test** when they sit beside it. A separate end-to-end suite
  either joins the node it mostly exercises or is ignored — decide once, say which in the
  report.
- **A mirrored test tree** (`tests/` repeating the layout of `src/`): **ignore it** when
  tests are excluded from what ships and the tree mirrors the source, so the source node
  already says where each test belongs. Otherwise **claim it per subfolder** on the node it
  tests (`tests/billing/` on `billing`). Never claim the whole tree on one node.
- **Markdown is not always prose.** Do not ignore `**/*.md` blindly: prompts, playbooks and
  guides are often read by the code at run time. Search for loads first (`grep -rn "\.md"`
  in the source, plus the loaders in step 3's run-time data row). Markdown that code reads
  is a `data` node; prose is ignored **by location** (`docs/**`, `README.md`,
  `CHANGELOG.md`, `**/README.md`).
- **Ignore what is not architecture**: prose (by location, above), lockfiles, build
  output, vendored code, static assets, editor and CI config, `.env.example`, repo tooling
  config.
- **Generated files that are committed and ship belong to the node that generates them**
  (a generated API client, a migration journal the app reads at runtime, generated
  content a page renders). Only output that is not committed, or committed but never
  shipped or read (a snapshot only the generator uses), goes in `ignore`.
- **Deploy and runtime config and package manifests** (`vercel.json`, `Dockerfile`,
  compose files, `Procfile`, `package.json`, `pyproject.toml`) get a stated home. Claim
  each on the node whose behaviour it controls when one clearly exists: a cron schedule
  belongs to the scheduled-jobs node, a build step that runs migrations to the database
  node, a proxy or middleware config to the routes it guards. Otherwise list it in
  `ignore`. A file that controls several nodes may be claimed by each — that is a
  multi-claim, reported as info, not an error. Say in the report where each one went.
- **Target: zero unclaimed.** A file that fits nowhere means a missing node or a file that
  should be ignored. Never make a "misc" or "other" node.
- A file claimed by two nodes is reported as info. Fine for a genuinely shared file;
  otherwise give it to one.

### 7. Draw the edges

- Edges come from imports and calls seen in code (by you, or cited by a worker), stored on
  the node that depends.
- `how`: `calls` (invokes its functions, endpoints or SDK), `reads` / `writes` /
  `reads-writes` (data in a table or store), `renders` (a surface shows another surface),
  `emits` (publishes an event, enqueues a job, sends a webhook), `imports` (built on a
  library). A node that both reads and writes the same table gets **one** `reads-writes`
  edge, never a `reads` and a `writes` pair.
- **`contract: true` on an edge** when this node depends on the exact shape of what it
  points at — it parses a third-party payload, keeps a recorded copy of another
  service's catalog, or pins a bundle. It is the mirror of the node `contract` (others
  depend on our shape). Both can be true on the same pair.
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
  words, each with an `id`: a short kebab-case slug of what it is about
  (`paid-but-free`, `unbounded-inbox-read`), unique within the node and never reused for a
  different risk there. Backlog items refer to risks by `node/id`. Grade tightly — a map
  where everything is high marks nothing (the check flags more than a quarter `high`):
  - `high`: only for **data loss or data exposed across tenants, money lost, an outage,
    or a silent failure of something people rely on** — and only when it is a live
    possibility in the code today, not "would be bad if someone broke it". A public
    contract is not high by itself: mark the node `contract: true` and grade the risk by
    what breaking it would cost.
  - `watch`: a bottleneck or fragile spot — unbounded or per-row queries, rate limits of an
    outside service, a hand-kept copy of someone else's data, missing idempotency, a
    `TODO` / `FIXME` with real substance, a file every change touches.
  - `info`: a restriction worth knowing (runs only in production, a 30-second limit).
  - Never generic ("could have bugs", "needs tests"). An empty `risks` is better than an
    invented one.

  Give every risk you write a `kind`, after `level`: what it is about, so a viewer can sort
  them (`references/format.md`, **Risks**, says each in full). Kind is separate from level:
  grade the level by what would go wrong, then pick the kind by what it is about.
  - `security`: someone could reach or change what they should not — data across tenants
    or public, a missing permission check, a secret within reach, outside input trusted
    unchecked. When someone could reach what they should not, it is `security` even if
    another kind also fits.
  - `data`: stored data lost, corrupted, duplicated, or out of step with its source.
  - `failure`: an outage, or something that fails or stops silently.
  - `performance`: slow or costly as use grows.
  - `upkeep`: fragile to change — a shape others depend on, a hand-kept copy, a pinned
    version, a file every change touches, a restriction.

### 9. Pick the flows (3 to 8)

The walks a new person most needs, in roughly this order: signing in; the main thing the
product exists for (its main write path); the main background job; anything money touches;
anything that arrives from outside (a webhook).

Trace each one in the code: start at the entry point and follow the calls. Every step must
cross an edge in `uses`, in either direction. If a real step has no edge, the map is missing
that edge — add it. `label` says what happens in plain words ("check the free-plan limit",
not "validateQuota()"); `carries` says what data moves.

The viewer plays a flow as a token moving from step to step, so **each step should start
where the flow already is**: where the last step ended, or at a node it passed earlier (a
caller making its next call). Most jumps are careless: a step written from the far end of
its edge, or a hop left out between two steps — fix those. When the walk really does start somewhere new — the runner picks the work up later,
the person comes back for a second action, an outside system calls in — mark that step
`"meanwhile": true`. The check reports an unmarked jump as info (`flow-jump`).

### 10. Write, check, read it back

1. **Write the files from a small script, not by hand.** Build each manifest, node and
   flow as a value with its keys in the documented order (`references/format.md`, "Key
   order"), and let the script serialise it, so layout and order are exact every time:

   ```js
   // <scratch dir>/write-map.mjs — run from the repo root: node <scratch dir>/write-map.mjs
   import { mkdirSync, writeFileSync } from "node:fs";
   const root = ".logbook/map";
   const write = (rel, value) => writeFileSync(`${root}/${rel}`, JSON.stringify(value, null, 2) + "\n");
   mkdirSync(`${root}/nodes`, { recursive: true });
   mkdirSync(`${root}/flows`, { recursive: true });
   const nodes = [/* { id, title, kind, band, parent, order, summary, … } in key order */];
   const flows = [/* { id, title, actor, steps } */];
   write("map.json", { version: 1, title: "pantry", bands: [/* … */], ignore: [/* … */] });
   for (const n of nodes) write(`nodes/${n.id}.json`, n);
   for (const f of flows) write(`flows/${f.id}.json`, f);
   ```

   Keep the script outside the repo (your scratch directory), so it is never committed and
   the check never reports it as unclaimed.
2. Run the check. Fix and re-run until it exits `0`. If a size limit bites, regroup (step
   5) — do not delete coverage.
3. Read it back as a newcomer: just `map.json` and the top-level summaries. Do they tell
   the story of the system? Are its riskiest places marked? Would you know where a "change
   how billing works" feature lands?
4. Commit only the map, as Step 0 says: the index check, then
   `git add .logbook/map && git commit -m "<message>" -- .logbook/map`, with the message in
   the repo's convention, e.g. `map: first map of <repo>` or
   `docs(map): first architecture map of <repo>`. Push or open a pull request only when the
   user asks.
5. Report: bands; areas, in order, and which nodes you marked `shared`; node count (top-level and children); the flows; the high risks; the security risks; coverage;
   what you chose to ignore and why; anything you were unsure of.

### Larger repos: readers fan out, one writer

Split the reading when **either** threshold is met: more than 400 files after ignores,
**or** more than five distinct areas (apps or packages in a monorepo, top-level
directories with separate purposes). Meeting one is enough; you do not need both.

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
| **Director** | you, the orchestrator | Bands; the final node set and every id; the size limits; edges across areas; the flows; verifying the evidence below; writing every file; the check. |

Ask each area reader to describe edges that leave its area in words ("writes the `users`
table", "calls the Stripe SDK"); you resolve them to ids. Worker ids are proposals; you
choose the final ones. Dispatch the readers as parallel `Agent` calls in a single message,
then write after they have all returned.

**The area reader's brief.** The worker has not read this skill or the format, so give it
everything it needs in the prompt. Fill in the angle brackets and send the rest as it
stands:

```text
You are mapping one area of <repo> at <repo root> for an architecture map. Read only;
do not create, edit or delete any file. Return one structured report at the end.

YOUR AREA: <globs, e.g. app/api/**, lib/billing/>. Read IN FULL: entry points (routes,
handlers, commands, consumers), every place that writes data, auth and tenancy checks,
and every call to an outside system. For the rest, open enough to place each file and
list it. You may open files outside your area only to confirm an edge.

NODE BUDGET: the whole map has at most <N> top-level nodes; your share is about <n>.
Propose that many or fewer; fold smaller parts into children or descriptions.

ASK OF EVERY PART, and report what you find with file:line: which models or paid APIs it
calls and what drives the cost; timeouts and retries; queues, schedules and background
work; and silent failures — errors caught and dropped, fallbacks that hide a broken
dependency, work that stops without anyone being told.

THE MAP'S VOCABULARY
- Bands (columns, left to right): <band ids and titles>.
- Kinds: surface (screens, UI), route (HTTP or RPC entry points), module (domain
  logic), job (cron, queue worker, webhook handler), table, store (blob, cache, queue),
  data (committed files the code loads at run time: prompts, catalogs, reference
  tables), library (a dependency that shapes the code), service (an outside system, or
  an outside client that calls this app).
- Edge verbs (how): calls, reads, writes, reads-writes (one edge when a part both reads
  and writes the same table or store), renders, emits, imports.
- Risk levels: high ONLY for data loss or data exposed across tenants, money lost, an
  outage, or a silent failure of something people rely on; watch (a bottleneck or
  fragile spot that could become one of those); info (a restriction worth knowing).
  Propose levels; the director decides them.
- Risk kinds (what a risk is about; give one per risk): security (someone could reach or
  change what they should not: data across tenants or public, a missing permission check,
  a secret within reach, outside input trusted unchecked; this wins when it fits), data
  (stored data lost, corrupted, duplicated or out of step with its source), failure (an
  outage, or something that fails or stops silently), performance (slow or costly as use
  grows), upkeep (fragile to change: a shape others depend on, a hand-kept copy, a pinned
  version, a restriction). Propose kinds; the director decides them.

PROPOSE NODES. A node is a part a new person would need to know exists. A child is a
piece of one node that a change would target on its own; a child is always in its
parent's band. A part spanning bands is several nodes, one per band, that share a
feature name. For each node give: proposed id (kebab-case, named for what it is), title,
kind, band, parent (or none), area (one of: <area ids and titles>), contract (true only if
callers outside this repo depend on its exact shape; say who), paths, a one-line
summary of at most 80 characters in plain words with no file names, a description of
one to four sentences, and risks.

PATHS are globs relative to the repo root. `*` matches within one path segment; `**`
as a whole segment matches any number of segments, including none; a pattern ending in
`/` matches everything under that directory. No other syntax: ? [ ] { } ! are literal.
No leading `/`, no `.` or `..` segments. Prefer a directory (`lib/billing/`) to a list
of its files. Tests beside the code go with that code. Committed generated files that
ship go with the node that generates them. Deploy or runtime config and package
manifests go with the node whose behaviour they control, or are listed as ignore.

EVIDENCE. Every node, edge and risk comes with the file:line that shows it. No
evidence, no claim. Do not guess at edges you did not see in code.

EDGES that leave your area: describe the other end in words ("writes the users table",
"called by the desktop app with a bearer token"), with file:line.

FLOW FRAGMENTS: any request or job that enters or leaves your area, as an ordered list
of hops, each with file:line.

COVERAGE SELF-CHECK, last: run `git ls-files <your area globs>` and confirm every file
is claimed by one of your proposed nodes or listed as ignore with a reason. Report the
counts (files, claimed, ignored) and list any file you left unclaimed.
```

**Before writing, check the evidence yourself.** You do not need to have read every file,
but open the cited `file:line` for every `high` risk and for every edge a flow will walk —
including edges a worker proposed that you will use in a flow. Drop or correct anything
the code does not show. Spot-check a few other claims per worker; if one is wrong, re-check
that worker's report more widely.

**Re-grade every risk level yourself.** Workers see one area and grade up. Hold each
proposed risk to step 8's definitions: `high` only for data loss or cross-tenant
exposure, lost money, an outage, or a silent failure people rely on; everything fragile
but not there today is `watch`; restrictions are `info`. Expect to lower most proposed
`high`s. Decide each risk's `kind` the same way, by step 8's list: a worker that sees a
missing permission check may call it a failure; it is `security`.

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
  pattern. If the node now claims nothing and is not a `library` or `service`, look at its
  children before retiring it: a parent may leave its files to its children (the format
  allows it), so **a parent with a child that still claims a file is still a part** — keep
  it, with empty `paths` if need be, and reread its description. Only a node none of whose
  children claims a file is gone: delete its file, remove every edge to it, re-parent or
  delete its children, and rewrite any flow that walked through it. Name each retired id in
  the report.
- **Unclaimed file.** Part of an existing node → widen that node's `paths` (a directory
  glob rather than one more file). A genuinely new part → a new node, written by `init`'s
  rules (steps 5 to 8), at an unused `order`. Not architecture → `ignore`, sparingly:
  `ignore` is not a way to silence drift.
- **Unmatched flow step.** The code shows the hop → add the missing edge. It no longer
  happens → fix the flow.

### 4. Update what the check cannot see

The check only knows files and ids. For every changed file, open its node or nodes and the
diff, and ask:

- a dependency added or removed → edges (a node that now both reads and writes a table
  turns its `reads` or `writes` edge into one `reads-writes`);
- behaviour changed → `description` (and `summary` only if what the part is *for* changed);
- a new contract, limit or bottleneck → a risk with a new `id` and a `kind` (`init` step
  8); a risk fixed → remove or lower it (a reworded risk keeps its `id`; a removed one's
  `id` is not reused on that node);
- a hop added or removed on a flow's path → that flow's steps, labels and `carries`;
- a new outside service (new env name, new SDK), or a new outside client calling the
  routes → a `service` node; a new table or migration → a table node or child;
- outside callers now depend on a node's shape → `contract: true`; every new top-level node
  gets an area (`feature`); a node many areas now depend on → `shared: true`;
- an edge to another repo's service, when its map is checked out next to this one → `at`,
  confirmed with `--with`.

`history_for_files` on a node's paths, when available, shows why it is the way it is.

### 5. Keep it stable

- **Ids and `order` values stay as they are.** A new node takes an unused value in the gap
  where it belongs. Respace a band only when no gap is left, and only that band.
- **Titles may change; ids do not.** Change an id only when the node now means something
  else — and then it is a new node and the old one is retired.
- **A risk you are not otherwise changing keeps its wording, its level and its kind, or
  lack of one.** A risk you add, or one you reword or
  regrade because the code changed, gets a `kind` (keep one it already has unless it is now
  wrong). Never add a `kind` to, or change the `kind` of, a risk you are not otherwise
  changing: a risk without one was written before the key existed or by a person, and
  sorting old risks is not a refresh's job.
- **Touch only files that need a change**, and keep their key order and layout
  (`JSON.stringify(value, null, 2)` plus a trailing newline). Edit through a small script
  as in `init` step 10: parse the file, change the value, write it back with the same
  serialiser, and skip files whose value did not change. A refresh diff should read as a
  list of real changes, not a reformat.
- A refresh that would push a band past 12 top-level nodes groups siblings under a parent;
  it never drops coverage.

### 6. Check again and commit

Re-run the check until it exits `0`. If something cannot honestly be resolved (a file mid-
move on another branch), leave it, and say so. Commit only the map, as Step 0 says: the
index check, then `git add .logbook/map && git commit -m "<message>" -- .logbook/map`, with
the message in the repo's convention, e.g. `map: <what changed>` — or no commit at all when
`git status --porcelain --untracked-files=all --ignored -- .logbook/map` is empty (the map
was already up to date; say so). Report nodes added, changed
and retired; edges and risks that changed; flows touched; drift fixed; coverage before and
after.

## Guardrails

- **Map only.** This skill never edits source code, tests or config outside
  `.logbook/map/` (except adding a line to `ignore` inside it), and never commits anything
  but `.logbook/map/`: every commit ends `-- .logbook/map`, and staged work outside it stops
  the action (Step 0).
- **Read before you write.** Every node, edge and risk comes from code that was opened —
  by you, or by a worker who cites the `file:line`, with the spot-checks under **Larger
  repos**. A missing edge is better than an invented one.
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
