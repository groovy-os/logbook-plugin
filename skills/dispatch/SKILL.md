---
name: dispatch
description: Run this before you hand a logbook log to a builder or reviewer subagent yourself, in any skill or in none — it joins the log's run as lead, so the work shows beside your session, and gives each builder a session id of its own. Use when you are about to start a subagent on a log by hand (to build it with logbook:build, to review its pull request with logbook:review, or with a prompt of your own), or when the user says "dispatch a builder for LOG-NNN". Not for a log you claimed and build yourself, even when you start its reviewer. logbook:loop already does this for its batch; inside the loop do not run it.
---

# Before you dispatch a builder or a reviewer

A log's run records every agent working on it. The subagent you are about to start reports into the run of its log. Unless you join that run first, its work is recorded on a run your session is not on, and a person looking at your session never sees it.

This skill is the way in for an agent that dispatches by hand. The rule itself is stated once, in the shared file; this page only sends you there and lists the order.

## Read the rule

Read `../_shared/run-session.md` **from this skill's own base directory** (the directory this file was loaded from), section **"Dispatching a builder or a reviewer (in any skill, or in none)"**, and with it "Send only what the schema takes", "Which session id", "Where you work" (it defines the `client` and `machine` the join call sends) and "Roles".

Resolve the path from this skill's directory and nowhere else. A machine can hold several copies of the plugin (one for each version it has had); the copy beside the skill you just loaded is the version this session runs. Never search the disk for the file by name. If the copy you opened has no section of that name, you did not open it from this skill's directory: go back and resolve it from there.

This session's Claude session id, which "Which session id" names third: `${CLAUDE_SESSION_ID}`.

## Then, in this order

1. **Only when this session lists `report_run`.** The tool counts when the session lists it among its tools, loaded or deferred by name; a deferred tool's schema is fetched (with ToolSearch) before you use it. Listed nowhere: there are no runs on this server, so dispatch as you would have, and mention runs nowhere. Read the tool list; never test by calling the tool.
2. **Find your session id**, as "Which session id" says. Use the same one for every log you dispatch in this session, and never write it anywhere but the `session` argument and a builder's dispatch.
3. **Join each log's run as lead**, exactly as the shared section says: its conditions, its call, and what to do when the log has no run yet or the join fails. When the conditions do not hold, the section says to make no join call at all.
4. **Give each builder a session id of its own**, as the shared section says, and tell it in its dispatch that you are on the log's run and build nothing. A reviewer gets none, and writes nothing to the log: its verdict is yours to report, as the shared section's last paragraph says.
   When you already know which files a builder's log will change (you read its brief, or a triage listed them), name them in its dispatch: when the claim tool's schema has `expects`, it sends them on its claim and tells you of any overlaps the reply lists (`logbook:build`, "Expected files at the claim"). Pass those lines on to your person.
5. **Dispatch.** A join that did not land never holds the dispatch and is never a failure of the work. Say once, in your report to the person, which joins did not land and why.

If you claimed the log and build it yourself, you are not its lead: the shared section says what you send instead when you start a helper or a reviewer.

## What this skill does not do

It claims no log, opens no pull request and writes nothing to the board but the join. `logbook:build` and `logbook:review` are what the subagent runs; `logbook:loop` drives a whole batch and joins on its own.
