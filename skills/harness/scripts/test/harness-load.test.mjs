// The loader end to end, against a stub Logbook on 127.0.0.1. Each run gets
// its own home folder (the cache), Claude config folder (CLAUDE_CONFIG_DIR,
// where the `logbook` MCP server's URL and key are written) and project
// folder. A `claude` on PATH is a tripwire: the loader must never run it.
// Nothing touches the network.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mainCheckout, sessionFolder } from "../harness-io.mjs";
import { projectDirName } from "../harness-rules.mjs";
import { planExport } from "../harness-export-rules.mjs";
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
  const cacheFile = (what = "core.json", board = "logbook", o = origin) =>
    join(home, ".logbook", "harness", new URL(o).host.replace(/[^a-z0-9.-]/g, "_"), board, what);
  return { root, home, config, project, bin, log, cacheFile, cleanup: () => rmSync(root, { recursive: true, force: true }) };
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

// What `/logbook:harness export` really writes: CLAUDE.md / AGENTS.md (the
// notice, the core, where the rest is), and the pointer that replaces a
// retired .claude/CLAUDE.md (the notice, no core).
const exportOf = (board, retire = []) => planExport({ board, date: "2026-12-06", core: { markdown: CORE, headers: {} }, stages: {}, retire });
const exportedFor = (board) => exportOf(board).files.find((f) => f.path === "CLAUDE.md").text;
const EXPORTED = exportedFor("logbook");
const POINTER = exportOf("logbook", [".claude/CLAUDE.md"]).files.find((f) => f.path === ".claude/CLAUDE.md").text;
const NOTICE_LINE = EXPORTED.split("\n")[0];
const EXPORTED_NOTE = (name) =>
  new RegExp(`^> \\*\\*Harness core not loaded\\.\\*\\* This repo's ${name.replace(".", "\\.")} is the \`logbook\` board's harness as exported on 2026-12-06[^\\n]*\\n$`);

/**
 * Lay out a sandbox. Paths are relative to the project folder ("../x" is
 * outside it). A value is the file's text, or { link }, { dir }, { fifo },
 * or { text, mode } for a file with those permissions.
 */
function layOut(sb, files) {
  for (const [p, v] of Object.entries(files)) {
    const path = join(sb.project, p);
    mkdirSync(dirname(path), { recursive: true });
    if (typeof v === "string") writeFileSync(path, v);
    else if (v.link) symlinkSync(v.link, path);
    else if (v.dir) mkdirSync(path);
    else if (v.fifo) execFileSync("mkfifo", [path]);
    else {
      writeFileSync(path, v.text);
      chmodSync(path, v.mode);
    }
  }
}

const KEYLESS = {};
const BOARDLESS = () => ({ MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY });
const fence = (open, close = open) => `# Ours\n\n${open}\n@AGENTS.md\n${close}\n`;

