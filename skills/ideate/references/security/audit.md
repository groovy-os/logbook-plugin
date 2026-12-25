# The security audit

How the `security` mode finds, challenges and grades findings. You are the **director**: you
set the scope, name the lanes, brief the workers, accept what they write and talk to the
person. Workers read code and report; they never talk to the person, never write the run's
own files, never write the draft and **never call a Logbook tool**: you are the only writer
to the board.

`<skill dir>` is the ideate skill's base directory. The formats (a finding, a verdict,
coverage, hardening notes, the run folder) are in
`<skill dir>/../_shared/references/security-findings.md`; this file does not repeat them.
Every command below is `node <skill dir>/scripts/security-run.mjs <command> <run folder> …`
unless it names another script.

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

## Where the run stands

A run has one record of its state, `<run folder>/work/ledger.json`, and only
`security-run.mjs` writes it. It holds the scope, each lane's entry points and kinds, each
batch's findings, every worker's state (`pending`, `accepted` or `given-up`) and its slot,
and, once a worker's files are accepted, what that worker claimed, copied in. It carries a
seal: a ledger changed by anything but the script is refused by every command, and that run
cannot go on (start a new one). **Never write or edit a file the script writes**, and never
write a worker's files yourself.

At any point, and always when you resume, ask the run where it stands:

```bash
node <skill dir>/scripts/security-run.mjs status <run folder>
```

It prints the phase (`NEW`, `FINDING`, `SETTLED`, `READING`, `READY`, `JOINED`, `STORED` or
`BROKEN`), each lane and batch with its state, attempts and slot folder, the map compared
with the scope, whether a join now would be full and which signs are missing, and `next`:
the step that gets the run moving. Do what `next` says. Every command that changes the run
prints the same, and every refusal (exit 1) prints `next=` on its own line: the way forward
from there. Exit 3 means the command could not run: a missing or unknown argument (fix it
and run it again), another command holding the run's lock (the message says how long to
wait), or the store's `findings.json` unreadable (tell the person). Every command first
checks that its folder is a run folder the findings store made, under
`~/.logbook/security/<server host>/<board>/runs/`, and refuses any other folder with
nothing read or changed: always give it `audit.run`, never a folder of your own.

**The draft.** The draft's `audit` record names the run and no more
(`<skill dir>/references/draft-format.md`, **`audit`**): `run` (the run folder), `server`,
`board`, `stage` (`running` until the run is in the store, then `stored`) and
`closer_runs`. It never holds a finding, a lane or a count. `node <skill dir>/scripts/draft.mjs
next "<draft path>"` prints `next=audit` while the run goes on: then run `status` on
`audit.run` and follow its `next`. Never start a second run for a draft that has one.

## The run folder: who writes what

| File | Written by | Read by | What a full run relies on from it |
|---|---|---|---|
| `work/ledger.json` | `security-run.mjs`, every command that changes the run, whole and sealed | Every command, which refuses it when its seal or shape is wrong | Everything: the scope, which lane owns which entry point and kind, which batch reads which finding, and the claims accepted |
| `work/doors.md` | You, the director, by hand: a reading of the code. The one file in a run folder that no script and no worker writes | Workers, as a starting point; no script | Nothing |
| `work/slots/<lane>.<n>/findings.jsonl`, `coverage.json`, `notes.jsonl` | That lane's finder, in the slot `status` names for that attempt | `accept --lane`, once: checked and copied into the ledger. Never read again | Only the copy in the ledger: `every-entry-point-checked`, `whole-repo-kinds-examined` |
| `work/slots/<batch>.<n>/findings.jsonl` | `batches`, from the ledger | That batch's second reader; no script reads it back | Nothing |
| `work/slots/<batch>.<n>/verdicts.jsonl` | That batch's second reader | `accept --batch`, once: checked against the ledger and copied in. Never read again | The states and grades in `findings.jsonl`; not fullness |
| `work/.merge.lock` | The store's lock, held by each command while it runs | The next command | Nothing |
| `run.json`, `findings.jsonl`, `coverage.json`, `notes.jsonl`, `summary.md` | `join`, from the ledger only; `store` writes them again from it if they changed | The store's `merge`, called by `store` | `run.json` carries `scope.full` |

