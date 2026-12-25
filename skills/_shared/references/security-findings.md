# Security findings: the folder and its files

Where security findings live on the person's machine, what each file holds, and how a
finished run joins the kept list. The security audit, the importers of other scanners'
results, the pull-request security pass and Flight Deck's Security tab all read and write
these files, so the shapes below are a contract: a key, an allowed value or a rule changes
here, in `skills/_shared/scripts/security-rules.mjs`, and in every reader, together.

Every example below is invented: the app, its paths, names and commits describe no real code.

## Two rules first

- **Findings never go into a repo.** The folder is under the person's home, and the store
  script refuses to write anywhere inside a git working tree.
- **A finding never holds a secret's value.** Name the file, the line and the variable
  (`PAYMENTS_API_KEY in config/payments.ts line 12`), never what it is set to, in every field,
  including `steps`, `evidence[].shows` and notes.

## The folder

```
~/.logbook/security/<server host>/<board>/
  findings.json             the kept list: one entry per finding, across every run
  triage.json               the person's decision per finding
  .merge.lock               held while a merge or a decision is written, and while
                            new-run --id checks its id (readers ignore it)
  .findings.json.*.tmp      a write in progress, renamed over findings.json (readers ignore it)
  runs/<run id>/
    run.json                what ran, where and when            (required)
    findings.jsonl          one finding per line                 (required; empty = found nothing)
    coverage.json           what was read, per entry point       (optional)
    notes.jsonl             hardening notes                      (optional)
    summary.md              the run's summary for a person       (optional)
    work/                   the scanner's own working files      (optional; nobody else reads it)
```

Everything in a run folder is written by a scanner's scripts or its workers, with one
exception: the Logbook audit's director writes `work/doors.md` by hand (how each door of
the app identifies its caller; never a finding). No script reads it and the store never
looks inside `work/`.

- `<server host>` is the Logbook server's host and port as the harness cache names it
  (`hostDir()` in `skills/harness/scripts/harness-rules.mjs`): `www.logbk.dev`,
  `localhost_3000`. `<board>` is the board's slug. A board can hold several repos, so every
  run and every finding names its repo.
- Folders are `0700`, files `0600`. Every file the store script writes is written whole:
  every byte to a temporary file beside it, then a rename, so a reader never sees half a
  file. A write that stops short fails, and nothing is renamed.
- Readers ignore every dot-file in a board's folder: the lock, a lock renamed aside while a
  stale one is taken over, temporary files, and any added later.
- Paths are followed to where they really are: a `.logbook` (or `.logbook/security`) that is
  a symlink works like a plain folder, and one that leads into a git working tree is refused
  like one. Below `.logbook/security`, the server, board, `runs` and run folders must be
  real folders: `new-run` and `merge` both refuse a symlink there, so they always agree on where a
  run is.
- **Two files, two writers.** A scan only ever changes `findings.json` (through
  `security-store.mjs merge`); a person's decision only ever changes `triage.json` (through
  `security-store.mjs decide`, or a writer that follows its rule, under **Writing a
  decision**). Neither overwrites the other, and a decision outlives every scan.
- Nothing is ever removed from `findings.json`. A run folder may be deleted to save room;
  the kept list keeps what it learnt from it.

### The store script

```
node skills/_shared/scripts/security-store.mjs dir --server <origin> --board <slug>
node skills/_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source <source> [--id <run id>] [--json]
node skills/_shared/scripts/security-store.mjs merge <run folder> [--json]
node skills/_shared/scripts/security-store.mjs decide --server <origin> --board <slug> --repo <owner/name> \
    --fingerprint <fp> --decision open|filed|accepted|not-a-problem \
    [--log <ref>] [--reason <text>] --by <name> [--at <time>] [--json]
```

- `dir` prints the board's folder and writes nothing.
- `new-run` makes `runs/<run id>/` (0700) and prints its path. The scanner writes the run's
  files there, then calls `merge`. `--id` names the run (an importer names it after its
  report); without it the id is the time, the source and 4 hex. An `--id` that
  `findings.json` already lists is refused (exit 1), under the merge's lock: a merged run's
  folder is never handed out again. An id not yet merged (an import cut short) gives back
  its folder. With `--json`, it prints `{"merged": false, "id", "run": <folder>}`, or, when
  refused for that reason, `{"merged": true, "id", "report_sha256"}`.
  An audit run made by the ideate session is kept with that session's own
  `security-run.mjs store`, which writes the run's files again from its ledger and then
  calls `merge`.
- `merge` checks every file of the run, then merges it into `findings.json`. A run already
  merged changes nothing. It refuses (exit 1, nothing written or changed) an invalid file, a
  file of a newer format, a run id already merged with another `run.json` or other findings,
  a run folder anywhere but `runs/<run id>/` under this folder, and a folder inside a git
  working tree. Once it has nothing left to refuse, it sets the run folder's files to 0600
  and its folders to 0700. A kind it does not know is a warning on stderr, never a refusal.
  One merge runs at a time per folder (`.merge.lock`; a lock left by a merge that died is
  taken over after two minutes). It never reads or writes `triage.json`.
