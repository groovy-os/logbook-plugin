// The draft command lines: check, save (atomic), path, list. Real files in a
// temp directory; HOME is pointed there so nothing touches the real one.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readyDraft } from "./fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, "..", "draft-check.mjs");
const DRAFT = join(HERE, "..", "draft.mjs");

let scratch;
let home;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "ideate-draft-test-"));
  home = join(scratch, "home");
  mkdirSync(home);
});
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(script, args, { input, env = {}, cwd = scratch } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const text = (v) => JSON.stringify(v, null, 2) + "\n";

function repo(name, remote) {
  const dir = join(scratch, name);
  mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir });
  return dir;
}

describe("draft-check", () => {
  test("a valid draft exits 0; an invalid one 1; a missing file 3", () => {
    const ok = join(scratch, "ok.json");
    writeFileSync(ok, text(readyDraft()));
    assert.equal(run(CHECK, [ok]).code, 0);
    const bad = join(scratch, "bad.json");
    writeFileSync(bad, text({ ...readyDraft(), status: "done" }));
    const r = run(CHECK, [bad]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /status/);
    assert.equal(run(CHECK, [join(scratch, "nope.json")]).code, 3);
    assert.equal(run(CHECK, []).code, 3);
  });

  test("--json prints the findings", () => {
    const ok = join(scratch, "ok2.json");
    writeFileSync(ok, text(readyDraft()));
    const r = run(CHECK, [ok, "--json"]);
    assert.deepEqual(JSON.parse(r.stdout), { file: ok, exitCode: 0, errors: [], warnings: [] });
  });
});

describe("draft save", () => {
  test("validates, then writes atomically in the JSON.stringify(value, null, 2) layout", () => {
    const path = join(scratch, "save", "a", "draft.json");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(readyDraft()) });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(path, "utf8"), text(readyDraft()));
    // no temp file left behind
    assert.deepEqual(readdirSync(dirname(path)), ["draft.json"]);
  });

  test("an invalid draft is refused and the file on disk is unchanged", () => {
    const path = join(scratch, "save2", "draft.json");
    assert.equal(run(DRAFT, ["save", path], { input: JSON.stringify(readyDraft()) }).code, 0);
    const before = readFileSync(path, "utf8");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify({ ...readyDraft(), depth: "medium" }) });
    assert.equal(r.code, 1);
    assert.match(r.stderr + r.stdout, /depth/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.deepEqual(readdirSync(dirname(path)), ["draft.json"]);
  });

  test("warnings do not stop a save", () => {
    const path = join(scratch, "save3", "draft.json");
    const d = readyDraft();
    d.plan.logs[0].size = "XL";
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(d) });
    assert.equal(r.code, 0);
    assert.match(r.stderr, /xl-log/);
    assert.ok(existsSync(path));
  });

  test("not JSON on stdin: exit 1, nothing written", () => {
    const path = join(scratch, "save4", "draft.json");
    assert.equal(run(DRAFT, ["save", path], { input: "{ nope" }).code, 1);
    assert.ok(!existsSync(path));
  });
});

describe("draft path and list", () => {
  test("path: under ~/.logbook/ideate/<repo name>/<slug>/, the repo name from the remote", () => {
    const dir = repo("checkout-with-odd-name", "https://github.com/acme/pantry.git");
    const r = run(DRAFT, ["path", "pdf-invoices"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), join(home, ".logbook", "ideate", "pantry", "pdf-invoices", "draft.json"));
  });

  test("path: the directory name when there is no remote; LOGBOOK_DRAFT wins", () => {
    const dir = repo("no-remote");
    assert.equal(run(DRAFT, ["path", "x"], { cwd: dir }).stdout.trim(), join(home, ".logbook", "ideate", "no-remote", "x", "draft.json"));
    assert.equal(run(DRAFT, ["path", "x"], { cwd: dir, env: { LOGBOOK_DRAFT: "/tmp/given.json" } }).stdout.trim(), "/tmp/given.json");
  });

  test("path refuses a slug that is not kebab-case", () => {
    const dir = repo("slug-check");
    assert.equal(run(DRAFT, ["path", "../x"], { cwd: dir }).code, 3);
  });

  test("list: this repo's saved drafts, newest first", () => {
    const dir = repo("lister", "git@github.com:acme/lister.git");
    const base = join(home, ".logbook", "ideate", "lister");
    for (const [slug, status, at] of [["one", "asking", "2026-11-01T00:00:00.000Z"], ["two", "filed", "2026-11-02T00:00:00.000Z"]]) {
      mkdirSync(join(base, slug), { recursive: true });
      const d = { ...readyDraft(), slug, status, updated_at: at, filed: status === "filed" ? { epic: "LOG-1", logs: readyDraft().plan.logs.map((l, i) => ({ key: l.key, ref: `LOG-${i + 2}` })) } : null };
      writeFileSync(join(base, slug, "draft.json"), text(d));
    }
    const r = run(DRAFT, ["list", "--json"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).map((x) => `${x.slug} ${x.status}`), ["two filed", "one asking"]);
    const t = run(DRAFT, ["list"], { cwd: dir });
    assert.match(t.stdout, /two\s+filed/);
  });

  test("list with no drafts says so and exits 0", () => {
    const dir = repo("empty-lister");
    const r = run(DRAFT, ["list"], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /no saved drafts/i);
  });
});
