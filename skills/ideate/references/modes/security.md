# Mode: security

Shape: audit-led
Status: built
Name: A security audit

## What it is for

Finding the ways someone could misuse the app as it is written today: read or change what
is not theirs, get in without signing in, take money or service they did not pay for, or
turn the app against its own users. It reads the code, has a second reader try to disprove
every finding, and leaves a short list the person triages into logs.

It is not a substitute for a professional test of a system that holds regulated data, and it
never says an app is secure: it says what it checked, what it found and what it did not
check. For one suspected bug use `logbook:explore`; for a new feature's permissions use the
`feature` mode, which settles them before the build.

**It needs the repo's architecture map** (`.logbook/map/`): the map's entry points are the
audit's scope and the denominator of its coverage line. In a repo without one, say so,
offer `/logbook:map init`, and write nothing (SKILL.md, **Audit-led modes**).

It reads code only. Findings are kept on the person's machine in the findings folder
(`<skill dir>/../_shared/references/security-findings.md`), never in the repo, and reach the
board only as the fix logs the person approves.

## Reading

Beyond the map and the board (SKILL.md, step 2), and before any lane is handed out:

- **The doors.** Every way a request gets in (pages and server actions, API routes, tool
  endpoints, webhooks, scheduled jobs, CLIs and native apps) and, for each, what proves who
  is calling: the session, key or signature, and the helper that checks it. Write this down
  once as `doors.md` (the format is in `references/security/audit.md`); every worker gets it.
- **Who owns what.** The tenant boundary (an org, a workspace, a user), the column or rule
  that carries it on each table, and where it is enforced: in the database (row security) or
  in application code. An app that enforces it in code depends on every query remembering.
- **What is open on purpose.** README, `SECURITY.md`, the guide and the board's harness
  docs (`architecture.md`, `product.md`): public pages, anonymous endpoints, data any member
  may see. A finding that only restates an intended behaviour is not a finding.
- **What matters most.** The data and money whose loss would hurt: credentials and tokens,
  other tenants' content, payment state, personal data. The map's `table`, `store` and
  `data` nodes are the list to start from.
- **The stack.** The framework, sign-in provider, database layer, payments and host, from
  the manifests. `references/security/stacks.md` has the checks each one needs. Read the
  installed version's own docs before asserting how a framework behaves.

## Readiness checklist

An audit is ready to triage when these are settled. `settle`: from the code or the person
before findings are shown. `default`: assumed when the code or the docs give a clear answer.
`assume`: may be assumed and written down.

| id | Item | Settled when | quick | standard | deep |
|---|---|---|---|---|---|
| `scope` | What is audited | The repos, the commit and anything left out are named. | settle | settle | settle |
| `doors` | How callers are identified | `doors.md` lists every door with its check, each with `file:line`. Always from the code. | settle | settle | settle |
| `ownership` | Who owns what | The tenant boundary and where it is enforced are written down, from the code. | settle | settle | settle |
| `open-on-purpose` | What is public by design | Each anonymous entry point is either documented as intended or asked about. | assume | default | settle |
| `what-matters-most` | What must not leak or be lost | The stores holding credentials, other tenants' data, money and personal data are named. | default | default | settle |
| `coverage` | What was examined | Every entry point is marked examined, partly examined or not examined, per kind. | settle | settle | settle |
| `second-reader` | Every finding was challenged | No finding carries a severity until a second reader tried to disprove it from the code. | settle | settle | settle |

What each depth does:

- **quick**: the doors and access control only, on every route and job that reaches a
  store; pages and screens are left out, since what they show comes through a route or a
  server function (`references/security/audit.md`, step 3, has the rule). One finder per
  door, one second reader. The coverage line still counts every entry point on the map, so
  a quick audit never reads as a whole one, and its run is never `full`.
- **standard** (the default, also when the person names no depth): every lane and every
  kind in `references/security/kinds/`.
- **deep**: **not available yet.** It would be standard, then each confirmed finding of high
  severity or above tried against the app running locally or on a preview the person names
  (never production, never another company's service). That needs skills that act on a
  running app, which come later. When the person asks for deep, say in one line: "Deep
  (trying findings against the running app) isn't available yet, so this runs at standard."
  and run standard. The `deep` column above is kept for then.

## Questions this mode raises

Ask only what the code and the docs leave open, each with a recommendation:

- `open-on-purpose`: "Is `<entry point>` meant to work without signing in?" Recommend: treat
  it as not intended unless a doc says so.
- `what-matters-most`: "Which of these would hurt most if it leaked: `<stores>`?" Recommend
  the ones holding credentials and other tenants' content.
- `scope`: "Leave `<other repo, generated code, the marketing site>` out?" Recommend leaving
  out what holds no user data and no credentials.

## Steps (audit-led only)

These replace steps 3 and 4. SKILL.md (**Audit-led modes**) keeps the step banners, the
draft and the filing around them.

### Step 3 of 6 · Findings

Run the audit in `references/security/audit.md`. It makes a run folder through the findings
store, starts the run's ledger, hands lanes to finders and accepts what each writes, merges
the findings by sink, gives every finding to a fresh second reader, joins what survives into
the run's files and keeps the run in the store (`security-run.mjs store`) (formats in
`<skill dir>/../_shared/references/security-findings.md`). The draft records the run folder
(`audit`), never a finding; the run's ledger records how far it got (`security-run.mjs
status`).

Then show, in at most about 30 lines. The first line is the first line of the run's
`summary.md`, which `security-run.mjs join` wrote from the run's ledger: never retype or
round it.

```
Step 3 of 6 · Findings