- `decide` records one person's decision in `triage.json`, by the rule under **Writing a
  decision**. It refuses (exit 1, nothing written) a decision the table under **The
  person's decisions** does not allow, a `--log` on anything but `filed`, a finding that
  `findings.json` does not hold (or a board with no `findings.json`), a `triage.json` or
  `findings.json` that does not parse, breaks its rules or is of a newer format, and a folder
  inside a git working tree. The same decision recorded again changes nothing (exit 0,
  "unchanged"). `--at` defaults to now. It never changes `findings.json`.
- Every command takes `--home <dir>` (default `$HOME`). Exit codes: 0 done, 1 refused,
  3 could not run (a missing or unknown argument, the lock held past ten seconds, a write
  that failed).

## Versions

`run.json`, `findings.json` and `triage.json` each carry `"version": 1`. The version in
`run.json` covers every file in its run folder. A reader that meets a higher version than it
knows refuses the file with a message ("written by a newer version of the plugin; update")
and never guesses at it. Within a version, keys are only ever added: a reader ignores keys it
does not know, and the store script keeps them.

Times are UTC, written `2026-12-19T10:15:00Z`, with up to three digits of fraction
(`2026-12-19T10:15:00.250Z`). They are compared as instants, never as strings
(`10:15:00.250Z` is after `10:15:00Z`, though it sorts before it as text). A date or a clock
time that does not exist (30 February, 24:00) is refused. Paths are repo paths: relative,
`/`-separated, no `..`, never a path on the person's disk.

**Kinds are an open set.** A kind this version does not know is kept as it is and reported
as a warning, in a run and in `findings.json`, never refused: a newer plugin that adds a kind
never stops an older one from merging. Adding a kind is not a version change.

## `run.json`

```json
{
  "version": 1,
  "id": "20261219T101500Z-logbook-audit-3f2a",
  "source": "logbook-audit",
  "repo": "example-org/reports-app",
  "commit": "1a2b3c4",
  "depth": "standard",
  "scope": { "full": true },
  "started_at": "2026-12-19T09:40:00Z",
  "ended_at": "2026-12-19T10:15:00Z"
}
```

| Key | Type | Required | Meaning |
|---|---|---|---|
| `version` | `1` | yes | The format. |
| `id` | string | yes | The run folder's name, exactly. `[A-Za-z0-9][A-Za-z0-9._-]{0,99}`; `new-run` makes `<time>-<source>-<4 hex>`. |
| `source` | string | yes | What produced the run: `logbook-audit` for the audit, `logbook-pr-pass` for the pull-request pass, an importer's own name for another scanner's results. `[a-z0-9][a-z0-9.-]{0,63}`. |
| `repo` | string | yes | `owner/name` from the repo's origin remote; the folder name when there is none. See the known limit under the kept list. |
| `commit` | string or null | no | The commit the run read (hex). |
| `depth` | `quick`, `standard`, `deep` or null | no | The audit's depth; null for an importer. |
| `scope.full` | boolean | yes | Whether the run covered all of the repo. See below. |
| `scope.paths` | list of repo paths | no | What a partial run read (a pull request's changed files, say). |
| `scope.note` | string | no | One line on the scope, for a person. |
| `started_at`, `ended_at` | time | yes | `ended_at` orders runs; it is not before `started_at`. The audit writes both to the millisecond, so a closer look that ends in the same second as the audit it re-read still comes after it; only runs ending in the same millisecond fall back to their ids. |
| `report_sha256` | 64 hex | no | An importer's digest of the report it read (see "Importing another scanner's results"). Kept in the run's entry in `findings.json`. |

**What "full" means.** `scope.full` is `true` only when the run covered every part of the
repo **and** every kind. Only a full run can mark a finding no longer seen, so a run that
skipped a folder or a kind must say `false`, or it would mark what it never looked at as
gone. A writer sets `true` only on proof, never because nothing said otherwise. A quick
audit is not full: it never marks anything not seen. A partial run (a pull request's
changed files, a quick audit, an importer that scanned one folder) only adds.

**The audit's full runs.** An audit run (`source: logbook-audit`) is full only when it read
every entry point of the map and every kind, each by the lane that owns it, with nothing
given up and the map unchanged during the run: the rule, sign by sign, is in
`skills/ideate/references/security/audit.md`, **The audit's rule for a full run**.

## A finding (`findings.jsonl`, one JSON object per line)

The audit's finders write a finding, its checker writes a verdict (below), and the run's
`findings.jsonl` holds the two joined: one line per finding, the finding's keys and its
verdict's keys together. An importer writes the same line from the other scanner's result.

```json
{
  "id": "reports-api/export-ignores-team",
  "kind": "access-control",
  "title": "A member of one team can read another team's reports by passing its team id",
  "node": "reports-api",
  "attacker": "signed-in member of another tenant",
  "starts_with": "their own session and a team id",
  "steps": [
    "Call GET /api/reports?team=<id> with their own session",
    "The route loads the reports by team id without checking the caller's team"
  ],
  "gain": "reads another team's reports",
  "evidence": [
    { "path": "app/api/reports/route.ts", "line": 31, "shows": "team id taken from the query" },
    { "path": "lib/reports.ts", "line": 88, "shows": "query filters by team id only" }
  ],
  "sink": "lib/reports.ts#loadReports",
  "would_disprove": "a membership check inside loadReports, or in the session helper",
  "cwe": "CWE-639",
  "lanes": ["reports-api"],
  "commit": "1a2b3c4",
  "state": "confirmed",
  "severity": "high",
  "confidence": "high",
  "checked": [
    { "path": "lib/session.ts", "line": 52, "shows": "the session helper sets the user, not the team" }
  ],
  "reason": "No guard between the route and the query; reports are not public by design.",
  "would_settle": null,
  "fingerprint": "access-control:lib/reports.ts#loadReports"
}
```

Required by the store (an importer may have no more than these): `id`, `kind`, `title`,
`state`, `fingerprint`, and `severity` when `state` is `confirmed` or `proven`. The audit
writes every key in the example. Keys the store checks when present: `sink`, `severity`,
`confidence`, `steps`, `evidence`, `checked`, `lanes`.

- `id`: `<map node id>/<short-kebab-slug>`. With no map, `<top folder>/<slug>`. Unique within
  the run; it is the run's name for the finding, not its identity across runs (that is the
  fingerprint).
