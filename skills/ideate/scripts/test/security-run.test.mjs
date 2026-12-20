// The audit's run-folder steps, on an invented app in a temp home: which
// server's folder, merging the lanes' findings by sink, and joining them with
// the second readers' verdicts and the coverage into the files the findings
// store merges. Nothing here touches the real home folder or any real repo.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, COMMIT, ENTRY_POINTS, writeMap, suspected, verdict, laneCoverage, jsonl, allKinds, repoLaneCoverage } from "./security-fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = join(HERE, "..", "security-run.mjs");
const SCOPE = join(HERE, "..", "security-scope.mjs");
const STORE = join(HERE, "..", "..", "..", "_shared", "scripts", "security-store.mjs");
const SERVER = "https://reports.example.test";

let scratch;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "security-run-test-")));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

let homes = 0;
function freshHome() {
  const h = join(scratch, `home-${++homes}`);
  mkdirSync(h);
  return h;
}

function node(script, args, { home, env = {}, cwd = scratch } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home ?? scratch, CLAUDE_CONFIG_DIR: home ?? scratch, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const run = (args, opts) => node(RUN, args, opts);

/** A new run folder from the findings store, as the director makes it. */
function newRun(home) {
  const r = node(STORE, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"], { home });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.trim();
}

/** Write a worker's file under the run's work/ folder. */
function put(runDir, rel, body) {
  const p = join(runDir, "work", rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body, null, 2));
}

/** The scope file the director saves from security-scope.mjs. */
function putScope(runDir) {
  const app = join(scratch, `app-${basename(runDir)}`);
  writeMap(app);
  const r = node(SCOPE, [app]);
  assert.equal(r.code, 0, r.stderr);
  put(runDir, "scope.json", r.stdout);
}

const A = "lib/reports.ts#loadReports";
const B = "lib/tools/export.ts#exportReport";
const C = "app/api/cron/export/route.ts#GET";

/** Two door lanes that reach the same flaw (A) through different doors, and more. */
function putLanes(runDir) {
  put(runDir, "findings/session-routes.jsonl", jsonl([suspected(A, { lane: "session-routes" }), suspected(C, { lane: "session-routes", kind: "webhooks-and-outbound", id: "export-job/no-secret", path: "app/api/cron/export/route.ts", line: 4 })]));
  put(runDir, "findings/agent-tools.jsonl", jsonl([suspected(A, { lane: "agent-tools", id: "tool-list/team-id", path: "lib/tools/list.ts", line: 12 }), suspected(B, { lane: "agent-tools", id: "tool-export/any-report", path: "lib/tools/export.ts", line: 20 })]));
  put(runDir, "findings/secrets-and-config.jsonl", "");
}

describe("server: the folder's server, by the harness loader's rule", () => {
  test("the person's logbook MCP entry gives the origin; the key is never printed", () => {
    const home = freshHome();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: "http://localhost:3000/api/mcp/reports", headers: { Authorization: "Bearer lb_test_not_a_real_key" } } } }));
    const r = run(["server"], { home });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^server=http:\/\/localhost:3000$/m);
    assert.match(r.stdout, /^from=config$/m);
    assert.doesNotMatch(r.stdout + r.stderr, /lb_test_not_a_real_key/);
  });

  test("LOGBOOK_API_KEY with no entry: the hosted Logbook, as the loader does", () => {
    const home = freshHome();
    const r = run(["server"], { home, env: { LOGBOOK_API_KEY: "lb_test_not_a_real_key" } });
    assert.match(r.stdout, /^server=https:\/\/www\.logbk\.dev$/m);
    assert.match(r.stdout, /^from=config$/m);
    assert.doesNotMatch(r.stdout + r.stderr, /lb_test_not_a_real_key/);
  });

  test("no key and no entry: the hosted Logbook, said to be assumed", () => {
    const home = freshHome();
    const r = run(["server"], { home });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^server=https:\/\/www\.logbk\.dev$/m);
    assert.match(r.stdout, /^from=default$/m);
    assert.match(r.stdout, /^note=/m);
  });
});

