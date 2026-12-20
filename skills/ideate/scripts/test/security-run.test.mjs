// The audit's run-folder steps, on an invented app in a temp home: which
// server's folder, the scope, drawing lanes and batches, merging the lanes'
// findings by sink, and joining them with the second readers' verdicts and the
// coverage into the files the findings store merges. Scripts write the
// structure; the tests write only what a worker would (findings, coverage,
// notes, verdicts). Nothing here touches the real home folder or any real repo.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync, readdirSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO, COMMIT, ENTRY_POINTS, writeMap, suspected, verdict, laneCoverage, jsonl, allKinds, repoLaneCoverage, DOOR_LANES, DOOR_KINDS } from "./security-fixtures.mjs";
import { FULL_SIGNS, isFull, naReason } from "../security-run.mjs";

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
const ok = (r) => {
  assert.equal(r.code, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};

/** A new run folder from the findings store, as the director makes it. */
function newRun(home) {
  const r = node(STORE, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"], { home });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.trim();
}

/** Write a worker's file (a claim) under the run's work/ folder. */
function put(runDir, rel, body) {
  const p = join(runDir, "work", rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body, null, 2));
}
const readWork = (dir, rel) => readFileSync(join(dir, "work", rel), "utf8");

/** The scope, written by the scope script into the run folder. Returns the app's root. */
function putScope(runDir) {
  const app = join(scratch, `app-${basename(runDir)}`);
  writeMap(app);
  const r = node(SCOPE, [app, "--into", runDir]);
  assert.equal(r.code, 0, r.stderr);
  return app;
}

/** The lanes, drawn by draw-lanes from the director's grouping. */
function drawLanes(dir, depth = "standard", lanes = DOOR_LANES) {
  return ok(run(["draw-lanes", dir, "--depth", depth, ...Object.entries(lanes).flatMap(([id, eps]) => ["--lane", `${id}=${eps.join(",")}`])]));
}

const A = "lib/reports.ts#loadReports";
const B = "lib/tools/export.ts#exportReport";
const C = "app/api/cron/export/route.ts#GET";

/** What the finders report: two door lanes reach A, and more; the whole-repo lanes find nothing. */
function putFindings(runDir) {
  put(runDir, "findings/session-routes.jsonl", jsonl([suspected(A, { lane: "session-routes" }), suspected(C, { lane: "session-routes", kind: "webhooks-and-outbound", id: "export-job/no-secret", path: "app/api/cron/export/route.ts", line: 4 })]));
  put(runDir, "findings/agent-tools.jsonl", jsonl([suspected(A, { lane: "agent-tools", id: "tool-list/team-id", path: "lib/tools/list.ts", line: 12 }), suspected(B, { lane: "agent-tools", id: "tool-export/any-report", path: "lib/tools/export.ts", line: 20 })]));
  put(runDir, "findings/secrets-and-config.jsonl", "");
  put(runDir, "findings/dependencies.jsonl", "");
}

const mergedOf = (dir) => readWork(dir, "merged.jsonl").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

/** Every lane's coverage, each marking only its own entry points, every kind read. */
function putFullCoverage(dir) {
  for (const [lane, eps] of Object.entries(DOOR_LANES)) put(dir, `coverage/${lane}.json`, laneCoverage(lane, Object.fromEntries(eps.map((e) => [e, allKinds()]))));
  put(dir, "coverage/secrets-and-config.json", repoLaneCoverage("secrets-and-config"));
  put(dir, "coverage/dependencies.json", repoLaneCoverage("dependencies"));
}

/**
 * A standard run done as the procedure says, with every sign of a full run:
 * scope, lanes, findings, merge, batches, verdicts, coverage from every lane.
 */
function fullRun(home = freshHome()) {
  const dir = newRun(home);
  const app = putScope(dir);
  drawLanes(dir);
  putFindings(dir);
  ok(run(["merge-lanes", dir]));
  ok(run(["draw-batches", dir]));
  const merged = mergedOf(dir);
  const id = (sink) => merged.find((f) => f.sink === sink).id;
  put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed", { severity: "high" }), verdict(id(B), "unclear", { would_settle: "a request as a second team" }), verdict(id(C), "refuted")]));
  putFullCoverage(dir);
  return { home, dir, id, app };
}
const joinStd = (dir, { depth = "standard", partial } = {}) => run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", depth, "--started-at", "2026-12-18T09:40:00Z", ...(partial ? ["--partial", partial] : [])]);
const fullOf = (dir) => JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).scope.full;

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

describe("the scope: written by the scope script into the run folder", () => {
  test("--into makes work/ (0700) and writes scope.json (0600) with the repo root, even with a loose umask", () => {
    const home = freshHome();
    const dir = newRun(home);
    assert.equal(existsSync(join(dir, "work")), false, "new-run makes no work/");
    const app = join(scratch, "app-into");
    writeMap(app);
    const r = spawnSync("sh", ["-c", `umask 022; exec "${process.execPath}" "${SCOPE}" "${app}" --into "${dir}"`], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(statSync(join(dir, "work")).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, "work", "scope.json")).mode & 0o777, 0o600);
    const scope = JSON.parse(readWork(dir, "scope.json"));
    assert.equal(scope.root, realpathSync(app));
    assert.deepEqual(scope.entry_points.map((e) => e.id), ENTRY_POINTS);
  });

  test("--into refuses a run folder that does not exist", () => {
    const app = join(scratch, "app-nowhere");
    writeMap(app);
    assert.equal(node(SCOPE, [app, "--into", join(scratch, "no-such-run")]).code, 3);
  });
});

