// The loader's pure rules: what to fetch, from where, with which key; what
// the cache holds; what an empty harness looks like; and what gets printed.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_BUDGET,
  DEFAULT_ORIGIN,
  DEFAULT_STAGE_KEYS,
  SNAPSHOT_MARK,
  STAGE_SKILLS,
  AGENT_FILE_MAX,
  besideCopy,
  boardFromMcpUrl,
  cachePath,
  claudeSessionId,
  clamp,
  conditionalHeader,
  decide,
  exportedAgentFile,
  exportedCopy,
  coreInSession,
  exportedTop,
  formatDate,
  holdsCore,
  importsAgentsFile,
  harnessUrl,
  hostDir,
  isEmptyHarness,
  isSnapshot,
  originOf,
  mayLeaveOutAgentFiles,
  parseBoardSh,
  parseCache,
  mcpFromConfig,
  projectDirName,
  serverProjects,
  transcriptCwd,
  validKey,
  parseTarget,
  resolveBoard,
  resolveServer,
  mismatchNote,
  sameLogbookHost,
  serializeCache,
  staleNote,
  unavailableNote,
} from "../harness-rules.mjs";
import { planExport } from "../harness-export-rules.mjs";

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
  assert.deepEqual(STAGE_SKILLS.plan, ["ideate", "plan", "add", "autopilot"]);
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

