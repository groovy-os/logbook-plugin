# The map format (v1)

This is the whole format. Read it before writing or changing any file under `.logbook/map/`.
Nothing else defines it; if this file and a map disagree, the map is wrong.

A map is a picture of a codebase for people who no longer read all of it: the tables,
modules, routes, screens, libraries and outside services, and how data moves between
them. A viewer (Flight Deck's Map tab) draws it in columns called **bands**, with
**nodes** as cards and **edges** as lines between them, and plays **flows** as a token
moving from node to node. The map lives in the repo, so it is versioned, reviewed and
branched with the code it describes.

## Files

```
.logbook/map/
  map.json            the manifest: title, bands, features, ignore list
  nodes/<id>.json     one file per node
  flows/<id>.json     one file per flow
```

One file per node is deliberate: parallel pull requests each touch their own node files,
so they rarely conflict. Only `.json` files directly inside `nodes/` and `flows/` count.

**Formatting.** Every map file is exactly `JSON.stringify(value, null, 2)` plus a
trailing newline, UTF-8, with keys in the order shown below. That puts every array
element on its own line — each band, path, ignore glob, edge, risk and step — and each
key of an object element on its own line too. Never put an array or object on one line,
however short. This is what lets two pull requests that add different paths, edges or
risks to the same node merge without a conflict. The check does not enforce layout, but
write it this way every time — build the value in a small script and let the script
serialise it, rather than typing JSON by hand — and never reformat a file you are not
otherwise changing.

**Every key shown is required**, including `parent: null` and empty arrays, unless it is
marked optional. The optional keys are `features` in the manifest, `feature` and
`contract` on a node, `note` on an edge and `carries` on a flow step. Leave an optional
key out rather than writing `null` or an empty value.

**Key order.** Manifest: `version`, `title`, `bands`, `features`, `ignore`. Node: `id`,
`title`, `kind`, `band`, `parent`, `feature`, `contract`, `order`, `summary`,
`description`, `paths`, `uses`, `risks`. Edge: `to`, `how`, `note`. Risk: `level`,
`note`. Flow: `id`, `title`, `actor`, `steps`. Step: `from`, `to`, `label`, `carries`.
An optional key that is absent is simply skipped; the others keep their order.

## `map.json`

```json
{
  "version": 1,
  "title": "pantry",
  "bands": [
    {
      "id": "client",
      "title": "Client"
    },
    {
      "id": "routes",
      "title": "Routes"
    },
    {
      "id": "domain",
      "title": "Domain"
    },
    {
      "id": "data",
      "title": "Data"
    },
    {
      "id": "external",
      "title": "External"
    }
  ],
  "features": [
    {
      "id": "billing",
      "title": "Billing"
    }
  ],
  "ignore": [
    "docs/**",
    "**/*.md"
  ]
}
```

| Key | Type | Rule |
|---|---|---|
| `version` | number | Always `1`. |
| `title` | string | The repo's name as people say it. |
| `bands` | array | The columns, left to right. 3 to 7 of them. Each has a kebab-case `id` (unique) and a `title`. |
| `features` | array | Optional. Features that span bands, each `{ "id", "title" }` with a kebab-case `id` (unique). A node's `feature` must name one of these. Leave the key out when there are none. |
| `ignore` | array of globs | Files the coverage check should not expect any node to claim. May be `[]`. |

The five bands above are the default and fit most web apps: what people see, the entry
points, the logic, the stored data, and the systems outside. A repo may rename or replace
them — a CLI has no client band; a library might use `api`, `core`, `adapters`. Choose the
bands at `init` and change them rarely; every node names one.

A **feature** is something a person would name ("Billing", "Autopilot") whose parts sit in
several bands: its screens, its routes, its logic, its tables. Bands cut the system by
layer; a feature cuts it the other way. A viewer can light up or filter by feature.

## `nodes/<id>.json`

```json
{
  "id": "stripe-webhook",
  "title": "Stripe webhook",
  "kind": "job",
  "band": "routes",
  "parent": null,
  "feature": "billing",
  "order": 30,
  "summary": "Hears from Stripe when a payment succeeds or a plan ends.",
  "description": "Verifies the signature, then hands the event to billing.",
  "paths": [
    "api/routes/stripe_webhook.py"
  ],
  "uses": [
    {
      "to": "stripe",
      "how": "calls",
      "note": "signature check only"
    },
    {
      "to": "billing",
      "how": "calls"
    }
  ],
  "risks": [
    {
      "level": "high",
      "note": "If this fails, people pay but stay on the free plan."
    }
  ]
}
```

| Key | Type | Rule |
|---|---|---|
| `id` | string | Lowercase kebab-case (`a-z`, `0-9`, single hyphens). Equal to the file name without `.json`. Logs and other nodes refer to it, so never rename it casually and never reuse a retired one. |
| `title` | string | The name a person would use. Free to change. |
| `kind` | string | One of `surface` (screens, UI), `route` (HTTP or RPC entry points), `module` (domain logic), `job` (cron, queue worker, webhook handler), `table`, `store` (blob storage, cache, queue), `library` (a dependency worth showing), `service` (an outside system the code calls, or an outside client that calls the code: a native app, a runner, another service). A viewer draws an unknown kind as `module`; the check reports it as info. |
| `band` | string | A band `id` from `map.json`. |
| `parent` | string or null | Another node's id, or `null` for a top-level node. Children are shown when someone opens the parent. **One level only**: a parent cannot itself have a parent. **A child sits in its parent's band**: its `band` must equal the parent's. |
| `feature` | string | Optional. The id of a feature listed in `map.json`'s `features`. Set it on each top-level node that belongs to a feature spanning bands; a child may carry one too. One feature per node. |
| `contract` | boolean | Optional. `true` when callers outside the repo depend on this node's exact shape — a public API, MCP tool replies, an API a native app or runner calls, webhooks sent to others. A viewer draws it differently, so "do not change this shape" shows without reading the risks. Leave it out otherwise (`false` is allowed but says nothing). |
| `order` | number | Position within the band (or within the parent), ascending. Leave gaps — 10, 20, 30 — so an insert never renumbers neighbours. Equal values fall back to `id` order. |
| `summary` | string | One line, plain language, at most 80 characters. |
| `description` | string | Short markdown: what it is for and what to know before changing it. May be empty, but rarely should be. |
| `paths` | array of globs | The files this node is made of. `library` and `service` nodes usually have none; a parent may leave its files to its children. |
| `uses` | array | Outgoing edges, stored on the node that depends. Each is `{ "to": <node id>, "how": <verb> }` with an optional `note`. `how` is one of `calls`, `reads`, `writes`, `reads-writes`, `renders`, `emits`, `imports`. A node that both reads and writes a table or store gets one `reads-writes` edge, not a `reads` edge and a `writes` edge. |
| `risks` | array | Each is `{ "level": "info" \| "watch" \| "high", "note": <string> }`. Where bottlenecks, restrictions and fragile contracts are written down. |

**Edges and children.** An edge may point at a child or start from one. While the parent
is closed, the viewer draws it on the parent. Point an edge at the most specific node that
is true (`items-table`, not `database`) — the drawing rolls it up for you.

**Children and bands.** A child is drawn inside its parent, so it must be in the parent's
band. A feature whose parts sit in different bands is not one parent with children
scattered across bands: it is several top-level nodes, one per band, sharing a `feature`.
One child may stand for a group of closely related tables; name every table it covers in
its description.

**Outside clients.** Something outside the repo that calls the app — a native app, a
runner, another service — is a `service` node with `uses` edges to the routes it calls,
so a flow can start from it.

**Size limits**, so the picture stays readable:

- at most **12 top-level nodes per band** (every kind counts here),
- at most **40 top-level nodes** in the whole map, counting every kind except `library`
  and `service` (an unknown kind counts),
- at most **20 top-level `library` and `service` nodes** together,
- at most **12 children** under one parent.

Children do not count toward the top-level limits.

## `flows/<id>.json`

```json
{
  "id": "stripe-confirms-plan",
  "title": "Stripe confirms a payment",
  "actor": "Stripe",
  "steps": [
    {
      "from": null,
      "to": "stripe-webhook",
      "label": "checkout.session.completed",
      "carries": "signed event"
    },
    {
      "from": "stripe-webhook",
      "to": "billing",
      "label": "apply the new plan"
    },
    {
      "from": "billing",
      "to": "plans-table",
      "label": "record the plan",
      "carries": "plan, period end"
    }
  ]
}
```

A flow is an ordered walk through nodes, played back one step at a time.

| Key | Type | Rule |
|---|---|---|
| `id` | string | Kebab-case, equal to the file name. Flow ids and node ids are separate namespaces, but avoid reusing one for the other. |
| `title` | string | What happens, as a sentence a newcomer would recognise. |
| `actor` | string | Who or what starts it: a person, another system, a scheduler. |
| `steps` | array | At least one. Each is `{ "from": <node id or null>, "to": <node id>, "label": <string> }` with optional `carries` (what data moves). `from: null` means the step enters from outside — from the actor. |

Each step should follow an edge in `uses`, in either direction (`from` uses `to`, or `to`
uses `from`), whatever its `how` (a `reads-writes` edge serves a step either way): an edge
on a child does not count for a step that names its parent. A step
with no edge is drift — either the flow is wrong or the map is missing a real edge.

A repo has **3 to 8 flows**: the ones a new person most needs. Sign-in, the main write
path, the main background job, anything money touches.

## Globs

`paths` and `ignore` hold globs, relative to the repo root, matched against `/`-separated
file paths, case-sensitively. There are exactly three special forms:

- `*` matches any run of characters **within one path segment**, including none. It
  matches dotfiles like any other name.
- `**`, **as a whole segment**, matches any number of segments, including none. Anywhere
  else (`lib/**.ts`) it is just `*`.
- A pattern **ending in `/`** matches everything under that directory, at any depth. It
  does not match a file with the directory's name.

Every other character is literal: `?`, `[`, `]`, `{`, `}` and `!` have no special meaning.
A pattern may not be empty, start with `/`, contain an empty segment (`a//b`), or contain
`.` or `..` segments.

| Pattern | Matches | Does not match |
|---|---|---|
| `lib/*.ts` | `lib/items.ts` | `lib/db/schema.ts` |
| `lib/**` | `lib/items.ts`, `lib/db/schema.ts` | `libs/x.ts` |
| `**/*.md` | `README.md`, `docs/a/b.md` | `docs/a/b.mdx` |
| `app/**/route.ts` | `app/route.ts`, `app/api/mcp/route.ts` | `app/api/route.tsx` |
| `app/settings/` | `app/settings/page.tsx`, `app/settings/team/page.tsx` | `app/settings.tsx` |
| `app/*/` | `app/settings/page.tsx` | `app/page.tsx` |

Prefer a directory (`api/jobs/`) to a list of its files: it keeps claiming new files as
they are added, so the map drifts less.

## Keeping ids and positions stable

Positions are stored so the picture stays where people learned it.

- **Never renumber.** A new node takes an unused `order` in the gap where it belongs
  (between 20 and 30, use 25). Only when no gap is left, respace that one band, and only
  that band.
- **Never rename an id to match a new title.** Change the `title`. Change an id only when
  the node now means something different — and then it is a new node: write the new file,
  delete the old one, and repoint every edge, child and flow step.
- **Retire, don't recycle.** A deleted node's id is not reused for something else.

## The check

`scripts/map-check.mjs` (in this skill) checks a map against the repo's files. It needs
only Node, no packages, and never changes a file.

```
node <skill dir>/scripts/map-check.mjs [repo] [--ref <ref>] [--json]
```

- With no `--ref`, it checks the working tree: tracked files plus new files git is not
  ignoring (so it works before a commit), less files deleted from disk; map files are read
  from disk.
- With `--ref <ref>` (a branch, tag or sha), it checks the map and the file list at that
  ref, read straight from git. Nothing is checked out, so it works on a branch you are not
  on, e.g. `--ref origin/main` after a fetch.

**Errors** — the map is broken; fix these first:

| Code | Meaning |
|---|---|
| `missing-manifest` | No `map.json`. |
| `invalid-json` | A file does not parse. |
| `missing-key` | A required key is absent (`key` names it, e.g. `uses[1].how`). |
| `invalid-value` | A key has the wrong type or a value outside its list: a non-kebab id or `feature`, a `contract` that is not `true` or `false`, an unknown `how` or `level`, a summary over 80 characters, a bad glob, an empty `steps`. |
| `unsupported-version` | `version` is not `1`. |
| `id-mismatch` | A node's or flow's `id` is not its file name. |
| `duplicate-id` | Two nodes, two flows, two bands or two features share an id. The file named after the id keeps it. |
| `unknown-band` | A node's `band` is not in `map.json`. |
| `unknown-feature` | A node's `feature` is not in `map.json`'s `features` (or `map.json` has no `features`). |
| `band-mismatch` | A child's `band` differs from its parent's. |
| `unknown-node` | A `parent`, `uses[].to` or flow step names a node that does not exist. |
| `nesting-depth` | A node's parent has a parent (or a node is its own parent). |
| `size-limit` | More than 12 top-level nodes in a band, 40 top-level nodes other than `library` and `service`, 20 top-level `library` and `service` nodes, 12 children under a parent, or bands outside 3 to 7. |

**Drift** — the map is valid but no longer matches the code:

| Code | Meaning |
|---|---|
| `unclaimed` | A file that is not ignored, not part of the map, and matched by no node. |
| `dead` | A node's glob matches no file at all (ignored files count as matches). |
| `unmatched-step` | A flow step follows no edge, in either direction. |

**Info** — worth knowing, never a failure:

| Code | Meaning |
|---|---|
| `multi-claim` | A file matched by more than one node. A parent and its own child sharing a file is normal and not reported. |
| `unknown-kind` | A `kind` outside the list. |

Plus **coverage**: claimed files over all files that are neither ignored nor part of the
map, as a percentage with one decimal.

**Exit codes:** `0` clean (info allowed), `1` errors, `2` drift and no errors, `3` the
check could not run (not a git repo, unknown ref, bad arguments).

`--json` prints `{ repo, ref, exitCode, counts, errors, drift, info, coverage }`. Each
finding has a `code` and a `message`, plus whichever of `file` (relative to
`.logbook/map/`), `key`, `id`, `node`, `path`, `pattern`, `flow`, `step` (0-based), `from`,
`to`, `band`, `parent`, `feature`, `nodes` apply. `coverage` is `{ claimed, total, percent }`, or `null`
when there is no map at all.

## A complete example

A small Python web app with a React front end: people track what is in their cupboards,
can pay for a bigger plan, and get a morning email about food that is about to expire.

The repo's files (the map's own files left out):

