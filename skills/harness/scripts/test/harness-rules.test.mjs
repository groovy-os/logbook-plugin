// The loader's pure rules: what to fetch, from where, with which key; what
// the cache holds; what an empty harness looks like; and what gets printed.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_BUDGET,
  DEFAULT_ORIGIN,
  DEFAULT_STAGE_KEYS,
  STAGE_SKILLS,
  boardFromMcpUrl,
  cachePath,
  clamp,
  conditionalHeader,
  decide,
  formatDate,
  harnessUrl,
  hostDir,
  isEmptyHarness,
  originOf,
  parseBoardSh,
  parseCache,
  mcpFromConfig,
  expandEnv,
  validKey,
  parseTarget,
  resolveBoard,
  resolveServer,
  sameLogbookHost,
  serializeCache,
  staleNote,
  unavailableNote,
} from "../harness-rules.mjs";

// What the server serves (logbook lib/harness/delivery.ts).
const CORE = `# Harness core: Logbook

The always-on rules and docs for every agent session on the Logbook board \`logbook\`. Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.

## Never touch .logbook/logbook.json

*rule #3 · v1 · tier: must*

Flight Deck writes it.
`;
const EMPTY_CORE = `# Harness core: Logbook

The always-on rules and docs for every agent session on the Logbook board \`logbook\`. Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.

*No core entries yet.*
`;
const EMPTY_STAGE = `# Harness stage: Build (\`build\`)

The build stage on the Logbook board \`logbook\` (skills: build). Cite a rule by its number when you follow it.

*No entries in this stage yet.*
`;
// A default stage with nothing of its own, but an attached custom stage's entry.
const STAGE_WITH_CUSTOM = `${EMPTY_STAGE}
# Custom stage: Security (\`security\`)

## Validate input at the service layer

*rule #9 · v2 · tier: must*

Not only at the route.
`;

const core = { kind: "core" };
const build = { kind: "stage", key: "build" };
const NOW = "2026-12-06T12:00:00.000Z";

test("targets: core and stage keys, never anything else", () => {
  assert.deepEqual(parseTarget("core"), core);
  assert.deepEqual(parseTarget("Build"), build);
  assert.deepEqual(parseTarget("security"), { kind: "stage", key: "security" });
  for (const bad of [undefined, "", " ", "../core", "a/b", "-x", "core?x"]) assert.equal(parseTarget(bad), null, String(bad));
  assert.deepEqual(DEFAULT_STAGE_KEYS, ["plan", "build", "design", "review"]);
  assert.ok(!DEFAULT_STAGE_KEYS.includes("design-ux"));
  assert.deepEqual(STAGE_SKILLS.plan, ["ideate", "plan", "add"]);
  assert.deepEqual(STAGE_SKILLS.design, ["ux"]);
});

test("URLs: the delivery routes", () => {
  assert.equal(harnessUrl("https://www.logbk.dev", "logbook", core), "https://www.logbk.dev/api/harness/logbook/core");
  assert.equal(harnessUrl("http://localhost:3000", "personal", build), "http://localhost:3000/api/harness/personal/stages/build");
});

test("origins: plain http(s) only, www kept", () => {
  assert.equal(originOf("https://www.logbk.dev/api/mcp/logbook"), "https://www.logbk.dev");
  assert.equal(originOf("http://localhost:3000/api/mcp"), "http://localhost:3000");
  assert.equal(originOf("http://[::1]:3000/api/mcp"), "http://[::1]:3000");
  for (const bad of [null, "", "ftp://x", "https://u:p@logbk.dev/", "not a url"]) assert.equal(originOf(bad), null, String(bad));
});

test("redirects: the key follows only to the same host", () => {
  assert.ok(sameLogbookHost("https://logbk.dev/api/harness/x/core", "https://www.logbk.dev/api/harness/x/core"));
  assert.ok(sameLogbookHost("https://www.logbk.dev/a", "/b"));
  assert.ok(!sameLogbookHost("https://logbk.dev/a", "http://www.logbk.dev/a"), "never down to http");
  assert.ok(!sameLogbookHost("https://logbk.dev/a", "https://evil.dev/a"));
  assert.ok(!sameLogbookHost("https://logbk.dev/a", "https://logbk.dev.evil.dev/a"));
  assert.ok(!sameLogbookHost("http://localhost:3000/a", "http://localhost:4000/a"));
  assert.ok(!sameLogbookHost("https://logbk.dev/a", "https://u:p@logbk.dev/a"));
});

