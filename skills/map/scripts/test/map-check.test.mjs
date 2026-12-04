// End-to-end cases for the map-check command line: real git repositories in a
// temp directory, the working tree versus `--ref`, exit codes, and output.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { baseMap, toInput, node, tag } from "./fixtures.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "map-check.mjs");
const ROOT = ".logbook/map";

let scratch;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "map-check-test-"));
});
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function write(repo, path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

// Write a fixture map and its source files into `repo`.
function writeMap(repo, map) {
  const input = toInput(map);
  for (const f of map.files) write(repo, f, `// ${f}\n`);
  if (input.manifest !== null) write(repo, `${ROOT}/map.json`, input.manifest);
  for (const n of input.nodes) write(repo, `${ROOT}/nodes/${n.name}`, n.text);
  for (const f of input.flows) write(repo, `${ROOT}/flows/${f.name}`, f.text);
}

let counter = 0;
function newRepo(map = baseMap()) {
  const repo = join(scratch, `repo-${++counter}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  if (map) writeMap(repo, map);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init", "--allow-empty");
  return repo;
}

function check(args, cwd = scratch) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function checkJson(args, cwd) {
  const r = check([...args, "--json"], cwd);
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    assert.fail(`not JSON (exit ${r.code}): ${r.stdout}\n${r.stderr}`);
  }
  return { ...r, json };
}

describe("working tree", () => {
  test("a clean map exits 0 with full coverage", () => {
    const repo = newRepo();
    const r = checkJson([repo]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.ref, null);
    assert.deepEqual(r.json.errors, []);
    assert.deepEqual(r.json.drift, []);
    assert.deepEqual(r.json.coverage, { claimed: 8, total: 8, percent: 100 });
    assert.equal(r.json.exitCode, 0);
  });

  test("defaults to the current directory, and accepts a subdirectory of the repo", () => {
    const repo = newRepo();
    assert.equal(check([], repo).code, 0);
    assert.equal(check([join(repo, "lib")]).code, 0);
  });

  test("a new file not yet added to git counts (the check runs before commit); a gitignored one does not", () => {
    const repo = newRepo();
    write(repo, ".gitignore", "*.log\n");
    git(repo, "add", ".gitignore");
    git(repo, "commit", "-q", "-m", "ignore");
    write(repo, "lib/new.ts", "x\n");
    write(repo, "debug.log", "x\n");
    const r = checkJson([repo]);
    assert.equal(r.code, 2);
    assert.deepEqual(r.json.drift.map((d) => `${d.code} ${d.path}`), ["unclaimed .gitignore", "unclaimed lib/new.ts"]);
  });

  test("a tracked file deleted from disk is gone, so a path that claimed only it is dead", () => {
    const repo = newRepo();
    unlinkSync(join(repo, "app/api/items/route.ts"));
    const r = checkJson([repo]);
    assert.equal(r.code, 2);
    assert.deepEqual(r.json.drift.map((d) => `${d.code} ${d.pattern}`), ["dead app/api/items/route.ts"]);
  });

  test("uncommitted edits to map files are what gets checked", () => {
    const repo = newRepo();
    const m = baseMap();
    m.nodes.stripe.band = "nowhere";
    write(repo, `${ROOT}/nodes/stripe.json`, JSON.stringify(m.nodes.stripe, null, 2) + "\n");
    const r = checkJson([repo]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.errors.map((e) => e.code), ["unknown-band"]);
  });

  test("file names with spaces and non-ASCII characters", () => {
    const m = baseMap();
    m.files.push("lib/my file ü.ts");
    m.nodes["items-module"].paths.push("lib/my file ü.ts");
    const repo = newRepo(m);
    const r = checkJson([repo]);
    assert.equal(r.code, 0, JSON.stringify(r.json.drift));
    write(repo, "lib/other ö.txt", "x\n");
    const r2 = checkJson([repo]);
    assert.deepEqual(r2.json.drift.map((d) => d.path), ["lib/other ö.txt"]);
  });

  test("a repo with no map exits 1", () => {
    const repo = newRepo(null);
    write(repo, "a.ts", "x\n");
    const r = checkJson([repo]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.errors.map((e) => e.code), ["missing-manifest"]);
  });
});

describe("--ref", () => {
  test("checks the map at a ref, ignoring the working tree", () => {
    const repo = newRepo();
    write(repo, "lib/new.ts", "x\n"); // drift in the working tree only
    assert.equal(check([repo]).code, 2);
    const r = checkJson([repo, "--ref", "HEAD"]);
    assert.equal(r.code, 0);
    assert.equal(r.json.ref, "HEAD");
  });

  test("checks a branch that is not checked out", () => {
    const repo = newRepo();
    git(repo, "checkout", "-q", "-b", "feature");
    const m = baseMap();
    m.nodes["items-api"].uses.push({ to: "queue", how: "emits" });
    write(repo, `${ROOT}/nodes/items-api.json`, JSON.stringify(m.nodes["items-api"], null, 2) + "\n");
    write(repo, "lib/worker.ts", "x\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "feature");
    git(repo, "checkout", "-q", "main");

    assert.equal(check([repo]).code, 0);
    const r = checkJson([repo, "--ref", "feature"]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.errors.map((e) => `${e.code} ${e.id}`), ["unknown-node queue"]);
    assert.deepEqual(r.json.drift.map((d) => `${d.code} ${d.path}`), ["unclaimed lib/worker.ts"]);
  });

  test("checks an older commit", () => {
    const repo = newRepo();
    git(repo, "rm", "-q", "lib/items.ts");
    git(repo, "commit", "-q", "-m", "remove");
    assert.equal(check([repo]).code, 2); // lib/items.ts is now a dead path
    assert.equal(check([repo, "--ref", "HEAD~1"]).code, 0);
    assert.equal(check([repo, "--ref=HEAD~1"]).code, 0);
  });

  test("a ref with no map exits 1", () => {
    const repo = newRepo(null);
    write(repo, "a.ts", "x\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "a");
    assert.equal(check([repo, "--ref", "HEAD"]).code, 1);
  });

  test("an unknown ref cannot run: exit 3 and a message on stderr", () => {
    const repo = newRepo();
    const r = check([repo, "--ref", "no-such-branch"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /no-such-branch/);
  });
});

describe("--with (stitched check)", () => {
  // The primary repo: the base map plus a `brain` service in another repo,
  // called at the brain map's `chat-api` node.
  function primaryMap(at = "chat-api") {
    const m = baseMap();
    m.manifest = { version: 1, title: "demo", repo: "acme/demo", bands: m.manifest.bands, ignore: m.manifest.ignore };
    m.nodes.brain = node("brain", { kind: "service", band: "external", order: 20 });
    tag(m, "brain", { repo: "acme/brain" });
    m.nodes["items-module"].uses.push({ to: "brain", how: "calls", at });
    return m;
  }
  function brainRepo(repo = "acme/brain") {
    const m = baseMap();
    m.manifest = { version: 1, title: "brain", ...(repo ? { repo } : {}), bands: m.manifest.bands, ignore: m.manifest.ignore };
    m.nodes["chat-api"] = node("chat-api", { kind: "route", band: "routes", paths: ["app/api/chat.ts"] });
    m.files.push("app/api/chat.ts");
    return newRepo(m);
  }

  test("an at that names a node in the other repo's map is clean", () => {
    const repo = newRepo(primaryMap());
    const brain = brainRepo();
    const r = checkJson([repo, "--with", brain]);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.deepEqual(r.json.with, [brain]);
    assert.deepEqual(r.json.info, []);
  });

  test("an at that names nothing there is drift; without --with it is not checked", () => {
    const repo = newRepo(primaryMap("chat-endpoint"));
    const brain = brainRepo();
    assert.equal(check([repo]).code, 0);
    const r = checkJson([repo, "--with", brain]);
    assert.equal(r.code, 2);
    assert.deepEqual(r.json.drift.map((d) => `${d.code} ${d.id}`), ["unknown-remote-node chat-endpoint"]);
    assert.match(check([repo, "--with", brain]).stdout, /unknown-remote-node|chat-endpoint/);
  });

  test("--with is repeatable, accepts --with=<path>, and two maps of one repo are an error", () => {
    const repo = newRepo(primaryMap());
    const a = brainRepo();
    const b = brainRepo();
    const r = checkJson([repo, "--with", a, `--with=${b}`]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.errors.map((e) => e.code), ["duplicate-repo"]);
  });

  test("a loaded map for another repo leaves this service unloaded: info", () => {
    const repo = newRepo(primaryMap());
    const other = brainRepo("acme/other");
    const r = checkJson([repo, "--with", other]);
    assert.equal(r.code, 0);
    assert.deepEqual(r.json.info.map((i) => i.code), ["repo-not-loaded"]);
  });

  test("with --ref, the primary is read at the ref and --with maps from their working trees", () => {
    const repo = newRepo(primaryMap("chat-endpoint"));
    const brain = brainRepo();
    // fix the at in the working tree only; the ref still has the bad one
    const fixed = primaryMap("chat-api");
    write(repo, `${ROOT}/nodes/items-module.json`, JSON.stringify(fixed.nodes["items-module"], null, 2) + "\n");
    assert.equal(check([repo, "--with", brain]).code, 0);
    assert.equal(check([repo, "--ref", "HEAD", "--with", brain]).code, 2);
    // and the brain's uncommitted map counts
    write(brain, `${ROOT}/nodes/chat-endpoint.json`, JSON.stringify(node("chat-endpoint", { kind: "route", band: "routes" }), null, 2) + "\n");
    assert.equal(check([repo, "--ref", "HEAD", "--with", brain]).code, 0);
  });

  test("--with a path that is not a git repo, or has no map, cannot run: exit 3", () => {
    const repo = newRepo(primaryMap());
    const dir = join(scratch, "plain-dir");
    mkdirSync(dir, { recursive: true });
    assert.equal(check([repo, "--with", dir]).code, 3);
    const empty = newRepo(null);
    const r = check([repo, "--with", empty]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /no map/);
    assert.equal(check([repo, "--with"]).code, 3);
  });
});

describe("command line", () => {
  test("not a git repository: exit 3", () => {
    const dir = join(scratch, "not-a-repo");
    mkdirSync(dir);
    assert.equal(check([dir]).code, 3);
  });

  test("unknown flag: exit 3", () => {
    const repo = newRepo();
    assert.equal(check([repo, "--frobnicate"]).code, 3);
  });

  test("--help exits 0", () => {
    const r = check(["--help"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /--ref/);
    assert.match(r.stdout, /--with/);
    assert.match(r.stdout, /--ref applies to this repo only/);
  });

  test("the text report names each finding and the result", () => {
    const repo = newRepo();
    write(repo, "lib/new.ts", "x\n");
    const r = check([repo]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /unclaimed\s+lib\/new\.ts/);
    assert.match(r.stdout, /coverage 88\.9% \(8 of 9 files\)/);
    assert.match(r.stdout, /drift/i);
  });

  test("the text report on a clean map is short", () => {
    const repo = newRepo();
    const r = check([repo]);
    assert.equal(r.code, 0);
    assert.ok(r.stdout.trim().split("\n").length <= 3, r.stdout);
    assert.match(r.stdout, /clean/);
  });

  test("the text report counts top-level nodes with no area", () => {
    const m = baseMap();
    m.manifest = { version: 1, title: "demo", bands: m.manifest.bands, features: [{ id: "items", title: "Items" }], ignore: m.manifest.ignore };
    tag(m, "items-api", { feature: "items" });
    const r = check([newRepo(m)]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /areas: 4 of 5 top-level nodes have no area/);
    assert.match(r.stdout, /no-area\s+nodes\/stripe\.json/);
  });
});
