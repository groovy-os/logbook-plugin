// The audit's scope, read from an invented app's map: the entry points that
// make the coverage line's denominator, the stores, the outside callers, and
// nothing of the map's risk notes.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { asText, scopeFromMap } from "../security-scope.mjs";
import { writeMap, ENTRY_POINTS } from "./security-fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCOPE = join(HERE, "..", "security-scope.mjs");

let scratch;
let app;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "security-scope-test-")));
  app = join(scratch, "reports-app");
  writeMap(app);
});
after(() => rmSync(scratch, { recursive: true, force: true }));

const cli = (args, cwd = scratch) => {
  const r = spawnSync(process.execPath, [SCOPE, ...args], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: scratch } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

describe("scopeFromMap", () => {
  test("entry points are route, surface and job nodes; a parent with no paths is a group of its children", () => {
    const s = scopeFromMap(join(app, ".logbook", "map"));
    assert.deepEqual(s.entry_points.map((e) => e.id).sort(), ENTRY_POINTS);
    assert.deepEqual(s.groups, [{ id: "agent-tools", kind: "route", title: "Agent tools", children: ["tool-export", "tool-list"] }]);
    assert.equal(s.counts.entry_points, 6);
  });

  test("stores, who reads and writes them, and what each entry point reaches", () => {
    const s = scopeFromMap(join(app, ".logbook", "map"));
    const reports = s.stores.find((x) => x.id === "reports-table");
    assert.deepEqual(reports.written_by, ["reports-lib"]);
    assert.deepEqual(reports.read_by.sort(), ["export-job", "reports-lib"]);
    const api = s.entry_points.find((e) => e.id === "reports-api");
    assert.deepEqual(api.reaches, [{ id: "reports-table", how: "through reports-lib" }]);
    const page = s.entry_points.find((e) => e.id === "reports-page");
    assert.deepEqual(page.reaches, [], "never through another entry point");
  });

  test("outside callers: a service with an edge into the repo", () => {
    const s = scopeFromMap(join(app, ".logbook", "map"));
    assert.deepEqual(s.outside.map((o) => [o.id, o.calls_in]), [["payments-provider", ["payments-webhook"]]]);
    assert.deepEqual(s.entry_points.find((e) => e.id === "payments-webhook").called_by, ["payments-provider"]);
  });

  test("leaves out every risk note, so a finder's reading stays independent", () => {
    const s = scopeFromMap(join(app, ".logbook", "map"));
    assert.doesNotMatch(JSON.stringify(s), /risk|team-scope/);
  });
});

describe("the command line", () => {
  test("prints the scope as JSON, or as text with --text", () => {
    const r = cli([app]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).counts.entry_points, 6);
    const t = cli([app, "--text"]);
    assert.match(t.stdout, /^6 entry points, 2 stores, 1 outside services/);
  });

  test("--text shortens a long list of paths; --text --full prints every one", () => {
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"].map((f) => `app/api/reports/${f}`);
    const scope = { counts: { entry_points: 1, stores: 0, outside: 0 }, entry_points: [{ id: "reports-api", kind: "route", area: "reports", paths, reaches: [] }] };
    assert.match(asText(scope), /d\.ts \+2$/m);
    const full = asText(scope, { full: true });
    for (const p of paths) assert.ok(full.includes(p), p);
    assert.doesNotMatch(full, / \+\d/);
    const t = cli([app, "--text", "--full"]);
    assert.equal(t.code, 0, t.stderr);
    assert.match(t.stdout, /^6 entry points/);
    assert.equal(cli([app, "--text", "--all"]).code, 3);
    assert.equal(cli([app, "--full"]).code, 3);
  });

  test("runs through a symlinked path to the script", () => {
    const link = join(scratch, "linked-scope.mjs");
    symlinkSync(SCOPE, link);
    const r = spawnSync(process.execPath, [link, app], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).counts.entry_points, 6);
  });

  test("a repo with no map: exit 1, says a map is needed and how to draw one", () => {
    const bare = join(scratch, "no-map");
    mkdirSync(bare);
    const r = cli([bare]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no architecture map.*\/logbook:map init/s);
    assert.equal(r.stdout, "");
  });

  test("no repo given: exit 3", () => {
    assert.equal(cli([]).code, 3);
  });
});
