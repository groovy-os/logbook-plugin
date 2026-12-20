# The security audit

How the `security` mode finds, challenges and grades findings. You are the **director**: you
set the scope, hand out lanes, merge the reports, write the run's files and talk to the
person. Workers read code and report; they never talk to the person, never write the run's
own files, never write the draft and **never call a Logbook tool**: you are the only writer
to the board.

`<skill dir>` is the ideate skill's base directory. The formats (a finding, a verdict,
coverage, hardening notes, the run folder) are in
`<skill dir>/../_shared/references/security-findings.md`; this file does not repeat them.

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
- **No board.** Never call a Logbook tool, or any tool that writes somewhere other than your
  output folder. Report back to the director; the director files what the person approves.

When the board the audit files to isn't the connection's (`<skill dir>/../_shared/board.md`),
add that file's hard rule, word for word, with both slugs, after these.

## The draft as the run goes

The draft's `audit` record says how far the run got (`<skill dir>/references/draft-format.md`,
**`audit`**). Save the draft after each stage below, with `stage` set to the stage just done,
so a session that stops anywhere resumes there: `node <skill dir>/scripts/draft.mjs next
"<draft path>"` names the next stage, and the lanes or batches still to run. The draft holds
the run folder's path, the lanes and batches by name, the coverage counts and the closer-look
runs' ids, and nothing else: its `audit` record is a closed set of keys, so a finding's
title, text, steps or evidence cannot be put in it. What a resumed session needs to redo a
worker (a lane's entry points, a batch's finding ids) is in the run folder's `work/`
(`lanes.json`, `batches.json`).

**Resuming in the middle.** With `next=finders` and `lanes=…`, read `work/lanes.json` and
brief again only the finders for those lanes, with the entry points and kinds recorded
there; delete a half-written `findings/`, `coverage/` or `notes/` file of such a lane first.
With `next=second-readers` and `batches=…`, read `work/batches.json` and brief again only
those batches, with the finding ids recorded there; delete a half-written
`verdicts/<batch>.jsonl` first. Never draw the lanes or batches again on a resume: the scope
and the merge they came from have not changed.

## 1. The run folder and the scope

1. **Where the findings go.** The server:

   ```bash
   node <skill dir>/scripts/security-run.mjs server
   ```

   It prints `server=<origin>`: the address in the person's own `logbook` MCP entry (local
   scope, then user scope, as the harness loader reads them), whether or not its key can be
   read, since only the address is needed; with no entry but `LOGBOOK_API_KEY` set, the
   hosted Logbook, as the loader does; with neither, the hosted Logbook as an assumption. It
   never prints a key, and refuses an address that carries one. With `from=default`, relay
   its `note=` once: it says which case it was. The board is the one resolved
   in step 2 (`<skill dir>/../_shared/board.md`); with only the connection's default, its
   slug from `list_boards`.
2. **The run folder**, made by the findings store, outside every repo:

   ```bash
   node <skill dir>/../_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source logbook-audit
   ```

   It prints the folder (`~/.logbook/security/<server host>/<board>/runs/<run id>/`). The
   workers' output folder is its `work/` subfolder. Note the time as the run's start
   (`started_at`), and the commit (`git rev-parse --short HEAD`).
