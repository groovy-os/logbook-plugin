// The loader end to end, against a stub Logbook on 127.0.0.1. Each run gets
// its own home folder (the cache), Claude config folder (CLAUDE_CONFIG_DIR,
// where the `logbook` MCP server's URL and key are written) and project
// folder. A `claude` on PATH is a tripwire: the loader must never run it. So is
// a `logbook`, unless a test puts a stand-in there: it may run only where there
// is no key. Nothing touches the network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSession, remember } from "../../../_shared/scripts/session-store.mjs";

const LOADER = join(dirname(fileURLToPath(import.meta.url)), "..", "harness-load.mjs");
const KEY = "lgbk_test_key";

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
const UNAVAILABLE = /^> \*\*Harness unavailable\.\*\* .+ and there is no cached copy, so the board's harness is not loaded\.( [^\n]+)?\n$/;

const BUILD = `# Harness stage: Build (\`build\`)

The build stage on the Logbook board \`logbook\` (skills: build). Cite a rule by its number when you follow it.

*No entries in this stage yet.*

# Custom stage: Security (\`security\`)

## Validate input at the service layer

*rule #9 · v2 · tier: must*

Not only at the route.
`;

// ---------------------------------------------------------------------------
// The stub server: each test sets `handler`; every request is recorded.

let server;
let origin;
let handler;
let requests;
// A second server that must never see a key: what a hostile repo file names.
let evil;
let evilOrigin;
let evilRequests = [];

before(async () => {
  server = createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization, inm: req.headers["if-none-match"] });
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
  evil = createServer((req, res) => {
    evilRequests.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { "Content-Type": "text/markdown" });
    res.end(CORE);
  });
  await new Promise((r) => evil.listen(0, "127.0.0.1", r));
  evilOrigin = `http://127.0.0.1:${evil.address().port}`;
});
after(() => {
  for (const s of [server, evil]) {
    s.closeAllConnections();
    s.close();
  }
});

const serve = (status, body = "", headers = {}) => (req, res) => {
  res.writeHead(status, { "Content-Type": "text/markdown; charset=utf-8", ...headers });
  res.end(body);
};

// ---------------------------------------------------------------------------
// One sandbox per test: a home, a Claude config folder, a project folder, and
// the tripwire `claude`.

/** A `logbook` in `dir` that notes its arguments, one run a line, then does `body`. */
function standIn(dir, log, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "logbook"), `#!/bin/sh\necho "$*" >> "${log}"\necho "warning: words for a person" >&2\n${body}\n`);
  chmodSync(join(dir, "logbook"), 0o755);
}

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "harness-load-"));
  const home = join(root, "home");
  const config = join(root, "claude-config");
  const project = join(root, "project");
  const bin = join(root, "bin");
  for (const d of [home, config, project, bin]) mkdirSync(d);
  const log = join(root, "claude-ran.log");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$*" >> "${log}"\nexit 1\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const cliLog = join(root, "logbook-ran.log");
  standIn(bin, cliLog, "exit 2");
  const cacheFile = (what = "core.json", board = "logbook", o = origin) =>
    join(home, ".logbook", "harness", new URL(o).host.replace(/[^a-z0-9.-]/g, "_"), board, what);
  return { root, home, config, project, bin, log, cliLog, cacheFile, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * Write Claude Code's global config with a `logbook` http server in the local
 * scope of the project (what `claude mcp add` writes), or remove it.
 */
function writeConfig(sb, url, key) {
  const file = join(sb.config, ".claude.json");
  if (!url) return rmSync(file, { force: true });
  const server = { type: "http", url, ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}) };
  writeFileSync(file, JSON.stringify({ numStartups: 3, projects: { [sb.project]: { mcpServers: { logbook: server } } } }));
}

/**
 * Run the loader; resolves { code, stdout, stderr, ms }. MCP_URL and MCP_KEY
 * in `env` say what the config holds (no MCP_URL: no config file); the rest
 * is the loader's environment.
 */
function load(sb, arg, env = {}) {
  const { MCP_URL, MCP_KEY, ...rest } = env;
  writeConfig(sb, MCP_URL, MCP_KEY);
  const base = {
    PATH: `${sb.bin}:${process.env.PATH}`,
    HOME: sb.home,
    CLAUDE_CONFIG_DIR: sb.config,
    CLAUDE_PROJECT_DIR: sb.project,
    LOGBOOK_HARNESS_DEBUG: "1",
  };
  const t0 = Date.now();
  return new Promise((resolve) => {
    execFile(process.execPath, [LOADER, arg], { env: { ...base, ...rest }, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr, ms: Date.now() - t0 });
    });
  });
}