```
.env.example
README.md
alembic.ini
alembic/versions/0001_init.py
alembic/versions/0002_plans.py
api/jobs/expiry_digest.py
api/main.py
api/models.py
api/routes/billing.py
api/routes/items.py
api/routes/stripe_webhook.py
api/services/billing.py
api/services/items.py
docs/setup.md
pyproject.toml
uv.lock
web/package.json
web/src/api.ts
web/src/main.tsx
web/src/pages/Billing.tsx
web/src/pages/Pantry.tsx
```

What to notice:

- Tooling files (`pyproject.toml`, `uv.lock`, `.env.example`) and prose are ignored rather
  than claimed; they are not architecture.
- `database` is a parent; its two tables are children with no paths of their own, because
  one models file and one migrations directory describe all of them.
- `sqlalchemy` is the one library shown: every query goes through it. Utility packages are
  not on the map.
- Billing has a route, a webhook, a module and a table in three bands, so those four nodes
  share `"feature": "billing"` instead of being nested under one parent.
- `items-api` is a `contract`: the mobile app, in another repo, reads its responses.
- `items` reads the items table (to count against the free-plan limit) and writes it, so
  it has one `reads-writes` edge.
- `stripe-confirms-plan` walks `stripe-webhook → billing → plans-table`, and every step has
  a matching edge in `uses`.