A slot is one worker's attempt: `<n>` is counted across the whole run, so a reopened lane or
batch gets a slot no earlier attempt used, and a late write from an old attempt lands where
nothing reads. Every command that changes the run refuses a link anywhere in the run folder
and a run folder inside a git working tree, and makes every folder 0700 and every file 0600,
whoever wrote it.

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

   **This command decides the folder, and nothing else does.** `board.sh` also prints a
   `connected_server`, and the two can differ in spelling: `board.sh` drops a leading
   `www.` to compare servers, while the folder keeps the host as the entry spells it
   (`www.logbk.dev`). Never pass `connected_server` to `new-run`. Run `server` from the
   repo being audited (or with `CLAUDE_PROJECT_DIR` set to it): an entry added for one
   repo is kept under that repo's folder, and is found from a linked git worktree of the
   same repo as well. When neither that nor your user scope has an address, and
   `CLAUDE_PROJECT_DIR` is not set, the entry with a key kept under the folder this session
   was started in gives it. `from=default` in a session whose Logbook tools work means the
   entry is kept somewhere this command does not read (another repo's folder, a
   connector): ask the person for the address once and do not assume the hosted one.
2. **The run folder**, made by the findings store, outside every repo:

   ```bash
   node <skill dir>/../_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source logbook-audit
   ```

   It prints the folder (`~/.logbook/security/<server host>/<board>/runs/<run id>/`). Save
   the draft at once: `audit` with `run` (that folder), `server`, `board`, `stage:
   "running"` and `closer_runs: []`.
3. **The scope**, from the map:

   ```bash
   node <skill dir>/scripts/security-scope.mjs <repo root> --text
   ```

   `--text` shows an entry point's first four paths and counts the rest (`+3`), which is
   enough to choose lanes by. Add `--full` for every path: a finder's brief (step 4) is
   written from that output, never from memory of the map.

   - **Entry points**: `route`, `surface` and `job` nodes. A parent with no paths is a
     group; its children are the entry points.
   - **Outside callers**: `service` nodes with an edge into the repo (a native app, an
     agent, a payment provider's webhook).
   - **Stores**: `table`, `store` and `data` nodes, with the nodes that read and write each.

   It leaves out every risk the map records, on purpose: a finder handed the map's risks is
   no longer an independent reading. Do not hand them on yourself. The number of entry
   points is the denominator of every coverage line; `start` reads it from the map itself.
   (Exit 1 means the repo has no map: SKILL.md stops before this point.)

## 2. The doors

Read how each door identifies its caller, and note, for `doors.md` (20 to 40 lines, written
once `start` has made `work/`, in step 3):

- one entry per door: what proves who is calling (session, key, device token, signature),
  the helper that checks it with `file:line`, and what happens when the check is missing
  (does the framework refuse, or is the route simply public?);
- the tenant boundary, the column that carries it, and where it is enforced;
- what is open on purpose, with the document that says so;
- the stores that matter most.

Workers treat it as a starting point: where the code disagrees, the code wins and the worker
says so.

## 3. Lanes, and the start

A lane is a set of entry points one worker can read properly in one sitting.

- **One lane per door.** Entry points that share a way of identifying the caller go
  together, because the same mistake repeats across them. Split a door that is too big by
  area.
- Every entry point belongs to exactly one door lane.
- A lane's name is kebab-case (`session-routes`, `agent-tools`).
- **The whole-repo lanes**, *secrets and configuration* and *dependencies and build*, are
  the script's: it adds `secrets-and-config` and `dependencies` itself at the standard
  depth. Do not name them.

Each door lane reads **every** door kind in `<skill dir>/references/security/kinds/` (all of
them but `secrets-and-config` and `dependencies`) on every one of its entry points.

**At the quick depth**: the doors and access control only. One finder per door, reading
only `access-control`, and no whole-repo lanes; then one second reader for all the findings
(step 6). Which entry points go into the lanes is a rule, not a choice:

- every `route` and every `job` that reaches a store, by the scope's `reaches` line;
- no `surface` (a page or a screen): what it shows comes through a route or a server
  function, which is read there;
- no `route` or `job` that reaches no store.

When the person named something to leave out in step 1, leave it out too. Every other entry
point stays in the scope and is counted as not checked; the coverage line says "(access
control only)", and the run is never full.