3. **The scope**, from the map:

   ```bash
   node <skill dir>/scripts/security-scope.mjs <repo root> > <run folder>/work/scope.json
   ```

   - **Entry points**: `route`, `surface` and `job` nodes. A parent with no paths is a
     group; its children are the entry points.
   - **Outside callers**: `service` nodes with an edge into the repo (a native app, an
     agent, a payment provider's webhook).
   - **Stores**: `table`, `store` and `data` nodes, with the nodes that read and write each.

   It leaves out every risk the map records, on purpose: a finder handed the map's risks is
   no longer an independent reading. Do not hand them on yourself.

   The number of entry points is the denominator of every coverage line. It is fixed here,
   by the script. (Exit 1 means the repo has no map: SKILL.md stops before this point.)

Save the draft: `audit` with `run`, `server`, `board`, `commit`, `started_at`, `stage:
"scope"`, empty `lanes` and `batches`, `coverage: null`.

## 2. The doors

Before any lane, write `<run folder>/work/doors.md`, 20 to 40 lines:

- one entry per door: what proves who is calling (session, key, device token, signature),
  the helper that checks it with `file:line`, and what happens when the check is missing
  (does the framework refuse, or is the route simply public?);
- the tenant boundary, the column that carries it, and where it is enforced;
- what is open on purpose, with the document that says so;
- the stores that matter most.

Workers treat it as a starting point: where the code disagrees, the code wins and the worker
says so. Save the draft with `stage: "doors"`.

## 3. Lanes

A lane is a set of entry points one worker can read properly in one sitting.

- **One lane per door.** Entry points that share a way of identifying the caller go
  together, because the same mistake repeats across them. Split a door that is too big by
  area.
- **Cross-cutting lanes**, each across the whole repo: *secrets and configuration*, and
  *dependencies and build*.
- Every entry point belongs to exactly one door lane.
- A lane's name is kebab-case (`session-routes`, `agent-tools`); it names the lane's files.

Each door lane reads **every** door kind in `<skill dir>/references/security/kinds/` (all of
them but `secrets-and-config` and `dependencies`, which are the cross-cutting lanes') on
every one of its entry points, and marks each one in its coverage. A kind that cannot apply
to an entry point is marked `n/a` by the finder, with the reason in that entry point's
`notes`, naming the kind; a kind left out, or an `n/a` with no reason, is not read.
`access-control` and `sign-in-and-sessions` always apply: never `n/a`. The two
cross-cutting lanes are named after their kinds, `secrets-and-config` and `dependencies`.

**At the quick depth**: the doors and access control only, on the entry points that reach
the stores that matter most. One finder per door, reading only `access-control`, and no
cross-cutting lanes; then one second reader for all the merged findings (step 6). Every
other entry point stays in the scope and is counted as not checked; the coverage line says
"(access control only)", and the run is never full.

Write the lanes down before any finder starts, in `<run folder>/work/lanes.json`:

```json
{ "depth": "standard", "lanes": [
  { "id": "session-routes", "entry_points": ["reports-api", "reports-page"],
    "kinds": ["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound",
              "money", "agent-surfaces", "files-and-storage"] },
  { "id": "secrets-and-config", "entry_points": ["*"], "kinds": ["secrets-and-config"] },
  { "id": "dependencies", "entry_points": ["*"], "kinds": ["dependencies"] }
] }
```

Map node ids and kind names only: no finding, no note. Only `depth` and `lanes`, and each
lane only `id`, `entry_points` and `kinds`; a door lane lists door kinds and no `"*"`; a
cross-cutting lane lists `["*"]` and its own kind. `join` reads it: without it a run is
never full, and one in another shape (or for another depth) is refused.

## 4. Finders

One finder per lane, dispatched as parallel `Agent` calls, **at most four at once**; start
the next as one returns. A mid-tier or better coding model (the Agent tool's `model:`
option). Save the draft with `stage: "finders"` and every lane listed (`done: false`) before
the first one starts, and mark each lane `done` as its finder returns. The brief:

```
You are checking one part of an app for ways someone could misuse it. You report what you
can show from the code; a second reader will try to disprove every finding you make.

Repo: <absolute path>, at commit <sha>. Output folder: <run folder>/work.
<the ground rules, word for word>

Your lane: <lane name>
Entry points (map node id, kind, paths, one-line summary):
  <list>
Stores these reach: <list>
Kinds to read on every one of these entry points, each marked in your coverage: <the lane's
kinds from work/lanes.json>
Read first: <output folder>/doors.md, then these kinds files: <absolute paths>, then
<skill dir>/references/security/stacks.md for the sections that match this repo, then the
shapes of a finding, coverage and a hardening note in
<skill dir>/../_shared/references/security-findings.md.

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
steps, it is not a finding. A gap with no gain (a missing header, an old pattern) is a
hardening note, not a finding. Do not report an intended behaviour that doors.md or the
repo's docs describe.

Do not give a severity or a confidence. Do say what would disprove the finding: where a
check could live that you did not find.

Write
- <output folder>/findings/<lane name>.jsonl: one finding per line, in the shape in
  security-findings.md, with "state": "suspected" and "lanes": ["<lane name>"]. Every
  finding names its "sink": "<repo path>#<function>", the one place where the check is
  missing or wrong and a fix would go. A finding with no sink is sent back. Always write
  this file: when you found nothing, write it empty. A lane with no findings file is not
  finished.
- <output folder>/coverage/<lane name>.json: { "lane": "<lane name>", "entry_points": [...] },
  every entry point in your lane, with every kind you were given marked "examined",
  "partly" (say what was left), "not" (it applies and you did not read it; say why) or
  "n/a" (it cannot apply here). Every "n/a" needs its reason in that entry point's "notes",
  naming the kind ("money: no payment on this path."); an "n/a" without one counts as not
  read. "access-control" and "sign-in-and-sessions" always apply: never "n/a". A kind you
  leave out counts as not read. A lane across the whole repo writes one entry,
  { "node": "*", "kinds": { "<its kind>": … } }.
- <output folder>/notes/<lane name>.jsonl: one line per hardening note.

Report back, in at most 300 words: how many findings, the three you are surest of in one
line each, the hardening notes, and anything in doors.md the code contradicts.
```

## 5. Merge

Once every lane is done:

```bash
node <skill dir>/scripts/security-run.mjs merge-lanes <run folder>
```

Two findings are the same when they have the same kind and the same `sink`; the script keeps
one, joins their evidence, credits every lane (`lanes`), gives it its `fingerprint`
(`<kind>:<sink>`) and writes `work/merged.jsonl`, and `work/merge.json`: each lane's
findings file, by hash. A findings file changed or added after the merge makes the merge
stale, and a stale merge is never full: run `merge-lanes` again. It refuses (exit 1) a finding with no
sink, naming the lane: send it back to that lane's finder, or fill the sink in from its
evidence yourself. Its `across_lanes` lists the flaws several lanes reached through
different doors: the strongest signal the audit produces; the summary says so.

Read the merged list once yourself: two findings with different sinks may still be one flaw
(a helper and its only caller). Fold such a pair by hand in `merged.jsonl`, keeping the sink
where the fix goes.

Also merge what the lanes said `doors.md` got wrong back into it before the second readers
read it: lanes usually correct it somewhere. Save the draft with `stage: "merged"`.

## 6. Second readers

Every merged finding goes to a second reader, in **batches of at most eight**, grouped so a
second reader reads one area (at the quick depth, one batch: one second reader reads them
all). A second reader is a fresh worker that has not seen the lane, and should be the
strongest model available: one wrong "confirmed" costs the person more than one missed
finding. Name the batches (`batch-1`, `batch-2`, …) and write them down in
`<run folder>/work/batches.json`, finding ids only:

```json
{ "batches": [ { "id": "batch-1", "findings": ["reports-api/list-any", "tool-export/any-team"] } ] }
```

Then save the draft with `stage: "second-readers"` and every batch listed (`done: false`),
dispatch them as parallel `Agent` calls (at most four at once), and mark each `done` as it
returns. The brief:

```
Your job is to disprove each of these findings from the code. Work from the code, not from
the finding's description: open every file it cites and read around it.

Repo: <absolute path>, at commit <sha>. Output folder: <run folder>/work.
<the ground rules, word for word>
Read first: <output folder>/doors.md, and the shapes of a verdict and the severity rubric
in <skill dir>/../_shared/references/security-findings.md.
Findings: <output folder>/merged.jsonl, ids: <list>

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

Grade only the confirmed ones, by the rubric in security-findings.md, and give a
confidence. A refuted or unclear finding has no severity.

Write <output folder>/verdicts/<batch name>.jsonl, one verdict per line, in the shape in
security-findings.md. Report back in at most 200 words: the counts, and one line per
confirmed finding.
```

## 7. Write the run's files, and keep them

```bash
node <skill dir>/scripts/security-run.mjs join <run folder> --repo <owner/name> \
  --commit <sha> --depth quick|standard --started-at <time> [--partial "<one line>"]
```

It joins every merged finding with its verdict (refusing one with no verdict, or a grade on
anything but a confirmed finding), then writes, in the run folder:

- `findings.jsonl`: confirmed first, worst first, then unclear, then refuted;
- `coverage.json`: the lanes' coverage joined; `notes.jsonl`: the lanes' hardening notes;
- `summary.md`: first the line **"Checked N of M entry points at <commit>, <depth> depth."**,
  counted from the coverage against the scope by the rule below (at the quick depth only
  `access-control` is read, and the line says "(access control only)"). Then what was
  only partly read, kind by kind (a kind left out shows as "not listed", an `n/a` with no
  reason as "n/a without a reason"), and what was not checked; at the standard depth, how
  the whole-repo lanes went; the counts by state; one line per confirmed finding; the
  unclear ones with what would settle each; the flaws reached through more than one door;
  the number of hardening notes; and the closing line that nothing here says the app is
  safe. It never says "secure", "passed" or "no issues".
- `run.json`: `scope.full`, by the rule below. Anything less than full only adds to the
  kept list, and never marks a finding as gone: a run that read one kind cannot make an
  earlier finding of another kind disappear.

**The audit's rule for a full run** (`security-run.mjs join`). `scope.full` starts at
`false`. `join` sets it to `true` only when every one of these signs is present, well
formed and says yes; a sign that is missing or unreadable counts against it, and `join`
lists those as `missing_signs`:

1. `standard-depth`: the depth is standard.
2. `not-narrowed`: no `--partial`.
3. `scope-has-entry-points`: `work/scope.json` lists at least one entry point.
4. `lanes-recorded`: `work/lanes.json` exists and lists the lanes drawn.
5. `every-entry-point-in-a-lane`: every entry point in the scope is in a door lane.
6. `whole-repo-lanes-drawn`: the `secrets-and-config` and `dependencies` lanes are drawn.
7. `every-lane-wrote-coverage`: every drawn lane wrote `coverage/<lane>.json`.
8. `every-lane-wrote-findings`: every drawn lane wrote `findings/<lane>.jsonl`, empty when
   it found nothing.
9. `no-undrawn-lanes`: no coverage or findings file comes from a lane that was not drawn.
10. `merge-is-current`: `work/merge.json` (written by `merge-lanes`) matches every findings
    file as it is now.
11. `every-entry-point-checked`: every entry point in the scope is checked (below).
12. `whole-repo-kinds-examined`: each whole-repo kind is `examined` on the node `"*"` by
    its own lane (the lane named after it); a door lane's `"*"` entry does not count.

An entry point is **checked** when, for every kind the depth reads (quick:
`access-control`; standard: every kind but the two whole-repo ones), a lane marked it
(only drawn lanes count once `lanes.json` exists): `access-control` and `sign-in-and-sessions` `examined`, every other kind `examined` or
`n/a` with a reason (the entry point's `notes` name the kind). A kind no lane listed, an
`n/a` with no reason, and an `n/a` on `access-control` or `sign-in-and-sessions` are not
read. The coverage line ("Checked N of M") counts by the same rule.

`join` **refuses** (exit 1, nothing written) a run whose own record is broken:
`scope.json`, `lanes.json` or `merge.json` not in its documented shape, `lanes.json`
drawn for another depth, or a coverage file whose `lane` is not its file name.

It prints the counts as JSON (`first_line`, `checked`, `total`, `partly`, `not_checked`, the
counts by state and severity, `repo_kinds_not_read`, `lanes_without_coverage`,
`lanes_without_findings`, `lanes_not_drawn`, `missing_signs` and `full`). Save the draft
with `stage: "written"` and `coverage: { checked, total }`. Then keep the run:

```bash
node <skill dir>/../_shared/scripts/security-store.mjs merge <run folder>
```

and save the draft with `stage: "stored"`. Running `join` again before the merge keeps the
same run; merging the same run again changes nothing. Triage reads the findings from the
store from here on, through

```bash
node <skill dir>/scripts/security-run.mjs triage <run folder> [--also <closer run id>]...
```

with one `--also` per id in `audit.closer_runs`. It selects every finding in the board's
`findings.json` whose `runs` hold this run or a closer-look run, **whoever reported it
last**: an importer or a later scan that reports the same finding becomes its `last_run`,
and the finding stays in this triage. It prints `to_decide` (confirmed, with no decision or
`open`, worst first, each with its state and severity as the store has them now),
`decided` (with their decision) and `unclear` (with what would settle each); refuted ones
are left out. A resumed triage runs it again and goes on with `to_decide`.

## Look closer

When the person picks **Look closer** in triage, one finding goes to a fresh second reader
with the person's note. A merged run never changes, so the new verdict is a small run of its
own: `new-run` again; save `work/scope.json` from the first run; put that finding's line from
the first run's `findings.jsonl`, without its verdict's keys (`state`, `severity`,
`confidence`, `checked`, `reason`, `would_settle`), into `work/merged.jsonl` with `"state":
"suspected"`; brief the second reader as above, with the person's note under **Findings**;
then `join` with `--partial "a closer look at <id>"` and `merge`. Add the new run's id (the
last part of its folder) to the draft's `audit.closer_runs` as soon as `new-run` prints it,
so a resumed triage selects its finding too. The newest verdict speaks for the finding in
`findings.json`. Ask about it again in the next round.

**A closer look cut short.** A session that stopped after `new-run` and before that run's
`merge` resumes with an id in `closer_runs` that the store does not hold: `triage` names it
in `also_not_in_store` (and on stderr). Never drop it quietly: tell the person, in one
line, that the closer look at that finding did not finish, and offer to look again. On yes,
run the closer look again from `new-run` and replace the id in `closer_runs`; on no, remove
it, and the finding is asked about with the verdict it had.

## Running only part of it

A person may ask for one door, one kind or one branch's changes. The steps are the same with
a smaller scope; `join` gets `--partial` with a line naming that scope, the coverage line
names it too, and the run is never full, so a partial audit can never read as a whole one.