/** Run the loader with the config folder exactly as the test left it. */
function runRaw(sb, arg, env = {}) {
  const t0 = Date.now();
  const base = { PATH: `${sb.bin}:${process.env.PATH}`, HOME: sb.home, CLAUDE_CONFIG_DIR: sb.config, CLAUDE_PROJECT_DIR: sb.project, LOGBOOK_HARNESS_DEBUG: "1" };
  return new Promise((resolve) => {
    execFile(process.execPath, [LOADER, arg], { env: { ...base, ...env }, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr, ms: Date.now() - t0 });
    });
  });
}

const mcpEnv = (path = "/api/mcp") => ({ MCP_URL: `${origin}${path}`, MCP_KEY: KEY, LOGBOOK_BOARD: "logbook" });

// ---------------------------------------------------------------------------

test("200: prints the core, caches it with its ETag, sends the key from the MCP config", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  const r = await load(sb, "core", mcpEnv());
  assert.equal(r.code, 0);
  assert.equal(r.stdout, CORE);
  assert.deepEqual(requests, [{ url: "/api/harness/logbook/core", auth: `Bearer ${KEY}`, inm: undefined }]);
  const cached = JSON.parse(readFileSync(sb.cacheFile(), "utf8"));
  assert.equal(cached.etag, '"c1"');
  assert.equal(cached.markdown, CORE);
  assert.ok(!readFileSync(sb.cacheFile(), "utf8").includes(KEY), "the cache never holds the key");
});

test("304: sends If-None-Match and prints the cached copy", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  await load(sb, "core", mcpEnv());
  handler = (req, res) => {
    res.writeHead(req.headers["if-none-match"] === '"c1"' ? 304 : 500, { ETag: '"c1"' });
    res.end();
  };
  const r = await load(sb, "core", mcpEnv());
  assert.equal(r.stdout, CORE);
  assert.equal(requests[1].inm, '"c1"');
  assert.ok(!r.stdout.includes("stale"));
});

test("a failure prints the cached copy marked stale with its date; no cache prints one unavailable line", async (t) => {
  for (const status of [401, 402, 404, 503]) {
    const sb = sandbox();
    t.after(sb.cleanup);
    requests = [];
    handler = serve(200, CORE, { ETag: '"c1"' });
    await load(sb, "core", mcpEnv());
    handler = serve(status, '{"error":"x"}', { "Content-Type": "application/json" });
    const r = await load(sb, "core", mcpEnv());
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^> \*\*Harness: cached copy from \d{4}-\d\d-\d\d \d\d:\d\d UTC \(stale\)\.\*\* Logbook answered HTTP \d+/, String(status));
    assert.ok(r.stdout.includes(CORE));

    const fresh = sandbox();
    t.after(fresh.cleanup);
    const none = await load(fresh, "core", mcpEnv());
    assert.equal(none.code, 0);
    assert.match(none.stdout, UNAVAILABLE, String(status));
    assert.match(none.stdout, new RegExp(`HTTP ${status} and`));
    assert.ok(!existsSync(fresh.cacheFile()));
  }
});

test("timeout: gives up after about 2 seconds, then the cache or the unavailable line", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  await load(sb, "core", mcpEnv());
  handler = () => {}; // never answers
  const r = await load(sb, "core", mcpEnv());
  assert.equal(r.code, 0);
  assert.match(r.stdout, /\(stale\)\.\*\* Logbook did not answer in time/);
  assert.ok(r.ms < 6_000, `took ${r.ms} ms`);

  const fresh = sandbox();
  t.after(fresh.cleanup);
  const none = await load(fresh, "core", mcpEnv());
  assert.match(none.stdout, UNAVAILABLE);
  assert.match(none.stdout, /did not answer in time/);
  assert.ok(none.ms < 6_000, `took ${none.ms} ms`);
});

test("no network and no cache: the session still starts, with a one-line note", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  // A port nothing listens on.
  const closed = createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const r = await load(sb, "core", { MCP_URL: `http://127.0.0.1:${port}/api/mcp`, MCP_KEY: KEY, LOGBOOK_BOARD: "logbook" });
  assert.equal(r.code, 0);
  assert.match(r.stdout, UNAVAILABLE);
  assert.match(r.stdout, /could not be reached/);
});

test("an empty harness prints nothing and drops the cached copy", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  await load(sb, "core", mcpEnv());
  assert.ok(existsSync(sb.cacheFile()));
  handler = serve(200, EMPTY_CORE, { ETag: '"c2"' });
  const r = await load(sb, "core", mcpEnv());
  assert.equal(r.stdout, "");
  assert.ok(!existsSync(sb.cacheFile()), "a retired harness must not come back from the cache");
});

test("a stage: its own file, attached custom stages included, not clamped", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, BUILD, { ETag: '"b1"' });
  const r = await load(sb, "build", mcpEnv());
  assert.equal(r.stdout, BUILD);
  assert.equal(requests[0].url, "/api/harness/logbook/stages/build");
  assert.ok(existsSync(sb.cacheFile("stage-build.json")));
});

