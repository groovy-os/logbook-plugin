// The security findings rules: checking each file, and merging a run into the
// kept list. Pure functions; the command line is in security-store.test.mjs.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalJson,
  checkCoverage,
  checkKept,
  checkNotes,
  checkRun,
  checkRunFindings,
  applyDecision,
  checkDecision,
  checkTriage,
  emptyKept,
  emptyTriage,
  serializeTriage,
  mergeRun,
  newRunId,
  parseFingerprint,
  placeRun,
  serializeKept,
  storePath,
} from "../security-rules.mjs";
import { REPO, OTHER_REPO, run, finding, jsonl } from "./security-fixtures.mjs";

const text = (v) => JSON.stringify(v, null, 2) + "\n";

/** Merge runs in order; each is [run.json, findings]. */
function mergeAll(steps, kept = emptyKept()) {
  for (const [r, fs] of steps) {
    const m = mergeRun(kept, r, fs);
    assert.equal(m.error, undefined, m.error);
    kept = m.kept;
  }
  return kept;
}
const entry = (kept, fp, repo = REPO) => kept.findings.find((e) => e.fingerprint === fp && e.repo === repo);

describe("paths", () => {
  test("the store folder uses the harness's host segment and the board", () => {
    assert.deepEqual(storePath("https://www.logbk.dev", "logbook"), [".logbook", "security", "www.logbk.dev", "logbook"]);
    assert.deepEqual(storePath("http://localhost:3000", "personal"), [".logbook", "security", "localhost_3000", "personal"]);
    assert.throws(() => storePath("https://www.logbk.dev", "../x"), /board/);
  });

  test("a run folder is placed only at <security folder>/<host>/<board>/runs/<id>", () => {
    const sec = ["", "Users", "someone", ".logbook", "security"];
    assert.deepEqual(placeRun([...sec, "www.logbk.dev", "logbook", "runs", "r1"], sec), { host: "www.logbk.dev", board: "logbook", runId: "r1" });
    assert.ok(placeRun(["", "Users", "someone", "src", "app", "runs", "r1"], sec).error);
    assert.ok(placeRun(["", "tmp", ".logbook", "security", "h", "b", "runs", "r1"], sec).error);
    assert.ok(placeRun([...sec, "h", "Bad Board", "runs", "r1"], sec).error);
    assert.ok(placeRun([...sec, "h", "b", "runs", "r1", "deeper"], sec).error);
  });

  test("a new run's id is its time, its source and a suffix", () => {
    assert.equal(newRunId("2026-12-19T10:15:00.123Z", "logbook-audit", "3f2a"), "20261219T101500Z-logbook-audit-3f2a");
  });

  test("a fingerprint is kind:path#symbol, with a kind-shaped kind (known or not) and a repo path", () => {
    assert.deepEqual(parseFingerprint("access-control:lib/reports.ts#loadReports"), { kind: "access-control", path: "lib/reports.ts", symbol: "loadReports" });
    assert.deepEqual(parseFingerprint("a-later-kind:lib/a.ts#f"), { kind: "a-later-kind", path: "lib/a.ts", symbol: "f" });
    for (const bad of ["lib/reports.ts#loadReports", "Made Up:lib/a.ts#f", "access-control:/abs/a.ts#f", "access-control:../a.ts#f", "access-control:lib/a.ts", "access-control:lib/a.ts#"])
      assert.equal(parseFingerprint(bad), null, bad);
  });
});

