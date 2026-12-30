# Which board: the repo's, not the connection's default

Every Logbook connection has a default board. For an org key at the bare `/api/mcp` URL
(what Flight Deck registers), that default is the person's **personal** board, so work filed
from a repo would land there. A repo records its own board instead, and the skills pass it
as `board` on every call that takes one.

## The hard rule

Two boards can each have a LOG-42. Tools that take no `board` act on the connection's
board, so:

> **Never call a tool that takes no `board` with a ref from another board, and never use a
> ref from `briefing` or `backlog_stats` on another board. If a call refuses `board`, never
> retry it without `board`: stop and report.**

Put that sentence, word for word, with both slugs, in every subagent's brief whenever the
board isn't the connection's: *"Board: `logbook`. The connection's board: `personal`."*

## Resolve it once, at the start

The first answer that applies wins:

1. **A board the person names** ("file it on the ops board"), or one your orchestrator handed
   you in your brief.
2. **`LOGBOOK_BOARD`** in the environment, under the same slug rule. Flight Deck sets it per
   workspace.
3. **`board` in `.logbook/logbook.json`**, read only at the git top (in a worktree, the
   worktree's own top): `{ "version": 1, "board": "<slug>", "server": "https://www.logbk.dev" }`.
   It is used only when all of these hold (the same v1 contract Flight Deck implements):
   the file is at most 64 KiB of valid UTF-8, with no NUL byte, holding exactly one JSON object; exactly one
   `version` key, the JSON integer `1` (not `1.0`, `1e0` or `"1"`), at most one
   `board` and one `server` key (keys count after decoding, at the top level only; nested
   ones are ignored), and no trailing commas; `board`, ASCII and never trimmed, lowercased,
   matches `^[a-z0-9][a-z0-9-]{0,63}$`; `server` is present, a plain `http(s)` URL of printable ASCII whose host
   is a DNS name or a bracketed IPv6 address (`http://[::1]:3000`), and the server you are
   connected to; and `.logbook` is a folder, with neither it nor the
   file a link that leads out of the repo (`outside-repo`, `dangling-link`,
   `not-a-folder`).
4. **The connection's default** (no `board` argument).

`board: "personal"` (named, in the variable, or in the file) means the personal board.

Steps 2 and 3 are a script in this folder. `<skill dir>` is the base directory shown when
the skill loads; this file is `<skill dir>/../_shared/board.md`.

```bash
sh "<skill dir>/../_shared/scripts/board.sh" --mcp claude:<server name>   # or codex:<server name>
```

`<server name>` is the name the Logbook MCP server has in your CLI (`logbook` if you leave
it off; tools named `mcp__logbook__…` mean `logbook`). `--mcp` reads the server's URL from
the CLI's MCP config inside the script and prints only its origin.
**Never run `claude mcp get` or `codex mcp get --json` yourself: they print the API key.**
If you know the URL another way, pass `--server <url>` instead. With neither, or for a connector with no URL
(claude.ai's), the file's board is used and the output says the server wasn't checked.

It prints `key=value` lines: `board=` (empty means the connection's default),
`source=env|file|default`, and with `default` a `reason=`. Relay every `warning=` line.
Then **say once which board you are using and why**, whatever the source:

- *"Using board `logbook` from `.logbook/logbook.json`."* (or *"from `LOGBOOK_BOARD`"*)
- `server-mismatch` / `bad-server`: *"`.logbook/logbook.json` names https://logbk.dev, but
  this session is connected to http://localhost:3000, so I'm not using its board."*
  (`no-server`: the file names no server, so it isn't used.)
- the default: *"No board set for this repo (no `.logbook/logbook.json`), so this goes to
  the connection's own board, `personal`."* That is usually the personal board, which is
  why it is said out loud.

**No shell?** Do the same by hand: read the variable, then the file at the top that
`git rev-parse --show-toplevel` prints (nowhere else), check it as step 3 says, and compare
the servers' scheme, host (one leading `www.` dropped) and effective port (443 or 80 when
omitted); a path doesn't matter, and a URL with `@`, `?` or `#` never matches.

Don't write `.logbook/logbook.json` yourself unless the person asks. Flight Deck writes it.

## Same board as the connection, or not?

Call `list_boards` once. The entry with `this_connection: true` is the connection's board.
Find the resolved board in the list, comparing case-insensitively; `personal` means the
entry with `personal: true`, whatever its slug (`personal-2` and so on).

- **Not in the list:** the key can't reach that board. Say so and stop; don't fall back.
- **It is the `this_connection` entry**, or you resolved nothing: every tool works as usual.
- **Otherwise it is another board**, and the hard rule applies to everything below.

`list_boards` also returns `accepts_board`: the tools that take `board`. Trust it over a
tool's schema. On an older server it is short: `create_item`, `create_items`, `list_backlog`,
`pull_item`, `list_labels`, `create_label`, `link_repo`, `escalate_items` and `linked_logs`, and
**`pull_items` is not on it** although its schema lists `board`: that server refuses it. A newer
one has nearly every tool that acts on one board, with `update_item`, `report_run`,
`read_run_channel` and, where projects are switched on, `create_project`, `get_project`,
`list_projects`, `update_project`, `read_project_plan`, `write_project_plan` and
`read_project_channel`. `send_message` is on neither: its own `board` means something else.

## Use it

- **Pass `board: "<slug>"` on every tool in `accepts_board`.** When the answer was the
  connection's default, leave it out.
- **Labels are per board.** Tag only from `list_labels(board: …)`.
- **Refs come from the resolved board:** from the person, or from `list_backlog(board, …)`.

## On another board

These act on the connection's board only, unless `accepts_board` lists them; then pass `board`
and use them as usual:

- **Writes by number:** `update_item`, `update_items`, `add_note`, `attach_document`,
  `add_task`, `complete_task`, `link_items`, `delete_note`.
- **Reads by number:** `pull_items`, `get_item`, `get_document`.
- **Board-wide write:** `archive_done_items` archives every done log on the connection's
  board. Never call it unless the resolved board *is* the connection's.
- **Board-wide reads:** `backlog_stats`, `recap`, `history_for_files`, and `briefing` (which
  also marks your inbox read; the inbox isn't per board).

`update_item(number: 42)` would change LOG-42 on the connection's board: a different log.
Instead:

| You need | Do this |
|---|---|
| Claim (assign yourself, `in_progress`) | `pull_item(board, query, claim: true)`, one per log |
| Read logs (workers too) | `pull_item(board, …)`, one per log, instead of `get_item` or `pull_items` |
| Search | `list_backlog(board, search: …)` instead of `pull_items(search: …)` |
| The backlog's shape | `list_backlog(board, verbosity: "refs", limit: 200)` and count, instead of `backlog_stats` |
| Your queue, the next item | `list_backlog(board, assignee_email: …)` or `list_backlog(board, status: "backlog")`, instead of `briefing` |
| What closed recently | `list_backlog(board, status: "done", include_done: true, updated_since: …)`, then `pull_item(board, …)` per log for resolutions and PRs, instead of `recap` |
| Anything else: a note, a link, a status or resolution, a task, a document, a link between logs, history | Skip the call. List each write you couldn't make (the ref and the exact text) in your report, under **Writes not made**, and in the PR body when there is one, so a person can apply it. |

`report_run` (the run report `logbook:build` makes as it builds, `logbook:loop` makes for its
batch claim and each review round, and `logbook:review` makes when a person asked for the
review directly, on servers that have it) follows the same rule: pass `board` when
`accepts_board` lists it. When it doesn't, skip the call and list what it would have said
under **Writes not made**.

`pull_item`'s `documents` array says whether a `ux-spec.md` is attached, but only
`get_document` reads it. If a step needs a read you can't make, say so and stop that step;
don't build without it. The lasting fix is to connect to the board's own URL
(`<server>/api/mcp/<slug>`), so the connection's board is the repo's board: offer it once,
and don't change anyone's MCP config yourself.
