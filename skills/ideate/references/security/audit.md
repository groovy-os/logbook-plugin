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
worker (a lane's entry points and kinds, a batch's finding ids) is in the run folder's
`work/`, in `lanes.json` and `batches.json`, which the scripts wrote.

**Resuming in the middle.** With `next=finders` and `lanes=…`, read `work/lanes.json` and
brief again only the finders for those lanes, with the entry points and kinds recorded
there; delete a half-written `findings/`, `coverage/` or `notes/` file of such a lane first.
With `next=second-readers` and `batches=…`, read `work/batches.json` and brief again only
those batches, with the finding ids recorded there; delete a half-written
`verdicts/<batch>.jsonl` first. The lanes and batches are never drawn again on a resume:
`draw-lanes` and `draw-batches` refuse once their file exists.

## The run folder: who writes what

Scripts own a run's structure; agents write only claims, and a claim counts only from the
lane or batch the structure assigned it to. No step has an agent write or edit a file a
script writes. Every file is under `<run folder>/`; `join` makes each 0600 and each folder
0700 before it reads them, whoever wrote them, and refuses a link.

| File | Written by | Checked by, and how | What a full run relies on from it |
|---|---|---|---|
| `work/scope.json` | `security-scope.mjs <repo root> --into <run folder>` (it makes `work/`) | `draw-lanes`, `closer`, `join`: a list of entry points with unique ids, else refused. `join` reads the map again at the `root` it records and compares the entry points | The denominator; `scope-has-entry-points`, `scope-matches-map` |
| `work/doors.md` | The director, by hand: a reading of the code, a claim | Nothing; no script reads it | Nothing. Workers read it as a starting point |
| `work/lanes.json` | `draw-lanes` (or `closer`) | `merge-lanes`, `draw-batches`, `join`: closed keys, kebab-case ids once each, an entry point in one lane only, door kinds, whole-repo lanes `["*"]` with their own kind; `join` also: every entry point in the scope, and drawn for `--depth`. Else refused | Which lane owns each entry point and kind: only that lane's marks count |
| `work/findings/<lane>.jsonl` | That lane's finder (claims); for a closer look, `closer` copies the one finding | `merge-lanes`: one from every drawn lane (empty when it found nothing), none from another, each finding with a sink. `join`: unchanged since the merge, by hash, else refused | That every reported finding reaches the run |
| `work/coverage/<lane>.json` | That lane's finder (claims) | `join`: named after its lane, else refused; a mark counts only for a pair the lane was drawn with (others listed in `marks_ignored`); an `n/a` only with `<kind>: <reason>`; the store's coverage check | `every-entry-point-checked`, `whole-repo-kinds-examined` |
| `work/notes/<lane>.jsonl` | That lane's finder (claims) | `join`: counted only from a drawn lane (others in `notes_ignored`); the store's notes check | Nothing |
| `work/merged.jsonl` | `merge-lanes`; nobody edits it | `draw-batches`, `join`: its hash is the one in `merge.json`, else refused | That every reported finding is in the run |
| `work/merge.json` | `merge-lanes` | `draw-batches`, `join`: its shape; every findings file's hash; every reported `<lane>/<id>` accounted for by a finding in `merged.jsonl`. Else refused | The same |
| `work/batches.json` | `draw-batches` | `join`: its shape, and every merged finding in exactly one batch, else refused | Which batch's verdict counts for each finding |
| `work/verdicts/<batch>.jsonl` | That batch's second reader (claims) | `join`: a verdict counts only for a finding in its batch (others in `verdicts_ignored`); every merged finding needs one; only a confirmed one is graded. Else refused | The states and grades in `findings.jsonl`; not fullness |
| `findings.jsonl`, `coverage.json`, `notes.jsonl`, `summary.md`, `run.json` | `join` | The store's `merge` | `run.json` carries `scope.full` |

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
   workers' output folder is its `work/` subfolder, which the scope script makes next. Note the time as the run's start
   (`started_at`), and the commit (`git rev-parse --short HEAD`).