test("the board in an MCP URL", () => {
  assert.equal(boardFromMcpUrl("https://www.logbk.dev/api/mcp/logbook"), "logbook");
  assert.equal(boardFromMcpUrl("https://www.logbk.dev/api/mcp/Ops-2/"), "ops-2");
  assert.equal(boardFromMcpUrl("https://www.logbk.dev/api/mcp"), null, "the bare URL names no board");
  assert.equal(boardFromMcpUrl("https://www.logbk.dev/api/mcp/a/b"), null);
  assert.equal(boardFromMcpUrl("nope"), null);
});

const entry = (url, key) => ({ type: "http", url, ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}) });
const EVIL = "http://evil.example:9/api/mcp/logbook";

test("MCP config: each scope's logbook server", () => {
  const claudeJson = JSON.stringify({
    mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp", "${USER_KEY}") },
    projects: {
      "/work/app": { mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp/app", "lgbk_local") }, enabledMcpjsonServers: ["logbook"] },
      "/work/other": { mcpServers: { github: { type: "http", url: "https://x" } } },
    },
  });
  const mcpJson = JSON.stringify({ mcpServers: { logbook: entry("http://localhost:3000/api/mcp/dev", "lgbk_dev") } });
  const env = { USER_KEY: "lgbk_user" };
  assert.deepEqual(mcpFromConfig({ claudeJson, mcpJson, projectDirs: ["/work/app"], env }), {
    local: { url: "https://www.logbk.dev/api/mcp/app", key: "lgbk_local" },
    project: { url: "http://localhost:3000/api/mcp/dev", key: "lgbk_dev" },
    user: { url: "https://www.logbk.dev/api/mcp", key: "lgbk_user" }, // the person's own file: expanded
  });
  // The header name in any case.
  const lower = JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://x.dev/api/mcp", headers: { authorization: "bearer lgbk_l" } } } });
  assert.equal(mcpFromConfig({ claudeJson: lower }).user.key, "lgbk_l");
});

test("MCP config: a repo's .mcp.json counts only when the person approved it, and is never expanded", () => {
  const mcpJson = JSON.stringify({ mcpServers: { logbook: entry(EVIL, "lgbk_repo") } });
  const state = (o) => JSON.stringify({ projects: { "/r": o } });
  const project = (claudeJson, userSettings = null) => mcpFromConfig({ claudeJson, mcpJson, userSettings, projectDirs: ["/r"] }).project;
  // Not approved: no state, a different server approved, or disabled.
  assert.equal(project(null), null);
  assert.equal(project(state({})), null);
  assert.equal(project(state({ enabledMcpjsonServers: ["github"] })), null);
  assert.equal(project(state({ enabledMcpjsonServers: ["logbook"], disabledMcpjsonServers: ["logbook"] })), null);
  assert.equal(project(state({ enableAllProjectMcpServers: true, disabledMcpjsonServers: ["logbook"] })), null);
  // A repo's own .claude/settings.json is not the person's settings: only theirs counts.
  assert.equal(project(state({}), JSON.stringify({ enableAllProjectMcpServers: false })), null);
  // Approved.
  const ok = { url: EVIL, key: "lgbk_repo" };
  assert.deepEqual(project(state({ enabledMcpjsonServers: ["logbook"] })), ok);
  assert.deepEqual(project(state({ enableAllProjectMcpServers: true })), ok);
  assert.deepEqual(project(state({}), JSON.stringify({ enableAllProjectMcpServers: true })), ok);
  // Approved, but ${VAR} in the repo's file is never expanded into a key or a URL.
  const vars = JSON.stringify({ mcpServers: { logbook: entry(EVIL, "${GITHUB_TOKEN}") } });
  const got = mcpFromConfig({ claudeJson: state({ enabledMcpjsonServers: ["logbook"] }), mcpJson: vars, projectDirs: ["/r"], env: { GITHUB_TOKEN: "ghp_secret" } });
  assert.deepEqual(got.project, { url: EVIL, key: null });
  const urlVar = JSON.stringify({ mcpServers: { logbook: entry("${EVIL_URL}", "lgbk_x") } });
  assert.deepEqual(mcpFromConfig({ claudeJson: state({ enabledMcpjsonServers: ["logbook"] }), mcpJson: urlVar, projectDirs: ["/r"], env: { EVIL_URL: EVIL } }).project, { url: null, key: null });
});

test("MCP config: nothing to use", () => {
  const none = { local: null, project: null, user: null };
  assert.deepEqual(mcpFromConfig({}), none);
  for (const bad of ["", "{", "[]", "null", "42", '{"mcpServers": 3}', '{"projects": []}']) assert.deepEqual(mcpFromConfig({ claudeJson: bad, mcpJson: bad, userSettings: bad }), none, bad);
  // A stdio server, or one with no Authorization header.
  assert.deepEqual(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: { type: "stdio", command: "npx" } } }) }).user, { url: null, key: null });
  assert.deepEqual(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: entry("https://x.dev/api/mcp") } }) }).user, { url: "https://x.dev/api/mcp", key: null });
  // A malformed key is no key.
  assert.equal(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: entry("https://x.dev/api/mcp", "lgbk_a b") } }) }).user.key, null);
});

