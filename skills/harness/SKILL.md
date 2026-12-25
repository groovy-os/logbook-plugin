---
name: harness
description: Starts and exports a board's harness — the rules, guiding docs and skills every agent session on that board works by, kept on Logbook in the stages plan, build, design and review. `init` writes a lean starter pack filled from the repo, with every unknown left as a marked blank; `import` sorts an existing CLAUDE.md or AGENTS.md into harness entries, lists duplicates and contradictions for the person to settle, then offers one optional pull request trimming the file to a pointer; `export` writes a read-only snapshot of the harness into the repo as one pull request. Use when the user runs /logbook:harness, says "start a harness", "build a custom harness", "starter pack", "import my CLAUDE.md", "move our agent rules into the harness", "trim CLAUDE.md", or "export the harness". It never writes to a harness that already has entries without asking, and changes the repo only through a pull request the person accepts.
argument-hint: "init [--with <checkout>]... | import [CLAUDE.md|AGENTS.md]... | export"
---

# The harness

A board's **harness** is what its agents work by: **rules**, **guiding docs** (what the
product is, how the code is built, how it should look) and **skills** (a team's own
playbooks). Entries are filed under **stages** — `plan`, `build`, `design`, `review`, plus
any custom stage a team adds — and a short **always-on core** loads in every session. It
lives on Logbook, per board, so every repo linked to the board and every engineer's session
gets the same harness, and it can shrink as well as grow: retiring an entry is as ordinary
as adding one.

This skill starts one. It never edits a harness entry that already exists, and it writes
nothing into the repo except the trim pull request the person accepts and the export pull
request the person asks for.

## Before you start

- **Which board.** Resolve it as `../_shared/board.md` (from this skill's directory) says,
  and say once which board you are using and why. All eight harness tools take `board`;
  pass it on every call when the board is not the connection's own.
- **The harness tools** (Logbook MCP, arguments in snake_case): `get_harness` (`status`,
  `stage`, `kind`, `core`, `include_bodies`), `get_harness_entry` (`number`, `history`,
  `version`), `create_harness_entry` (`kind`, `title`, `body`, `stages`, `tier`, `core`,
  `note`), `update_harness_entry` (`number` plus the fields that change, `note`,
  `expected_version`), `retire_harness_entry` (`number`, `note`, `expected_version`), and
  `create_harness_stage` / `update_harness_stage` / `retire_harness_stage`. If
  `get_harness` is not among your tools, the server is too old for the harness: say so and
  stop.
- **The script** is `scripts/harness-scan.mjs` in this skill's directory (the base
  directory shown when the skill loads). It needs only Node, reads the repo, and never
  talks to Logbook: you read and write the harness through the tools, and hand the script
  a saved `get_harness` answer.

  ```bash
  node <skill dir>/scripts/harness-scan.mjs init   [repo] --harness <file> --board <slug> --board-name <name> [--with <checkout>]... [--linked <owner/name>]... [--confirmed] [--date <YYYY-MM-DD>] --json
  node <skill dir>/scripts/harness-scan.mjs import [repo] --harness <file> --board <slug> --board-name <name> [--file <path>]... [--date <YYYY-MM-DD>] --json
  node <skill dir>/scripts/harness-scan.mjs trim   [repo] --board <slug> --moved <section id>... --expect <path>=<sha256>... [--file <path>]... [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] --json
  ```

  Exit `0` done, `3` could not run (the message says why). `init` and `import` only read.
  `--harness` is required for both: without the board's harness, init could not know to
  ask first and import could not find duplicates. A board with no harness still answers
  (`"entries": []`); save that.
- **Save `get_harness` answers outside the repo**, in a fresh temporary folder
  (`mktemp -d`), exactly as the tool returned them. Never write scratch files into the repo.
- **The core is capped at 8,000 characters** (a session's start-of-session context is
  10,000). The cap is on the whole core file the server serves: a header naming the board,
  then each core entry with its title and a cite line. The script counts it that way and
  keeps imported and starter entries inside it; anything that won't fit goes to a stage.
  Pass `--board <slug> --board-name <name>` (the name as `list_boards` gives it) so the
  header is counted exactly; without them a long header is reserved.

## Which sub-command