describe("checking a run", () => {
  test("a good run.json passes, and its id must be its folder's name", () => {
    const r = run({ id: "r1" });
    assert.deepEqual(checkRun(text(r), { folder: "r1" }).errors, []);
    assert.match(checkRun(text(r), { folder: "r2" }).errors.join(), /run folder is "r2"/);
  });

  test("a run.json from a newer format is refused with a message, not guessed at", () => {
    const errors = checkRun(text({ ...run({ id: "r1" }), version: 2 }), { folder: "r1" }).errors;
    assert.equal(errors.length, 1);
    assert.match(errors[0], /version.*is 2.*newer version of the plugin.*reads version 1/);
  });

  test("run.json needs scope.full, a source, a repo and UTC times in order", () => {
    const r = run({ id: "r1" });
    const errs = (v) => checkRun(text(v), { folder: "r1" }).errors.join("\n");
    assert.match(errs({ ...r, scope: {} }), /scope.full/);
    assert.match(errs({ ...r, source: "Logbook Audit" }), /source/);
    assert.match(errs({ ...r, repo: "a/b/c" }), /repo/);
    assert.match(errs({ ...r, ended_at: "2026-12-01 10:00" }), /ended_at/);
    assert.match(errs({ ...r, ended_at: "2026-11-01T00:00:00Z" }), /before started_at/);
    assert.match(errs({ ...r, depth: "huge" }), /depth/);
  });

  test("findings: each line is checked, kind:sink is the fingerprint, and a fingerprint appears once", () => {
    assert.deepEqual(checkRunFindings(jsonl([finding()])).errors, []);
    assert.deepEqual(checkRunFindings("").findings, []);
    const errs = (rows) => checkRunFindings(jsonl(rows)).errors.join("\n");
    assert.match(errs([{ ...finding(), fingerprint: "access-control:lib/other.ts#loadReports" }]), /must be "access-control:lib\/reports.ts#loadReports"/);
    assert.match(errs([{ ...finding(), kind: "money" }]), /starts with "access-control" but kind is "money"/);
    assert.match(errs([finding(undefined, { severity: null })]), /severity: is required when state is confirmed/);
    assert.deepEqual(checkRunFindings(jsonl([finding(undefined, { state: "suspected", severity: null })])).errors, []);
    assert.match(errs([finding(), finding()]), /already on line 1/);
    assert.match(errs([{ ...finding(), evidence: [{ path: "/Users/x/app/a.ts", line: 1 }] }]), /evidence\[0\].path/);
    assert.match(checkRunFindings("{nope\n").errors.join(), /line 1: invalid JSON/);
  });

  test("a finding's unknown keys are tolerated", () => {
    assert.deepEqual(checkRunFindings(jsonl([{ ...finding(), cwe: "CWE-639", later_key: { any: 1 } }])).errors, []);
  });

  test("coverage and notes", () => {
    const cov = { lanes: [{ lane: "reports-api", entry_points: [{ node: "reports-api", kinds: { "access-control": "examined", money: "n/a" }, notes: "" }] }] };
    assert.match(checkCoverage(text(cov)).errors.join(), /notes/);
    cov.lanes[0].entry_points[0].notes = "money: no payments here";
    assert.deepEqual(checkCoverage(text(cov)).errors, []);
    cov.lanes[0].entry_points[0].kinds.money = "skipped";
    assert.match(checkCoverage(text(cov)).errors.join(), /kinds.money/);
    const note = { lane: "reports-api", note: "Any member may delete a shared report", path: "lib/reports.ts", line: 120, owner_decision: true };
    assert.deepEqual(checkNotes(jsonl([note])).errors, []);
    assert.match(checkNotes(jsonl([{ ...note, owner_decision: "yes" }])).errors.join(), /owner_decision/);
  });
});

describe("checking the kept list and triage", () => {
  test("findings.json from a newer format is refused", () => {
    assert.match(checkKept(text({ ...emptyKept(), version: 3 })).errors.join(), /newer version/);
    assert.deepEqual(checkKept(text(emptyKept())).errors, []);
  });

  test("triage.json: one decision per finding; filed names a log; accepted and not-a-problem give a reason", () => {
    const d = { repo: REPO, fingerprint: "access-control:lib/reports.ts#loadReports", decision: "filed", log: "LOG-12", by: "Sam", at: "2026-12-02T09:00:00Z" };
    assert.deepEqual(checkTriage(text({ version: 1, decisions: [d] })).errors, []);
    assert.match(checkTriage(text({ version: 1, decisions: [{ ...d, log: undefined }] })).errors.join(), /log/);
    assert.match(checkTriage(text({ version: 1, decisions: [{ ...d, decision: "accepted" }] })).errors.join(), /reason/);
    assert.match(checkTriage(text({ version: 1, decisions: [d, d] })).errors.join(), /has a decision already/);
    assert.match(checkTriage(text({ version: 2, decisions: [] })).errors.join(), /newer version/);
  });
});

