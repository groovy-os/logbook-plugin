// The importer: a Claude Security report folder, or a SARIF file, into the
// security findings list. On real files in a temp directory, with HOME pointed
// there, so nothing touches the real ~/.logbook. Every report here is invented
// (fixtures/security-import/ and the rows built below), shaped like the real
// files: the app, its paths, ids and commits describe no real code.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync, realpathSync, lstatSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, run, finding, jsonl } from "./security-fixtures.mjs";
import {
  CWE_KINDS,
  buildRun,
  claudeSecurityReport,
  cweNumber,
  holdsSecret,
  kindOfCwes,
  nodeFor,
  repoFromRemote,
  severityFromScore,
  sinkOf,
  sourceOf,
  storePath,
  utc,
  withholdSecrets,
} from "../security-import.mjs";
import { checkRun, checkRunFindings, parseFingerprint } from "../security-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const IMPORT = join(HERE, "..", "security-import.mjs");
const STORE = join(HERE, "..", "security-store.mjs");
const FIXTURES = join(HERE, "fixtures", "security-import");
const CS_NAME = "CLAUDE-SECURITY-20261219-101500";
const STAMP = "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json";
const SCAN_ID = "0f0f0f0f-0000-4000-8000-000000000001";
const REFERENCE = join(HERE, "..", "..", "references", "security-findings.md");
const SERVER = "https://reports.example.test";
const BOARD = "reports";

let scratch;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "security-import-test-")));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

let count = 0;
/** A fresh home and a fresh repo folder (not a git repo unless asked) holding a copy of the fixtures. */
function setup({ git = false, map = false } = {}) {
  const base = join(scratch, `case-${++count}`);
  const home = join(base, "home");
  const repo = join(base, "reports-app");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  cpSync(join(FIXTURES, CS_NAME), join(repo, CS_NAME), { recursive: true });
  cpSync(join(FIXTURES, "other-tool.sarif"), join(repo, "other-tool.sarif"));
  cpSync(join(FIXTURES, "extension-rules.sarif"), join(repo, "extension-rules.sarif"));
  if (git) {
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:example-org/reports-app.git"]);
  }
  if (map) writeMap(repo);
  return { home, repo, cs: join(repo, CS_NAME), sarif: join(repo, "other-tool.sarif"), extSarif: join(repo, "extension-rules.sarif"), stamp: join(repo, CS_NAME, STAMP) };
}

function writeMap(repo) {
  const dir = join(repo, ".logbook", "map", "nodes");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(repo, ".logbook", "map", "map.json"), JSON.stringify({ version: 1, title: "Reports app", bands: [{ id: "web", title: "Web" }, { id: "core", title: "Core" }, { id: "data", title: "Data" }] }));
  const node = (n) => writeFileSync(join(dir, `${n.id}.json`), JSON.stringify(n));
  node({ id: "reports-api", title: "Reports API", kind: "route", band: "web", paths: ["app/api/reports/", "lib/reports.ts", "lib/exports.ts"] });
  node({ id: "reports-export", title: "CSV export", kind: "route", band: "web", parent: "reports-api", paths: ["lib/exports.ts"] });
  node({ id: "search", title: "Search", kind: "route", band: "web", paths: ["app/api/search/**"] });
  writeFileSync(join(dir, "broken.json"), "{ not json");
}

/** Rewrite the stamp with `change` applied to its parsed value. */
function editStamp(c, change) {
  const s = JSON.parse(readFileSync(c.stamp, "utf8"));
  writeFileSync(c.stamp, JSON.stringify(change(s)));
}
/** The fixture report, read the way the importer reads it. */
const fixtureReport = () =>
  claudeSecurityReport({
    jsonl: readFileSync(join(FIXTURES, CS_NAME, "CLAUDE-SECURITY-RESULTS.jsonl"), "utf8"),
    stamp: readFileSync(join(FIXTURES, CS_NAME, STAMP), "utf8"),
    stampName: STAMP,
  });