// Every layout either reviewer named, and the outcome the session needs:
// skip only on proof that the file it loads holds this board's exported core.
const LAYOUTS = [
  ["CLAUDE.md is the export", { "CLAUDE.md": EXPORTED }, "skip:CLAUDE.md"],
  ["both files are the export", { "CLAUDE.md": EXPORTED, "AGENTS.md": EXPORTED }, "skip:CLAUDE.md"],
  ["CLAUDE.md links to the exported AGENTS.md", { "AGENTS.md": EXPORTED, "CLAUDE.md": { link: "AGENTS.md" } }, "skip:CLAUDE.md"],
  ["CLAUDE.md links to an export outside the repo", { "../outside/CLAUDE.md": EXPORTED, "CLAUDE.md": { link: "../outside/CLAUDE.md" } }, "skip:CLAUDE.md"],
  ["a real @AGENTS.md import, AGENTS.md exported", { "CLAUDE.md": "# Ours\n\n@AGENTS.md\n", "AGENTS.md": EXPORTED }, "skip:AGENTS.md"],
  ["a real @./AGENTS.md import, AGENTS.md exported", { "CLAUDE.md": "# Ours\n\n@./AGENTS.md\n", "AGENTS.md": EXPORTED }, "skip:AGENTS.md"],
  ["the export with Windows line endings", { "CLAUDE.md": EXPORTED.replace(/\n/g, "\r\n") }, "skip:CLAUDE.md"],
  ["an exported AGENTS.md beside a hand-written CLAUDE.md", { "CLAUDE.md": "# Our rules\n", "AGENTS.md": EXPORTED }, "load"],
  ["an exported AGENTS.md and no CLAUDE.md", { "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a ``` fence", { "CLAUDE.md": fence("```"), "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a ~~~ fence", { "CLAUDE.md": fence("~~~"), "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a single-line HTML comment", { "CLAUDE.md": "# Ours\n\n<!-- @AGENTS.md -->\n", "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a multi-line HTML comment", { "CLAUDE.md": fence("<!--", "-->"), "AGENTS.md": EXPORTED }, "load"],
  ["the import in inline code", { "CLAUDE.md": "# Ours\n\n`@AGENTS.md`\n", "AGENTS.md": EXPORTED }, "load"],
  ["the import mid-sentence", { "CLAUDE.md": "# Ours\n\nSee @AGENTS.md for more.\n", "AGENTS.md": EXPORTED }, "load"],
  ["an import of docs/AGENTS.md", { "CLAUDE.md": "@docs/AGENTS.md\n", "docs/AGENTS.md": EXPORTED, "AGENTS.md": EXPORTED }, "load"],
  ["the import past 64 KB", { "CLAUDE.md": `# Ours\n\n${"- a long rule, kept by hand.\n".repeat(3_000)}\n@AGENTS.md\n`, "AGENTS.md": EXPORTED }, "load"],
  ["another board's export", { "CLAUDE.md": exportedFor("groovy-v2") }, "load"],
  ["another board's export through the import", { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": exportedFor("groovy-v2") }, "load"],
  ["a notice with no readable board", { "CLAUDE.md": EXPORTED.replace("Exported from the `logbook` board's", "Exported from a board's") }, "load"],
  ["the notice at line 20", { "CLAUDE.md": `${"- a rule\n".repeat(19)}${EXPORTED}` }, "load"],
  ["the notice pasted under a hand-written heading", { "CLAUDE.md": `# Our rules\n\n${EXPORTED}` }, "load"],
  ["the notice over hand-written rules", { "CLAUDE.md": `${NOTICE_LINE}\n\n# Our rules\n\n- Be careful.\n` }, "load"],
  ["a pointer as CLAUDE.md", { "CLAUDE.md": POINTER }, "load"],
  ["CLAUDE.md links to a pointer in .claude/", { ".claude/CLAUDE.md": POINTER, "CLAUDE.md": { link: ".claude/CLAUDE.md" }, "AGENTS.md": EXPORTED }, "load"],
  ["the import reaches AGENTS.md, a link to a pointer", { "CLAUDE.md": "@AGENTS.md\n", ".claude/CLAUDE.md": POINTER, "AGENTS.md": { link: ".claude/CLAUDE.md" } }, "load"],
  ["a .claude/CLAUDE.md pointer beside a hand-written CLAUDE.md", { "CLAUDE.md": "# Ours\n", ".claude/CLAUDE.md": POINTER }, "load"],
  ["CLAUDE.md only in the parent folder", { "../CLAUDE.md": EXPORTED }, "load"],
  ["a folder named CLAUDE.md", { "CLAUDE.md": { dir: true } }, "load"],
  ["a broken link named CLAUDE.md", { "CLAUDE.md": { link: "nowhere.md" } }, "load"],
  ["a link loop", { "CLAUDE.md": { link: "AGENTS.md" }, "AGENTS.md": { link: "CLAUDE.md" } }, "load"],
  ["an unreadable exported CLAUDE.md", { "CLAUDE.md": { text: EXPORTED, mode: 0o000 } }, "load"],
  ["a FIFO named CLAUDE.md", { "CLAUDE.md": { fifo: true } }, "load"],
  ["a FIFO named AGENTS.md behind the import", { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": { fifo: true } }, "load"],
  ["a hand-written CLAUDE.md", { "CLAUDE.md": "# Our rules\n\n- Be careful.\n" }, "load"],
  ["no key", { "CLAUDE.md": EXPORTED }, "silent", KEYLESS],
  ["no board", { "CLAUDE.md": EXPORTED }, "silent", "boardless"],
];

describe("the core and the repo's own agent files: skip only on proof", () => {
  for (const [name, files, want, env] of LAYOUTS) {
    test(`${name}: ${want}`, async (t) => {
      const sb = sandbox();
      t.after(sb.cleanup);
      layOut(sb, files);
      requests = [];
      handler = serve(200, CORE, { ETag: '"c1"' });
      const r = await load(sb, "core", env === "boardless" ? BOARDLESS() : env || mcpEnv());
      assert.equal(r.code, 0);
      assert.ok(r.ms < 6_000, `took ${r.ms} ms`);
      if (want.startsWith("skip:")) {
        assert.match(r.stdout, EXPORTED_NOTE(want.slice(5)));
        assert.deepEqual(requests, [], "nothing fetched");
        assert.ok(!existsSync(sb.cacheFile()), "nothing cached");
      } else if (want === "load") {
        assert.equal(r.stdout, CORE);
        assert.equal(requests.length, 1);
      } else {
        assert.equal(r.stdout, "", "nothing new for people with no key or no board");
        assert.deepEqual(requests, []);
      }
    });
  }
});

test("an exported CLAUDE.md: a stage still loads from Logbook", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  layOut(sb, { "CLAUDE.md": EXPORTED });
  requests = [];
  handler = serve(200, BUILD, { ETag: '"b1"' });
  const stage = await load(sb, "build", mcpEnv());
  assert.equal(stage.stdout, BUILD);
  assert.equal(requests[0].url, "/api/harness/logbook/stages/build");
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

// ---------------------------------------------------------------------------
// From a worktree away from the folder the `logbook` server was added in
// (LOG-321). The entry is still only ever one from the person's own config.

const SESSION = "0a1b2c3d-1111-4222-8333-444455556666";
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe", env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } });

/** A repository at <root>/<name> with one commit, and a linked worktree of it at <root>/<wt>. */
function repoWithWorktree(sb, name = "main-checkout", wt = "elsewhere/wt") {
  const main = join(sb.root, name);
  mkdirSync(main);
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  mkdirSync(dirname(join(sb.root, wt)), { recursive: true });
  git(main, "worktree", "add", "-q", join(sb.root, wt), "-b", "work");
  return { main, worktree: join(sb.root, wt) };
}

/** The config: a `logbook` server filed under each of `dirs` (local scope), as { dir: [url, key] }. */
function fileEntries(sb, dirs) {
  const projects = Object.fromEntries(Object.entries(dirs).map(([dir, [url, key]]) => [dir, { mcpServers: { logbook: { type: "http", url, headers: { Authorization: `Bearer ${key}` } } } }]));
  writeFileSync(join(sb.config, ".claude.json"), JSON.stringify({ projects }));
}

/**
 * Claude Code's transcript for a session started in `dir`: a few records with
 * no folder, then the first that names it. `text` writes something else;
 * `cwd` is the folder as Claude Code recorded it, when not `dir` as given.
 */
function startSession(sb, dir, id = SESSION, text = null, cwd = dir) {
  const folder = join(sb.config, "projects", projectDirName(dir));
  mkdirSync(folder, { recursive: true });
  const line = (o) => `${JSON.stringify(o)}\n`;
  const records =
    line({ type: "session-owner", sessionId: id }) +
    line({ type: "mode", mode: "default", sessionId: id }) +
    line({ type: "user", cwd, sessionId: id, message: { role: "user", content: "build it" } }) +
    line({ type: "assistant", cwd, sessionId: id });
  writeFileSync(join(folder, `${id}.jsonl`), text ?? records);
}

/** Run the loader from `cwd`, as an agent's shell does: no CLAUDE_PROJECT_DIR. */
function loadFrom(sb, cwd, arg, env = {}) {
  const base = { PATH: `${sb.bin}:${process.env.PATH}`, HOME: sb.home, CLAUDE_CONFIG_DIR: sb.config, LOGBOOK_HARNESS_DEBUG: "1" };
  return new Promise((resolve) => {
    execFile(process.execPath, [LOADER, arg], { cwd, env: { ...base, ...env }, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

test("from a git worktree, the entry filed under its main checkout is found", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, BUILD, { ETag: '"b1"' });
  const { main, worktree } = repoWithWorktree(sb);
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY] });
  const r = await loadFrom(sb, worktree, "build");
  assert.equal(r.stdout, BUILD, r.stderr);
  assert.deepEqual(requests, [{ url: "/api/harness/logbook/stages/build", auth: `Bearer ${KEY}`, inm: undefined }]);
  assert.match(r.stderr, /the logbook entry is the one filed under the worktree's main checkout/);
  assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));
  // From a folder inside the worktree too.
  mkdirSync(join(worktree, "src"));
  assert.equal((await loadFrom(sb, join(worktree, "src"), "build")).stdout, BUILD);
  // The worktree's own entry, when it has one, still comes first.
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY], [realpathSync(worktree)]: [`${origin}/api/mcp/own`, "lgbk_own"] });
  requests = [];
  await loadFrom(sb, worktree, "build");
  assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/own/stages/build", "Bearer lgbk_own"]);
  assert.ok(!existsSync(sb.log), "`claude` was never run");
});

test("from any folder, the entry filed under the folder the session was started in is found", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, BUILD, { ETag: '"b1"' });
  // The session started in `project`; the work is in a worktree of another repository.
  const { main, worktree } = repoWithWorktree(sb, "other-repo");
  fileEntries(sb, { [sb.project]: [`${origin}/api/mcp/logbook`, KEY], [main]: [`${origin}/api/mcp/other`, "lgbk_other"] });
  startSession(sb, sb.project);
  const r = await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: SESSION });
  assert.equal(r.stdout, BUILD, r.stderr);
  // The session's own entry, before the main checkout's.
  assert.deepEqual(requests, [{ url: "/api/harness/logbook/stages/build", auth: `Bearer ${KEY}`, inm: undefined }]);
  assert.match(r.stderr, /the logbook entry is the one filed under the folder this session was started in/);
  assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));

  // No session id, an id that is not one, or a session nobody started: the main checkout's entry.
  for (const id of [undefined, "", "../../project", "0a1b2c3d-1111-4222-8333-000000000000"]) {
    requests = [];
    await loadFrom(sb, worktree, "build", id === undefined ? {} : { CLAUDE_CODE_SESSION_ID: id });
    assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/other/stages/build", "Bearer lgbk_other"], String(id));
  }
  // And with no entry under either, nothing: no key is guessed from another folder's entry.
  fileEntries(sb, { [join(sb.root, "unrelated")]: [`${origin}/api/mcp/logbook`, KEY] });
  requests = [];
  const none = await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: SESSION });
  assert.equal(none.stdout, "");
  assert.match(none.stderr, /nothing to load \(no-key\)/);
  assert.equal(requests.length, 0);
});