describe("merging", () => {
  const A = "access-control:lib/reports.ts#loadReports";
  const B = "access-control:lib/teams.ts#listMembers";

  test("a fingerprint not seen before is added, with the run as its first and last sighting", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const m = mergeRun(emptyKept(), r1, [finding()]);
    assert.deepEqual(m.counts, { added: 1, again: 0, not_seen: 0 });
    const e = entry(m.kept, A);
    assert.equal(e.first_seen, r1.ended_at);
    assert.equal(e.last_seen, r1.ended_at);
    assert.equal(e.last_run, r1.id);
    assert.deepEqual(e.runs, [r1.id]);
    assert.equal(e.seen, true);
    assert.equal(e.state, "confirmed");
    assert.equal(e.severity, "high");
    assert.equal(e.finding_run, r1.id);
    assert.deepEqual(e.sources, [{ source: "logbook-audit", state: "confirmed", severity: "high", first_seen: r1.ended_at, last_seen: r1.ended_at, last_run: r1.id, seen: true, not_seen_in: null }]);
    assert.deepEqual(m.kept.runs.map((r) => r.id), [r1.id]);
  });

  test("one seen before keeps the earliest first_seen and gains the run; the newest verdict speaks for it", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const r2 = run({ at: "2026-12-08T10:00:00Z" });
    const kept = mergeAll([
      [r1, [finding()]],
      [r2, [finding(undefined, { severity: "medium", title: "Narrower than first thought" })]],
    ]);
    const e = entry(kept, A);
    assert.equal(e.first_seen, r1.ended_at);
    assert.equal(e.last_seen, r2.ended_at);
    assert.deepEqual(e.runs, [r1.id, r2.id]);
    assert.equal(e.severity, "medium");
    assert.equal(e.title, "Narrower than first thought");
    assert.equal(e.finding.severity, "medium");
  });

  test("a full run of the same source that no longer reports it marks it not seen, never removes it", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const r2 = run({ at: "2026-12-08T10:00:00Z" });
    const k1 = mergeAll([[r1, [finding(), finding("lib/teams.ts#listMembers")]]]);
    const m = mergeRun(k1, r2, [finding()]);
    assert.deepEqual(m.counts, { added: 0, again: 1, not_seen: 1 });
    const b = entry(m.kept, B);
    assert.ok(b, "kept, not removed");
    assert.equal(b.seen, false);
    assert.equal(b.sources[0].not_seen_in, r2.id);
    assert.equal(b.last_seen, r1.ended_at);
    assert.equal(entry(m.kept, A).seen, true);
    assert.equal(m.kept.findings.length, 2);
  });

  test("a full run that finds nothing marks everything of its source and repo not seen", () => {
    const kept = mergeAll([
      [run({ at: "2026-12-01T10:00:00Z" }), [finding()]],
      [run({ at: "2026-12-08T10:00:00Z" }), []],
    ]);
    assert.equal(entry(kept, A).seen, false);
  });

  test("a partial run, another source's full run, or a full run of another repo marks nothing not seen", () => {
    const base = [[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]];
    for (const later of [
      run({ at: "2026-12-08T10:00:00Z", full: false }),
      run({ at: "2026-12-08T10:00:00Z", source: "example-scanner" }),
      run({ at: "2026-12-08T10:00:00Z", repo: OTHER_REPO }),
    ]) {
      const kept = mergeAll([...base, [later, []]]);
      assert.equal(entry(kept, A).seen, true, `${later.source} ${later.repo} full=${later.scope.full}`);
    }
  });

  test("it is seen while any source still reports it", () => {
    const kept = mergeAll([
      [run({ at: "2026-12-01T10:00:00Z" }), [finding()]],
      [run({ at: "2026-12-02T10:00:00Z", source: "example-scanner" }), [finding(undefined, { state: "suspected" })]],
      [run({ at: "2026-12-08T10:00:00Z" }), []],
    ]);
    const e = entry(kept, A);
    assert.equal(e.seen, true);
    assert.deepEqual(e.sources.map((s) => [s.source, s.seen]), [["example-scanner", true], ["logbook-audit", false]]);
  });

  test("reported again after a gap, it is seen again", () => {
    const kept = mergeAll([
      [run({ at: "2026-12-01T10:00:00Z" }), [finding()]],
      [run({ at: "2026-12-08T10:00:00Z" }), []],
      [run({ at: "2026-12-15T10:00:00Z" }), [finding()]],
    ]);
    const e = entry(kept, A);
    assert.equal(e.seen, true);
    assert.equal(e.sources[0].not_seen_in, null);
    assert.equal(e.first_seen, "2026-12-01T10:00:00Z");
  });

  test("the same fingerprint in two repos is two findings", () => {
    const kept = mergeAll([
      [run({ at: "2026-12-01T10:00:00Z" }), [finding()]],
      [run({ at: "2026-12-01T11:00:00Z", repo: OTHER_REPO }), [finding()]],
    ]);
    assert.equal(kept.findings.length, 2);
    assert.deepEqual(kept.findings.map((e) => e.repo), [OTHER_REPO, REPO]);
  });

  test("merging the same run twice changes nothing", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding()]]]);
    const twice = mergeRun(once, r1, [finding()]);
    assert.equal(twice.changed, false);
    assert.equal(serializeKept(twice.kept), serializeKept(once));
  });

  test("the same run id with a different run.json is refused", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding()]]]);
    assert.match(mergeRun(once, { ...r1, ended_at: "2026-12-01T11:00:00Z" }, [finding()]).error, /merged before with a different run.json/);
  });

  test("the result does not depend on the order runs are merged in", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const r2 = run({ at: "2026-12-08T10:00:00Z" });
    const r3 = run({ at: "2026-12-10T10:00:00Z", source: "example-scanner", full: false });
    const steps = [
      [r1, [finding(), finding("lib/teams.ts#listMembers")]],
      [r2, [finding(undefined, { severity: "medium" })]],
      [r3, [finding("lib/teams.ts#listMembers", { state: "suspected", severity: null })]],
    ];
    const forward = serializeKept(mergeAll(steps));
    assert.equal(serializeKept(mergeAll([steps[2], steps[1], steps[0]])), forward);
    assert.equal(serializeKept(mergeAll([steps[1], steps[0], steps[2]])), forward);
    const b = entry(mergeAll(steps), B);
    assert.equal(b.seen, true, "example-scanner still reports it");
    assert.equal(b.state, "confirmed", "a bare suspected report does not override the audit's verdict");
  });

  test("unknown keys in the kept list survive a merge", () => {
    const kept = { ...mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]]), later_key: "kept" };
    const m = mergeRun(kept, run({ at: "2026-12-02T10:00:00Z" }), [finding()]);
    assert.equal(m.kept.later_key, "kept");
  });
});

