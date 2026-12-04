# Log template (for logs filed by ideate)

> **Where this comes from.** Everything below the first rule is copied from
> `skills/add/references/item-template.md` (the brief) and
> `skills/add/references/overview.md` (the overview), as they stood when this skill was
> written, so a log filed by ideate is the same shape as one filed by `logbook:add`. A skill
> cannot dependably read another skill's files at run time, so they are copied rather than
> pointed at. **When `add`'s template changes, copy the change here.**
>
> Ideate adds two sections to the brief, marked **(ideate)**: **Touches**, after Affected
> modules & files, and **Assumptions**, after Out of scope. And Context & background opens
> with up to two lines of its own:
>
> - When the plan spans more than one repo, a bold line naming the repo to build in and,
>   when known, the branch to start from: **Build in groovy-os/logbook-mac, from `main`.**
>   (`logbook:loop` builds only in the repo it is run from.)
> - When the session started from a log: "Replaces LOG-46 (<its title>), the rough log this
>   plan came from." (when the person chose to replace it), "Planned from LOG-46 …" (when
>   it stays open), or nothing when it is the log being rewritten to match the plan.
>
> And when the log being rewritten keeps old tasks the board cannot delete
> (`plan.superseded_tasks`), Context ends with a list headed **Tasks that no longer apply**
> — "not done, and not part of this log; do not build or tick them" — naming each
> (SKILL.md step 6.3). `logbook:build` skips the tasks listed there.
>
> Nothing else differs. Fill the
> template from the draft (the person's own words in `said` inform Problem and Context;
> quote them where they carry intent): the log's `acceptance` are its Acceptance criteria (and its
> `tasks`), its `touches` are its Touches, the draft's assumptions that affect it are its
> Assumptions, and what you read in step 2 fills Affected modules & files, Test plan,
> Patterns to follow and Do not touch.

---

Paste this into the item `description` (markdown) and fill every section. Each section header notes *what it prevents* — if a section truly doesn't apply, write "N/A — <why>" rather than deleting it, so the builder knows it was considered, not forgotten. (The exceptions say OPTIONAL in their own comment — Open questions, and the three builder sections at the foot. Those are left out when empty, not marked N/A.)

---

## Size / risk tier
<!-- One of: S (simple — single module, no schema/migration, no shared core) |
     M (moderate — 1–2 modules, maybe one migration) |
     L (large — new module, schema design, cross-module, or security/auth-touching) |
     XL (major overhaul — architectural / broad refactor / core rework).
     The logbook:loop orchestrator reads this line to enforce per-tier batch caps
     (roughly S<=15, M<=10, L<=4-5 per run) and to REFUSE XL items (recommend
     engineer-in-the-loop). Be honest — under-tiering is how an unattended run
     bites off more than it can finish.
     This must match the `size` argument you pass to create_item, which is
     REQUIRED and validated (S | M | L | XL). -->
**Tier:** <S | M | L | XL>  — <one line of rationale>

## Problem
<!-- THE load-bearing field. The first principle of a good brief is "what problem
     are you trying to solve?" — answer it here crisply: what is broken / missing /
     needed, and who feels the pain. The builder uses it for judgment calls the
     acceptance criteria don't cover, and the build COMPLETION NOTE will restate and
     answer this exact problem. A spec whose Problem is vague produces a completion
     note that can't prove the change worked. -->

## Context & background
<!-- Links and prior art: related logbook items (LOG-NNN), the PR/commit that
     introduced the issue, the relevant section of the project's agent instructions
     (CLAUDE.md / AGENTS.md) or contributor docs, any design doc.
     Prevents the builder re-deriving history you already know. -->

## Acceptance criteria
<!-- Checkable bullets. Each becomes a task on the item. "Returns 404, not 403,
     for an id belonging to another account" — not "handle permissions correctly".
     The reviewer renders READY/CHANGES against THIS list, so vague = unverifiable.
     The overview copies these word for word, in this order, for the person who
     reads it instead of this brief — so write each one to stand on its own. -->
- [ ]
- [ ]

## Affected modules & files
<!-- Name the boundary and the specific files you expect to change, using this
     repo's actual layout (read it — don't import a layout from another project).
     Turns a search problem into a lookup. If you're unsure, say "likely X, confirm".
     Call out any high-collision shared file (central models/schema, a route or
     event registry, a top-level architecture doc) — logbook:plan clusters on this
     footprint to avoid merge collisions. -->