| Invocation | Does | Writes |
|---|---|---|
| `/logbook:harness init` | Builds a starter pack for the board, filled from the repo, with marked blanks. | Harness entries, after the person sees the plan (and agrees, if the board has a harness already) |
| `/logbook:harness import [file]...` | Sorts CLAUDE.md / AGENTS.md into harness entries and reports where every section went. Then offers the trim. | Harness entries the person approves; the trim branch and pull request only if accepted |
| `/logbook:harness export` | Writes a snapshot of the board's harness into the repo: the core as CLAUDE.md and AGENTS.md (replacing them), stages and docs under `.logbook/harness/`, skills under `.claude/skills/`. See [Export](#logbookharness-export). | One branch, one commit, one pull request. Never the board |
| `node <skill dir>/scripts/harness-load.mjs core\|<stage>` | Loads the board's harness into a session: the core (the SessionStart hook runs this) or one stage's file (the `harness-<stage>` skills run this). See [Loading the harness](#loading-the-harness-into-sessions). | Only its cache, `~/.logbook/harness/` |
| `/logbook:harness` | Reads `get_harness`: with no active entry, explains the harness and offers `init` (and `import`, when the repo has a CLAUDE.md or AGENTS.md); with entries, lists the stages and counts. Never runs a sub-command unasked. | Nothing |

## Blanks

A starter entry never guesses and never pads. Anything the repo can't tell is a **blank**:

```
[[blank: Who uses it, and what job do they need it to do?]]
```

The prompt says what belongs there. The team fills blanks in Flight Deck's Harness tab, or
you fill one when they tell you the answer: `get_harness_entry`, then
`update_harness_entry` with the new `body` and `expected_version` set to the version you
read. Never replace a blank with an invented answer.

## `/logbook:harness init`

1. **Board and harness.** Resolve the board. Call `get_harness` (`board`; the defaults
   are fine) and save the answer to a temporary file. A board "already has a harness" when
   any entry in it is active.
2. **Which repos.** The pack covers the board, not just this repo. Ask once: "This board
   may span other repos. Are any of them checked out here? Give me their paths, or the
   `owner/name` of any that aren't." Pass each checkout with `--with <path>` and each
   other repo with `--linked <owner/name>`. With no answer, run with this repo alone. The
   script sorts repos by name, so the pack is the same whichever repo you run it from.
3. **Plan.** Run `init … --harness <file> --board <slug> --board-name <name> --json`. It reads each repo's README, package
   manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, …) and
   CLAUDE.md / AGENTS.md, and returns:
   - `decision`: `write` or `ask`;
   - `creates`: the entries to write now (empty when the decision is `ask`);
   - `proposed` and `skipped`: what it would add, and the titles the board already has;
   - `report`: a markdown table of entries, stages and blanks.

   The pack: `product.md`, `architecture.md` and `design.md` (docs), one always-on core
   rule, two starter rules per default stage, and a skill stub (a playbook) per stage.
4. **Ask when the board has a harness.** With `decision: "ask"`, show the report and ask:
   "This board's harness already has N entries. Add the M starter entries it doesn't
   have, or stop?" Write nothing until they answer. Yes → run again with `--confirmed`
   and use that `creates`. No → stop; nothing was written.
5. **Show, then write.** Show the report. Then create each entry in `creates`, in order,
   with `create_harness_entry`: pass `kind`, `title`, `body`, `stages`, `core`, `note`,
   and `tier` for rules only. Do not change a body on the way. If a call is refused, stop
   there and report what was created and what was not.
6. **Report.** List the created entries by number and title, the blanks still to fill
   (count per entry), and where to fill them. If the report found a CLAUDE.md or
   AGENTS.md, offer `/logbook:harness import` next.

## `/logbook:harness import`

### Plan and report

1. **Board and harness.** Resolve the board. Call `get_harness` with
   `include_bodies: true`, and save the answer: duplicates and contradictions are found
   against the bodies.
2. **Plan.** Run `import … --harness <file> --board <slug> --board-name <name> --json`. With no `--file`, it reads CLAUDE.md,
   AGENTS.md and `.claude/CLAUDE.md` where present, each once (a CLAUDE.md that links to
   AGENTS.md is read as AGENTS.md). The plan splits each file into sections (at its
   headings; a lone `#` title is the title) and puts **every section in exactly one
   bucket**:
   - **stage rule**: instructions, filed under the stages it is about; a short rule that
     is about no stage in particular joins the always-on core while the core has room;
   - **guiding doc**: description (architecture, stack, commands, domain), filed under
     its stages;
   - **kept in the file**: the title, sections that are only `@file` include lines,
     sections about the repo rather than agents (license, contact), sections marked
     `<!-- logbook:keep -->`, and anything over 50,000 characters. The marker keeps the
     section it is written in, anywhere from just under its heading to its last line; it
     never carries over to the heading below it.

   An `@file` include line inside a section that moves never goes into its entry (nothing
   on the server expands it). The report says so, and the trim keeps the line in the file.

   A section that **duplicates** a harness entry (or an earlier section), or
   **contradicts** one (opposite instructions about the same thing), is **held**: listed,
   not created.