describe("times are instants", () => {
  const A = "access-control:lib/reports.ts#loadReports";

  test("a run ending at .900 of a second is after one ending on the whole second", () => {
    const later = run({ at: "2026-12-01T10:00:00.900Z" });
    const earlier = run({ at: "2026-12-01T10:00:00Z" });
    const kept = mergeAll([
      [later, [finding()]],
      [earlier, []],
    ]);
    assert.equal(entry(kept, A).seen, true, "the empty full run ended first");
    assert.deepEqual(kept.runs.map((r) => r.id), [earlier.id, later.id]);
  });

  test("two runs in one second: the milliseconds say which is newer, never the ids, in either merge order", () => {
    // Ids carry the second the run was made and a random suffix: here the newer run's id sorts first.
    const audit = { ...run({ id: "20261201T100000Z-logbook-audit-ffff", at: "2026-12-01T10:00:00.020Z" }), started_at: "2026-12-01T10:00:00.005Z" };
    const closer = { ...run({ id: "20261201T100000Z-logbook-audit-0001", full: false, at: "2026-12-01T10:00:00.040Z" }), started_at: "2026-12-01T10:00:00.030Z" };
    const steps = [
      [audit, [finding(undefined, { state: "confirmed", severity: "low" })]],
      [closer, [finding(undefined, { state: "refuted", severity: null })]],
    ];
    for (const order of [steps, [steps[1], steps[0]]]) {
      const kept = mergeAll(order);
      const e = entry(kept, A);
      assert.equal(e.state, "refuted", "the closer look ended last");
      assert.equal(e.finding_run, closer.id);
      assert.equal(e.last_run, closer.id);
      assert.deepEqual(kept.runs.map((r) => r.id), [audit.id, closer.id]);
    }
  });

  test("a run that starts on the whole second and ends .5 later is valid", () => {
    const r = { ...run({ id: "r1" }), started_at: "2026-12-01T10:00:00Z", ended_at: "2026-12-01T10:00:00.500Z" };
    assert.deepEqual(checkRun(text(r), { folder: "r1" }).errors, []);
  });

  test("impossible calendar dates and clock times are refused", () => {
    for (const t of ["2026-13-01T10:00:00Z", "2026-02-30T10:00:00Z", "2026-12-01T24:00:00Z", "2026-12-01T10:60:00Z", "2026-12-01T10:00:61Z", "2025-02-29T10:00:00Z"]) {
      const r = { ...run({ id: "r1" }), started_at: t, ended_at: t };
      assert.match(checkRun(text(r), { folder: "r1" }).errors.join(), /UTC time/, t);
    }
    const leap = { ...run({ id: "r1" }), started_at: "2028-02-29T10:00:00Z", ended_at: "2028-02-29T10:00:00Z" };
    assert.deepEqual(checkRun(text(leap), { folder: "r1" }).errors, []);
  });

  test("the kept list and triage refuse an impossible time too", () => {
    const kept = mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]]);
    kept.runs[0].ended_at = "2026-02-30T10:00:00Z";
    assert.match(checkKept(text(kept)).errors.join(), /runs\[0\]/);
    const d = { repo: REPO, fingerprint: A, decision: "open", by: "Sam", at: "2026-02-30T10:00:00Z" };
    assert.match(checkTriage(text({ version: 1, decisions: [d] })).errors.join(), /at/);
  });
});