- Every risk is specific and says what would go wrong.

The check on this map reports `clean`, coverage 100% (16 of 16 files).

### `map.json`

```json
{
  "version": 1,
  "title": "pantry",
  "bands": [
    {
      "id": "client",
      "title": "Client"
    },
    {
      "id": "routes",
      "title": "Routes"
    },
    {
      "id": "domain",
      "title": "Domain"
    },
    {
      "id": "data",
      "title": "Data"
    },
    {
      "id": "external",
      "title": "External"
    }
  ],
  "features": [
    {
      "id": "billing",
      "title": "Billing"
    }
  ],
  "ignore": [
    "docs/**",
    "**/*.md",
    "pyproject.toml",
    "uv.lock",
    ".env.example"
  ]
}
```

### `nodes/pantry-ui.json`

```json
{
  "id": "pantry-ui",
  "title": "Pantry app",
  "kind": "surface",
  "band": "client",
  "parent": null,
  "order": 10,
  "summary": "The web app people use to track what is in their cupboards.",
  "description": "React app built with Vite. Talks to the API only through `web/src/api.ts`; no page calls `fetch` directly.",
  "paths": [
    "web/"
  ],
  "uses": [
    {
      "to": "items-api",
      "how": "calls"
    },
    {
      "to": "billing-api",
      "how": "calls"
    }
  ],
  "risks": []
}
```