3. **Show the report**: the `report` field, word for word. It names every section once,
   with where it lands and why, then lists what needs a decision.
4. **Settle every held section with the person; resolve none yourself.** Ask in rounds of
   at most four, each naming both texts. The choices:
   - *Create it anyway*: create its entry from `held_entries` (match on `source`).
   - *Skip it: the harness already says this*: create nothing.
   - *Replace harness #n with it*: `update_harness_entry` on #n with exactly the fields
     in the `update` of the section's `held_entries` entry, from its `replaces` item for
     #n (the body has its include lines already taken out; never send the raw section),
     `expected_version` from `get_harness_entry`, and a `note` naming the file. If #n's
     version is no longer the one in the saved `get_harness` answer, run the plan again
     first: its core count used the old entry. When that item says `fits_core: false`,
     the new body would take the core past 8,000 characters as the server renders it, so
     its `update` also takes #n out of the core and files it under stages (the report
     says which). Say so when you offer the choice, and never send only the body.
   - *Keep it in the file*: create nothing; it stays in the file.

   A contradiction is the team's call. Never pick a side because one text is newer or
   longer.
5. **Write.** Once they approve the plan, create every entry in `creates`, then the held
   ones they chose, with `create_harness_entry` (same fields as init). Stop at the first
   refusal and report what was and wasn't created.
6. **Keep the list of what moved.** A section has **moved** only when the harness now
   holds it: its entry was created, it replaced harness #n, or the person skipped it
   because the harness already says it. A skip counts only when its twin really is in the
   harness: a duplicate of harness #n, or of an earlier section whose entry was created.
   A skipped duplicate of a section that was not created has not moved. Write the moved
   section ids (`source`, e.g. `CLAUDE.md#3`) down as you go. A section whose create was
   refused, never ran, or that the person declined, kept in the file or left undecided,
   has not moved. Keep `file_hashes` from the plan too: the trim needs them.
7. **Report** the entries created (number, title, stages or core), the sections kept in
   the file, and the held sections with what was decided for each.

### The trim: one pull request, only if accepted

The trim shrinks each imported file to its title, a short pointer to the board's harness,
its include lines, and every section that has not moved. Only the sections you pass with
`--moved` leave the file, so a rule that never reached the harness can't be deleted. With
nothing moved (every write refused or declined), don't offer the trim. Nothing in the repo
changes unless the person says yes.

1. **Before offering, check that sessions load the harness.** The plugin's session-start
   loader is a hook under `<skill dir>/../../hooks/`. If this plugin has no harness hook
   there, trimming would take these rules out of every session: say so plainly and
   recommend declining for now. Offer it either way; it is the person's call.
