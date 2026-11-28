// End-to-end cases for the map-check command line: real git repositories in a
// temp directory, the working tree versus `--ref`, exit codes, and output.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { baseMap, toInput } from "./fixtures.mjs";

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
});