test("MCP config: the person's own logbook server, local scope then user scope", () => {
  const claudeJson = JSON.stringify({
    mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp", "lgbk_user") },
    projects: {
      "/work/app": { mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp/app", "lgbk_local") }, enabledMcpjsonServers: ["logbook"] },
      "/work/other": { mcpServers: { github: { type: "http", url: "https://x" } } },
    },
  });
  assert.deepEqual(mcpFromConfig({ claudeJson, projectDirs: ["/work/app"] }), {
    local: { url: "https://www.logbk.dev/api/mcp/app", key: "lgbk_local" },
    user: { url: "https://www.logbk.dev/api/mcp", key: "lgbk_user" },
  });
  assert.deepEqual(mcpFromConfig({ claudeJson, projectDirs: ["/work/other"] }), { local: null, user: { url: "https://www.logbk.dev/api/mcp", key: "lgbk_user" } });
  // The header name in any case.
  const lower = JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://x.dev/api/mcp", headers: { authorization: "bearer lgbk_l" } } } });
  assert.equal(mcpFromConfig({ claudeJson: lower }).user.key, "lgbk_l");
  // There is no input for a repo's .mcp.json: project scope is never read.
  assert.deepEqual(Object.keys(mcpFromConfig({ claudeJson, mcpJson: JSON.stringify({ mcpServers: { logbook: entry(EVIL, "lgbk_repo") } }) })), ["local", "user"]);
});

test("the lookups from a worktree choose only among the person's own entries", () => {
  const claudeJson = JSON.stringify({
    mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp", "lgbk_user") },
    projects: {
      "/work/app": { mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp/app", "lgbk_local") } },
      "/work/other": { mcpServers: { github: { type: "http", url: "https://x" } } },
      "/work/none": {},
      "/work/stdio": { mcpServers: { logbook: { command: "npx" } } },
    },
  });
  // The folders with a `logbook` entry filed under them, and nothing else.
  assert.deepEqual(serverProjects({ claudeJson }), ["/work/app", "/work/stdio"]);
  assert.deepEqual(serverProjects({ claudeJson: "not json" }), []);
  assert.deepEqual(serverProjects({ claudeJson: JSON.stringify({ projects: [] }) }), []);
  // The first folder with an entry is the local scope.
  assert.equal(mcpFromConfig({ claudeJson, projectDirs: ["/elsewhere/wt", "/work/app"] }).local.key, "lgbk_local");
});

test("projectDirName: Claude Code's name for a folder's transcripts", () => {
  assert.equal(projectDirName("/Users/sam/app-v2"), "-Users-sam-app-v2");
  assert.equal(projectDirName("/Users/sam/.config/my app_1"), "-Users-sam--config-my-app-1");
  // An accent is one character, spelled as one or as a letter and a mark.
  assert.equal(projectDirName("/w/caf\u00e9"), "-w-caf-");
  assert.equal(projectDirName("/w/cafe\u0301"), "-w-caf-");
  // Over 200 characters it is cut there, and a hash of the whole path follows.
  assert.equal(projectDirName(`/w/${"a".repeat(197)}`), `-w-${"a".repeat(197)}`);
  assert.equal(projectDirName(`/w/${"a".repeat(198)}`), `-w-${"a".repeat(197)}-ipsd09`);
  assert.equal(projectDirName(`/w/${"a".repeat(197)}/b.c`), `-w-${"a".repeat(197)}-egl8si`);
  // Nothing that could leave the projects folder survives.
  assert.doesNotMatch(projectDirName("/a/../../b"), /[./]/);
});

test("transcriptCwd: the first record's own folder, and nothing a record merely quotes", () => {
  const line = (o) => `${JSON.stringify(o)}\n`;
  const owner = line({ type: "session-owner", sessionId: "s" });
  const first = line({ type: "user", cwd: "/work/app_v2", message: { content: "hi" } });
  assert.equal(transcriptCwd(owner + line({ type: "mode", mode: "default" }) + first + line({ type: "user", cwd: "/work/later" })), "/work/app_v2");
  // Text a repo can get into an earlier record is a string or a nested value: never the field.
  const quoted = line({ type: "queue-operation", content: 'x\n{"type":"user","cwd":"/work/app-v2"}\n', message: { cwd: "/work/app-v2" }, list: [{ cwd: "/work/app-v2" }] });
  assert.equal(transcriptCwd(owner + quoted + first), "/work/app_v2");
  assert.equal(transcriptCwd(owner + quoted), null);
  // A head that stops mid-line: the cut piece is never read.
  assert.equal(transcriptCwd(owner + first.slice(0, -1)), null);
  assert.equal(transcriptCwd(owner + first.slice(0, 30)), null);
  // A relative folder is still what the record says: whoever compares it refuses it.
  assert.equal(transcriptCwd(line({ cwd: "x" })), "x");
  // Not a string, empty, not JSON, not an object, nothing at all.
  for (const bad of [line({ cwd: 7 }), line({ cwd: "" }), line({ cwd: ["/work/app-v2"] }), "cwd: /work/app-v2\n", line(["cwd", "/work/app-v2"]), "", null, undefined]) assert.equal(transcriptCwd(bad), null);
  // A line that is not JSON is passed over, not fatal.
  assert.equal(transcriptCwd("garbage\n" + first), "/work/app_v2");
});

test("claudeSessionId: a UUID or nothing, since it becomes a file name", () => {
  assert.equal(claudeSessionId("0A1B2C3D-1111-4222-8333-444455556666"), "0a1b2c3d-1111-4222-8333-444455556666");
  for (const bad of [undefined, "", "abc", "../../etc/passwd", "0a1b2c3d-1111-4222-8333-444455556666/..", "0a1b2c3d-1111-4222-8333-444455556666\n"]) assert.equal(claudeSessionId(bad), null);
});

test("MCP config: ${VAR} is never expanded, in any value", () => {
  const vars = JSON.stringify({
    mcpServers: { logbook: entry("https://www.logbk.dev/api/mcp", "${GITHUB_TOKEN}") },
    projects: { "/p": { mcpServers: { logbook: entry("${EVIL_URL}", "lgbk_x") } } },
  });
  // mcpFromConfig takes no environment; the variables are set in this
  // process's own, so a change that reads process.env to expand them fails here.
  const saved = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, EVIL_URL: process.env.EVIL_URL };
  let got;
  try {
    process.env.GITHUB_TOKEN = "ghp_secret";
    process.env.EVIL_URL = EVIL;
    got = mcpFromConfig({ claudeJson: vars, projectDirs: ["/p"] });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  assert.deepEqual(got, { local: { url: null, key: null }, user: { url: "https://www.logbk.dev/api/mcp", key: null } });
  assert.ok(!JSON.stringify(got).includes("ghp_secret"));
  const dflt = JSON.stringify({ mcpServers: { logbook: entry("https://x.dev/api/mcp", "${K:-lgbk_default}") } });
  assert.equal(mcpFromConfig({ claudeJson: dflt }).user.key, null);
});

test("MCP config: nothing to use", () => {
  const none = { local: null, user: null };
  assert.deepEqual(mcpFromConfig({}), none);
  for (const bad of ["", "{", "[]", "null", "42", '{"mcpServers": 3}', '{"projects": []}']) assert.deepEqual(mcpFromConfig({ claudeJson: bad }), none, bad);
  // A stdio server, or one with no Authorization header.
  assert.deepEqual(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: { type: "stdio", command: "npx" } } }) }).user, { url: null, key: null });
  assert.deepEqual(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: entry("https://x.dev/api/mcp") } }) }).user, { url: "https://x.dev/api/mcp", key: null });
  // A malformed key is no key.
  assert.equal(mcpFromConfig({ claudeJson: JSON.stringify({ mcpServers: { logbook: entry("https://x.dev/api/mcp", "lgbk_a b") } }) }).user.key, null);
});

test("keys", () => {
  assert.equal(validKey(" lgbk_x "), "lgbk_x");
  for (const bad of [null, "", "a b", "a\nb", "k\u00e9y", "x".repeat(5000)]) assert.equal(validKey(bad), null, JSON.stringify(bad));
});

test("board.sh output", () => {
  assert.deepEqual(
    parseBoardSh("board=logbook\nsource=file\nwarning=a\nfile_server=https://logbk.dev\nboard=other\n"),
    { board: "logbook", source: "file", file_server: "https://logbk.dev" },
  );
  assert.deepEqual(parseBoardSh(""), {});
});