describe("duplicates are refused, not dropped", () => {
  test("two findings with the same id in one run", () => {
    const one = finding();
    const two = { ...finding("lib/teams.ts#listMembers"), id: one.id };
    assert.match(checkRunFindings(jsonl([one, two])).errors.join(), /line 2: id reports-api\/loadreports is already on line 1/);
  });

  test("a kept run without its two digests is refused", () => {
    const kept = mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]]);
    delete kept.runs[0].findings_sha256;
    assert.match(checkKept(text(kept)).errors.join(), /runs\[0\].*sha256/);
  });

  test("two kept entries with the same repo and fingerprint, named in the message", () => {
    const kept = mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]]);
    kept.findings.push(structuredClone(kept.findings[0]));
    assert.match(checkKept(text(kept)).errors.join(), /findings\[1\]: .*example-org\/reports-app access-control:lib\/reports.ts#loadReports is also findings\[0\]/);
  });
});

describe("a run id is used once", () => {
  test("the same id with any other run.json, a note included, is refused", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding()]]]);
    assert.match(mergeRun(once, { ...r1, scope: { full: true, note: "now with a note" } }, [finding()]).error, /different run.json/);
    assert.match(mergeRun(once, { ...r1, a_later_key: 1 }, [finding()]).error, /different run.json/);
  });

  test("the same id with other findings is refused", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding()]]]);
    assert.match(mergeRun(once, r1, [finding(undefined, { title: "Reworded" })]).error, /different findings/);
  });
});

describe("kinds are an open set", () => {
  test("`other` is a known kind", () => {
    const f = finding("lib/misc.ts#helper", { kind: "other" });
    const r = checkRunFindings(jsonl([f]));
    assert.deepEqual([r.errors, r.warnings], [[], []]);
  });

  test("a kind this version does not know is a warning, kept as it is, and merges", () => {
    const f = finding("lib/ai.ts#callModel", { kind: "a-later-kind" });
    const r = checkRunFindings(jsonl([f]));
    assert.deepEqual(r.errors, []);
    assert.match(r.warnings.join(), /line 1 kind: "a-later-kind" is not a kind this version knows; kept as it is/);
    const kept = mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), r.findings]]);
    assert.equal(kept.findings[0].kind, "a-later-kind");
    const k = checkKept(text(kept));
    assert.deepEqual(k.errors, []);
    assert.match(k.warnings.join(), /a-later-kind/);
  });

  test("a kind that is not kind-shaped is still refused", () => {
    assert.match(checkRunFindings(jsonl([{ ...finding(), kind: "Access Control" }])).errors.join(), /kind/);
  });

  test("coverage with a kind this version does not know is a warning", () => {
    const cov = { lanes: [{ lane: "x", entry_points: [{ node: "x", kinds: { "a-later-kind": "examined" } }] }] };
    const r = checkCoverage(text(cov));
    assert.deepEqual(r.errors, []);
    assert.match(r.warnings.join(), /a-later-kind/);
  });
});