## Touches  (ideate)
<!-- The map nodes this log changes, by id, grouped by repo — the same ids as the
     draft's touches. Mark each changed / new / read, and name any map risk id the
     log must respect or removes ("billing — risk replay-doubles-period"). Lets
     logbook:plan and logbook:loop see collisions from the map instead of guessing,
     and lets the build update the map as its last step. In a repo with no map,
     write "No map in <repo>" and leave the file list to Affected modules & files.
     Format:
       **acme/pantry**
       - `billing` — changed (creates the invoice); risk `replay-doubles-period`
       - `invoices-table` — new (proposed in the epic's feature-spec.md)
-->

## Test plan
<!-- Name BOTH:
     - The scoped tests to run in the inner loop (the narrowest path that covers
       the change).
     - The test(s) to add or extend, with intended file names.
     Derive the command instead of guessing: use the configured `testCommand`
     plugin setting if set; if blank, detect it from the repo — the package
     manifest's script block, pyproject/Makefile/justfile, or the CI workflow's
     job steps — and prefer its scoped form.
     If the change touches shared core code or adds a migration, note that the
     FULL suite is required in the inner loop. -->

## Authorization / isolation considerations
<!-- Only if this project documents an isolation, tenancy, or authorization gate
     in its agent instructions (CLAUDE.md / AGENTS.md) or contributor docs.
     If so, answer it explicitly and cite the specific rule: which routes, which
     identity dependency, what a cross-boundary lookup must return, whether any
     response field must be withheld.
     If the project documents no such gate, write "N/A — no documented
     authorization gate in this repo" rather than inventing one. Guessed security
     rules are worse than none. -->

## Docs to update
<!-- Same PR as the code. Check the project's own docs policy (its agent
     instructions file usually names the hard gates) rather than assuming a set.
     Typically: an architecture/overview doc if structure changed, the module's
     own README if its surface changed, and the logbook resolution note on
     completion. Note any doc or index the project marks as frozen/generated. -->

## Migration notes
<!-- If a schema change is involved: name the migration tool this repo uses, check
     for chained/conflicting heads before writing one, and note any invariant the
     schema must preserve (mirrored columns, backfill order, rollback path).
     N/A if no schema change. -->

## Out of scope
<!-- What this item explicitly does NOT cover, so the builder doesn't scope-creep
     and the reviewer doesn't flag missing-but-intentional gaps. -->

## Assumptions  (ideate)
<!-- What was assumed instead of asked, as the draft records it, for the items
     that affect THIS log — one line each, plain, prefixed with the readiness item
     it stands in for: "Data and migrations: only payments after release get an
     invoice; no backfill." The builder builds to them; the reviewer checks the
     build against them; a person can overturn one before the build starts. If
     nothing was assumed for this log, write "None — every decision was made in
     the session." Never omit the section. -->