2. **Offer it once.** Show `trim_preview` (characters before and after, sections moved and
   kept; it assumes every entry in `creates` was written, so name any that wasn't) and
   ask: "Open one pull request that trims CLAUDE.md to a pointer to the harness?
   You can decline; nothing in the repo changes then." Declined → stop. No branch, no file.
3. **Accepted.** Find the base branch the way `/logbook:map` does
   (`git symbolic-ref --short refs/remotes/origin/HEAD`, else
   `git ls-remote --symref origin HEAD`, else the plugin's `baseBranch`), then run:

   ```bash
   node <skill dir>/scripts/harness-scan.mjs trim --board <slug> --base <base> \
     --file CLAUDE.md [--file AGENTS.md] --moved <id> [--moved <id>]... \
     --expect CLAUDE.md=<sha256> [--expect AGENTS.md=<sha256>] --message "<message>" --json
   ```

   - `--moved` each section id on your moved list (step 6), and nothing else. Every other
     section stays in the file. An id that names no imported section stops the trim.
   - The message follows the repo's commit convention (read `git log -20 --format=%s`):
     `docs(harness): …` in a conventional-commits repo; the default is `harness: …`.
   - `--expect` each file with its hash from the plan's `file_hashes`. The section ids
     are positions in the text that was imported, so the script refuses a file that
     changed since: then run import again and settle its sections before trimming.
   - The script fetches `origin/<base>` and refuses if a file there differs from the one
     you imported: then the person must commit and merge (or discard) their change first.
   - It cuts `harness/trim-<yyyy-mm-dd>` (with `-2`, `-3`, … if taken) with `--no-track`
     into a new sibling worktree, writes only the trimmed files, and commits only them
     (`git commit -- <files>`). It never touches the person's checkout, and never
     reuses, resets or removes an existing branch or worktree. Its answer names the
     folder (`worktree`), next to the repo as `<repo>-harness-trim-<date>`.
4. **Push and open the pull request** from the new worktree, with an explicit refspec:

   ```bash
   git -C <worktree> push -u origin refs/heads/<branch>:refs/heads/<branch>
   gh pr create --repo <owner/name> --base <base> --head <branch> --title "<title>" --body "<body>"
   ```

   The body says the file's rules now live in the `<slug>` board's harness, lists the
   entries created (number and title) and the sections kept, and that declining or
   closing the pull request changes nothing. Never merge it.
5. **Tell the person where the worktree is**, and that once the pull request is open it
   can go with `git worktree remove <worktree>` (the branch stays on the remote). Don't
   remove it yourself unless they ask.

## `/logbook:harness export`

Writes a **snapshot** of the board's harness into the repo as one pull request, so a team
can keep a copy, share it with people and tools not on Logbook, or leave. The harness on
Logbook stays the source of truth: the export never updates itself and is never read back.
It only reads the board: it calls no harness tool and every request is a GET.

**What it writes.** When a board's harness is active, it replaces the repo's CLAUDE.md
and AGENTS.md (the owner's decision, 2026-12-06): the export writes the harness version
in their place. It does not merge into them or append to them. A `.claude/CLAUDE.md` the
team wrote is retired the same way (LOG-250): replaced, in the same commit, with a short
pointer that opens with the notice and says the rules now live in the harness, exported to
the root CLAUDE.md. It holds no copy of the core, so a session doesn't load it twice
(`retired` in the result). A pointer an earlier export wrote is left as it is, and a
`.claude/CLAUDE.md` that is a link is never written through: it stays, sessions still load
it, and the report says so (`claude_dir_md` in the result). When CLAUDE.md or AGENTS.md
on the base is a link to `.claude/CLAUDE.md`, the export stops (dry run included) with
"CLAUDE.md is a link on the base branch: the export won't write through it": a pointer
there would leave sessions with no core.

The snapshot notice is what marks a file as the export's. If you turn an exported file
back into your own (CLAUDE.md, AGENTS.md, the pointer, a skill), delete its notice line:
a later export may rewrite a file that carries it, and while a CLAUDE.md carries it over a
core that isn't the live one, every session is told that the copy differs.

**What a session does with the copy.** The session loader fetches the live core as always,
keeps its gates and prints the session's card, and compares the exported copy with the live
one. While they are the same, it says so in one line and doesn't print the core a second
time. Once the harness changes, or someone edits the copy, it says in one line that the
copy differs and prints the live core. So an old export never holds back a changed rule; a
new export makes the two the same again. It leaves the text out only when everything it can
check says the session reads that very text from the repo; any doubt it can see prints it.
What counts as doubt, what prints it twice and what it can't see are under **Loading the
harness into sessions**.

| File | Holds |
|---|---|
| `CLAUDE.md`, `AGENTS.md` | The always-on core as the server serves it, then where the stages, docs and skills are. The two files are the same; a CLAUDE.md that links to AGENTS.md stays the link |
| `.logbook/harness/README.md` | What the export is, and its files |
| `.logbook/harness/stages/<key>.md` | Each default stage with entries, its attached custom stages inside it |
| `.logbook/harness/docs/<name>.md` | Each guiding doc |
| `.claude/skills/<name>/SKILL.md` | Each skill, with the `name` / `description` frontmatter Claude Code needs |
| `.claude/CLAUDE.md` | Only when the base holds one the team wrote: a pointer to CLAUDE.md, no copy of the core |

Every file opens with a notice that it is a snapshot and will not update itself (a
SKILL.md opens with its frontmatter, then the notice). No file holds a key or a server
URL: if an entry's text would put one in a file, nothing is written. A re-export removes
what an earlier export wrote and this one doesn't (`.logbook/harness/**`, and skill files
that open with the notice).

**Skill folders.** A skill's folder is named from its title (`Release checklist` →
`release-checklist`); a `name` in the skill's own frontmatter is not used. A skill folder
the team wrote by hand (its SKILL.md does not open with the notice) is never written into
or removed: an exported skill that would take its name goes to `<name>-<number>` instead,
and the report says so under **Needs attention**. Names are compared regardless of case,
so a hand-written `Release/` holds `release` too (on a case-insensitive disk they are one
folder). Two exported skills never share a folder.

**The script** reads the harness the way the session loader does: the key and server only
from `LOGBOOK_API_KEY` or the `logbook` MCP server in your own Claude Code config, the
board from `LOGBOOK_BOARD`, then `.logbook/logbook.json` (its board only), then the MCP
URL. Never read those config files yourself or pass a key on the command line.

```bash
LOGBOOK_BOARD=<board> node <skill dir>/scripts/harness-export.mjs [repo] [--base <branch>] [--date <YYYY-MM-DD>] [--message <text>] [--dry-run] [--json]
```

Exit `0` done, `3` could not run (no key, no board, a read refused, a path git ignores, a
link on the way; the message says why). A failed read stops it: an export is never built
from a cached copy.

1. **Board.** Resolve it as `../_shared/board.md` says and pass it as `LOGBOOK_BOARD`.
2. **Plan.** Run it with `--dry-run --json`. With `"empty": true` the board has no
   harness: say so and stop; nothing was written. Otherwise show the `report` (each file,
   its size, and anything under **Needs attention**).
3. **Flags.** A core over 8,000 characters (the core as the server serves it) is flagged:
   the server leaves the entries that don't fit out of the core file, so CLAUDE.md doesn't
   hold them, and one that is in no stage is in no file at all (`not_exported`). Say so
   plainly and suggest moving them to a stage or shortening them, then exporting again.
   When the core fits but the written CLAUDE.md (the notice and the list of files added)
   passes 8,000, that is flagged too (`agent-file-long`). A skill moved off a hand-written
   skill's name is listed (`skill-renamed`). The person may export anyway.
4. **Confirm once**: "This replaces CLAUDE.md and AGENTS.md with the `<board>` harness
   version and adds N files, in one pull request. Go ahead?" When `retired` lists
   `.claude/CLAUDE.md`, say so too: its current text is replaced with a short pointer to
   CLAUDE.md, not merged into it. No → stop.
5. **Export.** Run it again without `--dry-run`, with the base branch found the way
   `/logbook:map` does and a message in the repo's commit convention (`docs(harness): …`
   in a conventional-commits repo; the default is `harness: …`). It cuts
   `harness/export-<yyyy-mm-dd>` (`-2`, `-3`, … if taken) with `--no-track` into a new
   sibling worktree, `<repo>-harness-export-<date>`, writes only its own files and
   commits only them (`git commit -- <paths>`). It never touches your checkout, never uses
   `git add -f`, and never touches `.logbook/logbook.json`. With `"up_to_date": true` the
   repo already holds this snapshot: no branch was made.