describe("a bare suspected report never overrides a verdict", () => {
  const A = "access-control:lib/reports.ts#loadReports";
  const audit = run({ at: "2026-12-01T10:00:00Z" });
  const scanner = run({ at: "2026-12-05T10:00:00Z", source: "example-scanner" });
  const steps = [
    [audit, [finding()]],
    [scanner, [finding(undefined, { state: "suspected", severity: null, title: "Possible IDOR" })]],
  ];

  test("confirmed at high by the audit, then suspected by another source: still confirmed and high, with two sources", () => {
    for (const order of [steps, [steps[1], steps[0]]]) {
      const e = entry(mergeAll(order), A);
      assert.equal(e.state, "confirmed");
      assert.equal(e.severity, "high");
      assert.equal(e.finding_run, audit.id);
      assert.equal(e.finding.state, "confirmed");
      assert.equal(e.last_run, scanner.id, "last_run is still the newest report");
      assert.deepEqual(e.sources.map((s) => [s.source, s.state, s.severity]), [["example-scanner", "suspected", null], ["logbook-audit", "confirmed", "high"]]);
    }
  });

  test("a newer verdict does override an older one", () => {
    const later = run({ at: "2026-12-08T10:00:00Z" });
    const e = entry(mergeAll([...steps, [later, [finding(undefined, { state: "refuted", severity: null })]]]), A);
    assert.equal(e.state, "refuted");
    assert.equal(e.severity, null);
    assert.equal(e.finding_run, later.id);
  });

  test("with no verdict from any source, it is suspected, from the newest report", () => {
    const s1 = run({ at: "2026-12-01T10:00:00Z", source: "example-scanner" });
    const s2 = run({ at: "2026-12-02T10:00:00Z", source: "example-scanner" });
    const e = entry(mergeAll([
      [s1, [finding(undefined, { state: "suspected", severity: "low" })]],
      [s2, [finding(undefined, { state: "suspected", severity: "medium" })]],
    ]), A);
    assert.equal(e.state, "suspected");
    assert.equal(e.severity, "medium");
    assert.equal(e.finding_run, s2.id);
  });
});

describe("round 2: digests of a canonical form", () => {
  const reverse = (o) => Object.fromEntries(Object.entries(o).reverse());

  test("canonical JSON: keys sorted at every level, arrays in order, no whitespace", () => {
    assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "é" } }), '{"a":{"c":"é","d":[3,{"y":2,"z":1}]},"b":1}');
    assert.equal(canonicalJson([2, 1]), "[2,1]");
    assert.equal(canonicalJson({ B: 1, a: 2, "": 3 }), '{"":3,"B":1,"a":2}');
  });

  test("the same run.json with its keys in another order, at the top and inside scope, is already merged", () => {
    const r1 = { ...run({ at: "2026-12-01T10:00:00Z" }), scope: { full: false, paths: ["lib/reports.ts"], note: "a note" } };
    const once = mergeAll([[r1, [finding()]]]);
    const again = mergeRun(once, reverse({ ...r1, scope: reverse(r1.scope) }), [finding()]);
    assert.equal(again.error, undefined);
    assert.equal(again.changed, false);
  });

  test("the same findings with keys in another order inside a finding are already merged", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding()]]]);
    const shuffled = reverse({ ...finding(), evidence: finding().evidence.map(reverse) });
    const again = mergeRun(once, r1, [shuffled]);
    assert.equal(again.error, undefined);
    assert.equal(again.changed, false);
  });

  test("a changed value is still refused, and so is a reordered list", () => {
    const r1 = run({ at: "2026-12-01T10:00:00Z" });
    const once = mergeAll([[r1, [finding(), finding("lib/teams.ts#listMembers")]]]);
    assert.match(mergeRun(once, { ...r1, commit: "9f8e7d6" }, [finding(), finding("lib/teams.ts#listMembers")]).error, /different run.json/);
    assert.match(mergeRun(once, r1, [finding("lib/teams.ts#listMembers"), finding()]).error, /different findings/);
  });

  test("a kept run without its digests is refused with one clear error, nothing knocked on", () => {
    const kept = mergeAll([[run({ at: "2026-12-01T10:00:00Z" }), [finding()]]]);
    delete kept.runs[0].run_sha256;
    const errors = checkKept(text(kept)).errors;
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0], /runs\[0\]: must carry run_sha256 and findings_sha256, required in version 1/);
  });
});

