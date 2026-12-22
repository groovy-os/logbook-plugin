// The hook and its file end to end, each run in a home of its own.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { forgetOld, loadSession, remember, sessionFile, sessionsDir } from "../session-store.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "session-hook.mjs");
const ID = "11111111-2222-4333-8444-555555555555";
const home = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "session-hook-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const claim = (ref, more = {}) => ({
  session_id: ID,
  hook_event_name: "PostToolUse",
  tool_name: "mcp__logbook__pull_item",
  tool_input: { query: "words from a prompt", claim: true, board: "acme", session: ID },
  tool_response: [{ type: "text", text: JSON.stringify({ ref, title: "A secret title", claimed: true }) }],
  ...more,
});

function run(what, input, { HOME, ...env }) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK, what], { env: { PATH: process.env.PATH, HOME, ...env } });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
    p.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

test("a claim is kept in the session's own file, private, with nothing else in it", async (t) => {
  const HOME = home(t);
  assert.deepEqual(await run("noted", claim("LOG-12"), { HOME }), { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(loadSession(ID, HOME).logs, [{ ref: "LOG-12", board: "acme" }]);
  const file = sessionFile(ID, HOME);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(sessionsDir(HOME)).mode & 0o777, 0o700);
  const text = readFileSync(file, "utf8");
  for (const word of ["secret", "prompt", ID]) assert.ok(!text.includes(word) && !file.includes(word), word);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["v", "kind", "ref", "board", "at"]);
});

test("Flight Deck's id wins over the hook's, so a claim outlives /clear", async (t) => {
  const HOME = home(t);
  await run("noted", claim("LOG-12", { session_id: "before-clear" }), { HOME, LOGBOOK_SESSION_ID: "fd-1" });
  await run("noted", claim("LOG-13", { session_id: "after-clear" }), { HOME, LOGBOOK_SESSION_ID: "fd-1" });
  assert.deepEqual(loadSession("fd-1", HOME).logs.map((l) => l.ref), ["LOG-12", "LOG-13"]);
  assert.deepEqual(loadSession("before-clear", HOME).logs, []);
});

test("twenty claims at the same moment are all kept", async (t) => {
  const HOME = home(t);
  await Promise.all(Array.from({ length: 20 }, (_, i) => run("noted", claim(`LOG-${i + 1}`), { HOME })));
  assert.equal(loadSession(ID, HOME).logs.length, 20);
});

test("a write that failed part way costs that line, not the next one", async (t) => {
  const HOME = home(t);
  await run("noted", claim("LOG-12"), { HOME });
  writeFileSync(sessionFile(ID, HOME), readFileSync(sessionFile(ID, HOME), "utf8") + '{"v":1,"kind":"cl');
  await run("noted", claim("LOG-13"), { HOME });
  assert.deepEqual(loadSession(ID, HOME).logs.map((l) => l.ref), ["LOG-12", "LOG-13"]);
});

test("anything else leaves nothing behind, and nothing it is given makes it fail", async (t) => {
  const HOME = home(t);
  for (const input of ["", "not json", "{}", "[]", JSON.stringify({ hook_event_name: "PostToolUse" }), JSON.stringify({ ...claim("LOG-1"), tool_name: "Edit" }), JSON.stringify({ ...claim("LOG-1"), session_id: null })])
    assert.deepEqual(await run("noted", input, { HOME }), { code: 0, stdout: "", stderr: "" }, input);
  assert.deepEqual(await run("nonsense", claim("LOG-1"), { HOME }), { code: 0, stdout: "", stderr: "" });
  assert.ok(!existsSync(sessionsDir(HOME)));
  // A home that can't be written to: silent, still 0.
  writeFileSync(join(HOME, ".logbook"), "a file, not a folder");
  assert.deepEqual(await run("noted", claim("LOG-1"), { HOME }), { code: 0, stdout: "", stderr: "" });
});

test("a session nothing has happened in for 30 days is forgotten; other files there are not ours", (t) => {
  const HOME = home(t);
  const now = new Date("2026-12-22T12:00:00Z");
  const days = (n) => new Date(now.getTime() - n * 86_400_000);
  for (const [id, age] of [["old", 31], ["recent", 29]]) {
    remember(id, [{ kind: "claim", ref: "LOG-1" }], { home: HOME, now });
    utimesSync(sessionFile(id, HOME), days(age), days(age));
  }
  mkdirSync(sessionsDir(HOME), { recursive: true });
  const other = join(sessionsDir(HOME), "notes.txt");
  writeFileSync(other, "mine");
  utimesSync(other, days(90), days(90));
  forgetOld({ home: HOME, now });
  assert.deepEqual(readdirSync(sessionsDir(HOME)).sort(), [sessionFile("recent", HOME).split("/").pop(), "notes.txt"].sort());
  forgetOld({ home: join(HOME, "nowhere"), now });
});
