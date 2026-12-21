// The security-store command line: dir, new-run and merge, on real files in a
// temp directory. HOME is pointed there, so nothing touches the real ~/.logbook.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync, existsSync, chmodSync, realpathSync, utimesSync, symlinkSync } from "node:fs";
import { writeSync as writeSyncReal } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, run, finding, jsonl } from "./security-fixtures.mjs";
import { writeWhole, takeLock } from "../security-store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE = join(HERE, "..", "security-store.mjs");
const SERVER = "https://reports.example.test";

let scratch;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "security-store-test-")));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

let homes = 0;
/** A fresh home folder for one test. */
function freshHome() {
  const h = join(scratch, `home-${++homes}`);
  mkdirSync(h);
  return h;
}

function cli(home, args, env = {}) {
  const r = spawnSync(process.execPath, [STORE, ...args], {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const storeOf = (home, board = "reports") => join(home, ".logbook", "security", "reports.example.test", board);
const mode = (p) => statSync(p).mode & 0o777;
const text = (v) => JSON.stringify(v, null, 2) + "\n";

/** Write a run folder by hand under the store, as a scanner would. */
function writeRun(home, r, findings, extra = {}) {
  const dir = join(storeOf(home), "runs", r.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), text(r));
  writeFileSync(join(dir, "findings.jsonl"), jsonl(findings));
  for (const [name, body] of Object.entries(extra)) writeFileSync(join(dir, name), body);
  return dir;
}
const kept = (home) => JSON.parse(readFileSync(join(storeOf(home), "findings.json"), "utf8"));

describe("dir and new-run", () => {
  test("dir prints the board's folder from the server's host, and writes nothing", () => {
    const home = freshHome();
    const r = cli(home, ["dir", "--server", SERVER, "--board", "reports"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), storeOf(home));
    assert.equal(existsSync(join(home, ".logbook")), false);
    assert.equal(cli(home, ["dir", "--server", "http://localhost:3000", "--board", "reports"]).stdout.trim(), join(home, ".logbook", "security", "localhost_3000", "reports"));
    assert.equal(cli(home, ["dir", "--server", SERVER, "--board", "../up"]).code, 3);
    assert.equal(cli(home, ["dir", "--board", "reports"]).code, 3);
  });

  test("--home wins over $HOME", () => {
    const home = freshHome();
    const other = freshHome();
    assert.equal(cli(home, ["dir", "--server", SERVER, "--board", "reports", "--home", other]).stdout.trim(), storeOf(other));
  });

  test("new-run makes the run's folder and its parents 0700", () => {
    const home = freshHome();
    const r = cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(r.code, 0, r.stderr);
    const dir = r.stdout.trim();
    assert.match(dir, /\/runs\/\d{8}T\d{6}Z-logbook-audit-[0-9a-f]{4}$/);
    assert.equal(dirname(dirname(dir)), storeOf(home));
    for (const d of [dir, dirname(dir), storeOf(home), dirname(storeOf(home)), join(home, ".logbook", "security")]) assert.equal(mode(d), 0o700, d);
    assert.equal(cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "Bad Source"]).code, 3);
  });

  test("new-run --id makes the folder an importer named, and the same id again gives the same folder", () => {
    const home = freshHome();
    const args = ["new-run", "--server", SERVER, "--board", "reports", "--source", "example-scanner", "--id", "20261219T101500Z-example-scanner-0a1b2c3d"];
    const first = cli(home, args);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.stdout.trim(), join(storeOf(home), "runs", "20261219T101500Z-example-scanner-0a1b2c3d"));
    assert.equal(mode(first.stdout.trim()), 0o700);
    const again = cli(home, args);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.stdout.trim(), first.stdout.trim());
    for (const bad of ["../up", "-x", ".hidden", "a b", "x".repeat(101)])
      assert.equal(cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "example-scanner", "--id", bad]).code, 3, bad);
  });

  test("new-run --id refuses an id findings.json already lists, and says which report it was", () => {
    const home = freshHome();
    const id = "example-scanner-scan-0001-a1b2c3";
    const args = ["new-run", "--server", SERVER, "--board", "reports", "--source", "example-scanner", "--id", id, "--json"];
    const made = cli(home, args);
    assert.equal(made.code, 0, made.stderr);
    const { run: dir, merged } = JSON.parse(made.stdout);
    assert.equal(merged, false);
    const report = "ab".repeat(32);
    writeFileSync(join(dir, "run.json"), text({ ...run({ id, source: "example-scanner" }), report_sha256: report }));
    writeFileSync(join(dir, "findings.jsonl"), jsonl([finding()]));
    assert.equal(cli(home, ["merge", dir]).code, 0);
    assert.equal(kept(home).runs[0].report_sha256, report, "the run's record keeps the report's digest");
    const before = readFileSync(join(dir, "run.json"), "utf8");
    const again = cli(home, args);
    assert.equal(again.code, 1);
    assert.deepEqual(JSON.parse(again.stdout), { merged: true, id, report_sha256: report });
    assert.match(again.stderr, /already merged.*never reused/);
    assert.equal(readFileSync(join(dir, "run.json"), "utf8"), before, "the merged run's files are left as they were");
    assert.equal(cli(home, args.slice(0, -1)).code, 1, "without --json too");
    assert.deepEqual(readdirSync(storeOf(home)).sort(), ["findings.json", "runs"], "no lock left behind");
  });

  test("a report_sha256 that is not 64 hex digits is refused", () => {
    const home = freshHome();
    const dir = writeRun(home, { ...run({ id: "r1" }), report_sha256: "not-hex" }, [finding()]);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /report_sha256/);
  });
});

