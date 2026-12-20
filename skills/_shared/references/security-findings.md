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
  runs/<run id>/
    run.json                what ran, where and when            (required)
    findings.jsonl          one finding per line                 (required; empty = found nothing)
    coverage.json           what was read, per entry point       (optional)
    notes.jsonl             hardening notes                      (optional)
    summary.md              the run's summary for a person       (optional)
    work/                   the scanner's own working files      (optional; nobody else reads it)
```

- `<server host>` is the Logbook server's host and port as the harness cache names it
  (`hostDir()` in `skills/harness/scripts/harness-rules.mjs`): `www.logbk.dev`,
  `localhost_3000`. `<board>` is the board's slug. A board can hold several repos, so every
  run and every finding names its repo.
- Folders are `0700`, files `0600`. Every file the store script writes is written whole: a
  temporary file beside it, then a rename, so a reader never sees half a file.
- **Two files, two writers.** A scan only ever changes `findings.json` (through
  `security-store.mjs merge`); a person's decision only ever changes `triage.json`. Neither
  overwrites the other, and a decision outlives every scan.
- Nothing is ever removed from `findings.json`. A run folder may be deleted to save room;
  the kept list keeps what it learnt from it.

### The store script

```
node skills/_shared/scripts/security-store.mjs dir --server <origin> --board <slug>
node skills/_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source <source>
node skills/_shared/scripts/security-store.mjs merge <run folder> [--json]
```

- `dir` prints the board's folder and writes nothing.
- `new-run` makes `runs/<run id>/` (0700) and prints its path. The scanner writes the run's
  files there, then calls `merge`.
- `merge` checks every file of the run, then merges it into `findings.json`. A run already
  merged changes nothing. It refuses (exit 1, nothing written) an invalid file, a file of a
  newer format, a run folder anywhere but `runs/<run id>/` under this folder, and a folder
  inside a git working tree. It sets the run folder's files to 0600 and its folders to 0700.
  It never reads or writes `triage.json`.
- Every command takes `--home <dir>` (default `$HOME`). Exit codes: 0 done, 1 refused,
  3 could not run.

## Versions

`run.json`, `findings.json` and `triage.json` each carry `"version": 1`. The version in
`run.json` covers every file in its run folder. A reader that meets a higher version than it
knows refuses the file with a message ("written by a newer version of the plugin; update")
and never guesses at it. Within a version, keys are only ever added: a reader ignores keys it
does not know, and the store script keeps them.

Times are UTC, written `2026-12-19T10:15:00Z` (milliseconds allowed), so they compare as
strings. Paths are repo paths: relative, `/`-separated, no `..`, never a path on the
person's disk.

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
| `repo` | string | yes | `owner/name` from the repo's origin remote; the folder name when there is none. |
| `commit` | string or null | no | The commit the run read (hex). |
| `depth` | `quick`, `standard`, `deep` or null | no | The audit's depth; null for an importer. |
| `scope.full` | boolean | yes | `true` when the run read the whole repo for its source. Only a full run can mark a finding no longer seen. |
| `scope.paths` | list of repo paths | no | What a partial run read (a pull request's changed files, say). |
| `scope.note` | string | no | One line on the scope, for a person. |
| `started_at`, `ended_at` | time | yes | `ended_at` orders runs; it is not before `started_at`. |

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
  `files-and-storage`, `dependencies`. A reader that meets a kind it does not know shows it as
  written.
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
  entry files but the same sink, which is how the director merges them. (The trial showed
  why: without it, matching on evidence files caught 1 of 8 duplicates.)
- `cwe`: optional.
- `state`, `severity`, `confidence`, `checked`, `reason`, `would_settle`, `fingerprint`: the
  verdict's, below.
- A run holds each fingerprint once: when two findings share one, fold them into one line
  before the run is merged.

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
            "files-and-storage": "not"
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
and `n/a` apart: the trial's lanes used `not` for both, and the count could not tell an
unread route from a route with no files to upload. `notes` is optional, and a non-empty
string when present.

An entry point counts as checked when `access-control` is `examined` and no kind is `not`
or `partly`. The summary's first line is "Checked N of M entry points", followed by how
many were only partly read.

## Hardening notes (`notes.jsonl`)

A gap with no gain to an attacker, or a behaviour that is by design but that the owner may
want to revisit, is one line:

```json
{ "lane": "reports-api", "note": "Any member may delete a report shared with their team", "path": "lib/reports.ts", "line": 120, "owner_decision": true }
```

`lane`, `note` and `owner_decision` (true when only the owner can decide it) are required;
`path` and `line` are optional. Notes are not findings and carry no severity, but they are
kept: in the trial most of the weaknesses the team had already recorded came back through
this channel, and several are decisions only the owner can make (who may delete shared data,
for example). They stay in their run folder; the merge does not copy them.

## The kept list (`findings.json`)

Written only by `security-store.mjs merge`. One entry per finding (repo and fingerprint)
ever reported on this board, sorted by repo, then fingerprint.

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
      "findings": 3
    },
    {
      "id": "20261219T101500Z-logbook-audit-3f2a",
      "source": "logbook-audit",
      "repo": "example-org/reports-app",
      "full": true,
      "commit": "1a2b3c4",
      "depth": "standard",
      "started_at": "2026-12-19T09:40:00Z",
      "ended_at": "2026-12-19T10:15:00Z",
      "findings": 2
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
      "last_run": "20261219T101500Z-logbook-audit-3f2a",
      "seen": true,
      "sources": [
        {
          "source": "logbook-audit",
          "first_seen": "2026-12-12T10:15:00Z",
          "last_seen": "2026-12-19T10:15:00Z",
          "last_run": "20261219T101500Z-logbook-audit-3f2a",
          "seen": true,
          "not_seen_in": null
        }
      ],
      "runs": ["20261212T101500Z-logbook-audit-9c01", "20261219T101500Z-logbook-audit-3f2a"],
      "finding": { "id": "reports-api/export-ignores-team", "kind": "access-control", "...": "the whole line from the run that last reported it" }
    }
  ]
}
```