- `kind`: one of `access-control`, `sign-in-and-sessions`, `secrets-and-config`,
  `untrusted-input`, `webhooks-and-outbound`, `money`, `agent-surfaces`,
  `files-and-storage`, `dependencies`, or `other` when none fits (an importer's result it
  cannot place, say). Any kind is lower-case letters, digits and `-`. A kind this version
  does not know is kept and warned about (see Versions); a reader shows it as written.
- `title`: one sentence a person outside the code can read: who can do what.
- `attacker`: one of `stranger`, `signed-in member of another tenant`,
  `member with a lower role`, `holder of a leaked or expired credential`,
  `third party whose text the app stores`, or a short phrase when none fits.
- `steps`: what the attacker does, in order. For the audit, if you cannot write them, it is
  not a finding.
- `evidence`: at least the entry point and the missing or wrong check, as `path` and `line`
  (`shows` says what the line shows).
- `sink`: `<path>#<function>` where the check is missing or wrong: the one place a fix
  would go. Two lanes that reach the same flaw through different doors cite different
  entry files but the same sink, which is how the director merges them. Matching on evidence
  files instead misses most duplicates.
- `cwe`: optional.
- `state`, `severity`, `confidence`, `checked`, `reason`, `would_settle`, `fingerprint`: the
  verdict's, below.
- A run holds each `id` once and each fingerprint once: when two findings share a
  fingerprint, fold them into one line before the run is merged. A run that repeats either
  is refused, with the two lines named.

## A verdict

The checker's answer on one finding, joined by `id` into the finding's line.

```json
{
  "id": "reports-api/export-ignores-team",
  "state": "confirmed",
  "severity": "high",
  "confidence": "high",
  "checked": [
    { "path": "lib/session.ts", "line": 52, "shows": "the session helper sets the user, not the team" }
  ],
  "reason": "No guard between the route and the query; reports are not public by design.",
  "would_settle": null,
  "fingerprint": "access-control:lib/reports.ts#loadReports"
}
```

- `state`, the scanner's state:
  - `suspected`: a finder wrote it and nothing has checked it (and an imported result its
    scanner did not verify).
  - `confirmed`, `refuted` or `unclear`: the checker's verdict.
  - `proven`: reproduced against a running app.
  - A person's decision (accepted, filed, not a problem) is not a state: it is in
    `triage.json`. That a finding is gone is not a state either: a full run that no longer
    reports it marks it not seen in `findings.json`.
- `severity`: required on `confirmed` and `proven`. An imported result may carry its
  scanner's grade on any state; the audit writes one only on `confirmed`.
- `confidence`: `high`, `medium` or `low`.
- `would_settle`: for `unclear`, what would decide it.
- `fingerprint`: `<kind>:<path>#<function or symbol where the check is missing or wrong>`,
  which is `<kind>:<sink>` when the finding has a sink (the store checks they agree). It
  does not include a line number, so it survives edits and lets a later audit, or another
  scanner's report, recognise the same finding. Within a board, a finding is its repo and
  its fingerprint: the same fingerprint in two repos is two findings.

## Severity

Grade by who can do it and what they gain, not by how alarming the kind sounds.

| Level | Meaning |
|---|---|
| `critical` | A stranger, with no account, can read or change other people's data, take over an account, or run code on the server. |
| `high` | Any signed-in user can read or change another tenant's or another user's data; or one leaked low-value credential opens far more than it should; or money or paid service can be taken. |
| `medium` | It needs an unusual position (a member exceeding their role inside their own tenant, a specific earlier step, a narrow time window), or the gain is limited. |
| `low` | A real but small gain: a detail leaked, a limit that can be stretched. |

A gap with no gain to an attacker has no severity. It is a hardening note.

When more than a quarter of the confirmed findings are `critical` or `high`, grade them
again: when everything is high, nothing is.

## Coverage (`coverage.json`)

