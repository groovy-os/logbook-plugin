// The plugin's SessionStart hook loads the core at every kind of start, with
// one constant command that names the loader.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const COMMAND = 'node "${CLAUDE_PLUGIN_ROOT}/skills/harness/scripts/harness-load.mjs" core';

test("hooks/hooks.json: SessionStart on startup, resume, clear and compact runs the loader", () => {
  const hooks = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(hooks.hooks), ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
  const groups = hooks.hooks.SessionStart;
  assert.equal(groups.length, 1);

  const matchers = groups[0].matcher.split("|").sort();
  assert.deepEqual(matchers, ["clear", "compact", "resume", "startup"]);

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

test("hooks/hooks.json: a claim is noticed on Logbook's claim tools and on the logbook command, never on anything else", () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
  const [tools, shell] = hooks.PostToolUse;
  assert.equal(hooks.PostToolUse.length, 2);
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
  const [tools, shell] = hooks.PreToolUse;
  assert.equal(hooks.PreToolUse.length, 2);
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