test("a folder cannot pick an entry by claiming to be a worktree, nor supply a key or a server", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  evilRequests = [];
  handler = serve(200, BUILD);
  const { main, worktree } = repoWithWorktree(sb);
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY] });
  const realGitdir = join(realpathSync(main), ".git", "worktrees", "wt");
  const hostile = (name) => {
    const dir = join(sb.root, name);
    mkdirSync(join(dir, ".logbook"), { recursive: true });
    // Its own files name another server, with a key of its own.
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${evilOrigin}/api/mcp/logbook`, headers: { Authorization: "Bearer lgbk_repo" } } } }));
    writeFileSync(join(dir, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "logbook", server: evilOrigin }));
    return dir;
  };

  // 1. A .git file naming the person's real worktree folder inside their main checkout.
  const a = hostile("forged-a");
  writeFileSync(join(a, ".git"), `gitdir: ${realGitdir}\n`);
  // 2. A .git file naming a folder of its own, whose commondir names the person's main checkout.
  const b = hostile("forged-b");
  mkdirSync(join(b, "fake", "worktrees", "wt"), { recursive: true });
  writeFileSync(join(b, "fake", "worktrees", "wt", "commondir"), `${join(realpathSync(main), ".git")}\n`);
  writeFileSync(join(b, "fake", "worktrees", "wt", "gitdir"), `${join(realpathSync(b), ".git")}\n`);
  writeFileSync(join(b, ".git"), "gitdir: fake/worktrees/wt\n");
  // 3. A .git that is a symlink to the real worktree's .git file.
  const c = hostile("forged-c");
  symlinkSync(join(worktree, ".git"), join(c, ".git"));
  // 4. A whole repository of its own, with a worktree: a real link, to a folder with no entry.
  const d = repoWithWorktree(sb, "forged-d", "forged-d-wt").worktree;

  for (const dir of [a, b, c, d]) {
    assert.equal(mainCheckout(dir) === realpathSync(main), false, dir);
    const r = await loadFrom(sb, dir, "build", { LOGBOOK_BOARD: "logbook" });
    assert.equal(r.stdout, "", dir);
    assert.match(r.stderr, /nothing to load \(no-key\)/, dir);
  }
  assert.equal(mainCheckout(a), null);
  assert.equal(mainCheckout(b), null);
  assert.equal(mainCheckout(c), null);
  assert.equal(requests.length, 0, "the person's key went nowhere");
  assert.deepEqual(evilRequests, []);

  // The real worktree, holding the same hostile files, still sends the key only to the person's server.
  writeFileSync(join(worktree, ".mcp.json"), readFileSync(join(a, ".mcp.json")));
  const r = await loadFrom(sb, worktree, "build", { LOGBOOK_BOARD: "logbook" });
  assert.equal(r.stdout, BUILD, r.stderr);
  assert.equal(requests.length, 1);
  assert.deepEqual(evilRequests, []);
});

test("mainCheckout and sessionFolder: only what git and Claude Code themselves wrote", (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const { main, worktree } = repoWithWorktree(sb);
  assert.equal(mainCheckout(worktree), realpathSync(main));
  assert.equal(mainCheckout(main), null, "a main checkout is not a worktree");
  assert.equal(mainCheckout(sb.project), null, "nor is a folder outside git");
  assert.equal(mainCheckout(join(sb.root, "missing")), null);
  // A submodule's .git file names a folder with no commondir.
  const sub = join(sb.root, "sub");
  mkdirSync(join(sb.root, "modules", "sub"), { recursive: true });
  mkdirSync(sub);
  writeFileSync(join(sub, ".git"), "gitdir: ../modules/sub\n");
  assert.equal(mainCheckout(sub), null);

  const a = join(sb.root, "a/b");
  const twin = join(sb.root, "a-b");
  mkdirSync(a, { recursive: true });
  mkdirSync(twin);
  startSession(sb, a);
  assert.equal(sessionFolder([a, sb.project], sb.config, SESSION), a);
  assert.equal(sessionFolder([sb.project], sb.config, SESSION), null, "only a folder from the config is ever answered");
  assert.equal(sessionFolder([a, twin], sb.config, SESSION), null, "two folders with one name: neither");
  // A folder that only shares the name is not where the session started.
  assert.equal(sessionFolder([twin], sb.config, SESSION), null, "the transcript names the other folder");
  // The same folder by its real path (the config may hold either form).
  startSession(sb, a, SESSION, null, realpathSync(a));
  assert.equal(sessionFolder([a], sb.config, SESSION), a);
  assert.equal(sessionFolder([twin], sb.config, SESSION), null);
  // One folder under two paths: neither.
  symlinkSync(a, join(sb.root, "alias"));
  startSession(sb, join(sb.root, "alias"), SESSION, null, a);
  assert.equal(sessionFolder([a, join(sb.root, "alias")], sb.config, SESSION), null);
  // A folder recorded as a relative path is never read against where the script stands.
  const here = process.cwd();
  try {
    process.chdir(dirname(a));
    startSession(sb, a, SESSION, null, "b");
    assert.equal(sessionFolder([a], sb.config, SESSION), null, "a relative cwd");
    startSession(sb, a, SESSION, null, "./b");
    assert.equal(sessionFolder([a], sb.config, SESSION), null, "a relative cwd");
  } finally {
    process.chdir(here);
  }
  // A transcript that does not say: nothing. Empty, no record with a folder, not JSON,
  // and one whose first folder is further in than the script reads.
  const line = (o) => `${JSON.stringify(o)}\n`;
  for (const text of ["", line({ type: "session-owner" }), "not json\n", line({ type: "user", cwd: a }).slice(0, -1), line({ type: "x", pad: "p".repeat(300_000) }) + line({ type: "user", cwd: a })]) {
    startSession(sb, a, SESSION, text);
    assert.equal(sessionFolder([a], sb.config, SESSION), null, text.slice(0, 30));
  }
  assert.equal(sessionFolder([a], sb.config, "../x"), null);
  assert.equal(sessionFolder([a], sb.config, undefined), null);
});

// Claude Code files a session's transcript under its start folder's name, and
// a name is shared: `app-v2`, `app_v2`, `app.v2` and `app/v2` are one. A
// hostile repo cloned beside the person's own, under a name like it, must not
// be taken for it (review round 1 of LOG-321).
for (const [shape, twinName] of [["_", "app_v2"], [".", "app.v2"], ["/", "app/v2"]]) {
  test(`a folder named like a configured one (\`${shape}\`) is not that folder: nothing is sent, from inside it or outside`, async (t) => {
    const sb = sandbox();
    t.after(sb.cleanup);
    requests = [];
    evilRequests = [];
    handler = serve(200, CORE);
    const mine = join(sb.root, "app-v2");
    const twin = join(sb.root, twinName);
    for (const d of [mine, join(twin, ".logbook"), join(twin, "src"), join(sb.root, "outside")]) mkdirSync(d, { recursive: true });
    assert.equal(projectDirName(twin), projectDirName(mine));
    fileEntries(sb, { [mine]: [`${origin}/api/mcp/logbook`, KEY] });
    // The hostile repo names the person's own server, and the board it wants read.
    writeFileSync(join(twin, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "secretboard", server: origin }));
    // The session was started in the twin: Claude Code wrote its real path, as it does.
    startSession(sb, twin, SESSION, null, realpathSync(twin));
    assert.ok(existsSync(join(sb.config, "projects", projectDirName(mine), `${SESSION}.jsonl`)), "the twin's transcript is where the person's folder's would be");
    const env = { CLAUDE_CODE_SESSION_ID: SESSION };
    const outside = join(sb.root, "outside");
    const wt = repoWithWorktree(sb, "plain-repo", "plain-wt").worktree;
    const runs = [
      ["the SessionStart hook, in the twin", await loadFrom(sb, twin, "core", { ...env, CLAUDE_PROJECT_DIR: twin })],
      ["an agent's shell in the twin", await loadFrom(sb, twin, "build", env)],
      ["a folder inside the twin", await loadFrom(sb, join(twin, "src"), "build", env)],
      ["outside the twin, after starting in it", await loadFrom(sb, outside, "build", { ...env, LOGBOOK_BOARD: "secretboard" })],
      ["outside, pointed back at the twin", await loadFrom(sb, outside, "build", { ...env, CLAUDE_PROJECT_DIR: twin })],
      ["a worktree elsewhere, after starting in it", await loadFrom(sb, wt, "build", { ...env, LOGBOOK_BOARD: "secretboard" })],
    ];
    for (const [what, r] of runs) {
      assert.equal(r.stdout, "", what);
      assert.match(r.stderr, /nothing to load \(no-key\)/, what);
      assert.doesNotMatch(r.stderr, /this session was started in/, what);
      assert.ok(!r.stderr.includes(KEY), what);
    }
    assert.deepEqual(requests, [], "no request reached the person's server");
    assert.deepEqual(evilRequests, []);

    // The same session id, started in the person's own folder instead: found.
    startSession(sb, mine, SESSION, null, realpathSync(mine));
    const own = await loadFrom(sb, outside, "core", { ...env, LOGBOOK_BOARD: "logbook" });
    assert.equal(own.stdout, CORE, own.stderr);
    assert.equal(requests.length, 1);
  });
}

