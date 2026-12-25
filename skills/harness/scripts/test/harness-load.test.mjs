// The loader end to end, against a stub Logbook on 127.0.0.1. Each run gets
// its own home folder (the cache), Claude config folder (CLAUDE_CONFIG_DIR,
// where the `logbook` MCP server's URL and key are written) and project
// folder. A `claude` on PATH is a tripwire: the loader must never run it. So is
// a `logbook`, unless a test puts a stand-in there: it may run only where there
// is no key. Nothing touches the network.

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
import { fileURLToPath, pathToFileURL } from "node:url";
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

// ---------------------------------------------------------------------------
// From a worktree away from the folder the `logbook` server was added in
// (LOG-321). The entry is still only ever one from the person's own config.

const STARTED = "0a1b2c3d-1111-4222-8333-444455556666";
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
  // As Claude Code files an entry: under the real path.
  return { main: realpathSync(main), worktree: join(sb.root, wt) };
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
function startSession(sb, dir, id = STARTED, text = null, cwd = dir) {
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
  // The session started in `project`; the work is in a worktree of another repository, which has no entry.
  const { main, worktree } = repoWithWorktree(sb, "other-repo");
  const mine = { [sb.project]: [`${origin}/api/mcp/logbook`, KEY] };
  fileEntries(sb, mine);
  startSession(sb, sb.project);
  const r = await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: STARTED });
  assert.equal(r.stdout, BUILD, r.stderr);
  assert.deepEqual(requests, [{ url: "/api/harness/logbook/stages/build", auth: `Bearer ${KEY}`, inm: undefined }]);
  assert.match(r.stderr, /the logbook entry is the one filed under the folder this session was started in/);
  assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));

  // No session id, an id that is not one, or a session nobody started: no key is guessed from another folder's entry.
  requests = [];
  for (const id of [undefined, "", "../../project", "0a1b2c3d-1111-4222-8333-000000000000"]) {
    const none = await loadFrom(sb, worktree, "build", id === undefined ? {} : { CLAUDE_CODE_SESSION_ID: id });
    assert.equal(none.stdout, "", String(id));
    assert.match(none.stderr, /nothing to load \(no-key\)/, String(id));
  }
  // Nor when the session's own folder has no entry.
  fileEntries(sb, { [join(sb.root, "unrelated")]: [`${origin}/api/mcp/logbook`, KEY] });
  assert.match((await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: STARTED })).stderr, /nothing to load \(no-key\)/);
  assert.equal(requests.length, 0);

  // An entry for the very repository the worktree is of comes before the session's.
  fileEntries(sb, { ...mine, [main]: [`${origin}/api/mcp/other`, "lgbk_other"] });
  await loadFrom(sb, worktree, "build", { CLAUDE_CODE_SESSION_ID: STARTED });
  assert.deepEqual([requests[0].url, requests[0].auth], ["/api/harness/other/stages/build", "Bearer lgbk_other"]);
});

test("with no CLAUDE_CONFIG_DIR the transcripts are in ~/.claude, beside the config file, and nowhere else", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, BUILD);
  const outside = join(sb.root, "outside");
  mkdirSync(outside);
  fileEntries(sb, { [sb.project]: [`${origin}/api/mcp/logbook`, KEY] });
  writeFileSync(join(sb.home, ".claude.json"), readFileSync(join(sb.config, ".claude.json")));
  const from = () =>
    new Promise((resolve) => {
      const env = { PATH: `${sb.bin}:${process.env.PATH}`, HOME: sb.home, LOGBOOK_HARNESS_DEBUG: "1", CLAUDE_CODE_SESSION_ID: STARTED };
      execFile(process.execPath, [LOADER, "build"], { cwd: outside, env, timeout: 20_000 }, (err, stdout, stderr) => resolve({ stdout, stderr }));
    });
  // ~/projects is where many people keep their repositories: nothing in it is a transcript.
  startSession({ ...sb, config: sb.home }, sb.project);
  let r = await from();
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nothing to load \(no-key\)/);
  assert.equal(requests.length, 0);
  startSession({ ...sb, config: join(sb.home, ".claude") }, sb.project);
  r = await from();
  assert.equal(r.stdout, BUILD, r.stderr);
  assert.equal(requests[0].auth, `Bearer ${KEY}`);
});

test("a hook's own project folder settles it: another session's id, left in the environment, is not followed", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE);
  // A session started in `project` started this one, from its shell, in a folder with no entry.
  const inner = join(sb.root, "inner");
  mkdirSync(inner);
  fileEntries(sb, { [sb.project]: [`${origin}/api/mcp/logbook`, KEY] });
  startSession(sb, sb.project);
  const r = await loadFrom(sb, inner, "core", { CLAUDE_PROJECT_DIR: inner, CLAUDE_CODE_SESSION_ID: STARTED, LOGBOOK_BOARD: "logbook" });
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nothing to load \(no-key\)/);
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

test("sessionFolder: only what Claude Code itself wrote", (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  const a = join(sb.root, "a/b");
  const twin = join(sb.root, "a-b");
  mkdirSync(a, { recursive: true });
  mkdirSync(twin);
  startSession(sb, a);
  assert.equal(sessionFolder([a, sb.project], sb.config, STARTED), a);
  assert.equal(sessionFolder([sb.project], sb.config, STARTED), null, "only a folder from the config is ever answered");
  assert.equal(sessionFolder([a, twin], sb.config, STARTED), null, "two folders with one name: neither");
  // A folder that only shares the name is not where the session started.
  assert.equal(sessionFolder([twin], sb.config, STARTED), null, "the transcript names the other folder");
  // The same folder by its real path (the config may hold either form).
  startSession(sb, a, STARTED, null, realpathSync(a));
  assert.equal(sessionFolder([a], sb.config, STARTED), a);
  assert.equal(sessionFolder([twin], sb.config, STARTED), null);
  // One folder under two paths: neither.
  symlinkSync(a, join(sb.root, "alias"));
  startSession(sb, join(sb.root, "alias"), STARTED, null, a);
  assert.equal(sessionFolder([a, join(sb.root, "alias")], sb.config, STARTED), null);
  // A folder recorded as a relative path is never read against where the script stands.
  const here = process.cwd();
  try {
    process.chdir(dirname(a));
    startSession(sb, a, STARTED, null, "b");
    assert.equal(sessionFolder([a], sb.config, STARTED), null, "a relative cwd");
    startSession(sb, a, STARTED, null, "./b");
    assert.equal(sessionFolder([a], sb.config, STARTED), null, "a relative cwd");
  } finally {
    process.chdir(here);
  }
  // A transcript that does not say: nothing. Empty, no record with a folder, not JSON,
  // and one whose first folder is further in than the script reads.
  const line = (o) => `${JSON.stringify(o)}\n`;
  for (const text of ["", line({ type: "session-owner" }), "not json\n", line({ type: "user", cwd: a }).slice(0, -1), line({ type: "x", pad: "p".repeat(300_000) }) + line({ type: "user", cwd: a })]) {
    startSession(sb, a, STARTED, text);
    assert.equal(sessionFolder([a], sb.config, STARTED), null, text.slice(0, 30));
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
    startSession(sb, twin, STARTED, null, realpathSync(twin));
    assert.ok(existsSync(join(sb.config, "projects", projectDirName(mine), `${STARTED}.jsonl`)), "the twin's transcript is where the person's folder's would be");
    const env = { CLAUDE_CODE_SESSION_ID: STARTED };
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
    startSession(sb, mine, STARTED, null, realpathSync(mine));
    const own = await loadFrom(sb, outside, "core", { ...env, LOGBOOK_BOARD: "logbook" });
    assert.equal(own.stdout, CORE, own.stderr);
    assert.equal(requests.length, 1);
  });
}