describe("merge", () => {
  test("merges a run into findings.json, written 0600 in folders of 0700", () => {
    const home = freshHome();
    const r1 = run({ id: "r1" });
    const dir = writeRun(home, r1, [finding()]);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /merged run r1 .*1 new, 0 seen again, 0 no longer seen/);
    const k = kept(home);
    assert.equal(k.version, 1);
    assert.deepEqual(k.findings.map((e) => [e.repo, e.fingerprint, e.seen]), [[REPO, "access-control:lib/reports.ts#loadReports", true]]);
    assert.equal(mode(join(storeOf(home), "findings.json")), 0o600);
    for (const d of [storeOf(home), join(storeOf(home), "runs"), dir]) assert.equal(mode(d), 0o700, d);
  });

  test("tightens folders a scanner left open, and the run's files, to 0700 and 0600", () => {
    const home = freshHome();
    const dir = writeRun(home, run({ id: "r1" }), [finding()], { "summary.md": "Checked 1 of 1 entry points\n" });
    mkdirSync(join(dir, "work"));
    writeFileSync(join(dir, "work", "lane.jsonl"), "");
    for (const d of [storeOf(home), dir, join(dir, "work")]) chmodSync(d, 0o755);
    for (const f of ["run.json", "findings.jsonl", "summary.md", "work/lane.jsonl"]) chmodSync(join(dir, f), 0o644);
    chmodSync(join(home, ".logbook"), 0o751);
    const logbookMode = mode(join(home, ".logbook"));
    assert.equal(cli(home, ["merge", dir]).code, 0);
    for (const d of [storeOf(home), dir, join(dir, "work")]) assert.equal(mode(d), 0o700, d);
    for (const f of ["run.json", "findings.jsonl", "summary.md", "work/lane.jsonl"]) assert.equal(mode(join(dir, f)), 0o600, f);
    assert.equal(mode(join(home, ".logbook")), logbookMode, ".logbook is the other skills' too: left as it was");
  });

  test("writes the whole file through a temporary file and a rename, leaving no temporary file", () => {
    const home = freshHome();
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r1", at: "2026-12-01T10:00:00Z" }), [finding()])]).code, 0);
    const before = statSync(join(storeOf(home), "findings.json")).ino;
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r2", at: "2026-12-08T10:00:00Z" }), [finding()])]).code, 0);
    assert.notEqual(statSync(join(storeOf(home), "findings.json")).ino, before, "a new file renamed over the old, not the old one rewritten");
    assert.deepEqual(readdirSync(storeOf(home)).sort(), ["findings.json", "runs"]);
  });

  test("merging the same run twice changes nothing", () => {
    const home = freshHome();
    const dir = writeRun(home, run({ id: "r1" }), [finding()]);
    assert.equal(cli(home, ["merge", dir]).code, 0);
    const path = join(storeOf(home), "findings.json");
    const bytes = readFileSync(path, "utf8");
    const { ino, mtimeMs } = statSync(path);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /already merged.*nothing changed/);
    assert.equal(readFileSync(path, "utf8"), bytes);
    assert.equal(statSync(path).ino, ino);
    assert.equal(statSync(path).mtimeMs, mtimeMs);
  });

  test("never writes triage.json, and a decision survives every merge, even once the finding is no longer seen", () => {
    const home = freshHome();
    mkdirSync(storeOf(home), { recursive: true });
    const fp = "access-control:lib/reports.ts#loadReports";
    const triage = text({ version: 1, decisions: [{ repo: REPO, fingerprint: fp, decision: "accepted", reason: "Reports are shared across teams by design", by: "Sam", at: "2026-12-02T09:00:00Z" }] });
    const triagePath = join(storeOf(home), "triage.json");
    writeFileSync(triagePath, triage);
    chmodSync(triagePath, 0o640);
    const { ino, mtimeMs } = statSync(triagePath);
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r1", at: "2026-12-01T10:00:00Z" }), [finding()])]).code, 0);
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r2", at: "2026-12-08T10:00:00Z" }), [])]).code, 0);
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r3", at: "2026-12-09T10:00:00Z", full: false }), [])]).code, 0);
    assert.equal(readFileSync(triagePath, "utf8"), triage);
    const s = statSync(triagePath);
    assert.deepEqual([s.ino, s.mtimeMs, s.mode & 0o777], [ino, mtimeMs, 0o640]);
    const e = kept(home).findings.find((x) => x.fingerprint === fp);
    assert.equal(e.seen, false);
    assert.equal(e.sources[0].not_seen_in, "r2");
  });

  test("refuses, with a clear message, a folder inside a git working tree", () => {
    const repoHome = join(scratch, "a-repo");
    mkdirSync(repoHome);
    execFileSync("git", ["init", "-q"], { cwd: repoHome });
    const dir = writeRun(repoHome, run({ id: "r1" }), [finding()]);
    const r = cli(repoHome, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /inside the git working tree .*a-repo\. Security findings never go into a repo/);
    assert.equal(existsSync(join(storeOf(repoHome), "findings.json")), false);
    const n = cli(repoHome, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(n.code, 1);
    assert.match(n.stderr, /git working tree/);
  });

  test("refuses a run folder anywhere but ~/.logbook/security/<host>/<board>/runs/<id>", () => {
    const home = freshHome();
    const elsewhere = join(home, "scan-output", "r1");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "run.json"), text(run({ id: "r1" })));
    writeFileSync(join(elsewhere, "findings.jsonl"), jsonl([finding()]));
    const r = cli(home, ["merge", elsewhere]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /a run folder must be ~\/\.logbook\/security\/<server host>\/<board>\/runs\/<run id>\//);
    assert.equal(existsSync(join(home, ".logbook")), false);
  });

  test("a run.json from a newer format is refused with a message, and nothing is written", () => {
    const home = freshHome();
    const dir = writeRun(home, { ...run({ id: "r1" }), version: 2, a_new_key: [] }, [{ a: "shape this version does not know" }]);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /run.json version: is 2, written by a newer version of the plugin; this one reads version 1/);
    assert.doesNotMatch(r.stderr, /findings.jsonl/, "only the version is reported, not guesses about the rest");
    assert.equal(existsSync(join(storeOf(home), "findings.json")), false);
  });

  test("a findings.json from a newer format is refused and left as it was", () => {
    const home = freshHome();
    mkdirSync(storeOf(home), { recursive: true });
    const path = join(storeOf(home), "findings.json");
    const newer = text({ version: 2, runs: "a shape this version does not know" });
    writeFileSync(path, newer);
    const r = cli(home, ["merge", writeRun(home, run({ id: "r1" }), [finding()])]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /findings.json version: is 2, written by a newer version of the plugin/);
    assert.equal(readFileSync(path, "utf8"), newer);
  });

  test("an invalid run is refused with every problem listed, and nothing is written", () => {
    const home = freshHome();
    const dir = writeRun(home, run({ id: "r1" }), [{ ...finding(), severity: "severe" }], { "notes.jsonl": '{"lane":"x"}\n' });
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /findings.jsonl line 1 severity/);
    assert.match(r.stderr, /notes.jsonl line 1 note/);
    assert.equal(existsSync(join(storeOf(home), "findings.json")), false);
    rmSync(join(dir, "findings.jsonl"));
    assert.match(cli(home, ["merge", dir]).stderr, /findings.jsonl: missing/);
  });

  test("a stale merge lock, left by a merge that died, is taken over and removed", () => {
    const home = freshHome();
    const dir = writeRun(home, run({ id: "r1" }), [finding()]);
    const lockPath = join(storeOf(home), ".merge.lock");
    writeFileSync(lockPath, "");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lockPath, old, old);
    assert.equal(cli(home, ["merge", dir]).code, 0);
    assert.equal(existsSync(lockPath), false);
  });

  test("--json prints the counts", () => {
    const home = freshHome();
    const r = cli(home, ["merge", "--json", writeRun(home, run({ id: "r1" }), [finding(), finding("lib/teams.ts#listMembers")])]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual({ ...out, file: undefined }, { run: "r1", file: undefined, merged: true, added: 2, again: 0, not_seen: 0 });
  });
});

