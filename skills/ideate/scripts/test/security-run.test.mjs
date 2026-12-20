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
import { REPO, COMMIT, ENTRY_POINTS, writeMap, suspected, verdict, laneCoverage, jsonl } from "./security-fixtures.mjs";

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
    const all = { "access-control": "examined", "sign-in-and-sessions": "examined", "untrusted-input": "examined" };
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": all, "reports-page": all, "export-job": { ...all, "untrusted-input": "partly" } }));
    put(dir, "coverage/agent-tools.json", laneCoverage("agent-tools", { "tool-list": all, "tool-export": { ...all, "files-and-storage": "n/a" } }));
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

  test("full only when every entry point was checked at standard depth; quick and partial runs only add", () => {
    const { dir } = readied();
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).scope.full, false, "two entry points were not fully read");
    const all = { "access-control": "examined", "sign-in-and-sessions": "examined" };
    put(dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": all, "reports-page": all, "export-job": all, "payments-webhook": all }));
    assert.equal(run(joinArgs(dir)).code, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).scope.full, true);
    assert.equal(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "quick", "--started-at", "2026-12-19T09:40:00Z"]).code, 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).scope.full, false);
    assert.equal(run(joinArgs(dir, ["--partial", "only the reports door"])).code, 0);
    const partial = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    assert.deepEqual(partial.scope, { full: false, note: "only the reports door" });
    assert.match(readFileSync(join(dir, "summary.md"), "utf8").split("\n")[0], /^Checked 6 of 6 entry points at 1a2b3c4, standard depth \(only the reports door\)\.$/);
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
