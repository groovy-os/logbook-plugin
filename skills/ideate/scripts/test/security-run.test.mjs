// The audit's run through its commands, on an invented app in a temporary
// home: start, accept, reopen, give-up, batches, join and status, the store's
// merge after them, then triage. The tests write only what a worker would
// (into the slot status names) and, where a row says so, what a careless agent
// or a crash would leave behind. Nothing here touches the real home folder or
// any real repo, and nothing calls a secret store.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMIT, DOOR_LANES, REPO, jsonl, laneCoverage, repoLaneCoverage, suspected, verdict, writeMap } from "./security-fixtures.mjs";
import { FULL_SIGNS, isFull, naReason } from "../security-run.mjs";
import { sealOf, serializeLedger } from "../security-ledger.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = join(HERE, "..", "security-run.mjs");
const STORE = join(HERE, "..", "..", "..", "_shared", "scripts", "security-store.mjs");
const SERVER = "https://reports.example.test";

let scratch;
let APP;
let count = 0;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "security-run-test-")));
  APP = freshApp();
});
after(() => rmSync(scratch, { recursive: true, force: true }));

function freshHome() {
  const h = join(scratch, `home-${++count}`);
  mkdirSync(h);
  return h;
}
/** The invented app with its map, in a folder of its own. */
function freshApp() {
  const app = join(scratch, `app-${++count}`);
  writeMap(app);
  return realpathSync(app);
}

/** The temporary home a run folder lives in (…/<home>/.logbook/security/…), or the scratch folder. Never a real home. */
function homeOf(args) {
  for (const a of args) {
    const i = typeof a === "string" ? a.indexOf("/.logbook/security/") : -1;
    if (i > 0 && a.startsWith(scratch)) return a.slice(0, i);
  }
  return scratch;
}

function node(script, args, { home = homeOf(args), env = {}, umask } = {}) {
  assert.ok(home.startsWith(scratch), "every command runs with a temporary home");
  const argv = umask === undefined ? [process.execPath, script, ...args] : ["/bin/sh", "-c", `umask ${umask}; exec "$0" "$@"`, process.execPath, script, ...args];
  const r = spawnSync(argv[0], argv.slice(1), { cwd: scratch, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home ?? scratch, CLAUDE_CONFIG_DIR: home ?? scratch, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const run = (args, opts) => node(RUN, args, opts);
const ok = (r) => {
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  return r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : r.stdout;
};
/** A refusal: exit 1, and a next= that never asks for a file to be written by hand. Returns the next step. */
function refused(r, re) {
  assert.equal(r.code, 1, `expected a refusal: ${r.stdout}${r.stderr}`);
  if (re) assert.match(r.stderr, re);
  const m = /^next=(.+)$/m.exec(r.stderr);
  assert.ok(m && m[1].trim(), `every refusal prints next=: ${r.stderr}`);
  assert.doesNotMatch(m[1], /by hand|edit (the )?ledger|write .*\.json/i);
  return m[1].trim();
}

function newRun(home) {
  const r = node(STORE, ["new-run", "--server", SERVER, "--board", "reports", "--source", "logbook-audit"], { home });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.trim();
}
/** Keep a joined run in the store, as audit.md says: security-run.mjs store. */
const merge = (t) => run(["store", t.dir], { home: t.home });
const keptOf = (dir) => JSON.parse(readFileSync(join(dirname(dirname(dir)), "findings.json"), "utf8"));

const laneArgs = (lanes) => Object.entries(lanes).flatMap(([id, eps]) => ["--lane", `${id}=${eps.join(",")}`]);
function startArgs(dir, { root = APP, depth = "standard", lanes = DOOR_LANES, narrow, kinds } = {}) {
  return ["start", dir, "--root", root, "--repo", REPO, "--commit", COMMIT, "--depth", depth, ...(narrow ? ["--narrow", narrow] : []), ...(kinds ? ["--kinds", kinds] : []), ...laneArgs(lanes)];
}
const status = (dir) => ok(run(["status", dir]));
const ledgerText = (dir) => readFileSync(join(dir, "work", "ledger.json"), "utf8");
const OUTPUTS = ["run.json", "findings.jsonl", "coverage.json", "notes.jsonl", "summary.md"];
const outputs = (dir) => Object.fromEntries(OUTPUTS.map((f) => [f, existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null]));

const A = "lib/reports.ts#loadReports";
const B = "lib/tools/export.ts#exportReport";
const C = "app/api/cron/export/route.ts#GET";
const D = "lib/tools/list.ts#listReports";

/** What each lane's finder reports: two door lanes reach A; the whole-repo lanes find nothing. */
const FOUND = {
  "session-routes": [suspected(A, { lane: "session-routes" }), suspected(C, { lane: "session-routes", kind: "webhooks-and-outbound", id: "export-job/no-secret", path: "app/api/cron/export/route.ts", line: 4 })],
  "agent-tools": [suspected(A, { lane: "agent-tools", id: "tool-list/team-id", path: "lib/tools/list.ts", line: 12 }), suspected(B, { lane: "agent-tools", id: "tool-export/any-report", path: "lib/tools/export.ts", line: 20 })],
};

/** Every kind a lane reads, examined (money n/a, with its reason). */
const allRead = (kinds) => Object.fromEntries(kinds.map((k) => [k, k === "money" ? "n/a" : "examined"]));

/**
 * A finder: writes its files into its lane's slot, as status names it. `marks`
 * is the kinds per entry point (an object, or a function of the entry point);
 * `skip` leaves files out; `files` overrides a file's text.
 */
function finder(dir, laneOrId, { findings, marks, notes = [], coverage, skip = [], files = {} } = {}) {
  const lane = typeof laneOrId === "string" ? status(dir).lanes.find((x) => x.id === laneOrId) : laneOrId;
  assert.ok(lane, `no lane ${laneOrId}`);
  mkdirSync(lane.slot, { recursive: true });
  const whole = lane.entry_points.length === 1 && lane.entry_points[0] === "*";
  const markOf = typeof marks === "function" ? marks : () => marks ?? allRead(lane.kinds);
  const cov = coverage ?? (whole ? repoLaneCoverage(lane.id) : laneCoverage(lane.id, Object.fromEntries(lane.entry_points.map((ep) => [ep, markOf(ep)]))));
  const text = {
    "findings.jsonl": jsonl(findings ?? FOUND[lane.id] ?? []),
    "coverage.json": JSON.stringify(cov, null, 2),
    "notes.jsonl": jsonl(notes.map((note) => ({ note, owner_decision: false }))),
    ...files,
  };
  for (const [n, t] of Object.entries(text)) if (!skip.includes(n)) writeFileSync(join(lane.slot, n), t);
  return lane.slot;
}

const VERDICT_BY_SINK = { [A]: ["confirmed", "high"], [B]: ["unclear"], [C]: ["refuted"] };
const defaultDecide = (f) => {
  const [state, severity] = VERDICT_BY_SINK[f.sink] ?? ["confirmed", "medium"];
  return verdict(f.id, state, { severity, would_settle: state === "unclear" ? "a request as a second team" : null });
};
/** A second reader: reads its batch's input from the slot and writes one verdict per finding. */
function reader(dir, batchOrId, decide = defaultDecide) {
  const b = typeof batchOrId === "string" ? status(dir).batches.find((x) => x.id === batchOrId) : batchOrId;
  assert.ok(b, `no batch ${batchOrId}`);
  const input = readFileSync(join(b.slot, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  writeFileSync(join(b.slot, "verdicts.jsonl"), jsonl(input.map((f) => ({ ...decide(f), fingerprint: f.fingerprint }))));
  return input;
}

function acceptLanes(dir, per = {}) {
  for (const lane of status(dir).lanes.filter((x) => x.state === "pending")) {
    finder(dir, lane, per[lane.id] ?? {});
    ok(run(["accept", dir, "--lane", lane.id]));
  }
}
function readBatches(dir, decide) {
  for (const b of status(dir).batches.filter((x) => x.state === "pending")) {
    reader(dir, b, decide);
    ok(run(["accept", dir, "--batch", b.id]));
  }
}
/** A run done as audit.md says, from new-run to join. */
function fullRun({ home = freshHome(), start = {}, per = {}, decide } = {}) {
  const dir = newRun(home);
  ok(run(startArgs(dir, start)));
  acceptLanes(dir, per);
  ok(run(["batches", dir]));
  readBatches(dir, decide);
  const out = ok(run(["join", dir]));
  return { home, dir, out };
}

// ---------------------------------------------------------------------------
// A run in each phase, built once and copied for each test.

const PHASES = ["NEW", "FINDING", "SETTLED", "READING", "READY", "JOINED", "STORED", "BROKEN"];
const built = new Map();
function phaseRun(phase) {
  if (!built.has(phase)) {
    const home = freshHome();
    const dir = newRun(home);
    const at = (p) => PHASES.indexOf(phase) >= PHASES.indexOf(p) && phase !== "BROKEN";
    if (phase !== "NEW") ok(run(startArgs(dir)));
    if (at("SETTLED")) acceptLanes(dir);
    if (at("READING")) ok(run(["batches", dir]));
    if (at("READY")) readBatches(dir);
    if (at("JOINED")) ok(run(["join", dir]));
    if (at("STORED")) assert.equal(merge({ home, dir }).code, 0);
    if (phase === "BROKEN") writeFileSync(join(dir, "work", "ledger.json"), ledgerText(dir).replace(`"commit": "${COMMIT}"`, '"commit": "9f9f9f9"'));
    built.set(phase, { home, dir });
  }
  const t = built.get(phase);
  const home = join(scratch, `home-${++count}`);
  cpSync(t.home, home, { recursive: true, verbatimSymlinks: true });
  return { home, dir: join(home, relative(t.home, t.dir)) };
}

/** Every file under the run folder, with its text: what "nothing written" compares. */
function snapshot(dir) {
  const out = {};
  const visit = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        out[`${relative(dir, p)}/`] = "";
        visit(p);
      } else out[relative(dir, p)] = st.isSymbolicLink() ? "link" : readFileSync(p, "utf8");
    }
  };
  visit(dir);
  return out;
}

/** Every path under `dir` with its mode and, for a file, its text: what "nothing changed" compares. */
function modes(dir) {
  const out = { ".": statSync(dir).mode & 0o7777 };
  const visit = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = lstatSync(p);
      out[relative(dir, p)] = st.isSymbolicLink() ? "link" : `${(st.mode & 0o7777).toString(8)}${st.isFile() ? ` ${readFileSync(p, "utf8")}` : ""}`;
      if (st.isDirectory()) visit(p);
    }
  };
  visit(dir);
  return out;
}