describe("draw-lanes: the lanes, written by the script", () => {
  test("standard: every entry point in one lane, every door kind, and the two whole-repo lanes added", () => {
    const { dir } = (() => {
      const home = freshHome();
      const d = newRun(home);
      putScope(d);
      return { dir: d };
    })();
    drawLanes(dir);
    const rec = JSON.parse(readWork(dir, "lanes.json"));
    assert.equal(rec.depth, "standard");
    assert.deepEqual(rec.lanes.map((l) => l.id), ["session-routes", "agent-tools", "secrets-and-config", "dependencies"]);
    assert.deepEqual(rec.lanes[0].kinds, DOOR_KINDS);
    assert.deepEqual(rec.lanes[2], { id: "secrets-and-config", entry_points: ["*"], kinds: ["secrets-and-config"] });
    assert.equal(statSync(join(dir, "work", "lanes.json")).mode & 0o777, 0o600);
  });

  test("refuses an entry point left out at standard, one not in the scope, one in two lanes, a reserved name, and drawing twice", () => {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    const draw = (lanes, depth = "standard") => run(["draw-lanes", dir, "--depth", depth, ...lanes.flatMap((l) => ["--lane", l])]);
    assert.match(draw(["a=reports-api"]).stderr, /not in one: export-job/);
    assert.equal(draw(["a=reports-api,export-job,payments-webhook,reports-page,tool-export,tool-list,billing-page"]).code, 1);
    assert.equal(draw(["a=reports-api,export-job,payments-webhook,reports-page", "b=tool-export,tool-list,reports-api"]).code, 1);
    assert.equal(draw(["dependencies=reports-api"], "quick").code, 1);
    assert.equal(draw(["Session Routes=reports-api"], "quick").code, 1);
    assert.equal(existsSync(join(dir, "work", "lanes.json")), false);
    ok(draw(["a=reports-api"], "quick"));
    assert.deepEqual(JSON.parse(readWork(dir, "lanes.json")).lanes, [{ id: "a", entry_points: ["reports-api"], kinds: ["access-control"] }]);
    assert.match(draw(["a=reports-api"], "quick").stderr, /already drawn/);
  });

  test("a narrowed run (--partial) draws only what is named: one door, one kind, or a whole-repo lane alone", () => {
    const fresh = () => {
      const d = newRun(freshHome());
      putScope(d);
      return d;
    };
    let dir = fresh();
    ok(run(["draw-lanes", dir, "--depth", "standard", "--partial", "--lane", "reports=reports-api"]));
    assert.deepEqual(JSON.parse(readWork(dir, "lanes.json")).lanes.map((l) => [l.id, l.kinds.length]), [["reports", 7]]);
    dir = fresh();
    ok(run(["draw-lanes", dir, "--depth", "standard", "--partial", "--kinds", "untrusted-input,dependencies", "--lane", "reports=reports-api,reports-page"]));
    assert.deepEqual(JSON.parse(readWork(dir, "lanes.json")).lanes, [
      { id: "reports", entry_points: ["reports-api", "reports-page"], kinds: ["untrusted-input"] },
      { id: "dependencies", entry_points: ["*"], kinds: ["dependencies"] },
    ]);
    dir = fresh();
    ok(run(["draw-lanes", dir, "--depth", "standard", "--partial", "--kinds", "secrets-and-config"]));
    assert.deepEqual(JSON.parse(readWork(dir, "lanes.json")).lanes.map((l) => l.id), ["secrets-and-config"]);
    dir = fresh();
    assert.equal(run(["draw-lanes", dir, "--depth", "standard", "--kinds", "money", "--lane", "a=reports-api"]).code, 3, "--kinds without --partial");
    assert.equal(run(["draw-lanes", dir, "--depth", "quick", "--partial", "--kinds", "money", "--lane", "a=reports-api"]).code, 3, "a kind the depth does not read");
  });

  test("needs the scope first", () => {
    const dir = newRun(freshHome());
    assert.equal(run(["draw-lanes", dir, "--depth", "quick", "--lane", "a=reports-api"]).code, 3);
  });
});

