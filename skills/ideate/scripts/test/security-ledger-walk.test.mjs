// A model-based walk over the ledger's pure steps. Each walk starts a run on
// the invented reports app and then takes random steps: simulated finders and
// second readers return good, partial, malformed or missing files, or marks
// for entry points they do not own; lanes and batches are reopened, split and
// given up; the run is ended early or joined. The test keeps its own model of
// the run and its own record of what each worker truly read, and after every
// step checks the ledger against both:
//
//   - the ledger is valid (seal, keys, structure) and in the model's phase,
//     with every worker in the model's state;
//   - every refusal names a next step;
//   - a join is full exactly when the record says every entry point and both
//     whole-repo kinds were read by their own lane and nothing was given up;
//   - the joined files pass the store's checks, and joining again gives the
//     same bytes.
//
// Seeded and deterministic: WALK_SEED=<n> replays one walk; a failure prints
// the seed and the steps.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DOOR_KINDS,
  NEVER_NA,
  REPO_KINDS,
  Refusal,
  acceptBatch,
  acceptLane,
  checkLedger,
  drawBatches,
  endRun,
  giveUpBatch,
  giveUpLane,
  markJoined,
  outputsOf,
  phase,
  readerInputs,
  reopenBatch,
  reopenLane,
  scopeOf,
  serializeLedger,
  startAudit,
} from "../security-ledger.mjs";
import { checkCoverage, checkNotes, checkRun, checkRunFindings } from "../../../_shared/scripts/security-rules.mjs";
import { COMMIT, DOOR_LANES, ENTRY_POINTS, REPO, jsonl, scopeEntryPoints, suspected, verdict } from "./security-fixtures.mjs";

const WALKS = 500;
const STEPS = 30;
const RUN_ID = "20261219T094000Z-logbook-audit-0a1b";
const T0 = "2026-12-19T09:40:00Z";
const T1 = "2026-12-19T10:40:00Z";
const SAME_MAP = { readable: true, added: [], removed: [], changed: [] };
const MOVED_MAP = { readable: true, added: [], removed: [], changed: ["reports-api"] };

/** mulberry32: a small seeded generator, so a walk replays exactly. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => next() < p;
  return { next, int, pick, chance };
}

/** Ten sinks a finder may report, so that lanes meet at some and the merge sometimes needs two batches. */
const SINKS = ["lib/reports.ts#loadReports", "lib/tools/export.ts#exportReport", "app/api/cron/export/route.ts#GET", "lib/tools/list.ts#listReports", "app/api/payments/route.ts#POST", "lib/session.ts#currentTeam", "lib/files.ts#signedUrl", "app/reports/page.tsx#ReportsPage", "lib/export.ts#toCsv", "lib/agents.ts#toolScope"];

/**
 * A finder's attempt at lane `lane`. Returns { files, truth, wellFormed }:
 * `truth` the set of "<entry point>\n<kind>" it really read (only its own
 * pairs, only an examined mark or an n/a with its reason), whatever it claims.
 */