function cli(home, args, { cwd = scratch } = {}) {
  const r = spawnSync(process.execPath, [IMPORT, ...args], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const importCs = (c, extra = ["--repo", REPO]) => cli(c.home, [c.cs, "--server", SERVER, "--board", BOARD, ...extra]);
const importSarif = (c, extra = ["--repo", REPO]) => cli(c.home, ["--sarif", c.sarif, "--server", SERVER, "--board", BOARD, ...extra]);

const storeOf = (home) => join(home, ".logbook", "security", "reports.example.test", BOARD);
const kept = (home) => JSON.parse(readFileSync(join(storeOf(home), "findings.json"), "utf8"));
const runDirs = (home) => readdirSync(join(storeOf(home), "runs")).sort();
const runOf = (home, id) => JSON.parse(readFileSync(join(storeOf(home), "runs", id, "run.json"), "utf8"));
const linesOf = (home, id) =>
  readFileSync(join(storeOf(home), "runs", id, "findings.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const onlyRun = (home) => {
  const ids = runDirs(home);
  assert.equal(ids.length, 1, `one run, got ${ids.join(", ")}`);
  return ids[0];
};

/** Merge an audit run by hand, as the audit would, through the store. */
function mergeAudit(home, findings, at = "2026-12-12T10:15:00Z", id = `audit-${++count}`) {
  const r = run({ id, at });
  const dir = join(storeOf(home), "runs", r.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify(r));
  writeFileSync(join(dir, "findings.jsonl"), jsonl(findings));
  const m = spawnSync(process.execPath, [STORE, "merge", dir], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(m.status, 0, m.stderr);
}

describe("a Claude Security report folder", () => {
  test("writes a run with one finding per JSONL row, its fields carried over", () => {
    const c = setup();
    const r = importCs(c);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /claude-security: imported 4 finding\(s\) as run claude-security-0f0f0f0f-0000-4000-8000-000000000001-[0-9a-f]{6}: 4 new/);
    const id = onlyRun(c.home);
    const lines = linesOf(c.home, id);
    assert.deepEqual(lines.map((f) => f.id), ["cs-0001", "cs-0002", "cs-0003", "cs-0004"], "its own ids, kept");
    const f = lines[0];
    assert.equal(f.state, "confirmed");
    assert.equal(f.severity, "high", "lower-cased");
    assert.equal(f.confidence, "high");
    assert.equal(f.sink, "lib/reports.ts#loadReports", "<file>#<symbol>");
    assert.equal(f.fingerprint, "access-control:lib/reports.ts#loadReports");
    assert.equal(f.title, "A member of one team can read another team's reports by passing its team id");
    assert.equal(f.impact, "Any signed-in member reads every other team's reports.");
    assert.match(f.scenario, /^A member calls GET/);
    assert.deepEqual(f.preconditions, ["A signed-in account in any team", "Another team's id, which appears in shared links"]);
    assert.equal(f.recommendation, "Check the session's team membership inside loadReports before the query.");
    assert.match(f.description, /never checks the caller/);
    assert.equal(f.cwe, "CWE-639");
    assert.deepEqual(f.other_cwes, ["CWE-862"]);
    assert.equal(f.scanner_id, "c0ffee00-0000-4000-8000-000000000001");
    assert.equal(f.commit, "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b");
    assert.equal(f.node, null, "no map: no node");
    assert.deepEqual(lines.map((l) => l.severity), ["high", "low", "medium", "medium"]);
    // The store accepted every line; the kept list names the source.
    const k = kept(c.home);
    assert.equal(k.findings.length, 4);
    assert.ok(k.findings.every((e) => e.repo === REPO && e.sources.length === 1 && e.sources[0].source === "claude-security" && e.state === "confirmed"));
  });

  test("each also_at entry is another place on its parent, not a finding of its own", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const lines = linesOf(c.home, onlyRun(c.home));
    assert.ok(!lines.some((f) => f.id === "cs-0005"));
    assert.ok(!lines.some((f) => f.sink.startsWith("lib/exports.ts")));
    const parent = lines.find((f) => f.id === "cs-0001");
    assert.deepEqual(parent.evidence, [
      { path: "lib/reports.ts", line: 88, shows: "where the scanner reports it" },
      { path: "lib/exports.ts", line: 40, shows: "also at: The CSV export takes the team id from the query too" },
    ]);
    assert.deepEqual(parent.also_at, [
      {
        id: "cs-0005",
        path: "lib/exports.ts",
        line: 40,
        title: "The CSV export takes the team id from the query too",
        cwe: "CWE-639",
        severity: "medium",
        recommendation: "Use loadReports' checked path.",
        scanner_id: "c0ffee00-0000-4000-8000-000000000005",
      },
    ]);
  });

  test("a finding's kind comes from its CWE, and is other when the CWE is not in the table", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const byId = Object.fromEntries(linesOf(c.home, onlyRun(c.home)).map((f) => [f.id, f]));
    assert.equal(byId["cs-0001"].kind, "access-control"); // CWE-639
    assert.equal(byId["cs-0002"].kind, "other"); // CWE-1050: not listed
    assert.equal(byId["cs-0002"].fingerprint, "other:lib/pdf/render.ts#renderAll");
    assert.equal(byId["cs-0003"].kind, "untrusted-input"); // CWE-89
    assert.equal(byId["cs-0004"].kind, "secrets-and-config"); // CWE-798
  });

  test("the run records the report's commit and whether the tree was dirty, read from the REVISION file", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const r = runOf(c.home, onlyRun(c.home));
    assert.equal(r.source, "claude-security");
    assert.equal(r.repo, REPO);
    assert.equal(r.commit, "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b");
    assert.equal(r.dirty, true);
    assert.equal(r.ended_at, "2026-12-19T10:15:00Z", "the stamp's generated_at, in UTC");
    assert.equal(r.started_at, "2026-12-19T09:40:00Z", "less its duration");
    assert.equal(r.depth, null);
    assert.equal(r.scope.full, true, "a whole-codebase scan with nothing skipped");
    assert.equal(r.scanner_version, "0.13.1");
    assert.equal(r.scan_id, SCAN_ID, "the scan's own id, which names the run");
    assert.match(r.report_sha256, /^[0-9a-f]{64}$/);
    assert.equal(kept(c.home).runs[0].report_sha256, r.report_sha256, "the kept list keeps the report's digest");
    assert.deepEqual(checkRun(JSON.stringify(r), { folder: r.id }).errors, []);

    // A clean tree, a change scan: not dirty, and not full.
    const c2 = setup();
    const stampPath = join(c2.cs, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json");
    const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
    rmSync(stampPath);
    writeFileSync(join(c2.cs, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f.json"), JSON.stringify({ ...stamp, mode: "scan.changes", revision: { ...stamp.revision, dirty: false } }));
    assert.equal(importCs(c2).code, 0);
    const r2 = runOf(c2.home, onlyRun(c2.home));
    assert.equal(r2.dirty, false);
    assert.equal(r2.scope.full, false);
  });

  test("a run is full only when nothing in the stamp says part of the repo went unread", () => {
    const shapes = {
      "a skipped component": { skipped_components: [{ name: "vendor", paths: ["vendor/"], reason: "third-party code" }] },
      "a partial completeness check": { completeness_check_outcome: "partial" },
      "a completeness check that could not run": { completeness_check_outcome: "not-checkable" },
      "no completeness check": { completeness_check_outcome: undefined },
      "a top-level folder unaccounted for": { unaccounted_top_level_dirs: ["scripts"] },
      "files not reached": { research_coverage: { files: 100, read: 80, not_reached: 20, unaccounted: 0, outside_components: 0, capped: false } },
      "files in no account": { research_coverage: { files: 100, read: 99, not_reached: 0, unaccounted: 1, outside_components: 0, capped: false } },
      "a coverage list cut short": { research_coverage: { files: 100, read: 100, not_reached: 0, unaccounted: 0, outside_components: 0, capped: true } },
      "no coverage account": { research_coverage: null },
      "an inventory fallback": { inventory_fallback: "the inventory agent returned nothing; components from the folder list" },
      "no inventory_fallback key": { inventory_fallback: undefined },
    };
    for (const [why, shape] of Object.entries(shapes)) {
      const c = setup();
      editStamp(c, (s) => ({ ...s, run_shape: { ...s.run_shape, ...shape } }));
      assert.equal(importCs(c).code, 0, why);
      assert.equal(runOf(c.home, onlyRun(c.home)).scope.full, false, why);
    }
    for (const [why, change] of Object.entries({
      "a scope": (s) => ({ ...s, scope: ["lib/"] }),
      "a scan prefix": (s) => ({ ...s, scan_prefix: "packages/app/" }),
      "a change scan": (s) => ({ ...s, mode: "scan.changes" }),
    })) {
      const c = setup();
      editStamp(c, change);
      assert.equal(importCs(c).code, 0, why);
      assert.equal(runOf(c.home, onlyRun(c.home)).scope.full, false, why);
    }
  });

  test("a row the importer leaves out makes the run not full, with a warning, so it never marks that row's entry gone", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    // The next scan of the same repo reports the same weaknesses, one with a severity the store does not know.
    const next = setup();
    const rows = readFileSync(join(next.cs, "CLAUDE-SECURITY-RESULTS.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    rows[1].severity = "SEVERE";
    writeFileSync(join(next.cs, "CLAUDE-SECURITY-RESULTS.jsonl"), jsonl(rows));
    editStamp(next, (s) => ({ ...s, scan_id: "0f0f0f0f-0000-4000-8000-000000000002", generated_at: "2026-12-26T10:15:00+00:00" }));
    const r = cli(c.home, [next.cs, "--server", SERVER, "--board", BOARD, "--repo", REPO]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /left out.*not counted as full/s);
    const second = runDirs(c.home).find((d) => d.includes("000000000002"));
    assert.equal(runOf(c.home, second).scope.full, false);
    const e = kept(c.home).findings.find((x) => x.fingerprint === "other:lib/pdf/render.ts#renderAll");
    assert.equal(e.seen, true, "the row left out is not marked gone");
  });

  test("an unverified report is imported as suspected", () => {
    const c = setup();
    editStamp(c, (s) => ({ ...s, verification: { status: "unverified", reason: "the panel did not finish" } }));
    assert.equal(importCs(c).code, 0);
    const id = onlyRun(c.home);
    assert.ok(linesOf(c.home, id).every((f) => f.state === "suspected" && f.severity));
    assert.equal(runOf(c.home, id).scope.full, false);
  });

  test("a folder that is not a finished scan report is refused, and nothing is written", () => {
    const missing = setup();
    rmSync(join(missing.cs, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json"));
    const r1 = importCs(missing);
    assert.equal(r1.code, 1);
    assert.match(r1.stderr, /not finished/);

    const surface = setup();
    const p = join(surface.cs, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json");
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), mode: "scan.attack-surface" }));
    const r2 = importCs(surface);
    assert.equal(r2.code, 1);
    assert.match(r2.stderr, /only a scan's findings/);

    const noResults = setup();
    rmSync(join(noResults.cs, "CLAUDE-SECURITY-RESULTS.jsonl"));
    assert.equal(importCs(noResults).code, 1);

    const badLine = setup();
    writeFileSync(join(badLine.cs, "CLAUDE-SECURITY-RESULTS.jsonl"), "{ not json\n");
    assert.equal(importCs(badLine).code, 1);

    for (const c of [missing, surface, noResults, badLine]) assert.deepEqual(readdirSync(c.home), [], "nothing under the home");
    assert.equal(cli(missing.home, [join(missing.repo, "nowhere"), "--server", SERVER, "--board", BOARD]).code, 3);
    assert.equal(cli(missing.home, [missing.cs, "--board", BOARD]).code, 3, "--server is required");
  });

  test("names the repo from its origin remote when --repo is not given", () => {
    const c = setup({ git: true });
    const r = importCs(c, []);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(runOf(c.home, onlyRun(c.home)).repo, "example-org/reports-app");
  });
});

describe("the map", () => {
  test("each finding names the node whose paths hold its file: a child over its parent", () => {
    const c = setup({ map: true });
    assert.equal(importCs(c).code, 0);
    const byId = Object.fromEntries(linesOf(c.home, onlyRun(c.home)).map((f) => [f.id, f]));
    assert.equal(byId["cs-0001"].node, "reports-api");
    assert.equal(byId["cs-0003"].node, "search");
    assert.equal(byId["cs-0002"].node, null, "a file no node claims");
    const nodes = [
      { id: "reports-api", parent: null, paths: ["lib/reports.ts", "lib/exports.ts"] },
      { id: "reports-export", parent: "reports-api", paths: ["lib/exports.ts"] },
    ];
    assert.equal(nodeFor("lib/exports.ts", nodes), "reports-export");
    assert.equal(nodeFor("lib/reports.ts", nodes), "reports-api");
    assert.equal(nodeFor("lib/other.ts", nodes), null);
  });

  test("without a map the node is empty and nothing fails", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    assert.ok(linesOf(c.home, onlyRun(c.home)).every((f) => f.node === null));
  });
});

describe("one weakness from two scanners", () => {
  test("a finding of the same kind at the same sink lands on the entry already listed: one entry, two sources", () => {
    const c = setup();
    mergeAudit(c.home, [finding("lib/reports.ts#loadReports", { kind: "access-control" })]);
    assert.equal(importCs(c).code, 0);
    const at = kept(c.home).findings.filter((e) => e.fingerprint.endsWith(":lib/reports.ts#loadReports"));
    assert.equal(at.length, 1);
    assert.equal(at[0].fingerprint, "access-control:lib/reports.ts#loadReports");
    assert.deepEqual(at[0].sources.map((s) => s.source), ["claude-security", "logbook-audit"]);
  });

  test("a finding of another kind at that sink stays an entry of its own", () => {
    const c = setup();
    // The audit filed the slow renderer as untrusted-input; Claude Security's CWE is not in the table (other).
    mergeAudit(c.home, [finding("lib/pdf/render.ts#renderAll", { kind: "untrusted-input", severity: "low" })]);
    assert.equal(importCs(c).code, 0);
    const line = linesOf(c.home, runDirs(c.home).find((d) => d.startsWith("claude-security-"))).find((f) => f.id === "cs-0002");
    assert.equal(line.fingerprint, "other:lib/pdf/render.ts#renderAll", "from the report alone");
    assert.equal(line.scanner_kind, undefined);
    const at = kept(c.home).findings.filter((e) => e.fingerprint.endsWith(":lib/pdf/render.ts#renderAll"));
    assert.deepEqual(at.map((e) => [e.fingerprint, e.sources.map((s) => s.source)]), [
      ["other:lib/pdf/render.ts#renderAll", ["claude-security"]],
      ["untrusted-input:lib/pdf/render.ts#renderAll", ["logbook-audit"]],
    ]);
  });

  test("a SARIF result at a sink Claude Security confirmed, of the same kind, joins that entry and does not turn it back into a suspicion", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const r = importSarif(c);
    assert.equal(r.code, 0, r.stderr);
    const e = kept(c.home).findings.find((x) => x.fingerprint === "untrusted-input:app/api/search/route.ts#GET");
    assert.deepEqual(e.sources.map((s) => [s.source, s.state]), [["claude-security", "confirmed"], ["examplelint-security", "suspected"]]);
    assert.equal(e.state, "confirmed");
  });

  test("two rows of one report at one sink, of different kinds, are two findings", () => {
    const base = JSON.parse(readFileSync(join(FIXTURES, CS_NAME, "CLAUDE-SECURITY-RESULTS.jsonl"), "utf8").split("\n")[2]);
    const rows = [
      { ...base, id: "cs-sql" },
      { ...base, id: "cs-team", cwe_id: "CWE-639", title: "The search route returns other teams' reports" },
    ];
    const stamp = readFileSync(join(FIXTURES, CS_NAME, STAMP), "utf8");
    const { findings } = buildRun(claudeSecurityReport({ jsonl: jsonl(rows), stamp, stampName: STAMP }), { repo: REPO });
    assert.deepEqual(findings.map((f) => [f.id, f.fingerprint]), [
      ["cs-sql", "untrusted-input:app/api/search/route.ts#GET"],
      ["cs-team", "access-control:app/api/search/route.ts#GET"],
    ]);
    assert.ok(findings.every((f) => !f.also_at));
  });

  test("the kept list is the same whatever order the reports are imported in", () => {
    const orders = [
      ["audit", "cs", "sarif"],
      ["audit", "sarif", "cs"],
      ["sarif", "cs", "audit"],
      ["cs", "audit", "sarif"],
    ];
    const results = orders.map((order) => {
      const c = setup();
      for (const step of order) {
        if (step === "audit")
          mergeAudit(c.home, [finding("lib/reports.ts#loadReports"), finding("lib/pdf/render.ts#renderAll", { kind: "untrusted-input", severity: "low" }), finding("app/api/search/route.ts#GET", { kind: "untrusted-input", severity: "medium" })], "2026-12-12T10:15:00Z", "audit-fixed");
        if (step === "cs") assert.equal(importCs(c).code, 0);
        if (step === "sarif") assert.equal(importSarif(c).code, 0);
      }
      return readFileSync(join(storeOf(c.home), "findings.json"), "utf8");
    });
    for (let i = 1; i < results.length; i++) assert.equal(results[i], results[0], orders[i].join(" then "));
  });
});

describe("importing the same report twice", () => {
  test("changes nothing: the same run id, findings.json byte for byte", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const path = join(storeOf(c.home), "findings.json");
    const bytes = readFileSync(path, "utf8");
    const { ino, mtimeMs } = statSync(path);
    const runs = runDirs(c.home);
    const again = importCs(c);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already imported as run .*nothing changed/);
    assert.equal(readFileSync(path, "utf8"), bytes);
    assert.equal(statSync(path).ino, ino);
    assert.equal(statSync(path).mtimeMs, mtimeMs);
    assert.deepEqual(runDirs(c.home), runs);
  });

  test("changes nothing even after another scanner merged in between", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    mergeAudit(c.home, [finding("lib/reports.ts#loadReports", { kind: "untrusted-input" })], "2026-12-20T10:00:00Z");
    const bytes = readFileSync(join(storeOf(c.home), "findings.json"), "utf8");
    assert.equal(importCs(c).code, 0);
    assert.equal(readFileSync(join(storeOf(c.home), "findings.json"), "utf8"), bytes);
  });

  test("a report changed after it was imported is refused, and nothing changes", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    const bytes = readFileSync(join(storeOf(c.home), "findings.json"), "utf8");
    const file = join(c.cs, "CLAUDE-SECURITY-RESULTS.jsonl");
    const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    rows[0].severity = "CRITICAL";
    writeFileSync(file, jsonl(rows));
    const r = importCs(c);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /changed since it was imported/);
    assert.match(r.stderr, /scan again, so the new report has its own scan id, and import that; or put this report back as it was/);
    assert.equal(readFileSync(join(storeOf(c.home), "findings.json"), "utf8"), bytes);
    assert.equal(runDirs(c.home).length, 1);
  });

  test("a report rendered again with the same findings is the same report", () => {
    const c = setup();
    assert.equal(importCs(c).code, 0);
    editStamp(c, (s) => ({ ...s, generated_at: "2026-12-19T11:00:00+00:00", duration_s: 2400 }));
    const r = importCs(c);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /already imported/);
  });

  test("the run's name and digest come from the report alone", () => {
    const a = buildRun(fixtureReport(), { repo: REPO });
    assert.deepEqual(buildRun(fixtureReport(), { repo: REPO }), a);
    assert.match(a.run.id, /^claude-security-0f0f0f0f-0000-4000-8000-000000000001-[0-9a-f]{6}$/);
    assert.notEqual(buildRun(fixtureReport(), { repo: "example-org/billing-app" }).run.id, a.run.id, "another repo is another run");
    assert.deepEqual(checkRunFindings(a.findings.map((f) => JSON.stringify(f)).join("\n")).errors, []);
  });

  test("a SARIF file imported twice changes nothing", () => {
    const c = setup();
    assert.equal(importSarif(c).code, 0);
    const bytes = readFileSync(join(storeOf(c.home), "findings.json"), "utf8");
    const again = importSarif(c);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already imported/);
    assert.equal(readFileSync(join(storeOf(c.home), "findings.json"), "utf8"), bytes);
  });

  test("a SARIF file with no times imports once, however often it is touched or copied", () => {
    const c = setup();
    const log = JSON.parse(readFileSync(c.sarif, "utf8"));
    delete log.runs[0].invocations;
    writeFileSync(c.sarif, JSON.stringify(log));
    utimesSync(c.sarif, new Date("2026-12-20T09:00:00Z"), new Date("2026-12-20T09:00:00Z"));
    assert.equal(importSarif(c).code, 0);
    const bytes = readFileSync(join(storeOf(c.home), "findings.json"), "utf8");
    utimesSync(c.sarif, new Date("2026-12-22T15:30:00Z"), new Date("2026-12-22T15:30:00Z"));
    const again = importSarif(c);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already imported/);
    const copy = join(c.repo, "copy.sarif");
    writeFileSync(copy, JSON.stringify(log, null, 4));
    const third = cli(c.home, ["--sarif", copy, "--server", SERVER, "--board", BOARD, "--repo", REPO]);
    assert.equal(third.code, 0, third.stderr);
    assert.match(third.stdout, /already imported/);
    assert.equal(readFileSync(join(storeOf(c.home), "findings.json"), "utf8"), bytes);
    assert.equal(runDirs(c.home).length, 1);
  });

  test("a SARIF run is named after its automationDetails.guid when it has one", () => {
    const c = setup();
    const r = cli(c.home, ["--sarif", c.extSarif, "--server", SERVER, "--board", BOARD, "--repo", REPO]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(onlyRun(c.home), /^exampleql-5e1f2a3b-0000-4000-8000-0000000000aa-[0-9a-f]{6}$/);
  });

  test("an unmerged run folder left by an import cut short is reused, its files replaced whole and never through a symlink", () => {
    const c = setup();
    const { run: r } = buildRun(fixtureReport(), { repo: REPO });
    const made = spawnSync(process.execPath, [STORE, "new-run", "--server", SERVER, "--board", BOARD, "--source", "claude-security", "--id", r.id], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: c.home } });
    assert.equal(made.status, 0, made.stderr);
    const dir = made.stdout.trim();
    const outside = join(c.repo, "outside.json");
    writeFileSync(outside, "left alone\n");
    symlinkSync(outside, join(dir, "run.json"));
    writeFileSync(join(dir, "findings.jsonl"), "half a line");
    const out = importCs(c);
    assert.equal(out.code, 0, out.stderr);
    assert.equal(readFileSync(outside, "utf8"), "left alone\n");
    assert.ok(lstatSync(join(dir, "run.json")).isFile());
    assert.equal(linesOf(c.home, r.id).length, 4);
  });
});