## Open questions
<!-- OPTIONAL — omit the section when there are none. Decisions only a person can
     make that you could not settle from the repo or the conversation ("should
     archived accounts be included?"). Write them down here; do not stop to ask
     them. The overview repeats this list so the person sees it without reading
     the brief. Not for things you could look up — look those up. -->

---

<!-- The three sections below are OPTIONAL and for CODE boards only. Each is for
     the building agent. Include one only when you already have its content from
     the repo you are in (you opened the file, read the rule, found the command)
     — never from memory, and never by asking the person. When you don't have
     it, DELETE the section rather than writing "N/A": unlike the sections
     above, absence here means nothing. On a board that is not about code, leave
     all three out. -->

## Patterns to follow
<!-- The existing code the builder should imitate, by path you opened in this
     session: "new route follows `<path>`; its test follows `<path>`".
     One or two exemplars, each with what to copy from it. Prevents the builder
     inventing a second convention next to the one the repo already has. -->

## Verification
<!-- One line per acceptance criterion, in the same order: the command or check
     that proves it — a scoped test invocation built from the Test plan's
     command, or a concrete manual check when no test can show it. Prevents
     "tests pass" standing in for "the criteria are met", and gives the reviewer
     something to run. Do not restate the criteria differently here; quote them. -->

## Do not touch
<!-- Files or areas the repo's own agent instructions (CLAUDE.md / AGENTS.md) or
     contributor docs mark as frozen, generated, or immutable, that sit near this
     change — cite the rule. Different from Out of scope: that is about what the
     item covers, this is about what the diff must not edit. -->

---

# The overview (copied from `skills/add/references/overview.md`)

The `description` is the thorough spec, and it is written for the agent that builds it. That is deliberate and it stays: the brief may get longer, never thinner. But a person opening the log should not have to read a build spec to learn what it is. The **overview** is what they read first, and what a reviewer holds the result against.

**One source of truth, one derived view.** The spec in `description` is the truth. The overview is derived from it, after it, every time — never written first, never carrying anything the spec does not say. If the two disagree, the spec wins and the overview is wrong.

It is **not** `summary`. `summary` stays the one-line, max-120-char index row it has always been. The overview is its own argument, `overview`, on the same tools.

## Only when the server offers it

Look at the input schema of the tool you are about to call (`create_item`, `create_items`, `update_item`, `update_items`) as it is loaded in this session. If it lists an **`overview`** argument, write one. If it does not — an older server, or one where this has not been deployed yet — **file exactly as you always have and say nothing about it**: no overview pasted into the description, no apology, no mention to the person.

Decide from the schema alone. Never find out by sending the argument and watching what comes back: an unknown argument can be dropped without an error, so a probe proves nothing and the person is told about an overview that was never stored.

## The shape (fixed)

Markdown, in this order, and nothing else:

```
<What this is, in one plain sentence.> <Why it matters and who feels it, in one plain sentence.>

**Done when**
- <acceptance criterion 1, word for word>
- <acceptance criterion 2, word for word>

**Not included:** <what the spec's Out of scope says — leave the line out if it says nothing or N/A>

**Open questions**
- <a question only a person can answer — leave the block out if there are none>
```

- **Two sentences, plain words.** Write them for someone on *this* board who will never read the spec. On a board that is not about code — a supplier review, a hiring round, an event — that means the board's own vocabulary and no engineering terms at all: no "endpoint", "PR", "module", "tier", "migration". On a code board, still say what changes for the person using the thing before you say how.
- **The acceptance criteria are copied, never rewritten.** Same wording, same order as the spec's Acceptance criteria section — the same strings you pass as `tasks`. The reviewer checks the build against the spec's list; a person must be reading that same list, not a friendlier cousin of it. If a criterion reads badly in the overview, it reads badly in the spec — fix it there, then copy it. If there are many, list them all; never trim, merge, or summarise them.
- **Not included** restates the spec's Out of scope in a line or two. **Open questions** are the spec's own open questions (see the template's Open questions section) — things waiting on a person, not things you could have looked up.
- **Nothing else.** No file paths, no implementation plan, no test commands, no size or labels, no restating the title.
- **Short.** Aim for under about 120 words not counting the criteria list. The server refuses an overview over 4,000 characters — and in `create_items` that refusal aborts the whole batch. A log whose criteria alone approach that is almost always an epic (see "Logs vs epics"); if it really must be filed as one log, leave the overview off rather than cut the criteria, and tell the person in one line that you did.

A log that is itself only a few lines — a reminder for a human, not a brief — needs no overview. Skip it.

An **epic** has no acceptance criteria of its own — its children carry them. Its overview is the two sentences, plus Not included and Open questions where the epic's description has them; no **Done when** list.

### Example — a code board

```
People who follow an old invite link currently see a blank error page. This makes an expired invite say so, and offer a way to ask for a new one.

**Done when**
- An expired invite token renders the "This invite has expired" page, not a 500
- The page shows the inviter's name and a "Request a new invite" button
- Requesting a new invite emails the inviter once per token per hour
- Regression test added for the expired-token path

**Not included:** Changing how long invites last; redesigning the invite email.
```

### Example — a board that is not about code

```
We need to decide which of our current suppliers to keep for next year. This collects each supplier's first-quarter delivery and quality record in one place and gets a keep, renegotiate or replace decision from the buying team.

**Done when**
- Every active supplier has a one-page scorecard covering on-time delivery, quality issues and price changes for January to March
- The buying team has met and recorded a keep, renegotiate or replace decision for each supplier
- Each supplier marked renegotiate or replace has a named owner and a date

**Not included:** Running the renegotiations themselves; finding replacement suppliers.

**Open questions**
- Should suppliers we started using in March be scored, or held over to the next review?
```

## Keeping it in step

The server stamps an overview against the `description` and `problem` it was written beside. Change either one later without sending a new overview and the log reads back `overview_stale: true`, and people see "may be out of date" next to it. So:

- **Whenever you change a log's `description` or `problem` and the log already has an overview, send the rewritten `overview` in that same call.** Derive it again from the spec as it now stands — do not patch the old one.
- **A log read back with `overview_stale: true` has an overview you cannot trust.** Work from the description. If you are already updating that log's spec, refresh the overview in the same call.
- **A log with no overview stays that way unless someone asks.** Do not add overviews to logs you happen to pass through, and never in bulk. Fleshing out a thin log is the exception: that is writing its spec, so it gets its overview like any newly filed log.

## Writing one for an existing log

When someone asks — "add an overview to LOG-NNN", "LOG-NNN needs the short version" — `pull_item` it, derive the overview from the description exactly as above, and `update_item` with **only** `overview`. Do not touch the description. If the log has no acceptance criteria to copy, it is thin: say so and offer to flesh it out first, rather than inventing criteria for the overview.