function finderAttempt(r, lane, scopeIds, care) {
  const kind = r.chance(care) ? "good" : r.pick(["good", "good", "good", "partial", "na-always", "foreign", "foreign-only", "malformed", "missing", "no-sink"]);
  const truth = new Set();
  const whole = lane.entry_points.length === 1 && lane.entry_points[0] === "*";
  let coverage;
  if (whole) {
    const status = kind === "partial" ? r.pick(["partly", "not", "examined"]) : "examined";
    if (status === "examined" && kind !== "foreign-only") truth.add(`*\n${lane.id}`);
    coverage = { lane: lane.id, entry_points: kind === "foreign-only" ? [] : [{ node: "*", kinds: { [lane.id]: status } }] };
    if (kind === "foreign" || kind === "foreign-only") coverage.entry_points.push({ node: "*", kinds: { [REPO_KINDS.find((k) => k !== lane.id)]: "examined" } });
  } else {
    const eps = [];
    if (kind !== "foreign-only")
      for (const ep of lane.entry_points) {
        const kinds = {};
        const reasons = [];
        for (const k of lane.kinds) {
          // "na-always": every kind read, but access control or sign-in marked n/a, with a
          // reason: never read, because those two always apply.
          const m = kind === "partial" ? r.pick(["examined", "examined", "n/a", "n/a-bare", "partly", "not", "omit"]) : kind === "na-always" && k === NEVER_NA[ep.length % 2] ? "n/a" : k === "money" ? "n/a" : "examined";
          if (m === "omit") continue;
          if (m === "n/a") {
            kinds[k] = "n/a";
            reasons.push(`${k}: nothing of that kind on this path.`);
            if (!NEVER_NA.includes(k)) truth.add(`${ep}\n${k}`);
          } else if (m === "n/a-bare") kinds[k] = "n/a";
          else {
            kinds[k] = m;
            if (m === "examined") truth.add(`${ep}\n${k}`);
          }
        }
        eps.push(reasons.length ? { node: ep, kinds, notes: reasons.join(" ") } : { node: ep, kinds });
      }
    if (kind === "foreign" || kind === "foreign-only") {
      // Marks for entry points another lane owns: they must never count.
      for (const ep of scopeIds.filter((x) => !lane.entry_points.includes(x)).slice(0, 2)) eps.push({ node: ep, kinds: Object.fromEntries(DOOR_KINDS.map((k) => [k, "examined"])), notes: "money: none." });
    }
    coverage = { lane: lane.id, entry_points: eps };
  }
  const n = r.int(4);
  const findings = [];
  for (let i = 0; i < n; i++) {
    const sink = r.pick(SINKS);
    findings.push(suspected(sink, { lane: lane.id, id: `${lane.id}/f${i}`, kind: whole ? lane.id : r.pick(["access-control", "access-control", "untrusted-input"]) }));
  }
  let findingsText = jsonl(findings);
  let coverageText = JSON.stringify(coverage);
  let wellFormed = true;
  if (kind === "malformed") {
    wellFormed = false;
    if (r.chance(0.5)) findingsText += '{"id": "half-writ';
    else coverageText = coverageText.slice(0, Math.max(1, coverageText.length - 7));
  }
  if (kind === "no-sink") {
    wellFormed = false;
    const { sink, ...rest } = suspected(SINKS[0], { lane: lane.id, id: `${lane.id}/nosink` });
    findingsText += JSON.stringify(rest) + "\n";
  }
  const files = { findings: findingsText, coverage: coverageText, notes: r.chance(0.3) ? jsonl([{ note: "a header is missing", owner_decision: false }]) : null };
  if (kind === "missing") {
    wellFormed = false;
    files[r.pick(["findings", "coverage"])] = null;
  }
  return { files, truth: wellFormed ? truth : new Set(), wellFormed, kind };
}

/** A second reader's attempt at a batch, from the input the ledger gives it. */
function readerAttempt(r, l, batchId, care) {
  const b = l.batches.find((x) => x.id === batchId);
  const input = readerInputs(l).find((x) => x.slot === b.slot).text.split("\n").filter(Boolean).map((x) => JSON.parse(x));
  const kind = r.chance(care) ? "good" : r.pick(["good", "good", "good", "extra", "drop", "wrong-fp", "broken", "ungraded"]);
  const lines = input.map((f) => {
    const state = r.pick(["confirmed", "unclear", "refuted"]);
    return { ...verdict(f.id, state, { severity: state === "confirmed" ? r.pick(["critical", "high", "medium", "low"]) : undefined }), fingerprint: f.fingerprint };
  });
  let wellFormed = true;
  if (kind === "extra") lines.push(verdict("someone-else/x", "refuted"));
  if (kind === "drop" && lines.length) {
    lines.pop();
    wellFormed = false;
  }
  if (kind === "wrong-fp" && lines.length) {
    lines[0].fingerprint = "access-control:lib/other.ts#elsewhere";
    wellFormed = false;
  }
  if (kind === "ungraded" && lines.some((v) => v.state === "confirmed")) {
    delete lines.find((v) => v.state === "confirmed").severity;
    wellFormed = false;
  }
  let text = jsonl(lines);
  if (kind === "broken") {
    text += '{"id": ';
    wellFormed = false;
  }
  return { text, wellFormed: wellFormed && !(kind === "drop" && !input.length), kind };
}

