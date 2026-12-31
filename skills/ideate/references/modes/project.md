# Mode: project

Shape: interview-led
Status: built
Name: A whole project, from a goal to a plan your team accepts

## What it is for

A goal that takes more than one epic, kept on Logbook as a project (`PRJ-4`). One session
turns it into several epics and their logs, complete enough for agents to build overnight
with nobody there to ask. Then **people accept the plan on Logbook, and accepting is what
files it**. Not for one feature (`feature` files that itself).

`PRJ-4` is a project, never a log: never `pull_item` it. In tool replies `project` can also
mean the *board* (`whoami`'s `project.slug`); a project is what has a `PRJ-` ref.

## Reading

**Read `../research.md` and do as it says**: readers go through every part the goal could touch
before the first question. What they look for is `feature`'s Reading, for every repo the project
names (`repos=`). You start from what `open` prints: the goal, the project's specs (read them with
`get_project` and `spec`), what agents noticed while building it, and the logs others put into it
(`in_project=`). Look for what already does part of the goal: it is the cheapest log.

## Readiness checklist

The last six are the **night round**: what an agent would otherwise have to guess at two in
the morning. No depth may assume them unasked, and each is asked only as far as the code
leaves it open. The draft that `open` makes holds this list already, and a plan goes forward
only with every item of it settled or assumed.

| id | Item | Settled when | quick | standard | deep |
|---|---|---|---|---|---|
| `done-statement` | What done looks like | Someone who wasn't here could say yes or no to it. Saved on the project. | settle | settle | settle |
| `date` | By when | A date is saved, or the person said there is none. | settle | settle | settle |
| `who-and-job` | Who and what job | Who it is for, and what they can do then that they can't today. | settle | settle | settle |
| `where-it-lives` | Where it lands | Touched and new parts are named, their code read. | settle | settle | settle |
| `data-and-migrations` | Data and migrations | New and changed data, what happens to existing records. | settle | settle | settle |
| `permissions-and-tenancy` | Who may do what | For each new thing people see or do. | settle | settle | settle |
| `first-version` | What can wait | What this leaves out, in a line or two. | default | settle | settle |
| `order` | Order | What must stand before what, across epics and repos. | default | default | settle |
| `states-and-edges` | When things go wrong | Empty, failed, full, twice at once. | assume | default | settle |
| `tests` | Tests | How each log is checked, with the command. | assume | default | settle |
| `choices` | Choices the code leaves open | Each place where two ways are equally right has one picked. | settle | settle | settle |
| `limits` | Limits | Money, use of paid services, speed: a number, or "none". | settle | settle | settle |
| `may-change` | What may change | What an agent may rework on its way without asking. | settle | settle | settle |
| `must-not-change` | What must not change | What people rely on that has to work the same after. | settle | settle | settle |
| `cannot-be-undone` | Guesses that can't be undone | What an agent does when it has to guess and can't take it back. | settle | settle | settle |
| `needs-a-person` | What only a person can do | Accounts, keys, payments, approvals, words from outside: done, or whose and by when. | settle | settle | settle |

`limits`, `may-change`, `must-not-change` and `cannot-be-undone` go into **every** log, word
for word, from their `evidence`. Write it as a rule the builder can follow: "At most 100 mails
a day; queue the rest", not "discussed the mail limit".

SKILL.md's table of what the map asks names three items this list hasn't got. Here
`contracts-and-compat` is `must-not-change`, `rollout-and-sequencing` is `order`, and
`ui-depth` is `states-and-edges`.

## Questions this mode raises

Decisions only, a few words each, with a recommendation from what you read, and what was read
and why it doesn't settle this (`../research.md`, 4). The person may not be a developer: ask
what happens to people, not how it is built.

- `first-version`: "Launch without <the part that would take an epic of its own>?" Recommend
  yes when the done statement holds without it.
- `choices`: name the two ways and what each means for people: "When two people pick the same
  plot at once: first to pay gets it, or first to click?"
- `limits`: "The mail account sends 100 a day. Stay under it, or may it cost more?" Recommend
  staying inside what is paid for.
- `may-change`: "May agents rework the plot list while they are in there?" Recommend only what
  the plan touches.
- `must-not-change`: name what you found that others rely on, and ask what else.
- `cannot-be-undone`: "If an agent has to guess at something it can't take back (deleting
  records, writing to customers, spending money): leave that part out and say so, or go on?"
  Recommend leaving it out.
- `needs-a-person`: "This needs a payment account. Who opens it, and by when?" A log that waits
  for it says so; the others don't wait.