describe("merge-lanes: one finding per kind and sink", () => {
  test("two lanes reaching one sink are one finding, crediting both lanes and joining their evidence", () => {
    const home = freshHome();
    const dir = newRun(home);
    putLanes(dir);
    const r = run(["merge-lanes", dir]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual({ lanes: out.lanes, reported: out.reported, merged: out.merged }, { lanes: 3, reported: 4, merged: 3 });
    assert.deepEqual(out.across_lanes, [{ fingerprint: `access-control:${A}`, lanes: ["agent-tools", "session-routes"] }]);
    const merged = readFileSync(join(dir, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const a = merged.find((f) => f.sink === A);
    assert.equal(a.fingerprint, `access-control:${A}`);
    assert.deepEqual(a.lanes, ["agent-tools", "session-routes"]);
    assert.deepEqual(a.evidence.map((e) => `${e.path}:${e.line}`).sort(), ["app/api/reports/route.ts:31", "lib/tools/list.ts:12"]);
    assert.equal(a.state, "suspected");
    assert.equal(new Set(merged.map((f) => f.id)).size, 3);
  });

  test("a finding without a sink is refused, naming its lane and id; nothing is written", () => {
    const home = freshHome();
    const dir = newRun(home);
    const bad = suspected(A);
    delete bad.sink;
    put(dir, "findings/session-routes.jsonl", jsonl([bad]));
    const r = run(["merge-lanes", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /session-routes.*reports-api\/loadreports.*sink/);
    assert.equal(existsSync(join(dir, "work", "merged.jsonl")), false);
  });

  test("a grade from a finder is dropped: only a second reader grades", () => {
    const home = freshHome();
    const dir = newRun(home);
    put(dir, "findings/session-routes.jsonl", jsonl([{ ...suspected(A), severity: "critical", confidence: "high" }]));
    assert.equal(run(["merge-lanes", dir]).code, 0);
    const [f] = readFileSync(join(dir, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(f.severity, undefined);
    assert.equal(f.confidence, undefined);
  });

  test("refuses a folder inside a git working tree", () => {
    const repo = join(scratch, "a-repo");
    mkdirSync(join(repo, "audit", "work", "findings"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    writeFileSync(join(repo, "audit", "work", "findings", "x.jsonl"), jsonl([suspected(A)]));
    const r = run(["merge-lanes", join(repo, "audit")]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /git working tree/);
  });
});

describe("join: the run's files, the coverage line and the summary", () => {
  /** A run through the finders and the second readers, ready to join. */
  function readied() {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    putLanes(dir);
    assert.equal(run(["merge-lanes", dir]).code, 0);
    const merged = readFileSync(join(dir, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const id = (sink) => merged.find((f) => f.sink === sink).id;
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed", { severity: "high" }), verdict(id(B), "unclear", { would_settle: "a request against the running app as a second team" })]));
    put(dir, "verdicts/batch-2.jsonl", jsonl([verdict(id(C), "refuted")]));
    const all = allKinds();
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": all, "reports-page": all, "export-job": { ...all, "untrusted-input": "partly" } }));
    put(dir, "coverage/agent-tools.json", laneCoverage("agent-tools", { "tool-list": all, "tool-export": { ...all, "files-and-storage": "n/a" } }));
    put(dir, "coverage/secrets-and-config.json", repoLaneCoverage("secrets-and-config"));
    put(dir, "coverage/dependencies.json", repoLaneCoverage("dependencies"));
    put(dir, "notes/session-routes.jsonl", jsonl([{ lane: "session-routes", note: "Any member may delete a report shared with their team", path: "lib/reports.ts", line: 120, owner_decision: true }]));
    return { home, dir, id };
  }
  const joinArgs = (dir, extra = []) => ["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-19T09:40:00Z", ...extra];

  test("writes run.json, findings.jsonl, coverage.json, notes.jsonl and summary.md that the store merges", () => {
    const { home, dir } = readied();
    const r = run(joinArgs(dir));
    assert.equal(r.code, 0, r.stderr);
    for (const f of ["run.json", "findings.jsonl", "coverage.json", "notes.jsonl", "summary.md"]) assert.ok(existsSync(join(dir, f)), f);
    const runJson = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    assert.equal(runJson.id, basename(dir));
    assert.equal(runJson.source, "logbook-audit");
    assert.equal(runJson.depth, "standard");
    const m = node(STORE, ["merge", dir, "--json"], { home });
    assert.equal(m.code, 0, m.stderr);
    assert.equal(JSON.parse(m.stdout).added, 3);
  });

  test("findings.jsonl: every merged finding with its verdict, confirmed first and worst first", () => {
    const { dir } = readied();
    assert.equal(run(joinArgs(dir)).code, 0);
    const lines = readFileSync(join(dir, "findings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((f) => [f.sink, f.state, f.severity ?? null]), [
      [A, "confirmed", "high"],
      [B, "unclear", null],
      [C, "refuted", null],
    ]);
    assert.equal(lines[1].would_settle, "a request against the running app as a second team");
    assert.deepEqual(lines[0].lanes, ["agent-tools", "session-routes"]);
  });

  test("the summary's first line is the coverage line; it lists what was only partly read and what was not checked", () => {
    const { dir } = readied();
    const r = run(joinArgs(dir));
    const out = JSON.parse(r.stdout);
    assert.deepEqual({ checked: out.checked, total: out.total }, { checked: 4, total: 6 });
    assert.deepEqual(out.partly, ["export-job"]);
    assert.deepEqual(out.not_checked, ["payments-webhook"]);
    const summary = readFileSync(join(dir, "summary.md"), "utf8").split("\n");
    assert.equal(summary[0], `Checked 4 of 6 entry points at ${COMMIT}, standard depth.`);
    assert.equal(out.first_line, summary[0]);
    assert.match(summary[1], /^Partly read \(1\): export-job \(untrusted-input partly\)$/);
    assert.match(summary[2], /^Not checked \(1\): payments-webhook$/);
    assert.match(summary.join("\n"), /1 confirmed · 1 unclear, would need the running app · 1 disproved and dropped/);
    assert.match(summary.join("\n"), /Reached through more than one door/);
    assert.match(summary.join("\n"), /Nothing here says the app is safe\. It says what a careful reading found\./);
  });

  test("the summary never says the app is secure or passed, even with nothing confirmed", () => {
    const { dir, id } = readied();
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "refuted"), verdict(id(B), "refuted")]));
    assert.equal(run(joinArgs(dir)).code, 0);
    const summary = readFileSync(join(dir, "summary.md"), "utf8");
    assert.match(summary, /Nothing confirmed in what was checked\./);
    assert.doesNotMatch(summary, /\bsecure\b|\bpassed\b|no issues/i);
  });

  test("full only when every entry point has every door kind read, and both whole-repo lanes ran", () => {
    const { dir } = readied();
    const full = () => JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).scope.full;
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(full(), false, "two entry points were not fully read");
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": allKinds(), "reports-page": allKinds(), "export-job": allKinds(), "payments-webhook": allKinds() }));
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(full(), true);
    rmSync(join(dir, "work", "coverage", "dependencies.json"));
    const out = JSON.parse(run(joinArgs(dir)).stdout);
    assert.equal(full(), false, "a whole-repo lane did not run");
    assert.deepEqual(out.repo_kinds_not_read, ["dependencies"]);
    put(dir, "coverage/dependencies.json", repoLaneCoverage("dependencies", "partly"));
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(full(), false, "a whole-repo lane only partly read");
    put(dir, "coverage/dependencies.json", repoLaneCoverage("dependencies"));
    assert.equal(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "quick", "--started-at", "2026-12-19T09:40:00Z"]).code, 0);
    assert.equal(full(), false, "quick is never full");
    assert.equal(run(joinArgs(dir, ["--partial", "only the reports door"])).code, 0);
    const partial = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    assert.deepEqual(partial.scope, { full: false, note: "only the reports door" });
    assert.match(readFileSync(join(dir, "summary.md"), "utf8").split("\n")[0], /^Checked 6 of 6 entry points at 1a2b3c4, standard depth \(only the reports door\)\.$/);
  });

  test("a kind a finder did not mention is not read: one kind at every door checks nothing and is not full", () => {
    const { dir } = readied();
    const one = { "access-control": "examined" };
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", Object.fromEntries(ENTRY_POINTS.map((e) => [e, one]))));
    rmSync(join(dir, "work", "coverage", "agent-tools.json"));
    const out = JSON.parse(run(joinArgs(dir)).stdout);
    assert.equal(out.checked, 0);
    assert.equal(out.full, false);
    assert.match(out.first_line, /^Checked 0 of 6 entry points/);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /reports-api \(.*sign-in-and-sessions not listed/);
  });

  test("n/a counts as read only when the finder wrote it, and never for access control", () => {
    const { dir } = readied();
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", Object.fromEntries(ENTRY_POINTS.map((e) => [e, allKinds({ "access-control": "n/a" })]))));
    rmSync(join(dir, "work", "coverage", "agent-tools.json"));
    const out = JSON.parse(run(joinArgs(dir)).stdout);
    assert.equal(out.checked, 0);
  });

  test("quick depth: an entry point counts as checked when access control was examined, and the line says so", () => {
    const { dir } = readied();
    const ac = { "access-control": "examined" };
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": ac, "reports-page": ac }));
    rmSync(join(dir, "work", "coverage", "agent-tools.json"));
    const out = JSON.parse(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "quick", "--started-at", "2026-12-19T09:40:00Z"]).stdout);
    assert.equal(out.first_line, `Checked 2 of 6 entry points at ${COMMIT}, quick depth (access control only).`);
    assert.equal(out.full, false);
  });

  test("a lane drawn in work/lanes.json with no coverage file keeps the run from being full", () => {
    const { dir } = readied();
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": allKinds(), "reports-page": allKinds(), "export-job": allKinds(), "payments-webhook": allKinds() }));
    put(dir, "lanes.json", { lanes: [{ id: "session-routes" }, { id: "agent-tools" }, { id: "billing-hooks" }, { id: "secrets-and-config" }, { id: "dependencies" }] });
    const out = JSON.parse(run(joinArgs(dir)).stdout);
    assert.equal(out.full, false);
    assert.deepEqual(out.lanes_without_coverage, ["billing-hooks"]);
  });

  test("every merged finding needs a second reader's verdict; only confirmed ones carry a grade", () => {
    const { dir, id } = readied();
    put(dir, "verdicts/batch-2.jsonl", "");
    let r = run(joinArgs(dir));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /export-job\/no-secret.*no verdict/);
    assert.equal(existsSync(join(dir, "run.json")), false);
    put(dir, "verdicts/batch-2.jsonl", jsonl([{ ...verdict(id(C), "refuted"), severity: "low" }]));
    r = run(joinArgs(dir));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /only a confirmed finding is graded/);
    put(dir, "verdicts/batch-2.jsonl", jsonl([{ ...verdict(id(C), "confirmed"), severity: undefined }]));
    assert.match(run(joinArgs(dir)).stderr, /severity/);
    put(dir, "verdicts/batch-2.jsonl", jsonl([verdict(id(C), "refuted"), verdict("nobody/nothing", "refuted")]));
    assert.match(run(joinArgs(dir)).stderr, /nobody\/nothing.*not a merged finding/);
  });

  test("deep is not available yet", () => {
    const { dir } = readied();
    const r = run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "deep", "--started-at", "2026-12-19T09:40:00Z"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /deep.*not available yet/);
  });

  test("joining again before the store merge keeps the run's end time, so the run is the same run", () => {
    const { home, dir } = readied();
    assert.equal(run(joinArgs(dir)).code, 0);
    const first = readFileSync(join(dir, "run.json"), "utf8");
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(readFileSync(join(dir, "run.json"), "utf8"), first);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0, "merging again is a no-op");
  });

  test("never writes outside the run folder", () => {
    const { home, dir } = readied();
    const before = readdirSync(dirname(dir));
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.deepEqual(readdirSync(dirname(dir)), before);
    assert.equal(existsSync(join(dirname(dirname(dir)), "findings.json")), false, "the store's own merge writes the kept list");
    assert.ok(home);
  });
});