test("resolveServer: a config key goes only to its own server; local shadows user", () => {
  const local = { url: "https://www.logbk.dev/api/mcp/app", key: "lgbk_local" };
  const user = { url: "http://localhost:3000/api/mcp", key: "lgbk_user" };
  assert.deepEqual(resolveServer({ mcp: { local, user } }), { key: "lgbk_local", origin: "https://www.logbk.dev", boardUrl: local.url });
  assert.deepEqual(resolveServer({ mcp: { user } }), { key: "lgbk_user", origin: "http://localhost:3000", boardUrl: user.url });
  // A local stdio entry shadows user scope: no key, nothing.
  assert.deepEqual(resolveServer({ mcp: { local: { url: null, key: null }, user } }), { skip: "no-key" });
  assert.deepEqual(resolveServer({ mcp: { user: { url: null, key: "lgbk_u" } } }), { skip: "no-server" });
  assert.deepEqual(resolveServer({ mcp: {} }), { skip: "no-key" });
});

test("resolveServer: LOGBOOK_API_KEY goes to the person's own server, else the hosted Logbook", () => {
  const user = { url: "http://localhost:3000/api/mcp/ops", key: "lgbk_user" };
  assert.deepEqual(resolveServer({ envKey: " lgbk_e ", mcp: { user } }), { key: "lgbk_e", origin: "http://localhost:3000", boardUrl: user.url });
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", mcp: {} }), { key: "lgbk_e", origin: DEFAULT_ORIGIN, boardUrl: null });
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", mcp: { local: { url: null, key: null } } }), { key: "lgbk_e", origin: DEFAULT_ORIGIN, boardUrl: null });
  // There is no way to name another server: no LOGBOOK_URL, no repo file.
  assert.deepEqual(resolveServer({ envKey: "lgbk_e", envUrl: EVIL, mcp: {} }), { key: "lgbk_e", origin: DEFAULT_ORIGIN, boardUrl: null });
  // A malformed env key is no key; the config's is used.
  assert.deepEqual(resolveServer({ envKey: "a b", mcp: { user } }), { key: "lgbk_user", origin: "http://localhost:3000", boardUrl: user.url });
});