// The entry of the session's start folder is the last thing tried. Whatever
// answers without it answers as before: same key, same server, same board. The
// session starts in `project`; the work is in another repository's checkout,
// with no entry of its own unless a case gives it one.
const entryFor = (url, key) => ({ type: "http", url, ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}) });
const KEYS_KEPT = [
  // [what, the setup, what is asked and with which key]
  ["the session's entry only: it is used, with its own key, server and board", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine") }, "mine lgbk_mine"],
  ["and a user-scope entry: user scope's", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user") }, "user lgbk_user"],
  ["the same, and the folder names a board: that board, with user scope's key", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user"), file: () => ({ board: "theirs", server: origin }) }, "theirs lgbk_user"],
  ["the same, and the session's entry is for another server than the folder's file names", { session: () => entryFor(`${evilOrigin}/api/mcp/mine`, "lgbk_mine"), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user"), file: () => ({ board: "theirs", server: origin }) }, "theirs lgbk_user"],
  ["LOGBOOK_API_KEY and a user-scope entry: that entry's server", { session: () => entryFor(`${evilOrigin}/api/mcp/mine`, "lgbk_mine"), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user"), env: { LOGBOOK_API_KEY: "lgbk_env" } }, "user lgbk_env"],
  ["LOGBOOK_API_KEY, a user-scope entry, and a session's entry with no address", { session: () => ({ command: "npx" }), user: () => entryFor(`${origin}/api/mcp/user`), env: { LOGBOOK_API_KEY: "lgbk_env" } }, "user lgbk_env"],
  ["a session's entry with no key, and a user-scope entry", { session: () => entryFor(`${origin}/api/mcp/mine`), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user") }, "user lgbk_user"],
  ["a session's entry with a ${VAR} for a key, and a user-scope entry", { session: () => entryFor(`${origin}/api/mcp/mine`, "${LOGBOOK_KEY}"), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user") }, "user lgbk_user"],
  ["a session's entry with no address, and a user-scope entry", { session: () => ({ command: "npx" }), user: () => entryFor(`${origin}/api/mcp/user`, "lgbk_user") }, "user lgbk_user"],
  ["the folder's own entry", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), own: () => entryFor(`${origin}/api/mcp/own`, "lgbk_own") }, "own lgbk_own"],
  ["the folder's own entry with no key: nothing, not another folder's", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), own: () => entryFor(`${origin}/api/mcp/own`) }, null],
  ["a user-scope entry with no key: the session's", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), user: () => entryFor(`${origin}/api/mcp/user`) }, "mine lgbk_mine"],
  ["a user-scope entry with no address: the session's", { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), user: () => ({ command: "npx" }) }, "mine lgbk_mine"],
  ["a session's entry with no key, and nothing else", { session: () => entryFor(`${origin}/api/mcp/mine`) }, null],
  ["a session's entry with no address, and nothing else", { session: () => ({ command: "npx" }) }, null],
];

/** A sandbox with a session started in `project`, and the folder the work is in. */
function working(t, { session, user, own, file }) {
  const sb = sandbox();
  t.after(sb.cleanup);
  const { main } = repoWithWorktree(sb, "other-repo");
  const projects = { [sb.project]: { mcpServers: { logbook: session() } }, ...(own ? { [main]: { mcpServers: { logbook: own() } } } : {}) };
  writeFileSync(join(sb.config, ".claude.json"), JSON.stringify({ ...(user ? { mcpServers: { logbook: user() } } : {}), projects }));
  if (file) {
    mkdirSync(join(main, ".logbook"));
    writeFileSync(join(main, ".logbook", "logbook.json"), JSON.stringify({ version: 1, ...file() }));
  }
  startSession(sb, sb.project);
  requests = [];
  evilRequests = [];
  return { sb, main };
}

describe("a setup that works without the session's own entry keeps its key, server and board", () => {
  for (const [what, setup, want] of KEYS_KEPT)
    test(what, async (t) => {
      const { sb, main } = working(t, setup);
      handler = serve(200, BUILD);
      const r = await loadFrom(sb, main, "build", { CLAUDE_CODE_SESSION_ID: STARTED, ...setup.env });
      const [board, key] = want ? want.split(" ") : [];
      assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), want ? [[`/api/harness/${board}/stages/build`, `Bearer ${key}`]] : [], r.stderr);
      assert.equal(r.stdout, want ? BUILD : "");
      assert.deepEqual(evilRequests, []);
    });

  test("LOGBOOK_API_KEY and no other entry: the hosted Logbook, not the session's server", async (t) => {
    const { sb, main } = working(t, { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine") });
    // The hosted Logbook is never asked in a test: `fetch` is replaced, and notes what it was given.
    const [stub, asked] = [join(sb.root, "stub.mjs"), join(sb.root, "asked.json")];
    writeFileSync(stub, `import { writeFileSync } from "node:fs";\nglobalThis.fetch = async (url, o) => (writeFileSync(${JSON.stringify(asked)}, JSON.stringify([String(url), o.headers.Authorization])), new Response("# From the stub\\n"));\n`);
    const r = await loadFrom(sb, main, "build", { CLAUDE_CODE_SESSION_ID: STARTED, LOGBOOK_API_KEY: "lgbk_env", LOGBOOK_BOARD: "theirs", NODE_OPTIONS: `--import=${pathToFileURL(stub)}` });
    assert.equal(r.stdout, "# From the stub\n", r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(asked, "utf8")), ["https://www.logbk.dev/api/harness/theirs/stages/build", "Bearer lgbk_env"]);
    assert.deepEqual(requests, []);
  });

  test("signed in on the command line: its answer, for the folder's own board", async (t) => {
    const elsewhere = "https://logbook.example.com";
    const { sb, main } = working(t, { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), file: () => ({ board: "theirs", server: elsewhere }) });
    handler = serve(200, BUILD);
    const env = { CLAUDE_CODE_SESSION_ID: STARTED };
    standIn(sb.bin, sb.cliLog, `cat <<'EOF'\n${JSON.stringify({ board: "theirs", markdown: BUILD, stale: false, fetched_at: "2026-12-23T09:00:00.000Z" })}\nEOF`);
    assert.equal((await loadFrom(sb, main, "build", env)).stdout, BUILD);
    assert.equal(readFileSync(sb.cliLog, "utf8"), `harness build --board theirs --json --server ${elsewhere}\n`);
    assert.deepEqual(requests, []);
  });

  test("not signed in on the command line: the session's entry is next, for a board on its own server", async (t) => {
    const { sb, main } = working(t, { session: () => entryFor(`${origin}/api/mcp/mine`, "lgbk_mine"), file: () => ({ board: "theirs", server: "https://logbook.example.com" }) });
    handler = serve(200, BUILD);
    const env = { CLAUDE_CODE_SESSION_ID: STARTED };
    standIn(sb.bin, sb.cliLog, "exit 2");
    // The folder's board is on another server: the key goes nowhere, and one line says why.
    assert.match((await loadFrom(sb, main, "build", env)).stdout, /^> \*\*Harness not loaded\.\*\*[^\n]+\n$/);
    assert.deepEqual(requests, []);
    writeFileSync(join(main, ".logbook", "logbook.json"), JSON.stringify({ version: 1, board: "theirs", server: origin }));
    assert.equal((await loadFrom(sb, main, "build", env)).stdout, BUILD);
    assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [["/api/harness/theirs/stages/build", "Bearer lgbk_mine"]]);
  });
});

// ---------------------------------------------------------------------------
// From a folder inside a repository (LOG-715). Claude Code files a local-scope
// entry under the repository's top folder, whichever folder it was added from.

/** `dir`/<names>, made, as a real path. */
const folder = (dir, ...names) => {
  mkdirSync(join(dir, ...names), { recursive: true });
  return realpathSync(join(dir, ...names));
};
const TOP = "the logbook entry is the one filed under the top folder of this repository";

test("from any folder inside a repository, the entry filed under its top folder is found, by a session's start and in an agent's shell", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, CORE);
  const { main } = repoWithWorktree(sb);
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY] });
  const app = folder(main, "packages", "app");
  symlinkSync(join(main, "packages"), join(sb.root, "link"));
  for (const [what, dir, env] of [
    ["the SessionStart hook", app, { CLAUDE_PROJECT_DIR: app }],
    ["an agent's shell", app, {}],
    ["a folder further down", folder(app, "src", "ui"), {}],
    ["through a link into it", join(sb.root, "link", "app"), { CLAUDE_PROJECT_DIR: join(sb.root, "link", "app") }],
  ]) {
    requests = [];
    const r = await loadFrom(sb, dir, "core", env);
    assert.equal(r.stdout, CORE, `${what}: ${r.stderr}`);
    assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [["/api/harness/logbook/core", `Bearer ${KEY}`]], what);
    assert.ok(r.stderr.includes(TOP) && !r.stderr.includes(KEY), what);
  }
  // An entry filed under the exact folder comes first.
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY], [app]: [`${origin}/api/mcp/own`, "lgbk_own"] });
  requests = [];
  await loadFrom(sb, app, "core");
  assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [["/api/harness/own/core", "Bearer lgbk_own"]]);
});

