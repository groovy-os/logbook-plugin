// The loader end to end, against a stub Logbook on 127.0.0.1 and a stand-in
// `claude` on PATH that answers `claude mcp get logbook`. Each run gets its own
// home folder (the cache) and project folder. Nothing touches the network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

before(async () => {
  server = createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization, inm: req.headers["if-none-match"] });
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const serve = (status, body = "", headers = {}) => (req, res) => {
  res.writeHead(status, { "Content-Type": "text/markdown; charset=utf-8", ...headers });
  res.end(body);
};

// ---------------------------------------------------------------------------
// One sandbox per test: a home, a project folder, and the stand-in `claude`.

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "harness-load-"));
  const home = join(root, "home");
  const project = join(root, "project");
  const bin = join(root, "bin");
  for (const d of [home, project, bin]) mkdirSync(d);
  // Prints what `claude mcp get logbook` prints for an http server, from
  // FAKE_MCP_URL and FAKE_MCP_KEY; records each call in FAKE_MCP_LOG.
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
[ -n "$FAKE_MCP_LOG" ] && echo "$*" >> "$FAKE_MCP_LOG"
[ -n "$FAKE_MCP_URL" ] || { echo "No MCP server found with name: logbook" >&2; exit 1; }
echo "logbook:"
echo "  Scope: Local config (private to you in this project)"
echo "  Status: ✔ Connected"
echo "  Type: http"
echo "  URL: $FAKE_MCP_URL"
if [ -n "$FAKE_MCP_KEY" ]; then
  echo "  Headers:"
  echo "    Authorization: Bearer $FAKE_MCP_KEY"
fi
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  const cacheFile = (what = "core.json", board = "logbook", o = origin) =>
    join(home, ".logbook", "harness", new URL(o).host.replace(/[^a-z0-9.-]/g, "_"), board, what);
  return { root, home, project, bin, log: join(root, "mcp.log"), cacheFile, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Run the loader; resolves { code, stdout, stderr, ms }. */
function load(sb, arg, env = {}) {
  const base = {
    PATH: `${sb.bin}:${process.env.PATH}`,
    HOME: sb.home,
    CLAUDE_PROJECT_DIR: sb.project,
    FAKE_MCP_LOG: sb.log,
    LOGBOOK_HARNESS_DEBUG: "1",
  };
  const t0 = Date.now();
  return new Promise((resolve) => {
    execFile(process.execPath, [LOADER, arg], { env: { ...base, ...env }, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr, ms: Date.now() - t0 });
    });
  });
}

const mcpEnv = (path = "/api/mcp") => ({ FAKE_MCP_URL: `${origin}${path}`, FAKE_MCP_KEY: KEY, LOGBOOK_BOARD: "logbook" });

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

test("a failure prints the cached copy marked stale with its date; no cache prints nothing", async (t) => {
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
    assert.equal(none.stdout, "", String(status));
    assert.ok(!existsSync(fresh.cacheFile()));
  }
});

test("timeout: gives up after about 2 seconds, then the cache or nothing", async (t) => {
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
  assert.equal(none.stdout, "");
  assert.ok(none.ms < 6_000, `took ${none.ms} ms`);
});

test("no network and no cache: the session still starts, silently", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  // A port nothing listens on.
  const closed = createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const r = await load(sb, "core", { FAKE_MCP_URL: `http://127.0.0.1:${port}/api/mcp`, FAKE_MCP_KEY: KEY, LOGBOOK_BOARD: "logbook" });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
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
  const none = await load(sb, "core", { FAKE_MCP_URL: `${origin}/api/mcp`, FAKE_MCP_KEY: KEY });
  assert.equal(none.stdout, "");
  assert.equal(requests.length, 0);
  assert.match(none.stderr, /no-board/);
  // The board-bound URL names it.
  const bound = await load(sb, "core", { FAKE_MCP_URL: `${origin}/api/mcp/ops`, FAKE_MCP_KEY: KEY });
  assert.equal(bound.stdout, CORE);
  assert.equal(requests[0].url, "/api/harness/ops/core");
});

test("no key (a claude.ai connector, or no logbook server): nothing, no request", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE);
  const noHeader = await load(sb, "core", { FAKE_MCP_URL: `${origin}/api/mcp/logbook` });
  assert.equal(noHeader.stdout, "");
  const noServer = await load(sb, "core", { LOGBOOK_BOARD: "logbook" });
  assert.equal(noServer.stdout, "");
  assert.equal(noServer.code, 0);
  assert.equal(requests.length, 0);
});

test("LOGBOOK_API_KEY with the repo's file: no `claude mcp get`, the env key sent to the file's server", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  execFileSync("git", ["init", "-q", sb.project]);
  mkdirSync(join(sb.project, ".logbook"));
  writeFileSync(join(sb.project, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "logbook", server: origin }));
  requests = [];
  handler = serve(200, CORE, { ETag: '"c1"' });
  const r = await load(sb, "core", { LOGBOOK_API_KEY: "lgbk_env", FAKE_MCP_URL: `${origin}/api/mcp`, FAKE_MCP_KEY: KEY });
  assert.equal(r.stdout, CORE);
  assert.equal(requests[0].auth, "Bearer lgbk_env");
  assert.ok(!existsSync(sb.log), "claude mcp get was not run");
});

test("a redirect to another host is not followed with the key", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(302, "", { Location: "http://evil.invalid/api/harness/logbook/core" });
  const r = await load(sb, "core", mcpEnv());
  assert.equal(r.stdout, "");
  assert.equal(requests.length, 1);
  assert.match(r.stderr, /redirect/);
});

test("bad arguments: a usage line on stderr, exit 0", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const r = await load(sb, "../etc", mcpEnv());
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /usage/);
});