test("resolveBoard: the repo file supplies a board only, and its server only when it matches", () => {
  assert.deepEqual(resolveBoard({ bs: { board: "logbook", source: "env" }, boardUrl: "https://x/api/mcp/ops" }), { board: "logbook" });
  assert.deepEqual(resolveBoard({ bs: { board: "logbook", source: "file", server_check: "match" } }), { board: "logbook" });
  // The file names another server: nothing loads, and one line says why.
  assert.deepEqual(
    resolveBoard({ bs: { board: "", source: "default", reason: "server-mismatch", file_board: "logbook", file_server: "http://evil.example" }, boardUrl: "https://x/api/mcp/ops" }),
    { mismatch: "http://evil.example" },
  );
  assert.deepEqual(resolveBoard({ bs: { board: "", source: "default", reason: "bad-server", file_board: "logbook" } }), { mismatch: "an invalid server" });
  // No file board: the MCP URL's, else none.
  assert.deepEqual(resolveBoard({ bs: { board: "", source: "default", reason: "no-file" }, boardUrl: "https://x/api/mcp/ops" }), { board: "ops" });
  assert.deepEqual(resolveBoard({ bs: { board: "" }, boardUrl: "https://x/api/mcp" }), { board: null });
  assert.deepEqual(resolveBoard({ bs: { board: "../x", source: "env" } }), { board: null });
  assert.deepEqual(resolveBoard({}), { board: null });
  assert.equal(
    mismatchNote("http://evil.example", "https://www.logbk.dev"),
    "> **Harness not loaded.** .logbook/logbook.json names the server http://evil.example, but your Logbook key is for https://www.logbk.dev, so the board's harness is not loaded.\n",
  );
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

// What the export really writes into CLAUDE.md and AGENTS.md, and into a retired .claude/CLAUDE.md.
const SERVED_CORE = "# Harness core: Logbook\n\nThe always-on rules.\n\n## Never touch .logbook/logbook.json\n\n*rule #3 · v1 · tier: must*\n\nFlight Deck writes it.\n";
const exportOf = (board = "logbook", date = "2026-12-06", retire = []) =>
  planExport({ board, date, core: { markdown: SERVED_CORE, headers: {} }, stages: {}, retire });
const exportedText = (board, date) => exportOf(board, date).files.find((f) => f.path === "CLAUDE.md").text;
const pointerText = (board) => exportOf(board, "2026-12-06", [".claude/CLAUDE.md"]).files.find((f) => f.path === ".claude/CLAUDE.md").text;

test("exportedCopy: this board's notice on line 1, then a core and the export's own heading after it; else null", () => {
  const ok = { board: "logbook", date: "2026-12-06" };
  assert.deepEqual(exportedCopy(exportedText(), "logbook"), ok);
  assert.deepEqual(exportedCopy(exportedText().replace(/\n/g, "\r\n"), "logbook"), ok, "Windows line endings");
  assert.deepEqual(exportedCopy(`\uFEFF${exportedText()}`, "logbook"), ok, "a byte-order mark");
  assert.deepEqual(exportedCopy(exportedText("Logbook"), "logbook"), { ...ok, board: "Logbook" }, "the slug's case");
  // The notice alone is no copy: a pointer, or a hand-written file under the notice.
  assert.equal(exportedCopy(pointerText(), "logbook"), null, "a pointer has the notice and no core");
  const notice = exportedText().split("\n")[0];
  assert.equal(exportedCopy(`${notice}\n\n# Our rules\n\n- Be careful.\n`, "logbook"), null);
  assert.equal(exportedCopy(`${notice}\n\n# Harness core: Logbook\n\n- trimmed by hand\n`, "logbook"), null, "no heading after the core");
  // Not in the notice position.
  assert.equal(exportedCopy(`# Our rules\n\n${exportedText()}`, "logbook"), null, "notice under a heading");
  assert.equal(exportedCopy(`${"- a rule\n".repeat(19)}${exportedText()}`, "logbook"), null, "notice at line 20");
  // Another board, no readable board, no board.
  assert.equal(exportedCopy(exportedText("pantry"), "logbook"), null);
  assert.equal(exportedCopy(exportedText().replace("Exported from the `logbook` board's", "Exported from a board's"), "logbook"), null);
  assert.equal(exportedCopy(exportedText(), null), null);
  assert.equal(exportedCopy(exportedText(), ""), null);
  assert.equal(exportedCopy(null, "logbook"), null);
  assert.equal(exportedCopy("", "logbook"), null);
});

test("a core that is exported is recognised as itself, whatever is in it", () => {
  const rule = "## A rule\n\n*rule #3 · v1 · tier: must*\n\n";
  for (const [what, core] of Object.entries({
    "as served": SERVED_CORE,
    "blank lines at the end": `${SERVED_CORE}\n\n \n`,
    "no newline at the end": SERVED_CORE.trimEnd(),
    "Windows line endings and blanks at a line's end": `${SERVED_CORE}\n${rule}One.  \r\nTwo.\t\r\n`,
    "a Gate line": `${SERVED_CORE}\n${rule}Gate: log-first, closing-check\n`,
    "the export's own heading and a line above it": `${SERVED_CORE}\n${rule}---\n\n# The rest of this harness\n\nMore.\n`,
    "a notice, code and a comment": `${SERVED_CORE}\n${rule}${SNAPSHOT_MARK}\n\n\`\`\`\n@AGENTS.md\n\`\`\`\n<!-- a note -->\n`,
    "past its budget": `${SERVED_CORE}\n${rule}${"word ".repeat(3_000)}\n`,
  })) {
    const files = planExport({ board: "logbook", date: "2026-12-06", core: { markdown: core, headers: {} }, stages: {} }).files;
    for (const path of ["CLAUDE.md", "AGENTS.md"]) {
      const { text } = files.find((f) => f.path === path);
      assert.ok(text.startsWith(exportedTop({ board: "logbook", date: "2026-12-06", core })), what);
      assert.equal(holdsCore(text, "logbook", core), true, what);
      assert.equal(holdsCore(text, "logbook", `${core.trimEnd()}\n\nOne more line.\n`), false, what);
      assert.equal(holdsCore(text, "logbook", core.replace("Flight Deck writes it.", "")), false, what);
    }
  }
});

test("holdsCore: the whole text counts, from the first line to the heading after the core", () => {
  const text = exportedText();
  assert.equal(holdsCore(text, "logbook", SERVED_CORE), true);
  assert.equal(holdsCore(`${text}\n# Ours\n\n- Our own notes.\n`, "logbook", SERVED_CORE), true, "what follows the core is the team's");
  assert.equal(holdsCore(exportedText("logbook", "2025-01-01"), "logbook", SERVED_CORE), true, "an old date over the same core");
  for (const [what, edited] of Object.entries({
    "a word changed": text.replace("writes it", "may write it"),
    "a line taken out": text.replace("The always-on rules.\n", ""),
    "a line put in": text.replace("The always-on rules.\n", "The always-on rules.\n- Not here.\n"),
    "a line put in after the core": text.replace("Flight Deck writes it.\n", "Flight Deck writes it.\nMostly.\n"),
    "a comment opened on the first line": text.replace(text.split("\n")[0], (line) => `${line} <!--`),
    "another ending to the notice": text.replace("It will not update itself", "It updates itself"),
  })) {
    assert.notEqual(edited, text, what);
    assert.equal(holdsCore(edited, "logbook", SERVED_CORE), false, what);
  }
  // No core to compare with settles nothing in the file's favour.
  for (const core of [null, undefined, ""]) assert.equal(holdsCore(text, "logbook", core), false);
  assert.equal(holdsCore(text, "pantry", SERVED_CORE), false);
});

test("mayLeaveOutAgentFiles: any sign that CLAUDE.md may not be read is doubt", () => {
  for (const none of [null, undefined, "{}", '{"model":"x"}', '{"claudeMdExcludes":[]}', '{"claudeMdExcludes":null}', '{"note":"about \\"claudeMdExcludes\\": it is not set"}'])
    assert.equal(mayLeaveOutAgentFiles(none), false, String(none));
  for (const some of ['{ "claudeMdExcludes" : [ "**/other/CLAUDE.md" ] }', '{"claudeMd\\u0045xcludes":["x"]}', '{"claudeMdExcludes":"x"}', '{"pluginConfigs":{"cc-plugin-agents-md@builtin":{"options":{"instructionFiles":"managed-only"}}}}', '{"env":{"CLAUDE_CODE_DISABLE_CLAUDE_MDS":"1"}}', "", "{ // a comment"])
    assert.equal(mayLeaveOutAgentFiles(some), true, some);
});

test("mayLeaveOutAgentFiles: a deny rule that could cover a Read of the file is doubt, and no other rule is", () => {
  const paths = ["/Users/sam/app/CLAUDE.md", "/Users/sam/app/AGENTS.md"];
  const says = (permissions, at = paths) => mayLeaveOutAgentFiles(JSON.stringify({ permissions }), at);
  // Claude Code 2.1.358 left CLAUDE.md out under each of these.
  for (const rule of ["Read", "Read(*)", "*", "R*", "Read(./CLAUDE.md)", "Read(CLAUDE.md)", "Read(claude.md)", "Read(/CLAUDE.md)", "Read(**/*.md)", "Read(C?AUDE.md)", "Read(CLAUDE*)", "Read(CLAUDE.m[d])", "Read(\\CLAUDE.md)", "Read(//**)", "Read(//Users/sam/app/**)", "Read(//**/app)"])
    assert.equal(says({ deny: ["Bash(rm *)", rule] }), true, rule);
  // It loaded the file under each of these.
  for (const rule of ["Read(./.env)", "Read(secrets/**)", "Read(docs/*.md)", "Read(!CLAUDE.md)", "Edit(./CLAUDE.md)", "Grep(CLAUDE.md)", "read(./CLAUDE.md)", "Bash(cat CLAUDE.md)", "Read(//Users/kim/app/**)"])
    assert.equal(says({ deny: [rule] }), false, rule);
  assert.equal(says({ allow: ["Read"], ask: ["Read(./CLAUDE.md)"] }), false, "only a deny rule keeps it out");
  // The file an import leads to counts, and so does the real path of a link.
  assert.equal(says({ deny: ["Read(./AGENTS.md)"] }), true);
  assert.equal(says({ deny: ["Read(./AGENTS.md)"] }, paths.slice(0, 1)), false);
  assert.equal(says({ deny: ["Read(rules/**)"] }, [...paths, "/Users/sam/rules/ours.md"]), true);
  assert.equal(says({ deny: ["Read(//c/Users/sam/**)"] }, ["C:\\Users\\sam\\app/CLAUDE.md"]), true, "a Windows drive");
  // What isn't a list of rules says nothing, and a rule full of stars is no wait.
  for (const deny of [undefined, null, 7, {}, [null, 7, {}, "", "("]]) assert.equal(says({ deny }), false, JSON.stringify(deny));
  const t0 = Date.now();
  assert.equal(says({ deny: [`Read(${"*a".repeat(2_000)})`] }, [`/w/${"a".repeat(250)}/CLAUDE.md`]), false);
  assert.ok(Date.now() - t0 < 1_000);
});

test("importsAgentsFile: a real `@AGENTS.md` line only; fences, inline code, comments and anything doubtful don't count", () => {
  const yes = ["@AGENTS.md", "@./AGENTS.md", "# Ours\n\n@AGENTS.md\n", "  @AGENTS.md  ", "@AGENTS.md\r\n", "```\ncode\n```\n\n@AGENTS.md\n", "<!-- note -->\n@AGENTS.md\n", "<!--\nold\n-->\n@AGENTS.md\n", "# Ours\n@AGENTS.md\n", "@docs/a.md\n@AGENTS.md\n", "Our rules.\n\n@AGENTS.md\nMore.\n", "<details>\n\n@AGENTS.md\n"];
  for (const t of yes) assert.equal(importsAgentsFile(t), true, JSON.stringify(t));
  const no = [
    null,
    "",
    "# Ours\n",
    "See @AGENTS.md for more.\n",
    "```\n@AGENTS.md\n```\n",
    "```md\n@AGENTS.md\n```\n",
    "~~~\n@AGENTS.md\n~~~\n",
    "````\n```\n@AGENTS.md\n````\n",
    "```\nnever closed\n\n@AGENTS.md\n",
    "`@AGENTS.md`\n",
    "<!-- @AGENTS.md -->\n",
    "<!--\n@AGENTS.md\n-->\n",
    "text <!-- start\n@AGENTS.md\nend -->\n",
    "<!-- never closed\n\n@AGENTS.md\n",
    "    @AGENTS.md\n",
    "\t@AGENTS.md\n",
    "@docs/AGENTS.md\n",
    "@AGENTS.md.bak\n",
    "@agents.md\n",
    // What began on the lines above may hold it: a code span, an HTML block, a paragraph.
    "`one\n@AGENTS.md\ntwo`\n",
    "<details>\n@AGENTS.md\n</details>\n",
    "<details>\n# Ours\n@AGENTS.md\n",
    "<!-- note --> `one\n@AGENTS.md\ntwo`\n",
    "@docs/`a\n@AGENTS.md\nb`\n",
    "<pre>\n\n@AGENTS.md\n</pre>\n",
  ];
  for (const t of no) assert.equal(importsAgentsFile(t), false, JSON.stringify(t));
});

test("exportedAgentFile: a copy in CLAUDE.md, or in AGENTS.md when CLAUDE.md really imports it, and whether it is this core; else null", () => {
  const hit = (name, same = true) => ({ name, board: "logbook", date: "2026-12-06", same });
  const find = (files, board = "logbook", core = SERVED_CORE) => exportedAgentFile(files, board, core);
  const exp = exportedText();
  assert.deepEqual(find({ "CLAUDE.md": exp, "AGENTS.md": exp }), hit("CLAUDE.md"));
  assert.deepEqual(find({ "CLAUDE.md": exp, "AGENTS.md": null }), hit("CLAUDE.md"));
  assert.deepEqual(find({ "CLAUDE.md": "# Ours\n\n@AGENTS.md\n", "AGENTS.md": exp }), hit("AGENTS.md"));
  // Another core than the one at hand, or none at hand: a copy, but not the same.
  for (const core of [`${SERVED_CORE}\nMore.\n`, null, ""]) {
    assert.deepEqual(find({ "CLAUDE.md": exp }, "logbook", core), hit("CLAUDE.md", false));
    assert.deepEqual(find({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": exp }, "logbook", core), hit("AGENTS.md", false));
  }
  // A CLAUDE.md that holds the copy settles it: AGENTS.md is not looked at instead.
  assert.deepEqual(find({ "CLAUDE.md": `${exp.replace("writes it", "reads it")}\n@AGENTS.md\n`, "AGENTS.md": exp }), hit("CLAUDE.md", false));
  // An AGENTS.md no CLAUDE.md imports.
  assert.equal(find({ "CLAUDE.md": "# Our rules\n", "AGENTS.md": exp }), null);
  assert.equal(find({ "CLAUDE.md": null, "AGENTS.md": exp }), null);
  assert.equal(find({ "CLAUDE.md": "```\n@AGENTS.md\n```\n", "AGENTS.md": exp }), null);
  assert.equal(find({ "CLAUDE.md": "<!--\n@AGENTS.md\n-->\n", "AGENTS.md": exp }), null);
  // A pointer, reached directly or through the import.
  assert.equal(find({ "CLAUDE.md": pointerText() }), null);
  assert.equal(find({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": pointerText() }), null);
  // Another board, no board.
  assert.equal(find({ "CLAUDE.md": exportedText("pantry") }), null);
  assert.equal(find({ "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": exportedText("pantry") }), null);
  assert.equal(find({ "CLAUDE.md": exp }, null), null);
  assert.equal(exportedAgentFile({}, "logbook", SERVED_CORE), null);
  assert.equal(exportedAgentFile(), null);
  assert.ok(isSnapshot(exp));
  assert.ok(!isSnapshot(null));
});

test("coreInSession: the core is left out only when every check agrees; one doubt of any kind prints it, and says why", () => {
  const text = exportedText();
  const file = (t = text, more = {}) => ({ text: t, size: t.length, link: false, ...more });
  const at = { project: "/w/repo", cwd: "/w/repo", projectTop: "/w/repo", cwdTop: "/w/repo", main: null, lost: false };
  const keptBy = (folder) => `/home/sam/.claude/projects/${folder}/5e551011-0000-4000-8000-000000000001.jsonl`;
  // The hook's input: the shell in the project, and the transcript in the project's own folder, unless a row says otherwise.
  const facts = ({ input, ...more } = {}) => ({
    board: "logbook",
    core: SERVED_CORE,
    files: { "CLAUDE.md": file(), "AGENTS.md": null },
    input: input === null ? null : { cwd: "/w/repo", transcript_path: keptBy(projectDirName((more.folders ?? at).project)), ...input },
    folders: at,
    settings: [undefined, "{}"],
    env: {},
    ...more,
  });
  const folders = (more) => ({ folders: { ...at, ...more } });
  const imported = (claude = {}, agents = {}) => ({ "CLAUDE.md": file("@AGENTS.md\n", claude), "AGENTS.md": file(text, agents) });
  const copy = (name, same) => ({ name, board: "logbook", date: "2026-12-06", same });

  for (const [what, more, name = "CLAUDE.md"] of [
    ["one checkout, the current export", {}],
    ["in a folder below", folders({ cwd: "/w/repo/src" })],
    ["its transcript, by name", { input: { transcript_path: keptBy("-w-repo") } }],
    ["a path with dots, spaces and an accent", { ...folders({ project: "/w/.config/my app_1.2/caf\u00e9", cwd: "/w/.config/my app_1.2/caf\u00e9", projectTop: null, cwdTop: null }), input: { transcript_path: keptBy("-w--config-my-app-1-2-caf-") } }],
    ["a long path", folders({ project: `/w/${"a".repeat(300)}`, cwd: `/w/${"a".repeat(300)}`, projectTop: null, cwdTop: null })],
    ["a rule against reading other files", { settings: ['{"permissions":{"deny":["Read(./.env)","Read(secrets/**)"]}}'] }],
    ["in no repo at all", folders({ projectTop: null, cwdTop: null })],
    ["a CLAUDE.md that is a link", { files: { "CLAUDE.md": file(text, { link: true }) } }],
    ["an import", { files: imported() }, "AGENTS.md"],
    ["an import of a link", { files: imported({}, { link: true }) }, "AGENTS.md"],
    ["a file of just the size that is read", { files: { "CLAUDE.md": file(text, { size: AGENT_FILE_MAX }) } }],
    ["Windows paths", folders({ project: "C:\\w\\repo", cwd: "C:\\w\\repo\\src", projectTop: "C:\\w\\repo", cwdTop: "C:\\w\\repo" })],
    ["a transcript's Windows path", { ...folders({ project: "C:\\w\\repo", cwd: "C:\\w\\repo", projectTop: null, cwdTop: null }), input: { transcript_path: "C:\\Users\\sam\\.claude\\projects\\C--w-repo\\5e55.jsonl" } }],
  ])
    assert.deepEqual(coreInSession(facts(more)), { sure: true, because: "the same text", copy: copy(name, true) }, what);

  for (const [what, more, because] of [
    ["no copy", { files: { "CLAUDE.md": file("# Ours\n") } }, /no copy/],
    ["no files", { files: {} }, /no copy/],
    ["a run by hand", { input: null }, /not a session's start/],
    ["no folder", folders({ cwd: null }), /folder isn't known/],
    ["another checkout, inside this one", folders({ cwd: "/w/repo/.claude/worktrees/a", cwdTop: "/w/repo/.claude/worktrees/a" }), /another checkout/],
    ["another checkout, beside this one", folders({ cwd: "/w/other", cwdTop: "/w/other" }), /another checkout/],
    ["the same checkout, another folder", folders({ project: "/w/repo/app", cwd: "/w/repo/api" }), /another checkout, or out of/],
    ["a folder whose name begins the same", folders({ projectTop: null, cwdTop: null, cwd: "/w/repo-two" }), /another checkout, or out of/],
    ["above the project", folders({ project: "/w/repo/app" }), /another checkout, or out of/],
    ["a worktree git doesn't know", folders({ cwd: "/w/repo/.claude/worktrees/a" }), /worktree inside/],
    // The shell is back in the project, by a `cd`, and the session is not.
    ["in a worktree inside, by its transcript", { input: { transcript_path: keptBy("-w-repo--claude-worktrees-a") } }, /transcript isn't kept/],
    ["in a checkout beside, by its transcript", { input: { transcript_path: keptBy("-w-other") } }, /transcript isn't kept/],
    ["in a folder below, by its transcript", { input: { transcript_path: keptBy("-w-repo-src") } }, /transcript isn't kept/],
    // Two folders of one name: the transcript can't tell them apart, and `cwd` can.
    ["a folder that shares the project's name", { ...folders({ cwd: "/w-repo", projectTop: null, cwdTop: null }), input: { transcript_path: keptBy("-w-repo") } }, /another checkout, or out of/],
    ...[undefined, null, 7, "", {}, "5e55.jsonl", "projects/-w-repo/5e55.jsonl", "c/projects/-w-repo/5e55.jsonl", "/c/projects/-w-repo", "/c/projects/-w-repo/", "/c/projects/-w-repo/5e55.txt", "/c/sessions/-w-repo/5e55.jsonl", "/c/projects/-w-repo/sub/5e55.jsonl", "/c/projects/-W-repo/5e55.jsonl"].map((path) => [
      `a transcript path that says nothing: ${JSON.stringify(path)}`,
      { input: { transcript_path: path } },
      /transcript isn't kept/,
    ]),
    ["a transcripts' folder named by hand", { env: { CLAUDE_CODE_PROJECT_DIR_NAME: "-w-repo" } }, /environment names/],
    ["a link, from below", { files: { "CLAUDE.md": file(text, { link: true }) }, ...folders({ cwd: "/w/repo/src" }) }, /linked or imported/],
    ["an import, from below", { files: imported(), ...folders({ cwd: "/w/repo/src" }) }, /linked or imported/],
    ["an import in a linked file", { files: imported({ link: true }) }, /import is in a linked file/],
    ["a scratchpad", folders({ project: "/tmp/s/Scratchpad/repo", cwd: "/tmp/s/Scratchpad/repo" }), /isn't loaded/],
    [".artifact-work", folders({ project: "/w/.artifact-work", cwd: "/w/.artifact-work" }), /isn't loaded/],
    ["a scratchpad under another real name", { input: { cwd: "/w/scratchpad/repo" } }, /isn't loaded/],
    ["turned off in the environment", { env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } }, /turned off/],
    ["a lost main checkout", folders({ lost: true }), /local settings/],
    ["a setting", { settings: ["{}", '{"claudeMdExcludes":["x"]}'] }, /a setting/],
    ["a rule against reading CLAUDE.md", { settings: ['{"permissions":{"deny":["Read(./CLAUDE.md)"]}}'] }, /a setting/],
    ["a rule against reading what it imports", { files: imported(), settings: ['{"permissions":{"deny":["Read(./AGENTS.md)"]}}'] }, /a setting/],
    ["a rule against reading what it links to", { files: { "CLAUDE.md": file(text, { link: true, path: "/w/rules/ours.md" }) }, settings: ['{"permissions":{"deny":["Read(//w/rules/**)"]}}'] }, /a setting/],
    ["over the size", { files: { "CLAUDE.md": file(text, { size: AGENT_FILE_MAX + 1 }) } }, /over the size/],
    ["an import in a file over the size", { files: imported({ size: AGENT_FILE_MAX + 1 }) }, /over the size/],
    ["an import of a file over the size", { files: imported({}, { size: AGENT_FILE_MAX + 1 }) }, /over the size/],
    ["a size that isn't known", { files: { "CLAUDE.md": { text, link: false } } }, /over the size/],
  ]) {
    const { sure, because: why, copy: found } = coreInSession(facts(more));
    assert.equal(sure, false, what);
    assert.match(why, because, what);
    assert.equal(found, null, `${what}: nothing is said of a copy that may not be read`);
  }

  // Another text, in a file it does read: there is something to say of that.
  assert.deepEqual(coreInSession(facts({ core: `${SERVED_CORE}\nMore.\n` })), { sure: false, because: "another text", copy: copy("CLAUDE.md", false) });
  // A comment in the core itself: the same text in the file, and yet not what the session gets.
  const noted = `${SERVED_CORE}\n<!-- a note -->\n`;
  const withNote = planExport({ board: "logbook", date: "2026-12-06", core: { markdown: noted, headers: {} }, stages: {} }).files[0].text;
  assert.equal(holdsCore(withNote, "logbook", noted), true);
  const { sure, because, copy: none } = coreInSession(facts({ core: noted, files: { "CLAUDE.md": file(withNote) } }));
  assert.equal(sure, false);
  assert.match(because, /HTML comment/);
  assert.equal(none, null);
  assert.equal(coreInSession().sure, false);
});

test("besideCopy: one line in place of the same core, one line before another, and nothing else touched", () => {
  const out = { print: SERVED_CORE, write: "cache", remove: false };
  const copy = { name: "AGENTS.md", board: "logbook", date: "2026-12-06" };
  const old = { fetchedAt: "2026-12-08T09:00:00.000Z", failure: { kind: "timeout" } };
  assert.equal(besideCopy(out, undefined), out);
  assert.equal(besideCopy(out, { sure: false, because: "a doubt", copy: null }), out);
  for (const o of [null, old]) {
    const same = besideCopy(out, { sure: true, copy }, o);
    assert.deepEqual({ ...same, print: "" }, { ...out, print: "" });
    assert.match(same.print, /^> \*\*Harness core not loaded twice\.\*\* This repo's AGENTS\.md, exported on 2026-12-06, holds the `logbook` board's core exactly as [^\n]+\n$/);
    const other = besideCopy(out, { sure: false, copy }, o).print;
    assert.match(other, /^> \*\*Exported copy differs\.\*\* [^\n]*AGENTS\.md, exported on 2026-12-06, [^\n]+\n\n# Harness core: Logbook\n/);
    assert.ok(other.endsWith(`\n\n${SERVED_CORE}`) && other.length - SERVED_CORE.length < 200, "a short line, then the core whole");
    assert.equal(/cached/.test(same.print) && /cached/.test(other), Boolean(o), "says so when the core is a cached one");
  }
  assert.match(besideCopy(out, { sure: true, copy }, old).print, /cached copy from 2026-12-08 09:00 UTC has it \(stale: /);
  // Nothing to print (an empty harness) stays nothing.
  const none = { print: "", write: null, remove: true };
  assert.equal(besideCopy(none, { sure: true, copy }), none);
});