describe("a SARIF file", () => {
  test("imports another tool's results as suspected, under the tool's name", () => {
    const c = setup();
    const r = importSarif(c);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /1 result\(s\) of run 0 are not failures/);
    assert.match(r.stderr, /1 result\(s\) of run 0 are suppressed/);
    const id = onlyRun(c.home);
    assert.match(id, /^examplelint-security-[0-9a-f]{16}-[0-9a-f]{6}$/, "no automationDetails.guid: a digest of the SARIF run");
    const rj = runOf(c.home, id);
    assert.equal(rj.source, "examplelint-security");
    assert.equal(rj.commit, "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432");
    assert.equal(rj.scope.full, false, "a SARIF file never says it read the whole repo");
    assert.equal(rj.ended_at, "2026-12-20T08:00:00.250Z");
    assert.equal(rj.started_at, "2026-12-20T07:58:00Z");
    const lines = linesOf(c.home, id);
    assert.equal(lines.length, 2, "two path results in one file under one rule fold into one finding");
    const sql = lines.find((f) => f.sink === "app/api/search/route.ts#GET");
    assert.equal(sql.state, "suspected");
    assert.equal(sql.severity, "high", "security-severity 8.8");
    assert.equal(sql.confidence, "high", "precision high");
    assert.equal(sql.kind, "untrusted-input");
    assert.equal(sql.cwe, "CWE-89");
    assert.equal(sql.title, "Database query built from user-controlled sources");
    assert.equal(sql.recommendation, "Use a parameterised query.");
    assert.equal(sql.rule, "js/sql-injection");
    const path = lines.find((f) => f.sink.startsWith("lib/files.ts"));
    assert.equal(path.sink, "lib/files.ts#(js/path-injection)", "no function named: the rule in brackets");
    assert.equal(path.kind, "files-and-storage");
    assert.equal(path.severity, "medium", "level warning");
    assert.deepEqual(path.evidence.map((e) => e.line), [14, 30]);
    assert.ok(kept(c.home).findings.every((e) => e.state === "suspected"));
  });

  test("finds a rule kept in a tool extension, the way SARIF 2.1.0 names it, and never takes another rule's", () => {
    const c = setup();
    const r = cli(c.home, ["--sarif", c.extSarif, "--server", SERVER, "--board", BOARD, "--repo", REPO]);
    assert.equal(r.code, 0, r.stderr);
    const lines = linesOf(c.home, onlyRun(c.home));
    assert.deepEqual(lines.map((f) => f.sink), ["app/api/search/route.ts#GET", "lib/reports.ts#loadReports", "lib/search.ts#find"]);
    for (const f of lines) {
      assert.equal(f.rule, "js/sql-injection", f.sink);
      assert.equal(f.cwe, "CWE-89", f.sink);
      assert.equal(f.kind, "untrusted-input", f.sink);
      assert.equal(f.severity, "high", f.sink);
      assert.equal(f.confidence, "high", f.sink);
      assert.equal(f.title, "Database query built from user-controlled sources", f.sink);
      assert.equal(f.recommendation, "Use a parameterised query.", f.sink);
    }
  });

  test("with no git repo and no --repo-dir, the repo is the SARIF file's folder, as for a report folder", () => {
    const c = setup({ map: true });
    const elsewhere = join(scratch, `cwd-${++count}`);
    mkdirSync(elsewhere);
    const r = cli(c.home, ["--sarif", c.sarif, "--server", SERVER, "--board", BOARD], { cwd: elsewhere });
    assert.equal(r.code, 0, r.stderr);
    const id = onlyRun(c.home);
    assert.equal(runOf(c.home, id).repo, "example-org/reports-app", "named from versionControlProvenance");
    assert.equal(linesOf(c.home, id).find((f) => f.sink === "app/api/search/route.ts#GET").node, "search", "the map of the SARIF file's folder");
  });

  test("names the repo from versionControlProvenance when the folder has no remote", () => {
    const c = setup();
    assert.equal(importSarif(c, ["--repo-dir", c.repo]).code, 0);
    assert.equal(runOf(c.home, onlyRun(c.home)).repo, "example-org/reports-app");
  });

  test("a file: URI is made relative to the repo; one outside it is left out", () => {
    const c = setup();
    const log = JSON.parse(readFileSync(c.sarif, "utf8"));
    const loc = (uri) => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 5 } } }];
    log.runs[0].results = [
      { ruleId: "js/sql-injection", ruleIndex: 0, message: { text: "x" }, locations: loc(`file://${c.repo}/lib/inside.ts`) },
      { ruleId: "js/sql-injection", ruleIndex: 0, message: { text: "y" }, locations: loc("file:///somewhere/else/lib/outside.ts") },
    ];
    delete log.runs[0].invocations;
    writeFileSync(c.sarif, JSON.stringify(log));
    const r = importSarif(c, ["--repo", REPO, "--repo-dir", c.repo]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /name no file inside the repo/);
    const lines = linesOf(c.home, onlyRun(c.home));
    assert.deepEqual(lines.map((f) => f.sink), ["lib/inside.ts#(js/sql-injection)"]);
  });

  test("a file that is not SARIF 2.1.0 is refused", () => {
    const c = setup();
    writeFileSync(c.sarif, JSON.stringify({ version: "1.0.0", runs: [] }));
    assert.equal(importSarif(c).code, 1);
    writeFileSync(c.sarif, "not json");
    assert.equal(importSarif(c).code, 1);
    assert.deepEqual(readdirSync(c.home), []);
  });
});

