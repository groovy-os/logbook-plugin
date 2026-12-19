# Mode: security

Shape: audit-led
Status: planned
Name: A security audit

> **Trial draft (2026-12-19).** The audit in **Steps** runs from
> `references/security/audit.md` and can be followed on its own. Three things still stand
> between this file and `Status: built`: SKILL.md does not run audit-led steps yet, the draft
> has no place for findings, and the session opener still says "not built yet".

## What it is for

Finding the ways someone could misuse the app as it is written today: read or change what
is not theirs, get in without signing in, take money or service they did not pay for, or
turn the app against its own users. It reads the code, has a second reader try to disprove
every finding, and leaves a short list the person triages into logs.

It is not a substitute for a professional test of a system that holds regulated data, and it
never says an app is secure: it says what it checked, what it found and what it did not
check. For one suspected bug use `logbook:explore`; for a new feature's permissions use the
`feature` mode, which settles them before the build.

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
| `proof-target` | What may be tested live | Only for proof against a running app: the local or preview address the person names. | assume | assume | settle |

What each depth does:

- **quick**: the doors and access control only, on the entry points that reach the stores
  that matter most. One finder per door, one refuter.
- **standard** (the default): every lane and every kind in `references/security/kinds/`.
- **deep**: standard, then proof: each confirmed finding of high severity or above is tried
  against the app running locally or on a preview the person names. Never against
  production, never against another company's service. (Not built in the trial.)

## Questions this mode raises

Ask only what the code and the docs leave open, each with a recommendation:

- `open-on-purpose`: "Is `<entry point>` meant to work without signing in?" Recommend: treat
  it as not intended unless a doc says so.
- `what-matters-most`: "Which of these would hurt most if it leaked: `<stores>`?" Recommend
  the ones holding credentials and other tenants' content.
- `scope`: "Leave `<other repo, generated code, the marketing site>` out?" Recommend leaving
  out what holds no user data and no credentials.
- `proof-target` (deep only): "Which address may I test against?" Recommend the local dev
  server; never offer production.

## Steps (audit-led only)

These replace steps 3 and 4.

### Step 3 of 6 · Findings

Run the audit in `references/security/audit.md`. It hands lanes to finders, merges what they
report, gives every finding to a refuter, grades what survives and writes the findings file
and the coverage file (formats in `references/security/finding-format.md`).

Then show, in at most about 30 lines:

```
Step 3 of 6 · Findings

Checked <N> of <M> entry points at <commit>. Not checked: <the list, or "none">.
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
was confirmed, say "Nothing confirmed in what was checked", followed by the coverage line.

### Step 4 of 6 · Triage

Go through the confirmed findings worst first, at most four a round. For each, one question
with these choices:

- **File a log** (Recommended for critical and high).
- **Accept it**: the person gives a reason, which is kept with the finding.
- **Not a problem**: the person says why (an intended behaviour the docs did not state). The
  finding is closed as disproved by the person, and the reason is offered as a line for the
  repo's docs so the next audit does not raise it again.
- **Look closer**: send it to another refuter with the person's note.

Unclear findings are listed once, with what would settle each. Findings that share one fix
are offered as one log.

## What is filed

- **One log per fix**, not per finding: findings closed by the same change go in one log.
  An **epic** when there are more than three logs.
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
  must not say which request reads another tenant's rows. Details live in the findings file
  and in the logs.
- A kind of finding that appears three times or more is offered as a proposed harness rule.

## Done well looks like

- Every finding names an attacker, what they start with, the steps and what they gain.
  None says "could potentially" or "may allow".
- Every finding has evidence at the entry point, at the missing or wrong check and at the
  effect, each as `file:line` a reader can open.
- Every entry point in the scope appears in the coverage file.
- No finding has a severity without a refuter's verdict.
- Gaps with no gain to an attacker are listed as hardening notes, not as findings.
- The summary's counts add up, and it says what was not checked.