Checked <N> of <M> entry points at <commit>, <depth> depth.
Partly read: <the list, with what was left>. Not checked: <the list, or "none">.
<Given up: the lanes and why, and Not challenged: the ids, when the summary has them>
<a> confirmed · <b> unclear, would need the running app · <c> disproved and dropped

Critical
  <id>   <who can do what, in one line>
High
  <id>   …
Medium / Low
  <count> more: <ids>

Nothing here says the app is safe. It says what a careful reading found.
```

Never round coverage up, and never write "secure", "passed" or "no issues". When nothing
was confirmed, say "Nothing confirmed in what was checked", after the coverage line.

### Step 4 of 6 · Triage

Select the findings with `security-run.mjs triage <run folder>`, with `--also <id>` for each
closer-look run in the draft's `audit.closer_runs` (`references/security/audit.md`, section
7). It takes every finding in the store's `findings.json` whose `runs` hold this audit's run
or a closer-look run, whoever reported it last (an import or a later scan of the same
finding does not drop it), with its state and severity as the store has them now, and the
decisions already made from `triage.json`: a finding that already has a decision other than
`open` is not asked again, so a resumed triage goes on where it stopped. Go through
`to_decide` worst first, at most four a round, one question each with the question tool, its title
as the question and one line of who can do what:

- **File a log** (Recommended for critical and high; for medium and low, recommend what the
  finding's gain suggests, and say why in one line).
- **Accept it**: the person gives a reason, in their words.
- **Not a problem**: the person says why (an intended behaviour the docs did not state). The
  reason is offered as a line for the repo's docs so the next audit does not raise it again:
  one question, "Add it to the docs" (Recommended) or "No". Accepted lines go into one
  documentation log in the step 5 plan, naming the findings in `not_a_problem`; never an
  edit made here.
- **Look closer**: a fresh second reader reads it again with the person's note
  (`references/security/audit.md`, **Look closer**); its verdict comes back in a later
  round.

Every decision is recorded at once in the board's `triage.json`, through
`security-store.mjs decide` (SKILL.md, **Audit-led modes**): **Accept it** as `accepted` and
**Not a problem** as `not-a-problem`, each with the person's reason. **File a log** is
recorded as `filed` once the log exists (step 6), with its ref; until then the finding stays
`open`. Look closer records nothing.

Unclear findings are listed once, with what would settle each. Findings that share one fix
are offered as one log.

## What is filed

- **One log per fix**, not per finding: findings closed by the same change go in one log.
  An **epic** when there are more than three logs. When the person names an epic that
  already exists (the board's security epic, say), no new epic is made, however many logs
  there are: each log is filed under it, with `epic: "<its ref>"` in `create_items` in
  place of `epic_index`. The draft's `plan.epic` stays `null` (it describes an epic to
  make), and the ref is saved as `filed.epic`. Each log in the
  plan names the findings it closes by fingerprint (`closes`), so filing records each
  decision.
- **At most one documentation log**, when the person accepted doc lines for findings that
  are not a problem: it names them in `not_a_problem` instead of `closes`, and filing
  records nothing for them (their decision is already `not-a-problem`).
- Each log follows `references/log-template.md` and adds:
  - who can do what, in one sentence, and what they gain;
  - the evidence, each line with `file:line`;
  - the finding ids it closes;
  - an acceptance criterion that the steps no longer work, and a test that fails before the
    fix and passes after it;
  - the repo's security label where the board has one. Size follows the repo's own rule for
    work that touches sign-in or permissions.
- **Never paste a secret's value** into a log; name the file, the line and the variable.
- **Findings stay out of the repo.** The map may say that tenancy is enforced in code; it
  must not say which request reads another tenant's rows. Details live in the findings
  folder and in the logs.
- **Workers never write to the board.** Finders and second readers read code and write only
  their claims under the run folder's `work/`; the scripts write the run's structure, and
  the director files the logs.
- A kind of finding that appears three times or more is offered as a proposed harness rule.

## Done well looks like

- Every finding names an attacker, what they start with, the steps and what they gain.
  None says "could potentially" or "may allow".
- Every finding has evidence at the entry point, at the missing or wrong check and at the
  effect, each as `file:line` a reader can open.
- Every entry point in the scope appears in the coverage file.
- No finding has a severity without a second reader's verdict.
- Gaps with no gain to an attacker are listed as hardening notes, not as findings.
- The summary's counts add up, and it says what was not checked.
