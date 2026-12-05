# Which board: the repo's, not the connection's default

Every Logbook connection has a default board. For an org key at the bare `/api/mcp` URL
(what Flight Deck registers), that default is the person's **personal** board, so work filed
from a repo would land there. A repo records its own board instead, and the skills pass it
as `board` on every call that takes one.

## Resolve it once, at the start

The first answer that applies wins:

1. **A board the person names** ("file it on the ops board"), or one your orchestrator handed
   you in your brief.
2. **`LOGBOOK_BOARD`** in the environment. Flight Deck sets it per workspace.
3. **`board` in `.logbook/logbook.json`** at the git root (in a worktree, the worktree's own
   checkout): `{ "version": 1, "board": "<slug>", "server": "https://www.logbk.dev" }`.
   Use it only if `server` is the server you are connected to.
4. **The connection's default.** Say so once, with the reason, because for an org key that
   default is the personal board: *"No board set for this repo (no `.logbook/logbook.json`),
   so this goes to the connection's default board, `personal`."* Get the slug from
   `whoami` (`project.slug`).

`board: "personal"` (named, in the variable, or in the file) means the personal board.

Steps 2 and 3 are a script in this folder. `<skill dir>` is the base directory shown when
the skill loads; this file is `<skill dir>/../_shared/board.md`.

```bash
sh "<skill dir>/../_shared/scripts/board.sh" --server "<connected server URL>"
```

It prints `key=value` lines: `board=` (empty means use the connection's default),
`source=env|file|default`, and with `default` a `reason=`. `server-mismatch` means the file
names another server: don't use its board, and say why (*"`.logbook/logbook.json` is for
https://www.logbk.dev but this session is connected to http://localhost:3000"*). Relay
any `warning=` line.

**The connected server URL** is in your CLI's MCP config, e.g. `claude mcp get <name>` or
`codex mcp get <name>`. Read only the URL; never copy the key into anything. If you can't
find it, leave `--server` out: the file's board is used and the output says it was not
checked. Mention that once.

**No shell?** Do the same by hand: read the variable, then read the file at the root that
`git rev-parse --show-toplevel` prints, and compare the origins (scheme, host, port; a
leading `www.` and the path don't matter).

Don't write `.logbook/logbook.json` yourself unless the person asks. Flight Deck writes it.

## Use it

- **Pass `board: "<slug>"` on the tools that take it:** `create_item`, `create_items`,
  `list_backlog`, `pull_item`, `list_labels`, `create_label`, `linked_logs`,
  `escalate_items` and `link_repo`. When the answer was the connection's default, leave
  `board` out.
- **`pull_items` is not one of them,** although its schema lists `board`: the server refuses
  it. Search with `list_backlog(board, search: …)` and read logs one at a time with
  `pull_item(board, …)`.
- **If a call refuses `board`, never retry it without `board`.** That runs it on the
  connection's board. Use the table below.
- **Labels are per board.** Tag only from `list_labels(board: …)` of that board.
- **Subagents.** Put the board in every subagent's brief ("board: `logbook`"), so a worker
  resolving on its own can't land somewhere else.

## Tools that can't take a board

These act on the connection's board only, whatever you resolved: `pull_items`,
`update_item`, `update_items`, `get_item`, `add_note`, `attach_document`, `get_document`,
`add_task`, `complete_task`, `link_items`, `delete_note`, and the board-wide reads
`backlog_stats`, `briefing`, `recap`, `history_for_files` and `archive_done_items`.

Call `whoami` once. If `project.slug` is the board you resolved, or you resolved nothing,
use them as usual. **If it is a different board, never call them with a number from your
board.** `update_item(number: 42)` would change LOG-42 on the connection's board: a
different log. Instead:

| You need | Do this |
|---|---|
| Claim (assign yourself, `in_progress`) | `pull_item(board, query, claim: true)`, one per log |
| Read logs | `pull_item(board, …)`, one per log, instead of `get_item` or `pull_items` |
| Search | `list_backlog(board, search: …)` instead of `pull_items(search: …)` |
| The backlog's shape | `list_backlog(board, verbosity: "refs", limit: 200)` and count, instead of `backlog_stats` |
| Your queue | `list_backlog(board, assignee_email: …)` instead of `briefing` |
| What closed recently | `list_backlog(board, status: "done", include_done: true, updated_since: …)`, then `pull_item(board, …)` per log for resolutions and PRs, instead of `recap` |
| Anything else: a note, a link, a status or resolution, a task, a document, a link between logs, history | Skip the call. List each write you couldn't make (the ref and the exact text) in your report, and in the PR body when there is one, so a person can apply it. |

If the step needs a read you can't make (a `ux-spec.md` through `get_document`), say so
and stop that step; don't build without it. The lasting fix is to connect to the board's
own URL (`<server>/api/mcp/<slug>`), so the connection's board is the repo's board: offer
it once, don't change anyone's MCP config yourself.