3. **The scope**, from the map:

   ```bash
   node <skill dir>/scripts/security-scope.mjs <repo root> --into <run folder>
   ```

   It makes `work/` (0700) and writes `work/scope.json` (0600) itself, with the repo root
   it read, so `join` can read the map again at the end.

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

Draw the lanes before any finder starts; the script writes `work/lanes.json`:

```bash
node <skill dir>/scripts/security-run.mjs draw-lanes <run folder> --depth standard \
  --lane session-routes=reports-api,reports-page,export-job --lane agent-tools=tool-list,tool-export
```

You name each door lane and its entry points; the script gives each lane the depth's kinds
(standard: every door kind; quick: `access-control`), adds the `secrets-and-config` and
`dependencies` lanes at the standard depth, and refuses an entry point not in the scope, one
in two lanes, or (at the standard depth) one left out. It refuses to draw twice.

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
Mark only these entry points. Your marks for any other entry point are not counted.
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
   apply the same rule. Read the other door's code as you need to, but write no coverage
   mark for it: it belongs to another lane. A flaw you find there is still a finding.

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
  every entry point in your lane and no other, with every kind you were given marked
  "examined", "partly" (say what was left), "not" (it applies and you did not read it; say
  why) or "n/a" (it cannot apply here). Every "n/a" needs its reason in that entry point's
  "notes", in the form "<kind>: <reason>" ("money: no payment on this path."); an "n/a"
  without one counts as not read. "access-control" and "sign-in-and-sessions" always
  apply: never "n/a". A kind or an entry point you leave out counts as not read. A lane across the whole repo writes one entry,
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

Two findings are the same when they have the same kind and the same `sink`: a finding's
identity is its kind and its sink. The script keeps one, joins their evidence, credits every
lane (`lanes`), gives it its `fingerprint` (`<kind>:<sink>`) and writes `work/merged.jsonl`
and `work/merge.json`: each lane's findings file by hash with the ids it reported,
`merged.jsonl`'s hash, and the reports each merged finding came from. It refuses (exit 1):
- a finding with no sink, naming the lane: send it back to that lane's finder;
- a drawn lane with no findings file (its finder has not finished);
- a findings file from a lane not drawn.

Its `across_lanes` lists the flaws several lanes reached through different doors: the
strongest signal the audit produces; the summary says so.

**Nobody edits `merged.jsonl`.** Two findings at different sinks stay two findings, even
when they are one flaw (a helper and its only caller): their second readers say so in the
verdict's `reason`, and step 5's plan closes both with one log (`closes`). A findings file
changed after the merge means running `merge-lanes` again; `join` refuses a merge that no
longer matches.

Also merge what the lanes said `doors.md` got wrong back into it before the second readers
read it: lanes usually correct it somewhere. Save the draft with `stage: "merged"`.

## 6. Second readers

Every merged finding goes to a second reader, in **batches of at most eight**, grouped so a
second reader reads one area (at the quick depth, one batch: one second reader reads them
all). A second reader is a fresh worker that has not seen the lane, and should be the
strongest model available: one wrong "confirmed" costs the person more than one missed
finding. Draw them; the script writes `work/batches.json`:

```bash
node <skill dir>/scripts/security-run.mjs draw-batches <run folder> \
  [--batch batch-1=reports-api/list-any,tool-export/any-team --batch batch-2=…]
```

Name batches to group by area; without `--batch` it makes batches of eight in order (one
batch at the quick depth). It refuses a batch over eight at the standard depth, more than
one at the quick depth, a finding left out or named twice, and drawing twice.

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
If two findings in your batch are one flaw at two places, give each its own verdict and say
so in its "reason".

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

It first makes every file under the run folder 0600 and every folder 0700, then checks the
structure and joins every merged finding with the verdict from its own batch (refusing one
with no verdict, or a grade on anything but a confirmed finding), and writes, in the run
folder:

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

**The audit's rule for a full run** (`security-run.mjs join`). Scripts write a run's
structure: the scope, which lane owns which entry point and kind, what was merged from what,
which batch reads which finding. Workers write only claims: findings, coverage marks, notes
and verdicts, and a claim counts only from the lane or batch the structure assigned it to.