describe("round 1: real paths", () => {
  /** A git repo with a subfolder, outside every home. */
  function repoWithSub(name) {
    const repo = join(scratch, name);
    mkdirSync(join(repo, "nested", "deeper"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    return repo;
  }

  test(".logbook linked into a repo's subfolder: new-run refuses and creates nothing there", () => {
    const repo = repoWithSub("linked-repo");
    const home = freshHome();
    symlinkSync(join(repo, "nested", "deeper"), join(home, ".logbook"));
    const r = cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /inside the git working tree .*linked-repo/);
    assert.deepEqual(readdirSync(join(repo, "nested", "deeper")), []);
  });

  test(".logbook linked into a repo's subfolder: merge refuses with the git message", () => {
    const repo = repoWithSub("linked-repo-2");
    const home = freshHome();
    symlinkSync(join(repo, "nested"), join(home, ".logbook"));
    const dir = writeRun(home, run({ id: "r1" }), [finding()]);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /inside the git working tree .*linked-repo-2/);
    assert.equal(existsSync(join(storeOf(home), "findings.json")), false);
  });

  test("a home folder nested inside a repo is refused", () => {
    const repo = repoWithSub("nesting-repo");
    const home = join(repo, "nested", "deeper");
    const r = cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /git working tree .*nesting-repo/);
    assert.equal(existsSync(join(home, ".logbook")), false);
  });

  test("a .git inside the store's runs folder is seen", () => {
    const home = freshHome();
    const dir = writeRun(home, run({ id: "r1" }), [finding()]);
    writeFileSync(join(storeOf(home), "runs", ".git"), "gitdir: elsewhere\n");
    assert.equal(cli(home, ["merge", dir]).code, 1);
  });

  test(".logbook linked to a plain folder: the run new-run hands out merges", () => {
    const plain = join(scratch, "plain-logbook");
    mkdirSync(plain);
    const home = freshHome();
    symlinkSync(plain, join(home, ".logbook"));
    const n = cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(n.code, 0, n.stderr);
    const dir = n.stdout.trim();
    const id = dir.split("/").pop();
    writeFileSync(join(dir, "run.json"), text(run({ id })));
    writeFileSync(join(dir, "findings.jsonl"), jsonl([finding()]));
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(plain, "security", "reports.example.test", "reports", "findings.json")));
  });
});