describe("the whole run, as the director drives it", () => {
  test("new-run, scope, lanes, merge-lanes, verdicts, join, store merge, then decide", () => {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    putLanes(dir);
    assert.equal(run(["merge-lanes", dir]).code, 0);
    const merged = readFileSync(join(dir, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    put(dir, "verdicts/b1.jsonl", jsonl(merged.map((f) => verdict(f.id, f.sink === A ? "confirmed" : "refuted"))));
    const all = { "access-control": "examined", "sign-in-and-sessions": "examined" };
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", Object.fromEntries(ENTRY_POINTS.map((e) => [e, all]))));
    assert.equal(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-19T09:40:00Z"]).code, 0);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0);
    const d = node(STORE, ["decide", "--server", SERVER, "--board", "reports", "--repo", REPO, "--fingerprint", `access-control:${A}`, "--decision", "filed", "--log", "LOG-7", "--by", "Sam Rivera"], { home });
    assert.equal(d.code, 0, d.stderr);
    const triage = JSON.parse(readFileSync(join(dirname(dirname(dir)), "triage.json"), "utf8"));
    assert.equal(triage.decisions[0].log, "LOG-7");
  });
});

describe("a later, narrower run never marks a finding gone", () => {
  test("run 1 confirms a finding; run 2 reads one kind and finds nothing; the finding is still seen", () => {
    const home = freshHome();
    const fp = "untrusted-input:lib/reports.ts#sortBy";
    const one = newRun(home);
    putScope(one);
    put(one, "findings/session-routes.jsonl", jsonl([suspected("lib/reports.ts#sortBy", { kind: "untrusted-input" })]));
    assert.equal(run(["merge-lanes", one]).code, 0);
    const [f] = readFileSync(join(one, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    put(one, "verdicts/batch-1.jsonl", jsonl([verdict(f.id, "confirmed", { severity: "medium" })]));
    put(one, "coverage/doors.json", laneCoverage("doors", Object.fromEntries(ENTRY_POINTS.map((e) => [e, allKinds()]))));
    put(one, "coverage/secrets-and-config.json", repoLaneCoverage("secrets-and-config"));
    put(one, "coverage/dependencies.json", repoLaneCoverage("dependencies"));
    const r1 = run(["join", one, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-18T09:40:00Z"]);
    assert.equal(r1.code, 0, r1.stderr);
    assert.equal(JSON.parse(r1.stdout).full, true);
    assert.equal(node(STORE, ["merge", one], { home }).code, 0);

    const two = newRun(home);
    putScope(two);
    put(two, "findings/doors.jsonl", "");
    assert.equal(run(["merge-lanes", two]).code, 0);
    put(two, "coverage/doors.json", laneCoverage("doors", Object.fromEntries(ENTRY_POINTS.map((e) => [e, { "access-control": "examined" }]))));
    const r2 = run(["join", two, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-18T10:00:00Z"]);
    assert.equal(r2.code, 0, r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.full, false);
    assert.match(j2.first_line, /^Checked 0 of 6/);
    assert.equal(node(STORE, ["merge", two], { home }).code, 0);
    const kept = JSON.parse(readFileSync(join(dirname(dirname(two)), "findings.json"), "utf8"));
    assert.equal(kept.findings.find((e) => e.fingerprint === fp).seen, true);
  });
});

describe("triage: the findings this audit reported, whoever reported them last", () => {
  /** An audit run that confirmed A (high) and B (low), refuted C, left D unclear; stored. */
  function stored() {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    const D = "lib/tools/list.ts#listReports";
    putLanes(dir);
    put(dir, "findings/extra.jsonl", jsonl([suspected(D, { lane: "extra", id: "tool-list/list-any" })]));
    assert.equal(run(["merge-lanes", dir]).code, 0);
    const merged = readFileSync(join(dir, "work", "merged.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const id = (sink) => merged.find((f) => f.sink === sink).id;
    put(dir, "verdicts/b.jsonl", jsonl([verdict(id(A), "confirmed", { severity: "high" }), verdict(id(B), "confirmed", { severity: "low" }), verdict(id(C), "refuted"), verdict(id(D), "unclear", { would_settle: "a request as another team" })]));
    assert.equal(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-19T09:40:00Z"]).code, 0);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0);
    return { home, dir, merged, id, D };
  }
  const fps = (list) => list.map((f) => f.fingerprint);

  test("confirmed findings worst first; unclear listed apart; refuted left out", () => {
    const { dir } = stored();
    const r = run(["triage", dir]);
    assert.equal(r.code, 0, r.stderr);
    const t = JSON.parse(r.stdout);
    assert.deepEqual(fps(t.to_decide), [`access-control:${A}`, `access-control:${B}`]);
    assert.deepEqual(t.to_decide.map((f) => f.severity), ["high", "low"]);
    assert.deepEqual(fps(t.unclear), ["access-control:lib/tools/list.ts#listReports"]);
    assert.equal(t.unclear[0].would_settle, "a request as another team");
  });

  test("a finding a later run reports again (an import, a closer look) stays in triage, with its newest verdict", () => {
    const { home, dir, merged } = stored();
    // A later run of another source reports B again, as suspected: it becomes B's last_run.
    const other = node(STORE, ["new-run", "--server", SERVER, "--board", "reports", "--source", "example-scanner"], { home }).stdout.trim();
    const b = merged.find((f) => f.sink === B);
    writeFileSync(join(other, "run.json"), JSON.stringify({ version: 1, id: basename(other), source: "example-scanner", repo: REPO, commit: COMMIT, depth: null, scope: { full: false }, started_at: "2026-12-18T10:00:00Z", ended_at: new Date(Date.now() + 1000).toISOString().replace(/\.\d+Z$/, "Z") }));
    writeFileSync(join(other, "findings.jsonl"), jsonl([{ id: "x/1", kind: b.kind, title: "Imported", state: "suspected", fingerprint: b.fingerprint }]));
    assert.equal(node(STORE, ["merge", other], { home }).code, 0);
    const kept = JSON.parse(readFileSync(join(dirname(dirname(dir)), "findings.json"), "utf8"));
    assert.equal(kept.findings.find((e) => e.fingerprint === b.fingerprint).last_run, basename(other));
    const t = JSON.parse(run(["triage", dir]).stdout);
    assert.deepEqual(fps(t.to_decide), [`access-control:${A}`, `access-control:${B}`]);
  });

  test("a closer-look run named with --also brings its finding back with the new verdict", () => {
    const { home, dir, D } = stored();
    const closer = newRun(home);
    const line = JSON.parse(readFileSync(join(dir, "findings.jsonl"), "utf8").trim().split("\n").find((l) => l.includes(D)));
    for (const k of ["state", "severity", "confidence", "checked", "reason", "would_settle"]) delete line[k];
    put(closer, "scope.json", readFileSync(join(dir, "work", "scope.json"), "utf8"));
    put(closer, "merged.jsonl", jsonl([{ ...line, state: "suspected" }]));
    put(closer, "verdicts/closer.jsonl", jsonl([verdict(line.id, "confirmed", { severity: "medium" })]));
    const rj = run(["join", closer, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-18T10:30:00Z", "--partial", `a closer look at ${line.id}`]);
    assert.equal(rj.code, 0, rj.stderr);
    assert.equal(node(STORE, ["merge", closer], { home }).code, 0);
    const t = JSON.parse(run(["triage", dir, "--also", basename(closer)]).stdout);
    assert.ok(fps(t.to_decide).includes(line.fingerprint));
    assert.deepEqual(fps(t.unclear), []);
  });

  test("decided findings are left out, an open one is asked again: a resumed triage goes on where it stopped", () => {
    const { home, dir } = stored();
    const decide = (fp, args) => node(STORE, ["decide", "--server", SERVER, "--board", "reports", "--repo", REPO, "--fingerprint", fp, "--by", "Sam", ...args], { home });
    assert.equal(decide(`access-control:${A}`, ["--decision", "accepted", "--reason", "internal only"]).code, 0);
    assert.equal(decide(`access-control:${B}`, ["--decision", "open"]).code, 0);
    const t = JSON.parse(run(["triage", dir]).stdout);
    assert.deepEqual(fps(t.to_decide), [`access-control:${B}`]);
    assert.deepEqual(t.decided.map((d) => [d.fingerprint, d.decision]), [[`access-control:${A}`, "accepted"]]);
  });

  test("a run not yet in the store is refused", () => {
    const home = freshHome();
    const dir = newRun(home);
    const r = run(["triage", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /not in the store/);
  });
});

describe("server: more cases", () => {
  test("an entry whose key cannot be read still gives its server's address", () => {
    const home = freshHome();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://logbook.example.test/api/mcp", headers: { Authorization: "Bearer ${LOGBOOK_KEY}" } } } }));
    const r = run(["server"], { home });
    assert.match(r.stdout, /^server=https:\/\/logbook\.example\.test$/m);
    assert.match(r.stdout, /^from=config$/m);
    assert.doesNotMatch(r.stdout, /^note=.*no .*entry/m);
  });

  test("an entry whose address carries a key: the address is not used, the note says why, the key is never printed", () => {
    const home = freshHome();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://user:lb_test_in_url@logbook.example.test/api/mcp?key=lb_test_in_query" } } }));
    const r = run(["server"], { home });
    assert.match(r.stdout, /^from=default$/m);
    assert.match(r.stdout, /^note=.*logbook entry.*address/m);
    assert.doesNotMatch(r.stdout + r.stderr, /lb_test_in_url|lb_test_in_query/);
  });
});