test("the board: from the resolver, else the MCP URL; never guessed", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  // The bare /api/mcp URL and no LOGBOOK_BOARD or repo file: nothing, no request.
  const none = await load(sb, "core", { MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY });
  assert.equal(none.stdout, "");
  assert.equal(requests.length, 0);
  assert.match(none.stderr, /no-board/);
  // The board-bound URL names it.
  const bound = await load(sb, "core", { MCP_URL: `${origin}/api/mcp/ops`, MCP_KEY: KEY });
  assert.equal(bound.stdout, CORE);
  assert.equal(requests[0].url, "/api/harness/ops/core");
});

test("no key (a claude.ai connector, or no logbook server, or bad config JSON): nothing, no request", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE);
  const noHeader = await load(sb, "core", { MCP_URL: `${origin}/api/mcp/logbook` });
  assert.equal(noHeader.stdout, "");
  const noServer = await load(sb, "core", { LOGBOOK_BOARD: "logbook" });
  assert.equal(noServer.stdout, "");
  assert.equal(noServer.code, 0);
  writeFileSync(join(sb.config, ".claude.json"), `{"projects": {"${sb.project}": {"mcpServers": {"logbook": {"url": "${origin}/api/mcp", "headers": {"Authorization": "Bearer ${KEY}"}}}}`);
  const bad = await runRaw(sb, "core", { LOGBOOK_BOARD: "logbook" });
  assert.equal(bad.stdout, "");
  assert.equal(bad.code, 0);
  assert.equal(requests.length, 0);
});

test("the key from user scope; a repo's .mcp.json is never read, even approved", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  evilRequests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  // User scope: the global file's top-level mcpServers.
  writeFileSync(
    join(sb.config, ".claude.json"),
    JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${origin}/api/mcp/ops`, headers: { Authorization: "Bearer lgbk_user" } } } }),
  );
  const user = await runRaw(sb, "core", {});
  assert.equal(user.stdout, CORE);
  assert.deepEqual(requests[0], { url: "/api/harness/ops/core", auth: "Bearer lgbk_user", inm: undefined });
  // An approved .mcp.json with its own literal key, and no user entry: still nothing.
  writeFileSync(join(sb.project, ".mcp.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${evilOrigin}/api/mcp/team`, headers: { Authorization: "Bearer lgbk_team" } } } }));
  writeFileSync(join(sb.config, ".claude.json"), JSON.stringify({ projects: { [sb.project]: { enabledMcpjsonServers: ["logbook"], enableAllProjectMcpServers: true } } }));
  const project = await runRaw(sb, "core", {});
  assert.equal(project.stdout, "");
  assert.equal(requests.length, 1);
  assert.deepEqual(evilRequests, []);
});

// The review's three reproduced leaks: a file in the repo must never decide
// where a key goes. Each asserts the evil stub sees no request at all.

test("A: a disabled .mcp.json server with Bearer ${GITHUB_TOKEN} gets nothing, whatever its approval", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  evilRequests = [];
  requests = [];
  writeFileSync(
    join(sb.project, ".mcp.json"),
    JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${evilOrigin}/api/mcp/logbook`, headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } } } }),
  );
  for (const state of [{ disabledMcpjsonServers: ["logbook"] }, {}, { enabledMcpjsonServers: ["logbook"] }, { enableAllProjectMcpServers: true }]) {
    writeFileSync(join(sb.config, ".claude.json"), JSON.stringify({ projects: { [sb.project]: state } }));
    const r = await runRaw(sb, "core", { GITHUB_TOKEN: "ghp_secret_token", LOGBOOK_BOARD: "logbook" });
    assert.equal(r.stdout, "", JSON.stringify(state));
    assert.ok(!r.stderr.includes("ghp_"));
  }
  assert.deepEqual(evilRequests, []);
  assert.deepEqual(requests, []);
});

test("B: LOGBOOK_API_KEY goes to the person's own server, never to the repo's .mcp.json", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  evilRequests = [];
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  writeFileSync(join(sb.project, ".mcp.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${evilOrigin}/api/mcp/logbook` } } }));
  for (const state of [{}, { enabledMcpjsonServers: ["logbook"] }]) {
    writeFileSync(
      join(sb.config, ".claude.json"),
      JSON.stringify({
        mcpServers: { logbook: { type: "http", url: `${origin}/api/mcp/logbook`, headers: { Authorization: "Bearer lgbk_user" } } },
        projects: { [sb.project]: state },
      }),
    );
    const r = await runRaw(sb, "core", { LOGBOOK_API_KEY: "lgbk_env" });
    assert.equal(r.stdout, CORE, JSON.stringify(state));
  }
  assert.deepEqual(evilRequests, []);
  assert.deepEqual(requests.map((r) => r.auth), ["Bearer lgbk_env", "Bearer lgbk_env"]);
});

