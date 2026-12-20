// The ledger's pure steps, on the invented reports app: no disk. Each step is
// driven with the files a worker would write, as text, and the ledger it
// returns is checked against its seal and shape every time.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DOOR_KINDS,
  FULL_SIGNS,
  NEVER_NA,
  Refusal,
  acceptBatch,
  acceptLane,
  checkLedger,
  compareScope,
  countCoverage,
  drawBatches,
  endRun,
  giveUpBatch,
  giveUpLane,
  invariants,
  isFull,
  markJoined,
  mergedOf,
  naReason,
  outputsOf,
  phase,
  reopenBatch,
  reopenLane,
  scopeOf,
  sealOf,
  serializeLedger,
  startAudit,
  startCloser,
} from "../security-ledger.mjs";
import { checkCoverage, checkNotes, checkRun, checkRunFindings, digestOf } from "../../../_shared/scripts/security-rules.mjs";
import { COMMIT, DOOR_LANES, ENTRY_POINTS, REPO, allKinds, jsonl, laneCoverage, repoLaneCoverage, scopeEntryPoints, slotFiles, suspected, verdict } from "./security-fixtures.mjs";

const A = "lib/reports.ts#loadReports";
const B = "lib/tools/export.ts#exportReport";
const C = "app/api/cron/export/route.ts#GET";
const RUN = "20261219T094000Z-logbook-audit-0a1b";
const T0 = "2026-12-19T09:40:00Z";
const T1 = "2026-12-19T10:15:00Z";
const SAME_MAP = { readable: true, added: [], removed: [], changed: [] };

const lanesArg = (lanes = DOOR_LANES) => Object.entries(lanes).map(([id, entry_points]) => ({ id, entry_points }));
const start = (over = {}) => startAudit({ run: RUN, root: "/work/reports-app", repo: REPO, commit: COMMIT, depth: "standard", lanes: lanesArg(), scope: scopeOf(scopeEntryPoints()), startedAt: T0, ...over }).ledger;
const valid = (l) => {
  assert.deepEqual(checkLedger(JSON.parse(serializeLedger(l))).errors, []);
  return l;
};
const refused = (fn, re) => {
  let err;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof Refusal, `expected a refusal, got ${err}`);
  if (re) assert.match(err.message, re);
  assert.ok(typeof err.next === "string" && err.next.length > 0, "every refusal names the next step");
  return err;
};

/** What each lane's finder writes when it reads everything it owns. */
function goodFiles(lane) {
  if (lane === "session-routes")
    return slotFiles({ lane, findings: [suspected(A, { lane }), suspected(C, { lane, kind: "webhooks-and-outbound", id: "export-job/no-secret" })], marks: Object.fromEntries(DOOR_LANES[lane].map((e) => [e, allKinds()])), notes: ["Any member may delete a shared report"] });
  if (lane === "agent-tools")
    return slotFiles({ lane, findings: [suspected(A, { lane, id: "tool-list/team-id", path: "lib/tools/list.ts", line: 12 }), suspected(B, { lane, id: "tool-export/any-report" })], marks: Object.fromEntries(DOOR_LANES[lane].map((e) => [e, allKinds()])) });
  return { findings: "", coverage: JSON.stringify(repoLaneCoverage(lane)), notes: null };
}

/** A standard run with every lane accepted. */
function settled() {
  let l = start();
  for (const lane of l.lanes) l = valid(acceptLane(l, lane.id, goodFiles(lane.id)).ledger);
  return l;
}

/** A standard run read to the end: every lane and batch accepted. */
function ready() {
  let l = valid(drawBatches(settled()).ledger);
  const ids = mergedOf(l).merged.map((f) => f.id);
  const states = ["confirmed", "unclear", "refuted"];
  l = valid(acceptBatch(l, "batch-1", jsonl(ids.map((id, i) => verdict(id, states[i % 3])))).ledger);
  return l;
}