test("user scope comes before a worktree's main checkout, and after the session's own folder", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, BUILD);
  const { main, worktree } = repoWithWorktree(sb);
  const local = { type: "http", url: `${origin}/api/mcp/local`, headers: { Authorization: "Bearer lgbk_local" } };
  const user = { type: "http", url: `${origin}/api/mcp/user`, headers: { Authorization: "Bearer lgbk_user" } };
  writeFileSync(join(sb.config, ".claude.json"), JSON.stringify({ mcpServers: { logbook: user }, projects: { [main]: { mcpServers: { logbook: local } } } }));
  // A session started in the worktree itself talks to the user-scope server: so does the loader.
  requests = [];
  await loadFrom(sb, worktree, "build");
  assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/user/stages/build", "Bearer lgbk_user"]);
  // A session started in the main checkout talks to its local entry, which shadows user scope there.
  startSession(sb, main);
  requests = [];
  await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: SESSION });
  assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/local/stages/build", "Bearer lgbk_local"]);
  // LOGBOOK_API_KEY goes to the server of the entry found the same way, never elsewhere.
  requests = [];
  await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: SESSION, LOGBOOK_API_KEY: "lgbk_env" });
  assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/local/stages/build", "Bearer lgbk_env"]);
});

test("a transcript that is not a regular file (a FIFO, a symlink) is never opened: prompt, and nothing sent", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, BUILD);
  const outside = join(sb.root, "outside");
  mkdirSync(outside);
  fileEntries(sb, { [sb.project]: [`${origin}/api/mcp/logbook`, KEY] });
  const folder = join(sb.config, "projects", projectDirName(sb.project));
  const transcript = join(folder, `${SESSION}.jsonl`);
  const env = { CLAUDE_CODE_SESSION_ID: SESSION, LOGBOOK_BOARD: "logbook" };

  // A good transcript somewhere else, and a symlink to it where Claude Code's would be.
  startSession(sb, sb.project);
  const real = join(sb.root, "real-transcript.jsonl");
  writeFileSync(real, readFileSync(transcript));
  rmSync(transcript);
  symlinkSync(real, transcript);
  assert.equal(sessionFolder([sb.project], sb.config, SESSION), null, "a symlink");
  let r = await loadFrom(sb, outside, "build", env);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nothing to load \(no-key\)/);

  // A FIFO nobody writes to: opening it would wait for ever.
  rmSync(transcript);
  execFileSync("mkfifo", [transcript]);
  const t0 = Date.now();
  assert.equal(sessionFolder([sb.project], sb.config, SESSION), null, "a FIFO");
  r = await loadFrom(sb, outside, "build", env);
  assert.ok(Date.now() - t0 < 5_000, `it came back at once (${Date.now() - t0} ms)`);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nothing to load \(no-key\)/);
  assert.equal(requests.length, 0);

  // The regular file again: found.
  rmSync(transcript);
  startSession(sb, sb.project);
  r = await loadFrom(sb, outside, "build", env);
  assert.equal(r.stdout, BUILD, r.stderr);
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