test("from a folder inside a linked worktree: the main checkout's entry, then the one under the worktree's own top", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, BUILD);
  const { main, worktree } = repoWithWorktree(sb);
  const app = folder(worktree, "packages", "app");
  const [atMain, atTop] = [{ [main]: [`${origin}/api/mcp/main`, "lgbk_main"] }, { [realpathSync(worktree)]: [`${origin}/api/mcp/tree`, "lgbk_tree"] }];
  for (const [entries, want] of [[atMain, "main lgbk_main"], [atTop, "tree lgbk_tree"], [{ ...atMain, ...atTop }, "main lgbk_main"]]) {
    fileEntries(sb, entries);
    requests = [];
    const r = await loadFrom(sb, app, "build");
    const [board, key] = want.split(" ");
    assert.equal(r.stdout, BUILD, r.stderr);
    assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [[`/api/harness/${board}/stages/build`, `Bearer ${key}`]], want);
  }
});

test("a folder never borrows the entry of a repository around it, nor the home folder's", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  requests = [];
  handler = serve(200, CORE);
  const { main, worktree } = repoWithWorktree(sb);
  git(main, "commit", "-q", "--allow-empty", "-m", "second");
  const part = repoWithWorktree(sb, "part", "part-wt").main;
  git(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "vendor/part");
  const inner = folder(main, "inner");
  git(inner, "init", "-q");
  const odd = (name, make) => {
    make(join(folder(main, name), ".git"));
    return folder(main, name, "src");
  };
  // The home folder kept in git: every folder under it that is in no other repository.
  git(sb.home, "init", "-q");
  fileEntries(sb, { [main]: [`${origin}/api/mcp/logbook`, KEY], [realpathSync(sb.home)]: [`${origin}/api/mcp/logbook`, "lgbk_home"] });
  const cases = [
    ["a submodule", folder(main, "vendor", "part", "src")],
    ["a repository inside it", folder(inner, "src")],
    ["a .git file that is none", odd("odd-file", (at) => writeFileSync(at, "not a gitdir line\n"))],
    ["a .git file that names a stranger's worktree", odd("odd-stranger", (at) => writeFileSync(at, readFileSync(join(worktree, ".git"))))],
    ["a .git link to nowhere", odd("odd-link", (at) => symlinkSync(join(sb.root, "nowhere"), at))],
    ["a .git folder with nothing in it", odd("odd-empty", (at) => mkdirSync(at))],
    ["a folder of a home that is a repository", folder(sb.home, "notes", "deep")],
    ["a folder in no repository", folder(sb.root, "loose", "deep")],
  ];
  for (const [what, dir] of cases)
    for (const env of [{}, { CLAUDE_PROJECT_DIR: dir }]) {
      const r = await loadFrom(sb, dir, "core", { LOGBOOK_BOARD: "logbook", ...env });
      assert.equal(r.stdout, "", what);
      assert.match(r.stderr, /nothing to load \(no-key\)/, what);
    }
  assert.deepEqual(requests, [], "no key went anywhere");
  // The home folder itself is still a folder like any other.
  await loadFrom(sb, sb.home, "core");
  assert.deepEqual(requests.map((r) => r.auth), ["Bearer lgbk_home"]);
});

