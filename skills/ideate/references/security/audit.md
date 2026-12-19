# The security audit

How the `security` mode finds, challenges and grades findings. You are the **director**: you
set the scope, hand out lanes, merge the reports and write the files. Workers read code and
report; they never talk to the person and never write the findings file.

## Ground rules

These go, word for word, into every worker's brief.

- **Read only.** Never run the app, its tests or its scripts. Never send a request to any
  address. Never install anything.
- **This repo only.** Do not read other projects, and do not report on vendored or installed
  third-party code except to understand this repo's own code.
- **Never invoke `security`, `secret-tool` or any real secret store, even with fake paths or
  `-i`.** Do not read keychains, password managers or a home-folder credentials file.
- **Never write out a secret's value**, in a finding, a report or your own notes. Name the
  file, the line and the variable.
- **Findings never go into the repo.** Write only to the output folder you were given.

## 1. Scope

List every entry point and every store, from the map when there is one:

```bash
node <skill dir>/scripts/security-scope.mjs <repo root>
```

- **Entry points**: `route`, `surface` and `job` nodes. A parent with no paths is a group;
  its children are the entry points.
- **Outside callers**: `service` nodes with an edge into the repo (a native app, an agent, a
  payment provider's webhook).
- **Stores**: `table`, `store` and `data` nodes, with the nodes that read and write each.

With no map, find them from the framework's conventions (route files, server actions,
webhook handlers, scheduled jobs, CLI commands) and say that the list came from a search.

The number of entry points is the denominator of every coverage line. Fix it here.

## 2. The doors

Before any lane, write `doors.md` in the output folder, 20 to 40 lines:

- one entry per door: what proves who is calling (session, key, device token, signature),
  the helper that checks it with `file:line`, and what happens when the check is missing
  (does the framework refuse, or is the route simply public?);
- the tenant boundary, the column that carries it, and where it is enforced;
- what is open on purpose, with the document that says so;
- the stores that matter most.

Workers treat it as a starting point: where the code disagrees, the code wins and the worker
says so.

## 3. Lanes

A lane is a set of entry points one worker can read properly in one sitting.

- **One lane per door.** Entry points that share a way of identifying the caller go
  together, because the same mistake repeats across them. Split a door that is too big by
  area.
- **Cross-cutting lanes**, each across the whole repo: *secrets and configuration*, and
  *dependencies and build*.
- Every entry point belongs to exactly one door lane.

Each door lane checks every kind in `references/security/kinds/` that can apply to its entry
points. `access-control` and `sign-in-and-sessions` always apply.

## 4. Finders

One finder per lane, dispatched in parallel. A mid-tier or better coding model. The brief:

```
You are checking one part of an app for ways someone could misuse it. You report what you
can show from the code; a second reader will try to disprove every finding you make.

Repo: <absolute path>, at commit <sha>. Output folder: <absolute path>.
<the ground rules, word for word>

Your lane: <name>
Entry points (map node id, kind, paths, one-line summary):
  <list>
Stores these reach: <list>
Read first: <output folder>/doors.md, then these kinds files: <absolute paths>, then
<path>/stacks.md for the sections that match this repo.

How to work
1. For each entry point, read the code from where the request arrives to where it reads or
   changes something. Follow calls into the data layer; do not infer from names.
2. Write down who can reach it and what proves who they are.
3. Go through each kind's checks against that path.
4. Compare doors: when the same store is reachable through another door, check that both
   apply the same rule.

What counts as a finding
A finding names an attacker (a stranger; a signed-in member of another tenant; a member
with a lower role; the holder of a leaked or expired credential), what they start with, the
steps they take and what they gain that they should not have. If you cannot write the
steps, it is not a finding. A gap with no gain (a missing header, an old pattern) goes in
your report under "Hardening notes", not in the findings file. Do not report an intended
behaviour that doors.md or the repo's docs describe.

Do not give a severity. Do say what would disprove the finding: where a check could live
that you did not find.

Write
- <output folder>/findings/<lane>.jsonl: one finding per line, in the shape in
  <path>/finding-format.md, with "state": "suspected".
  Every finding names its "sink": the path and function where the check is missing.
- <output folder>/coverage/<lane>.json: every entry point in your lane, with each kind
  marked "examined", "partly" (say what was left), "not" (it applies and you did not read
  it; say why) or "n/a" (it cannot apply here).
- <output folder>/notes/<lane>.jsonl: one line per hardening note.

Report back, in at most 300 words: how many findings, the three you are surest of in one
line each, the hardening notes, and anything in doors.md the code contradicts.
```

## 5. Merge

Read every lane's findings. Two findings are the same when they have the same kind and the
same `sink` (the place where the check is missing or wrong); keep one, join their evidence,
and credit every lane. A flaw several lanes reach independently through different doors is
the strongest signal the audit produces: say so in the summary. Give each a `fingerprint`
(`finding-format.md`), so a later audit recognises it. Write `findings/merged.jsonl`.

Also merge what the lanes said `doors.md` got wrong back into it before the refuters read
it. In the trial every lane corrected it somewhere.

## 6. Refuters

Every merged finding goes to a refuter, in batches of at most eight, grouped so a refuter
reads one area. A refuter is a fresh worker that has not seen the lane, and should be the
strongest model available: one wrong "confirmed" costs the person more than one missed
finding. The brief:

```
Your job is to disprove each of these findings from the code. Work from the code, not from
the finding's description: open every file it cites and read around it.

Repo: <absolute path>, at commit <sha>. Output folder: <absolute path>.
<the ground rules, word for word>
Read first: <output folder>/doors.md and <path>/finding-format.md.
Findings: <output folder>/findings/merged.jsonl, ids: <list>

For each finding, try in this order
1. Can the attacker reach it? Find the entry point and every guard on the way in: a proxy
   or middleware, a wrapper, a framework default, a check inside the data layer, a database
   rule.
2. Is the check really missing or wrong? Look where the finder said it would be disproved,
   then look where they did not think to.
3. Is the gain new? If the attacker may already do this by design (doors.md, README,
   SECURITY.md, the guide), it is not a finding.
4. Are the starting conditions real? "With a valid admin session" is not an attack on what
   an admin may do anyway.

Verdict
- "confirmed": you could not disprove it, and you can write the steps with file:line at
  each one.
- "refuted": name the guard or the document, with file:line.
- "unclear": say exactly what would settle it (usually: a request against the running app).

Grade only the confirmed ones, by the rubric in finding-format.md, and give a confidence.

Write <output folder>/verdicts/<batch>.jsonl, one verdict per line, in the shape in
finding-format.md. Report back in at most 200 words: the counts, and one line per confirmed
finding.
```

## 7. Write the files

- `findings.jsonl`: every merged finding with its verdict joined in, confirmed first, worst
  first.
- `coverage.json`: the lanes' coverage joined, with the totals.
- `summary.md`: the coverage line, the counts by state and severity, one line per confirmed
  finding, the unclear ones with what would settle each, the hardening notes, and what was
  not checked.

The summary follows the mode file's rule: it never says the app is safe.

## Running only part of it

A person may ask for one door, one kind or one branch's changes. The steps are the same with
a smaller scope; the coverage line then names that scope, so a partial audit can never read
as a whole one.
