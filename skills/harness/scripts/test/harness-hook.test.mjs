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
  const events = Object.keys(hooks.hooks);
  assert.deepEqual(events, ["SessionStart"]);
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
