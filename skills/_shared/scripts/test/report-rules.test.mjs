// What a session reports on its own: which paths, which pull requests and
// base branches, which milestones, and when. Every path here is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SEND_EVERY_MS, TOUCHES_MAX, MILESTONE_FRESH_MS, TRIES_MAX, TRY_LEASE_MS, baselineKey, basesToAsk, changedSince, scanKey, scansDue, capsDue, capsIn, checksDue, editedPath, flushDue, ghPr, holds, keptPath, mergedLog, milestonesDue, ownWorktree, postKey, prViewed, readReports, reportsDue, reportsIn, statusText, touchesIn, tryState, withTouches } from "../report-rules.mjs";

const AT = Date.parse("2026-12-23T10:00:00Z");
const lines = (...events) => events.map((e) => `${JSON.stringify({ v: 1, at: "2026-12-23T10:00:00Z", ...e })}\n`).join("");
const PR7 = "https://github.com/acme/widgets/pull/7";
const PR8 = "https://github.com/acme/widgets/pull/8";
const LOGS = [{ ref: "LOG-12", board: "acme" }];
const bash = (command, stdout = "", stderr = "") => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command }, tool_response: { stdout, stderr } });
const empty = readReports("");

test("the path an edit tool is about to write, for each of the four", () => {
  const pre = (tool_name, tool_input) => ({ hook_event_name: "PreToolUse", tool_name, tool_input });
  assert.equal(editedPath(pre("Edit", { file_path: "/w/repo/src/a.js", old_string: "x", new_string: "y" })), "/w/repo/src/a.js");
  assert.equal(editedPath(pre("Write", { file_path: "/w/repo/b.md", content: "secret" })), "/w/repo/b.md");
  assert.equal(editedPath(pre("MultiEdit", { file_path: "/w/repo/c.ts", edits: [] })), "/w/repo/c.ts");
  assert.equal(editedPath(pre("NotebookEdit", { notebook_path: "/w/repo/n.ipynb", new_source: "x" })), "/w/repo/n.ipynb");
  for (const input of [pre("Read", { file_path: "/w/a" }), pre("Bash", { command: "echo > a" }), pre("Edit", {}), { ...pre("Edit", { file_path: "/w/a" }), hook_event_name: "PostToolUse" }, null]) assert.equal(editedPath(input), null);
});

test("only a path inside the repository is kept: never .git, never .env*, never an escape", () => {
  for (const [rel, kept] of [
    ["src/app.ts", "src/app.ts"],
    ["docs\\guide.md", "docs/guide.md"],
    ["config/env.ts", "config/env.ts"],
    ["environment.md", "environment.md"],
  ])
    assert.equal(keptPath(rel), kept, rel);
  for (const rel of ["", "../outside.js", "src/../../x", "/abs/path", "C:\\x", ".git/config", "sub/.git/HEAD", ".env", ".env.local", "apps/web/.env.production", ".envrc", ".ENV", "a\nb", "./a", "a//b", "x".repeat(301)]) assert.equal(keptPath(rel), null, rel);
});