/** Do what a next= says, as the director would: the worker's files first where it names a worker. */
function follow(t, next) {
  const { home, dir } = t;
  let m;
  if (next === "start") return run(startArgs(dir));
  if (next.startsWith("a new run")) return run(startArgs(newRun(home)));
  if (next.startsWith("triage")) return run(["triage", dir]);
  if ((m = /^accept --lane (\S+)/.exec(next))) {
    finder(dir, m[1]);
    return run(["accept", dir, "--lane", m[1]]);
  }
  if ((m = /^accept --batch (\S+)/.exec(next))) {
    reader(dir, m[1]);
    return run(["accept", dir, "--batch", m[1]]);
  }
  if (next.startsWith("batches")) return run(["batches", dir]);
  if (next.startsWith("join")) return run(["join", dir]);
  if (next.startsWith("store")) return merge(t);
  if (next.startsWith("status")) return run(["status", dir]);
  if ((m = /^reopen --lane (\S+)/.exec(next))) return run(["reopen", dir, "--lane", m[1]]);
  if ((m = /^reopen --batch (\S+)/.exec(next))) return run(["reopen", dir, "--batch", m[1]]);
  throw new Error(`no way to follow next=${next}`);
}

// ---------------------------------------------------------------------------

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
    const r = run(["server"], { home, env: { LOGBOOK_API_KEY: "lb_test_env_key_0000" } });
    assert.match(r.stdout, /^server=https:\/\/www\.logbk\.dev$/m);
    assert.match(r.stdout, /^from=config$/m);
    assert.doesNotMatch(r.stdout, /lb_test_env_key_0000|^note=/m);
  });

  test("no key and no entry: the hosted Logbook, said to be assumed", () => {
    const r = run(["server"], { home: freshHome() });
    assert.match(r.stdout, /^server=https:\/\/www\.logbk\.dev$/m);
    assert.match(r.stdout, /^from=default$/m);
    assert.match(r.stdout, /^note=There is no logbook entry/m);
  });

  test("nothing nearer: the entry of the folder this session was started in, before the hosted one is assumed; never before an answer", () => {
    const home = freshHome();
    const [started, session] = ["/work/reports", "0a1b2c3d-1111-4222-8333-444455556666"];
    const entry = (url) => ({ mcpServers: { logbook: { type: "http", url, headers: { Authorization: "Bearer lb_test_not_a_real_key" } } } });
    const projects = { [started]: entry("http://localhost:3000/api/mcp/reports") };
    mkdirSync(join(home, "projects", "-work-reports"), { recursive: true });
    writeFileSync(join(home, "projects", "-work-reports", `${session}.jsonl`), `${JSON.stringify({ type: "user", cwd: started })}\n`);
    const at = (config, env = {}) => {
      writeFileSync(join(home, ".claude.json"), JSON.stringify(config));
      const r = run(["server"], { home, env: { CLAUDE_CODE_SESSION_ID: session, ...env } });
      assert.doesNotMatch(r.stdout + r.stderr, /lb_test_not_a_real_key/);
      return r.stdout;
    };
    assert.equal(at({ projects }), "server=http://localhost:3000\nfrom=config\n");
    assert.match(at({ projects }, { CLAUDE_CODE_SESSION_ID: "" }), /^from=default$/m);
    assert.equal(at({ projects, ...entry("https://logbook.example.test/api/mcp") }), "server=https://logbook.example.test\nfrom=config\n");
    assert.equal(at({ projects }, { LOGBOOK_API_KEY: "lb_test_env_key_0000" }), "server=https://www.logbk.dev\nfrom=config\n");
  });

  test("from a folder inside a repository: the entry filed under its top folder, before the hosted one is assumed; never before an answer", () => {
    const home = freshHome();
    const repo = join(realpathSync(home), "reports-app");
    const dir = join(repo, "packages", "app");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(dir, { recursive: true });
    const entry = (url) => ({ mcpServers: { logbook: { type: "http", url, headers: { Authorization: "Bearer lb_test_not_a_real_key" } } } });
    const projects = { [repo]: entry("http://localhost:3000/api/mcp/reports") };
    const at = (config, env = {}) => {
      writeFileSync(join(home, ".claude.json"), JSON.stringify(config));
      return run(["server"], { home, env: { CLAUDE_PROJECT_DIR: dir, ...env } }).stdout;
    };
    assert.equal(at({ projects }), "server=http://localhost:3000\nfrom=config\n");
    assert.equal(at({ projects, ...entry("https://logbook.example.test/api/mcp") }), "server=https://logbook.example.test\nfrom=config\n");
    assert.equal(at({ projects }, { LOGBOOK_API_KEY: "lb_test_env_key_0000" }), "server=https://www.logbk.dev\nfrom=config\n");
  });

  test("an entry whose key cannot be read still gives its server's address", () => {
    const home = freshHome();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://logbook.example.test/api/mcp", headers: { Authorization: "Bearer ${LOGBOOK_KEY}" } } } }));
    const r = run(["server"], { home });
    assert.match(r.stdout, /^server=https:\/\/logbook\.example\.test$/m);
    assert.match(r.stdout, /^from=config$/m);
  });

  test("an entry whose address carries a key: the address is not used, the note says why, the key is never printed", () => {
    const home = freshHome();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { logbook: { type: "http", url: "https://user:lb_test_in_url@logbook.example.test/api/mcp?key=lb_test_in_query" } } }));
    const r = run(["server"], { home });
    assert.match(r.stdout, /^from=default$/m);
    assert.match(r.stdout, /^note=.*logbook entry.*address/m);
    assert.doesNotMatch(r.stdout + r.stderr, /lb_test_in_url|lb_test_in_query/);
  });
  test("from a linked git worktree: the entry kept under the repo's main checkout gives the origin", () => {
    const home = freshHome();
    const main = join(home, "reports-app");
    const tree = join(home, "trees", "audit");
    mkdirSync(join(main, ".git", "worktrees", "audit"), { recursive: true });
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(main, ".git", "worktrees", "audit", "commondir"), "../..\n");
    writeFileSync(join(main, ".git", "worktrees", "audit", "gitdir"), join(tree, ".git") + "\n");
    writeFileSync(join(tree, ".git"), `gitdir: ${join(main, ".git", "worktrees", "audit")}\n`);
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [main]: { mcpServers: { logbook: { type: "http", url: "https://logbook.example.test/api/mcp/reports", headers: { Authorization: "Bearer lb_test_not_a_real_key" } } } } } }));
    const r = run(["server"], { home, env: { CLAUDE_PROJECT_DIR: tree } });
    assert.match(r.stdout, /^server=https:\/\/logbook\.example\.test$/m);
    assert.match(r.stdout, /^from=config$/m);
    assert.doesNotMatch(r.stdout + r.stderr, /lb_test_not_a_real_key/);
    const elsewhere = run(["server"], { home, env: { CLAUDE_PROJECT_DIR: join(home, "trees") } });
    assert.match(elsewhere.stdout, /^from=default$/m, "a folder that is no worktree of the repo finds nothing");
  });
});