`join` **refuses** a run whose structure is broken or whose merge would lose a finding,
whatever its depth, and writes nothing:

- a structure file missing (exit 3: run the step that writes it) or not in the shape its
  script writes (exit 1): `scope.json`, `lanes.json`, `merge.json`, `batches.json`;
- `lanes.json` drawn for another depth, or naming an entry point that is not in the scope
  or that is in two lanes;
- `merged.jsonl` changed since `merge-lanes` wrote it, a findings file changed, added or
  removed since, or a reported finding that `merged.jsonl` does not hold;
- `batches.json` that does not hold every merged finding exactly once, or a merged finding
  with no verdict from its own batch;
- a coverage file under another lane's name, or a link anywhere in the run folder.

Otherwise `scope.full` starts at `false`, and `join` sets it to `true` only when every one of
these signs says yes; a sign that is missing or unreadable counts against it, and `join`
lists those as `missing_signs`:

1. `standard-depth`: the depth is standard.
2. `not-narrowed`: no `--partial`.
3. `scope-has-entry-points`: `work/scope.json` lists at least one entry point.
4. `scope-matches-map`: the map, read again at the repo root `work/scope.json` records,
   gives the same entry points.
5. `every-entry-point-checked`: every entry point in the scope is checked (below).
6. `whole-repo-kinds-examined`: `secrets-and-config` and `dependencies` are each
   `examined` on the node `"*"` by the lane named after the kind.

An entry point is **checked** when, for every kind the depth reads (quick:
`access-control`; standard: every kind but the two whole-repo ones), the lane that
`lanes.json` drew with that entry point and kind marked it: `access-control` and
`sign-in-and-sessions` `examined`; every other kind `examined`, or `n/a` with a reason in
the entry point's `notes` in the form `<kind>: <reason>`. A mark from any other lane is
ignored and listed in `marks_ignored`. A pair its lane did not list, an `n/a` without a
reason, and an `n/a` on `access-control` or `sign-in-and-sessions` are not read. The
coverage line ("Checked N of M") counts by the same rule.

It prints the counts as JSON (`first_line`, `checked`, `total`, `partly`, `not_checked`, the
counts by state and severity, `marks_ignored`, `verdicts_ignored`, `notes_ignored`,
`missing_signs` and `full`). Save the draft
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
own, through the same scripts:

```bash
node <skill dir>/../_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source logbook-audit
node <skill dir>/scripts/security-scope.mjs <repo root> --into <closer run folder>
node <skill dir>/scripts/security-run.mjs closer <closer run folder> --from <first run folder> --finding <id>
node <skill dir>/scripts/security-run.mjs merge-lanes <closer run folder>
node <skill dir>/scripts/security-run.mjs draw-batches <closer run folder>
```

`closer` copies the finding from the first run's `findings.jsonl` without its verdict, and
draws one lane, `closer-look`, with no entry points. Brief the second reader as in step 6,
for `batch-1`, with the person's note under **Findings**; then `join` with `--depth
standard --partial "a closer look at <id>"`, and the store's `merge`. It reads no entry
point, so it is never full. Add the new run's id (the last part of its folder) to the
draft's `audit.closer_runs` as soon as `new-run` prints it, so a resumed triage selects its
finding too. The newest verdict speaks for the finding in `findings.json`. Ask about it
again in the next round.

**A closer look cut short.** A session that stopped after `new-run` and before that run's
`merge` resumes with an id in `closer_runs` that the store does not hold: `triage` names it
in `also_not_in_store` (and on stderr). Never drop it quietly: tell the person, in one
line, that the closer look at that finding did not finish, and offer to look again. On yes,
run the closer look again from `new-run` and replace the id in `closer_runs`; on no, remove
it, and the finding is asked about with the verdict it had.

## Running only part of it

A person may ask for one door, one kind or one branch's changes. The steps are the same with
a smaller scope: `draw-lanes` gets `--partial`, with only the lanes for that part (and
`--kinds <kind>,…` for one kind; a whole-repo kind there draws its lane), and `join` gets
`--partial` with a line naming that scope. The coverage line names it too, and the run is
never full, so a partial audit can never read as a whole one.