`runs`: every run merged, in time order (`ended_at`, then `id`), with its `findings` count.

Each entry in `findings`:

| Key | Meaning |
|---|---|
| `repo`, `fingerprint` | Together, the finding's identity on this board. |
| `kind`, `title`, `state`, `severity` | From the newest run that reported it (`severity` null when it had none). |
| `first_seen`, `last_seen` | The `ended_at` of the first and the newest run that reported it. |
| `last_run` | The newest run that reported it; `finding` is that run's line. |
| `seen` | `false` when every source that ever reported it has since had a full run of this repo that did not; `true` otherwise. |
| `sources` | Per source, sorted by name: its own `first_seen`, `last_seen`, `last_run`, `seen`, and `not_seen_in`, the first full run of that source and repo, after its last report, that did not report it (else null). |
| `runs` | Every run that reported it, in time order. |
| `finding` | The whole finding line from `last_run`, unknown keys included. |

How a run is merged:

- A finding not in the list is added. One already there keeps its `first_seen`, gains the
  run, and takes the newest run's title, state, severity and line.
- Only a **full** run marks anything not seen, and only for its own source and repo: a
  finding of that source and repo that the run does not report, and that was last reported
  before it, is `seen: false` for that source. A partial run, another source's run or another
  repo's run changes nothing about it. Reported again later, it is seen again.
- No entry is ever removed.
- Every derived key is worked out from the runs merged so far, so merging runs out of order
  gives the same list. Merging a run whose id is already in `runs` changes nothing; the same
  id with a different `run.json` is refused.
- The whole file is checked before a merge: one of a newer version, or one that does not
  parse, is refused and left as it is.

## The person's decisions (`triage.json`)

Written by the Security tab (and whatever else records a person's decision), never by a
scan. One decision per finding; a finding with no entry is `open`.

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
finding that a scan reports again keeps its decision. A writer replaces `triage.json` the
same way the store does: the whole file, a temporary file then a rename, 0600.