The audit's lanes each write their own part; the run's `coverage.json` joins them.

```json
{
  "lanes": [
    {
      "lane": "reports-api",
      "entry_points": [
        {
          "node": "reports-api",
          "kinds": {
            "access-control": "examined",
            "sign-in-and-sessions": "examined",
            "untrusted-input": "partly",
            "files-and-storage": "n/a"
          },
          "notes": "untrusted-input: the export route was not read. files-and-storage: no files here."
        }
      ]
    }
  ]
}
```

Each kind is `examined`, `partly` (the notes say what was left), `not` (it applies and was
not read; the notes say why) or `n/a` (it cannot apply to this entry point). Keep `not`
and `n/a` apart: with one word for both, the count cannot tell an unread route from a route
with no files to upload. `notes` is optional, and a non-empty
string when present.

A lane that reads the whole repo rather than entry points (the audit's *secrets and
configuration* and *dependencies and build* lanes) records it on the node `"*"`, with its
kind: `{ "node": "*", "kinds": { "dependencies": "examined" } }`.

An entry point counts as **checked** by the audit's rule (**The audit's full runs**, above):
silence never counts, a mark counts only from the lane that owns that entry point and kind,
and an `n/a` counts only with a reason in `notes` in the form `<kind>: <reason>`
(`"files-and-storage: no files here."`). The summary's first line is "Checked N of M entry
points", followed by how many were only partly read; it never counts more than that rule
allows.

## Hardening notes (`notes.jsonl`)

A gap with no gain to an attacker, or a behaviour that is by design but that the owner may
want to revisit, is one line:

```json
{ "lane": "reports-api", "note": "Any member may delete a report shared with their team", "path": "lib/reports.ts", "line": 120, "owner_decision": true }
```

`lane`, `note` and `owner_decision` (true when only the owner can decide it) are required;
`path` and `line` are optional. Notes are not findings and carry no severity, but they are
kept: weaknesses a team already knows about tend to come back through this channel, and
several are decisions only the owner can make (who may delete shared data, for example). They stay in their run folder; the merge does not copy them.

## Importing another scanner's results

`security-import.mjs` turns a Claude Security report folder, or any SARIF 2.1.0 file, into a
run, and merges it like any other:

```
node skills/_shared/scripts/security-import.mjs <CLAUDE-SECURITY-<timestamp> folder> --server <origin> --board <slug>
node skills/_shared/scripts/security-import.mjs --sarif <file> --server <origin> --board <slug>
    [--repo <owner/name>] [--repo-dir <path>] [--home <dir>] [--json]
```

It never reads or writes `findings.json`. It asks the store for a run folder with
`new-run --id --json`, writes `run.json` and `findings.jsonl` there whole (a temporary file,
then a rename, so a symlink left in the folder is replaced, never followed), and calls
`merge`. The repo is `--repo-dir`, else the git working tree holding the report, else the
folder the report sits in (for a SARIF file as for a report folder); it is named by `--repo`,
else its origin remote, else (SARIF) the log's `versionControlProvenance`, else its folder
name. Exit codes as the store's: 0 done (a report imported before is "already imported"), 1
refused, 3 could not run. Results it leaves out are warnings on stderr.

### The run

- **Its id is the report's own.** `<source>-<report id>-<6 hex>`: the report id is the
  scanner's own (Claude Security's `scan_id`, a SARIF run's `automationDetails.guid`), else 16
  hex of the report's digest; the 6 hex are a digest of the repo, so one report imported for
  two repos is two runs. Never a time the file system gave: a report touched, copied or
  downloaded again is the same run. `run.json` also carries `scan_id` (the scanner's id, when
  there is one) and `report_sha256`, the report's digest.
- **The report's digest** is the SHA-256 of its parsed content in canonical form (as for
  `run_sha256`): for Claude Security, every JSONL record and the stamp without
  `generated_at` and `duration_s` (the same findings rendered again are the same report); for
  SARIF, the SARIF run.
- **Importing a report again.** When the store says the run is already merged, the digests
  decide: the same digest is "already imported", exit 0, and nothing is written; another
  digest is refused (exit 1): the report changed since it was imported, and a merged run is
  never rewritten. To bring in new results, scan again (the new report has its own scan id)
  and import that, or put the edited report back as it was.
- **Claude Security.** `source` is `claude-security`. `commit` and `dirty` come from the
  stamp's `revision` (`dirty` is a key only importers write: whether the scanned tree had
  changes not in `commit`; null when unknown). `ended_at` is its `generated_at`,
  `started_at` that less `duration_s`. A stamp whose mode is not a scan (an attack surface
  analysis, a triage) is refused, and so is a folder with no stamp (an unfinished report).
  The JSONL's `file` is relative to the scan's root: the stamp's `scan_prefix` is put in front
  of it.