### `nodes/items-api.json`

```json
{
  "id": "items-api",
  "title": "Items API",
  "kind": "route",
  "band": "routes",
  "parent": null,
  "contract": true,
  "order": 10,
  "summary": "Adds, lists and removes pantry items.",
  "description": "FastAPI routes under `/items`, plus the app setup in `api/main.py`. Every route requires a signed-in user.",
  "paths": [
    "api/main.py",
    "api/routes/items.py"
  ],
  "uses": [
    {
      "to": "items",
      "how": "calls"
    }
  ],
  "risks": [
    {
      "level": "watch",
      "note": "The mobile app (another repo) reads these responses; renaming a field breaks it."
    }
  ]
}
```

### `nodes/billing-api.json`

```json
{
  "id": "billing-api",
  "title": "Billing API",
  "kind": "route",
  "band": "routes",
  "parent": null,
  "feature": "billing",
  "order": 20,
  "summary": "Starts a checkout when someone upgrades.",
  "description": "One route, `POST /billing/checkout`, which returns a Stripe Checkout link.",
  "paths": [
    "api/routes/billing.py"
  ],
  "uses": [
    {
      "to": "billing",
      "how": "calls"
    }
  ],
  "risks": []
}
```

### `nodes/stripe-webhook.json`

```json
{
  "id": "stripe-webhook",
  "title": "Stripe webhook",
  "kind": "job",
  "band": "routes",
  "parent": null,
  "feature": "billing",
  "order": 30,
  "summary": "Hears from Stripe when a payment succeeds or a plan ends.",
  "description": "Verifies the signature, then hands the event to billing. Stripe retries for three days if this returns an error.",
  "paths": [
    "api/routes/stripe_webhook.py"
  ],
  "uses": [
    {
      "to": "stripe",
      "how": "calls",
      "note": "signature check only"
    },
    {
      "to": "billing",
      "how": "calls"
    }
  ],
  "risks": [
    {
      "level": "high",
      "note": "If this fails, people pay but stay on the free plan."
    }
  ]
}
```