describe("recording a decision (decide)", () => {
  const A = "access-control:lib/reports.ts#loadReports";
  const B = "access-control:lib/teams.ts#listMembers";
  const filed = { repo: REPO, fingerprint: A, decision: "filed", log: "LOG-12", by: "Sam Rivera", at: "2026-12-19T11:02:00Z" };

  test("a decision is checked by triage.json's own rules", () => {
    assert.deepEqual(checkDecision(filed), []);
    assert.match(checkDecision({ ...filed, log: undefined }).join(), /log/);
    assert.match(checkDecision({ ...filed, log: "twelve" }).join(), /log/);
    assert.match(checkDecision({ ...filed, decision: "accepted", log: undefined }).join(), /reason/);
    assert.match(checkDecision({ ...filed, decision: "not-a-problem", log: undefined, reason: " " }).join(), /reason/);
    assert.match(checkDecision({ ...filed, decision: "fixed" }).join(), /decision/);
    assert.match(checkDecision({ ...filed, fingerprint: "lib/reports.ts:31" }).join(), /fingerprint/);
    assert.match(checkDecision({ ...filed, by: "" }).join(), /by/);
    assert.match(checkDecision({ ...filed, at: "2026-12-19 11:02" }).join(), /at/);
    assert.match(checkDecision({ ...filed, decision: "open", log: "LOG-12" }).join(), /log.*only with filed/);
    assert.deepEqual(checkDecision({ ...filed, decision: "open", log: undefined }), []);
  });

  test("the first decision makes the file; a later one for the same finding replaces it whole", () => {
    const one = applyDecision(emptyTriage(), filed);
    assert.equal(one.changed, true);
    assert.equal(one.previous, null);
    assert.deepEqual(one.triage, { version: 1, decisions: [filed] });
    const accepted = { repo: REPO, fingerprint: A, decision: "accepted", reason: "Internal tool only", by: "Ana", at: "2026-12-20T08:00:00Z" };
    const two = applyDecision(one.triage, accepted);
    assert.equal(two.changed, true);
    assert.deepEqual(two.previous, filed);
    assert.deepEqual(two.triage.decisions, [accepted]);
    assert.equal(two.triage.decisions[0].log, undefined);
  });

  test("the same decision again changes nothing and keeps the first time", () => {
    const one = applyDecision(emptyTriage(), filed).triage;
    const again = applyDecision(one, { ...filed, at: "2026-12-21T00:00:00Z" });
    assert.equal(again.changed, false);
    assert.deepEqual(again.triage, one);
    assert.equal(applyDecision(one, { ...filed, log: "LOG-13" }).changed, true);
    assert.equal(applyDecision(one, { ...filed, by: "Ana" }).changed, true);
  });

  test("other findings, other repos, unknown top-level keys and the input are left as they were", () => {
    const other = { repo: OTHER_REPO, fingerprint: A, decision: "accepted", reason: "Sandbox only", by: "Ana", at: "2026-12-18T08:00:00Z", note: "kept" };
    const start = { version: 1, viewer: { sort: "severity" }, decisions: [other] };
    const frozen = structuredClone(start);
    const r = applyDecision(start, { ...filed, fingerprint: B });
    assert.deepEqual(start, frozen);
    assert.deepEqual(r.triage.viewer, { sort: "severity" });
    assert.deepEqual(r.triage.decisions.map((d) => [d.repo, d.fingerprint]), [
      [OTHER_REPO, A],
      [REPO, B],
    ]);
    assert.deepEqual(r.triage.decisions[0], other);
  });

  test("written sorted by repo, then fingerprint, in the JSON layout the store uses", () => {
    let t = emptyTriage();
    for (const fp of [B, A]) t = applyDecision(t, { ...filed, fingerprint: fp }).triage;
    assert.deepEqual(t.decisions.map((d) => d.fingerprint), [A, B]);
    assert.equal(serializeTriage(t), JSON.stringify(t, null, 2) + "\n");
    assert.deepEqual(checkTriage(serializeTriage(t)).errors, []);
  });
});