6. **Push and open the pull request** from the new worktree, as the trim does:

   ```bash
   git -C <worktree> push -u origin refs/heads/<branch>:refs/heads/<branch>
   gh pr create --repo <owner/name> --base <base> --head <branch> --title "<title>" --body "<body>"
   ```

   The body says it is a snapshot of the `<board>` board's harness that will not update
   itself, that it replaces CLAUDE.md and AGENTS.md (and `.claude/CLAUDE.md` with a pointer
   when `retired` lists it), lists the files, and repeats any flag. Never merge it.
7. **Tell the person where the worktree is**, and that it can go with
   `git worktree remove <worktree>` once the pull request is open.

The rules are in `scripts/harness-export-rules.mjs` (pure) and the I/O in
`scripts/harness-export.mjs`.

## Loading the harness into sessions

The harness reaches a session over HTTP, as plain markdown, not through MCP:

- **The core, at every session start.** The plugin's `hooks/hooks.json` runs
  `node "${CLAUDE_PLUGIN_ROOT}/skills/harness/scripts/harness-load.mjs" core` on
  SessionStart (`startup`, `resume`, `clear`, `compact`, `fork`), so the core is in context
  from the first message, after `/clear`, again after compaction, and in a forked session.
  The command string never changes.
- **A stage, when its work starts.** Four small skills each run the loader for one stage:
  `harness-plan`, `harness-build`, `harness-design` and `harness-review`. The work skills
  load their own stage the same way: `build` loads `build`; `review` loads `review`; `ux`
  loads `design`; `ideate`, `add`, `plan` and
  `autopilot` load `plan`. A default stage's file already
  holds any custom stage attached to it, so there is no stage list to read.