describe("merge-lanes: one finding per kind and sink, and a record that nothing was lost", () => {
  function drawn() {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    drawLanes(dir);
    return dir;
  }

  test("two lanes reaching one sink are one finding, crediting both lanes and joining their evidence", () => {
    const dir = drawn();
    putFindings(dir);
    const out = ok(run(["merge-lanes", dir]));
    assert.deepEqual({ lanes: out.lanes, reported: out.reported, merged: out.merged }, { lanes: 4, reported: 4, merged: 3 });
    assert.deepEqual(out.across_lanes, [{ fingerprint: `access-control:${A}`, lanes: ["agent-tools", "session-routes"] }]);
    const merged = mergedOf(dir);
    const a = merged.find((f) => f.sink === A);
    assert.equal(a.fingerprint, `access-control:${A}`);
    assert.deepEqual(a.lanes, ["agent-tools", "session-routes"]);
    assert.deepEqual(a.evidence.map((e) => `${e.path}:${e.line}`).sort(), ["app/api/reports/route.ts:31", "lib/tools/list.ts:12"]);
    assert.equal(a.state, "suspected");
    const rec = JSON.parse(readWork(dir, "merge.json"));
    assert.deepEqual(Object.keys(rec.lanes).sort(), ["agent-tools", "dependencies", "secrets-and-config", "session-routes"]);
    assert.deepEqual(rec.findings[a.id].sort(), ["agent-tools/tool-list/team-id", "session-routes/reports-api/loadreports"]);
    assert.equal(statSync(join(dir, "work", "merge.json")).mode & 0o777, 0o600);
  });

  test("a finding without a sink is refused, naming its lane and id; nothing is written", () => {
    const dir = drawn();
    putFindings(dir);
    const bad = suspected(A);
    delete bad.sink;
    put(dir, "findings/session-routes.jsonl", jsonl([bad]));
    const r = run(["merge-lanes", dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /session-routes.*reports-api\/loadreports.*sink/);
    assert.equal(existsSync(join(dir, "work", "merged.jsonl")), false);
  });

  test("a grade from a finder is dropped: only a second reader grades", () => {
    const dir = drawn();
    putFindings(dir);
    put(dir, "findings/session-routes.jsonl", jsonl([{ ...suspected(A), severity: "critical", confidence: "high" }]));
    ok(run(["merge-lanes", dir]));
    const f = mergedOf(dir).find((x) => x.sink === A);
    assert.equal(f.severity, undefined);
    assert.equal(f.confidence, undefined);
  });

  test("a lane with no findings file has not finished, and a file from a lane not drawn is refused", () => {
    const dir = drawn();
    putFindings(dir);
    rmSync(join(dir, "work", "findings", "dependencies.jsonl"));
    assert.match(run(["merge-lanes", dir]).stderr, /no findings file from dependencies/);
    put(dir, "findings/dependencies.jsonl", "");
    put(dir, "findings/billing-hooks.jsonl", "");
    assert.match(run(["merge-lanes", dir]).stderr, /not drawn.*billing-hooks/);
    assert.equal(existsSync(join(dir, "work", "merged.jsonl")), false);
  });

  test("needs the lanes drawn first", () => {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    put(dir, "findings/session-routes.jsonl", jsonl([suspected(A)]));
    assert.equal(run(["merge-lanes", dir]).code, 3);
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

describe("draw-batches: which second reader reads which finding", () => {
  function merged(depth = "standard") {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    if (depth === "standard") drawLanes(dir);
    else drawLanes(dir, "quick", { doors: ["reports-api", "tool-list"] });
    if (depth === "standard") putFindings(dir);
    else put(dir, "findings/doors.jsonl", jsonl([suspected(A), suspected(B, { id: "tool-list/b" })]));
    ok(run(["merge-lanes", dir]));
    return dir;
  }

  test("without --batch: batches of eight in order; every merged finding in exactly one", () => {
    const dir = merged();
    ok(run(["draw-batches", dir]));
    const rec = JSON.parse(readWork(dir, "batches.json"));
    assert.deepEqual(rec.batches.map((b) => b.id), ["batch-1"]);
    assert.deepEqual(rec.batches[0].findings.sort(), mergedOf(dir).map((f) => f.id).sort());
  });

  test("named batches must hold every merged finding once; the quick depth has one second reader", () => {
    const dir = merged();
    const ids = mergedOf(dir).map((f) => f.id);
    assert.match(run(["draw-batches", dir, "--batch", `b1=${ids[0]}`]).stderr, /not in one/);
    assert.match(run(["draw-batches", dir, "--batch", `b1=${ids.join(",")},nobody/x`]).stderr, /not merged/);
    ok(run(["draw-batches", dir, "--batch", `b1=${ids[0]}`, "--batch", `b2=${ids.slice(1).join(",")}`]));
    assert.match(run(["draw-batches", dir]).stderr, /already drawn/);
    const q = merged("quick");
    const qids = mergedOf(q).map((f) => f.id);
    assert.match(run(["draw-batches", q, "--batch", `b1=${qids[0]}`, "--batch", `b2=${qids[1]}`]).stderr, /one batch/);
  });

  test("refuses when merged.jsonl was changed by hand", () => {
    const dir = merged();
    put(dir, "merged.jsonl", "");
    assert.match(run(["draw-batches", dir]).stderr, /changed since merge-lanes/);
  });
});

describe("join: the run's files, the coverage line and the summary", () => {
  /** A full run with partial coverage: 4 of 6 checked, one partly, one not. */
  function readied() {
    const r = fullRun();
    const all = allKinds();
    put(r.dir, "coverage/session-routes.json", laneCoverage("session-routes", { "reports-api": all, "reports-page": all, "export-job": { ...all, "untrusted-input": "partly" } }));
    put(r.dir, "coverage/agent-tools.json", laneCoverage("agent-tools", { "tool-list": all, "tool-export": { ...all, "files-and-storage": "n/a" } }));
    put(r.dir, "notes/session-routes.jsonl", jsonl([{ lane: "session-routes", note: "Any member may delete a report shared with their team", path: "lib/reports.ts", line: 120, owner_decision: true }]));
    return r;
  }

  test("writes run.json, findings.jsonl, coverage.json, notes.jsonl and summary.md that the store merges", () => {
    const { home, dir } = readied();
    ok(joinStd(dir));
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
    ok(joinStd(dir));
    const lines = readFileSync(join(dir, "findings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((f) => [f.sink, f.state, f.severity ?? null]), [
      [A, "confirmed", "high"],
      [B, "unclear", null],
      [C, "refuted", null],
    ]);
    assert.deepEqual(lines[0].lanes, ["agent-tools", "session-routes"]);
  });

  test("the summary's first line is the coverage line; it lists what was only partly read and what was not checked", () => {
    const { dir } = readied();
    const out = ok(joinStd(dir));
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
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "refuted"), verdict(id(B), "refuted"), verdict(id(C), "refuted")]));
    ok(joinStd(dir));
    const summary = readFileSync(join(dir, "summary.md"), "utf8");
    assert.match(summary, /Nothing confirmed in what was checked\./);
    assert.doesNotMatch(summary, /\bsecure\b|\bpassed\b|no issues/i);
  });

  test("a kind a finder did not mention is not read: one kind at every door checks nothing", () => {
    const { dir } = readied();
    for (const [lane, eps] of Object.entries(DOOR_LANES)) put(dir, `coverage/${lane}.json`, laneCoverage(lane, Object.fromEntries(eps.map((e) => [e, { "access-control": "examined" }]))));
    const out = ok(joinStd(dir));
    assert.equal(out.checked, 0);
    assert.equal(out.full, false);
    assert.match(out.first_line, /^Checked 0 of 6 entry points/);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /reports-api \(.*sign-in-and-sessions not listed/);
  });

  test("n/a counts as read only with a reason in the form <kind>: <reason>, and never for access control or sign-in", () => {
    const { dir } = readied();
    const checkedWith = (kinds, notes) => {
      for (const [lane, eps] of Object.entries(DOOR_LANES)) {
        const c = laneCoverage(lane, Object.fromEntries(eps.map((e) => [e, kinds])), { reasons: notes === undefined });
        if (notes !== undefined && notes !== null) for (const ep of c.entry_points) ep.notes = notes;
        put(dir, `coverage/${lane}.json`, c);
      }
      return ok(joinStd(dir)).checked;
    };
    assert.equal(checkedWith(allKinds()), 6, "money n/a, with its reason");
    assert.equal(checkedWith(allKinds(), null), 0, "money n/a, no notes");
    assert.equal(checkedWith(allKinds(), "money"), 0, "the kind's name alone");
    assert.equal(checkedWith(allKinds(), "money: ."), 0, "an empty reason");
    assert.equal(checkedWith(allKinds(), "files-and-storage: no files here."), 0, "a reason for another kind");
    assert.equal(checkedWith(allKinds(), "Checked by hand. money: no payment on this path. files-and-storage: none."), 6);
    assert.equal(checkedWith(allKinds({ "access-control": "n/a" })), 0);
    assert.equal(checkedWith(allKinds({ "sign-in-and-sessions": "n/a" })), 0);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /sign-in-and-sessions n\/a, but it always applies/);
  });

  test("quick depth: an entry point counts as checked when its lane examined access control, and the line says so", () => {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    drawLanes(dir, "quick", { doors: ["reports-api", "reports-page"] });
    put(dir, "findings/doors.jsonl", "");
    ok(run(["merge-lanes", dir]));
    ok(run(["draw-batches", dir]));
    put(dir, "coverage/doors.json", laneCoverage("doors", { "reports-api": { "access-control": "examined" }, "reports-page": { "access-control": "examined" } }));
    const out = ok(joinStd(dir, { depth: "quick" }));
    assert.equal(out.first_line, `Checked 2 of 6 entry points at ${COMMIT}, quick depth (access control only).`);
    assert.equal(out.full, false);
    assert.equal(joinStd(dir).code, 1, "lanes drawn for quick, joined as standard");
  });

  test("every merged finding needs a verdict from its own batch; only confirmed ones carry a grade", () => {
    const { dir, id } = readied();
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed"), verdict(id(B), "refuted")]));
    let r = joinStd(dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /export-job\/no-secret.*no verdict/);
    assert.equal(existsSync(join(dir, "run.json")), false);
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed"), verdict(id(B), "refuted"), { ...verdict(id(C), "refuted"), severity: "low" }]));
    assert.match(joinStd(dir).stderr, /only a confirmed finding is graded/);
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed"), verdict(id(B), "refuted"), { ...verdict(id(C), "confirmed"), severity: undefined }]));
    assert.match(joinStd(dir).stderr, /severity/);
    // A verdict from a batch not drawn, or on a finding another batch holds, is ignored and named.
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed"), verdict(id(B), "refuted"), verdict(id(C), "refuted"), verdict("nobody/nothing", "refuted")]));
    put(dir, "verdicts/extra.jsonl", jsonl([verdict(id(A), "refuted")]));
    const out = ok(joinStd(dir));
    assert.deepEqual(out.verdicts_ignored.sort(), [`batch-1: nobody/nothing`, `extra: ${id(A)}`]);
    assert.equal(out.confirmed, 1);
  });

  test("deep is not available yet", () => {
    const { dir } = readied();
    const r = run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "deep", "--started-at", "2026-12-19T09:40:00Z"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /deep.*not available yet/);
  });

  test("joining again before the store merge keeps the run's end time, so the run is the same run", () => {
    const { home, dir } = readied();
    ok(joinStd(dir));
    const first = readFileSync(join(dir, "run.json"), "utf8");
    ok(joinStd(dir));
    assert.equal(readFileSync(join(dir, "run.json"), "utf8"), first);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0);
    assert.equal(node(STORE, ["merge", dir], { home }).code, 0, "merging again is a no-op");
  });

  test("never writes outside the run folder", () => {
    const { dir } = readied();
    const before = readdirSync(dirname(dir));
    ok(joinStd(dir));
    assert.deepEqual(readdirSync(dirname(dir)), before);
    assert.equal(existsSync(join(dirname(dirname(dir)), "findings.json")), false, "the store's own merge writes the kept list");
  });

  test("file modes: everything under the run folder ends 0600, folders 0700, whoever wrote it", () => {
    const { dir } = readied();
    const loose = join(dir, "work", "loose");
    mkdirSync(loose, { mode: 0o755 });
    writeFileSync(join(loose, "x.txt"), "x", { mode: 0o644 });
    writeFileSync(join(dir, "work", "doors.md"), "doors", { mode: 0o666 });
    ok(joinStd(dir));
    const walk = (d) => {
      assert.equal(statSync(d).mode & 0o777, 0o700, d);
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else assert.equal(statSync(p).mode & 0o777, 0o600, p);
      }
    };
    walk(dir);
  });

  test("a link in the run folder is refused", () => {
    const { dir } = readied();
    symlinkSync(join(scratch, "elsewhere"), join(dir, "work", "link"));
    assert.equal(joinStd(dir).code, 1);
    unlinkSync(join(dir, "work", "link"));
  });
});