test("what is remembered is read back each once, and lines of other kinds are skipped", () => {
  const state = readReports(
    lines(
      { kind: "touch", path: "src/a.js" },
      { kind: "touch", path: "src/a.js" },
      { kind: "touch", path: "src/a.js", agent: "0123456789ab" },
      { kind: "touch", path: ".env" },
      { kind: "took", ref: "LOG-12", board: "acme" },
      { kind: "took", ref: "LOG-12", board: "acme", agent: "0123456789ab" },
      { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" },
      { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme", base: "main" },
      { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 },
      { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 },
      { kind: "try", key: "x", by: "first" },
      { kind: "try", key: "x", by: "second" },
      { kind: "claim", ref: "LOG-12", board: "acme" },
    ) + "not json\n",
  );
  assert.deepEqual(state.touches, [{ path: "src/a.js", agent: "", logs: null }, { path: "src/a.js", agent: "0123456789ab", logs: null }]);
  assert.deepEqual([...state.took.get("acme/LOG-12")], ["", "0123456789ab"]);
  assert.deepEqual(state.prs, [{ url: PR7, number: "7", ref: "LOG-12", board: "acme", agent: "", base: "main" }]);
  assert.equal(state.milestones.length, 1);
  assert.equal(holds(state, "x", "first", AT), true);
  assert.equal(holds(state, "x", "second", AT), false, "two at once: the first holds it");
});

test("a claim is taken and a milestone; a join is taken only, a lead's join neither", () => {
  const input = { hook_event_name: "PostToolUse", tool_name: "mcp__logbook__pull_item", tool_input: { claim: true } };
  const events = reportsIn({ input, claims: [{ kind: "claim", ref: "LOG-12", board: "acme" }, { kind: "claim", ref: "LOG-13", board: "acme", role: "unnamed" }, { kind: "claim", ref: "LOG-14", board: "acme", role: "lead" }, { kind: "watching", ref: "LOG-15", board: "acme" }], state: empty, agent: "0123456789ab" });
  assert.deepEqual(events, [
    // (a subagent's lead join is not the session's)
    { kind: "took", ref: "LOG-12", board: "acme", claim: true, agent: "0123456789ab" },
    { kind: "milestone", what: "claimed", ref: "LOG-12", board: "acme" },
    // a join by report_run: on the run, but not news of where the agent works
    { kind: "took", ref: "LOG-13", board: "acme", agent: "0123456789ab" },
  ]);
});

test("gh pr create: the pull request, its --base, and one milestone for the log it names", () => {
  const logs = [{ ref: "LOG-12", board: "acme" }, { ref: "LOG-13", board: "acme" }];
  const made = reportsIn({ input: bash(`cd /w/repo && gh pr create --base develop --title "Fix it (LOG-12)"`, `${PR7}\n`), logs, state: empty });
  assert.deepEqual(made, [
    { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme", base: "develop" },
    { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 },
  ]);
  // No log named: the one claimed last. -B and --base= are read too; no --base, none.
  assert.equal(reportsIn({ input: bash("gh pr create -B release/2 --fill", PR7), logs, state: empty })[0].base, "release/2");
  assert.equal(reportsIn({ input: bash("gh pr create --base=main --fill", PR7), logs, state: empty })[0].ref, "LOG-13");
  assert.equal(reportsIn({ input: bash("gh pr create --fill", PR7), logs, state: empty })[0].base, undefined);
  // Nothing opened, no log, or a branch that could be read as an option.
  assert.deepEqual(reportsIn({ input: bash("gh pr create --fill", "error: no commits"), logs, state: empty }), []);
  assert.deepEqual(reportsIn({ input: bash("gh pr create --fill", PR7), logs: [], state: empty }), []);
  assert.equal(reportsIn({ input: bash("gh pr create --base --oops", PR7), logs, state: empty })[0].base, undefined);
  // Words about a command are not the command.
  assert.deepEqual(ghPr(`echo "gh pr create" && gh pr view 7 --json baseRefName | cat`), [{ verb: "view", args: ["7", "--json", "baseRefName"] }]);
});

test("gh pr view: the base from --json, a merge from either form, for a pull request the session knows or its log names", () => {
  const known = readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" }));
  const json = JSON.stringify({ url: PR7, baseRefName: "main", state: "OPEN", title: "x" });
  assert.deepEqual(reportsIn({ input: bash("gh pr view 7 --json url,baseRefName,state,title", json), logs: LOGS, state: known }), [{ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme", base: "main" }]);
  const plain = `title:\tFix it (LOG-12)\nstate:\tMERGED\nnumber:\t8\nurl:\t${PR8}\n--\nbody`;
  assert.deepEqual(prViewed(plain), { url: PR8, base: null, merged: true, title: "Fix it (LOG-12)" });
  assert.deepEqual(reportsIn({ input: bash("gh pr view", plain), logs: LOGS, state: empty }), [
    { kind: "pr-seen", url: PR8, ref: "LOG-12", board: "acme" },
    { kind: "milestone", what: "merged", ref: "LOG-12", board: "acme", url: PR8 },
  ]);
  // Somebody else's pull request, named by no log of the session's.
  assert.deepEqual(reportsIn({ input: bash("gh pr view 9", plain.replace("(LOG-12)", "(LOG-99)")), logs: LOGS, state: empty }), []);
});

// What `gh pr merge` prints outside a terminal, as Claude Code's shell is: on
// success nothing (its success line is written only to a terminal); refused,
// a warning that says "merged" too. Neither is read: GitHub is asked.
const MERGED_QUIET = "";
const NOT_MERGEABLE = "X Pull request acme/widgets#7 is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.\nTo use administrator privileges to immediately merge the pull request, add the `--admin` flag.\n";

test("gh pr merge: a pull request the session opened is checked with GitHub, whatever gh printed; an auto-merge is not", () => {
  const known = readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme", base: "main" }));
  const check = [{ kind: "merge-check", url: PR7, ref: "LOG-12", board: "acme" }];
  assert.deepEqual(reportsIn({ input: bash("gh pr merge 7 --squash", MERGED_QUIET), logs: LOGS, state: known }), check);
  assert.deepEqual(reportsIn({ input: bash(`gh pr merge ${PR7} --merge`, "", NOT_MERGEABLE), logs: LOGS, state: known }), check, "refused: GitHub will say it is open");
  // A URL names its own pull request: #7 of another repository is not this one.
  assert.deepEqual(reportsIn({ input: bash("gh pr merge https://github.com/acme/other/pull/7"), logs: LOGS, state: known }), []);
  // A bare number two known pull requests share names neither.
  const two = readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" }, { kind: "pr-seen", url: "https://github.com/acme/other/pull/7", ref: "LOG-12", board: "acme" }));
  assert.deepEqual(reportsIn({ input: bash("gh pr merge 7"), logs: LOGS, state: two }), []);
  assert.deepEqual(reportsIn({ input: bash("gh pr merge --squash --delete-branch"), logs: LOGS, state: known }), check, "no number: the current branch's, the last opened");
  for (const input of [bash("gh pr merge 7 --auto --squash"), bash("gh pr merge 7 --disable-auto"), bash("gh pr merge 9", MERGED_QUIET)])
    assert.deepEqual(reportsIn({ input, logs: LOGS, state: known }), [], input.tool_input.command);
  // Never a milestone from the output itself.
  assert.ok(!reportsIn({ input: bash("gh pr merge 7", "", NOT_MERGEABLE), logs: LOGS, state: known }).some((e) => e.kind === "milestone"));
  // Each attempt is its own check: answered, it is done; a later merge is a new one.
  const one = { ...check[0], id: "c1" };
  const pending = readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" }, one));
  assert.deepEqual(pending.checks, [{ id: "c1", url: PR7, ref: "LOG-12", board: "acme" }]);
  const answered = [one, { kind: "try", key: "merge|c1", by: "f" }, { kind: "tried", key: "merge|c1", by: "f", ok: true }];
  assert.deepEqual(readReports(lines(...answered)).checks, []);
  assert.deepEqual(readReports(lines(...answered, { ...check[0], id: "c2" })).checks.map((c) => c.id), ["c2"], "refused, then merged: asked again");
  assert.deepEqual(readReports(lines(one, { kind: "milestone", what: "merged", ref: "LOG-12", board: "acme", url: PR7 })).checks, []);
  assert.equal(flushDue({ logs: LOGS, state: pending, timers: { capsAt: AT, capsStatuses: true }, now: AT }), true);
});

test("report_run with a pull request counts as opening it, once", () => {
  const input = (pr, role) => ({ hook_event_name: "PostToolUse", tool_name: "mcp__logbook__report_run", tool_input: { ref: "LOG-12", pr, ...(role ? { role } : {}) } });
  assert.deepEqual(reportsIn({ input: input(PR7), logs: LOGS, state: empty }), [
    { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" },
    { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 },
  ]);
  assert.deepEqual(reportsIn({ input: input(PR7), logs: LOGS, state: readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" })) }), []);
  assert.deepEqual(reportsIn({ input: input(PR7, "reviewer"), logs: LOGS, state: empty }), []);
  assert.deepEqual(reportsIn({ input: input("not a url"), logs: LOGS, state: empty }), []);
});

test("a subagent's pull request goes to the log it claimed, not its parent's last", () => {
  const logs = [{ ref: "LOG-12", board: "acme" }, { ref: "LOG-13", board: "acme" }];
  const state = readReports(lines({ kind: "took", ref: "LOG-12", board: "acme", agent: "aaaaaaaaaaaa" }, { kind: "took", ref: "LOG-13", board: "acme" }));
  assert.equal(reportsIn({ input: bash("gh pr create --fill", PR7), logs, state, agent: "aaaaaaaaaaaa" })[0].ref, "LOG-12");
  assert.equal(reportsIn({ input: bash("gh pr create --fill", PR7), logs, state })[0].ref, "LOG-13");
});

test("touches are due at most once a minute, or at the stop, each log with its own agents' paths and its base", () => {
  const state = readReports(
    lines(
      { kind: "led", ref: "LOG-12", board: "acme" },
      { kind: "took", ref: "LOG-12", board: "acme", agent: "aaaaaaaaaaaa" },
      { kind: "touch", path: "src/a.js", agent: "aaaaaaaaaaaa" },
      { kind: "touch", path: "src/b.js", agent: "bbbbbbbbbbbb" },
      { kind: "took", ref: "LOG-13", board: "acme", claim: true },
      { kind: "touch", path: "README.md" },
      { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme", base: "main" },
    ),
  );
  const logs = [{ ref: "LOG-12", board: "acme" }, { ref: "LOG-13", board: "acme" }];
  const now = 10_000_000;
  // Within the minute only a new base goes, at once, without the touches; new paths wait.
  assert.deepEqual(reportsDue({ logs, state, timers: { sentAt: now - SEND_EVERY_MS + 1 }, now }), [{ ref: "LOG-12", board: "acme", touches: null, base: "main", n: 0 }]);
  const noBase = { ...state, prs: [] };
  assert.deepEqual(reportsDue({ logs, state: noBase, timers: { sentAt: now - SEND_EVERY_MS + 1 }, now }), []);
  const want = [
    { ref: "LOG-12", board: "acme", touches: ["src/a.js"], base: "main", n: 1 },
    { ref: "LOG-13", board: "acme", touches: ["README.md"], base: null, n: 1 },
  ];
  assert.deepEqual(reportsDue({ logs, state, timers: { sentAt: now - SEND_EVERY_MS + 1 }, now, stop: true }), want);
  assert.deepEqual(reportsDue({ logs, state, timers: { sentAt: now - SEND_EVERY_MS }, now }), want);
  // Sent, nothing is due until a path or the base changes.
  const sent = readReports(lines({ kind: "sent", ref: "LOG-12", board: "acme", n: 1, base: "main" }, { kind: "sent", ref: "LOG-13", board: "acme", n: 1 }));
  assert.deepEqual(reportsDue({ logs, state: { ...state, sent: sent.sent }, timers: {}, now, stop: true }), []);
  const moved = readReports(lines({ kind: "sent", ref: "LOG-12", board: "acme", n: 1, base: "develop" }));
  assert.deepEqual(reportsDue({ logs: logs.slice(0, 1), state: { ...state, sent: moved.sent }, timers: {}, now }).map((d) => d.base), ["main"]);
  // No open log, nothing.
  assert.deepEqual(reportsDue({ logs: [], state, timers: {}, now, stop: true }), []);
  // A log only a subagent claimed: sent only once the session itself is on its run, as lead.
  const sub = readReports(lines({ kind: "took", ref: "LOG-20", board: "acme", agent: "aaaaaaaaaaaa" }, { kind: "touch", path: "src/a.js", agent: "aaaaaaaaaaaa" }));
  const log20 = [{ ref: "LOG-20", board: "acme" }];
  assert.deepEqual(reportsDue({ logs: log20, state: sub, timers: {}, now, stop: true }), []);
  const led = readReports(lines({ kind: "took", ref: "LOG-20", board: "acme", agent: "aaaaaaaaaaaa" }, { kind: "touch", path: "src/a.js", agent: "aaaaaaaaaaaa" }, { kind: "led", ref: "LOG-20", board: "acme" }));
  assert.deepEqual(reportsDue({ logs: log20, state: led, timers: {}, now, stop: true }).map((d) => d.touches), [["src/a.js"]]);
  const lead = reportsIn({ input: { hook_event_name: "PostToolUse", tool_name: "mcp__logbook__report_run", tool_input: { role: "lead" } }, claims: [{ kind: "claim", ref: "LOG-20", board: "acme", role: "lead" }], state: empty });
  assert.deepEqual(lead, [{ kind: "led", ref: "LOG-20", board: "acme" }]);
});

test("milestones: each once, only for the session's open logs, in one line people read", () => {
  const state = readReports(
    lines(
      { kind: "milestone", what: "claimed", ref: "LOG-12", board: "acme" },
      { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 },
      { kind: "milestone", what: "merged", ref: "LOG-12", board: "acme", url: PR7 },
      { kind: "milestone", what: "claimed", ref: "LOG-99", board: "acme" },
      { kind: "try", key: "post|claimed|acme|LOG-12|", by: "x" },
      { kind: "tried", key: "post|claimed|acme|LOG-12|", by: "x", ok: true },
    ),
  );
  const todo = milestonesDue({ logs: LOGS, state, now: AT });
  assert.deepEqual(todo.map((m) => m.what), ["pr", "merged"]);
  assert.equal(statusText(todo[0], "main"), `Opened pull request #7 for LOG-12 into main: ${PR7}`);
  assert.equal(statusText(todo[1]), `Merged pull request #7 for LOG-12: ${PR7}`);
  assert.equal(statusText({ what: "claimed", ref: "LOG-12" }), "Claimed LOG-12.");
  assert.deepEqual(milestonesDue({ logs: [], state, now: AT }), []);
  assert.deepEqual(basesToAsk(readReports(lines({ kind: "pr-seen", url: PR7, ref: "LOG-12" }, { kind: "pr-seen", url: PR8, ref: "LOG-12" }, { kind: "try", key: `base|${PR8}`, by: "f" })), AT).map((p) => p.url), [PR7]);
});

test("a log past the most paths a report takes still sends its newest", () => {
  const took = { kind: "took", ref: "LOG-12", board: "acme", claim: true };
  const touches = Array.from({ length: TOUCHES_MAX + 1 }, (_, i) => ({ kind: "touch", path: `src/f${i}.ts`, ref: "LOG-12", board: "acme" }));
  const state = readReports(lines(took, ...touches, { kind: "sent", ref: "LOG-12", board: "acme", n: TOUCHES_MAX }));
  const [due] = reportsDue({ logs: LOGS, state, now: AT, stop: true });
  assert.equal(due.touches.length, TOUCHES_MAX);
  assert.equal(due.touches.at(-1), `src/f${TOUCHES_MAX}.ts`);
  assert.equal(due.n, TOUCHES_MAX + 1);
  const after = readReports(lines(took, ...touches, { kind: "sent", ref: "LOG-12", board: "acme", n: TOUCHES_MAX + 1 }));
  assert.deepEqual(reportsDue({ logs: LOGS, state: after, now: AT, stop: true }), [], "sent once");
});

test("sent only to a Logbook whose tools take it, quiet calls included", () => {
  const Q = { type: "boolean" };
  const tools = (reportProps, kinds, sendQuiet = Q) => ({ tools: [{ name: "report_run", inputSchema: { properties: reportProps } }, { name: "send_message", inputSchema: { properties: { kind: kinds ? { enum: kinds } : undefined, ...(sendQuiet ? { quiet: sendQuiet } : {}) } } }] });
  assert.deepEqual(capsIn(tools({ touches: {}, base_branch: { type: "string" }, quiet: Q }, ["note", "warning", "status"])), { touches: true, statuses: true });
  // #218 and #219 alone, without `quiet`: every call would use up the person's messages.
  assert.deepEqual(capsIn(tools({ touches: {}, base_branch: { type: "string" } }, ["note", "warning", "status"], null)), { touches: false, statuses: false });
  assert.deepEqual(capsIn(tools({ base_branch: {}, quiet: { type: "string" } }, ["status"], { type: "string" })), { touches: false, statuses: false }, "a quiet that isn't a yes or no");
  assert.deepEqual(capsIn(tools({ touches: {}, quiet: Q }, null)), { touches: false, statuses: false });
  assert.deepEqual(capsIn(tools({ base_branch: {}, quiet: Q }, ["note", "warning"])), { touches: true, statuses: false });
  assert.deepEqual(capsIn(null), { touches: false, statuses: false });
  const now = 100_000_000;
  assert.equal(capsDue({}, now), true);
  assert.equal(capsDue({ capsAt: now - 1000 }, now), false);
  assert.equal(capsDue({ capsAt: now - 11 * 60_000, capsFailed: true }, now), true);
  const work = readReports(lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "touch", path: "a.md" }, { kind: "milestone", what: "claimed", ref: "LOG-12", board: "acme" }));
  assert.equal(flushDue({ logs: LOGS, state: work, timers: {}, now }), true, "what Logbook takes is not known yet");
  assert.equal(flushDue({ logs: LOGS, state: work, timers: { capsAt: now, capsTouches: false, capsStatuses: false }, now, stop: true }), false, "a Logbook that takes neither is left alone");
  assert.equal(flushDue({ logs: LOGS, state: work, timers: { capsAt: now, capsStatuses: true }, now }), true);
  assert.equal(flushDue({ logs: LOGS, state: work, timers: { capsAt: now, capsTouches: true, sentAt: now }, now }), false, "within the minute");
  assert.equal(flushDue({ logs: LOGS, state: work, timers: { capsAt: now, capsTouches: true, sentAt: now }, now, stop: true }), true);
  assert.equal(flushDue({ logs: [], state: work, timers: {}, now }), false);
  assert.equal(mergedLog(readReports(lines({ kind: "milestone", what: "merged", ref: "LOG-12", board: "acme", url: PR7 })), "LOG-12", "acme"), true);
  assert.equal(mergedLog(work, "LOG-12", "acme"), false);
});

test("the hook's touches are added to what the run holds, never put in its place", () => {
  const answer = (v) => ({ content: [{ type: "text", text: JSON.stringify(v) }, { type: "text", text: "Board: acme" }] });
  assert.deepEqual(touchesIn(answer({ ref: "LOG-12", run: {}, touches: ["map:billing", "src/a.js", 3] })), ["map:billing", "src/a.js"]);
  for (const nothing of [null, answer({ ref: "LOG-12" }), { content: [{ type: "text", text: "Error: no_open_run" }] }]) assert.equal(touchesIn(nothing), null);
  assert.deepEqual(withTouches(["map:billing", "src/a.js"], ["src/a.js", "src/b.js"]), ["map:billing", "src/a.js", "src/b.js"]);
  const full = Array.from({ length: TOUCHES_MAX }, (_, i) => `old/${i}`);
  const merged = withTouches(full, ["new.js"]);
  assert.equal(merged.length, TOUCHES_MAX);
  assert.equal(merged.at(-1), "new.js");
});

test("a try: one flush holds it, one that failed is tried again, at most TRIES_MAX times, one that worked never again", () => {
  const key = postKey({ key: "claimed|acme|LOG-12|" });
  const at = (ms) => new Date(AT + ms).toISOString();
  const st = (...events) => readReports(lines(...events));
  assert.equal(tryState(st(), key, AT), "free");
  assert.equal(tryState(st({ kind: "try", key, by: "a" }), key, AT + 1000), "busy");
  assert.equal(tryState(st({ kind: "try", key, by: "a" }, { kind: "tried", key, by: "a", ok: false }), key, AT + 1000), "free", "failed: tried again");
  assert.equal(tryState(st({ kind: "try", key, by: "a" }, { kind: "tried", key, by: "a", ok: true }), key, AT + 1000), "done");
  // A flush that died holding it frees it after the lease, as a failure.
  assert.equal(tryState(st({ kind: "try", key, by: "a" }), key, AT + TRY_LEASE_MS), "free");
  const failures = Array.from({ length: TRIES_MAX }, (_, i) => [{ kind: "try", key, by: `f${i}`, at: at(i) }, { kind: "tried", key, by: `f${i}`, ok: false }]).flat();
  assert.equal(tryState(st(...failures), key, AT + 10), "spent");
  // A base gh couldn't give is asked again; a merge gh couldn't answer is checked again.
  const pr = { kind: "pr-seen", url: PR7, ref: "LOG-12", board: "acme" };
  assert.deepEqual(basesToAsk(st(pr, { kind: "try", key: `base|${PR7}`, by: "a" }, { kind: "tried", key: `base|${PR7}`, by: "a", ok: false }), AT).map((p) => p.url), [PR7]);
  const c = { kind: "merge-check", url: PR7, ref: "LOG-12", board: "acme", id: "c1" };
  assert.deepEqual(checksDue(st(pr, c, { kind: "try", key: "merge|c1", by: "a" }, { kind: "tried", key: "merge|c1", by: "a", ok: false }), AT).map((x) => x.id), ["c1"]);
  assert.deepEqual(checksDue(st(pr, c, { kind: "try", key: "merge|c1", by: "a" }), AT + 5), [], "busy");
});

test("each path goes with the log its agent was working on: claims in a row are worked together, a later claim moves the work", () => {
  const LOGS2 = [{ ref: "LOG-1", board: "acme" }, { ref: "LOG-2", board: "acme" }, { ref: "LOG-3", board: "acme" }];
  const claim = (ref, more = {}) => ({ kind: "took", ref, board: "acme", claim: true, ...more });
  const due = (...events) => Object.fromEntries(reportsDue({ logs: LOGS2, state: readReports(lines(...events)), timers: {}, now: AT, stop: true }).map((d) => [d.ref, d.touches]));
  const touch = (path, more = {}) => ({ kind: "touch", path, ...more });
  // The reviewer's case: claim LOG-1, a change, its PR, claim LOG-2, a change.
  assert.deepEqual(due(claim("LOG-1"), touch("src/billing.ts"), { kind: "pr-seen", url: PR7, ref: "LOG-1", board: "acme" }, claim("LOG-2"), touch("src/search.ts")), { "LOG-1": ["src/billing.ts"], "LOG-2": ["src/search.ts"] });
  // Claimed together before any change (a fused unit): both get every change.
  assert.deepEqual(due(claim("LOG-1"), claim("LOG-2"), touch("a.ts"), touch("b.ts")), { "LOG-1": ["a.ts", "b.ts"], "LOG-2": ["a.ts", "b.ts"] });
  // Claimed again, LOG-1 has the work back; a file changed for both is in both.
  assert.deepEqual(due(claim("LOG-1"), touch("a.ts"), claim("LOG-2"), touch("b.ts"), claim("LOG-1"), touch("b.ts"), touch("c.ts")), { "LOG-1": ["a.ts", "b.ts", "c.ts"], "LOG-2": ["b.ts"] });
  // A report on another log (a join) does not move the work.
  assert.deepEqual(due(claim("LOG-1"), touch("a.ts"), { kind: "took", ref: "LOG-2", board: "acme" }, touch("b.ts")), { "LOG-1": ["a.ts", "b.ts"] });
  // A subagent's changes go with its own claim, not its parent's (who leads its log).
  const sub = "0123456789ab";
  assert.deepEqual(due(claim("LOG-1"), { kind: "led", ref: "LOG-3", board: "acme" }, claim("LOG-3", { agent: sub }), touch("parent.ts"), touch("child.ts", { agent: sub })), { "LOG-1": ["parent.ts"], "LOG-3": ["child.ts"] });
  // A change made before any claim goes nowhere.
  assert.deepEqual(due(touch("early.ts"), claim("LOG-1"), touch("a.ts")), { "LOG-1": ["a.ts"] });
});

test("a status for something long past is not posted; a log refused TRIES_MAX times is left alone until claimed again", () => {
  const old = new Date(AT - MILESTONE_FRESH_MS - 1000).toISOString();
  const state = readReports(lines({ kind: "milestone", what: "claimed", ref: "LOG-12", board: "acme", at: old }, { kind: "milestone", what: "pr", ref: "LOG-12", board: "acme", url: PR7 }));
  assert.deepEqual(milestonesDue({ logs: LOGS, state, now: AT }).map((m) => m.what), ["pr"]);
  const refused = Array.from({ length: TRIES_MAX }, () => ({ kind: "unsent", ref: "LOG-12", board: "acme" }));
  const base = [{ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "touch", path: "a.md" }];
  assert.equal(reportsDue({ logs: LOGS, state: readReports(lines(...base, ...refused.slice(1))), timers: {}, now: AT, stop: true }).length, 1, "two refusals: still tried");
  assert.equal(reportsDue({ logs: LOGS, state: readReports(lines(...base, ...refused)), timers: {}, now: AT, stop: true }).length, 0);
  assert.equal(reportsDue({ logs: LOGS, state: readReports(lines(...base, ...refused, { kind: "took", ref: "LOG-12", board: "acme", claim: true })), timers: {}, now: AT, stop: true }).length, 1, "claimed again");
  // `quiet` must be a yes or no, as the contract says.
  const tools = (quiet) => ({ tools: [{ name: "report_run", inputSchema: { properties: { base_branch: {}, quiet } } }, { name: "send_message", inputSchema: { properties: { kind: { enum: ["status"] }, quiet } } }] });
  assert.deepEqual(capsIn(tools({})), { touches: false, statuses: false });
  assert.deepEqual(capsIn(tools({ type: "boolean" })), { touches: true, statuses: true });
});

// ---------------------------------------------------------------------------
// The worktree reported for a log (LOG-607)

const WT = "/w/trees/log-12";
const HEAD = "a".repeat(40);

test("a worktree, its baseline and the touches found there are read back, each with its log", () => {
  const state = readReports(
    lines(
      { kind: "took", ref: "LOG-12", board: "acme", claim: true },
      { kind: "worktree", ref: "LOG-12", board: "acme", path: WT },
      { kind: "worktree", ref: "LOG-13", board: "acme", path: "relative/no" },
      { kind: "baseline", ref: "LOG-12", board: "acme", wt: WT, head: HEAD, dirty: [["b.txt", "1:1"], ["../x", "1:1"], [".env", "1:1"]] },
      { kind: "baseline", ref: "LOG-12", board: "acme", wt: WT, head: null, dirty: [] },
      { kind: "touch", path: "src/a.ts", ref: "LOG-12", board: "acme" },
      { kind: "touch", path: "src/a.ts", ref: "LOG-12", board: "acme" },
      { kind: "took", ref: "LOG-14", board: "acme", claim: true },
      { kind: "touch", path: "src/b.ts", ref: "LOG-12", board: "acme" },
    ),
  );
  assert.deepEqual([...state.worktrees], [["acme/LOG-12", { path: WT, agent: "" }]]);
  const base = state.baselines.get(baselineKey("acme", "LOG-12", WT));
  assert.deepEqual([base.head, [...base.dirty], base.over], [HEAD, [["b.txt", "1:1"]], false], "the first baseline stands");
  // A touch found with git is its log's, whatever was claimed since.
  assert.deepEqual(state.touches.map((t) => [t.path, [...t.logs]]), [["src/a.ts", ["acme/LOG-12"]], ["src/b.ts", ["acme/LOG-12"]]]);
  assert.deepEqual(reportsDue({ logs: LOGS, state, now: AT })[0].touches, ["src/a.ts", "src/b.ts"]);
});

test("a worktree is looked in at once the first time, then once a minute or at a stop, and only once Logbook takes touches", () => {
  const reported = lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "worktree", ref: "LOG-12", board: "acme", path: WT });
  const fresh = readReports(reported);
  assert.deepEqual(scansDue({ logs: LOGS, state: fresh, timers: {}, now: AT }), [{ ref: "LOG-12", board: "acme", path: WT, agent: "", baseline: null }]);
  assert.equal(flushDue({ logs: LOGS, state: fresh, timers: { capsAt: AT }, now: AT }), true);
  const looked = readReports(reported + lines({ kind: "baseline", ref: "LOG-12", board: "acme", wt: WT, head: HEAD, dirty: [] }));
  const caps = { capsAt: AT, capsTouches: true };
  assert.equal(scansDue({ logs: LOGS, state: looked, timers: { ...caps, [scanKey(WT)]: AT - 1_000 }, now: AT }).length, 0);
  assert.equal(scansDue({ logs: LOGS, state: looked, timers: { ...caps, [scanKey(WT)]: AT - 1_000 }, now: AT, stop: true }).length, 1);
  assert.equal(scansDue({ logs: LOGS, state: looked, timers: { ...caps, [scanKey(WT)]: AT - SEND_EVERY_MS }, now: AT }).length, 1);
  assert.equal(scansDue({ logs: LOGS, state: looked, timers: { ...caps, [scanKey("/elsewhere")]: AT - 1_000 }, now: AT }).length, 1, "another folder's look keeps this one waiting for nothing");
  assert.equal(scansDue({ logs: LOGS, state: looked, timers: { capsAt: AT, [scanKey(WT)]: 0 }, now: AT, stop: true }).length, 0, "nothing to send it to");
  // No worktree, a merged log, or one the session isn't on: never.
  assert.equal(scansDue({ logs: LOGS, state: readReports(lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true })), timers: caps, now: AT, stop: true }).length, 0);
  const merged = readReports(reported + lines({ kind: "milestone", what: "merged", ref: "LOG-12", board: "acme", url: PR7 }));
  assert.equal(scansDue({ logs: LOGS, state: merged, timers: caps, now: AT }).length, 0);
  // Found to be a main checkout: asked once, then never again, and no flush is due for it.
  const unlinked = readReports(reported + lines({ kind: "baseline", ref: "LOG-12", board: "acme", wt: WT, head: null, dirty: [], unlinked: true }));
  assert.equal(scansDue({ logs: LOGS, state: unlinked, timers: caps, now: AT, stop: true }).length, 0);
  assert.equal(flushDue({ logs: LOGS, state: unlinked, timers: { ...caps, sentAt: AT }, now: AT }), false);
});

test("what changed since the baseline: commits since, and changes not there then or changed again; never .git or .env", () => {
  const baseline = { head: HEAD, dirty: new Map([["b.txt", "1:1"], ["a.txt", "1:1"], ["gone.txt", "gone"]]), over: false };
  const got = changedSince(baseline, { committed: ["src/c.ts", ".env", "src/c.ts"], dirty: [["b.txt", "1:1"], ["a.txt", "2:5"], ["gone.txt", "gone"], ["new.ts", "3:1"], [".git/x", "1:1"], ["apps/.env.local", "1:1"]] });
  assert.deepEqual(got, ["src/c.ts", "a.txt", "new.ts"]);
  assert.deepEqual(changedSince({ ...baseline, over: true }, { committed: ["src/c.ts"], dirty: [["new.ts", "3:1"]] }), ["src/c.ts"], "too much changed before: only commits");
  // What was sent already is left out before the cap, so a change past it still goes.
  const many = Array.from({ length: TOUCHES_MAX + 10 }, (_, i) => `src/c${i}.ts`);
  const sentBefore = new Set(many);
  assert.deepEqual(changedSince(baseline, { committed: many, dirty: [["late.ts", "9:1"]] }, sentBefore), ["late.ts"]);
  assert.equal(changedSince(baseline, { committed: many, dirty: [] }).length, TOUCHES_MAX);
});

test("a report_run that names a worktree remembers it for the logs it reported on, never a lead's, a refused one's or an odd one", () => {
  const state = readReports("");
  const input = (more = {}) => ({ hook_event_name: "PostToolUse", tool_name: "mcp__logbook__report_run", tool_input: { ref: "LOG-12", worktree: WT, ...more }, tool_response: [] });
  const claims = [{ kind: "claim", ref: "LOG-12", board: "acme", role: "unnamed" }];
  const kinds = (events) => events.filter((e) => e.kind === "worktree");
  assert.deepEqual(kinds(reportsIn({ input: input(), claims, logs: LOGS, state })), [{ kind: "worktree", ref: "LOG-12", board: "acme", path: WT }]);
  assert.deepEqual(kinds(reportsIn({ input: input(), claims, logs: LOGS, state, agent: "0123456789ab" })), [{ kind: "worktree", ref: "LOG-12", board: "acme", path: WT, agent: "0123456789ab" }]);
  assert.deepEqual(kinds(reportsIn({ input: input({ role: "lead" }), claims: [{ ...claims[0], role: "lead" }], logs: LOGS, state })), []);
  assert.deepEqual(kinds(reportsIn({ input: input(), claims: [], logs: LOGS, state })), [], "refused: no claim came of it");
  for (const worktree of ["relative/path", `/x\nrm`, "/" + "x".repeat(300)]) assert.deepEqual(kinds(reportsIn({ input: input({ worktree }), claims, logs: LOGS, state })), [], worktree);
  // The same again: nothing new.
  const known = readReports(lines({ kind: "worktree", ref: "LOG-12", board: "acme", path: WT }));
  assert.deepEqual(kinds(reportsIn({ input: input(), claims, logs: LOGS, state: known })), []);
});

test("the session's own worktree, as it reported it, for the open logs it works on now: one, or none", () => {
  const open = [{ ref: "LOG-12", board: "acme", closed: false }, { ref: "LOG-13", board: "acme", closed: false }];
  const one = readReports(lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "worktree", ref: "LOG-12", board: "acme", path: "/work/wt-12" }));
  assert.equal(ownWorktree(one, open), "/work/wt-12");
  assert.equal(ownWorktree(one, [{ ref: "LOG-12", board: "acme", closed: true }]), null, "a closed log's");
  assert.equal(ownWorktree(readReports(""), open), null);
  // A subagent's report is its own, never the session's.
  const sub = readReports(lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "worktree", ref: "LOG-12", board: "acme", path: "/work/wt-sub", agent: "0123456789ab" }));
  assert.equal(ownWorktree(sub, open), null);
  // Two logs claimed together in two folders: which one would be a guess.
  const two = readReports(
    lines(
      { kind: "took", ref: "LOG-12", board: "acme", claim: true },
      { kind: "took", ref: "LOG-13", board: "acme", claim: true },
      { kind: "worktree", ref: "LOG-12", board: "acme", path: "/work/wt-12" },
      { kind: "worktree", ref: "LOG-13", board: "acme", path: "/work/wt-13" },
    ),
  );
  assert.equal(ownWorktree(two, open), null);
  // A later claim moves the work: the new log's folder, or none when it has none yet.
  const moved = readReports(
    lines({ kind: "took", ref: "LOG-12", board: "acme", claim: true }, { kind: "worktree", ref: "LOG-12", board: "acme", path: "/work/wt-12" }, { kind: "touch", path: "a.ts" }, { kind: "took", ref: "LOG-13", board: "acme", claim: true }),
  );
  assert.equal(ownWorktree(moved, open), null);
});