// The repository's top is asked for last of all: every setup above that finds a
// key from a folder finds the same one with an entry at the top as well.
describe("from a subfolder, whatever found a key without the entry at the top still finds that one", () => {
  const atTop = () => entryFor(`${origin}/api/mcp/top`, "lgbk_top");
  /** `working`, with the work in a subfolder, which has the case's own entry if it has one, and an entry at the top. */
  const inSubfolder = (t, setup) => {
    const { sb, main } = working(t, { ...setup, own: null });
    const app = folder(main, "packages", "app");
    const file = join(sb.config, ".claude.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    config.projects[main] = { mcpServers: { logbook: atTop() } };
    if (setup.own) config.projects[app] = { mcpServers: { logbook: setup.own() } };
    writeFileSync(file, JSON.stringify(config));
    return { sb, main, app };
  };

  for (const [what, setup, before] of KEYS_KEPT) {
    // Only where nothing at all was found is the top's used; and not past an entry of the folder's own that can't be.
    const want = before ?? (setup.own ? null : "top lgbk_top");
    test(`${what}${want === before ? "" : " before, the top's now"}`, async (t) => {
      const { sb, app } = inSubfolder(t, setup);
      handler = serve(200, BUILD);
      const r = await loadFrom(sb, app, "build", { CLAUDE_CODE_SESSION_ID: STARTED, ...setup.env });
      const [board, key] = want ? want.split(" ") : [];
      assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), want ? [[`/api/harness/${board}/stages/build`, `Bearer ${key}`]] : [], r.stderr);
      assert.equal(r.stdout, want ? BUILD : "");
      assert.deepEqual(evilRequests, []);
    });
  }

  test("a user-scope entry with no key, and no session to go by: the top's", async (t) => {
    const { sb, app } = inSubfolder(t, { session: atTop, user: () => entryFor(`${origin}/api/mcp/user`) });
    handler = serve(200, BUILD);
    await loadFrom(sb, app, "build");
    assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [["/api/harness/top/stages/build", "Bearer lgbk_top"]]);
  });

  test("LOGBOOK_API_KEY and no other entry: the hosted Logbook, not the top's server", async (t) => {
    const { sb, app } = inSubfolder(t, { session: atTop });
    const [stub, asked] = [join(sb.root, "stub.mjs"), join(sb.root, "asked.json")];
    writeFileSync(stub, `import { writeFileSync } from "node:fs";\nglobalThis.fetch = async (url, o) => (writeFileSync(${JSON.stringify(asked)}, JSON.stringify([String(url), o.headers.Authorization])), new Response("# From the stub\\n"));\n`);
    const r = await loadFrom(sb, app, "build", { LOGBOOK_API_KEY: "lgbk_env", LOGBOOK_BOARD: "theirs", NODE_OPTIONS: `--import=${pathToFileURL(stub)}` });
    assert.equal(r.stdout, "# From the stub\n", r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(asked, "utf8")), ["https://www.logbk.dev/api/harness/theirs/stages/build", "Bearer lgbk_env"]);
    assert.deepEqual(requests, []);
  });

  test("the `logbook` command line: its answer when signed in, the top's entry when not", async (t) => {
    const { sb, app } = inSubfolder(t, { session: atTop, file: () => ({ board: "theirs", server: origin }) });
    handler = serve(200, BUILD);
    standIn(sb.bin, sb.cliLog, `cat <<'EOF'\n${JSON.stringify({ board: "theirs", markdown: BUILD, stale: false, fetched_at: "2026-12-23T09:00:00.000Z" })}\nEOF`);
    assert.equal((await loadFrom(sb, app, "build")).stdout, BUILD);
    assert.equal(readFileSync(sb.cliLog, "utf8"), `harness build --board theirs --json --server ${origin}\n`);
    assert.deepEqual(requests, []);
    standIn(sb.bin, sb.cliLog, "exit 2");
    assert.equal((await loadFrom(sb, app, "build")).stdout, BUILD);
    assert.deepEqual(requests.map(({ url, auth }) => [url, auth]), [["/api/harness/theirs/stages/build", "Bearer lgbk_top"]]);
  });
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
  const transcript = join(folder, `${STARTED}.jsonl`);
  const env = { CLAUDE_CODE_SESSION_ID: STARTED, LOGBOOK_BOARD: "logbook" };

  // A good transcript somewhere else, and a symlink to it where Claude Code's would be.
  startSession(sb, sb.project);
  const real = join(sb.root, "real-transcript.jsonl");
  writeFileSync(real, readFileSync(transcript));
  rmSync(transcript);
  symlinkSync(real, transcript);
  assert.equal(sessionFolder([sb.project], sb.config, STARTED), null, "a symlink");
  let r = await loadFrom(sb, outside, "build", env);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /nothing to load \(no-key\)/);

  // A FIFO nobody writes to: opening it would wait for ever.
  rmSync(transcript);
  execFileSync("mkfifo", [transcript]);
  const t0 = Date.now();
  assert.equal(sessionFolder([sb.project], sb.config, STARTED), null, "a FIFO");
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