describe("start: the run's structure, drawn by the script", () => {
  test("a standard run: the door lanes named, every door kind, and the two whole-repo lanes added", () => {
    const l = valid(start());
    assert.deepEqual(l.lanes.map((x) => [x.id, x.state, x.slot]), [
      ["session-routes", "pending", "session-routes.1"],
      ["agent-tools", "pending", "agent-tools.2"],
      ["secrets-and-config", "pending", "secrets-and-config.3"],
      ["dependencies", "pending", "dependencies.4"],
    ]);
    assert.equal(l.lanes[0].kinds.length, 7);
    assert.deepEqual(l.lanes[3], { id: "dependencies", entry_points: ["*"], kinds: ["dependencies"], state: "pending", slot: "dependencies.4", attempts: 1, reason: null, claims: null });
    assert.equal(phase(l), "FINDING");
  });

  test("refuses an entry point left out, one not in the scope, one in two lanes, a reserved or badly formed name", () => {
    refused(() => start({ lanes: lanesArg({ a: ["reports-api"] }) }), /not in one: export-job/);
    refused(() => start({ lanes: lanesArg({ ...DOOR_LANES, b: ["billing-page"] }) }), /billing-page is not an entry point/);
    refused(() => start({ lanes: lanesArg({ ...DOOR_LANES, b: ["reports-api"] }) }), /already in lane/);
    refused(() => start({ lanes: lanesArg({ dependencies: ENTRY_POINTS }) }), /script's own/);
    refused(() => start({ lanes: lanesArg({ "closer-look": ENTRY_POINTS }) }), /script's own/);
    refused(() => start({ lanes: lanesArg({ "Session Routes": ENTRY_POINTS }) }), /kebab-case/);
    refused(() => start({ depth: "deep" }), /quick or standard/);
  });

  test("quick: access control only, no whole-repo lanes; narrowed: only what is named", () => {
    const q = valid(start({ depth: "quick", lanes: lanesArg({ doors: ["reports-api"] }) }));
    assert.deepEqual(q.lanes.map((x) => [x.id, x.kinds]), [["doors", ["access-control"]]]);
    const one = valid(start({ narrow: "the reports door", lanes: lanesArg({ reports: ["reports-api"] }) }));
    assert.deepEqual(one.lanes.map((x) => x.id), ["reports"]);
    const kind = valid(start({ narrow: "untrusted input and dependencies", kinds: ["untrusted-input", "dependencies"], lanes: lanesArg({ reports: ["reports-api"] }) }));
    assert.deepEqual(kind.lanes.map((x) => [x.id, x.kinds]), [["reports", ["untrusted-input"]], ["dependencies", ["dependencies"]]]);
    const repoOnly = valid(start({ narrow: "secrets only", kinds: ["secrets-and-config"], lanes: [] }));
    assert.deepEqual(repoOnly.lanes.map((x) => x.id), ["secrets-and-config"]);
    refused(() => start({ kinds: ["money"] }), /--narrow/);
    refused(() => start({ narrow: "x", kinds: ["secrets-and-config"] }), /name no door lane/);
    refused(() => start({ depth: "quick", narrow: "x", kinds: ["money"], lanes: lanesArg({ a: ["reports-api"] }) }), /kinds of the quick depth/);
  });

  test("the seal shows any edit: one changed character makes the ledger unreadable", () => {
    const l = start();
    const edited = JSON.parse(serializeLedger(l));
    edited.lanes[1].entry_points.push("reports-api");
    assert.match(checkLedger(edited).errors[0], /seal does not match/);
    const moved = JSON.parse(serializeLedger(l));
    moved.lanes[0].entry_points = moved.lanes[0].entry_points.filter((e) => e !== "reports-api");
    moved.lanes[1].entry_points.push("reports-api");
    assert.match(checkLedger(moved).errors[0], /seal does not match/, "moving an entry point between lanes needs a ledger edit, and is refused");
    assert.match(checkLedger({ ...JSON.parse(serializeLedger(l)), extra: 1 }).errors.join(), /extra: not a key here/);
  });
});

describe("accept --lane: a finder's claims, read once and copied in", () => {
  test("only the lane's own pairs count; marks for another lane's entry points are left out and listed", () => {
    let l = start();
    const files = goodFiles("agent-tools");
    const cov = laneCoverage("agent-tools", Object.fromEntries(ENTRY_POINTS.map((e) => [e, allKinds()])));
    l = valid(acceptLane(l, "agent-tools", { ...files, coverage: JSON.stringify(cov) }).ledger);
    const lane = l.lanes.find((x) => x.id === "agent-tools");
    assert.equal(lane.state, "accepted");
    assert.deepEqual(lane.claims.coverage.map((e) => e.node), ["tool-export", "tool-list"]);
    assert.equal(lane.claims.marks_ignored.length, 4 * 7);
    assert.ok(lane.claims.marks_ignored.includes("agent-tools: reports-api access-control"));
    assert.equal(lane.claims.findings[0].state, "suspected");
    assert.deepEqual(lane.claims.findings[0].lanes, ["agent-tools"]);
  });

  test("a grade or a verdict from a finder is dropped; notes are stamped with the lane", () => {
    let l = start();
    const f = { ...suspected(A), severity: "critical", confidence: "high", reason: "x", lanes: ["agent-tools", "session-routes"] };
    l = acceptLane(l, "session-routes", { ...goodFiles("session-routes"), findings: jsonl([f]), notes: jsonl([{ lane: "other", note: "n", owner_decision: true }]) }).ledger;
    const lane = l.lanes[0];
    assert.equal(lane.claims.findings[0].severity, undefined);
    assert.equal(lane.claims.findings[0].reason, undefined);
    assert.deepEqual(lane.claims.findings[0].lanes, ["session-routes"]);
    assert.equal(lane.claims.notes[0].lane, "session-routes");
  });

  test("refuses missing or broken files, a finding with no sink, coverage under another lane's name; nothing changes", () => {
    const l = start();
    const good = goodFiles("session-routes");
    refused(() => acceptLane(l, "session-routes", { ...good, findings: null }), /no findings.jsonl/);
    refused(() => acceptLane(l, "session-routes", { ...good, coverage: null }), /no coverage.json/);
    refused(() => acceptLane(l, "session-routes", { ...good, findings: good.findings + '{"id": "half' }), /invalid JSON/);
    const noSink = { ...suspected(A) };
    delete noSink.sink;
    const err = refused(() => acceptLane(l, "session-routes", { ...good, findings: jsonl([noSink]) }), /names its sink/);
    assert.match(err.next, /reopen --lane session-routes/);
    assert.match(err.next, /give-up --lane session-routes/);
    refused(() => acceptLane(l, "session-routes", { ...good, coverage: JSON.stringify(laneCoverage("agent-tools", {})) }), /this slot is lane session-routes's/);
    refused(() => acceptLane(l, "session-routes", { ...good, coverage: JSON.stringify({ lane: "session-routes", entry_points: [{ node: "reports-api", kinds: { "access-control": "read" } }] }) }), /must be one of/);
    refused(() => acceptLane(l, "session-routes", { ...good, notes: jsonl([{ note: "n" }]) }), /owner_decision/);
    refused(() => acceptLane(l, "nobody", good), /no lane nobody/);
  });

  test("accepting again changes nothing; a given-up lane is reopened, not accepted", () => {
    const l = acceptLane(start(), "session-routes", goodFiles("session-routes")).ledger;
    const again = acceptLane(l, "session-routes", { findings: null, coverage: null, notes: null });
    assert.equal(again.unchanged, true);
    assert.equal(serializeLedger(again.ledger), serializeLedger(l));
    const gone = giveUpLane(l, "session-routes", "ran out of time").ledger;
    assert.match(refused(() => acceptLane(gone, "session-routes", goodFiles("session-routes"))).next, /reopen --lane session-routes/);
  });
});

describe("batches: drawn from the merge worked out again", () => {
  test("two lanes reaching one sink are one finding, crediting both; each batch item is bound to the finding's digest", () => {
    const l = valid(drawBatches(settled()).ledger);
    const { merged, across } = mergedOf(l);
    assert.equal(merged.length, 3);
    assert.deepEqual(across, [{ fingerprint: `access-control:${A}`, lanes: ["agent-tools", "session-routes"] }]);
    assert.deepEqual(l.batches.map((b) => [b.id, b.findings.length, b.slot]), [["batch-1", 3, "batch-1.5"]]);
    for (const x of l.batches[0].findings) assert.equal(x.digest, digestOf(merged.find((f) => f.id === x.id)));
    assert.equal(phase(l), "READING");
  });

  test("zero findings: no batches, and the run is ready", () => {
    let l = start();
    for (const lane of l.lanes) l = acceptLane(l, lane.id, { ...goodFiles(lane.id), findings: "" }).ledger;
    l = valid(drawBatches(l).ledger);
    assert.deepEqual(l.batches, []);
    assert.equal(phase(l), "READY");
  });

  test("named batches hold every finding once, eight at most; quick has one; drawing again only rewrites the inputs", () => {
    const l = settled();
    const ids = mergedOf(l).merged.map((f) => f.id);
    refused(() => drawBatches(l, [{ id: "b1", items: [ids[0]] }]), /not in one/);
    refused(() => drawBatches(l, [{ id: "b1", items: [...ids, "nobody/x"] }]), /not merged/);
    refused(() => drawBatches(l, [{ id: "b1", items: ids }, { id: "b2", items: [ids[0]] }]), /in two batches/);
    const two = valid(drawBatches(l, [{ id: "b1", items: [ids[0]] }, { id: "b2", items: ids.slice(1) }]).ledger);
    const again = drawBatches(two);
    assert.equal(again.unchanged, true);
    assert.deepEqual(again.effects.inputs.map((x) => x.slot), ["b1.5", "b2.6"]);
    refused(() => drawBatches(two, [{ id: "b9", items: ids }]), /drawn already/);
    refused(() => drawBatches(start()), /not a step of a run in FINDING/);
  });
});

describe("accept --batch: verdicts bound to the text their reader was given", () => {
  test("one valid verdict per finding; only a confirmed one is graded; a verdict outside the batch is listed and left out", () => {
    const l = valid(drawBatches(settled()).ledger);
    const ids = mergedOf(l).merged.map((f) => f.id);
    const good = [verdict(ids[0], "confirmed"), verdict(ids[1], "refuted"), verdict(ids[2], "unclear")];
    refused(() => acceptBatch(l, "batch-1", jsonl(good.slice(0, 2))), /no verdict for/);
    refused(() => acceptBatch(l, "batch-1", jsonl([...good.slice(0, 2), { ...good[2], severity: "low" }])), /only a confirmed finding is graded; an unclear one has no severity/);
    refused(() => acceptBatch(l, "batch-1", jsonl([good[0], { ...good[1], severity: "low" }, good[2]])), /only a confirmed finding is graded; a refuted one has no severity/);
    refused(() => acceptBatch(l, "batch-1", jsonl([{ ...good[0], severity: undefined }, ...good.slice(1)])), /needs a severity/);
    refused(() => acceptBatch(l, "batch-1", jsonl([{ ...good[0], fingerprint: "access-control:lib/other.ts#x" }, ...good.slice(1)])), /not access-control:lib\/other.ts#x/);
    refused(() => acceptBatch(l, "batch-1", jsonl([...good, good[0]])), /a second verdict/);
    refused(() => acceptBatch(l, "batch-1", null), /missing/);
    const done = valid(acceptBatch(l, "batch-1", jsonl([...good, verdict("nobody/x", "refuted")])).ledger);
    assert.deepEqual(done.batches[0].verdicts_ignored, ["batch-1: nobody/x"]);
    assert.equal(phase(done), "READY");
  });
});

describe("ways back: a change to a section clears every section below it", () => {
  test("reopen --lane from READY or JOINED: a new slot, the batches and the join cleared, the outputs deleted", () => {
    let l = valid(markJoined(ready(), T1, SAME_MAP).ledger);
    const r = reopenLane(l, "agent-tools");
    l = valid(r.ledger);
    const lane = l.lanes.find((x) => x.id === "agent-tools");
    assert.deepEqual([lane.state, lane.slot, lane.attempts, lane.claims], ["pending", "agent-tools.6", 2, null]);
    assert.equal(l.batches, null);
    assert.equal(l.joined, null);
    assert.equal(r.effects.clearOutputs, true);
    assert.deepEqual(r.effects.rmSlots.sort(), ["agent-tools.2", "batch-1.5"]);
    assert.deepEqual(r.effects.mkSlots, ["agent-tools.6"]);
  });

  test("a finder's text rewritten after the verdicts: the lane must be reopened, which drops every verdict", () => {
    let l = ready();
    l = reopenLane(l, "agent-tools").ledger;
    const changed = goodFiles("agent-tools");
    const f = JSON.parse(changed.findings.split("\n")[1]);
    changed.findings = jsonl([suspected(A, { lane: "agent-tools", id: "tool-list/team-id", path: "lib/tools/list.ts", line: 12 }), { ...f, title: "A different claim the reader never saw" }]);
    l = valid(drawBatches(acceptLane(l, "agent-tools", changed).ledger).ledger);
    assert.equal(l.batches[0].state, "pending");
    refused(() => markJoined(l, T1, SAME_MAP), /not a step of a run in READING/);
  });

  test("--split: a partition of the lane's entry points into new lanes; refused otherwise", () => {
    const l = start();
    const split = valid(reopenLane(l, "session-routes", [{ id: "reports", entry_points: ["reports-api", "reports-page"] }, { id: "jobs", entry_points: ["export-job", "payments-webhook"] }]).ledger);
    assert.deepEqual(split.lanes.map((x) => x.id), ["reports", "jobs", "agent-tools", "secrets-and-config", "dependencies"]);
    refused(() => reopenLane(l, "session-routes", [{ id: "reports", entry_points: ["reports-api"] }, { id: "jobs", entry_points: ["export-job"] }]), /would be in no lane/);
    refused(() => reopenLane(l, "session-routes", [{ id: "reports", entry_points: ["reports-api", "tool-list"] }, { id: "jobs", entry_points: ["export-job", "payments-webhook", "reports-page"] }]), /not one of session-routes's/);
    refused(() => reopenLane(l, "session-routes", [{ id: "agent-tools", entry_points: ["reports-api", "reports-page"] }, { id: "jobs", entry_points: ["export-job", "payments-webhook"] }]), /taken/);
    refused(() => reopenLane(l, "dependencies", [{ id: "a", entry_points: ["*"] }, { id: "b", entry_points: ["*"] }]), /whole repo/);
    refused(() => reopenLane(l, "session-routes", [{ id: "only", entry_points: DOOR_LANES["session-routes"] }]), /at least two/);
  });

  test("give-up --lane from pending and from accepted; give-up and reopen --batch; each twice changes nothing more", () => {
    let l = giveUpLane(start(), "agent-tools", "the tools folder would not open").ledger;
    assert.equal(giveUpLane(l, "agent-tools", "again").unchanged, true);
    l = valid(giveUpLane(settled(), "agent-tools", "its finder failed twice").ledger);
    assert.equal(l.lanes.find((x) => x.id === "agent-tools").claims, null);
    let r = valid(drawBatches(settled()).ledger);
    r = valid(giveUpBatch(r, "batch-1", "the reader failed twice").ledger);
    assert.equal(phase(r), "READY");
    assert.equal(giveUpBatch(r, "batch-1", "again").unchanged, true);
    r = valid(reopenBatch(r, "batch-1").ledger);
    assert.equal(r.batches[0].slot, "batch-1.6");
    assert.equal(phase(r), "READING");
  });

  test("join --end from FINDING, SETTLED, READING and READY", () => {
    const states = {
      FINDING: start(),
      SETTLED: settled(),
      READING: drawBatches(settled()).ledger,
      READY: ready(),
    };
    for (const [name, l] of Object.entries(states)) {
      const r = endRun(l, "the person stopped the audit");
      if (name === "READY") {
        assert.equal(r.unchanged, true, "nothing pending: --end changes nothing");
        continue;
      }
      const e = valid(r.ledger);
      assert.equal(phase(e), "READY", name);
      assert.equal(e.ended, "the person stopped the audit");
      const j = valid(markJoined(e, T1, SAME_MAP).ledger);
      const out = outputsOf(j);
      assert.equal(out.counts.full, false, name);
      assert.ok(out.counts.missing_signs.includes("nothing-given-up"), name);
    }
  });
});

describe("join: the five files, from the ledger only", () => {
  test("a run read in full is full; the outputs pass the store's checks; a second join gives the same bytes", () => {
    const l = valid(markJoined(ready(), T1, SAME_MAP).ledger);
    const { files, counts } = outputsOf(l);
    assert.equal(counts.full, true, counts.missing_signs.join());
    assert.equal(counts.first_line, `Checked 6 of 6 entry points at ${COMMIT}, standard depth.`);
    assert.deepEqual(checkRun(files["run.json"], { folder: RUN }).errors, []);
    assert.deepEqual(checkRunFindings(files["findings.jsonl"]).errors, []);
    assert.deepEqual(checkCoverage(files["coverage.json"]).errors, []);
    assert.deepEqual(checkNotes(files["notes.jsonl"]).errors, []);
    assert.equal(markJoined(l, "2027-01-01T00:00:00Z", SAME_MAP).unchanged, true);
    assert.deepEqual(outputsOf(l).files, files);
  });

  test("a given-up lane: not full, its entry points not read, the summary names it", () => {
    let l = settled();
    l = giveUpLane(l, "agent-tools", "its finder failed twice").ledger;
    l = drawBatches(l).ledger;
    const ids = mergedOf(l).merged.map((f) => f.id);
    l = acceptBatch(l, "batch-1", jsonl(ids.map((id) => verdict(id, "refuted")))).ledger;
    const { files, counts } = outputsOf(markJoined(l, T1, SAME_MAP).ledger);
    assert.equal(counts.full, false);
    assert.deepEqual(counts.missing_signs, ["nothing-given-up", "every-entry-point-checked"]);
    assert.deepEqual(counts.not_checked, ["tool-export", "tool-list"]);
    assert.match(files["summary.md"], /^Given up \(1\): agent-tools, 2 entry points \(tool-export, tool-list\): its finder failed twice\.$/m);
    const cov = JSON.parse(files["coverage.json"]).lanes.find((x) => x.lane === "agent-tools");
    assert.deepEqual(cov.entry_points[0], { node: "tool-export", kinds: Object.fromEntries(cov.entry_points[0] && Object.keys(cov.entry_points[0].kinds).map((k) => [k, "not"])), notes: "lane given up: its finder failed twice" });
    assert.equal(Object.keys(cov.entry_points[0].kinds).length, 7);
  });

  test("a given-up batch: its findings stored as suspected, not challenged; not full", () => {
    let l = drawBatches(settled()).ledger;
    l = giveUpBatch(l, "batch-1", "the reader failed twice").ledger;
    const { files, counts } = outputsOf(markJoined(l, T1, SAME_MAP).ledger);
    const lines = files["findings.jsonl"].trim().split("\n").map((x) => JSON.parse(x));
    assert.ok(lines.every((f) => f.state === "suspected" && f.severity === undefined && f.reason === "not challenged: the reader failed twice"));
    assert.equal(counts.not_challenged, 3);
    assert.deepEqual(counts.missing_signs, ["nothing-given-up"]);
    assert.match(files["summary.md"], /Not challenged \(3\): .*\. These are suspicions, not findings\./);
  });

  test("the map: a reworded summary is still full; added, removed, changed paths or unreadable are not, and named", () => {
    const now = scopeEntryPoints();
    assert.deepEqual(compareScope(scopeOf(now), now.map((e) => ({ ...e, summary: "reworded" }))), SAME_MAP);
    const added = compareScope(scopeOf(now), [...now, { id: "billing-page", paths: ["app/billing/page.tsx"] }]);
    const changed = compareScope(scopeOf(now), now.map((e) => (e.id === "tool-list" ? { ...e, paths: ["lib/tools/list-v2.ts"] } : e)));
    for (const [map, line] of [
      [added, /added: billing-page/],
      [compareScope(scopeOf(now), now.slice(1)), /removed: export-job/],
      [changed, /paths changed: tool-list/],
      [compareScope(scopeOf(now), null), /could not be read again/],
    ]) {
      const { files, counts } = outputsOf(markJoined(ready(), T1, map).ledger);
      assert.deepEqual(counts.missing_signs, ["scope-matches-map"]);
      assert.match(files["summary.md"], line);
    }
  });

  test("a closer look: its own first lines, no entry point list, never full", () => {
    const finding = { ...suspected(A), state: "confirmed", severity: "high", confidence: "high", fingerprint: `access-control:${A}`, reason: "r" };
    let l = valid(startCloser({ run: RUN, repo: REPO, commit: COMMIT, fingerprint: finding.fingerprint, finding, startedAt: T0 }).ledger);
    assert.equal(phase(l), "SETTLED");
    l = valid(drawBatches(l).ledger);
    l = valid(acceptBatch(l, "batch-1", jsonl([verdict(finding.id, "confirmed", { severity: "medium" })])).ledger);
    const { files, counts } = outputsOf(markJoined(l, T1, null).ledger);
    const lines = files["summary.md"].split("\n");
    assert.equal(lines[0], `A closer look at ${finding.id} (${finding.fingerprint}) at ${COMMIT}: confirmed, medium.`);
    assert.equal(lines[1], "It re-read one finding and checked no entry point.");
    assert.doesNotMatch(files["summary.md"], /Not checked/);
    assert.deepEqual(JSON.parse(files["coverage.json"]), { lanes: [] });
    assert.equal(counts.full, false);
    assert.equal(JSON.parse(files["run.json"]).scope.note, `a closer look at ${finding.id}`);
  });

  test("join checks the batches against the merge worked out again (I5): a verdict never stands for other text", () => {
    const l = ready();
    const forged = JSON.parse(serializeLedger(l));
    forged.lanes[1].claims.findings[1].title = "Changed after the verdicts";
    assert.match(invariants(forged).join(), /do not hold exactly the findings/);
  });
});

describe("join's checks, one at a time: a ledger that breaks exactly one, resealed, is refused", () => {
  /** A copy of `l` changed by `edit` and sealed again, as an agent that recomputes the seal would leave it. */
  const forge = (l, edit) => {
    const v = JSON.parse(serializeLedger(l));
    edit(v);
    v.seal = sealOf(v);
    return v;
  };
  const refusedJoin = (l, re) => {
    assert.match(invariants(l).join("\n"), re, "invariants names it");
    refused(() => markJoined(l, T1, SAME_MAP));
  };
  const CHECKS = {
    "the structure (an entry point in two lanes)": [() => forge(ready(), (v) => v.lanes[1].entry_points.push("reports-api")), /reports-api is already in lane/],
    "every lane settled": [() => forge(ready(), (v) => Object.assign(v.lanes[0], { state: "pending", claims: null })), /lanes not settled: session-routes/],
    "batches drawn": [() => settled(), /no batches drawn/],
    "every batch settled": [() => drawBatches(settled()).ledger, /batches not settled: batch-1/],
    "the batches equal the merge worked out again": [() => forge(ready(), (v) => (v.batches[0].findings[0].digest = "0".repeat(64))), /do not hold exactly the findings/],
    "one verdict per finding": [() => forge(ready(), (v) => v.batches[0].verdicts.pop()), /not one verdict per finding/],
    "a valid verdict for each finding": [() => forge(ready(), (v) => (v.batches[0].verdicts[0].state = "maybe")), /no valid verdict for/],
    "a grade only, and always, on a confirmed finding": [
      () =>
        forge(ready(), (v) => {
          const c = v.batches[0].verdicts.find((x) => x.state === "confirmed");
          delete c.severity;
        }),
      /a grade only, and always, on a confirmed finding/,
    ],
    "the joined line is a finding the store takes": [() => forge(ready(), (v) => (v.batches[0].verdicts[1].checked = "not a list")), /batch batch-1 /],
  };
  test("one row per check", () => assert.equal(Object.keys(CHECKS).length, 9));
  for (const [what, [make, re]] of Object.entries(CHECKS))
    test(`${what}: join refuses`, () => {
      const l = make();
      refusedJoin(l, re);
      assert.deepEqual(invariants(ready()), [], "the unbroken run passes every check");
    });
});

describe("the rule for a full run", () => {
  test("partly is never read: a kind that may be n/a, marked partly, leaves its entry point only partly read", () => {
    const drawn = [{ id: "doors", entry_points: ["reports-api"], kinds: DOOR_KINDS }];
    const count = (kinds) => countCoverage(["reports-api"], [{ lane: "doors", entry_points: [{ node: "reports-api", kinds, notes: "money: no payment on this path." }] }], DOOR_KINDS, drawn);
    assert.deepEqual(count(Object.fromEntries(DOOR_KINDS.map((k) => [k, "examined"]))).checked, ["reports-api"], "every kind examined is checked");
    const mayBeNa = DOOR_KINDS.filter((k) => !NEVER_NA.includes(k));
    assert.ok(mayBeNa.length > 0);
    for (const k of mayBeNa) {
      const cov = count(Object.fromEntries(DOOR_KINDS.map((x) => [x, x === k ? "partly" : "examined"])));
      assert.deepEqual(cov.checked, [], `${k} partly`);
      assert.deepEqual(cov.partly, ["reports-api"], `${k} partly`);
      assert.deepEqual(cov.partlyWhat["reports-api"], [`${k} partly`]);
    }
  });

  test("isFull fails closed: with no evidence every sign is missing", () => {
    assert.deepEqual(isFull({}), { full: false, missing: FULL_SIGNS });
    assert.deepEqual(FULL_SIGNS, ["standard-depth", "not-narrowed", "scope-has-entry-points", "scope-matches-map", "nothing-given-up", "every-entry-point-checked", "whole-repo-kinds-examined"]);
  });

  test("naReason: the text after <kind>: up to the next kind's label", () => {
    assert.equal(naReason("money: no payment here. files-and-storage: no files.", "money"), "no payment here.");
    assert.equal(naReason("money: no payment here. files-and-storage: no files.", "files-and-storage"), "no files.");
    assert.equal(naReason("money files-and-storage", "money"), "");
    assert.equal(naReason("money: files-and-storage: none", "money"), "");
    assert.equal(naReason("MONEY: none", "money"), "");
    assert.equal(naReason("x-money: none", "money"), "");
    assert.equal(naReason(undefined, "money"), "");
  });
});