/** The model: what the run should be, kept by the test alone. */
function newModel(depth, narrowed) {
  const lanes = new Map();
  const kinds = depth === "quick" ? ["access-control"] : DOOR_KINDS;
  for (const [id, eps] of Object.entries(DOOR_LANES)) lanes.set(id, { eps: [...eps], kinds, state: "pending", truth: new Set(), fps: new Set() });
  if (depth === "standard" && !narrowed) for (const k of REPO_KINDS) lanes.set(k, { eps: ["*"], kinds: [k], state: "pending", truth: new Set(), fps: new Set() });
  return { depth, narrowed, lanes, batches: null, ended: false, joined: false };
}
const modelPhase = (m) => {
  if (m.joined) return "JOINED";
  if ([...m.lanes.values()].some((x) => x.state === "pending")) return "FINDING";
  if (m.batches === null) return "SETTLED";
  if ([...m.batches.values()].some((s) => s === "pending")) return "READING";
  return "READY";
};
const clearBelow = (m) => {
  m.batches = null;
  m.ended = false;
  m.joined = false;
};
/** Full, by the record: standard, not narrowed, the map unchanged, nothing given up, every pair read by its own lane. */
function expectedFull(m, map) {
  if (m.depth !== "standard" || m.narrowed || m.ended || map !== SAME_MAP) return false;
  if ([...m.lanes.values()].some((x) => x.state === "given-up")) return false;
  if (m.batches && [...m.batches.values()].some((s) => s === "given-up")) return false;
  const owner = new Map();
  for (const lane of m.lanes.values()) for (const ep of lane.eps) owner.set(ep, lane);
  for (const ep of ENTRY_POINTS) {
    const lane = owner.get(ep);
    if (!lane || !DOOR_KINDS.every((k) => lane.truth.has(`${ep}\n${k}`))) return false;
  }
  return REPO_KINDS.every((k) => m.lanes.get(k)?.truth.has(`*\n${k}`));
}

/** The entry points checked, by the record: every kind the run reads, truly read by the lane that owns it. */
function expectedChecked(m) {
  const kinds = m.depth === "quick" ? ["access-control"] : DOOR_KINDS;
  const owner = new Map();
  for (const lane of m.lanes.values()) for (const ep of lane.eps) owner.set(ep, lane);
  return ENTRY_POINTS.filter((ep) => owner.has(ep) && kinds.every((k) => owner.get(ep).truth.has(`${ep}\n${k}`)));
}

const STORE_CHECKS = (files) => [...checkRun(files["run.json"], { folder: RUN_ID }).errors, ...checkRunFindings(files["findings.jsonl"]).errors, ...checkCoverage(files["coverage.json"]).errors, ...checkNotes(files["notes.jsonl"]).errors];