test("a forked session gets the rules once and a card of its own, which replaces the first session's (LOG-715)", async (t) => {
  const sb = sandbox();
  t.after(sb.cleanup);
  handler = serve(200, `${CORE}\n## Log before building\n\n*rule #9 · v1 · tier: judgement*\n\nNo code without a log.\n\nGate: log-first\n`);
  await start(sb, starting("startup"), mcpEnv());
  remember(SESSION, [{ kind: "claim", ref: "LOG-12", board: "logbook" }, { kind: "lifted" }], { home: sb.home });
  // As Claude Code starts a fork: an id of its own, and nothing that names the session it came from.
  const FORK = "99999999-2222-4333-8444-555555555555";
  const fork = { ...starting("fork"), session_id: FORK, transcript_path: `/projects/-x/${FORK}.jsonl` };
  const r = await start(sb, fork, mcpEnv());
  assert.equal(r.code, 0);
  assert.equal(r.stdout.split(CORE).length - 1, 1, "the rules, once");
  assert.equal(r.stdout.split("# This session\n").length - 1, 1, "one card");
  assert.ok(r.stdout.includes(`**Session id:** \`${FORK}\``) && !r.stdout.includes(SESSION));
  assert.match(r.stdout, /\*\*Forked session:\*\* this card replaces every earlier one/);
  // The first session's claim, and its "no log needed", are not the fork's; its gate is on.
  assert.match(r.stdout, /claimed here:\*\* none/);
  assert.deepEqual([loadSession(FORK, sb.home).gates, loadSession(FORK, sb.home).lifted], [["log-first"], false]);
  assert.deepEqual(loadSession(SESSION, sb.home).logs.map((l) => l.ref), ["LOG-12"]);
  // A copy in the background, with another terminal's id and log in its environment: still its own.
  const copied = { ...mcpEnv(), LOGBOOK_SESSION_ID: "fd-1", LOGBOOK_ITEM: "LOG-7", CLAUDE_JOB_DIR: "/jobs/1" };
  const bg = (await start(sb, fork, copied)).stdout;
  assert.ok(bg.includes(`\`${FORK}\``) && !bg.includes("fd-1") && !bg.includes("LOG-7"), bg);
  // A branch in a terminal with an id of its own goes on under it, with the logs the terminal has, listed.
  remember("fd-1", [{ kind: "claim", ref: "LOG-8", board: "logbook" }], { home: sb.home });
  const branch = (await start(sb, fork, { ...mcpEnv(), LOGBOOK_SESSION_ID: "fd-1" })).stdout;
  assert.match(branch, /\*\*Session id:\*\* `fd-1`/);
  assert.match(branch, /claimed here:\*\* LOG-8\n/);
  assert.match(branch, /\*\*Forked session:\*\*/);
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

// ---------------------------------------------------------------------------
// The core, and the copy of it an export left in the repo

// The core with a rule that asks for the gates, and what `/logbook:harness
// export` really writes for it: CLAUDE.md / AGENTS.md (the notice, the core,
// where the rest is), and the pointer that replaces a retired .claude/CLAUDE.md
// (the notice, no core).
const LOG_FIRST = "\n## Log before building\n\n*rule #9 · v1 · tier: judgement*\n\nNo code without a log.\n\nGate: log-first, closing-check\n";
const GATED = CORE + LOG_FIRST;
const exportOf = (board, core = GATED, retire = []) => planExport({ board, date: "2026-12-06", core: { markdown: core, headers: {} }, stages: {}, retire });
const exportedFor = (board, core) => exportOf(board, core).files.find((f) => f.path === "CLAUDE.md").text;
const EXPORTED = exportedFor("logbook");
const POINTER = exportOf("logbook", GATED, [".claude/CLAUDE.md"]).files.find((f) => f.path === ".claude/CLAUDE.md").text;
const NOTICE_LINE = EXPORTED.split("\n")[0];
// The three lines that mark an export, around a text that is nobody's core.
const MARKED = `${NOTICE_LINE}\n\n# Harness core: Logbook\n\n- Be nice.\n\n---\n\n# The rest of this harness\n`;
const IMPORT = "# Ours\n\n@AGENTS.md\n";

const SAME = (name, as = "Logbook has it now") =>
  `> **Harness core not loaded twice.** This repo's ${name}, exported on 2026-12-06, holds the \`logbook\` board's core exactly as ${as}; follow it there. Each stage's rules still load from Logbook.\n`;
const DIFFERS = (name, which = "live") =>
  `> **Exported copy differs.** The core in this repo's ${name}, exported on 2026-12-06, is not the same as the ${which} one below; follow the one below.\n`;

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

const fence = (open, close = open) => `# Ours\n\n${open}\n@AGENTS.md\n${close}\n`;
const excludes = (v) => JSON.stringify({ claudeMdExcludes: v });
const denies = (...deny) => JSON.stringify({ permissions: { deny } });

// What a session needs in each layout. "same": one line in place of the core.
// "differs": one line, then the core. "load": the core, and not a word more.
const LAYOUTS = [
  ["CLAUDE.md is the export", { "CLAUDE.md": EXPORTED }, "same:CLAUDE.md"],
  ["both files are the export", { "CLAUDE.md": EXPORTED, "AGENTS.md": EXPORTED }, "same:CLAUDE.md"],
  ["CLAUDE.md links to the exported AGENTS.md", { "AGENTS.md": EXPORTED, "CLAUDE.md": { link: "AGENTS.md" } }, "same:CLAUDE.md"],
  ["a real @AGENTS.md import, AGENTS.md exported", { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED }, "same:AGENTS.md"],
  ["a real @./AGENTS.md import, AGENTS.md exported", { "CLAUDE.md": "# Ours\n\n@./AGENTS.md\n", "AGENTS.md": EXPORTED }, "same:AGENTS.md"],
  ["the export with Windows line endings", { "CLAUDE.md": EXPORTED.replace(/\n/g, "\r\n") }, "same:CLAUDE.md"],
  ["the export with blanks at its lines' ends", { "CLAUDE.md": EXPORTED.replace(/\n/g, " \n") }, "same:CLAUDE.md"],
  ["the import right under a heading", { "CLAUDE.md": "# Ours\n@AGENTS.md\n", "AGENTS.md": EXPORTED }, "same:AGENTS.md"],
  ["the export with the team's own notes under it", { "CLAUDE.md": `${EXPORTED}\n# Ours\n\n- Be careful.\n` }, "same:CLAUDE.md"],
  ["the export, and settings that say nothing of agent files", { "CLAUDE.md": EXPORTED, ".claude/settings.json": '{"model":"x","claudeMdExcludes":[]}' }, "same:CLAUDE.md"],

  ["an older export", { "CLAUDE.md": exportedFor("logbook", CORE) }, "differs:CLAUDE.md"],
  ["an older export through the import", { "CLAUDE.md": IMPORT, "AGENTS.md": exportedFor("logbook", CORE) }, "differs:AGENTS.md"],
  ["an export with one rule changed", { "CLAUDE.md": EXPORTED.replace("No code without a log.", "Code as you like.") }, "differs:CLAUDE.md"],
  ["an export with one rule changed, through the import", { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED.replace("No code without a log.", "Code as you like.") }, "differs:AGENTS.md"],
  ["an export with one rule taken out", { "CLAUDE.md": EXPORTED.replace(LOG_FIRST, "") }, "differs:CLAUDE.md"],
  ["an export with its Gate line taken out", { "CLAUDE.md": EXPORTED.replace("Gate: log-first, closing-check\n", "") }, "differs:CLAUDE.md"],
  ["an export with a line added to its core", { "CLAUDE.md": EXPORTED.replace("Flight Deck writes it.\n", "Flight Deck writes it.\n\nNot on Fridays.\n") }, "differs:CLAUDE.md"],
  ["an export with a comment opened on its first line", { "CLAUDE.md": `${EXPORTED.replace(NOTICE_LINE, `${NOTICE_LINE} <!--`)}\n-->\n` }, "differs:CLAUDE.md"],
  ["the marker lines around another text", { "CLAUDE.md": MARKED }, "differs:CLAUDE.md"],
  ["the marker lines around another text, through the import", { "CLAUDE.md": IMPORT, "AGENTS.md": MARKED }, "differs:AGENTS.md"],

  ["an exported AGENTS.md beside a hand-written CLAUDE.md", { "CLAUDE.md": "# Our rules\n", "AGENTS.md": EXPORTED }, "load"],
  ["an exported AGENTS.md and no CLAUDE.md", { "AGENTS.md": EXPORTED }, "load"],
  ["CLAUDE.md links to an export outside the project", { "../outside/CLAUDE.md": EXPORTED, "CLAUDE.md": { link: "../outside/CLAUDE.md" } }, "load"],
  ["the import reaches an export outside the project", { "../outside/AGENTS.md": EXPORTED, "CLAUDE.md": IMPORT, "AGENTS.md": { link: "../outside/AGENTS.md" } }, "load"],
  ["project settings that leave agent files out", { "CLAUDE.md": EXPORTED, ".claude/settings.json": excludes(["**/CLAUDE.md"]) }, "load"],
  ["local settings that leave agent files out", { "CLAUDE.md": EXPORTED, ".claude/settings.local.json": excludes(["/x/**"]) }, "load"],
  ["the person's own settings that leave agent files out", { "CLAUDE.md": EXPORTED, "../claude-config/settings.json": '{"pluginConfigs":{"cc-plugin-agents-md@builtin":{"options":{"instructionFiles":"managed-only"}}}}' }, "load"],
  ["a rule against reading CLAUDE.md", { "CLAUDE.md": EXPORTED, ".claude/settings.json": denies("Read(./CLAUDE.md)") }, "load"],
  ["the person's own rule against reading any Markdown file", { "CLAUDE.md": EXPORTED, "../claude-config/settings.json": denies("Read(**/*.md)") }, "load"],
  ["a rule against reading the AGENTS.md it imports", { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED, ".claude/settings.local.json": denies("Read(AGENTS.md)") }, "load"],
  ["rules against reading other files", { "CLAUDE.md": EXPORTED, ".claude/settings.json": denies("Read(./.env)", "Read(secrets/**)") }, "same:CLAUDE.md"],
  ["settings that can't be read as JSON", { "CLAUDE.md": EXPORTED, ".claude/settings.json": "{ // ours\n" }, "load"],
  ["agent files turned off in the environment", { "CLAUDE.md": EXPORTED }, "load", { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" }],
  ["CLAUDE.md is a link out of the project that comes back into it", { "AGENTS.md": EXPORTED, "../outside/back.md": { link: "../project/AGENTS.md" }, "CLAUDE.md": { link: "../outside/back.md" } }, "load"],
  ["settings that turn agent files off in the environment", { "CLAUDE.md": EXPORTED, ".claude/settings.json": '{"env":{"CLAUDE_CODE_DISABLE_CLAUDE_MDS":"1"}}' }, "load"],
  ["an export in a file over the size that is read", { "CLAUDE.md": `${EXPORTED}\n${" ".repeat(4 * 1024 * 1024)}` }, "load"],
  ["the import in a file over the size that is read", { "CLAUDE.md": `${IMPORT}\n${" ".repeat(4 * 1024 * 1024)}`, "AGENTS.md": EXPORTED }, "load"],
  ["the import of a file over the size that is read", { "CLAUDE.md": IMPORT, "AGENTS.md": `${EXPORTED}\n${" ".repeat(4 * 1024 * 1024)}` }, "load"],
  ["the import inside an HTML block", { "CLAUDE.md": fence("<details>", "</details>"), "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a code span over three lines", { "CLAUDE.md": fence("`one", "two`"), "AGENTS.md": EXPORTED }, "load"],
  ["the import in a CLAUDE.md that links to another folder's file", { "docs/ours.md": IMPORT, "CLAUDE.md": { link: "docs/ours.md" }, "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a ``` fence", { "CLAUDE.md": fence("```"), "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a ~~~ fence", { "CLAUDE.md": fence("~~~"), "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a single-line HTML comment", { "CLAUDE.md": "# Ours\n\n<!-- @AGENTS.md -->\n", "AGENTS.md": EXPORTED }, "load"],
  ["the import inside a multi-line HTML comment", { "CLAUDE.md": fence("<!--", "-->"), "AGENTS.md": EXPORTED }, "load"],
  ["the import in inline code", { "CLAUDE.md": "# Ours\n\n`@AGENTS.md`\n", "AGENTS.md": EXPORTED }, "load"],
  ["the import mid-sentence", { "CLAUDE.md": "# Ours\n\nSee @AGENTS.md for more.\n", "AGENTS.md": EXPORTED }, "load"],
  ["an import of docs/AGENTS.md", { "CLAUDE.md": "@docs/AGENTS.md\n", "docs/AGENTS.md": EXPORTED, "AGENTS.md": EXPORTED }, "load"],
  ["the import past 64 KB", { "CLAUDE.md": `# Ours\n\n${"- a long rule, kept by hand.\n".repeat(3_000)}\n@AGENTS.md\n`, "AGENTS.md": EXPORTED }, "load"],
  ["another board's export", { "CLAUDE.md": exportedFor("pantry") }, "load"],
  ["another board's export through the import", { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": exportedFor("pantry") }, "load"],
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
  ["a FIFO named .claude/settings.json", { "CLAUDE.md": "# Ours\n", ".claude/settings.json": { fifo: true } }, "load"],
  ["a hand-written CLAUDE.md", { "CLAUDE.md": "# Our rules\n\n- Be careful.\n" }, "load"],
];

/** Where Claude Code keeps the transcript of a session that is in `folder` now. */
const transcriptIn = (sb, folder) => join(sb.config, "projects", projectDirName(realpathSync(folder)), `${SESSION}.jsonl`);

/** A session's start in a sandbox: what it printed, and the gates it left behind. `input` says what else than a start in the project folder the hook was told. */
async function startIn(sb, env, input = {}) {
  const t0 = Date.now();
  const r = await start(sb, { ...starting("startup"), cwd: sb.project, transcript_path: transcriptIn(sb, sb.project), ...input }, env);
  assert.equal(r.code, 0);
  assert.ok(Date.now() - t0 < 6_000, "the session was held up");
  return { text: r.stdout, gates: loadSession(SESSION, sb.home).gates };
}

/** What a start prints when the core is `core` and there is no copy, split at the card. */
function split(text) {
  const at = text.indexOf("# This session\n");
  assert.ok(at > 0, text);
  return { before: text.slice(0, at), card: text.slice(at) };
}

/** `got` against `plain`, the same start with no copy: the same gates and card always, and the core as `want` says. */
function compare(got, plain, want, { as, which } = {}) {
  assert.deepEqual(plain.gates, ["log-first", "closing-check"]);
  assert.deepEqual(got.gates, plain.gates, "the gates");
  const [is, name] = want.split(":");
  const { before, card } = split(plain.text);
  assert.match(card, /\*\*Log first:\*\*/);
  assert.equal(got.text, { same: () => `${SAME(name, as)}\n${card}`, differs: () => `${DIFFERS(name, which)}\n${before}${card}`, load: () => plain.text }[is]());
}

describe("the core and the copy an export left in the repo", () => {
  let plain;
  const bare = async () => {
    const sb = sandbox();
    try {
      return await startIn(sb, mcpEnv());
    } finally {
      sb.cleanup();
    }
  };

  for (const [name, files, want, env] of LAYOUTS) {
    test(`${name}: ${want}`, async (t) => {
      const sb = sandbox();
      t.after(sb.cleanup);
      handler = serve(200, GATED, { ETag: '"c1"' });
      plain ??= await bare();
      assert.ok(plain.text.startsWith(`${GATED}\n# This session\n`));
      layOut(sb, files);
      requests = [];
      compare(await startIn(sb, { ...mcpEnv(), ...env }), plain, want);
      // Fetched and cached like any core, whatever the repo holds.
      assert.deepEqual(requests.map((r) => r.url), ["/api/harness/logbook/core"]);
      assert.equal(JSON.parse(readFileSync(sb.cacheFile(), "utf8")).markdown, GATED);
    });
  }

  test("with no key, or no board, an exported CLAUDE.md changes nothing: not a word, no request", async (t) => {
    const sb = sandbox();
    t.after(sb.cleanup);
    layOut(sb, { "CLAUDE.md": EXPORTED });
    requests = [];
    assert.equal((await start(sb, starting("startup"), {})).stdout, "");
    assert.equal((await start(sb, starting("startup"), { MCP_URL: `${origin}/api/mcp`, MCP_KEY: KEY })).stdout, "");
    assert.deepEqual(requests, []);
  });

  // A refusal, then an answer of 304: the cached copy stands in for the live core, then is confirmed as it.
  for (const [name, files, want] of [
    ["the export", { "CLAUDE.md": EXPORTED }, "same:CLAUDE.md"],
    ["the export through the import", { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED }, "same:AGENTS.md"],
    ["an older export", { "CLAUDE.md": exportedFor("logbook", CORE) }, "differs:CLAUDE.md"],
    ["the marker lines around another text", { "CLAUDE.md": MARKED }, "differs:CLAUDE.md"],
  ]) {
    test(`a cached core against ${name}: ${want}`, async (t) => {
      const [sb, other] = [sandbox(), sandbox()];
      t.after(sb.cleanup);
      t.after(other.cleanup);
      layOut(sb, files);
      handler = serve(200, GATED, { ETag: '"c1"' });
      for (const s of [sb, other]) await startIn(s, mcpEnv());
      // One date for both caches, so the two starts can be compared word for word.
      for (const s of [sb, other]) writeFileSync(s.cacheFile(), JSON.stringify({ ...JSON.parse(readFileSync(s.cacheFile(), "utf8")), fetched_at: "2026-12-08T09:00:00.000Z" }));
      handler = serve(401);
      const [got, plain] = [await startIn(sb, mcpEnv()), await startIn(other, mcpEnv())];
      const reason = plain.text.match(/\(stale\)\.\*\* (.+), so these rules may be out of date\.\n/)[1];
      compare(got, plain, want, { as: `the cached copy from 2026-12-08 09:00 UTC has it (stale: ${reason}, so these rules may be out of date)`, which: "cached" });
      handler = serve(304);
      const [now, bareNow] = [await startIn(sb, mcpEnv()), await startIn(other, mcpEnv())];
      compare(now, bareNow, want);
    });
  }

  test("nothing served and nothing cached: the file is not taken for the core, whatever it holds", async (t) => {
    for (const files of [{ "CLAUDE.md": EXPORTED }, { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED }, { "CLAUDE.md": MARKED }]) {
      const sb = sandbox();
      t.after(sb.cleanup);
      layOut(sb, files);
      handler = serve(503);
      const { text, gates } = await startIn(sb, mcpEnv());
      assert.match(text, /^> \*\*Harness unavailable\.\*\*[^\n]+\n\n# This session\n/);
      assert.deepEqual(gates, [], "no gate is read from the file");
    }
  });

  test("a board whose core is empty now: the card alone, as with no copy", async (t) => {
    const sb = sandbox();
    t.after(sb.cleanup);
    layOut(sb, { "CLAUDE.md": EXPORTED });
    handler = serve(200, EMPTY_CORE);
    const { text, gates } = await startIn(sb, mcpEnv());
    assert.ok(text.startsWith("# This session\n"), text);
    assert.deepEqual(gates, []);
  });

  test("through the command line: the same three answers, with the gates and the card", async (t) => {
    const env = { LOGBOOK_BOARD: "logbook" };
    for (const [files, want] of [
      [{ "CLAUDE.md": EXPORTED }, "same:CLAUDE.md"],
      [{ "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED }, "same:AGENTS.md"],
      [{ "CLAUDE.md": exportedFor("logbook", CORE) }, "differs:CLAUDE.md"],
      [{ "CLAUDE.md": MARKED }, "differs:CLAUDE.md"],
      [{ "CLAUDE.md": "# Ours\n", "AGENTS.md": EXPORTED }, "load"],
    ])
      for (const stale of [false, true]) {
        const [sb, other] = [sandbox(), sandbox()];
        t.after(sb.cleanup);
        t.after(other.cleanup);
        for (const s of [sb, other]) signedIn(s, answer({ markdown: GATED, stale }));
        layOut(sb, files);
        const [got, plain] = [await startIn(sb, env), await startIn(other, env)];
        assert.match(plain.text, /logbook call pull_item/);
        compare(got, plain, want, stale ? { as: "the cached copy from 2026-12-23 09:00 UTC has it (stale: Logbook could not be reached, so these rules may be out of date)", which: "cached" } : {});
      }
  });

  // Which folder's CLAUDE.md the session reads: the hook's `cwd` and `transcript_path` say, and CLAUDE_PROJECT_DIR stays where it started.
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { stdio: ["ignore", "pipe", "ignore"] });
  /** The sandbox's project as a repo whose main checkout holds the current export, and a worktree of it at `at`. */
  const withWorktree = (sb, at, files = {}) => {
    git(sb.project, "init", "-q", "-b", "main");
    git(sb.project, "commit", "-q", "--allow-empty", "-m", "before the export");
    git(sb.project, "worktree", "add", "-q", "--detach", at);
    layOut(sb, { "CLAUDE.md": EXPORTED, ...files });
    return at;
  };
  const both = async (t, prepare, env = mcpEnv()) => {
    const [sb, other] = [sandbox(), sandbox()];
    t.after(sb.cleanup);
    t.after(other.cleanup);
    handler = serve(200, GATED, { ETag: '"c1"' });
    // `project`: the folder the session is started in, when that isn't the sandbox's own.
    const { input, project = sb.project } = prepare(sb) ?? {};
    const box = { ...sb, project };
    return { sb, got: await startIn(box, env, input), plain: await startIn(other, env), again: (more) => startIn(box, env, more) };
  };

  for (const where of ["inside the project, under .claude/worktrees", "beside the project"])
    test(`a session that went into a worktree ${where}, cut before the export: the core; back in the project: one line`, async (t) => {
      let at;
      const { sb, got, plain, again } = await both(t, (box) => {
        at = withWorktree(box, where.startsWith("inside") ? join(box.project, ".claude", "worktrees", "a") : join(box.root, "a"));
        return { input: { source: "compact", cwd: at, transcript_path: transcriptIn(box, at) } };
      });
      compare(got, plain, "load");
      // Its shell went back with a `cd`, and the session didn't: it still reads the worktree's CLAUDE.md. And the other way round.
      compare(await again({ source: "compact", transcript_path: transcriptIn(sb, at) }), plain, "load");
      compare(await again({ source: "compact", cwd: at }), plain, "load");
      compare(await again({ source: "compact" }), plain, "same:CLAUDE.md");
      mkdirSync(join(sb.project, "src"));
      compare(await again({ source: "compact", cwd: join(sb.project, "src") }), plain, "same:CLAUDE.md");
    });

  test("a session in another repo inside the project, above it, or in a worktree git doesn't know: the core", async (t) => {
    for (const at of ["vendor/theirs", ".claude/worktrees/by-a-hook", ".."]) {
      const { got, plain } = await both(t, (sb) => {
        layOut(sb, { "CLAUDE.md": EXPORTED });
        const cwd = join(sb.project, at);
        mkdirSync(cwd, { recursive: true });
        if (at.startsWith("vendor")) git(cwd, "init", "-q");
        return { input: { cwd } };
      });
      compare(got, plain, "load");
    }
  });

  test("a hook's input with no folder in it, or one that isn't there: the core", async (t) => {
    for (const cwd of [undefined, null, 7, "", "project", "/no/such/folder"]) {
      const { got, plain } = await both(t, (sb) => (layOut(sb, { "CLAUDE.md": EXPORTED }), { input: { cwd } }));
      compare(got, plain, "load");
    }
  });

  test("a hook's input with no transcript, or one that isn't where this folder's are kept: the core", async (t) => {
    const { sb, got, plain, again } = await both(t, (box) => (layOut(box, { "CLAUDE.md": EXPORTED }), {}));
    compare(got, plain, "same:CLAUDE.md");
    const own = transcriptIn(sb, sb.project);
    for (const transcript_path of [undefined, null, 7, "", "projects", own.slice(1), dirname(own), `${own}.txt`, join(sb.config, "elsewhere", `${SESSION}.jsonl`)])
      compare(await again({ transcript_path }), plain, "load");
  });

  test("the transcripts' folder is named by hand: its name doesn't say where the session is, so the core", async (t) => {
    const env = { ...mcpEnv(), CLAUDE_CODE_PROJECT_DIR_NAME: "work" };
    const { got, plain } = await both(t, (sb) => (layOut(sb, { "CLAUDE.md": EXPORTED }), { input: { transcript_path: join(sb.config, "projects", "work", `${SESSION}.jsonl`) } }), env);
    compare(got, plain, "load");
  });

  // What Claude Code 2.1.358 gives each kind of fork: --fork-session, /branch and a copy in the background, from the
  // folder it is in, then a copy whose transcripts' folder another terminal named. Each reads CLAUDE.md anew.
  test("a forked session gets the core once: from the export, or printed where the export can't be counted on (LOG-715)", async (t) => {
    const id = "99999999-2222-4333-8444-555555555555";
    const forked = (sb, folder) => ({ source: "fork", session_id: id, transcript_path: join(dirname(transcriptIn(sb, folder)), `${id}.jsonl`) });
    for (const [what, env, want, folder] of [
      ["in the terminal", {}, "same:CLAUDE.md"],
      ["in the background", { CLAUDE_JOB_DIR: "/jobs/1", LOGBOOK_SESSION_ID: "fd-1" }, "same:CLAUDE.md"],
      ["in the background, with the name another terminal gave", { CLAUDE_JOB_DIR: "/jobs/1", CLAUDE_CODE_PROJECT_DIR_NAME: "work" }, "load", "work"],
      ["in the terminal, with a name of its own", { CLAUDE_CODE_PROJECT_DIR_NAME: "work" }, "load", "work"],
    ]) {
      const [sb, other] = [sandbox(), sandbox()];
      t.after(sb.cleanup);
      t.after(other.cleanup);
      handler = serve(200, GATED);
      layOut(sb, { "CLAUDE.md": EXPORTED });
      const input = { ...forked(sb, sb.project), ...(folder ? { transcript_path: join(sb.config, "projects", folder, `${id}.jsonl`) } : {}) };
      const print = async (box, starts) => (await start(box, { ...starting("fork"), cwd: box.project, ...starts }, { ...mcpEnv(), ...env })).stdout;
      const [got, plain] = [await print(sb, input), split(await print(other, forked(other, other.project)))];
      assert.equal(got, want === "load" ? plain.before + plain.card : `${SAME("CLAUDE.md")}\n${plain.card}`, what);
      assert.ok(plain.card.includes(`\`${id}\``) && !got.includes("fd-1"), what);
      assert.deepEqual(loadSession(id, sb.home).gates, ["log-first", "closing-check"], what);
    }
  });

  test("an ordinary start in a folder with dots, spaces or an accent, a long one, or through a link: one line", async (t) => {
    const deep = join(...Array.from({ length: 5 }, (_, i) => `${"long-folder-name-".repeat(3)}${i}`));
    for (const name of [".config/app.v2.1", "my app (two)", "my_app", "caf\u00e9", "cafe\u0301-2", deep]) {
      const { got, plain } = await both(t, (sb) => {
        const project = join(sb.root, name);
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, "CLAUDE.md"), EXPORTED);
        return { project };
      });
      compare(got, plain, "same:CLAUDE.md");
    }
    // Claude Code names the folder a link leads to, and `cwd` may be either.
    for (const real of [false, true]) {
      const { got, plain } = await both(t, (sb) => {
        layOut(sb, { "CLAUDE.md": EXPORTED });
        const project = join(sb.root, "link");
        symlinkSync(sb.project, project);
        return { project, input: real ? { cwd: realpathSync(project) } : {} };
      });
      compare(got, plain, "same:CLAUDE.md");
    }
  });

  test("a linked CLAUDE.md, or an import, while the session is in a folder below: the core", async (t) => {
    for (const files of [{ "AGENTS.md": EXPORTED, "CLAUDE.md": { link: "AGENTS.md" } }, { "CLAUDE.md": IMPORT, "AGENTS.md": EXPORTED }]) {
      const { got, plain } = await both(t, (sb) => (layOut(sb, { ...files, "src/a.js": "" }), { input: { cwd: join(sb.project, "src") } }));
      compare(got, plain, "load");
    }
  });

  test("a session started in a worktree that holds the export: one line, unless the main checkout's local settings may leave it out", async (t) => {
    for (const [files, want] of [
      [{ ".claude/settings.local.json": '{"model":"x"}' }, "same:CLAUDE.md"],
      [{ ".claude/settings.local.json": excludes(["**/CLAUDE.md"]) }, "load"],
    ]) {
      const { got, plain } = await both(t, (sb) => {
        const at = withWorktree(sb, join(sb.root, "a"), files);
        writeFileSync(join(at, "CLAUDE.md"), EXPORTED);
        return { project: at };
      });
      compare(got, plain, want);
    }
  });

  test("a session started in a folder of a checkout: the local settings at the checkout's top count too", async (t) => {
    for (const [value, want] of [[[], "same:CLAUDE.md"], [["**/CLAUDE.md"], "load"]]) {
      const { got, plain } = await both(t, (sb) => {
        git(sb.project, "init", "-q");
        layOut(sb, { "app/CLAUDE.md": EXPORTED, ".claude/settings.local.json": excludes(value) });
        const at = join(sb.project, "app");
        return { project: at };
      });
      compare(got, plain, want);
    }
  });

  test("a linked checkout whose main one can't be found: where its local settings are isn't known, so the core", async (t) => {
    const { got, plain } = await both(t, (sb) => layOut(sb, { "CLAUDE.md": EXPORTED, ".git": "gitdir: /no/such/repo/.git/worktrees/a\n" }));
    compare(got, plain, "load");
  });

  test("a project in a session's scratchpad, or under .artifact-work: the core", async (t) => {
    for (const name of ["scratchpad", ".artifact-work"]) {
      const { got, plain } = await both(t, (sb) => {
        const at = join(sb.root, name, "repo");
        mkdirSync(at, { recursive: true });
        writeFileSync(join(at, "CLAUDE.md"), EXPORTED);
        return { project: at };
      });
      compare(got, plain, "load");
    }
  });

  test("a core with an HTML comment in it: Claude Code drops one from a CLAUDE.md, so the core", async (t) => {
    const noted = GATED.replace("Flight Deck writes it.\n", "Flight Deck writes it.\n\n<!-- And nobody else. -->\n");
    const { sb } = await both(t, () => {});
    layOut(sb, { "CLAUDE.md": exportedFor("logbook", noted) });
    handler = serve(200, noted);
    const { text, gates } = await startIn(sb, mcpEnv());
    assert.ok(text.startsWith(`${noted}\n# This session\n`), text);
    assert.deepEqual(gates, ["log-first", "closing-check"]);
  });

  test("run by hand it is the core, whatever folder that is in, and a stage still loads from Logbook", async (t) => {
    const sb = sandbox();
    t.after(sb.cleanup);
    layOut(sb, { "CLAUDE.md": EXPORTED });
    handler = serve(200, GATED);
    assert.equal((await load(sb, "core", mcpEnv())).stdout, GATED);
    // Another event's input is no start either.
    assert.equal((await start(sb, { ...starting("startup"), cwd: sb.project, transcript_path: transcriptIn(sb, sb.project), hook_event_name: "PreToolUse" }, mcpEnv())).stdout, GATED);
    requests = [];
    handler = serve(200, BUILD, { ETag: '"b1"' });
    assert.equal((await load(sb, "build", mcpEnv())).stdout, BUILD);
    assert.equal(requests[0].url, "/api/harness/logbook/stages/build");
  });

  test("a core at its budget, an older copy and the card fit a session's start", async (t) => {
    const sb = sandbox();
    t.after(sb.cleanup);
    const full = GATED.replace("Flight Deck writes it.", `Flight Deck writes it. ${"w ".repeat((8_000 - GATED.length - 1) / 2)}`);
    layOut(sb, { "CLAUDE.md": EXPORTED });
    handler = serve(200, full);
    const { text } = await startIn(sb, mcpEnv());
    assert.ok(text.includes(full) && text.startsWith(DIFFERS("CLAUDE.md")));
    assert.ok(text.length < 10_000, String(text.length));
  });
});