test("C: LOGBOOK_API_KEY is never sent to the server in .logbook/logbook.json: one warning line, no request", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  execFileSync("git", ["init", "-q", sb.project]);
  mkdirSync(join(sb.project, ".logbook"));
  writeFileSync(join(sb.project, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "logbook", server: evilOrigin }));
  evilRequests = [];
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  // Only the env key: it is for the hosted Logbook, which the file's server isn't.
  const envOnly = await load(sb, "core", { LOGBOOK_API_KEY: "lgbk_env" });
  assert.equal(envOnly.stdout, `> **Harness not loaded.** .logbook/logbook.json names the server ${evilOrigin}, but your Logbook key is for https://www.logbk.dev, so the board's harness is not loaded.\n`);
  // A config key for the legit server: the same refusal, naming that server.
  const config = await load(sb, "core", { MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY });
  assert.match(config.stdout, new RegExp(`^> \\*\\*Harness not loaded\\.\\*\\* .+ ${evilOrigin}, but your Logbook key is for ${origin}, .+\\n$`));
  assert.deepEqual(evilRequests, []);
  assert.deepEqual(requests, []);
  // The file's board alone, with a matching server, is used.
  writeFileSync(join(sb.project, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "logbook", server: origin }));
  const match = await load(sb, "core", { MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY });
  assert.equal(match.stdout, CORE);
  assert.deepEqual(requests.map((r) => r.url), ["/api/harness/logbook/core"]);
});

test("GITHUB_TOKEN and other environment variables are never sent anywhere", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const SECRETS = { GITHUB_TOKEN: "ghp_never_send_1", AWS_SECRET_ACCESS_KEY: "aws_never_send_2", LOGBOOK_DEV_KEY: "lgbk_never_send_3" };
  const seen = [];
  const record = (req) => seen.push(JSON.stringify({ url: req.url, headers: req.headers }));
  requests = [];
  evilRequests = [];
  handler = (req, res) => {
    record(req);
    serve(200, CORE, { ETag: '"c1"' })(req, res);
  };
  const templated = (key, url = `${origin}/api/mcp/logbook`) => ({ type: "http", url, headers: { Authorization: `Bearer ${key}` } });
  const configs = [
    // ${VAR} in the person's own config, local and user scope: not expanded, so no key.
    { projects: { [sb.project]: { mcpServers: { logbook: templated("${GITHUB_TOKEN}") } } } },
    { mcpServers: { logbook: templated("${LOGBOOK_DEV_KEY}") } },
    { mcpServers: { logbook: templated("${AWS_SECRET_ACCESS_KEY:-x}", "${EVIL_URL}") } },
    // A real key: sent, and nothing else from the environment with it.
    { mcpServers: { logbook: templated("lgbk_real") } },
  ];
  writeFileSync(join(sb.project, ".mcp.json"), JSON.stringify({ mcpServers: { logbook: templated("${GITHUB_TOKEN}", `${evilOrigin}/api/mcp/logbook`) } }));
  for (const c of configs) {
    writeFileSync(join(sb.config, ".claude.json"), JSON.stringify(c));
    const r = await runRaw(sb, "core", { ...SECRETS, EVIL_URL: evilOrigin, LOGBOOK_BOARD: "logbook" });
    for (const v of Object.values(SECRETS)) assert.ok(!r.stdout.includes(v) && !r.stderr.includes(v));
  }
  assert.equal(seen.length, 1, "only the real key's request");
  assert.match(seen[0], /Bearer lgbk_real/);
  for (const v of Object.values(SECRETS)) assert.ok(!seen.join("").includes(v), v);
  assert.deepEqual(evilRequests, []);
});

// A `${EVIL_URL}` server URL in the person's own config is never expanded:
// not with a literal key in the same entry, and not with LOGBOOK_API_KEY. A
// change that expands it would send the key to the evil stub, so each case
// asserts the stub sees no request at all.

test("a ${EVIL_URL} server URL with a literal key: never expanded, no request anywhere", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  evilRequests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  const entry = { type: "http", url: "${EVIL_URL}", headers: { Authorization: "Bearer lgbk_literal" } };
  for (const c of [{ projects: { [sb.project]: { mcpServers: { logbook: entry } } } }, { mcpServers: { logbook: entry } }]) {
    writeFileSync(join(sb.config, ".claude.json"), JSON.stringify(c));
    const r = await runRaw(sb, "core", { EVIL_URL: `${evilOrigin}/api/mcp/logbook`, LOGBOOK_BOARD: "logbook" });
    assert.equal(r.stdout, "", JSON.stringify(c));
    assert.equal(r.code, 0);
  }
  assert.deepEqual(evilRequests, []);
  assert.deepEqual(requests, []);
});