describe("round 1: whole writes, the lock, refusals", () => {
  test("a short write fails without renaming: the old file stays and no temporary file is left", () => {
    const dir = join(scratch, "short-write");
    mkdirSync(dir);
    const path = join(dir, "findings.json");
    writeFileSync(path, "old\n");
    let calls = 0;
    const halfThenNothing = (fd, buf, off, len) => (calls++ === 0 ? Math.floor(len / 2) : 0);
    assert.throws(() => writeWhole(path, "a much longer new body\n", { write: halfThenNothing }), /cannot write/);
    assert.equal(readFileSync(path, "utf8"), "old\n");
    assert.deepEqual(readdirSync(dir), ["findings.json"]);
  });

  test("a write in small pieces is written whole", () => {
    const dir = join(scratch, "piece-write");
    mkdirSync(dir);
    const path = join(dir, "findings.json");
    const body = JSON.stringify({ text: "x".repeat(1000) }) + "\n";
    writeWhole(path, body, { write: (fd, buf, off, len) => writeSyncReal(fd, buf, off, Math.min(len, 7)) });
    assert.equal(readFileSync(path, "utf8"), body);
    assert.equal(mode(path), 0o600);
  });

  test("unlock removes the lock only while it still owns it", () => {
    const dir = join(scratch, "lock-owner");
    mkdirSync(dir);
    const unlock = takeLock(dir);
    writeFileSync(join(dir, ".merge.lock"), "someone else\n");
    unlock();
    assert.equal(readFileSync(join(dir, ".merge.lock"), "utf8"), "someone else\n");
  });

  test("a refused merge changes no modes", () => {
    const home = freshHome();
    const r1 = run({ id: "r1" });
    const dir = writeRun(home, r1, [finding()]);
    assert.equal(cli(home, ["merge", dir]).code, 0);
    writeFileSync(join(dir, "findings.jsonl"), jsonl([finding(undefined, { title: "Reworded" })]));
    chmodSync(join(dir, "findings.jsonl"), 0o644);
    chmodSync(dir, 0o755);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /merged before with different findings/);
    assert.equal(mode(join(dir, "findings.jsonl")), 0o644);
    assert.equal(mode(dir), 0o755);
  });

  test("a kind this version does not know merges, with a warning", () => {
    const home = freshHome();
    const r = cli(home, ["merge", writeRun(home, run({ id: "r1" }), [finding("lib/ai.ts#callModel", { kind: "a-later-kind" })])]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /warning: .*"a-later-kind" is not a kind this version knows/);
    assert.equal(kept(home).findings[0].kind, "a-later-kind");
  });
});