### `nodes/items.json`

```json
{
  "id": "items",
  "title": "Items",
  "kind": "module",
  "band": "domain",
  "parent": null,
  "order": 10,
  "summary": "The rules for pantry items: limits, expiry dates, photos.",
  "description": "Free accounts can keep 50 items. Photos are resized before upload.",
  "paths": [
    "api/services/items.py"
  ],
  "uses": [
    {
      "to": "items-table",
      "how": "reads-writes"
    },
    {
      "to": "photo-store",
      "how": "writes"
    },
    {
      "to": "sqlalchemy",
      "how": "imports"
    }
  ],
  "risks": []
}
```

### `nodes/billing.json`

```json
{
  "id": "billing",
  "title": "Billing",
  "kind": "module",
  "band": "domain",
  "parent": null,
  "feature": "billing",
  "order": 20,
  "summary": "Keeps each account's plan in step with Stripe.",
  "description": "The plan on the account row is a copy; Stripe is the source of truth.",
  "paths": [
    "api/services/billing.py"
  ],
  "uses": [
    {
      "to": "stripe",
      "how": "calls"
    },
    {
      "to": "plans-table",
      "how": "writes"
    }
  ],
  "risks": [
    {
      "level": "watch",
      "note": "Plan changes are not idempotent yet; a replayed webhook can double a period."
    }
  ]
}
```

### `nodes/expiry-digest.json`

```json
{
  "id": "expiry-digest",
  "title": "Expiry digest",
  "kind": "job",
  "band": "domain",
  "parent": null,
  "order": 30,
  "summary": "Emails each person a list of food that expires this week.",
  "description": "Runs every morning at 07:00 UTC from the platform scheduler.",
  "paths": [
    "api/jobs/"
  ],
  "uses": [
    {
      "to": "items-table",
      "how": "reads"
    },
    {
      "to": "postmark",
      "how": "calls"
    }
  ],
  "risks": [
    {
      "level": "watch",
      "note": "Reads every item in one query; slow past about 100k items."
    }
  ]
}
```