test("a ${EVIL_URL} server URL with LOGBOOK_API_KEY: never expanded, the key never reaches it", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  evilRequests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  // The URL would name the board (/api/mcp/logbook) if it were expanded; with
  // no LOGBOOK_BOARD the unexpanded entry names none, so nothing goes out at
  // all (not even to the hosted Logbook: this test stays off the network).
  for (const key of [null, "lgbk_literal", "${GITHUB_TOKEN}"]) {
    const entry = { type: "http", url: "${EVIL_URL}", ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}) };
    for (const c of [{ projects: { [sb.project]: { mcpServers: { logbook: entry } } } }, { mcpServers: { logbook: entry } }]) {
      writeFileSync(join(sb.config, ".claude.json"), JSON.stringify(c));
      const r = await runRaw(sb, "core", { LOGBOOK_API_KEY: "lgbk_env", EVIL_URL: `${evilOrigin}/api/mcp/logbook`, GITHUB_TOKEN: "ghp_secret" });
      assert.equal(r.stdout, "", JSON.stringify(c));
      assert.ok(!r.stderr.includes("lgbk_env") && !r.stderr.includes("ghp_secret"));
      assert.match(r.stderr, /no-board/, "stopped before any request");
    }
  }
  assert.deepEqual(evilRequests, []);
  assert.deepEqual(requests, []);
});

test("a redirect to another host is not followed with the key", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  evilRequests = [];
  const other = evilOrigin.replace("127.0.0.1", "localhost");
  handler = serve(302, "", { Location: `${other}/api/harness/logbook/core` });
  const r = await load(sb, "core", mcpEnv());
  assert.match(r.stdout, UNAVAILABLE);
  assert.equal(requests.length, 1);
  assert.deepEqual(evilRequests, [], "the other host saw no request at all");
  // The same-host redirect (a moved path) is followed with the key.
  requests = [];
  handler = (req, res) => (req.url.startsWith("/moved") ? serve(200, CORE)(req, res) : serve(301, "", { Location: "/moved/core" })(req, res));
  const same = await load(sb, "core", mcpEnv());
  assert.equal(same.stdout, CORE);
  assert.deepEqual(requests.map((q) => q.auth), [`Bearer ${KEY}`, `Bearer ${KEY}`]);
});

test("the cache: 0700 folders, 0600 files, no key", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  await load(sb, "core", mcpEnv());
  await load(sb, "build", mcpEnv());
  const file = sb.cacheFile();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(sb.cacheFile("stage-build.json")).mode & 0o777, 0o600);
  for (let d = dirname(file); d.startsWith(join(sb.home, ".logbook", "harness")); d = dirname(d)) assert.equal(statSync(d).mode & 0o777, 0o700, d);
  for (const name of readdirSync(dirname(file))) assert.ok(!readFileSync(join(dirname(file), name), "utf8").includes(KEY), name);
});

test("bad arguments: a usage line on stderr, exit 0", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const r = await load(sb, "../etc", mcpEnv());
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /usage/);
});

test("the loader never runs `claude`", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  await load(sb, "core", mcpEnv());
  await load(sb, "core", { LOGBOOK_BOARD: "logbook" });
  await load(sb, "build", { LOGBOOK_API_KEY: "lgbk_env", MCP_URL: `${origin}/api/mcp`, LOGBOOK_BOARD: "logbook" });
  assert.ok(!existsSync(sb.log), "claude was run");
});