Start the run; the script writes the ledger, with each lane's kinds and slot:

```bash
node <skill dir>/scripts/security-run.mjs start <run folder> --root <repo root> \
  --repo <owner/name> --commit <git rev-parse --short HEAD> --depth standard \
  --lane session-routes=reports-api,reports-page,export-job --lane agent-tools=tool-list,tool-export
```

It reads the map at `--root` and refuses (exit 1, nothing written) an entry point not in the
scope, one in two lanes, at the standard depth one left out, and a name of its own. It
records the start time itself. Run with the same arguments again, it changes nothing; with
others, it is refused: a run's lanes change only through `reopen` (below).

Then write `<run folder>/work/doors.md` from your notes of step 2. It is the only file you
write in the run folder yourself; it holds how each door identifies its caller, never a
finding, and no script reads it.

## 4. Finders

`status` lists each lane with its `slot`: that folder is the finder's output folder. One
finder per lane, dispatched as parallel `Agent` calls, **at most four at once**; start the
next as one returns. A mid-tier or better coding model (the Agent tool's `model:` option).
The brief:

```
You are checking one part of an app for ways someone could misuse it. You report what you
can show from the code; a second reader will try to disprove every finding you make.

Repo: <absolute path>, at commit <sha>. Output folder: <the lane's slot>.
<the ground rules, word for word>

Your lane: <lane name>
Entry points (map node id, kind, every path):
  <list, copied from the scope's --text --full output, no path left out>
Stores these reach: <list>
Kinds to read on every one of these entry points, each marked in your coverage: <the lane's
kinds, as status lists them>
Write only into your output folder, and mark only these entry points: a mark for any other
entry point or kind is not counted.
Read first: <run folder>/work/doors.md, then these kinds files: <absolute paths>, then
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

Write, in your output folder
- findings.jsonl: one finding per line, in the shape in security-findings.md. Every
  finding names its "sink": "<repo path>#<function>", the one place where the check is
  missing or wrong and a fix would go. Every finding's "state" is "suspected", and no
  other value: a verdict is the second reader's to give. Always write this file: when you
  found nothing, write it empty.
- coverage.json: { "lane": "<lane name>", "entry_points": [...] }, every entry point in
  your lane and no other, with every kind you were given marked "examined", "partly" (say
  what was left), "not" (it applies and you did not read it; say why) or "n/a" (it cannot
  apply here). Every "n/a" needs its reason in that entry point's "notes", in the form
  "<kind>: <reason>" ("money: no payment on this path."); an "n/a" without one counts as
  not read. "access-control" and "sign-in-and-sessions" always apply: never "n/a". An
  entry point's "notes" is a sentence or null, never an empty string ("notes": null when
  there is nothing to say); an empty one gets the whole file refused. A kind or an entry
  point you leave out counts as not read. A lane across the whole repo writes one entry,
  { "node": "*", "kinds": { "<its kind>": … } }.
- notes.jsonl: one line per hardening note. Its "owner_decision" is true or false, never
  a string or a sentence: true when only the owner can decide it ("owner_decision": true).
  Always write this file too: with no notes, write it empty.

Report back, in at most 300 words: how many findings, the three you are surest of in one
line each, the hardening notes, and anything in doors.md the code contradicts.
```

As each finder returns, accept its lane:

```bash
node <skill dir>/scripts/security-run.mjs accept <run folder> --lane <lane name>
```

It reads the slot once, checks every file and copies the lane's claims into the ledger: its
findings (each with a kind and a sink), its marks for its own entry points and kinds (any
other mark is left out and listed in `marks_ignored`), and its notes. Nothing reads the slot
again. A refusal says what is wrong with the files: go to **When a worker fails**.

## 5. Batches

Once every lane is accepted or given up (`status` says `SETTLED`, `next=batches`), fold in
what the lanes said `doors.md` got wrong (lanes usually correct it somewhere), then draw the
second readers' batches:

```bash
node <skill dir>/scripts/security-run.mjs batches <run folder> \
  [--batch batch-1=reports-api/list-any,tool-export/any-team --batch batch-2=…]
```

It works out the merge from the accepted lanes: two findings are the same when they have the
same kind and the same `sink`, so it keeps one, joins their evidence, credits every lane
(`lanes`) and gives it its `fingerprint` (`<kind>:<sink>`). Two findings at different sinks
stay two, even when they are one flaw (a helper and its only caller): their second reader
says so in the verdicts' `reason`, and step 5's plan closes both with one log (`closes`).
Its `across_lanes` lists the flaws several lanes reached through different doors: the
strongest signal the audit produces; the summary says so.

Every finding goes to a second reader, in **batches of at most eight**, grouped so a second
reader reads one area (at the quick depth, one batch). Name batches with `--batch` to group
by area; without it, the script makes batches of eight in order. It refuses a batch over
eight at the standard depth, more than one at the quick depth, and a finding left out or
named twice. Each batch records, for each finding, the digest of the text its reader is
given, so a verdict can only stand for that text. It writes each reader's input,
`<slot>/findings.jsonl`. With no findings it draws no batch, and the run is ready to join.

## 6. Second readers

A second reader is a fresh worker that has not seen the lane, and should be the strongest
model available: one wrong "confirmed" costs the person more than one missed finding.
Dispatch one per batch as parallel `Agent` calls (at most four at once). The brief:

```
Your job is to disprove each of these findings from the code. Work from the code, not from
the finding's description: open every file it cites and read around it.

Repo: <absolute path>, at commit <sha>. Output folder: <the batch's slot>.
<the ground rules, word for word>
Read first: <run folder>/work/doors.md, and the shapes of a verdict and the severity rubric
in <skill dir>/../_shared/references/security-findings.md.
Findings: <output folder>/findings.jsonl
<for a closer look: the person's note>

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

Write only into your output folder: verdicts.jsonl, one verdict per line, in the shape in
security-findings.md, with each finding's "id" and "fingerprint". Report back in at most
200 words: the counts, and one line per confirmed finding.
```

As each returns, accept its batch:

```bash
node <skill dir>/scripts/security-run.mjs accept <run folder> --batch <batch name>
```

It needs one valid verdict for every finding in the batch: a state of `confirmed`,
`unclear` or `refuted`, a severity on a confirmed one and on no other, and the finding's own
fingerprint when it names one. A verdict for a finding outside the batch is left out and
listed. A refusal: **When a worker fails**.

## 7. Join, and keep the run

Once every batch is accepted or given up (`READY`, `next=join`):

```bash
node <skill dir>/scripts/security-run.mjs join <run folder>
```

It checks the ledger once more, then writes, in the run folder, made from the ledger only:

- `findings.jsonl`: confirmed first, worst first, then unclear, then any not challenged
  (below), then refuted;
- `coverage.json`: each lane's accepted marks; `notes.jsonl`: the lanes' hardening notes;
- `summary.md`: first the line **"Checked N of M entry points at <commit>, <depth>
  depth."**, counted by the rule below (at the quick depth the line says "(access control
  only)"; a narrowed run names what it read). Then what was only partly read, kind by kind
  (a kind left out shows as "not listed", an `n/a` with no reason as "n/a without a
  reason"), and what was not checked; at the standard depth, how the whole-repo lanes went;
  any lane given up, with its reason; whether the map changed during the run; the counts by
  state; one line per confirmed finding; the unclear ones with what would settle each; any
  not challenged; the flaws reached through more than one door; the number of hardening
  notes; and the closing line that nothing here says the app is safe. It never says
  "secure", "passed" or "no issues".
- `run.json`: `scope.full`, by the rule below. Anything less than full only adds to the
  kept list, and never marks a finding as gone: a run that read one kind cannot make an
  earlier finding of another kind disappear.

It prints the counts as JSON (`first_line`, `checked`, `total`, `partly`, `not_checked`, the
counts by state and severity, `not_challenged`, `marks_ignored`, `verdicts_ignored`,
`missing_signs` and `full`). Joining again gives the same files, byte for byte. Then keep
the run:

```bash
node <skill dir>/scripts/security-run.mjs store <run folder>
```

Under the run's lock, `store` works the five files out again from the ledger, writes again
any that were changed or deleted since the join (and says which), then runs the findings
store's `merge` on the folder and passes its answer through. **Never call the store's
`merge` on an audit run yourself**: `store` is the only way a run reaches the store, so
nothing edited after the join can. Save the draft with `stage: "stored"`. From then on the
run does not change: every command that would change it is refused with `next=triage`.
Running `store` again changes nothing. Triage reads the findings from the store, through

```bash
node <skill dir>/scripts/security-run.mjs triage <run folder> [--also <closer run id>]...
```

with one `--also` per id in `audit.closer_runs`. It selects every finding in the board's
`findings.json` whose `runs` hold this run or a closer-look run, **whoever reported it
last**: an importer or a later scan that reports the same finding becomes its `last_run`,
and the finding stays in this triage. It prints `to_decide` (confirmed, with no decision or
`open`, worst first, each with its state and severity as the store has them now),
`decided` (with their decision), `unclear` (with what would settle each) and `unchallenged`
(findings no second reader read, with why; recommend **Look closer** for each); refuted ones
are left out. A resumed triage runs it again and goes on with `to_decide`.

**The audit's rule for a full run.** `scope.full` is `true` only when all seven signs hold;
otherwise `join` names those that failed in `missing_signs`:

1. `standard-depth`: the run read at the standard depth.
2. `not-narrowed`: it was not started with `--narrow`, and it is not a closer look.
3. `scope-has-entry-points`: the map gave at least one entry point.
4. `scope-matches-map`: the map, read again at `--root` when the run is joined, gives the
   same entry points, by id and paths, as it did at the start. Wording (a summary, a title)
   does not count.
5. `nothing-given-up`: no lane or batch was given up (by `give-up`, or by a `join --end`
   that had something pending to give up).
6. `every-entry-point-checked`: every entry point in the scope is checked (below).
7. `whole-repo-kinds-examined`: `secrets-and-config` and `dependencies` are each
   `examined` on the node `"*"` by the lane named after the kind.

An entry point is **checked** when, for every kind the run reads on it (quick:
`access-control`; standard: every kind but the two whole-repo ones), the lane that owns that
entry point marked it, in the files `accept` took: `access-control` and
`sign-in-and-sessions` `examined`; every other kind `examined`, or `n/a` with a reason in
the entry point's `notes` in the form `<kind>: <reason>`. A mark from any other lane was
left out at `accept` and is listed in `marks_ignored`. A kind its lane did not mark, an
`n/a` without a reason, and an `n/a` on `access-control` or `sign-in-and-sessions` are not
read. The coverage line ("Checked N of M") counts by the same rule.

## When a worker fails

A worker can come back with nothing, with broken files, with half its work, or not at all.
Never write or fix a worker's files yourself, and never edit the ledger: each case below has
a command.

| What happened | What you see | What to do |
|---|---|---|
| A finder returned, and its files are well formed but cover only part of its lane | `accept --lane` exit 0 | Nothing more: what it did not mark counts as not read, and the summary says so. To read the rest, `reopen --lane <lane>` (below) |
| A finder returned without its files, or with a broken one (a half-written line, a finding with no sink) | `accept --lane` exit 1, naming the file and line | `reopen --lane <lane>`, then brief a new finder for the new slot `status` shows |
| A lane is too big to finish in one sitting | its finder ran out of room, or failed twice | `reopen --lane <lane> --split <new lane>=<entry point>,... --split <new lane>=...`: every one of its entry points in exactly one new lane. Brief a finder for each new slot |
| A finder failed twice on the same lane | a second refusal for that lane | Split it as above, or give it up: `give-up --lane <lane> --reason "<one line>"`. Tell the person in one line which you did and why |
| A second reader returned without its file, or with a broken one (a verdict missing, a grade on an unclear finding) | `accept --batch` exit 1 | `reopen --batch <batch>`, then brief a fresh reader for the new slot |
| A second reader failed twice on the same batch | a second refusal for that batch | `give-up --batch <batch> --reason "<one line>"`, and tell the person in one line |
| A lane must be read again after the batches are drawn, or after the join | you or the person want it re-read | `reopen --lane <lane>`. It clears the batches, every verdict and the run's files: after the lane is accepted again, run `batches` and send the second readers again |
| The person wants to stop here and keep what there is | — | `join --end "<one line>"`: every lane and batch still pending is given up with that reason, and findings no second reader read are kept as not challenged |
| The session stopped part-way | — | `status`, and do what `next` says |
| A command says another command holds the run's lock | exit 3, with how long ago it was taken | If no other command of yours is running (one was stopped part-way), wait the time it says, then run the command again |
| `status` says the run's files differ from its ledger | they were edited or deleted after `join` | `store`: it writes them again from the ledger before the store merges them. Never fix them by hand |
| `status` says `BROKEN` | the ledger was changed by something other than the script, or is half-written | That run cannot go on. Start a new one: `new-run`, `start`, and replace `audit.run` in the draft with the new folder |

`reopen` always makes a new slot; the old one is removed, and anything an old worker writes
later is never read. `give-up --lane` drops whatever that lane wrote: its entry points count
as not checked, and the summary names the lane and the reason. A batch given up, or a
finding left unread by `join --end`, is stored as `suspected`, "not challenged: <reason>":
never a finding, never graded, and never over an earlier verdict on it; triage lists it
under `unchallenged`. Any of these makes the run not full. After two failures of the same
lane or batch, do not try a third time without splitting or giving up.

## Look closer

When the person picks **Look closer** in triage, one finding goes to a fresh second reader
with the person's note. A stored run never changes, so the new verdict is a small run of its
own:

```bash
node <skill dir>/../_shared/scripts/security-store.mjs new-run --server <origin> --board <slug> --source logbook-audit
node <skill dir>/scripts/security-run.mjs start <closer run folder> --closer "<fingerprint>" --repo <owner/name> --commit <sha>
node <skill dir>/scripts/security-run.mjs batches <closer run folder>
```

Add the new run's id (the last part of its folder) to the draft's `audit.closer_runs` as
soon as `new-run` prints it, so a resumed triage selects its finding too. `start --closer`
copies the finding from the board's `findings.json` without its verdict; it refuses a
fingerprint the store does not hold for that repo. Brief the second reader as in step 6 for
`batch-1`, with the person's note; `accept --batch batch-1`; `join`; and `store`. Its
summary starts "A closer look at <id> (<fingerprint>) at <commit>: <state>." It
reads no entry point, so it is never full. The newest verdict speaks for the finding in
`findings.json`. Ask about it again in the next round.

**A closer look cut short.** A session that stopped before that run's `store` resumes with an
id in `closer_runs` that the store does not hold: `triage` names it in `also_not_in_store`
(and on stderr). Never drop it quietly: run `status` on that run's folder (the board's
`runs/<id>`) and follow its `next` to finish it, or, if the person would rather not, remove
the id from `closer_runs` and tell them in one line that the closer look did not finish;
the finding is asked about with the verdict it had.

## Running only part of it

A person may ask for one door, one kind or one branch's changes. The steps are the same
with a smaller scope: `start` gets `--narrow "<what this run reads>"`, only the lanes for
that part, and `--kinds <kind>,…` for one kind (a whole-repo kind there draws its lane; with
only whole-repo kinds, name no lane). The coverage line names it, and the run is never full,
so a partial audit can never read as a whole one.