### `nodes/database.json`

```json
{
  "id": "database",
  "title": "Database",
  "kind": "table",
  "band": "data",
  "parent": null,
  "order": 10,
  "summary": "Postgres: the models and their migrations.",
  "description": "SQLAlchemy models in `api/models.py`; Alembic migrations in `alembic/versions/`. Open it to see the tables.",
  "paths": [
    "api/models.py",
    "alembic/",
    "alembic.ini"
  ],
  "uses": [],
  "risks": [
    {
      "level": "info",
      "note": "Migrations run on deploy, before the new code starts."
    }
  ]
}
```

### `nodes/items-table.json`

```json
{
  "id": "items-table",
  "title": "items",
  "kind": "table",
  "band": "data",
  "parent": "database",
  "order": 10,
  "summary": "One row per item in someone's pantry.",
  "description": "Owned by an account. `expires_on` is a date with no time zone.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `nodes/plans-table.json`

```json
{
  "id": "plans-table",
  "title": "plans",
  "kind": "table",
  "band": "data",
  "parent": "database",
  "feature": "billing",
  "order": 20,
  "summary": "Which plan each account is on, copied from Stripe.",
  "description": "One row per account.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `nodes/photo-store.json`

```json
{
  "id": "photo-store",
  "title": "Photo bucket",
  "kind": "store",
  "band": "data",
  "parent": null,
  "order": 20,
  "summary": "S3 bucket holding item photos.",
  "description": "Public-read. Object keys are random, not item ids.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `nodes/sqlalchemy.json`

```json
{
  "id": "sqlalchemy",
  "title": "SQLAlchemy",
  "kind": "library",
  "band": "data",
  "parent": null,
  "order": 30,
  "summary": "The database library every query goes through.",
  "description": "Version 2 style (`select()`), async sessions.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `nodes/stripe.json`

```json
{
  "id": "stripe",
  "title": "Stripe",
  "kind": "service",
  "band": "external",
  "parent": null,
  "order": 10,
  "summary": "Takes card payments and runs subscriptions.",
  "description": "Keys come from `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `nodes/postmark.json`

```json
{
  "id": "postmark",
  "title": "Postmark",
  "kind": "service",
  "band": "external",
  "parent": null,
  "order": 20,
  "summary": "Sends email.",
  "description": "Key from `POSTMARK_TOKEN`.",
  "paths": [],
  "uses": [],
  "risks": []
}
```

### `flows/add-item.json`

```json
{
  "id": "add-item",
  "title": "Someone adds an item",
  "actor": "Person using the app",
  "steps": [
    {
      "from": null,
      "to": "pantry-ui",
      "label": "adds a jar of jam"
    },
    {
      "from": "pantry-ui",
      "to": "items-api",
      "label": "POST /items",
      "carries": "name, expiry date, photo"
    },
    {
      "from": "items-api",
      "to": "items",
      "label": "check the free-plan limit"
    },
    {
      "from": "items",
      "to": "photo-store",
      "label": "upload the photo",
      "carries": "resized image"
    },
    {
      "from": "items",
      "to": "items-table",
      "label": "save the item",
      "carries": "item row"
    }
  ]
}
```

### `flows/stripe-confirms-plan.json`

```json
{
  "id": "stripe-confirms-plan",
  "title": "Stripe confirms a payment",
  "actor": "Stripe",
  "steps": [
    {
      "from": null,
      "to": "stripe-webhook",
      "label": "checkout.session.completed",
      "carries": "signed event"
    },
    {
      "from": "stripe-webhook",
      "to": "billing",
      "label": "apply the new plan"
    },
    {
      "from": "billing",
      "to": "plans-table",
      "label": "record the plan",
      "carries": "plan, period end"
    }
  ]
}
```

### `flows/morning-digest.json`

```json
{
  "id": "morning-digest",
  "title": "The morning expiry email",
  "actor": "Scheduler",
  "steps": [
    {
      "from": null,
      "to": "expiry-digest",
      "label": "runs at 07:00 UTC"
    },
    {
      "from": "expiry-digest",
      "to": "items-table",
      "label": "find items expiring this week"
    },
    {
      "from": "expiry-digest",
      "to": "postmark",
      "label": "send one email per person",
      "carries": "list of items"
    }
  ]
}
```
