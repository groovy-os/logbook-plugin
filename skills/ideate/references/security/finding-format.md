# Findings, verdicts and coverage

Three small files, written to the audit's output folder (never into the repo).

Every example below is invented: the paths, names and commit describe no real app.

## A finding (one JSON object per line)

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
  "state": "suspected",
  "lanes": ["reports-api"],
  "commit": "1a2b3c4"
}
```

- `id`: `<map node id>/<short-kebab-slug>`. With no map, `<top folder>/<slug>`.
- `kind`: the file name of the kind it belongs to (`access-control`,
  `sign-in-and-sessions`, `secrets-and-config`, `untrusted-input`, `webhooks-and-outbound`,
  `money`, `agent-surfaces`, `files-and-storage`, `dependencies`).
- `title`: one sentence a person outside the code can read: who can do what.
- `attacker`: one of `stranger`, `signed-in member of another tenant`,
  `member with a lower role`, `holder of a leaked or expired credential`,
  `third party whose text the app stores`, or a short phrase when none fits.
- `steps`: what the attacker does, in order. If you cannot write them, it is not a finding.
- `evidence`: at least the entry point and the missing or wrong check, as `path` and `line`.
- `sink`: `<path>#<function>` where the check is missing or wrong: the one place a fix
  would go. Two lanes that reach the same flaw through different doors cite different
  entry files but the same sink, which is how the director merges them. (The trial showed
  why: without it, matching on evidence files caught 1 of 8 duplicates.)
- `cwe`: optional.
- `state`: `suspected` when a finder writes it.

## A verdict (one JSON object per line)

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

- `state`: `confirmed`, `refuted` or `unclear`. Later states, set outside the audit:
  `proven` (reproduced against a running app), `fixed`, `accepted` (with the person's
  reason).
- `severity`: only on `confirmed`.
- `would_settle`: for `unclear`, what would decide it.
- `fingerprint`: `<kind>:<path>#<function or symbol where the check is missing or wrong>`.
  It does not include a line number, so it survives edits and lets a later audit, or
  another scanner's report, recognise the same finding.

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

## Coverage (`coverage/<lane>.json`, then joined as `coverage.json`)

```json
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
```

Each kind is `examined`, `partly` (the notes say what was left), `not` (it applies and was
not read; the notes say why) or `n/a` (it cannot apply to this entry point). Keep `not`
and `n/a` apart: the trial's lanes used `not` for both, and the count could not tell an
unread route from a route with no files to upload.

An entry point counts as checked when `access-control` is `examined` and no kind is `not`
or `partly`. The summary's first line is "Checked N of M entry points", followed by how
many were only partly read.

## Hardening notes (`notes/<lane>.jsonl`)

A gap with no gain to an attacker, or a behaviour that is by design but that the owner may
want to revisit, is one line: `{ "lane", "note", "path", "line", "owner_decision": true|false }`.
They are not findings and carry no severity, but they are kept: in the trial most of the
weaknesses the team had already recorded came back through this channel, and several are
decisions only the owner can make (who may delete shared data, for example).