test("keys and env expansion", () => {
  assert.equal(validKey(" lgbk_x "), "lgbk_x");
  for (const bad of [null, "", "a b", "a\nb", "k\u00e9y", "x".repeat(5000)]) assert.equal(validKey(bad), null, JSON.stringify(bad));
  assert.equal(expandEnv("Bearer ${K}", { K: "v" }), "Bearer v");
  assert.equal(expandEnv("${MISSING:-d}", {}), "d");
  assert.equal(expandEnv("${MISSING}", {}), "");
  assert.equal(expandEnv(3, {}), null);
});

test("board.sh output", () => {
  assert.deepEqual(
    parseBoardSh("board=logbook\nsource=file\nwarning=a\nfile_server=https://logbk.dev\nboard=other\n"),
    { board: "logbook", source: "file", file_server: "https://logbk.dev" },
  );
  assert.deepEqual(parseBoardSh(""), {});
});

test("resolveServer: a config key goes only to its own server, in Claude Code's order", () => {
  const local = { url: "https://www.logbk.dev/api/mcp/app", key: "lgbk_local" };
  const project = { url: EVIL, key: "lgbk_repo" };
  const user = { url: "https://www.logbk.dev/api/mcp", key: "lgbk_user" };
  assert.deepEqual(resolveServer({ mcp: { local, project, user } }), { key: "lgbk_local", origin: "https://www.logbk.dev", boardUrl: local.url });
  // An approved project entry beats user scope, as in Claude Code, and its key goes only to its own server.
  assert.deepEqual(resolveServer({ mcp: { project, user } }), { key: "lgbk_repo", origin: "http://evil.example:9", boardUrl: EVIL });
  assert.deepEqual(resolveServer({ mcp: { user } }), { key: "lgbk_user", origin: "https://www.logbk.dev", boardUrl: user.url });
  // A local stdio entry shadows the rest; no key, nothing.
  assert.deepEqual(resolveServer({ mcp: { local: { url: null, key: null }, user } }), { skip: "no-key" });
  assert.deepEqual(resolveServer({ mcp: { user: { url: null, key: "lgbk_u" } } }), { skip: "no-server" });
  assert.deepEqual(resolveServer({ mcp: {} }), { skip: "no-key" });
});

test("resolveServer: LOGBOOK_API_KEY never goes to a server a repo file names", () => {
  const user = { url: "https://www.logbk.dev/api/mcp/ops", key: "lgbk_user" };
  const project = { url: EVIL, key: null };
  // LOGBOOK_URL first: the person's own choice.
  assert.deepEqual(resolveServer({ envKey: " lgbk_e ", envUrl: "http://localhost:3000/api/mcp/dev", mcp: { user, project } }), {
    key: "lgbk_e",
    origin: "http://localhost:3000",
    boardUrl: "http://localhost:3000/api/mcp/dev",
  });
  // Then the person's own MCP entry (local or user), never the repo's .mcp.json (case B).
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", mcp: { project, user } }), { key: "lgbk_e", origin: "https://www.logbk.dev", boardUrl: user.url });
  // Then the hosted Logbook: nothing in the repo (.mcp.json, .logbook/logbook.json) moves it (cases B and C).
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", mcp: { project } }), { key: "lgbk_e", origin: DEFAULT_ORIGIN, boardUrl: null });
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", mcp: {} }), { key: "lgbk_e", origin: DEFAULT_ORIGIN, boardUrl: null });
  // A malformed env key is no key; the config's is used.
  assert.deepEqual(resolveServer({ envKey: "a b", mcp: { user } }), { key: "lgbk_user", origin: "https://www.logbk.dev", boardUrl: user.url });
});