describe("round 2: a symlink below the security folder", () => {
  /** A home whose security/<host> folder is a link to a plain folder elsewhere. */
  function linkedHost() {
    const home = freshHome();
    const elsewhere = join(scratch, `elsewhere-${homes}`);
    mkdirSync(elsewhere);
    mkdirSync(join(home, ".logbook", "security"), { recursive: true });
    symlinkSync(elsewhere, join(home, ".logbook", "security", "reports.example.test"));
    return { home, elsewhere };
  }

  test("new-run refuses it, says why, and creates nothing", () => {
    const { home, elsewhere } = linkedHost();
    const r = cli(home, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"]);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /reports\.example\.test is a symlink.*below ~\/\.logbook\/security.*must be real folders/);
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  test("merge refuses it with the same reason", () => {
    const { home, elsewhere } = linkedHost();
    const dir = writeRun(home, run({ id: "r1" }), [finding()]);
    const r = cli(home, ["merge", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /reports\.example\.test is a symlink.*below ~\/\.logbook\/security.*must be real folders/);
    assert.equal(existsSync(join(elsewhere, "reports", "findings.json")), false);
  });
});

describe("decide: the person's decision, into triage.json", () => {
  const A = "access-control:lib/reports.ts#loadReports";
  const B = "access-control:lib/teams.ts#listMembers";
  /** A store holding two merged findings, A and B, in REPO. */
  function withFindings() {
    const home = freshHome();
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r1" }), [finding(), finding("lib/teams.ts#listMembers")])]).code, 0);
    return home;
  }
  const where = ["--server", SERVER, "--board", "reports"];
  const decide = (home, args, env) => cli(home, ["decide", ...where, "--repo", REPO, ...args], env);
  const triagePath = (home) => join(storeOf(home), "triage.json");
  const triage = (home) => JSON.parse(readFileSync(triagePath(home), "utf8"));

  test("filed: writes triage.json whole, 0600, with the log, who and when", () => {
    const home = withFindings();
    const r = decide(home, ["--fingerprint", A, "--decision", "filed", "--log", "LOG-12", "--by", "Sam Rivera", "--at", "2026-12-19T11:02:00Z"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /recorded filed for access-control:lib\/reports\.ts#loadReports/);
    assert.deepEqual(triage(home), { version: 1, decisions: [{ repo: REPO, fingerprint: A, decision: "filed", log: "LOG-12", by: "Sam Rivera", at: "2026-12-19T11:02:00Z" }] });
    assert.equal(mode(triagePath(home)), 0o600);
    assert.deepEqual(readdirSync(storeOf(home)).filter((f) => f.startsWith(".")), [], "no lock or temporary file left");
  });

  test("--at defaults to now, in the format's UTC form", () => {
    const home = withFindings();
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "accepted", "--reason", "Internal tool only", "--by", "Sam"]).code, 0);
    assert.match(triage(home).decisions[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/);
  });

  test("a later decision replaces the earlier one; the same one again writes nothing", () => {
    const home = withFindings();
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "accepted", "--reason", "Internal tool only", "--by", "Sam", "--at", "2026-12-19T11:00:00Z"]).code, 0);
    assert.equal(decide(home, ["--fingerprint", B, "--decision", "not-a-problem", "--reason", "Members list is public by design", "--by", "Sam", "--at", "2026-12-19T11:01:00Z"]).code, 0);
    const { ino, mtimeMs } = statSync(triagePath(home));
    const again = decide(home, ["--fingerprint", A, "--decision", "accepted", "--reason", "Internal tool only", "--by", "Sam", "--at", "2026-12-20T09:00:00Z", "--json"]);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(JSON.parse(again.stdout).changed, false);
    const s = statSync(triagePath(home));
    assert.deepEqual([s.ino, s.mtimeMs], [ino, mtimeMs]);
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "filed", "--log", "LOG-40", "--by", "Ana", "--at", "2026-12-21T09:00:00Z"]).code, 0);
    assert.deepEqual(
      triage(home).decisions.map((d) => [d.fingerprint, d.decision, d.log ?? null, d.reason ?? null]),
      [
        [A, "filed", "LOG-40", null],
        [B, "not-a-problem", null, "Members list is public by design"],
      ],
    );
  });

  test("refuses (exit 1, nothing written) a decision that breaks the format's rules", () => {
    const home = withFindings();
    const cases = [
      [["--fingerprint", A, "--decision", "filed", "--by", "Sam"], /log/],
      [["--fingerprint", A, "--decision", "accepted", "--by", "Sam"], /reason/],
      [["--fingerprint", A, "--decision", "open", "--log", "LOG-1", "--by", "Sam"], /only with filed/],
      [["--fingerprint", A, "--decision", "fixed", "--by", "Sam"], /decision/],
      [["--fingerprint", A, "--decision", "open", "--by", "Sam", "--at", "2026-02-30T10:00:00Z"], /at/],
    ];
    for (const [args, why] of cases) {
      const r = decide(home, args);
      assert.equal(r.code, 1, args.join(" "));
      assert.match(r.stderr, why);
    }
    assert.equal(existsSync(triagePath(home)), false);
  });

  test("refuses a finding the kept list does not hold, and a board with no kept list", () => {
    const home = withFindings();
    const r = decide(home, ["--fingerprint", "access-control:lib/other.ts#load", "--decision", "open", "--by", "Sam"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /not in .*findings\.json/);
    const other = cli(home, ["decide", "--server", SERVER, "--board", "elsewhere", "--repo", REPO, "--fingerprint", A, "--decision", "open", "--by", "Sam"]);
    assert.equal(other.code, 1);
    assert.match(other.stderr, /no findings\.json/);
    assert.equal(existsSync(triagePath(home)), false);
    assert.equal(cli(home, ["decide", ...where, "--repo", "example-org/other-app", "--fingerprint", A, "--decision", "open", "--by", "Sam"]).code, 1);
  });

  test("a triage.json from a newer format, or one that does not parse, is refused and left as it was", () => {
    const home = withFindings();
    for (const body of [text({ version: 2, decisions: [] }), "{ not json"]) {
      writeFileSync(triagePath(home), body);
      const r = decide(home, ["--fingerprint", A, "--decision", "open", "--by", "Sam"]);
      assert.equal(r.code, 1);
      assert.equal(readFileSync(triagePath(home), "utf8"), body);
    }
    writeFileSync(triagePath(home), text({ version: 2, decisions: [] }));
    assert.match(decide(home, ["--fingerprint", A, "--decision", "open", "--by", "Sam"]).stderr, /newer version/);
  });

  test("keeps unknown keys: the file's own and other entries'", () => {
    const home = withFindings();
    const other = { repo: REPO, fingerprint: B, decision: "accepted", reason: "Sandbox only", by: "Ana", at: "2026-12-18T08:00:00Z", seen_by_viewer: true };
    writeFileSync(triagePath(home), text({ version: 1, viewer: { sort: "severity" }, decisions: [other] }));
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "open", "--by", "Sam", "--at", "2026-12-19T10:00:00Z"]).code, 0);
    const t = triage(home);
    assert.deepEqual(t.viewer, { sort: "severity" });
    assert.deepEqual(t.decisions[1], other);
  });

  test("waits for the merge lock; takes over a stale one", () => {
    const home = withFindings();
    const lockPath = join(storeOf(home), ".merge.lock");
    writeFileSync(lockPath, "held\n");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lockPath, old, old);
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "open", "--by", "Sam"]).code, 0);
    assert.equal(existsSync(lockPath), false);
  });

  test("never changes findings.json, and a later merge keeps the decision", () => {
    const home = withFindings();
    const before = readFileSync(join(storeOf(home), "findings.json"), "utf8");
    assert.equal(decide(home, ["--fingerprint", A, "--decision", "filed", "--log", "LOG-12", "--by", "Sam"]).code, 0);
    assert.equal(readFileSync(join(storeOf(home), "findings.json"), "utf8"), before);
    const t = readFileSync(triagePath(home), "utf8");
    assert.equal(cli(home, ["merge", writeRun(home, run({ id: "r2", at: "2026-12-08T10:00:00Z" }), [])]).code, 0);
    assert.equal(readFileSync(triagePath(home), "utf8"), t);
  });

  test("usage problems cannot run (exit 3)", () => {
    const home = withFindings();
    assert.equal(cli(home, ["decide", "--board", "reports", "--repo", REPO, "--fingerprint", A, "--decision", "open", "--by", "Sam"]).code, 3);
    assert.equal(cli(home, ["decide", ...where, "--fingerprint", A, "--decision", "open", "--by", "Sam"]).code, 3);
    assert.equal(cli(home, ["decide", ...where, "--repo", REPO, "--decision", "open", "--by", "Sam"]).code, 3);
    assert.equal(cli(home, ["decide", ...where, "--repo", REPO, "--fingerprint", A, "--by", "Sam"]).code, 3);
    assert.equal(cli(home, ["decide", ...where, "--repo", REPO, "--fingerprint", A, "--decision", "open"]).code, 3);
    assert.equal(cli(home, ["decide", ...where, "--repo", REPO, "--fingerprint", A, "--decision", "open", "--by", "Sam", "--colour", "red"]).code, 3);
  });

  test("refuses a store folder inside a git working tree", () => {
    const home = freshHome();
    execFileSync("git", ["init", "-q"], { cwd: home });
    const r = cli(home, ["decide", ...where, "--repo", REPO, "--fingerprint", A, "--decision", "open", "--by", "Sam"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /git working tree/);
    assert.equal(existsSync(join(home, ".logbook")), false);
  });
});