- **The session's card, after the core.** The same hook ends with the board, the session id,
  the logs this session has claimed and one next step. In a forked session it also says that
  it replaces the first session's card. A run by hand never prints it. The
  card and the core's gates come from the core Logbook gave, whatever a file in the repo says.

```bash
LOGBOOK_BOARD=<board> node <skill dir>/scripts/harness-load.mjs core | plan | build | design | review | <custom stage key>
```

It prints the file, a stale copy, one "Harness unavailable" line, or nothing, and always
exits `0`:

| What happens | Prints |
|---|---|
| `GET {server}/api/harness/{board}/core` (or `/stages/{key}`) answers 200 with entries | the file, cached with its ETag |
| 200 with `*No core entries yet.*` / `*No entries in this stage yet.*` | nothing (no harness); the cached copy is dropped |
| 304 to `If-None-Match` | the cached copy |
| 401, 402, 404, 5xx, a network error, or no answer in 2 seconds | the cached copy, opened by "cached copy from <date> (stale)"; with no cached copy, one line: "Harness unavailable. <why> and there is no cached copy, …" |
| no board | nothing, without a request |
| no key, and a `logbook` command line signed in | what it answers: the file, or its cached copy marked stale |
| no key, and that isn't installed, isn't signed in, fails or takes 5 seconds | nothing |
| `.logbook/logbook.json` names another server than the key's | one line, "Harness not loaded. …", without a request |
| `core` at a session's start, and everything it can check says the session reads an exported copy of it in the project's files (below) | fetched or cached as above, then compared. The same text, line endings and blanks at a line's end aside: one line, "Harness core not loaded twice. …", with the export's date, in place of the core. Another text: one line, "Exported copy differs. …", then the core as above |
| `core`, and any doubt about that it can see; or nothing served and nothing cached | what it prints with no copy there: a core printed twice is the safe side |

- **When an exported copy counts.** The project's CLAUDE.md opens with this board's notice,
  the core and the export's `# The rest of this harness` heading, or it really imports an
  AGENTS.md that does (an `@AGENTS.md` line of its own, not in code, a comment or an HTML
  block). Each of these is doubt, and prints the core:
  - **The session may read another folder's CLAUDE.md**: it has gone into another checkout (a
    worktree, `/cd`), or out of the project's folder. Two things the hook is told must both
    say it hasn't: the folder its shell is in (`cwd`), and the folder its transcript is kept
    under (`transcript_path`), which stays with the session when a `cd` takes the shell back.
    One that is missing or odd is doubt, and so are a transcripts' folder named by hand
    (`CLAUDE_CODE_PROJECT_DIR_NAME`) and a run by hand. In a folder below the project's, a
    linked or imported copy doesn't count.
  - **Claude Code may not load the file**: `claudeMdExcludes`, `managed-only` or
    `CLAUDE_CODE_DISABLE_CLAUDE_MDS` in the environment, in your own settings, or in the
    settings of the project, its checkout or the main checkout of its worktree; a
    `permissions.deny` rule there that could cover a `Read` of the file (`Read`,
    `Read(./CLAUDE.md)`, `Read(**/*.md)`; not `Read(./.env)`); settings that aren't JSON; a file over 4 MiB; a link out of the project; a project inside a session's
    scratchpad or a folder named `.artifact-work`.
  - **Claude Code may drop part of it**: a core with an HTML comment in it, which it takes out
    of a CLAUDE.md.
  - An exported AGENTS.md alone, another board's export, or a pointer is no copy.
- **What still prints it twice.** The export is current and the session does read it, and yet
  the core is printed too, because the check can't tell:
  - a session started in a subfolder of the repo;
  - a worktree of a bare repo, and a submodule;
  - any `claudeMdExcludes` entry, even one about another folder;
  - after a compaction, a session that went into a worktree, even one that holds the current
    export;
  - by Claude Code's documentation, a worktree session of the desktop app, from its first
    start (not tried).