- **When a Claude Security run is full.** `scope.full` is `true` only when every one of
  these holds, and a sign that is missing counts against it:
  - the stamp's `mode` is `scan.full` and its `verification.status` is `verified`;
  - it scanned the whole repo: `scan_prefix` empty and `scope` empty;
  - its `run_shape` skipped no component (`skipped_components` empty), its
    `completeness_check_outcome` is `checked`, no top-level folder is unaccounted for
    (`unaccounted_top_level_dirs` empty) and no `inventory_fallback` was used (the key is
    there and `null`);
  - its `research_coverage` names no file not reached and none in no account
    (`not_reached` and `unaccounted` 0), and its `capped` is `false`. `capped` means the
    researchers' list of files was cut short, not the scan; but a cut list's counts cannot show
    that every file was read;
  - the importer left out no row (an unknown severity, a file outside the repo, no id). A row
    left out would otherwise be marked no longer seen; the warning says so.

  Anything less only adds.
- **SARIF.** One run per SARIF run (a log can hold several tools). `source` is the tool's
  `driver.name` in lower case with `-` for anything else (`ExampleLint Security` →
  `examplelint-security`; `sarif` when nothing is left). `commit` is the first
  `versionControlProvenance.revisionId`, `dirty` null. Times are the first invocation's
  `startTimeUtc` and `endTimeUtc`, else the file's own time (only the times: never the id).
  `scope.full` is always `false`: a SARIF log does not say what was not read.
- **A SARIF result's rule** is looked up as SARIF 2.1.0 says: in the tool component
  `result.rule.toolComponent` names (by index into `tool.extensions`, by guid or by name; the
  driver when it names none), at `rule.index`, else `ruleIndex`. A rule found there whose id
  is not the result's `ruleId` is not taken: the id is looked up in that component, then in
  the driver and every extension.

### A finding

| Store key | Claude Security | SARIF |
|---|---|---|
| `id` | `id`, kept | `guid`, else `<ruleId>@<path>:<line>` |
| `kind` | from `cwe_id`, then `other_cwe_ids` (table below) | from the CWEs in the rule's and result's `tags` (`external/cwe/cwe-089`) or CWE relationships (table below) |
| `title` | `title` | the rule's `shortDescription`, else its `name`, else the message's first sentence |
| `state` | `confirmed` (`suspected` when the stamp's `verification.status` is `unverified`) | `suspected` |
| `severity` | `severity`, lower-cased | `security-severity` as GitHub grades it (9 and up `critical`, 7 `high`, 4 `medium`, above 0 `low`), else `level`: `error` `high`, `warning` (the default) `medium`, `note` `low`, `none` none |
| `confidence` | `confidence` | the rule's `precision`: `very-high` and `high` `high`, `medium`, `low` |
| `sink` | `<file>#<symbol>` | `<uri>#<first logical location>` |
| `node` | the map node whose `paths` hold the file, else null | the same |
| `cwe`, `other_cwes` | `cwe_id`, `other_cwe_ids` | the first CWE, the rest |
| `evidence` | the file and line, then each `also_at` entry's | the location, then each folded result's |
| `also_at` | the `also_at` entries: `id`, `path`, `line`, `title`, `cwe`, `severity`, `recommendation`, `scanner_id` | the folded results |
| `impact`, `description`, `scenario`, `preconditions`, `recommendation` | `impact`, `description`, `exploit_scenario`, `preconditions`, `recommendation` | `description` from the message, `recommendation` from the rule's `help` |
| `category`, `scanner_id`, `rule` | `category`, `claudeSecurityPluginFindingId` | `rule` is the `ruleId` |
| `snippet` | `snippet`, unless it holds a secret | the region's `snippet`, unless it holds a secret |
| `commit` | the run's | the run's |

- **States.** Every finding Claude Security reports has passed its own panel of verifiers,
  so it is `confirmed`, whatever its `confidence`: that is how sure the panel was, and it
  stays in `confidence`. A SARIF result is what a tool matched, not a verdict, so it is
  `suspected`, and a bare `suspected` never replaces a verdict another source gave.
- **Left out of SARIF:** results whose `kind` is not a failure (`pass`, `notApplicable`,
  `informational`; `open` and `review` are kept), results a suppression accepted, results
  whose `baselineState` is `absent`, and results with no file inside the repo. A relative URI
  is read from the repo's top (a `%SRCROOT%`-style base is where the tool's checkout was, and
  is not followed); a `file:` URI is made relative to the repo, or left out when it is outside.
- **Each `also_at` entry is another place**, on its parent's `evidence` and `also_at`, never
  a finding of its own: Claude Security folded it there because it is the same flaw.
- **A sink with no symbol.** When the scanner names no function, the sink's symbol is the
  rule in brackets: `lib/files.ts#(js/path-injection)`, `config/app.ts#(CWE-16)`. So two
  rules in one file stay two findings, and one rule's results in one file are one.
