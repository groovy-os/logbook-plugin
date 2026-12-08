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
  boardFromMcpUrl,
  cachePath,
  clamp,
  conditionalHeader,
  decide,
  exportedAgentFile,
  exportedCoreNote,
  formatDate,
  harnessUrl,
  hostDir,
  isEmptyHarness,
  isSnapshot,
  originOf,
  snapshotInfo,
  parseBoardSh,
  parseCache,
  mcpFromConfig,
  parseGitFile,
  projectDirName,
  serverProjects,
  sessionId,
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

test("sessionId: a UUID or nothing, since it becomes a file name", () => {
  assert.equal(sessionId("D27DCA54-b68f-4a45-9e34-99f326feca1a"), "d27dca54-b68f-4a45-9e34-99f326feca1a");
  for (const bad of [undefined, "", "abc", "../../etc/passwd", "d27dca54-b68f-4a45-9e34-99f326feca1a/..", "d27dca54-b68f-4a45-9e34-99f326feca1a\n"]) assert.equal(sessionId(bad), null);
});

test("parseGitFile: a linked worktree's one-line .git file", () => {
  assert.equal(parseGitFile("gitdir: /work/app/.git/worktrees/wt\n"), "/work/app/.git/worktrees/wt");
  assert.equal(parseGitFile("gitdir: ../app/.git/worktrees/wt"), "../app/.git/worktrees/wt");
  for (const bad of [null, "", "gitdir: \n", "gitdir:/x\n", "x\ngitdir: /x\n", "gitdir: /x\ngitdir: /y\n", "ref: refs/heads/main\n"]) assert.equal(parseGitFile(bad), null);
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

test("exportedAgentFile: only the file the session loads, and only an export of this board", () => {
  const notice = (board = "logbook", date = "2026-12-06") =>
    `${SNAPSHOT_MARK} Exported from the \`${board}\` board's Logbook harness on ${date}. It will not update itself.\n`;
  const exported = (board, date) => `${notice(board, date)}\n# Harness core: Logbook\n\n## Never touch .logbook/logbook.json\n`;
  const hit = (name, board = "logbook", date = "2026-12-06") => ({ name, board, date });

  // CLAUDE.md itself is the export (a link to the exported file reads the same).
  assert.deepEqual(exportedAgentFile({ "CLAUDE.md": exported(), "AGENTS.md": exported() }, "logbook"), hit("CLAUDE.md"));
  assert.deepEqual(exportedAgentFile({ "CLAUDE.md": exported(), "AGENTS.md": null }, "logbook"), hit("CLAUDE.md"));
  // CLAUDE.md imports AGENTS.md, and AGENTS.md is the export.
  for (const line of ["@AGENTS.md", "@./AGENTS.md", "  @AGENTS.md  "]) {
    assert.deepEqual(exportedAgentFile({ "CLAUDE.md": `# Ours\n\n${line}\n`, "AGENTS.md": exported() }, "logbook"), hit("AGENTS.md"), line);
  }
  // Claude Code doesn't read AGENTS.md on its own: an exported AGENTS.md beside a CLAUDE.md
  // that doesn't import it, or with no CLAUDE.md at all, leaves the session without the core.
  assert.equal(exportedAgentFile({ "CLAUDE.md": "# Our rules\n", "AGENTS.md": exported() }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": "# Ours\n\nSee @AGENTS.md for more.\n", "AGENTS.md": exported() }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": null, "AGENTS.md": exported() }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": "# Ours\n\n@AGENTS.md\n", "AGENTS.md": "# Agents\n" }, "logbook"), null);
  // Another board's export, a notice with no readable board, or no board: not this session's core.
  assert.equal(exportedAgentFile({ "CLAUDE.md": exported("groovy-v2") }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": "# Ours\n\n@AGENTS.md\n", "AGENTS.md": exported("groovy-v2") }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": `${SNAPSHOT_MARK} Exported by hand.\n\n# Rules\n` }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": exported() }, null), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": exported() }), null);
  // The board compares as a slug: the notice's case doesn't matter.
  assert.deepEqual(exportedAgentFile({ "CLAUDE.md": exported("Logbook") }, "logbook"), hit("CLAUDE.md"));
  // No files, or nothing that is an export.
  assert.equal(exportedAgentFile({}, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": "# Our rules\n", "AGENTS.md": "# Agents\n" }, "logbook"), null);
  // The notice counts only near the top, at the start of a line: a file that quotes it lower down is the team's own.
  assert.equal(exportedAgentFile({ "CLAUDE.md": `# Our rules\n${"- a rule\n".repeat(20)}${notice()}` }, "logbook"), null);
  assert.equal(exportedAgentFile({ "CLAUDE.md": `See the marker: ${notice()}` }, "logbook"), null);
  assert.ok(isSnapshot(exported()));
  assert.ok(!isSnapshot(null));
});

test("snapshotInfo: the board and the date from the notice, else null", () => {
  assert.deepEqual(snapshotInfo(`${SNAPSHOT_MARK} Exported from the \`pantry\` board's Logbook harness on 2026-11-01. It will…\n`), { board: "pantry", date: "2026-11-01" });
  assert.equal(snapshotInfo(`${SNAPSHOT_MARK} Exported by hand.\n`), null);
  assert.equal(snapshotInfo("# Rules\n"), null);
  assert.equal(snapshotInfo(null), null);
});

test("exportedCoreNote: one line naming the file, the board and the snapshot's date", () => {
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const note = exportedCoreNote({ name, board: "logbook", date: "2026-12-06" });
    assert.equal(note.split("\n").length, 2, "one line");
    assert.ok(note.endsWith("\n"));
    assert.ok(note.includes(name));
    assert.ok(note.includes("`logbook`"));
    assert.ok(note.includes("2026-12-06"), "a stale snapshot shows its date");
    assert.match(note, /^> \*\*Harness core not loaded\.\*\* /);
  }
});