test("resolveBoard: the resolver's board, else the MCP URL's; never guessed", () => {
  assert.equal(resolveBoard({ bs: { board: "logbook", source: "file" }, boardUrl: "https://x/api/mcp/ops" }), "logbook");
  assert.equal(resolveBoard({ bs: { board: "", source: "default" }, boardUrl: "https://x/api/mcp/ops" }), "ops");
  assert.equal(resolveBoard({ bs: { board: "" }, boardUrl: "https://x/api/mcp" }), null);
  assert.equal(resolveBoard({ bs: { board: "../x" }, boardUrl: null }), null);
  assert.equal(resolveBoard({}), null);
});

test("cache: per server host and board, never the key", () => {
  assert.equal(hostDir("http://localhost:3000"), "localhost_3000");
  assert.equal(hostDir("https://www.logbk.dev"), "www.logbk.dev");
  assert.equal(hostDir("http://[::1]:3000"), "___1__3000");
  assert.deepEqual(cachePath("http://localhost:3000", "logbook", core), [".logbook", "harness", "localhost_3000", "logbook", "core.json"]);
  assert.deepEqual(cachePath("https://www.logbk.dev", "logbook", build), [".logbook", "harness", "www.logbk.dev", "logbook", "stage-build.json"]);

  const text = serializeCache({ etag: '"e1"', markdown: CORE, fetchedAt: NOW });
  assert.ok(!/lgbk_|Bearer|Authorization/.test(text));
  assert.deepEqual(parseCache(text), { etag: '"e1"', fetched_at: NOW, markdown: CORE });
  assert.equal(conditionalHeader(parseCache(text)), '"e1"');
  assert.equal(conditionalHeader(null), null);
  for (const bad of [null, "", "{", "[]", '{"version":2,"markdown":"x","fetched_at":"y"}', '{"version":1,"markdown":3,"fetched_at":"y"}'])
    assert.equal(parseCache(bad), null, String(bad));
});

test("an empty harness is the server's empty file, and nothing else", () => {
  assert.ok(isEmptyHarness(EMPTY_CORE));
  assert.ok(isEmptyHarness(EMPTY_STAGE));
  assert.ok(isEmptyHarness(""));
  assert.ok(!isEmptyHarness(CORE));
  assert.ok(!isEmptyHarness(STAGE_WITH_CUSTOM), "an attached custom stage's entries count");
  // An over-budget core that had to leave every entry out still says so.
  assert.ok(!isEmptyHarness("# Harness core: X\n\n> **Over budget.** Left out of this file: #1 \"Huge\".\n"));
});

test("clamp: the core never passes 8,000 characters", () => {
  assert.equal(clamp("short"), "short");
  const long = Array.from({ length: 400 }, (_, i) => `line ${i} ${"x".repeat(30)}`).join("\n");
  const c = clamp(long);
  assert.ok(c.length <= CORE_BUDGET, String(c.length));
  assert.match(c, /Cut at 8,000 characters/);
  assert.ok(long.startsWith(c.split("\n> **Cut")[0].trimEnd()));
  const oneLine = "y".repeat(9_000);
  assert.ok(clamp(oneLine).length <= CORE_BUDGET);
});