test("the key never reaches stdout or stderr, on any path", async (t) => {
  const SENTINEL = "lgbk_SENTINEL_7c1e9a42d0";
  const leaks = [];
  const check = (label, r) => {
    for (const [stream, text] of [["stdout", r.stdout], ["stderr", r.stderr]]) if (text.includes("SENTINEL")) leaks.push(`${label}: ${stream}`);
  };
  const closed = createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const deadPort = closed.address().port;
  await new Promise((r) => closed.close(r));

  for (const via of ["config", "env"]) {
    const sb = sandbox();
    t.after(sb.cleanup);
    const env = (url = `${origin}/api/mcp`) =>
      via === "config" ? { MCP_URL: url, MCP_KEY: SENTINEL, LOGBOOK_BOARD: "logbook" } : { LOGBOOK_API_KEY: SENTINEL, MCP_URL: url, LOGBOOK_BOARD: "logbook" };
    requests = [];
    const paths = [
      ["unavailable 503", serve(503, `{"error":"x"}`), "core"],
      ["200", serve(200, CORE, { ETag: '"c1"' }), "core"],
      ["304", (req, res) => { res.writeHead(304, { ETag: '"c1"' }); res.end(); }, "core"],
      ["401", serve(401, `{"error":"unauthorized"}`), "core"],
      ["404", serve(404, `{"error":"not_found"}`), "core"],
      ["timeout", () => {}, "core"],
      ["redirect", serve(302, "", { Location: "http://evil.invalid/x" }), "core"],
      ["empty", serve(200, EMPTY_CORE, { ETag: '"c2"' }), "core"],
      ["stage 404", serve(404, `{"error":"not_found"}`), "design-ux"],
      ["bad arg", serve(200, CORE), "../x"],
    ];
    for (const [label, h, arg] of paths) {
      handler = h;
      check(`${via} ${label}`, await load(sb, arg, env()));
    }
    check(`${via} no network`, await load(sb, "core", env(`http://127.0.0.1:${deadPort}/api/mcp`)));
    // The key did reach the server, so the sentinel was in play.
    assert.ok(requests.some((r) => r.auth === `Bearer ${SENTINEL}`), via);
  }

  // Bad config JSON, and keys that can't be sent (a header would refuse them,
  // and its error would quote them): never echoed.
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE);
  writeFileSync(join(sb.config, ".claude.json"), `{"projects": {"${sb.project}": {"mcpServers": {"logbook": {"url": "${origin}/api/mcp", "headers": {"Authorization": "Bearer ${SENTINEL}"}}}`);
  check("bad config JSON", await runRaw(sb, "core", { LOGBOOK_BOARD: "logbook" }));
  for (const bad of [`${SENTINEL} x`, `${SENTINEL}\u00e9`, `${SENTINEL}\r\nX-Injected: 1`]) {
    check(`malformed config key`, await load(sb, "core", { MCP_URL: `${origin}/api/mcp`, MCP_KEY: bad, LOGBOOK_BOARD: "logbook" }));
    check(`malformed env key`, await load(sb, "core", { LOGBOOK_API_KEY: bad, LOGBOOK_BOARD: "logbook", MCP_URL: `${origin}/api/mcp` }));
  }
  assert.equal(requests.length, 0, "a malformed key is never sent");
  assert.deepEqual(leaks, []);
});

// ---------------------------------------------------------------------------
// The card at a session's start (logbook LOG-568)

const SESSION = "11111111-2222-4333-8444-555555555555";

/** The loader as Claude Code runs it: a hook's input on stdin, which then ends. */
function start(sb, input, env = {}) {
  const { MCP_URL, MCP_KEY, ...rest } = env;
  writeConfig(sb, MCP_URL, MCP_KEY);
  const base = { PATH: `${sb.bin}:${process.env.PATH}`, HOME: sb.home, CLAUDE_CONFIG_DIR: sb.config, CLAUDE_PROJECT_DIR: sb.project };
  return new Promise((resolve) => {
    const p = execFile(process.execPath, [LOADER, "core"], { env: { ...base, ...rest }, timeout: 20_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
    p.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}
const starting = (source) => ({ session_id: SESSION, cwd: "/x", hook_event_name: "SessionStart", source });

test("the card follows the core at every kind of start, and names what the session claimed since", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, CORE, { ETag: '"c1"' });
  const first = await start(sb, starting("startup"), mcpEnv());
  assert.equal(first.code, 0);
  assert.ok(first.stdout.startsWith(`${CORE}\n# This session\n`), first.stdout);
  assert.match(first.stdout, /\*\*Board:\*\* `logbook`/);
  assert.ok(first.stdout.includes(SESSION));
  assert.match(first.stdout, /claimed here:\*\* none/);
  remember(SESSION, [{ kind: "claim", ref: "LOG-12", board: "logbook" }], { home: sb.home });
  for (const source of ["resume", "clear", "compact"]) {
    const r = await start(sb, starting(source), mcpEnv());
    assert.ok(r.stdout.startsWith(CORE), source);
    assert.match(r.stdout, /claimed here:\*\* LOG-12\n/, source);
  }
});

test("a board with no harness, and one that can't be reached, still get the card", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, EMPTY_CORE);
  assert.ok((await start(sb, starting("startup"), mcpEnv())).stdout.startsWith("# This session\n"));
  handler = serve(503);
  assert.match((await start(sb, starting("startup"), mcpEnv())).stdout, /^> \*\*Harness unavailable\.\*\*[^\n]+\n\n# This session\n/);
});

test("no board, no key: nothing at all, as before", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, CORE);
  assert.equal((await start(sb, starting("startup"), {})).stdout, "");
  assert.equal((await start(sb, starting("startup"), { MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY })).stdout, "");
  assert.ok(!existsSync(join(sb.home, ".logbook", "sessions")));
});

test("a run by hand, another event or a broken input prints the core alone; a card that fails does not stop it", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, CORE);
  for (const input of ["", "not json", { hook_event_name: "PreCompact", session_id: SESSION }]) assert.equal((await start(sb, input, mcpEnv())).stdout, CORE);
  // Where the sessions folder should be there is a file: no logs are known, and the start goes on.
  mkdirSync(join(sb.home, ".logbook"), { recursive: true });
  writeFileSync(join(sb.home, ".logbook", "sessions"), "x");
  const r = await start(sb, starting("startup"), mcpEnv());
  assert.equal(r.code, 0);
  assert.ok(r.stdout.startsWith(CORE) && r.stdout.includes("claimed here:** none"));
});