- **What it can't see.** A session started with `--setting-sources` (or an Agent SDK
  `settingSources`) that leaves out `project`, or with one of the settings above in
  `--settings`, in `--disallowedTools` or in an organization's managed settings, or with a
  deny rule that names the project through a linked folder, doesn't load the project's
  CLAUDE.md, and no hook is told. On a repo that holds a current export, such a
  session gets the one line and not the core. So does one that went into a worktree whose
  path differs from the project's only in marks (`app_v2` beside `app-v2`: their transcripts
  share a folder) and whose shell went back. Its gates and card are as always. Run the loader
  by hand there, or don't export.
- **The key, and where it may go.** The key and the server come only from you, never from
  a file in the repo.
  - The key is `LOGBOOK_API_KEY`, or the `Authorization: Bearer` header of the `logbook`
    MCP server in your own Claude Code config (local scope, then user scope), which the
    script reads itself. In a linked git worktree it also reads the local scope of the
    repo's main checkout, and only when that repo's own `.git` folder lists the worktree.
    When an agent runs it, and neither these nor the command line gives an answer, it uses
    the entry filed under the folder the session was started in, if that has an address and
    a key, and only when the session's own transcript in your Claude folder says it started
    there. Whatever answers without that keeps its answer. A repo's `.mcp.json` is never read, and no `${VAR}` in any file
    is ever expanded, so no environment variable can become a key or a server.
  - A request goes only to that `logbook` server's origin, or to `https://www.logbk.dev`
    when there is only `LOGBOOK_API_KEY`. A redirect is followed only to the same host.
  - With a key it asks nothing else. It never writes the key to stdout, stderr, the cache or
    an error message, and you never read those config files yourself.
- **No key** (a project never connected, or a claude.ai connector): the person's `logbook`
  command line is asked, with the sign-in they made with `logbook login`, which this script
  never reads. It is found on `PATH`, never inside the project or through a link into it. A
  board from the repo's file is asked for only on the server that file names, and the command
  line uses only a sign-in made for that server.
- **The board**: `LOGBOOK_BOARD`, then `.logbook/logbook.json`, through
  `../_shared/scripts/board.sh`, then the board in a board-bound MCP URL
  (`/api/mcp/<slug>`). The repo file supplies only a board: its `server` is only compared
  with the one the key goes to. When the board would come from the file and its server is
  another one, nothing loads and one line says so ("Harness not loaded. …"); the key is
  never sent to the file's server. With no board, nothing loads; it never guesses
  `personal`.
- **The cache**: `~/.logbook/harness/<server host>/<board>/`, so a local server and
  production never share one. It holds the files and their ETags, never the key. There is
  no TTL: every load revalidates, and the cache is used only when that fails.
- **Budget**: the core is printed within 8,000 characters (the server holds it there; a
  stale note can't push it over). The fetch has 2 seconds and the whole run 8; the hook's
  own timeout is 15.
- `LOGBOOK_HARNESS_DEBUG=1` says on stderr why nothing was printed.

The rules are in `scripts/harness-rules.mjs` (pure) and the I/O in
`scripts/harness-load.mjs`, with the key, the board and the fetch in
`scripts/harness-io.mjs` (shared with the export).

## Log first, and the closing check: a rule that is also a switch

A board can have its sessions refuse code changes until they have claimed a log. The switch
is one line of its own in an **always-on rule** (`core: true`, kind `rule`):

```
Gate: log-first
```

A doc or a stage's rule with that line switches nothing on, and neither does a sentence that
mentions it. The rule's other words are what every agent reads, so they must also say when an
agent may file a log itself; otherwise it is told to get one and not how. The README's **Log
first** section says what is refused, what never is, and how a person waves a session through.

A second switch works the same way, alone or beside the first
(`Gate: log-first, closing-check`): once a log's pull request is open, the session is asked
once which rules it used, whether one should change, whether the map moved and whether it
found a weakness (the README's **The closing check**).

Whether to switch it on is the team's decision: propose the rule with
`propose_harness_change` and let a person approve it. Never add the line to a rule on your
own, and never take it out to get past a refusal.

## What this skill never does

- Edits or retires an existing harness entry, except the *Replace harness #n* choice the
  person made.
- Writes a harness entry before the person has seen the plan, or adds to a harness that
  already has entries without a yes.
- Changes the repo outside the accepted trim and the export the person asked for, uses
  `git add -f`, or touches `.logbook/logbook.json`.
- Writes to the board during an export.
- Fills a blank with a guess, or settles a duplicate or a contradiction itself.