/** One walk: adds what it reached to `seen`; throws with the seed and the steps on any failure. */
function walk(seed, seen) {
  const r = rng(seed);
  // How careful the director is: 0.95 mostly takes the step the phase calls
  // for, with workers that mostly do their job; 0 acts at random.
  const care = [0.95, 0.6, 0][seed % 3];
  const steps = [`care ${care}`];
  const fail = (msg) => {
    throw new Error(`walk failed: ${msg}\n  seed: ${seed} (replay with WALK_SEED=${seed})\n  steps:\n    ${steps.join("\n    ")}`);
  };
  const depth = r.chance(0.1) ? "quick" : "standard";
  const narrowed = depth === "standard" && r.chance(0.1);
  const map = r.chance(0.1) ? MOVED_MAP : SAME_MAP;
  steps.push(`start ${depth}${narrowed ? " narrowed" : ""}${map === MOVED_MAP ? " (the map will have moved)" : ""}`);
  let l = startAudit({ run: RUN_ID, root: "/work/reports-app", repo: REPO, commit: COMMIT, depth, narrow: narrowed ? "the doors only" : null, kinds: null, lanes: Object.entries(DOOR_LANES).map(([id, entry_points]) => ({ id, entry_points })), scope: scopeOf(scopeEntryPoints()), startedAt: T0 }).ledger;
  const m = newModel(depth, narrowed);
  let splits = 0;

  const check = () => {
    const errors = checkLedger(JSON.parse(serializeLedger(l))).errors;
    if (errors.length) fail(`the ledger is not valid: ${errors.join("; ")}`);
    if (phase(l) !== modelPhase(m)) fail(`phase ${phase(l)}, the model says ${modelPhase(m)}`);
    const states = l.lanes.map((x) => `${x.id}:${x.state}`).sort().join(" ");
    const want = [...m.lanes.entries()].map(([id, x]) => `${id}:${x.state}`).sort().join(" ");
    if (states !== want) fail(`lanes ${states}, the model says ${want}`);
    const bs = l.batches === null ? "none" : l.batches.map((b) => `${b.id}:${b.state}`).sort().join(" ");
    const bw = m.batches === null ? "none" : [...m.batches.entries()].map(([id, s]) => `${id}:${s}`).sort().join(" ");
    if (bs !== bw) fail(`batches ${bs}, the model says ${bw}`);
  };
  /** Run a step; a refusal must name a next step, and the model must have expected it. */
  const attempt = (what, fn, { expect }) => {
    let res;
    try {
      res = fn();
    } catch (e) {
      if (!(e instanceof Refusal)) fail(`${what} threw ${e.stack}`);
      if (typeof e.next !== "string" || !e.next.trim()) fail(`${what}: a refusal with no next step`);
      steps.push(`${what} → refused (next=${e.next.split(" (")[0]})`);
      seen.refusals++;
      if (expect === "ok" || expect === "unchanged") fail(`${what} was refused, the model expected it to work: ${e.message}`);
      return null;
    }
    steps.push(`${what} → ${res.unchanged ? "unchanged" : "done"}`);
    if (expect === "refused") fail(`${what} worked, the model expected a refusal`);
    if (expect === "unchanged" && !res.unchanged) fail(`${what} changed the ledger, the model expected nothing to change`);
    l = res.ledger;
    return res;
  };

  check();
  for (let s = 0; s < STEPS; s++) {
    const p = modelPhase(m);
    const laneIds = [...m.lanes.keys()];
    const proper = { FINDING: "accept-lane", SETTLED: "batches", READING: "accept-batch", READY: "join" }[p];
    const action = proper && r.chance(care) ? proper : r.pick(["accept-lane", "accept-lane", "accept-lane", "accept-lane", "reopen-lane", "give-up-lane", "batches", "batches", "accept-batch", "accept-batch", "accept-batch", "reopen-batch", "give-up-batch", "end", "join", "join"]);
    if (action === "accept-lane") {
      const pending = laneIds.filter((x) => m.lanes.get(x).state === "pending");
      const id = pending.length && r.chance(care) ? r.pick(pending) : r.pick(laneIds);
      const lane = m.lanes.get(id);
      const a = finderAttempt(r, l.lanes.find((x) => x.id === id), ENTRY_POINTS, care);
      const expect = lane.state === "accepted" ? "unchanged" : lane.state === "given-up" ? "refused" : a.wellFormed ? "ok" : "refused";
      if (attempt(`accept --lane ${id} (${a.kind})`, () => acceptLane(l, id, a.files), { expect }) && expect === "ok") {
        lane.state = "accepted";
        lane.truth = a.truth;
      }
    } else if (action === "reopen-lane") {
      const id = r.pick(laneIds);
      const lane = m.lanes.get(id);
      const canSplit = !REPO_KINDS.includes(id) && lane.eps.length >= 2;
      if (canSplit && r.chance(0.4)) {
        const valid = r.chance(0.7);
        const cut = 1 + r.int(lane.eps.length - 1);
        const a = `${id}-s${++splits}`;
        const b = `${id}-s${++splits}`;
        const parts = valid ? [{ id: a, entry_points: lane.eps.slice(0, cut) }, { id: b, entry_points: lane.eps.slice(cut) }] : [{ id: a, entry_points: lane.eps.slice(0, cut) }, { id: b, entry_points: lane.eps.slice(Math.min(cut + 1, lane.eps.length - 1)) }];
        const isPartition = parts.flatMap((x) => x.entry_points).sort().join() === [...lane.eps].sort().join();
        if (attempt(`reopen --lane ${id} --split ${parts.map((x) => `${x.id}=${x.entry_points.join(",")}`).join(" ")}`, () => reopenLane(l, id, parts), { expect: isPartition ? "ok" : "refused" })) {
          const next = new Map();
          for (const [k, v] of m.lanes) {
            if (k !== id) next.set(k, v);
            else for (const part of parts) next.set(part.id, { eps: [...part.entry_points], kinds: lane.kinds, state: "pending", truth: new Set() });
          }
          m.lanes = next;
          clearBelow(m);
          seen.splits++;
        }
      } else if (attempt(`reopen --lane ${id}`, () => reopenLane(l, id), { expect: "ok" })) {
        Object.assign(lane, { state: "pending", truth: new Set() });
        clearBelow(m);
      }
    } else if (action === "give-up-lane") {
      const id = r.pick(laneIds);
      const lane = m.lanes.get(id);
      const expect = lane.state === "given-up" ? "unchanged" : "ok";
      if (attempt(`give-up --lane ${id}`, () => giveUpLane(l, id, "the finder failed twice"), { expect }) && expect === "ok") {
        Object.assign(lane, { state: "given-up", truth: new Set() });
        clearBelow(m);
      }
    } else if (action === "batches") {
      const expect = p === "SETTLED" ? "ok" : p === "FINDING" ? "refused" : "unchanged";
      if (attempt("batches", () => drawBatches(l), { expect }) && expect === "ok") m.batches = new Map(l.batches.map((b) => [b.id, "pending"]));
    } else if (action === "accept-batch") {
      const ids = m.batches ? [...m.batches.keys()] : [];
      const pending = ids.filter((x) => m.batches.get(x) === "pending");
      const id = pending.length && r.chance(care) ? r.pick(pending) : ids.length ? r.pick(ids) : "batch-1";
      if (!m.batches || !m.batches.has(id)) attempt(`accept --batch ${id}`, () => acceptBatch(l, id, ""), { expect: "refused" });
      else {
        const st = m.batches.get(id);
        const a = st === "pending" ? readerAttempt(r, l, id, care) : { text: "", wellFormed: false, kind: "none" };
        const expect = st === "accepted" ? "unchanged" : st === "given-up" ? "refused" : a.wellFormed ? "ok" : "refused";
        if (attempt(`accept --batch ${id} (${a.kind})`, () => acceptBatch(l, id, a.text), { expect }) && expect === "ok") m.batches.set(id, "accepted");
      }
    } else if (action === "reopen-batch" || action === "give-up-batch") {
      const ids = m.batches ? [...m.batches.keys()] : [];
      const id = ids.length ? r.pick(ids) : "batch-1";
      const exists = !!(m.batches && m.batches.has(id)) && p !== "FINDING" && p !== "SETTLED";
      if (action === "reopen-batch") {
        if (attempt(`reopen --batch ${id}`, () => reopenBatch(l, id), { expect: exists ? "ok" : "refused" })) {
          m.batches.set(id, "pending");
          m.joined = false;
        }
      } else {
        const expect = !exists ? "refused" : m.batches.get(id) === "given-up" ? "unchanged" : "ok";
        if (attempt(`give-up --batch ${id}`, () => giveUpBatch(l, id, "the reader failed twice"), { expect }) && expect === "ok") {
          m.batches.set(id, "given-up");
          m.joined = false;
        }
      }
    } else if (action === "end") {
      const pendingLanes = [...m.lanes.values()].filter((x) => x.state === "pending");
      const res = attempt("join --end", () => endRun(l, "the person stopped here"), { expect: "any" });
      if (res && !res.unchanged) {
        for (const x of pendingLanes) Object.assign(x, { state: "given-up", truth: new Set() });
        if (m.batches === null) m.batches = new Map(l.batches.map((b) => [b.id, "given-up"]));
        else for (const [k, v] of m.batches) if (v === "pending") m.batches.set(k, "given-up");
        m.ended = true;
        m.joined = false;
        seen.ends++;
      } else if (res && (pendingLanes.length || (m.batches && [...m.batches.values()].includes("pending")))) fail("join --end left a worker pending");
    } else {
      const expect = p === "READY" ? "ok" : p === "JOINED" ? "unchanged" : "refused";
      const res = attempt("join", () => markJoined(l, T1, map), { expect });
      if (res) {
        m.joined = true;
        const { files, counts } = outputsOf(l);
        const errors = STORE_CHECKS(files);
        if (errors.length) fail(`the store would refuse the run's files: ${errors.join("; ")}`);
        const want = expectedFull(m, map);
        seen[want ? "fullJoins" : "notFullJoins"]++;
        const checked = ENTRY_POINTS.filter((ep) => !counts.partly.includes(ep) && !counts.not_checked.includes(ep));
        const wantChecked = expectedChecked(m);
        if (counts.checked !== wantChecked.length || checked.join() !== wantChecked.join()) fail(`checked ${checked.join(", ") || "none"}; by the record ${wantChecked.join(", ") || "none"}`);
        // A given-up lane's every pair is shown as not read, with the reason.
        const cov = JSON.parse(files["coverage.json"]).lanes;
        for (const [id, lane] of m.lanes)
          if (lane.state === "given-up") {
            const c = cov.find((x) => x.lane === id);
            const marks = c ? c.entry_points.flatMap((e) => Object.values(e.kinds)) : [];
            if (!c || marks.length !== lane.eps.length * lane.kinds.length || marks.some((x) => x !== "not")) fail(`given-up lane ${id} is not shown as not read in coverage.json`);
          }
        if (counts.full !== want) fail(`full is ${counts.full}; by the record it should be ${want} (missing: ${counts.missing_signs.join(", ") || "none"})`);
        const again = markJoined(l, "2026-12-19T11:00:00Z", map);
        if (!again.unchanged) fail("a second join changed the ledger");
        const second = outputsOf(again.ledger).files;
        for (const f of Object.keys(files)) if (files[f] !== second[f]) fail(`a second join changed ${f}`);
      }
    }
    check();
  }
}

test(`the ledger holds its rules over ${WALKS} random walks of up to ${STEPS} steps`, () => {
  const only = process.env.WALK_SEED;
  const seeds = only ? [Number(only)] : Array.from({ length: WALKS }, (_, i) => 20261219 + i);
  const seen = { refusals: 0, fullJoins: 0, notFullJoins: 0, splits: 0, ends: 0 };
  for (const seed of seeds) walk(seed, seen);
  if (only) return;
  // The walks must reach every kind of ending, or they prove little.
  if (process.env.WALK_STATS) console.log(JSON.stringify(seen));
  for (const [k, n] of Object.entries(seen)) assert.ok(n >= 20, `the walks reached ${k} only ${n} times: ${JSON.stringify(seen)}`);
});
