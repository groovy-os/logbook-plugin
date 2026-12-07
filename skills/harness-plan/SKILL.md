---
name: harness-plan
description: Loads the plan stage of this board's harness — the rules, guiding docs and playbooks the team set for planning, speccing or filing work — from Logbook, so they apply to the work about to start. Use when you start planning, speccing or filing work, when the user says "load the plan rules" or "/logbook:harness-plan", or before logbook:ideate, logbook:plan or logbook:add runs without having loaded it. Prints nothing when the board has no harness; then carry on as usual.
---

# The plan stage of the harness

Run the loader for this stage (`<skill dir>` is the base directory shown when this skill
loads):

```bash
LOGBOOK_BOARD=<board> node "<skill dir>/../harness/scripts/harness-load.mjs" plan
```

When you know the board (named by the person or your brief, or resolved as
`../_shared/board.md` says), prefix `LOGBOOK_BOARD=<board>` as shown; otherwise leave it off
and the loader resolves the board itself. It never guesses one.

The plan stage carries the board's guiding docs filed under it, `product.md` among them:
what the product is, who it is for, and the decisions already made. Decide against them.

- **It prints nothing**: the board has no harness for this stage (or there is no board or
  no key to load it with). Carry on exactly as you would have; don't mention it.
- **It prints only a "Harness unavailable" line**: Logbook couldn't be reached and there is
  no cached copy. Carry on exactly as you would have, and say once that the harness
  couldn't be loaded.
- **It prints only a "Harness not loaded" line**: the repo's `.logbook/logbook.json` names
  a Logbook server your key isn't for, so nothing was fetched. Carry on exactly as you
  would have, and say once that the harness wasn't loaded and why.
- **It prints the stage file**: read it and follow it for the work at hand, alongside the
  repo's own `CLAUDE.md` / `AGENTS.md`. It already holds any custom stage the team
  attached to `plan`. When you follow a rule or find one broken, cite it by its number
  (`#12`). If a rule contradicts the repo's own rules, name both; don't settle it silently.
- **It opens with "cached copy … (stale)"**: Logbook couldn't be reached, so this is the
  last copy fetched, from the date shown. Follow it, and say once that it may be out of
  date.

The loader reads the board the way `../_shared/board.md` says and sends the person's
Logbook key only to the Logbook server. Never print the key.
Never run `claude mcp get` yourself: it prints the key.