describe("secrets", () => {
  // Built at run time, so no value shaped like a key is ever committed.
  const fakeKey = ["sk", "live", "x".repeat(24)].join("_");

  test("a snippet holding a secret is dropped, and a value shaped like one is withheld from every text", () => {
    const rows = [
      {
        id: "cs-0101",
        title: "The payments key is written in the source",
        impact: `Anyone with the repo can charge cards with ${fakeKey}.`,
        file: "config/payments.ts",
        line: 12,
        description: `PAYMENTS_API_KEY is set to "${fakeKey}".`,
        exploit_scenario: "Someone with read access uses the key.",
        preconditions: [],
        category: "Use of Hard-coded Credentials",
        severity: "HIGH",
        confidence: "high",
        recommendation: "Read it from the environment.",
        cwe_id: "CWE-1050",
        snippet: `const PAYMENTS_API_KEY = "${fakeKey}"`,
        symbol: "PAYMENTS_API_KEY",
        declared_line: 12,
        via_change: null,
        other_cwe_ids: [],
        also_at: [],
        claudeSecurityPluginFindingId: "c0ffee00-0000-4000-8000-000000000101",
      },
    ];
    const stamp = readFileSync(join(FIXTURES, CS_NAME, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json"), "utf8");
    const report = claudeSecurityReport({ jsonl: jsonl(rows), stamp, stampName: "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json" });
    const { findings } = buildRun(report, { repo: REPO });
    const text = JSON.stringify(findings);
    assert.ok(!text.includes(fakeKey), "the value is nowhere");
    assert.equal(findings[0].snippet, undefined);
    assert.equal(findings[0].sink, "config/payments.ts#PAYMENTS_API_KEY", "the file and the variable stay");
    assert.deepEqual(findings[0].evidence[0], { path: "config/payments.ts", line: 12, shows: "where the scanner reports it" });
    assert.match(findings[0].description, /PAYMENTS_API_KEY is set to "\[withheld\]"/);

    // A credential CWE's snippet goes even when it looks harmless.
    const cred = claudeSecurityReport({ jsonl: jsonl([{ ...rows[0], cwe_id: "CWE-798", snippet: "const KEY = load()" }]), stamp, stampName: "x.json" });
    assert.equal(buildRun(cred, { repo: REPO }).findings[0].snippet, undefined);
  });

  test("withholdSecrets keeps a name and withholds its value", () => {
    const pw = ["hunter", "2", "hunter", "2"].join("");
    assert.equal(withholdSecrets(`password: "${pw}"`), `password: "[withheld]"`);
    assert.equal(withholdSecrets("const total = sum(items)"), "const total = sum(items)");
    assert.ok(holdsSecret(fakeKey));
    assert.ok(!holdsSecret("the API key is read from PAYMENTS_API_KEY"));
  });
});

describe("the rules, as pure functions", () => {
  test("the CWE table in the reference file is the table the importer uses", () => {
    const md = readFileSync(REFERENCE, "utf8");
    const section = md.slice(md.indexOf("### Kind from CWE"));
    assert.ok(section.length > 0 && md.includes("### Kind from CWE"), "the reference has the table");
    const table = {};
    for (const m of section.matchAll(/^\| `([a-z0-9-]+)` \| ([0-9, ]+) \|$/gm)) table[m[1]] = m[2].split(",").map((s) => Number(s.trim()));
    assert.deepEqual(table, CWE_KINDS);
    const all = Object.values(CWE_KINDS).flat();
    assert.equal(new Set(all).size, all.length, "a CWE is listed once");
  });

  test("kinds, CWEs, severities, sources and paths", () => {
    assert.equal(cweNumber("CWE-089"), 89);
    assert.equal(cweNumber("cwe_79"), 79);
    assert.equal(cweNumber("not one"), null);
    assert.equal(kindOfCwes(["CWE-1050", "CWE-89"]), "untrusted-input", "the first listed CWE");
    assert.equal(kindOfCwes([]), "other");
    assert.deepEqual([9.1, 7, 4, 0.1, 0, "x", undefined].map(severityFromScore), ["critical", "high", "medium", "low", null, null, null]);
    assert.equal(sourceOf("ExampleLint Security"), "examplelint-security");
    assert.equal(sourceOf("!!!"), "sarif");
    assert.equal(storePath("./lib/a b#c.ts"), "lib/a%20b%23c.ts");
    assert.equal(storePath("lib/../app/x.ts"), "app/x.ts");
    assert.equal(storePath("../outside.ts"), null);
    assert.equal(storePath("/abs/path.ts"), null);
    assert.equal(sinkOf("lib/a.ts", "  load\nAll ", "CWE-1"), "lib/a.ts#load All");
    assert.equal(sinkOf("lib/a.ts", "", "CWE-89"), "lib/a.ts#(CWE-89)");
    assert.ok(parseFingerprint(`other:${sinkOf("lib/a.ts", "", null)}`));
    assert.equal(utc("2026-12-19T10:15:00+02:00"), "2026-12-19T08:15:00Z");
    assert.equal(repoFromRemote("https://github.com/example-org/reports-app.git"), "example-org/reports-app");
    assert.equal(repoFromRemote("git@github.com:example-org/reports-app.git"), "example-org/reports-app");
    assert.equal(repoFromRemote("nope"), null);
  });

  test("two rows that come out with one fingerprint fold into one line, the higher severity first", () => {
    const stamp = readFileSync(join(FIXTURES, CS_NAME, "CLAUDE-SECURITY-REVISION-1a2b3c4d5e6f-dirty.json"), "utf8");
    const base = JSON.parse(readFileSync(join(FIXTURES, CS_NAME, "CLAUDE-SECURITY-RESULTS.jsonl"), "utf8").split("\n")[2]);
    const rows = [
      { ...base, id: "cs-a", severity: "LOW", line: 30 },
      { ...base, id: "cs-b", severity: "HIGH", line: 21 },
    ];
    const { findings } = buildRun(claudeSecurityReport({ jsonl: jsonl(rows), stamp, stampName: "s.json" }), { repo: REPO });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].id, "cs-b");
    assert.equal(findings[0].severity, "high");
    assert.deepEqual(findings[0].also_at.map((a) => [a.id, a.line]), [["cs-a", 30]]);
  });
});