- **Paths.** Made relative to the repo, `./` and inner `..` folded; whitespace, `#`, `%` and
  `\` written `%XX`, so any file name makes a sink. A file outside the repo is left out.
- **Secrets.** A finding never holds a secret's value. A snippet is dropped when it holds a
  value shaped like a key, token, private key or `name = "value"` assignment, and always for a
  credential CWE (256, 257, 259, 260, 312, 313, 315, 321, 522, 532, 547, 798): the file, the
  line and the symbol stay. In every other text the importer carries, such a value is
  replaced by `[withheld]`.

### The fingerprint: from the report alone

A finding's fingerprint is `<kind>:<sink>`, both from the report: the importer never looks at
what is already listed to choose it, so the kept list is the same whatever order reports are
imported in.

- **The same kind at the same sink** as an entry already listed is that entry: it gains the
  run, and shows both sources. One weakness reported by two scanners, or by a scanner and the
  audit, under the same kind, is one entry.
- **Another kind at the same sink** is an entry of its own. Two different weaknesses in one
  function are two entries; and the same weakness that two scanners label with two different
  kinds appears as two entries at one sink. Showing the entries that share a sink together is
  for the reader (the Security tab), not the importer.
- **Within one report**, rows of the same kind at the same sink are one finding: folded into
  one line, the higher severity (then confidence) speaking, the others kept as places in
  `evidence` and `also_at`. Rows of different kinds never fold.

### Kind from CWE

A finding's kind is that of the first of its CWEs listed here; `other` when none is.
`money` has no CWE: a scanner's result is never placed there. The importer holds the same
table (`CWE_KINDS` in `security-import.mjs`), and a test keeps the two equal.

| Kind | CWEs |
|---|---|
| `access-control` | 200, 250, 266, 267, 268, 269, 270, 271, 272, 273, 274, 276, 280, 281, 284, 285, 359, 425, 566, 639, 648, 668, 732, 862, 863, 915, 1220 |
| `sign-in-and-sessions` | 287, 288, 289, 290, 294, 302, 303, 304, 305, 306, 307, 308, 352, 384, 521, 565, 613, 614, 620, 640, 916, 1004, 1275, 1390, 1391 |
| `secrets-and-config` | 11, 16, 209, 215, 256, 257, 259, 260, 311, 312, 313, 315, 319, 321, 326, 327, 328, 330, 331, 335, 338, 489, 497, 522, 532, 538, 547, 798, 922, 942, 1021, 1188 |
| `untrusted-input` | 20, 74, 75, 77, 78, 79, 80, 83, 87, 88, 89, 90, 91, 93, 94, 95, 96, 113, 116, 117, 134, 138, 150, 159, 470, 502, 601, 611, 643, 652, 776, 838, 917, 943, 1236, 1284, 1321, 1333 |
| `webhooks-and-outbound` | 295, 297, 345, 346, 347, 354, 441, 610, 918, 924, 940 |
| `files-and-storage` | 22, 23, 24, 35, 36, 41, 59, 61, 62, 73, 377, 379, 434, 552 |
| `dependencies` | 426, 427, 428, 494, 829, 830, 937, 1035, 1104, 1357, 1395 |
| `agent-surfaces` | 1039, 1426, 1427 |

Memory-safety, resource-exhaustion and numeric CWEs (buffer overflows, use after free,
uncontrolled resource consumption, integer overflow) are `other`: none of the kinds above is
about them.

## The kept list (`findings.json`)

Written only by `security-store.mjs merge`. One entry per finding (repo and fingerprint)
ever reported on this board, sorted by repo, then fingerprint. In this example the audit
confirmed a finding, and a week later another scanner's partial run reported the same
fingerprint without a verdict:

```json
{
  "version": 1,
  "runs": [
    {
      "id": "20261212T101500Z-logbook-audit-9c01",
      "source": "logbook-audit",
      "repo": "example-org/reports-app",
      "full": true,
      "commit": "0f9e8d7",
      "depth": "standard",
      "started_at": "2026-12-12T09:40:00Z",
      "ended_at": "2026-12-12T10:15:00Z",
      "findings": 1,
      "run_sha256": "6507cefd58874fe451c4bd3444fff8e24d92ab4b66e85f2751bb76984e3a9b51",
      "findings_sha256": "434fc4e5d5d66abdbaa05e0364eda59778c43c0a1bb5fdbb8eac292e3f8e3ea6"
    },
    {
      "id": "20261219T101500Z-example-scanner-3f2a",
      "source": "example-scanner",
      "repo": "example-org/reports-app",
      "full": false,
      "commit": "1a2b3c4",
      "depth": null,
      "started_at": "2026-12-19T09:40:00Z",
      "ended_at": "2026-12-19T10:15:00Z",
      "findings": 1,
      "run_sha256": "316770470d37198c38dc27b1caa6b664df598dbd91b5dfe48f730095fa23c285",
      "findings_sha256": "7a800ad12f1b456a674919ba74253b5ddf4f1b4255e881604159ab866a11c8f4"
    }
  ],
  "findings": [
    {
      "repo": "example-org/reports-app",
      "fingerprint": "access-control:lib/reports.ts#loadReports",
      "kind": "access-control",
      "title": "A member of one team can read another team's reports by passing its team id",
      "state": "confirmed",
      "severity": "high",
      "first_seen": "2026-12-12T10:15:00Z",
      "last_seen": "2026-12-19T10:15:00Z",
      "last_run": "20261219T101500Z-example-scanner-3f2a",
      "finding_run": "20261212T101500Z-logbook-audit-9c01",
      "seen": true,
      "sources": [
        {
          "source": "example-scanner",
          "state": "suspected",
          "severity": null,
          "first_seen": "2026-12-19T10:15:00Z",
          "last_seen": "2026-12-19T10:15:00Z",
          "last_run": "20261219T101500Z-example-scanner-3f2a",
          "seen": true,
          "not_seen_in": null
        },
        {
          "source": "logbook-audit",
          "state": "confirmed",
          "severity": "high",
          "first_seen": "2026-12-12T10:15:00Z",
          "last_seen": "2026-12-12T10:15:00Z",
          "last_run": "20261212T101500Z-logbook-audit-9c01",
          "seen": true,
          "not_seen_in": null
        }
      ],
      "runs": [
        "20261212T101500Z-logbook-audit-9c01",
        "20261219T101500Z-example-scanner-3f2a"
      ],
      "finding": {
        "id": "reports-api/export-ignores-team",
        "kind": "access-control",
        "...": "the whole line from finding_run"
      }
    }
  ]
}
```

Each entry in `runs`, one per run merged, in time order (`ended_at` as an instant, then `id`):
`id`, `source`, `repo`, `full` (the run's `scope.full`), `commit`, `depth`, `started_at`,
`ended_at`, `findings` (how many lines the run had), and `run_sha256` and `findings_sha256`,
the digests that catch a reused run id, and `report_sha256` when the run's `run.json` has one.

**The digests.** `run_sha256` is the SHA-256, as 64 lower-case hex digits, of `run.json`'s
parsed value in canonical form; `findings_sha256` is the same of the run's findings as one
array, in file order. The canonical form is RFC 8785 (JSON Canonicalization Scheme): object
keys sorted at every level by their UTF-16 code units, arrays in their given order, no
whitespace, strings and numbers serialised as ECMAScript's `JSON.stringify` does, encoded as
UTF-8. So a `run.json` rewritten with its keys in another order or spaced differently is the
same run; a changed value, or findings in another order, is not.

Only `merge` writes and checks the digests. Every other reader treats both as opaque text:
it never recomputes or validates them. Both are required keys of version 1: a kept list with
a run that lacks either is refused, with one error naming that run.

Each entry in `findings`:

| Key | Meaning |
|---|---|
| `repo`, `fingerprint` | Together, the finding's identity on this board. Listed once; a file that lists one twice is refused, naming both. |
| `kind`, `title`, `state`, `severity` | From the report that speaks for the finding (below); `severity` null when it had none. |
| `first_seen`, `last_seen` | The `ended_at` of the earliest and the newest run that reported it. |
| `last_run` | The newest run that reported it. |
| `finding_run` | The run whose report speaks for the finding; `finding` is its line. |
| `seen` | `false` when every source that ever reported it has since had a full run of this repo that did not; `true` otherwise. |
| `sources` | Per source, sorted by name: that source's own newest `state` and `severity`, its `first_seen`, `last_seen`, `last_run`, `seen`, and `not_seen_in`, the first full run of that source and repo, after its last report, that did not report it (else null). |
| `runs` | Every run that reported it, in time order. |
| `finding` | The whole finding line from `finding_run`, unknown keys included. |

**Which report speaks for a finding.** The newest report that carries a verdict
(`confirmed`, `refuted`, `unclear` or `proven`), from any source. Only when no source has
given a verdict does the newest bare `suspected` report speak. So a scanner that reports as
`suspected` a finding the audit confirmed never turns it back into a suspicion: the entry
stays `confirmed` with its severity, and the scanner's own word is in its `sources` entry. A
newer verdict does replace an older one (a later audit that refutes it, say).

How a run is merged:

- A finding not in the list is added. One already there gains the run; its `first_seen` is
  the earliest run that reported it, so it moves only when an older run is merged late.
- Only a **full** run marks anything not seen, and only for its own source and repo: a
  finding of that source and repo that the run does not report, and that was last reported
  before it, is `seen: false` for that source. A partial run, another source's run or another
  repo's run changes nothing about it. Reported again later, it is seen again.
- No entry is ever removed.
- Every derived key is worked out from the runs merged so far, so merging runs out of order
  gives the same list. Merging a run whose id is already in `runs` with the same `run.json`
  and the same findings changes nothing; the same id with any other `run.json` (a note or an
  unknown key included) or other findings is refused.
- The whole file is checked before a merge: one of a newer version, one that does not parse,
  or one that lists a finding or a run twice, is refused and left as it is. A kind it does not
  know is a warning.

**Known limit: a repo is its `owner/name`.** A finding's identity is its repo's `owner/name`
(or its folder name, with no origin remote) and its fingerprint. Two repos with the same
`owner/name` on two git hosts, or two clones with no origin and the same folder name, on one
board, would share entries and decisions. That is rare; a later version can add the host.

## The person's decisions (`triage.json`)

Written by `security-store.mjs decide` (the audit's triage uses it) and by the Security tab,
each following **Writing a decision** below; never by a scan. One decision per finding; a
finding with no entry is `open`.

```json
{
  "version": 1,
  "decisions": [
    {
      "repo": "example-org/reports-app",
      "fingerprint": "access-control:lib/reports.ts#loadReports",
      "decision": "filed",
      "log": "LOG-12",
      "by": "Sam Rivera",
      "at": "2026-12-19T11:02:00Z"
    },
    {
      "repo": "example-org/reports-app",
      "fingerprint": "secrets-and-config:config/mail.ts#transport",
      "decision": "accepted",
      "reason": "Local mail catcher only; never deployed.",
      "by": "Sam Rivera",
      "at": "2026-12-19T11:05:00Z"
    }
  ]
}
```

| Key | Type | Required | Meaning |
|---|---|---|---|
| `repo`, `fingerprint` | string | yes | The finding, as in `findings.json`. One entry per pair. |
| `decision` | `open`, `filed`, `accepted`, `not-a-problem` | yes | `filed`: a fix log exists. `accepted`: a real risk the person chose to keep. `not-a-problem`: the person judged the finding wrong. `open`: reopened, or not decided yet. |
| `log` | string | with `filed` | The fix log's ref on this board, like `LOG-12`. |
| `reason` | string | with `accepted` and `not-a-problem` | Why, in the person's words. |
| `by` | string | yes | Who decided: the person's name as Logbook shows it. |
| `at` | time | yes | When. |

A decision is about the finding, not a run: it stays whatever later scans say, and a
finding that a scan reports again keeps its decision.

### Writing a decision

Every writer of `triage.json`, in any language, records one decision in these steps, in this
order. `<folder>` is the board's folder, `~/.logbook/security/<server host>/<board>/`.

1. **Check the decision** against the table above: `repo`, `fingerprint`, `decision`, `by`
   and `at` present and well formed, `log` with `filed` (and only with `filed`), `reason`
   with `accepted` and `not-a-problem`. If it fails, stop: write nothing.
2. **Refuse a folder inside a git working tree.** Starting from `<folder>`'s real path (for
   a folder not made yet, its nearest existing parent's), go up one directory at a time to
   the root: if any of them holds a `.git` entry (a folder or a file), stop: write nothing.
   Findings and decisions never go into a repo.
3. **Take the lock**, the same one `merge` takes: create `<folder>/.merge.lock` exclusively
   (it must not exist; `O_CREAT | O_EXCL`), mode 0600, holding a token no other writer
   could hold (the process id, a `.`, 16 random hex digits, a newline). If it exists:
   - when its modification time is more than two minutes old, it was left by a writer that
     died. Read its content, rename it to `<folder>/.merge.lock.<8 random hex>.stale`, and
     read the renamed file: if the content differs from what you read, it was a fresh lock
     taken in between, so hard-link it back to `.merge.lock` (a failure there means a third
     writer holds the lock now). Delete the renamed file either way, and try again;
   - otherwise wait 100 ms and try again, for at most ten seconds in all; then give up
     without writing anything.
4. **Read `findings.json`** and check all of it, as `merge` keeps it (`checkKept` in
   `security-rules.mjs`):
   - it exists, parses, and its `version` is 1;
   - `runs` is a list; every run carries an `id` in the run-id form, a `source`, a `repo`,
     `full` as a boolean, a real `ended_at`, and `run_sha256` and `findings_sha256` of 64
     lowercase hex digits each; no `id` is listed twice;
   - `findings` is a list; every entry carries a `repo`, a well-formed `fingerprint`, a
     non-empty `runs` naming only runs in `runs` (`last_run` and `finding_run` among
     them), an object `finding` and a well-formed `kind`; no `repo` and `fingerprint` is
     listed twice;
   - it lists an entry with the decision's `repo` and `fingerprint`: a decision is only
     ever on a finding the kept list holds.

   If any of it fails, stop: release the lock, write nothing.
5. **Read `triage.json`.** Missing means `{ "version": 1, "decisions": [] }`. One that does
   not parse, has a `version` other than 1 (a higher one: "written by a newer version"), or
   breaks the table's rules (two entries for one finding, say) is left as it is: stop,
   release the lock, write nothing.
6. **Change it.** If an entry has the same `repo` and `fingerprint` and the same
   `decision`, `log`, `reason` and `by` (a key absent on one side counts as equal only when
   it is absent or null on the other), nothing changes: keep its `at`, write nothing, go to
   step 8. Otherwise remove that entry, if there is one (all of it, keys you do not know
   included: the new decision replaces it whole), and add the new one. Keep every other
   entry exactly as read, unknown keys included, and every top-level key as read. Sort
   `decisions` by `repo`, then `fingerprint`, comparing strings by UTF-16 code units.
7. **Write the whole file**: create `<folder>/.triage.json.<unique>.tmp` exclusively with
   mode 0600, write every byte of the JSON (`decide` writes two-space indentation and a
   final newline; readers must not depend on the layout), flush it to disk (`fsync`), close
   it, then rename it over `<folder>/triage.json`. If any write comes up short or fails,
   delete the temporary file and leave `triage.json` as it was.
8. **Release the lock**: delete `.merge.lock` only if it still holds your token.

A writer that follows these steps never loses another's decision and never leaves half a
file, whichever of `merge`, `decide` and the Security tab runs at the same moment.