describe("the whole run, as the director drives it", () => {
  test("new-run, scope --into, draw-lanes, merge-lanes, draw-batches, verdicts, join, store merge, then decide", () => {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    drawLanes(dir);
    putFindings(dir);
    ok(run(["merge-lanes", dir]));
    ok(run(["draw-batches", dir]));
    put(dir, "verdicts/batch-1.jsonl", jsonl(mergedOf(dir).map((f) => verdict(f.id, f.sink === A ? "confirmed" : "refuted"))));
    putFullCoverage(dir);
    const out = ok(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-19T09:40:00Z"]));
    assert.equal(out.full, true);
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
    const fp = `access-control:${A}`;
    const { dir: one } = fullRun(home);
    assert.equal(ok(joinStd(one)).full, true);
    assert.equal(node(STORE, ["merge", one], { home }).code, 0);

    const two = newRun(home);
    putScope(two);
    drawLanes(two, "standard", { doors: ENTRY_POINTS });
    put(two, "findings/doors.jsonl", "");
    put(two, "findings/secrets-and-config.jsonl", "");
    put(two, "findings/dependencies.jsonl", "");
    ok(run(["merge-lanes", two]));
    ok(run(["draw-batches", two]));
    put(two, "coverage/doors.json", laneCoverage("doors", Object.fromEntries(ENTRY_POINTS.map((e) => [e, { "access-control": "examined" }]))));
    const j2 = ok(run(["join", two, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-18T10:00:00Z"]));
    assert.equal(j2.full, false);
    assert.match(j2.first_line, /^Checked 0 of 6/);
    assert.equal(node(STORE, ["merge", two], { home }).code, 0);
    const kept = JSON.parse(readFileSync(join(dirname(dirname(two)), "findings.json"), "utf8"));
    assert.equal(kept.findings.find((e) => e.fingerprint === fp).seen, true);
  });
});

describe("full: every sign present, well formed and saying yes", () => {
  const editLanes = (dir, edit) => {
    const p = join(dir, "work", "lanes.json");
    const rec = JSON.parse(readFileSync(p, "utf8"));
    edit(rec);
    writeFileSync(p, JSON.stringify(rec));
  };
  /**
   * One row per sign: how to take that sign away from a run that has every
   * sign. A sign added to FULL_SIGNS without a row here fails the first test.
   */
  const ROWS = {
    "standard-depth": (dir) => {
      editLanes(dir, (r) => {
        r.depth = "quick";
        r.lanes = r.lanes.filter((l) => !["secrets-and-config", "dependencies"].includes(l.id)).map((l) => ({ ...l, kinds: ["access-control"] }));
      });
      return { depth: "quick" };
    },
    "not-narrowed": () => ({ partial: "only the reports door" }),
    "scope-has-entry-points": (dir) => {
      const p = join(dir, "work", "scope.json");
      const scope = JSON.parse(readFileSync(p, "utf8"));
      scope.entry_points = [];
      writeFileSync(p, JSON.stringify(scope));
      editLanes(dir, (r) => (r.lanes = r.lanes.filter((l) => ["secrets-and-config", "dependencies"].includes(l.id))));
    },
    "scope-matches-map": (dir) => {
      // A trimmed scope: 2 of the map's 6 entry points, every one of them read.
      const p = join(dir, "work", "scope.json");
      const scope = JSON.parse(readFileSync(p, "utf8"));
      scope.entry_points = scope.entry_points.filter((e) => ["tool-export", "tool-list"].includes(e.id));
      writeFileSync(p, JSON.stringify(scope));
      editLanes(dir, (r) => (r.lanes = r.lanes.filter((l) => l.id !== "session-routes")));
      rmSync(join(dir, "work", "coverage", "session-routes.json"));
    },
    "every-entry-point-checked": (dir) =>
      put(dir, "coverage/session-routes.json", laneCoverage("session-routes", Object.fromEntries(DOOR_LANES["session-routes"].map((e) => [e, Object.fromEntries(DOOR_KINDS.map((k) => [k, k === "access-control" ? "examined" : "n/a"]))])), { reasons: false })),
    "whole-repo-kinds-examined": (dir) => put(dir, "coverage/dependencies.json", repoLaneCoverage("dependencies", "partly")),
  };

  test("every sign has a row in this table, and every row a sign", () => {
    assert.deepEqual(Object.keys(ROWS).sort(), [...FULL_SIGNS].sort());
  });

  test("a run done as the procedure says, with every sign, is full", () => {
    const { dir } = fullRun();
    const out = ok(joinStd(dir));
    assert.deepEqual(out.missing_signs, []);
    assert.equal(out.full, true);
    assert.equal(out.first_line, `Checked 6 of 6 entry points at ${COMMIT}, standard depth.`);
    assert.equal(fullOf(dir), true);
  });

  for (const sign of FULL_SIGNS) {
    test(`without "${sign}" the run is not full, and join names it`, () => {
      const { dir, app } = fullRun();
      const opts = ROWS[sign]?.(dir, app) || {};
      const out = ok(joinStd(dir, opts));
      assert.equal(out.full, false);
      assert.ok(out.missing_signs.includes(sign), `${sign} not in ${out.missing_signs}`);
      assert.equal(fullOf(dir), false);
    });
  }

  test("isFull fails closed: with no evidence at all, every sign is missing", () => {
    assert.deepEqual(isFull({}), { full: false, missing: FULL_SIGNS });
    assert.equal(isFull({ depth: "standard" }).full, false);
  });

  test("a mark counts only from the lane that owns the pair: another lane's marks never hide the owner's", () => {
    // Round 3 probe: agent-tools marks its own entry points honestly; session-routes
    // marks them examined too.
    const { dir } = fullRun();
    const own = laneCoverage("agent-tools", Object.fromEntries(DOOR_LANES["agent-tools"].map((e) => [e, allKinds({ "access-control": "partly", "untrusted-input": "not" })])));
    for (const ep of own.entry_points) ep.notes += " Ran out of time.";
    put(dir, "coverage/agent-tools.json", own);
    const other = laneCoverage("session-routes", Object.fromEntries(ENTRY_POINTS.map((e) => [e, allKinds()])));
    put(dir, "coverage/session-routes.json", other);
    let out = ok(joinStd(dir));
    assert.equal(out.full, false);
    assert.equal(out.checked, 4);
    assert.ok(out.marks_ignored.includes("session-routes: tool-list access-control"));
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /Marks not counted/);
    // The owner's coverage empty: still not full.
    put(dir, "coverage/agent-tools.json", { lane: "agent-tools", entry_points: [] });
    out = ok(joinStd(dir));
    assert.equal(out.full, false);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /^Not checked \(2\): tool-export, tool-list$/m);
  });

  test("a lane drawn with access control only cannot mark the other kinds", () => {
    const { dir } = fullRun();
    editLanes(dir, (r) => (r.lanes.find((l) => l.id === "agent-tools").kinds = ["access-control"]));
    const out = ok(joinStd(dir));
    assert.equal(out.full, false);
    assert.ok(out.marks_ignored.includes("agent-tools: tool-list sign-in-and-sessions"));
  });

  test("a whole-repo mark counts only from its own lane", () => {
    const { dir } = fullRun();
    rmSync(join(dir, "work", "coverage", "dependencies.json"));
    const c = laneCoverage("session-routes", Object.fromEntries(DOOR_LANES["session-routes"].map((e) => [e, allKinds()])));
    c.entry_points.push({ node: "*", kinds: { dependencies: "examined" } });
    put(dir, "coverage/session-routes.json", c);
    const out = ok(joinStd(dir));
    assert.equal(out.full, false);
    assert.deepEqual(out.missing_signs, ["whole-repo-kinds-examined"]);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /^Whole repo: secrets-and-config examined, dependencies not listed$/m);
  });

  /**
   * Round 2's signs that ownership now covers: each probe still keeps the run
   * from being full, through the sign named here.
   */
  const FORMER_SIGNS = {
    "lanes.json with an entry point left out (every-entry-point-in-a-lane)": [
      (dir) => editLanes(dir, (r) => (r.lanes.find((l) => l.id === "agent-tools").entry_points = ["tool-export"])),
      "every-entry-point-checked",
    ],
    "lanes.json without the dependencies lane (whole-repo-lanes-drawn)": [
      (dir) => {
        editLanes(dir, (r) => (r.lanes = r.lanes.filter((l) => l.id !== "dependencies")));
        rmSync(join(dir, "work", "coverage", "dependencies.json"));
      },
      "whole-repo-kinds-examined",
    ],
    "a drawn lane with no coverage file (every-lane-wrote-coverage)": [(dir) => rmSync(join(dir, "work", "coverage", "agent-tools.json")), "every-entry-point-checked"],
    "coverage from a lane not drawn (no-undrawn-lanes)": [
      (dir) => {
        put(dir, "coverage/agent-tools.json", { lane: "agent-tools", entry_points: [] });
        put(dir, "coverage/billing-hooks.json", laneCoverage("billing-hooks", Object.fromEntries(ENTRY_POINTS.map((e) => [e, allKinds()]))));
      },
      "every-entry-point-checked",
    ],
  };
  for (const [what, [breakIt, sign]] of Object.entries(FORMER_SIGNS)) {
    test(`not full: ${what}`, () => {
      const { dir } = fullRun();
      breakIt(dir);
      const out = ok(joinStd(dir));
      assert.equal(out.full, false);
      assert.deepEqual(out.missing_signs, [sign]);
    });
  }

  test("a stale scope: the map gained an entry point after the scope was written", () => {
    const { dir, app } = fullRun();
    writeFileSync(join(app, ".logbook", "map", "nodes", "billing-page.json"), JSON.stringify({ id: "billing-page", title: "Billing", kind: "surface", band: "client", parent: null, feature: "billing", summary: "Billing page", paths: ["app/billing/page.tsx"], uses: [], risks: [] }));
    const out = ok(joinStd(dir));
    assert.deepEqual(out.missing_signs, ["scope-matches-map"]);
  });

  /** A run whose structure is broken, or whose merge would lose a finding: join refuses, writes nothing. */
  const REFUSED = {
    "lanes.json absent": [3, (dir) => rmSync(join(dir, "work", "lanes.json"))],
    "lanes.json is {}": [1, (dir) => put(dir, "lanes.json", {})],
    'lanes.json is {"lanes":"x"}': [1, (dir) => put(dir, "lanes.json", { lanes: "x" })],
    "lanes keyed by name, not id": [1, (dir) => editLanes(dir, (r) => (r.lanes = r.lanes.map(({ id, ...rest }) => ({ name: id, ...rest }))))],
    "lanes.json not JSON": [1, (dir) => put(dir, "lanes.json", "{ lanes: ")],
    "lanes.json for another depth": [1, (dir) => editLanes(dir, (r) => (r.depth = "quick"))],
    "lanes.json with a key it does not know": [1, (dir) => editLanes(dir, (r) => (r.note = "x"))],
    "a lane listed twice": [1, (dir) => editLanes(dir, (r) => r.lanes.push(r.lanes[0]))],
    "an entry point in two lanes": [1, (dir) => editLanes(dir, (r) => r.lanes[1].entry_points.push("reports-api"))],
    "a lane naming an entry point not in the scope": [1, (dir) => editLanes(dir, (r) => r.lanes[1].entry_points.push("billing-page"))],
    "a whole-repo lane given entry points": [1, (dir) => editLanes(dir, (r) => (r.lanes.find((l) => l.id === "dependencies").entry_points = ["reports-api"]))],
    "a door lane with no kinds": [1, (dir) => editLanes(dir, (r) => (r.lanes[0].kinds = []))],
    "a coverage file under another lane's name": [1, (dir) => put(dir, "coverage/agent-tools.json", laneCoverage("session-routes", { "tool-list": allKinds() }))],
    "merged.jsonl emptied by hand": [1, (dir) => put(dir, "merged.jsonl", "")],
    "merged.jsonl with a finding dropped by hand": [1, (dir) => put(dir, "merged.jsonl", readWork(dir, "merged.jsonl").split("\n").slice(1).join("\n"))],
    "a finding added after the merge (stale merge)": [1, (dir) => put(dir, "findings/agent-tools.jsonl", readWork(dir, "findings/agent-tools.jsonl") + JSON.stringify(suspected("lib/tools/list.ts#listReports", { lane: "agent-tools", id: "tool-list/late" })) + "\n")],
    "a lane's findings file removed after the merge": [1, (dir) => rmSync(join(dir, "work", "findings", "dependencies.jsonl"))],
    "merge.json absent": [3, (dir) => rmSync(join(dir, "work", "merge.json"))],
    "merge.json broken": [1, (dir) => put(dir, "merge.json", { lanes: "x" })],
    "merge.json that no longer accounts for a reported finding": [
      1,
      (dir) => {
        const p = join(dir, "work", "merge.json");
        const rec = JSON.parse(readFileSync(p, "utf8"));
        const k = Object.keys(rec.findings).find((x) => rec.findings[x].length > 1);
        rec.findings[k] = rec.findings[k].slice(0, 1);
        writeFileSync(p, JSON.stringify(rec));
      },
    ],
    "batches.json absent": [3, (dir) => rmSync(join(dir, "work", "batches.json"))],
    "batches.json missing a merged finding": [1, (dir) => put(dir, "batches.json", { batches: [{ id: "batch-1", findings: [mergedOf(dir)[0].id] }] })],
    "scope.json without entry points": [1, (dir) => put(dir, "scope.json", { stores: [] })],
    "scope.json not JSON": [1, (dir) => put(dir, "scope.json", "{")],
  };
  for (const [what, [code, breakIt]] of Object.entries(REFUSED)) {
    test(`refused: ${what}`, () => {
      const { dir } = fullRun();
      breakIt(dir);
      const r = joinStd(dir);
      assert.equal(r.code, code, `${what}: ${r.stdout}${r.stderr}`);
      assert.equal(existsSync(join(dir, "run.json")), false);
    });
  }

  test("naReason: the text after <kind>: up to the next kind's label", () => {
    assert.equal(naReason("money: no payment here. files-and-storage: no files.", "money"), "no payment here.");
    assert.equal(naReason("money: no payment here. files-and-storage: no files.", "files-and-storage"), "no files.");
    assert.equal(naReason("money files-and-storage", "money"), "");
    assert.equal(naReason("money: files-and-storage: none", "money"), "");
    assert.equal(naReason(undefined, "money"), "");
  });
});

describe("Look closer: a small run through the same commands, never full", () => {
  test("closer copies the finding without its verdict; merge, batches and join as any run; --partial", () => {
    const home = freshHome();
    const { dir: first, id } = fullRun(home);
    ok(joinStd(first));
    const closer = newRun(home);
    putScope(closer);
    ok(run(["closer", closer, "--from", first, "--finding", id(B)]));
    const [copy] = readWork(closer, "findings/closer-look.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(copy.state, "suspected");
    assert.equal(copy.would_settle, undefined);
    assert.deepEqual(JSON.parse(readWork(closer, "lanes.json")).lanes, [{ id: "closer-look", entry_points: [], kinds: [] }]);
    ok(run(["merge-lanes", closer]));
    ok(run(["draw-batches", closer]));
    put(closer, "verdicts/batch-1.jsonl", jsonl([verdict(id(B), "confirmed", { severity: "medium" })]));
    assert.equal(joinStd(closer).code, 0, "even unnarrowed it is not full");
    assert.equal(fullOf(closer), false);
    const out = ok(joinStd(closer, { partial: `a closer look at ${id(B)}` }));
    assert.equal(out.full, false);
    assert.equal(out.confirmed, 1);
  });

  test("refuses a finding the first run does not hold, a run of another board, and a second closer in one run", () => {
    const home = freshHome();
    const { dir: first, id } = fullRun(home);
    ok(joinStd(first));
    const closer = newRun(home);
    putScope(closer);
    assert.equal(run(["closer", closer, "--from", first, "--finding", "nobody/x"]).code, 1);
    const elsewhere = fullRun(freshHome()).dir;
    assert.equal(run(["closer", closer, "--from", elsewhere, "--finding", id(B)]).code, 1);
    ok(run(["closer", closer, "--from", first, "--finding", id(B)]));
    assert.equal(run(["closer", closer, "--from", first, "--finding", id(A)]).code, 1);
  });
});

describe("triage: the findings this audit reported, whoever reported them last", () => {
  /** An audit run that confirmed A (high) and B (low), refuted C, left D unclear; stored. */
  function stored() {
    const home = freshHome();
    const dir = newRun(home);
    putScope(dir);
    drawLanes(dir);
    putFindings(dir);
    const D = "lib/tools/list.ts#listReports";
    put(dir, "findings/agent-tools.jsonl", readWork(dir, "findings/agent-tools.jsonl") + JSON.stringify(suspected(D, { lane: "agent-tools", id: "tool-list/list-any" })) + "\n");
    ok(run(["merge-lanes", dir]));
    ok(run(["draw-batches", dir]));
    const merged = mergedOf(dir);
    const id = (sink) => merged.find((f) => f.sink === sink).id;
    put(dir, "verdicts/batch-1.jsonl", jsonl([verdict(id(A), "confirmed", { severity: "high" }), verdict(id(B), "confirmed", { severity: "low" }), verdict(id(C), "refuted"), verdict(id(D), "unclear", { would_settle: "a request as another team" })]));
    putFullCoverage(dir);
    ok(run(["join", dir, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-19T09:40:00Z"]));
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
    const { home, dir, id, D } = stored();
    const closer = newRun(home);
    putScope(closer);
    ok(run(["closer", closer, "--from", dir, "--finding", id(D)]));
    ok(run(["merge-lanes", closer]));
    ok(run(["draw-batches", closer]));
    put(closer, "verdicts/batch-1.jsonl", jsonl([verdict(id(D), "confirmed", { severity: "medium" })]));
    ok(run(["join", closer, "--repo", REPO, "--commit", COMMIT, "--depth", "standard", "--started-at", "2026-12-18T10:30:00Z", "--partial", `a closer look at ${id(D)}`]));
    assert.equal(node(STORE, ["merge", closer], { home }).code, 0);
    const t = ok(run(["triage", dir, "--also", basename(closer)]));
    assert.ok(fps(t.to_decide).includes(`access-control:${D}`));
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

  test("a closer-look run cut short (not in the store) is named, never silently ignored", () => {
    const { dir } = stored();
    const r = run(["triage", dir, "--also", "20261218T110000Z-logbook-audit-9c1d"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).also_not_in_store, ["20261218T110000Z-logbook-audit-9c1d"]);
    assert.match(r.stderr, /20261218T110000Z-logbook-audit-9c1d is not in the store/);
    assert.deepEqual(JSON.parse(run(["triage", dir]).stdout).also_not_in_store, []);
    assert.equal(run(["triage", dir, "--also", "a closer look"]).code, 3);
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