**When they don't know**, or say someone else does: leave the question `answer: null`. It goes
on the plan, where the team can answer it. Mark its item `assumed` and write the assumption:
the recommendation if it can be undone later; if it can't, that part stays out, and the log's
Out of scope says so. Say aloud every question you leave open.

## Steps (audit-led only)

N/A: interview-led. SKILL.md's six steps run, as **The steps** below changes them.

## What is filed

**This session files nothing**: no `create_items`, no documents, no links. It puts a plan
forward; when a person accepts it on Logbook, Logbook files its epics and logs itself, each
once, however often this runs. In the draft's `plan`:

- `epics`: `key`, `title`, `summary` (at most 120 characters), `overview` (two plain
  sentences: what it is, why it matters), `labels` when the board has fitting ones. One epic
  for each part people would notice on its own, three to seven logs in each. `epic` is `null`.
- `logs`, split as `feature` splits them, S or M where you can, **never XL**: `key`, `epic` (an
  epic's key), `title`, `summary`, `size`, `labels`, `repo` when it isn't this one, `touches`,
  `blocked_by` (keys of logs in any epic, only for what it can't start without), `acceptance`,
  `ux` (`none` or `at-build`) and `overview` (two plain sentences, then a "**Not included:** …"
  paragraph if any; the criteria are added for you).
- **A criterion** is something a stranger could check: what they do and what they then see. At
  most 500 characters. Never "works", "handles errors", "is fast".
- Keys never change once saved: they are how Logbook knows what it has filed.
- Leave models out: this session doesn't choose them.

Beside the draft, in its folder (`codebase-research.md` is there already):

- `project-spec.md`, for every agent that builds a part (each brief's first line sends them to
  it): `../feature-spec-template.md`, with logs named by title, since they have no numbers yet.
- `briefs/<log's key>.md`, one per log: `../log-template.md`, every section filled ("N/A, and
  why" where one doesn't apply), headings as they are there. **Leave out** Size, Acceptance
  criteria, Touches and Assumptions: they are written from the draft, with the project's
  rules and the way to the spec. An epic's is written from its overview. An assumption that is only for some logs names them: `"logs": ["<key>"]`. A log with
  `ux: "at-build"` also has `## What people see`: each state, the words, the main action. It
  names what it waits for by title, since no refs exist yet.

## Done well looks like

- Every part of the done statement is some log's criterion, and nothing else is planned.
- A builder who has only the brief, the project spec and the repo has nothing to ask.
- Nothing waits for something it could start without, so several agents can work at once.
- The person has heard every assumption and every open question.

## Saving: one script

Everything goes through `<skill dir>/scripts/project-plan.mjs`, run from inside the repo, in
the foreground. It keeps the draft on this Mac and the session, its specs and its plan on the
project, in one command; so `draft.mjs` isn't used, and neither are the plan tools directly.
Read all it prints. `say=` is a sentence to give the person as it is. What comes first
(`new=` and its list) is what others did on Logbook since the last command: to the plan, the
session, the project itself or the logs in it, or wrote in its conversation. It is printed
**once** (only `open` prints again what nothing was saved after), so tell the person at once,
whichever command it came with, and do what the `note=` under it says.
`closed=` (`closed` or `done`): the project was ended there. Give `say=`, and plan nothing more
until they choose: open it again (`set` with `{ "status": "open" }`), or end here.

| Command | When |
|---|---|
| `open PRJ-4 [--board <board>] [--draft "<path>"]` | First, always, a resume too. It takes the place of SKILL.md's "Start the draft". Give `--draft` only when a path was handed in; use the `path=` it prints from then on |
| `list [--board <board>]` | No ref was given: show them, ask which. None fits: the person makes one on Logbook, or asks you to (`create_project`) |
| `set --draft "<path>"` | The goal, done statement or date is settled |
| `save --draft "<path>"` | After every step and every round, and before a round is asked |
| `look --draft "<path>"` | Before every round |
| `check --draft "<path>"` | The plan or a brief changed. It saves, then prints the table in build order, each `problem=` to fix, and `to_write=`, what step 6 still has to write |
| `put-forward --draft "<path>"` | The person said yes to the plan |

`set` and `save` read JSON on stdin. Send `save` only what changed. A plain key replaces the
draft's; a list's name with `+` adds to it, or changes the entry with that `key` or `id`
(`+said`, `+questions`, `+readiness`, `+epics`, `+logs`, …; `../draft-format.md` has the keys).
`"-logs": ["<key>"]` drops one:

```bash
node "<skill dir>/scripts/project-plan.mjs" save --draft "<path>" <<'JSON'
{ "status": "asking",
  "+questions": [{ "key": "same-plot", "answer": "First to pay" }],
  "+readiness": [{ "id": "choices", "state": "person", "evidence": "first to pay gets the plot" }] }
JSON
```

## The steps

**1 · The goal.** `open` (a `--depth` goes in the first `save`, as `depth`), then two lines on what the project says so far, and: "What you tell
me is saved on the project, where your team can read it." **If the done statement or the date
is missing, ask for it now, before anything else and before you read any code**, in plain
text: "How will you know it's finished? Tell me what someone can do then that they can't do
today. And is there a date it has to be ready by?" Turn the answer into one to three sentences
a stranger could check, read them back, and `set` them once the person agrees
(that settles both items). "No date" is an answer: `save` the item `date` as `assumed`, with
an assumption of the same words. A wish ("better
booking") needs one follow-up: "What would I see that tells me it worked?" Then the invitation and the restatement, as in SKILL.md.

**2 and 3 · Reading, and where it lands**: `../research.md`; the picture as in SKILL.md.

**4 · Questions.** Two or three rounds of at most four; the night round is the last, never
skipped. If the code leaves more than four of its six open, it is two rounds: first `choices`,
`limits`, `may-change` and `must-not-change`, then the other two. `quick`: ask only what its
column settles and reading left open; often that is the night round alone. Each round:

1. `look`. For each new thing, one line to the person: who did what, and what it would change
   ("Bo says the mail account is paid for. Then the limit can go; shall it?"). What a teammate
   or an agent wrote becomes a recommendation in this round, never an `answer`; the leader's
   own answer, given in the app, is one.
2. `save` the round's questions with `answer: null`, a `key`, `read` and `open_because` each,
   then ask them.
3. `save` the answers, the readiness and any assumption at once.

**5 · The plan.** `save` it with `status: "drafting"`, then `check` and show its table: epics
as headings, logs numbered in build order. Then every assumption, every open question and what
is built meanwhile, and one question: "Put this forward for your team?" "Put it forward"
(Recommended), "Change something", "Not now" (all is saved on the project).

**6 · Putting it forward** (the banner's name for this step). Write `project-spec.md` and the
briefs. With more than three logs, dispatch brief writers as SKILL.md step 6 says, except that
each **writes its own `briefs/<key>.md`** and nothing else, and answers with its key alone.
`check`, fix each `problem=`, read three briefs yourself as a builder would, then
`put-forward`. If fixing changed what the person agreed to (a split log, a new criterion), show
that first.

**End** with its `say=`, then at most 50 words: what will be built, for whom, what was
assumed. A "yes, accept it" typed here doesn't count.

"File it" at any step means steps 5 and 6 now, with what is open written down as assumed.

## When it says `stopped=`

Give the person `say=`, let them choose, never choose for them:

| `stopped=` | Then |
|---|---|
| `not_enabled`, `no-tool`, `no-key`, `no-access`, `not_found` | End here. Save nothing elsewhere: no draft, no logs |
| `someone-planning`, `newer-session`, `newer-plan` | Theirs: `open PRJ-4 … --take-over` (this Mac's copy is set aside; `set_aside=` says where. Nothing reads it again: they may delete it). Yours: `save … --over`. Neither: stop |
| `newer-spec` | Theirs: read it (`get_project` with `spec`), bring `project-spec.md` in line, then `put-forward … --over`. Ours: the same command with `--over` |
| `news` | Tell what came in first. "Change it": back to the round or the plan it touches. "As it is", or their own words in `set`: the same command again |
| `closed` | As `closed=`, above |
| `other-server` | Whichever they choose: connect to the first one and run it again; or `open PRJ-4` for the one here, again with `--draft` and the path if it prints `own_draft=` |
| `accepted` | It is filed and locked. Show the refs and end |
| `no-answer`, `logs-moving` | After a `save`, go on: the next one sends it all. Any other: run it again; it looks before it sends |
| `error`, any other | `say=` holds Logbook's own words. Run it again only if they say to |

## Coming back

`/logbook:ideate project PRJ-4`, on any Mac, or `resume`: `open` finds this Mac's draft or
rebuilds it from the project, and says how the plan stands (`plan=`):

- `none`, `draft`: first `research.mjs status` (`../research.md`, **Going on later**), then go on
  at the step `next=` names (SKILL.md's resume table).
- `ready`: it waits for the team. A change stays in the session until you `put-forward` a
  whole new version.
- `sent-back`: the note, what you would change for it, then steps 5 and 6.
- `accepted`: show the refs, and `/logbook:loop <the epics' refs>` to build them. End.