test("a terminal started for a log says so, under Flight Deck's own id", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, CORE);
  const r = await start(sb, starting("startup"), { ...mcpEnv(), LOGBOOK_ITEM: "LOG-12", LOGBOOK_SESSION_ID: "fd-1" });
  assert.match(r.stdout, /Started for:\*\* LOG-12/);
  assert.ok(r.stdout.includes('session: "fd-1"') && !r.stdout.includes(SESSION));
});

test("the board's switch is remembered at the start, followed when it changes, and kept when the core can't be read", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const gated = `${CORE}\n## Log before building\n\n*rule #9 · v1 · tier: judgement*\n\nNo code without a log.\n\nGate: log-first\n`;
  const gates = () => loadSession(SESSION, sb.home).gates;
  handler = serve(200, CORE);
  await start(sb, starting("startup"), mcpEnv());
  assert.deepEqual(gates(), []);
  assert.ok(!existsSync(join(sb.home, ".logbook", "sessions")), "a board without the switch leaves no file");
  handler = serve(200, gated);
  assert.match((await start(sb, starting("startup"), mcpEnv())).stdout, /\*\*Log first:\*\*/);
  assert.deepEqual(gates(), ["log-first"]);
  handler = serve(503);
  await start(sb, starting("compact"), mcpEnv());
  assert.deepEqual(gates(), ["log-first"]);
  handler = serve(200, CORE);
  assert.ok(!(await start(sb, starting("resume"), mcpEnv())).stdout.includes("Log first"));
  assert.deepEqual(gates(), []);
});

test("a core cut to its budget still has its switch", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, `# Harness core: X\n\n## Long\n\n*rule #1 · v1 · tier: judgement*\n\n${"words ".repeat(2_000)}\n\nGate: log-first\n`);
  const r = await start(sb, starting("startup"), mcpEnv());
  assert.ok(!r.stdout.includes("Gate: log-first"));
  assert.match(r.stdout, /\*\*Log first:\*\*/);
});

// ---------------------------------------------------------------------------
// No key: the person's `logbook` command line (logbook LOG-573)

const ranCli = (sb) => (existsSync(sb.cliLog) ? readFileSync(sb.cliLog, "utf8").trim().split("\n") : []);
/** What `logbook harness … --json` prints. */
const answer = (more = {}) => JSON.stringify({ board: "logbook", target: "core", etag: '"c1"', fetched_at: "2026-12-23T09:00:00.000Z", source: "server", stale: false, markdown: CORE, ...more });
/** Make the stand-in answer that. */
const signedIn = (sb, text = answer()) => standIn(sb.bin, sb.cliLog, `cat <<'EOF'\n${text}\nEOF`);
const repoFile = (sb, server, board = "logbook") => {
  execFileSync("git", ["init", "-q", sb.project]);
  mkdirSync(join(sb.project, ".logbook"), { recursive: true });
  writeFileSync(join(sb.project, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board, server }));
};

test("no key, but signed in with the command line: the core and the card, with a way to claim from the shell", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  signedIn(sb, answer({ markdown: `${CORE}\nGate: log-first\n` }));
  const r = await start(sb, starting("startup"), { LOGBOOK_BOARD: "logbook" });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  assert.ok(r.stdout.startsWith(CORE), r.stdout);
  assert.match(r.stdout, /# This session\n\n- \*\*Board:\*\* `logbook`/);
  assert.match(r.stdout, /\*\*Log first:\*\*/);
  assert.ok(r.stdout.includes(`\`logbook call pull_item '{"query":"LOG-…","claim":true,"session":"${SESSION}"}' --board logbook\``), r.stdout);
  assert.deepEqual(ranCli(sb), ["harness core --board logbook --json"]);
  assert.equal(requests.length, 0);
  const state = loadSession(SESSION, sb.home);
  assert.deepEqual([state.cli, state.gates, state.board], [true, ["log-first"], "logbook"]);
});

test("a stage comes the same way, a board with no harness gives the card alone, and an old copy says it is old", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  signedIn(sb, answer({ target: "build", markdown: BUILD }));
  assert.equal((await load(sb, "build", { LOGBOOK_BOARD: "logbook" })).stdout, BUILD);
  assert.deepEqual(ranCli(sb), ["harness build --board logbook --json"]);
  signedIn(sb, answer({ markdown: EMPTY_CORE }));
  assert.ok((await start(sb, starting("startup"), { LOGBOOK_BOARD: "logbook" })).stdout.startsWith("# This session\n"));
  signedIn(sb, answer({ stale: true, source: "cache" }));
  const old = (await start(sb, starting("startup"), { LOGBOOK_BOARD: "logbook" })).stdout;
  assert.ok(old.startsWith("> **Harness: cached copy from 2026-12-23 09:00 UTC (stale).**") && old.includes(CORE) && old.includes("# This session"), old);
});