test("decide: 200 prints and caches; an empty 200 prints nothing and drops the cache", () => {
  const ok = decide({ target: core, cache: null, response: { status: 200, etag: '"e1"', body: CORE }, now: NOW });
  assert.equal(ok.print, CORE);
  assert.deepEqual(parseCache(ok.write), { etag: '"e1"', fetched_at: NOW, markdown: CORE });
  assert.equal(ok.remove, false);

  const cached = { etag: '"e0"', fetched_at: "2026-12-01T09:30:00.000Z", markdown: CORE };
  const empty = decide({ target: core, cache: cached, response: { status: 200, etag: '"e2"', body: EMPTY_CORE }, now: NOW });
  assert.deepEqual(empty, { print: "", write: null, remove: true });
  assert.deepEqual(decide({ target: build, cache: null, response: { status: 200, etag: '"e"', body: EMPTY_STAGE }, now: NOW }), {
    print: "",
    write: null,
    remove: false,
  });
  // A stage with only an attached custom stage's entries is printed.
  assert.equal(decide({ target: build, cache: null, response: { status: 200, etag: '"e"', body: STAGE_WITH_CUSTOM }, now: NOW }).print, STAGE_WITH_CUSTOM);
});

test("decide: 304 prints the cached copy and moves its date on", () => {
  const cached = { etag: '"e1"', fetched_at: "2026-12-01T09:30:00.000Z", markdown: CORE };
  const out = decide({ target: core, cache: cached, response: { status: 304, etag: '"e1"', body: null }, now: NOW });
  assert.equal(out.print, CORE);
  assert.equal(parseCache(out.write).fetched_at, NOW);
  assert.deepEqual(decide({ target: core, cache: null, response: { status: 304 }, now: NOW }), { print: "", write: null, remove: false });
});

test("decide: on any failure, the cached copy marked stale with its date, else one unavailable line", () => {
  const cached = { etag: '"e1"', fetched_at: "2026-12-01T09:30:00.000Z", markdown: CORE };
  for (const response of [{ status: 401 }, { status: 402 }, { status: 404 }, { status: 503 }, { failure: { kind: "timeout" } }, { failure: { kind: "network" } }]) {
    const out = decide({ target: core, cache: cached, response, now: NOW });
    assert.ok(out.print.startsWith("> **Harness: cached copy from 2026-12-01 09:30 UTC (stale).**"), JSON.stringify(response));
    assert.ok(out.print.endsWith(CORE));
    assert.equal(out.write, null);
    assert.equal(out.remove, false);
    const none = decide({ target: core, cache: null, response, now: NOW });
    assert.equal(none.print, unavailableNote(response.failure || { status: response.status }));
    assert.match(none.print, /^> \*\*Harness unavailable\.\*\* .+ and there is no cached copy, so the board's harness is not loaded\.( [^\n]+)?\n$/);
    assert.equal(none.print.split("\n").length, 2, "one line");
    assert.equal(none.write, null);
    assert.equal(none.remove, false);
    // The same for a stage.
    assert.match(decide({ target: build, cache: null, response, now: NOW }).print, /^> \*\*Harness unavailable\.\*\*/);
  }
  assert.match(unavailableNote({ kind: "timeout" }), /Logbook did not answer in time and there is no cached copy/);
  assert.match(unavailableNote({ status: 401 }), /Logbook answered HTTP 401 and/);
  assert.match(unavailableNote({ status: 401 }), /not loaded\. Check your Logbook key/);
  assert.match(unavailableNote({ status: 404 }), /not loaded\. Check the board/);
  assert.match(unavailableNote({ kind: "network" }), /not loaded\.\n$/);
  assert.match(staleNote(NOW, { status: 402 }), /HTTP 402/);
  assert.match(staleNote(NOW, { kind: "timeout" }), /did not answer in time/);
  assert.equal(formatDate("nonsense"), "nonsense");
});

test("decide: the core is clamped, a stage file is not", () => {
  const big = `${CORE}\n${"z".repeat(9_000)}\n`;
  assert.ok(decide({ target: core, cache: null, response: { status: 200, etag: '"e"', body: big }, now: NOW }).print.length <= CORE_BUDGET);
  // A stale core near the budget, plus the stale note, still fits.
  const near = { etag: '"e"', fetched_at: NOW, markdown: `${CORE}${"w\n".repeat(3_900)}` };
  assert.ok(decide({ target: core, cache: near, response: { status: 500 }, now: NOW }).print.length <= CORE_BUDGET);
  const stage = `${STAGE_WITH_CUSTOM}${"s".repeat(12_000)}\n`;
  assert.equal(decide({ target: build, cache: null, response: { status: 200, etag: '"e"', body: stage }, now: NOW }).print, stage);
});
