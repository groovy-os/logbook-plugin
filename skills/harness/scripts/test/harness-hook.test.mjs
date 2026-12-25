// The plugin's SessionStart hook loads the core at every kind of start, with
// one constant command that names the loader.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const COMMAND = 'node "${CLAUDE_PLUGIN_ROOT}/skills/harness/scripts/harness-load.mjs" core';

test("hooks/hooks.json: SessionStart runs the loader at every start Claude Code names: startup, resume, clear, compact and fork", () => {
  const hooks = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(hooks.hooks), ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
  const groups = hooks.hooks.SessionStart;
  assert.equal(groups.length, 1);

  const matchers = groups[0].matcher.split("|").sort();
  assert.deepEqual(matchers, ["clear", "compact", "fork", "resume", "startup"]);

  assert.equal(groups[0].hooks.length, 1);
  const [hook] = groups[0].hooks;
  assert.equal(hook.type, "command");
  // Constant: Codex keys its trust on the hook definition, and the trim step
  // (harness import) looks for the loader's name here.
  assert.equal(hook.command, COMMAND);
  assert.ok(Number.isInteger(hook.timeout) && hook.timeout > 8 && hook.timeout <= 30, "seconds, above the loader's own 8 s budget");

  const script = hook.command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/)[1];
  assert.ok(existsSync(join(ROOT, script)), `${script} exists`);
});

test("hooks/hooks.json: no other hook is chosen by how the session started, so a forked one has them all", () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  // These two take no matcher; the rest match a tool's name.
  for (const event of ["UserPromptSubmit", "Stop"]) assert.ok(hooks[event].every((g) => g.matcher === undefined), event);
  const starts = /\b(startup|resume|clear|compact)\b/;
  for (const event of ["PreToolUse", "PostToolUse"]) assert.ok(hooks[event].every((g) => !starts.test(g.matcher)), event);
});

test("hooks/hooks.json: a claim is noticed on Logbook's claim tools and on the logbook command, never on anything else", () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  const [tools, shell, ...rest] = hooks.PostToolUse;
  // The groups after these are the delivery and reporting hooks' (below).
  assert.ok(rest.every((g) => g.hooks.every((h) => / (deliver|reported|touched)$/.test(h.command))));
  const re = new RegExp(tools.matcher);
  for (const name of ["mcp__logbook__pull_item", "mcp__logbook__pull_items", "mcp__logbook__report_run", "mcp__logbook__report_harness_usage", "mcp__logbook__propose_harness_change", "mcp__plugin_x_logbook__pull_item", "mcp__claude_ai_Logbook__pull_item"])
    assert.ok(re.test(name), name);
  for (const name of ["mcp__logbook__get_item", "mcp__logbook__pull_item_x", "mcp__github__pull_item", "Edit", "Bash"]) assert.ok(!re.test(name), name);
  // Every other shell command starts no process of ours.
  assert.equal(shell.matcher, "Bash");
  assert.deepEqual(shell.hooks.map((h) => h.if), ["Bash(logbook *)", "Bash(gh pr *)"]);
  for (const hook of [...tools.hooks, ...shell.hooks]) {
    assert.equal(hook.type, "command");
    assert.ok(Number.isInteger(hook.timeout) && hook.timeout <= 10);
    assert.ok(existsSync(join(ROOT, hook.command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"/)[1])));
  }
});

test("hooks/hooks.json: before a change, only the tools that write a file, git in a shell, and prompts an agent schedules start the gate", () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  const [tools, shell, ...rest] = hooks.PreToolUse;
  assert.ok(rest.every((g) => g.hooks.every((h) => / touched$/.test(h.command))));
  assert.deepEqual(tools.matcher.split("|").sort(), ["CronCreate", "Edit", "MultiEdit", "NotebookEdit", "ScheduleWakeup", "Write"]);
  assert.equal(shell.matcher, "Bash");
  assert.equal(shell.hooks[0].if, "Bash(git *)");
  for (const [group, word] of [[tools, "before"], [shell, "before"], [hooks.UserPromptSubmit[0], "said"], [hooks.Stop[0], "stopping"]]) {
    const [hook] = group.hooks;
    assert.ok(hook.command.endsWith(`/session-hook.mjs" ${word}`), hook.command);
    assert.ok(hook.timeout <= 10);
    // A hook that fails lets the change through, in every version.
    assert.equal(hook.onFailure, undefined);
  }
});

test("hooks/hooks.json: delivery between turns at prompts, after tool calls and at stops; reporting before edits, after shell commands, claims and gh pr", () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  const runs = (word) =>
    Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.filter((h) => h.command.endsWith(`/session-hook.mjs" ${word}`)).map((h) => [event, g.matcher ?? null, h.if ?? null])));
  assert.deepEqual(runs("deliver"), [["UserPromptSubmit", null, null], ["PostToolUse", "*", null], ["Stop", null, null]]);
  // After a shell command too: the log's worktree is looked in by the flush, never by the hook.
  assert.deepEqual(runs("touched"), [["PreToolUse", "Edit|Write|MultiEdit|NotebookEdit", null], ["PostToolUse", "Bash", null]]);
  assert.deepEqual(runs("reported"), [
    ["PostToolUse", "^mcp__.*[Ll]ogbook.*__(pull_item|pull_items|report_run)$", null],
    ["PostToolUse", "Bash", "Bash(logbook *)"],
    ["PostToolUse", "Bash", "Bash(gh pr *)"],
    ["Stop", null, null],
  ]);
  // Added after the gates' own entries, never before them, and quick.
  assert.ok(hooks.UserPromptSubmit[0].hooks[0].command.endsWith(" said") && hooks.Stop[0].hooks[0].command.endsWith(" stopping"));
  for (const word of ["deliver", "touched", "reported"])
    for (const groups of Object.values(hooks)) for (const g of groups) for (const h of g.hooks) if (h.command.endsWith(` ${word}`)) assert.ok(h.type === "command" && h.timeout <= 5 && h.onFailure === undefined);
});
