# Feature spec template

What ideate attaches to the epic as `feature-spec.md`
(`attach_document(<epic number>, "feature-spec.md", <this filled body>)`). It is the whole
session in one document: the idea, where it lands, every decision with who made it, what
was assumed, and the plan. The logs carry their own briefs; this is what someone reads to
understand the feature as a whole, and what a reviewer checks the set of logs against.

`feature-spec.md` is the stable filename and the marker: its presence on an epic says the
epic came out of an ideate session. There is only ever one: ideate attaches it with
`replace: false`, and when filing runs again (a resume) and finds one already there, it
skips it if it is this session's own (`filed.documents`, same size) and otherwise asks
before replacing it (SKILL.md step 6.7), so someone's later edits are never lost.

Fill it from the draft; nothing in it that the draft does not hold. Plain words: a
non-developer on the board should be able to read the first three sections.

---

~~~markdown
## Feature spec — <title>

<!-- Written by /logbook:ideate (<mode>, <depth>) on <date>, from the draft <slug>. -->

<!-- When the session started from a log, one line: -->
Started from <LOG-46> (<its title>), which this epic <replaces | is linked to>.

### The idea
<the pitch: what it does and for whom, two or three sentences>

### Why
<the job it does and what people do today instead, one short paragraph>

### In their words
<!-- Short verbatim quotes from the draft's `said` that carry intent: who it is for,
     what prompted it, what was already decided, what worries them. Three to six
     quotes, each a sentence or two; leave out what carries no intent. Leave the
     section out when `said` is empty. -->
> <"Our accountant keeps asking for screenshots of Stripe emails every month.">

### Where it lands
<!-- The Show step's picture, as a list. Group by area (the map's features), then by
     repo when more than one. Mark each node changed / new / read and add the marks
     that apply: contract (others depend on its shape), depends on <x>'s shape (an
     edge contract), shared hub, and each recorded risk by id and level. -->
**<repo>**
- <Area>: `<node>` — changed — <why>  ·  contract  ·  risk `<id>` (<level>)
- <Area>: `<node>` — new — <why>

**Proposed map changes:** new nodes `<id>` (<kind>, <band>), new edges `<from> → <to>`
(<how>). <or "None.">

**No map in <repo>:** <the paths touched, when a repo has no map; leave out otherwise>

### Decisions
<!-- Every question asked, in order: the question, the answer, and whether it was the
     recommendation. Then the checklist items the code settled, with the evidence. -->
| Question | Decision | By |
|---|---|---|
| <Who can download invoices?> | <Owners and admins> | you (recommended) |
| <Where it lives> | <billing, stripe-webhook, new invoices-table> | the code |

### Assumptions
<!-- What was assumed instead of asked, one line each, with the checklist item it
     stands for. "None." when nothing was. -->
- <Data and migrations>: <only payments after release get an invoice; no backfill>

### Risks
<!-- Recorded map risks on touched nodes (node, id, level) and how the plan handles
     each; then new risks the feature brings. -->
- `<node>` / `<risk id>` (<level>): <how the plan handles it>

### Out of scope
<one or two lines>

### Plan
<!-- When the plan spans more than one repo, add a Repo column after Log (owner/name). -->
| # | Log | Size | Touches | Blocked by |
|---|---|---|---|---|
| 1 | <title> (<ref>) | M | `<node>`, `<node>` | — |
| 2 | <title> (<ref>) | M | `<node>` | 1 |

**Rollout:** <order across repos, flags, what ships first>

### Readiness
| Item | State | Evidence |
|---|---|---|
| <Who and what job> | from you | <account owners, for their accountant> |
| <Tests> | assumed | <unit tests on numbering; see Assumptions> |
~~~