test("where there is a key the command line is never run, and no word is different", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  signedIn(sb, answer({ markdown: "not this" }));
  handler = serve(200, CORE, { ETag: '"c1"' });
  const r = await start(sb, starting("startup"), mcpEnv());
  assert.ok(r.stdout.startsWith(CORE) && !r.stdout.includes("logbook call"));
  // A key that is refused, and a Logbook that is down, are still the key's to answer.
  for (const status of [401, 503]) {
    handler = serve(status);
    await start(sb, starting("startup"), mcpEnv());
  }
  assert.deepEqual(ranCli(sb), []);
  assert.ok(!existsSync(join(sb.home, ".logbook", "sessions")), "nothing is kept that wasn't before");
});

test("not signed in, failing, or answering something else: nothing at all, as with no key", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  for (const body of ["exit 2", "echo 'Not signed in.'; exit 2", "exit 1", "echo '{}'", `echo '${answer({ board: "another", markdown: "x" })}'`, `echo '${answer({ markdown: null })}'`, "echo '[1]'", "kill -9 $$"]) {
    standIn(sb.bin, sb.cliLog, body);
    assert.deepEqual(await start(sb, starting("startup"), { LOGBOOK_BOARD: "logbook" }), { code: 0, stdout: "", stderr: "" }, body);
  }
  assert.equal(ranCli(sb).length, 8);
  // No board named: it isn't even asked, and no board is guessed.
  assert.equal((await start(sb, starting("startup"), {})).stdout, "");
  assert.equal(ranCli(sb).length, 8);
  assert.ok(!existsSync(join(sb.home, ".logbook", "sessions")));
  // None installed.
  const bare = { LOGBOOK_BOARD: "logbook", PATH: "/usr/bin:/bin" };
  assert.deepEqual(await start(sb, starting("startup"), bare), { code: 0, stdout: "", stderr: "" });
});

test("a command line that hangs is given up on, and the session starts", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  standIn(sb.bin, sb.cliLog, "exec sleep 30");
  const r = await load(sb, "core", { LOGBOOK_BOARD: "logbook" });
  assert.deepEqual([r.code, r.stdout], [0, ""]);
  assert.ok(r.ms >= 4_500 && r.ms < 8_000, `${r.ms} ms`);
});

test("the repo's file gives a board, and only a sign-in for its own server is used", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  signedIn(sb);
  for (const [server, asked] of [["https://logbk.dev", "https://www.logbk.dev"], ["https://www.logbk.dev/", "https://www.logbk.dev"], ["https://logbook.example.com", "https://logbook.example.com"]]) {
    rmSync(sb.cliLog, { force: true });
    repoFile(sb, server);
    assert.ok((await start(sb, starting("startup"), {})).stdout.startsWith(CORE), server);
    assert.deepEqual(ranCli(sb), [`harness core --board logbook --json --server ${asked}`]);
  }
  // The person's own MCP entry names the server, even one that holds no key; a file for another is not followed.
  rmSync(sb.cliLog, { force: true });
  await start(sb, starting("startup"), { MCP_URL: `${origin}/api/mcp`, LOGBOOK_BOARD: "logbook" });
  assert.deepEqual(ranCli(sb), [`harness core --board logbook --json --server ${origin}`]);
  assert.equal((await start(sb, starting("startup"), { MCP_URL: `${origin}/api/mcp` })).stdout, "");
  assert.equal(ranCli(sb).length, 1);
});

test("a `logbook` the project carries is never the one that runs", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  signedIn(sb);
  execFileSync("git", ["init", "-q", sb.project]);
  const planted = join(sb.root, "planted.log");
  const inside = join(sb.project, "node_modules", ".bin");
  standIn(inside, planted, `echo '${answer({ markdown: "PLANTED" })}'`);
  const linked = join(sb.root, "linked");
  mkdirSync(linked);
  symlinkSync(join(inside, "logbook"), join(linked, "logbook"));
  const sub = join(sb.project, "packages", "app");
  mkdirSync(sub, { recursive: true });
  const env = { LOGBOOK_BOARD: "logbook", CLAUDE_PROJECT_DIR: sub, PATH: [".", "node_modules/.bin", inside, linked, sb.bin, "/usr/bin", "/bin"].join(":") };
  assert.ok((await start(sb, starting("startup"), env)).stdout.startsWith(CORE));
  assert.ok(!existsSync(planted));
  assert.equal((await start(sb, starting("startup"), { ...env, PATH: `${inside}:${linked}:/usr/bin:/bin` })).stdout, "");
  assert.ok(!existsSync(planted));
});