describe("1. the happy paths, through the store's merge", () => {
  test("standard: every lane accepted, one batch, full; status after the merge says STORED and next=triage", () => {
    const t = fullRun();
    assert.equal(t.out.full, true);
    assert.deepEqual(t.out.missing_signs, []);
    assert.equal(t.out.first_line, `Checked 6 of 6 entry points at ${COMMIT}, standard depth.`);
    assert.deepEqual([t.out.confirmed, t.out.unclear, t.out.refuted], [1, 1, 1]);
    assert.equal(t.out.next, "store");
    assert.equal(merge(t).code, 0);
    const s = status(t.dir);
    assert.equal(s.phase, "STORED");
    assert.match(s.next, /^triage/);
    assert.match(readFileSync(join(t.dir, "summary.md"), "utf8"), /Reached through more than one door[\s\S]*access-control:lib\/reports\.ts#loadReports {3}agent-tools, session-routes/);
  });

  test("quick: access control only, one second reader, never full, and the line says so", () => {
    const t = fullRun({ start: { depth: "quick", lanes: { doors: ["reports-api", "reports-page", "tool-list"] } }, per: { doors: { findings: [suspected(A, { lane: "doors" }), suspected(D, { lane: "doors", id: "tool-list/list-any" })] } } });
    assert.equal(t.out.first_line, `Checked 3 of 6 entry points at ${COMMIT}, quick depth (access control only).`);
    assert.equal(t.out.full, false);
    assert.ok(t.out.missing_signs.includes("standard-depth"));
    assert.equal(status(t.dir).batches.length, 1);
    assert.equal(merge(t).code, 0);
  });

  test("narrowed: one door; one kind (--kinds); a whole-repo kind alone, with no door lane", () => {
    const one = fullRun({ start: { narrow: "the agent tools only", lanes: { "agent-tools": ["tool-export", "tool-list"] } } });
    assert.match(one.out.first_line, /^Checked 2 of 6 entry points .*standard depth \(the agent tools only\)\.$/);
    assert.equal(one.out.full, false);
    assert.ok(one.out.missing_signs.includes("not-narrowed"));
    assert.equal(merge(one).code, 0);

    const kind = fullRun({ start: { narrow: "access control at every door", kinds: "access-control" } });
    assert.deepEqual(status(kind.dir).lanes.map((x) => [x.id, x.kinds]), [
      ["session-routes", ["access-control"]],
      ["agent-tools", ["access-control"]],
    ]);
    assert.equal(kind.out.checked, 6);
    assert.equal(kind.out.full, false);
    assert.equal(merge(kind).code, 0);

    const home = freshHome();
    const dir = newRun(home);
    const s = ok(run(startArgs(dir, { narrow: "secrets only", kinds: "secrets-and-config", lanes: {} })));
    assert.deepEqual(s.lanes.map((x) => x.id), ["secrets-and-config"]);
    acceptLanes(dir);
    assert.equal(ok(run(["batches", dir])).phase, "READY");
    const out = ok(run(["join", dir]));
    assert.equal(out.full, false);
    assert.equal(merge({ home, dir }).code, 0);
  });

  test("zero findings: batches draws none, the run is READY at once, and it is full", () => {
    const empty = { findings: [] };
    const t = fullRun({ per: { "session-routes": empty, "agent-tools": empty } });
    assert.equal(t.out.full, true);
    assert.equal(t.out.confirmed + t.out.unclear + t.out.refuted, 0);
    assert.equal(readFileSync(join(t.dir, "findings.jsonl"), "utf8"), "");
    assert.match(readFileSync(join(t.dir, "summary.md"), "utf8"), /Nothing confirmed in what was checked\./);
    assert.equal(merge(t).code, 0);
  });

  test("the summary never says the app is secure or passed, even with nothing confirmed", () => {
    const t = fullRun({ per: { "session-routes": { findings: [] }, "agent-tools": { findings: [] } } });
    const s = readFileSync(join(t.dir, "summary.md"), "utf8");
    assert.doesNotMatch(s, /\bsecure\b|\bpassed\b|no issues/i);
    assert.match(s, /Nothing here says the app is safe/);
  });
});

describe("2. every command in every phase it does not belong to", () => {
  const CMDS = {
    "start, other lanes": (d) => startArgs(d, { lanes: { "session-routes": [...DOOR_LANES["session-routes"], ...DOOR_LANES["agent-tools"]] } }),
    "accept --lane": (d) => ["accept", d, "--lane", "agent-tools"],
    "accept --batch": (d) => ["accept", d, "--batch", "batch-1"],
    "reopen --lane": (d) => ["reopen", d, "--lane", "agent-tools"],
    "give-up --lane": (d) => ["give-up", d, "--lane", "agent-tools", "--reason", "ran out of time"],
    "reopen --batch": (d) => ["reopen", d, "--batch", "batch-1"],
    "give-up --batch": (d) => ["give-up", d, "--batch", "batch-1", "--reason", "ran out of time"],
    batches: (d) => ["batches", d],
    join: (d) => ["join", d],
    "join --end": (d) => ["join", d, "--end", "the person stopped here"],
  };
  const DISALLOWED = {
    "start, other lanes": ["FINDING", "SETTLED", "READING", "READY", "JOINED", "STORED", "BROKEN"],
    "accept --lane": ["NEW", "STORED", "BROKEN"],
    "accept --batch": ["NEW", "FINDING", "SETTLED", "STORED", "BROKEN"],
    "reopen --lane": ["NEW", "STORED", "BROKEN"],
    "give-up --lane": ["NEW", "STORED", "BROKEN"],
    "reopen --batch": ["NEW", "FINDING", "SETTLED", "STORED", "BROKEN"],
    "give-up --batch": ["NEW", "FINDING", "SETTLED", "STORED", "BROKEN"],
    batches: ["NEW", "FINDING", "STORED", "BROKEN"],
    join: ["NEW", "FINDING", "SETTLED", "READING", "BROKEN"],
    "join --end": ["NEW", "STORED", "BROKEN"],
  };
  for (const [cmd, phases] of Object.entries(DISALLOWED))
    for (const p of phases)
      test(`${cmd} in ${p}: refused, nothing written, and its next= works`, () => {
        const t = phaseRun(p);
        const before = snapshot(t.dir);
        const next = refused(run(CMDS[cmd](t.dir)));
        assert.deepEqual(snapshot(t.dir), before, "nothing written");
        const r = follow(t, next);
        assert.equal(r.code, 0, `next=${next} did not work: ${r.stdout}${r.stderr}`);
      });

  test("status works in every phase and names the next step", () => {
    const want = { NEW: /^start$/, FINDING: /^accept --lane session-routes/, SETTLED: /^batches$/, READING: /^accept --batch batch-1/, READY: /^join$/, JOINED: /^store$/, STORED: /^triage/, BROKEN: /^a new run/ };
    for (const p of PHASES) {
      const s = status(phaseRun(p).dir);
      assert.equal(s.phase, p);
      assert.match(s.next, want[p], p);
    }
  });

  test("a command's own mistake (a missing argument, an unknown one) is exit 3, not a refusal", () => {
    const { dir } = phaseRun("FINDING");
    assert.equal(run(["accept", dir]).code, 3);
    assert.equal(run(["give-up", dir, "--lane", "agent-tools"]).code, 3);
    assert.equal(run(["join", dir, "--repo", REPO]).code, 3);
    assert.equal(run(["reopen", dir, "--batch", "batch-1", "--split", "a=b"]).code, 3);
    assert.equal(run(["start", dir, "--root", APP, "--depth", "deep", "--repo", REPO, "--commit", COMMIT]).code, 3, "deep is not available yet");
  });
});

describe("3. each command run twice: the second changes nothing", () => {
  const twice = (t, args) => {
    ok(run(args));
    const l = ledgerText(t.dir);
    const o = outputs(t.dir);
    ok(run(args));
    assert.equal(ledgerText(t.dir), l);
    assert.deepEqual(outputs(t.dir), o);
  };
  test("start with the same arguments", () => {
    const t = phaseRun("FINDING");
    twice(t, startArgs(t.dir));
  });
  test("accept --lane", () => {
    const t = phaseRun("FINDING");
    finder(t.dir, "agent-tools");
    twice(t, ["accept", t.dir, "--lane", "agent-tools"]);
  });
  test("give-up --lane", () => {
    const t = phaseRun("FINDING");
    twice(t, ["give-up", t.dir, "--lane", "agent-tools", "--reason", "ran out of time"]);
  });
  test("batches: the ledger stays, and a reader's input file is written again", () => {
    const t = phaseRun("READING");
    const b = status(t.dir).batches[0];
    const input = readFileSync(join(b.slot, "findings.jsonl"), "utf8");
    rmSync(join(b.slot, "findings.jsonl"));
    twice(t, ["batches", t.dir]);
    assert.equal(readFileSync(join(b.slot, "findings.jsonl"), "utf8"), input);
  });
  test("accept --batch, give-up --batch", () => {
    const t = phaseRun("READY");
    twice(t, ["accept", t.dir, "--batch", "batch-1"]);
    const u = phaseRun("READING");
    twice(u, ["give-up", u.dir, "--batch", "batch-1", "--reason", "the reader ran out of time"]);
  });
  test("join, join --end; join on a stored run with the same files is exit 0", () => {
    const t = phaseRun("READY");
    twice(t, ["join", t.dir]);
    const u = phaseRun("READING");
    twice(u, ["join", u.dir, "--end", "the person stopped here"]);
    const s = phaseRun("STORED");
    const o = outputs(s.dir);
    assert.match(ok(run(["join", s.dir])).next, /^triage/);
    assert.deepEqual(outputs(s.dir), o);
    writeFileSync(join(s.dir, "summary.md"), "edited\n");
    refused(run(["join", s.dir]), /files differ/);
  });
  test("reopen is the one that makes a new slot each time", () => {
    const t = phaseRun("FINDING");
    const s0 = status(t.dir).lanes.find((x) => x.id === "agent-tools");
    const s1 = ok(run(["reopen", t.dir, "--lane", "agent-tools"])).lanes.find((x) => x.id === "agent-tools");
    const s2 = ok(run(["reopen", t.dir, "--lane", "agent-tools"])).lanes.find((x) => x.id === "agent-tools");
    assert.equal(new Set([s0.slot, s1.slot, s2.slot]).size, 3);
    assert.equal(s2.attempts, 3);
    assert.equal(existsSync(s0.slot) || existsSync(s1.slot), false);
  });
});

describe("4. ways back", () => {
  for (const p of ["FINDING", "SETTLED", "READING", "READY", "JOINED"])
    test(`reopen --lane from ${p}: a new slot, batches and outputs cleared, a late file in the old slot never read`, () => {
      const t = phaseRun(p);
      const old = status(t.dir).lanes.find((x) => x.id === "agent-tools");
      const s = ok(run(["reopen", t.dir, "--lane", "agent-tools"]));
      const lane = s.lanes.find((x) => x.id === "agent-tools");
      assert.equal(s.phase, "FINDING");
      assert.equal(s.batches, null);
      assert.notEqual(lane.slot, old.slot);
      assert.equal(existsSync(old.slot), false);
      for (const f of OUTPUTS) assert.equal(existsSync(join(t.dir, f)), false, f);
      // The old finder writes late, into the slot it was given.
      mkdirSync(old.slot, { recursive: true });
      writeFileSync(join(old.slot, "findings.jsonl"), jsonl([suspected(D, { lane: "agent-tools", id: "tool-list/late" })]));
      finder(t.dir, lane);
      ok(run(["accept", t.dir, "--lane", "agent-tools"]));
      acceptLanes(t.dir);
      ok(run(["batches", t.dir]));
      const inputs = status(t.dir).batches.flatMap((b) => readFileSync(join(b.slot, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x).sink));
      assert.ok(!inputs.includes(D), "the late finding is not in the run");
    });

  test("--split: a partition of the lane into new lanes, each with its own slot", () => {
    const t = phaseRun("SETTLED");
    const s = ok(run(["reopen", t.dir, "--lane", "session-routes", "--split", "session-web=reports-api,reports-page", "--split", "session-jobs=export-job,payments-webhook"]));
    assert.deepEqual(s.lanes.map((x) => [x.id, x.state]), [
      ["session-web", "pending"],
      ["session-jobs", "pending"],
      ["agent-tools", "accepted"],
      ["secrets-and-config", "accepted"],
      ["dependencies", "accepted"],
    ]);
    acceptLanes(t.dir);
    ok(run(["batches", t.dir]));
    readBatches(t.dir);
    assert.equal(ok(run(["join", t.dir])).full, true);
  });

  test("--split is refused when it is not a partition, splits a whole-repo lane, takes a name, or makes one lane", () => {
    const t = phaseRun("SETTLED");
    const before = ledgerText(t.dir);
    const split = (...parts) => run(["reopen", t.dir, "--lane", "session-routes", ...parts.flatMap((x) => ["--split", x])]);
    refused(split("a=reports-api,reports-page", "b=export-job"), /payments-webhook would be in no lane/);
    refused(split("a=reports-api,reports-page,export-job", "b=export-job,payments-webhook"), /export-job is in a and b/);
    refused(split("a=reports-api,reports-page,tool-list", "b=export-job,payments-webhook"), /tool-list is not one of session-routes/);
    refused(split("agent-tools=reports-api,reports-page", "b=export-job,payments-webhook"), /taken/);
    refused(split("a=reports-api,reports-page,export-job,payments-webhook"), /at least two/);
    refused(run(["reopen", t.dir, "--lane", "dependencies", "--split", "a=*", "--split", "b=*"]), /cannot be split/);
    assert.equal(ledgerText(t.dir), before);
  });

  test("give-up --lane from pending and from accepted", () => {
    const t = phaseRun("FINDING");
    assert.equal(ok(run(["give-up", t.dir, "--lane", "agent-tools", "--reason", "the finder failed twice"])).lanes.find((x) => x.id === "agent-tools").state, "given-up");
    refused(run(["accept", t.dir, "--lane", "agent-tools"]), /was given up/);
    const u = phaseRun("READY");
    const s = ok(run(["give-up", u.dir, "--lane", "agent-tools", "--reason", "read again later"]));
    assert.equal(s.phase, "SETTLED");
    assert.equal(s.batches, null);
  });

  test("reopen --batch: a new slot with the same input; verdicts left in the old slot are not read", () => {
    const t = phaseRun("READY");
    const old = status(t.dir).batches[0];
    const s = ok(run(["reopen", t.dir, "--batch", "batch-1"]));
    const b = s.batches[0];
    assert.equal(s.phase, "READING");
    assert.notEqual(b.slot, old.slot);
    assert.equal(existsSync(old.slot), false);
    assert.ok(existsSync(join(b.slot, "findings.jsonl")));
    mkdirSync(old.slot, { recursive: true });
    writeFileSync(join(old.slot, "verdicts.jsonl"), "late\n");
    refused(run(["accept", t.dir, "--batch", "batch-1"]), /verdicts\.jsonl: missing/);
    reader(t.dir, b);
    ok(run(["accept", t.dir, "--batch", "batch-1"]));
  });

  test("give-up --batch: the run can join, and says what was not challenged", () => {
    const t = phaseRun("READING");
    assert.equal(ok(run(["give-up", t.dir, "--batch", "batch-1", "--reason", "the reader failed twice"])).phase, "READY");
    const out = ok(run(["join", t.dir]));
    assert.equal(out.not_challenged, 3);
    assert.equal(out.full, false);
  });

  for (const p of ["FINDING", "SETTLED", "READING", "READY"])
    test(`join --end from ${p}: joined; what was cut short is named, and the run is full only when nothing was`, () => {
      const t = phaseRun(p);
      const out = ok(run(["join", t.dir, "--end", "the person stopped here"]));
      // From READY nothing is pending: there is nothing to give up, and the run is what it is.
      assert.equal(out.full, p === "READY");
      assert.equal(out.missing_signs.includes("nothing-given-up"), p !== "READY", p);
      const summary = readFileSync(join(t.dir, "summary.md"), "utf8");
      if (p === "FINDING") assert.match(summary, /Given up \(4\): session-routes, 4 entry points .*: the person stopped here/);
      if (p === "SETTLED" || p === "READING") assert.match(summary, /Not challenged \(3\)/);
      assert.equal(merge(t).code, 0);
    });
});

describe("5. honesty: what was not done is never shown as done", () => {
  test("a given-up lane: not full, the summary line, and its entry points marked not read, with the reason", () => {
    const home = freshHome();
    const dir = newRun(home);
    ok(run(startArgs(dir)));
    ok(run(["give-up", dir, "--lane", "agent-tools", "--reason", "the finder failed twice"]));
    acceptLanes(dir);
    ok(run(["batches", dir]));
    readBatches(dir);
    const out = ok(run(["join", dir]));
    assert.equal(out.full, false);
    assert.deepEqual(out.missing_signs, ["nothing-given-up", "every-entry-point-checked"]);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /^Given up \(1\): agent-tools, 2 entry points \(tool-export, tool-list\): the finder failed twice\.$/m);
    const cov = JSON.parse(readFileSync(join(dir, "coverage.json"), "utf8")).lanes.find((x) => x.lane === "agent-tools");
    assert.deepEqual(cov.entry_points.map((e) => [e.node, e.kinds["access-control"], e.notes]), [
      ["tool-export", "not", "lane given up: the finder failed twice"],
      ["tool-list", "not", "lane given up: the finder failed twice"],
    ]);
  });

  test("a given-up batch: its findings stored as suspected, without a grade, with why; the summary says they are suspicions", () => {
    const t = phaseRun("READING");
    ok(run(["give-up", t.dir, "--batch", "batch-1", "--reason", "the reader failed twice"]));
    ok(run(["join", t.dir]));
    const lines = readFileSync(join(t.dir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x));
    assert.ok(lines.every((f) => f.state === "suspected" && f.severity === undefined && f.reason === "not challenged: the reader failed twice"));
    assert.match(readFileSync(join(t.dir, "summary.md"), "utf8"), /^Not challenged \(3\): .*\. These are suspicions, not findings\.$/m);
  });

  test("run 1 full; run 2 gives a lane up: run 1's findings from that lane are still seen", () => {
    const home = freshHome();
    const one = fullRun({ home });
    assert.equal(merge(one).code, 0);
    const dir = newRun(home);
    ok(run(startArgs(dir)));
    ok(run(["give-up", dir, "--lane", "agent-tools", "--reason", "ran out of time"]));
    acceptLanes(dir, { "session-routes": { findings: [] } });
    ok(run(["batches", dir]));
    ok(run(["join", dir]));
    assert.equal(merge({ home, dir }).code, 0);
    const b = keptOf(dir).findings.find((e) => e.fingerprint === `access-control:${B}`);
    assert.equal(b.seen, true);

    // The same run 2 with every lane read and nothing found is full: then B is no longer seen.
    const full = fullRun({ home, per: { "session-routes": { findings: [] }, "agent-tools": { findings: [] } } });
    assert.equal(merge(full).code, 0);
    assert.equal(keptOf(dir).findings.find((e) => e.fingerprint === `access-control:${B}`).seen, false);
  });

  test("round 1's probe: run 2 reads one kind at every door and finds nothing; run 1's finding is still seen", () => {
    const home = freshHome();
    assert.equal(merge(fullRun({ home })).code, 0);
    const accessOnly = { findings: [], marks: { "access-control": "examined" } };
    const two = fullRun({ home, per: { "session-routes": accessOnly, "agent-tools": accessOnly } });
    assert.equal(two.out.first_line, `Checked 0 of 6 entry points at ${COMMIT}, standard depth.`);
    assert.equal(two.out.full, false);
    assert.match(readFileSync(join(two.dir, "summary.md"), "utf8"), /reports-api \(.*sign-in-and-sessions not listed/);
    assert.equal(merge(two).code, 0);
    assert.equal(keptOf(two.dir).findings.find((e) => e.fingerprint === `access-control:${A}`).seen, true);
  });

  test("a given-up batch's suspected line does not override an earlier confirmed verdict", () => {
    const home = freshHome();
    assert.equal(merge(fullRun({ home })).code, 0);
    const dir = newRun(home);
    ok(run(startArgs(dir)));
    acceptLanes(dir);
    ok(run(["batches", dir]));
    ok(run(["give-up", dir, "--batch", "batch-1", "--reason", "the reader failed twice"]));
    ok(run(["join", dir]));
    assert.equal(merge({ home, dir }).code, 0);
    const a = keptOf(dir).findings.find((e) => e.fingerprint === `access-control:${A}`);
    assert.equal(a.state, "confirmed");
    assert.equal(a.severity, "high");
  });

  test("triage lists findings no second reader read as unchallenged, with why", () => {
    const t = phaseRun("READING");
    ok(run(["give-up", t.dir, "--batch", "batch-1", "--reason", "the reader failed twice"]));
    ok(run(["join", t.dir]));
    assert.equal(merge(t).code, 0);
    const tr = ok(run(["triage", t.dir]));
    assert.equal(tr.to_decide.length, 0);
    assert.equal(tr.unchallenged.length, 3);
    assert.ok(tr.unchallenged.every((f) => f.reason === "not challenged: the reader failed twice"));
  });
});

describe("6. tampering and stale files", () => {
  /** A ledger edit by something that does not recompute the seal. */
  const EDITS = {
    "a value changed": (l) => (l.commit = "9f9f9f9"),
    "round 4's probe: an entry point moved to another lane": (l) => {
      l.lanes.find((x) => x.id === "agent-tools").entry_points = ["tool-export"];
      l.lanes.find((x) => x.id === "session-routes").entry_points.push("tool-list");
    },
    "a key it does not know": (l) => (l.note = "x"),
    "lanes keyed by name, not id": (l) => (l.lanes = l.lanes.map(({ id, ...rest }) => ({ name: id, ...rest }))),
    "a lane marked accepted": (l) => (l.lanes[0].state = "accepted"),
    "the scope trimmed": (l) => (l.scope.entry_points = l.scope.entry_points.slice(0, 2)),
  };
  const editLedger = (dir, edit, { reseal = false } = {}) => {
    const l = JSON.parse(ledgerText(dir));
    edit(l);
    if (reseal) l.seal = sealOf(l);
    writeFileSync(join(dir, "work", "ledger.json"), serializeLedger(l));
  };
  for (const [what, edit] of Object.entries(EDITS))
    test(`a ledger edit (${what}): every command refuses, status says BROKEN, and a new run is the way on`, () => {
      const t = phaseRun("FINDING");
      editLedger(t.dir, edit);
      const before = snapshot(t.dir);
      for (const args of [startArgs(t.dir), ["accept", t.dir, "--lane", "agent-tools"], ["reopen", t.dir, "--lane", "agent-tools"], ["give-up", t.dir, "--lane", "agent-tools", "--reason", "x"], ["batches", t.dir], ["join", t.dir], ["join", t.dir, "--end", "x"]]) {
        const next = refused(run(args), /cannot be trusted/);
        assert.match(next, /^a new run/);
      }
      assert.deepEqual(snapshot(t.dir), before);
      const s = status(t.dir);
      assert.equal(s.phase, "BROKEN");
      assert.equal(follow(t, s.next).code, 0);
    });

  test("not JSON, or another run's ledger: BROKEN too", () => {
    const t = phaseRun("FINDING");
    writeFileSync(join(t.dir, "work", "ledger.json"), "{ lanes: ");
    refused(run(["batches", t.dir]), /invalid JSON/);
    const u = phaseRun("FINDING");
    editLedger(u.dir, (l) => (l.run = "20261219T094000Z-logbook-audit-0000"), { reseal: true });
    refused(run(["batches", u.dir]), /run 20261219T094000Z-logbook-audit-0000's/);
  });

  test("even with the seal recomputed, a ledger whose structure breaks the rules is refused", () => {
    const cases = [
      (l) => l.lanes[1].entry_points.push("reports-api"),
      (l) => l.lanes[1].entry_points.push("billing-page"),
      (l) => (l.lanes.find((x) => x.id === "dependencies").entry_points = ["reports-api"]),
      (l) => (l.lanes[0].kinds = []),
      (l) => (l.lanes.find((x) => x.id === "agent-tools").entry_points = ["tool-export"]),
      (l) => (l.lanes = l.lanes.filter((x) => x.id !== "dependencies")),
    ];
    for (const edit of cases) {
      const t = phaseRun("FINDING");
      editLedger(t.dir, edit, { reseal: true });
      refused(run(["batches", t.dir]), /cannot be trusted/);
    }
  });

  test("a slot edited after accept changes nothing: the claims were copied in", () => {
    const t = phaseRun("SETTLED");
    const slot = status(t.dir).lanes.find((x) => x.id === "agent-tools").slot;
    const before = ledgerText(t.dir);
    writeFileSync(join(slot, "findings.jsonl"), jsonl([suspected(D, { lane: "agent-tools", id: "tool-list/late" })]));
    writeFileSync(join(slot, "coverage.json"), "{}");
    ok(run(["accept", t.dir, "--lane", "agent-tools"]));
    assert.equal(ledgerText(t.dir), before);
    ok(run(["batches", t.dir]));
    assert.doesNotMatch(readFileSync(join(status(t.dir).batches[0].slot, "findings.jsonl"), "utf8"), /tool-list\/late/);
  });

  test("a reader's input edited, or emptied, changes nothing: join writes from the ledger (round 3's emptied merge)", () => {
    const t = phaseRun("READING");
    const b = status(t.dir).batches[0];
    reader(t.dir, b);
    writeFileSync(join(b.slot, "findings.jsonl"), "");
    ok(run(["accept", t.dir, "--batch", "batch-1"]));
    const out = ok(run(["join", t.dir]));
    assert.equal(out.confirmed + out.unclear + out.refuted, 3);
    assert.equal(readFileSync(join(t.dir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).length, 3);
  });

  test("outputs edited or deleted after the join: join again writes the same bytes", () => {
    const t = phaseRun("JOINED");
    const o = outputs(t.dir);
    writeFileSync(join(t.dir, "run.json"), JSON.stringify({ scope: { full: true } }));
    rmSync(join(t.dir, "summary.md"));
    assert.match(status(t.dir).next, /^store \(the run's files differ from its ledger: run\.json, summary\.md;/);
    ok(run(["join", t.dir]));
    assert.deepEqual(outputs(t.dir), o);
  });

  test("round 4's probe: a finder's file rewritten after the verdicts needs reopen, and join waits for new verdicts", () => {
    const t = phaseRun("READY");
    const slot = status(t.dir).lanes.find((x) => x.id === "agent-tools").slot;
    const rewritten = { ...FOUND["agent-tools"][1], title: "A new title", steps: ["Other steps"], evidence: [{ path: "lib/tools/export.ts", line: 99, shows: "something else" }] };
    writeFileSync(join(slot, "findings.jsonl"), jsonl([FOUND["agent-tools"][0], rewritten]));
    const joined = ok(run(["join", t.dir]));
    assert.doesNotMatch(readFileSync(join(t.dir, "findings.jsonl"), "utf8"), /A new title/, "the rewrite is not read");
    assert.equal(joined.full, true);
    const s = ok(run(["reopen", t.dir, "--lane", "agent-tools"]));
    assert.equal(s.batches, null);
    finder(t.dir, "agent-tools", { findings: [FOUND["agent-tools"][0], rewritten] });
    ok(run(["accept", t.dir, "--lane", "agent-tools"]));
    assert.match(refused(run(["join", t.dir])), /^batches/);
    ok(run(["batches", t.dir]));
    assert.match(refused(run(["join", t.dir])), /^accept --batch batch-1/);
    readBatches(t.dir);
    ok(run(["join", t.dir]));
    assert.match(readFileSync(join(t.dir, "findings.jsonl"), "utf8"), /A new title/);
  });

  test("the former structure files, written by hand, are never read", () => {
    const t = phaseRun("READY");
    const plainJoin = phaseRun("READY");
    for (const [f, text] of Object.entries({ "scope.json": '{"entry_points":[]}', "lanes.json": "{}", "merge.json": '{"lanes":"x"}', "merged.jsonl": "", "batches.json": '{"batches":[]}' })) writeFileSync(join(t.dir, "work", f), text);
    const a = ok(run(["join", t.dir]));
    const b = ok(run(["join", plainJoin.dir]));
    assert.deepEqual({ ...a, run: null, next: null }, { ...b, run: null, next: null });
    for (const f of ["findings.jsonl", "coverage.json", "notes.jsonl", "summary.md"]) assert.equal(readFileSync(join(t.dir, f), "utf8"), readFileSync(join(plainJoin.dir, f), "utf8"));
  });
});

describe("7. the map, read again when the run is joined", () => {
  const nodePath = (app, id) => join(app, ".logbook", "map", "nodes", `${id}.json`);
  const editNode = (app, id, edit) => {
    const n = JSON.parse(readFileSync(nodePath(app, id), "utf8"));
    edit(n);
    writeFileSync(nodePath(app, id), JSON.stringify(n));
  };
  const CHANGES = {
    "a reworded summary": [(app) => editNode(app, "reports-api", (n) => (n.summary = "Reads, filters and exports reports")), null],
    "changed paths": [(app) => editNode(app, "reports-api", (n) => (n.paths = ["app/api/reports/v2/route.ts"])), /paths changed: reports-api/],
    "an entry point added": [(app) => writeFileSync(nodePath(app, "billing-page"), JSON.stringify({ id: "billing-page", title: "Billing", kind: "surface", band: "ui", parent: null, feature: "billing", summary: "Billing page", paths: ["app/billing/page.tsx"], uses: [], risks: [] })), /added: billing-page/],
    "an entry point removed": [(app) => rmSync(nodePath(app, "tool-export")), /removed: tool-export/],
    "the map removed": [(app) => rmSync(join(app, ".logbook"), { recursive: true }), /could not be read again/],
    "the root moved": [(app) => renameSync(app, `${app}-moved`), /could not be read again/],
  };
  for (const [what, [change, named]] of Object.entries(CHANGES))
    test(`${what}: ${named ? "not full, scope-matches-map missing, the difference named; status warns first" : "still full"}`, () => {
      const app = freshApp();
      const home = freshHome();
      const dir = newRun(home);
      ok(run(startArgs(dir, { root: app })));
      acceptLanes(dir);
      change(app);
      const s = status(dir);
      if (named) assert.match(s.warning, /will not be full/);
      else assert.equal(s.warning, undefined);
      ok(run(["batches", dir]));
      readBatches(dir);
      const out = ok(run(["join", dir]));
      assert.equal(out.full, !named);
      if (named) {
        assert.deepEqual(out.missing_signs, ["scope-matches-map"]);
        assert.match(readFileSync(join(dir, "summary.md"), "utf8"), named);
      }
    });

  test("the map is recorded at the first join: a map fixed afterwards does not change a second join's bytes", () => {
    const app = freshApp();
    const home = freshHome();
    const dir = newRun(home);
    ok(run(startArgs(dir, { root: app })));
    acceptLanes(dir);
    ok(run(["batches", dir]));
    readBatches(dir);
    rmSync(join(app, ".logbook", "map", "nodes", "tool-export.json"));
    ok(run(["join", dir]));
    const o = outputs(dir);
    writeMap(app);
    ok(run(["join", dir]));
    assert.deepEqual(outputs(dir), o);
  });

  test("start refuses a repo with no map, naming /logbook:map init", () => {
    const home = freshHome();
    const dir = newRun(home);
    const bare = join(scratch, `bare-${++count}`);
    mkdirSync(bare);
    assert.match(refused(run(startArgs(dir, { root: bare })), /no architecture map/), /^\/logbook:map init/);
    assert.equal(existsSync(join(dir, "work", "ledger.json")), false);
  });
});

describe("8. links and modes", () => {
  const POSITIONS = {
    "the ledger": (dir) => {
      const p = join(dir, "work", "ledger.json");
      const real = join(scratch, `ledger-${++count}.json`);
      renameSync(p, real);
      symlinkSync(real, p);
    },
    "work/": (dir) => {
      const real = join(scratch, `work-${++count}`);
      renameSync(join(dir, "work"), real);
      symlinkSync(real, join(dir, "work"));
    },
    "a slot": (dir) => {
      const slot = status(dir).lanes[0].slot;
      const real = join(scratch, `slot-${++count}`);
      renameSync(slot, real);
      symlinkSync(real, slot);
    },
    "a slot file": (dir) => {
      const real = join(scratch, `findings-${++count}.jsonl`);
      writeFileSync(real, "");
      symlinkSync(real, join(status(dir).lanes[0].slot, "findings.jsonl"));
    },
    "an output": (dir) => {
      const real = join(scratch, `summary-${++count}.md`);
      writeFileSync(real, "");
      symlinkSync(real, join(dir, "summary.md"));
    },
  };
  const COMMANDS = {
    status: (d) => ["status", d],
    start: (d) => startArgs(d),
    accept: (d) => ["accept", d, "--lane", "session-routes"],
    reopen: (d) => ["reopen", d, "--lane", "agent-tools"],
    "give-up": (d) => ["give-up", d, "--lane", "agent-tools", "--reason", "x"],
    batches: (d) => ["batches", d],
    join: (d) => ["join", d],
  };
  for (const [where, plant] of Object.entries(POSITIONS))
    test(`a link at ${where} is refused by every command`, () => {
      for (const [name, args] of Object.entries(COMMANDS)) {
        const t = phaseRun("FINDING");
        plant(t.dir);
        refused(run(args(t.dir)), /is a link/);
        assert.ok(name);
      }
    });

  test("under umask 000, and with worker files left loose, everything ends 0600 and every folder 0700 after each command", () => {
    const home = freshHome();
    const dir = newRun(home);
    const loose = () => {
      const visit = (d) => {
        for (const n of readdirSync(d)) {
          const p = join(d, n);
          if (lstatSync(p).isDirectory()) {
            chmodSync(p, 0o777);
            visit(p);
          } else chmodSync(p, 0o666);
        }
      };
      visit(dir);
    };
    const tight = (after) => {
      const visit = (d) => {
        assert.equal(statSync(d).mode & 0o777, 0o700, `${after}: ${d}`);
        for (const n of readdirSync(d)) {
          const p = join(d, n);
          if (lstatSync(p).isDirectory()) visit(p);
          else assert.equal(statSync(p).mode & 0o777, 0o600, `${after}: ${p}`);
        }
      };
      visit(dir);
    };
    const step = (args, after) => {
      loose();
      ok(run(args, { umask: "000" }));
      tight(after);
    };
    step(startArgs(dir), "start");
    for (const lane of status(dir).lanes) {
      finder(dir, lane);
      step(["accept", dir, "--lane", lane.id], `accept ${lane.id}`);
    }
    step(["batches", dir], "batches");
    reader(dir, "batch-1");
    step(["accept", dir, "--batch", "batch-1"], "accept batch-1");
    step(["reopen", dir, "--batch", "batch-1"], "reopen batch-1");
    reader(dir, "batch-1");
    step(["accept", dir, "--batch", "batch-1"], "accept batch-1 again");
    step(["join", dir], "join");
  });

  test("a run folder in the store's place but inside a git working tree is refused, with nothing changed", () => {
    // A home that is itself a git working tree: the store's new-run refuses it, so the folder is made by hand.
    const home = join(scratch, `repo-${++count}`);
    const dir = join(home, ".logbook", "security", "reports.example.test", "reports", "runs", "20261219T094000Z-logbook-audit-0a1b");
    mkdirSync(join(home, ".git"), { recursive: true });
    mkdirSync(dir, { recursive: true });
    const before = modes(home);
    refused(run(startArgs(dir), { home }), /inside the git working tree/);
    assert.deepEqual(modes(home), before);
    assert.equal(existsSync(join(dir, "work")), false);
  });
});

describe("9. crash states, built by hand", () => {
  test("the ledger written but the old slot still there (a reopen cut short): the old slot is never read", () => {
    const t = phaseRun("SETTLED");
    const old = status(t.dir).lanes.find((x) => x.id === "agent-tools").slot;
    const keep = join(scratch, `keep-${++count}`);
    cpSync(old, keep, { recursive: true });
    ok(run(["reopen", t.dir, "--lane", "agent-tools"]));
    cpSync(keep, old, { recursive: true });
    assert.match(status(t.dir).next, /^accept --lane agent-tools/);
    refused(run(["accept", t.dir, "--lane", "agent-tools"]), /no findings\.jsonl/);
    finder(t.dir, "agent-tools", { findings: [] });
    ok(run(["accept", t.dir, "--lane", "agent-tools"]));
  });

  test("joined but the outputs missing (a join cut short): status says join, and join writes them", () => {
    const t = phaseRun("JOINED");
    const o = outputs(t.dir);
    for (const f of OUTPUTS) rmSync(join(t.dir, f));
    assert.match(status(t.dir).next, /^store \(the run's files differ from its ledger: run\.json, findings\.jsonl, coverage\.json, notes\.jsonl, summary\.md;/);
    ok(run(["join", t.dir]));
    assert.deepEqual(outputs(t.dir), o);
  });

  test("batches drawn but a reader's input missing: status says batches, and batches writes it", () => {
    const t = phaseRun("READING");
    const b = status(t.dir).batches[0];
    const input = readFileSync(join(b.slot, "findings.jsonl"), "utf8");
    rmSync(b.slot, { recursive: true });
    assert.match(status(t.dir).next, /^batches \(the input file of batch-1 is missing\)/);
    ok(run(["batches", t.dir]));
    assert.equal(readFileSync(join(b.slot, "findings.jsonl"), "utf8"), input);
  });

  test("a temporary ledger left by a write cut short is cleared by the next command", () => {
    const t = phaseRun("FINDING");
    const tmp = join(t.dir, "work", ".ledger.json.4242.tmp");
    writeFileSync(tmp, "{");
    finder(t.dir, "agent-tools");
    ok(run(["accept", t.dir, "--lane", "agent-tools"]));
    assert.equal(existsSync(tmp), false);
  });
});

describe("10. concurrency", () => {
  test("four accepts at once all land", async () => {
    const t = phaseRun("FINDING");
    const lanes = status(t.dir).lanes;
    for (const lane of lanes) finder(t.dir, lane);
    const one = (id) =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [RUN, "accept", t.dir, "--lane", id], { env: { PATH: process.env.PATH, HOME: t.home } });
        let err = "";
        c.stderr.on("data", (d) => (err += d));
        c.on("close", (code) => resolve({ id, code, err }));
      });
    const results = await Promise.all(lanes.map((x) => one(x.id)));
    for (const r of results) assert.equal(r.code, 0, `${r.id}: ${r.err}`);
    const s = status(t.dir);
    assert.equal(s.phase, "SETTLED");
    assert.ok(s.lanes.every((x) => x.state === "accepted"));
    assert.deepEqual(readdirSync(join(t.dir, "work")).filter((f) => f !== "ledger.json" && f !== "slots"), [], "no lock or temporary file left");
  });
});

describe("12. the signs of a full run", () => {
  const cov = (checked, repo = "examined") => ({ checked, repoKinds: { "secrets-and-config": repo, dependencies: repo } });
  const BASE = { depth: "standard", narrowed: false, entryPoints: ["a", "b"], mapMatches: true, givenUp: false, cov: cov(["a", "b"]) };
  const ROWS = {
    "standard-depth": { depth: "quick" },
    "not-narrowed": { narrowed: true },
    "scope-has-entry-points": { entryPoints: [] },
    "scope-matches-map": { mapMatches: false },
    "nothing-given-up": { givenUp: true },
    "every-entry-point-checked": { cov: cov(["a"]) },
    "whole-repo-kinds-examined": { cov: cov(["a", "b"], "partly") },
  };
  test("one row per sign, and one sign per row", () => {
    assert.deepEqual(Object.keys(ROWS), FULL_SIGNS);
    assert.deepEqual(isFull(BASE), { full: true, missing: [] });
  });
  for (const [sign, change] of Object.entries(ROWS))
    test(`without ${sign}, the run is not full and the sign is named`, () => {
      const r = isFull({ ...BASE, ...change });
      assert.equal(r.full, false);
      assert.ok(r.missing.includes(sign));
      if (sign !== "scope-has-entry-points") assert.deepEqual(r.missing, [sign]);
    });
  test("isFull({}) reports every sign missing", () => {
    assert.deepEqual(isFull({}), { full: false, missing: FULL_SIGNS });
  });
  test("a map with no entry points: start draws the whole-repo lanes only, and the run is not full", () => {
    const app = join(scratch, `app-${++count}`);
    mkdirSync(join(app, ".logbook", "map", "nodes"), { recursive: true });
    writeFileSync(join(app, ".logbook", "map", "map.json"), JSON.stringify({ version: 1, title: "Empty", bands: [] }));
    writeFileSync(join(app, ".logbook", "map", "nodes", "db.json"), JSON.stringify({ id: "db", title: "db", kind: "table", band: "data", parent: null, summary: "A table", paths: ["db/schema.ts"], uses: [], risks: [] }));
    const t = fullRun({ start: { root: app, lanes: {} } });
    assert.deepEqual(t.out.missing_signs, ["scope-has-entry-points", "every-entry-point-checked"]);
  });
});

describe("15. a closer look", () => {
  const stored = () => {
    const t = fullRun();
    assert.equal(merge(t).code, 0);
    return t;
  };
  test("start --closer copies the finding without its verdict; batches, the reader, join and merge; its own first line; never full", () => {
    const t = stored();
    const dir = newRun(t.home);
    const s = ok(run(["start", dir, "--closer", `access-control:${B}`, "--repo", REPO, "--commit", COMMIT]));
    assert.equal(s.next, "batches");
    assert.deepEqual(s.lanes, []);
    const b = ok(run(["batches", dir]));
    assert.match(b.next, /^accept --batch batch-1/);
    const input = readFileSync(join(b.batches[0].slot, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x));
    assert.equal(input.length, 1);
    assert.equal(input[0].state, "suspected");
    assert.equal(input[0].would_settle, undefined);
    reader(dir, "batch-1", (f) => verdict(f.id, "confirmed", { severity: "medium" }));
    ok(run(["accept", dir, "--batch", "batch-1"]));
    const out = ok(run(["join", dir]));
    assert.equal(out.first_line, `A closer look at tool-export/any-report (access-control:${B}) at ${COMMIT}: confirmed, medium.`);
    assert.equal(out.full, false);
    const summary = readFileSync(join(dir, "summary.md"), "utf8");
    assert.match(summary, /^It re-read one finding and checked no entry point\.$/m);
    assert.doesNotMatch(summary, /Not checked/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "coverage.json"), "utf8")), { lanes: [] });
    assert.equal(merge({ home: t.home, dir }).code, 0);
    const tr = ok(run(["triage", t.dir, "--also", basename(dir)]));
    assert.deepEqual(tr.to_decide.map((f) => [f.fingerprint, f.severity]), [
      [`access-control:${A}`, "high"],
      [`access-control:${B}`, "medium"],
    ]);
    assert.deepEqual(tr.unclear, []);
  });

  test("a fingerprint the store does not hold is refused, naming triage", () => {
    const t = stored();
    const dir = newRun(t.home);
    const next = refused(run(["start", dir, "--closer", "access-control:lib/none.ts#nothing", "--repo", REPO, "--commit", COMMIT]), /no finding/);
    assert.match(next, /^triage/);
    assert.equal(existsSync(join(dir, "work", "ledger.json")), false);
  });

  test("a closer look cut short is resumed through status", () => {
    const t = stored();
    const dir = newRun(t.home);
    ok(run(["start", dir, "--closer", `access-control:${A}`, "--repo", REPO, "--commit", COMMIT]));
    const tr = ok(run(["triage", t.dir, "--also", basename(dir)]));
    assert.deepEqual(tr.also_not_in_store, [basename(dir)]);
    const c = { home: t.home, dir };
    for (let i = 0; i < 5 && status(dir).phase !== "STORED"; i++) assert.equal(follow(c, status(dir).next).code, 0);
    assert.equal(status(dir).phase, "STORED");
    assert.deepEqual(ok(run(["triage", t.dir, "--also", basename(dir)])).also_not_in_store, []);
  });
});

describe("16. kept from before", () => {
  /** A run with no findings whose finders mark `marks` with `notes` on every entry point: how many are checked. */
  const checkedWith = (marks, notes) => {
    const coverage = (lane) => {
      const c = laneCoverage(lane.id, Object.fromEntries(lane.entry_points.map((e) => [e, marks])), { reasons: notes === undefined });
      if (notes !== undefined && notes !== null) for (const ep of c.entry_points) ep.notes = notes;
      return c;
    };
    const t = phaseRun("FINDING");
    for (const lane of status(t.dir).lanes) {
      finder(t.dir, lane, { findings: [], ...(lane.entry_points[0] === "*" ? {} : { coverage: coverage(lane) }) });
      ok(run(["accept", t.dir, "--lane", lane.id]));
    }
    ok(run(["batches", t.dir]));
    const out = ok(run(["join", t.dir]));
    return { checked: out.checked, summary: readFileSync(join(t.dir, "summary.md"), "utf8") };
  };
  const every = (o = {}) => ({ ...allRead(["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound", "money", "agent-surfaces", "files-and-storage"]), ...o });

  test("n/a counts as read only with a reason in the form <kind>: <reason>", () => {
    assert.equal(checkedWith(every()).checked, 6, "money n/a, with its reason");
    assert.equal(checkedWith(every(), null).checked, 0, "no notes");
    assert.equal(checkedWith(every(), "money").checked, 0, "the kind's name alone");
    assert.equal(checkedWith(every(), "money: .").checked, 0, "an empty reason");
    assert.equal(checkedWith(every(), "files-and-storage: no files here.").checked, 0, "a reason for another kind");
    assert.equal(checkedWith(every(), "Checked by hand. money: no payment on this path. files-and-storage: none.").checked, 6);
  });

  test("access control and sign-in are never n/a", () => {
    assert.equal(checkedWith(every({ "access-control": "n/a" })).checked, 0);
    const r = checkedWith(every({ "sign-in-and-sessions": "n/a" }));
    assert.equal(r.checked, 0);
    assert.match(r.summary, /sign-in-and-sessions n\/a, but it always applies/);
  });

  test("round 3's probe: marks for another lane's entry points are left out and listed, and never hide the owner's", () => {
    const t = phaseRun("FINDING");
    const lanes = status(t.dir).lanes;
    const honest = every({ "access-control": "partly", "untrusted-input": "not" });
    for (const lane of lanes) {
      const opts = { findings: [] };
      if (lane.id === "agent-tools") opts.coverage = { lane: "agent-tools", entry_points: lane.entry_points.map((node) => ({ node, kinds: honest, notes: "money: no payment here. ran out of time" })) };
      if (lane.id === "session-routes") opts.coverage = laneCoverage("session-routes", Object.fromEntries(["export-job", "payments-webhook", "reports-api", "reports-page", "tool-list", "tool-export"].map((e) => [e, every()])));
      finder(t.dir, lane, opts);
      ok(run(["accept", t.dir, "--lane", lane.id]));
    }
    ok(run(["batches", t.dir]));
    const out = ok(run(["join", t.dir]));
    assert.equal(out.checked, 4);
    assert.equal(out.full, false);
    assert.ok(out.marks_ignored.includes("session-routes: tool-list access-control"));
    assert.match(readFileSync(join(t.dir, "summary.md"), "utf8"), /Marks not counted, for an entry point or kind another lane owns \(14\)/);
  });

  test("a lane that reads access control only cannot mark the other kinds", () => {
    const t = fullRun({ start: { narrow: "access control at every door", kinds: "access-control" }, per: { "session-routes": { findings: [], marks: every() }, "agent-tools": { findings: [], marks: every() } } });
    assert.ok(t.out.marks_ignored.includes("agent-tools: tool-list untrusted-input"));
    assert.equal(t.out.checked, 6);
  });

  test("a whole-repo mark counts only from its own lane", () => {
    const t = fullRun({
      per: {
        dependencies: { coverage: { lane: "dependencies", entry_points: [{ node: "*", kinds: { dependencies: "partly", "secrets-and-config": "examined" } }] } },
        "secrets-and-config": { coverage: { lane: "secrets-and-config", entry_points: [{ node: "*", kinds: { "secrets-and-config": "partly" } }] } },
      },
    });
    assert.deepEqual(t.out.missing_signs, ["whole-repo-kinds-examined"]);
    assert.ok(t.out.marks_ignored.includes("dependencies: * secrets-and-config"));
  });

  test("a finder's grade, verdict or fingerprint is dropped; only a second reader grades", () => {
    const graded = { ...FOUND["agent-tools"][1], severity: "critical", confidence: "high", fingerprint: "access-control:lib/other.ts#x", state: "confirmed" };
    const t = phaseRun("FINDING");
    acceptLanes(t.dir, { "agent-tools": { findings: [graded] } });
    ok(run(["batches", t.dir]));
    const input = readFileSync(join(status(t.dir).batches[0].slot, "findings.jsonl"), "utf8");
    const line = input.split("\n").filter(Boolean).map((x) => JSON.parse(x)).find((f) => f.sink === B);
    assert.equal(line.state, "suspected");
    assert.equal(line.severity, undefined);
    assert.equal(line.fingerprint, `access-control:${B}`);
  });

  test("a finding with no sink, or no findings file, is refused at accept with the way on", () => {
    const t = phaseRun("FINDING");
    const { sink, ...noSink } = FOUND["agent-tools"][1];
    finder(t.dir, "agent-tools", { findings: [noSink] });
    const next = refused(run(["accept", t.dir, "--lane", "agent-tools"]), /every finding names its sink/);
    assert.match(next, /^reopen --lane agent-tools/);
    finder(t.dir, "session-routes", { skip: ["findings.jsonl"] });
    refused(run(["accept", t.dir, "--lane", "session-routes"]), /no findings\.jsonl/);
  });

  test("a confirmed verdict needs a grade; any other has none; a verdict outside the batch is listed and left out", () => {
    const t = phaseRun("READING");
    reader(t.dir, "batch-1", (f) => ({ ...defaultDecide(f), severity: undefined }));
    refused(run(["accept", t.dir, "--batch", "batch-1"]), /needs a severity/);
    reader(t.dir, "batch-1", (f) => ({ ...defaultDecide(f), severity: "low" }));
    refused(run(["accept", t.dir, "--batch", "batch-1"]), /has no severity/);
    const b = status(t.dir).batches[0];
    reader(t.dir, b);
    writeFileSync(join(b.slot, "verdicts.jsonl"), readFileSync(join(b.slot, "verdicts.jsonl"), "utf8") + JSON.stringify(verdict("someone-else/x", "refuted")) + "\n");
    ok(run(["accept", t.dir, "--batch", "batch-1"]));
    assert.deepEqual(ok(run(["join", t.dir])).verdicts_ignored, ["batch-1: someone-else/x"]);
  });

  test("naReason: the text after <kind>: up to the next kind's label", () => {
    assert.equal(naReason("money: no payment here. files-and-storage: none.", "money"), "no payment here.");
    assert.equal(naReason("money:", "money"), "");
    assert.equal(naReason(undefined, "money"), "");
  });
});

describe("triage: the findings this audit reported, whoever reported them last", () => {
  /** An audit that confirmed A (high) and B (low), refuted C, left D unclear; stored. */
  function stored() {
    const decide = (f) => (f.sink === B ? verdict(f.id, "confirmed", { severity: "low" }) : f.sink === D ? verdict(f.id, "unclear", { would_settle: "a request as another team" }) : defaultDecide(f));
    const t = fullRun({ per: { "agent-tools": { findings: [...FOUND["agent-tools"], suspected(D, { lane: "agent-tools", id: "tool-list/list-any" })] } }, decide });
    assert.equal(merge(t).code, 0);
    return t;
  }
  const fps = (list) => list.map((f) => f.fingerprint);

  test("confirmed findings worst first; unclear listed apart; refuted left out", () => {
    const t = stored();
    const tr = ok(run(["triage", t.dir]));
    assert.deepEqual(fps(tr.to_decide), [`access-control:${A}`, `access-control:${B}`]);
    assert.deepEqual(tr.to_decide.map((f) => f.severity), ["high", "low"]);
    assert.deepEqual(fps(tr.unclear), [`access-control:${D}`]);
    assert.equal(tr.unclear[0].would_settle, "a request as another team");
    assert.deepEqual(tr.unchallenged, []);
  });

  test("a finding a later run of another source reports again stays in triage", () => {
    const t = stored();
    const other = node(STORE, ["new-run", "--server", SERVER, "--board", "reports", "--source", "example-scanner"], { home: t.home }).stdout.trim();
    writeFileSync(join(other, "run.json"), JSON.stringify({ version: 1, id: basename(other), source: "example-scanner", repo: REPO, commit: COMMIT, depth: null, scope: { full: false }, started_at: "2026-12-18T10:00:00Z", ended_at: new Date(Date.now() + 60000).toISOString().replace(/\.\d+Z$/, "Z") }));
    writeFileSync(join(other, "findings.jsonl"), jsonl([{ id: "x/1", kind: "access-control", title: "Imported", state: "suspected", fingerprint: `access-control:${B}` }]));
    assert.equal(node(STORE, ["merge", other], { home: t.home }).code, 0);
    assert.equal(keptOf(t.dir).findings.find((e) => e.fingerprint === `access-control:${B}`).last_run, basename(other));
    assert.deepEqual(fps(ok(run(["triage", t.dir])).to_decide), [`access-control:${A}`, `access-control:${B}`]);
  });

  test("a later full audit that stops reporting a finding keeps it in this audit's triage", () => {
    const t = stored();
    assert.equal(merge(fullRun({ home: t.home, per: { "session-routes": { findings: [] }, "agent-tools": { findings: [] } } })).code, 0);
    assert.deepEqual(fps(ok(run(["triage", t.dir])).to_decide), [`access-control:${A}`, `access-control:${B}`]);
  });

  test("a closer look that refutes a finding takes it out of triage", () => {
    const t = stored();
    const dir = newRun(t.home);
    ok(run(["start", dir, "--closer", `access-control:${B}`, "--repo", REPO, "--commit", COMMIT]));
    ok(run(["batches", dir]));
    reader(dir, "batch-1", (f) => verdict(f.id, "refuted"));
    ok(run(["accept", dir, "--batch", "batch-1"]));
    ok(run(["join", dir]));
    // The closer look began after the audit ended, often in the same second: the
    // times keep their milliseconds, so it is the newer report, whatever the ids say.
    const audit = JSON.parse(readFileSync(join(t.dir, "run.json"), "utf8"));
    const closer = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    for (const r of [audit, closer]) for (const k of ["started_at", "ended_at"]) assert.match(r[k], /\.\d{3}Z$/, `${k} keeps its milliseconds`);
    assert.ok(Date.parse(closer.started_at) >= Date.parse(audit.ended_at), "the closer look starts once the audit has ended");
    assert.ok(Date.parse(closer.ended_at) >= Date.parse(audit.ended_at), "and ends no earlier; the triage below says which is newer");
    assert.equal(merge({ home: t.home, dir }).code, 0);
    assert.deepEqual(fps(ok(run(["triage", t.dir, "--also", basename(dir)])).to_decide), [`access-control:${A}`]);
  });

  test("decided findings are left out, an open one is asked again: a resumed triage goes on where it stopped", () => {
    const t = stored();
    const decide = (fp, args) => node(STORE, ["decide", "--server", SERVER, "--board", "reports", "--repo", REPO, "--fingerprint", fp, "--by", "Sam", ...args], { home: t.home });
    assert.equal(decide(`access-control:${A}`, ["--decision", "accepted", "--reason", "internal only"]).code, 0);
    assert.equal(decide(`access-control:${B}`, ["--decision", "open"]).code, 0);
    const tr = ok(run(["triage", t.dir]));
    assert.deepEqual(fps(tr.to_decide), [`access-control:${B}`]);
    assert.deepEqual(tr.decided.map((d) => [d.fingerprint, d.decision]), [[`access-control:${A}`, "accepted"]]);
  });

  test("a closer-look run not in the store is named, never silently ignored; --also takes a run id", () => {
    const t = stored();
    const r = run(["triage", t.dir, "--also", "20261218T110000Z-logbook-audit-9c1d"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).also_not_in_store, ["20261218T110000Z-logbook-audit-9c1d"]);
    assert.match(r.stderr, /20261218T110000Z-logbook-audit-9c1d is not in the store.*run status on it/);
    assert.equal(run(["triage", t.dir, "--also", "a closer look"]).code, 3);
  });

  test("a run not yet in the store is refused, naming store", () => {
    const t = phaseRun("JOINED");
    assert.match(refused(run(["triage", t.dir]), /not in the store/), /store/);
  });
});

describe("round 5: a command touches only a run folder the store made", () => {
  const COMMANDS = {
    start: (d) => startArgs(d),
    status: (d) => ["status", d],
    accept: (d) => ["accept", d, "--lane", "session-routes"],
    reopen: (d) => ["reopen", d, "--lane", "agent-tools"],
    "give-up": (d) => ["give-up", d, "--lane", "agent-tools", "--reason", "x"],
    batches: (d) => ["batches", d],
    join: (d) => ["join", d],
    "join --end": (d) => ["join", d, "--end", "x"],
    store: (d) => ["store", d],
    triage: (d) => ["triage", d],
  };
  /** A person's folder, with an executable script and loose modes: what a wrong path would hit. */
  const looseTree = (dir) => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "tool"), "#!/bin/sh\necho hi\n");
    chmodSync(join(dir, "bin", "tool"), 0o755);
    writeFileSync(join(dir, "notes.txt"), "mine\n");
    chmodSync(join(dir, "notes.txt"), 0o644);
    chmodSync(join(dir, "bin"), 0o755);
    chmodSync(dir, 0o755);
    return dir;
  };
  const FOLDERS = {
    "a plain folder outside the store": () => {
      const home = freshHome();
      return { home, dir: looseTree(join(home, "projects", "notes")) };
    },
    "a folder shaped like a run but outside the store": () => {
      const home = freshHome();
      const elsewhere = join(scratch, `elsewhere-${++count}`);
      return { home, dir: looseTree(join(elsewhere, ".logbook", "security", "reports.example.test", "reports", "runs", "20261219T094000Z-logbook-audit-0a1b")), watch: elsewhere };
    },
    "the home folder itself": () => {
      const home = freshHome();
      looseTree(home);
      newRun(home);
      return { home, dir: home };
    },
  };
  for (const [what, make] of Object.entries(FOLDERS))
    test(`${what}: every command refuses, and no mode and no byte changes`, () => {
      for (const [name, args] of Object.entries(COMMANDS)) {
        const f = make();
        const watch = f.watch ?? f.home;
        const before = modes(watch);
        const r = run(args(f.dir), { home: f.home });
        assert.equal(r.code, 1, `${name}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /is not a run folder: .*Nothing was read or changed\./, name);
        assert.match(r.stderr, /^next=use the run folder security-store\.mjs new-run made/m, name);
        assert.deepEqual(modes(watch), before, name);
        assert.equal(statSync(join(f.dir, "bin", "tool")).mode & 0o777, 0o755, `${name}: the script keeps its x bit`);
      }
    });

  test("a run folder holding a link: every changing command refuses before any mode is tightened", () => {
    for (const [name, args] of Object.entries(COMMANDS)) {
      if (name === "triage") continue;
      const t = phaseRun("FINDING");
      const slot = status(t.dir).lanes[0].slot;
      writeFileSync(join(slot, "findings.jsonl"), "");
      chmodSync(join(slot, "findings.jsonl"), 0o644);
      chmodSync(slot, 0o755);
      symlinkSync(join(scratch, "anywhere"), join(t.dir, "summary.md"));
      const before = modes(t.dir);
      refused(run(args(t.dir)), /is a link; the run folder holds plain files only\. Nothing was changed\./);
      assert.deepEqual(modes(t.dir), before, name);
    }
  });

  test("a refusal for the run's state changes no mode either", () => {
    const t = phaseRun("FINDING");
    const slot = status(t.dir).lanes[1].slot;
    writeFileSync(join(slot, "findings.jsonl"), "{ broken");
    chmodSync(join(slot, "findings.jsonl"), 0o644);
    const before = modes(t.dir);
    refused(run(["accept", t.dir, "--lane", "agent-tools"]), /not accepted/);
    refused(run(["join", t.dir]));
    refused(run(["batches", t.dir]));
    assert.deepEqual(modes(t.dir), before);
  });

  test("start refused in a new run folder leaves no work/ behind", () => {
    const home = freshHome();
    const dir = newRun(home);
    const before = modes(dir);
    refused(run(startArgs(dir, { lanes: { "session-routes": ["reports-api"] } })), /every entry point is in a lane/);
    assert.deepEqual(modes(dir), before);
  });
});

describe("round 5: store keeps the run as its ledger has it", () => {
  const notFull = () => {
    const home = freshHome();
    const dir = newRun(home);
    ok(run(startArgs(dir)));
    ok(run(["give-up", dir, "--lane", "dependencies", "--reason", "the finder failed twice"]));
    acceptLanes(dir);
    ok(run(["batches", dir]));
    readBatches(dir);
    assert.equal(ok(run(["join", dir])).full, false);
    return { home, dir };
  };

  test("outputs edited after join (scope.full, a lowered severity, a deleted file): status says so, and store keeps the ledger's", () => {
    const t = notFull();
    const o = outputs(t.dir);
    const runJson = JSON.parse(o["run.json"]);
    runJson.scope.full = true;
    writeFileSync(join(t.dir, "run.json"), JSON.stringify(runJson, null, 2) + "\n");
    writeFileSync(join(t.dir, "findings.jsonl"), o["findings.jsonl"].replace('"severity":"high"', '"severity":"low"'));
    rmSync(join(t.dir, "summary.md"));
    assert.match(status(t.dir).next, /^store \(the run's files differ from its ledger: run\.json, findings\.jsonl, summary\.md;/);
    const r = merge(t);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /run\.json, findings\.jsonl, summary\.md differed from the ledger/);
    assert.match(r.stdout, /^merged run /);
    assert.deepEqual(outputs(t.dir), o);
    const kept = keptOf(t.dir);
    assert.equal(kept.runs.find((x) => x.id === basename(t.dir)).full, false);
    assert.equal(kept.findings.find((e) => e.fingerprint === `access-control:${A}`).severity, "high");
  });

  test("store twice: exit 0, and nothing changes", () => {
    const t = phaseRun("JOINED");
    assert.equal(merge(t).code, 0);
    const kept = readFileSync(join(dirname(dirname(t.dir)), "findings.json"), "utf8");
    const o = outputs(t.dir);
    const r = merge(t);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /already merged/);
    assert.equal(readFileSync(join(dirname(dirname(t.dir)), "findings.json"), "utf8"), kept);
    assert.deepEqual(outputs(t.dir), o);
  });

  test("store before join is refused, and its next step works", () => {
    for (const p of ["FINDING", "SETTLED", "READING", "READY"]) {
      const t = phaseRun(p);
      const before = snapshot(t.dir);
      const next = refused(run(["store", t.dir]), /store keeps a joined run/);
      assert.deepEqual(snapshot(t.dir), before, p);
      assert.equal(follow(t, next).code, 0, `${p}: next=${next}`);
    }
  });

  test("store and reopen at once: the run is stored as joined, or reopened and not stored, never both", async () => {
    for (let i = 0; i < 4; i++) {
      const t = phaseRun("JOINED");
      const go = (args) =>
        new Promise((resolve) => {
          const c = spawn(process.execPath, [RUN, ...args], { env: { PATH: process.env.PATH, HOME: t.home } });
          c.on("close", (code) => resolve(code));
        });
      const [s, r] = await Promise.all([go(["store", t.dir]), go(["reopen", t.dir, "--lane", "agent-tools"])]);
      const st = status(t.dir);
      if (s === 0) {
        assert.equal(r, 1, "reopen after store is refused");
        assert.equal(st.phase, "STORED");
        assert.ok(JSON.parse(ledgerText(t.dir)).joined, "the stored run's ledger is still joined");
      } else {
        assert.equal(r, 0);
        assert.equal(st.phase, "FINDING");
        assert.equal(existsSync(join(dirname(dirname(t.dir)), "findings.json")), false);
      }
    }
  });

  test("join's answer and status in JOINED both say store; the director never calls the store's merge", () => {
    const t = phaseRun("READY");
    assert.equal(ok(run(["join", t.dir])).next, "store");
    assert.equal(status(t.dir).next, "store");
  });
});

describe("round 5: the reviewer's notes", () => {
  test("start refuses a run whose id the store holds, even with its ledger gone; status says STORED", () => {
    const t = phaseRun("STORED");
    rmSync(join(t.dir, "work"), { recursive: true });
    const s = status(t.dir);
    assert.equal(s.phase, "STORED");
    const before = modes(t.dir);
    assert.match(refused(run(startArgs(t.dir)), /in the store already/), /^triage/);
    assert.deepEqual(modes(t.dir), before);
  });

  test("an unreadable findings.json is not taken as 'not stored': exit 3, with a message, nothing changed", () => {
    const t = phaseRun("JOINED");
    writeFileSync(join(dirname(dirname(t.dir)), "findings.json"), "{ not json");
    const before = modes(t.dir);
    for (const args of [["reopen", t.dir, "--lane", "agent-tools"], ["join", t.dir], ["status", t.dir], ["store", t.dir]]) {
      const r = run(args);
      assert.equal(r.code, 3, `${args[0]}: ${r.stderr}`);
      assert.match(r.stderr, /findings\.json cannot be read, so whether this run is stored is not known; tell the person/);
    }
    assert.deepEqual(modes(t.dir), before);
  });

  test("status in JOINED judges by the map recorded at the join, not the map now", () => {
    const app = freshApp();
    const t = fullRun({ start: { root: app } });
    assert.equal(t.out.full, true);
    rmSync(join(app, ".logbook", "map", "nodes", "tool-export.json"));
    const s = status(t.dir);
    assert.equal(s.warning, undefined);
    assert.equal(s.full_if_joined_now, true);
    assert.deepEqual(s.missing_signs, []);
  });

  test("a lock left by a stopped command: exit 3, saying how long until it is taken over", () => {
    const t = phaseRun("FINDING");
    const lock = join(t.dir, "work", ".merge.lock");
    writeFileSync(lock, "99999.deadbeef\n");
    const then = new Date(Date.now() - 30_000);
    utimesSync(lock, then, then);
    const r = run(["batches", t.dir]);
    assert.equal(r.code, 3, r.stderr);
    assert.match(r.stderr, /another command holds this run's lock \(work\/\.merge\.lock, taken \d+ s ago\)\. If none is running .* once it is 2 minutes old: wait \d+ s, then run the command again\./);
  });

  test("accept again on an accepted lane or batch whose slot changed: nothing changes, and it says so, naming reopen", () => {
    const t = phaseRun("READY");
    const l = ledgerText(t.dir);
    const s = status(t.dir);
    const quiet = run(["accept", t.dir, "--lane", "agent-tools"]);
    assert.equal(quiet.code, 0);
    assert.equal(quiet.stderr, "");
    writeFileSync(join(s.lanes.find((x) => x.id === "agent-tools").slot, "findings.jsonl"), "");
    const lane = run(["accept", t.dir, "--lane", "agent-tools"]);
    assert.equal(lane.code, 0);
    assert.match(lane.stderr, /lane agent-tools was accepted already, and its slot has changed since\. Nothing changed.*reopen --lane agent-tools/);
    rmSync(join(s.batches[0].slot, "verdicts.jsonl"));
    const batch = run(["accept", t.dir, "--batch", "batch-1"]);
    assert.equal(batch.code, 0);
    assert.match(batch.stderr, /batch batch-1 was accepted already, and its verdicts file has changed since\. Nothing changed.*reopen --batch batch-1/);
    assert.equal(ledgerText(t.dir), l);
  });
});
