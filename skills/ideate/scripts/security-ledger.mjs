// The state of one security audit run: work/ledger.json, and every step that
// changes it, as pure functions. security-run.mjs is the only writer of the
// file; this module never touches the disk. No dependencies.
//
// One ledger per run. It holds the run's structure (the scope, the lanes and
// which entry points and kinds each owns, the batches and which findings each
// reads, every worker's state and slot) and, once a worker's files are
// accepted, that worker's claims, copied in. Nothing reads a worker's files
// again after `accept`, so a later edit to them changes nothing; every worker
// attempt writes into its own slot folder (work/slots/<id>.<n>/, n counted
// across the whole run), so a late write from an old attempt lands where
// nobody reads. The merge of the lanes' findings is never stored: it is worked
// out again from the accepted lanes whenever it is needed. A change to a
// section clears every section below it: lanes, then batches, then the join.
//
// The ledger carries a seal, the digest of the rest of it in canonical form.
// The seal shows a hand edit; it is no defence against an editor who also
// recomputes it.
//
// Phases, worked out from the ledger and never stored:
//   FINDING  a lane is pending
//   SETTLED  every lane accepted or given up, no batches drawn
//   READING  batches drawn, one pending
//   READY    every batch accepted or given up
//   JOINED   the join is recorded
// (NEW, no ledger; STORED, the run is in the store; BROKEN, the ledger does not
// parse or its seal does not match: those three are the disk's to tell.)

import {
  CONFIDENCES,
  KIND_RE,
  REPO_RE,
  RUN_ID_RE,
  SEVERITIES,
  checkCoverage,
  checkFinding,
  checkNotes,
  digestOf,
  fingerprintOf,
  isTime,
  parseSink,
  parseTime,
} from "../../_shared/scripts/security-rules.mjs";

export const SOURCE = "logbook-audit";
export const LEDGER_VERSION = 1;
/** The kinds a door lane reads on each of its entry points (references/security/kinds/). */
export const DOOR_KINDS = ["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound", "money", "agent-surfaces", "files-and-storage"];
/** The kinds a whole-repo lane reads, on the node "*"; each such lane is named after its kind. */
export const REPO_KINDS = ["secrets-and-config", "dependencies"];
export const WHOLE_REPO = "*";
/** What each depth reads on an entry point. Quick: access control only. */
export const DEPTH_KINDS = { quick: ["access-control"], standard: DOOR_KINDS };
/** Kinds that always apply to an entry point: never n/a. */
export const NEVER_NA = ["access-control", "sign-in-and-sessions"];
/** A lane's or a batch's id: kebab-case. */
export const LANE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The name a closer look's finding is credited to. */
export const CLOSER_LANE = "closer-look";
/** At most this many findings per second reader at the standard depth. */
export const BATCH_SIZE = 8;
/** The verdict states a second reader may give. */
export const VERDICTS = ["confirmed", "unclear", "refuted"];
/** A verdict's own keys: everything else a reader writes is left out. */
const VERDICT_FIELDS = ["state", "severity", "confidence", "checked", "reason", "would_settle"];
/** Keys a finder may not set: a grade and a verdict are the second reader's. */
const NOT_A_FINDERS = ["severity", "confidence", "checked", "reason", "would_settle", "fingerprint", "merged_from"];
/** How findings.jsonl is ordered. */
const RANK = { confirmed: 0, unclear: 1, suspected: 2, refuted: 3 };
/** How bad a mark is: within one lane the worse of two marks for a pair counts. */
const STATUS_RANK = { examined: 4, "n/a": 3, partly: 2, not: 1, "n/a without a reason": 0, "n/a, but it always applies": 0 };

/** A step the ledger does not allow: nothing changes; `next` names the way forward. */
export class Refusal extends Error {
  constructor(message, next) {
    super(message);
    this.next = next;
  }
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";
const oneLine = (v) => isText(v) && !/[\r\n]/.test(v);
const sortStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const plain = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------------------
// The rule for a checked entry point and a full run

const LABEL_RE = new RegExp(`(?:^|[^a-z-])(${[...DOOR_KINDS, ...REPO_KINDS].join("|")}):`, "g");

/**
 * The reason a finder gave for marking `kind` n/a: in the entry point's notes,
 * the text after "<kind>:" up to the next "<kind>:" label. "" when there is
 * none, or nothing but punctuation.
 */
export function naReason(notes, kind) {
  if (typeof notes !== "string") return "";
  const labels = [...notes.matchAll(LABEL_RE)].map((m) => ({ kind: m[1], start: m.index, end: m.index + m[0].length }));
  const at = labels.findIndex((l) => l.kind === kind);
  if (at < 0) return "";
  const text = notes.slice(labels[at].end, at + 1 < labels.length ? labels[at + 1].start : notes.length).trim();
  return /[a-z0-9]/i.test(text) ? text : "";
}

/** A finder's mark for one kind on one entry point, with its n/a reason checked. */
export function markOf(kind, status, notes) {
  if (status !== "n/a") return status;
  if (NEVER_NA.includes(kind)) return "n/a, but it always applies";
  return naReason(notes, kind) ? "n/a" : "n/a without a reason";
}

/**
 * The coverage line's numbers. `drawn` is the ledger's lanes; `laneCov` is
 * [{ lane, entry_points }]; `kinds` the door kinds the run reads. A mark counts
 * for an entry point and a kind only from the lane drawn with that pair; any
 * other is ignored and listed. A pair its lane did not mark is "not listed"; a
 * pair no lane was drawn with is "not drawn". Returns { checked, partly,
 * partlyWhat, notChecked, repoKinds, ignored }.
 */
export function countCoverage(entryPoints, laneCov, kinds, drawn) {
  const owner = new Map();
  for (const l of Array.isArray(drawn) ? drawn : []) for (const ep of l.entry_points) for (const k of l.kinds) owner.set(`${ep}\n${k}`, l.id);
  const marks = new Map();
  const ignored = [];
  for (const c of Array.isArray(laneCov) ? laneCov : []) {
    for (const ep of Array.isArray(c?.entry_points) ? c.entry_points : []) {
      if (typeof ep?.node !== "string" || !isPlain(ep.kinds)) continue;
      for (const [k, st] of Object.entries(ep.kinds)) {
        if (owner.get(`${ep.node}\n${k}`) !== c.lane) {
          ignored.push(`${c.lane}: ${ep.node} ${k}`);
          continue;
        }
        const m = markOf(k, st, ep.notes);
        if (!(m in STATUS_RANK)) continue;
        const have = marks.get(ep.node) || {};
        if (!(k in have) || STATUS_RANK[m] < STATUS_RANK[have[k]]) have[k] = m;
        marks.set(ep.node, have);
      }
    }
  }
  const markFor = (id, k) => marks.get(id)?.[k] ?? (owner.has(`${id}\n${k}`) ? "not listed" : "not drawn");
  const read = (id, k) => (NEVER_NA.includes(k) ? markFor(id, k) === "examined" : ["examined", "n/a"].includes(markFor(id, k)));
  const checked = [];
  const partly = [];
  const notChecked = [];
  const partlyWhat = {};
  for (const id of entryPoints) {
    if (kinds.length > 0 && kinds.every((k) => read(id, k))) checked.push(id);
    else if (Object.values(marks.get(id) || {}).some((m) => m === "examined" || m === "partly" || m === "n/a")) {
      partly.push(id);
      partlyWhat[id] = kinds.filter((k) => !read(id, k)).map((k) => `${k} ${markFor(id, k)}`);
    } else notChecked.push(id);
  }
  const repoKinds = Object.fromEntries(REPO_KINDS.map((k) => [k, markFor(WHOLE_REPO, k)]));
  return { checked, partly, partlyWhat, notChecked, repoKinds, ignored };
}

/**
 * The signs of a full run, in order. Each says yes only when the evidence is
 * there and right; anything missing or throwing is a no. Evidence: { depth,
 * narrowed, entryPoints, mapMatches, givenUp, cov }.
 */
const SIGNS = [
  ["standard-depth", (e) => e.depth === "standard"],
  ["not-narrowed", (e) => e.narrowed === false],
  ["scope-has-entry-points", (e) => Array.isArray(e.entryPoints) && e.entryPoints.length > 0],
  ["scope-matches-map", (e) => e.mapMatches === true],
  ["nothing-given-up", (e) => e.givenUp === false],
  ["every-entry-point-checked", (e) => e.entryPoints.length > 0 && e.entryPoints.every((ep) => e.cov.checked.includes(ep))],
  ["whole-repo-kinds-examined", (e) => REPO_KINDS.every((k) => e.cov.repoKinds[k] === "examined")],
];
export const FULL_SIGNS = SIGNS.map(([id]) => id);

/** Whether a run is full: every sign says yes. Returns { full, missing }. */
export function isFull(evidence) {
  const missing = [];
  for (const [id, holds] of SIGNS) {
    let yes = false;
    try {
      yes = holds(evidence || {}) === true;
    } catch {
      yes = false;
    }
    if (!yes) missing.push(id);
  }
  return { full: missing.length === 0, missing };
}

/**
 * The scope as the ledger keeps it: each entry point's id and sorted paths,
 * by id. `entryPoints` is security-scope.mjs's entry_points.
 */
export function scopeOf(entryPoints) {
  const eps = entryPoints.map((e) => ({ id: e.id, paths: [...(e.paths || [])].sort(sortStr) })).sort((a, b) => sortStr(a.id, b.id));
  return { entry_points: eps, key: digestOf(eps) };
}

/**
 * The map now against the ledger's scope: ids and paths only (a summary or a
 * title reworded changes nothing). `now` is the scope's entry points read
 * again, or null when the map cannot be read. Returns { readable, added,
 * removed, changed }.
 */
export function compareScope(scope, now) {
  if (!Array.isArray(now)) return { readable: false, added: [], removed: [], changed: [] };
  const was = new Map(scope.entry_points.map((e) => [e.id, e.paths.join("\n")]));
  const is = new Map(scopeOf(now).entry_points.map((e) => [e.id, e.paths.join("\n")]));
  return {
    readable: true,
    added: [...is.keys()].filter((id) => !was.has(id)).sort(sortStr),
    removed: [...was.keys()].filter((id) => !is.has(id)).sort(sortStr),
    changed: [...is.keys()].filter((id) => was.has(id) && was.get(id) !== is.get(id)).sort(sortStr),
  };
}

const mapMatches = (diff) => Boolean(diff && diff.readable && !diff.added.length && !diff.removed.length && !diff.changed.length);

// ---------------------------------------------------------------------------
// The ledger: shape and seal

const LEDGER_KEYS = ["version", "kind", "run", "repo", "commit", "root", "depth", "narrow", "kinds", "started_at", "start_key", "scope", "closer", "lanes", "batches", "slots_made", "ended", "joined", "seal"];
const LANE_KEYS = ["id", "entry_points", "kinds", "state", "slot", "attempts", "reason", "claims"];
const CLAIM_KEYS = ["findings", "coverage", "notes", "marks_ignored"];
const BATCH_KEYS = ["id", "findings", "state", "slot", "attempts", "reason", "verdicts", "verdicts_ignored"];
const ITEM_KEYS = ["id", "fingerprint", "digest"];
const JOINED_KEYS = ["ended_at", "map"];
const MAP_KEYS = ["readable", "added", "removed", "changed"];
const STATES = ["pending", "accepted", "given-up"];
const HEX64 = /^[0-9a-f]{64}$/;
const SLOT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[1-9][0-9]*$/;

/** The seal: the digest of everything else in the ledger, in canonical form. */
export const sealOf = (l) => {
  const { seal, ...rest } = l;
  return digestOf(plain(rest));
};
const sealed = (l) => {
  const { seal, ...rest } = l;
  return { ...plain(rest), seal: sealOf(rest) };
};
/** The ledger as it is written. */
export const serializeLedger = (l) => JSON.stringify(l, null, 2) + "\n";

/** The door kinds this run reads on an entry point: the depth's, cut to --kinds. */
export const readKinds = (l) => (l.depth ? DEPTH_KINDS[l.depth].filter((k) => !l.kinds || l.kinds.includes(k)) : []);
/** The whole-repo lanes this run draws: at standard, unless narrowed without naming them. */
const repoLanesOf = (l) => (l.kind === "audit" && l.depth === "standard" ? REPO_KINDS.filter((k) => !l.narrow || (l.kinds || []).includes(k)) : []);
const isRepoLane = (lane) => REPO_KINDS.includes(lane.id) && lane.entry_points.length === 1 && lane.entry_points[0] === WHOLE_REPO;

/**
 * The structure's own rules (I3): door lanes disjoint and inside the scope,
 * covering it when the run is standard and not narrowed; kinds as the depth
 * and --kinds say; the whole-repo lanes the run should have.
 */
function structureErrors(l) {
  const errors = [];
  const scopeIds = new Set(l.scope.entry_points.map((e) => e.id));
  const owned = new Map();
  const kinds = readKinds(l);
  const repoLanes = l.lanes.filter((x) => REPO_KINDS.includes(x.id)).map((x) => x.id);
  if (l.kind === "closer" && l.lanes.length) errors.push("a closer look has no lanes");
  if (JSON.stringify(repoLanes) !== JSON.stringify(repoLanesOf(l))) errors.push(`the whole-repo lanes are ${repoLanes.join(", ") || "none"}; this run draws ${repoLanesOf(l).join(", ") || "none"}`);
  for (const lane of l.lanes) {
    if (REPO_KINDS.includes(lane.id)) {
      if (!isRepoLane(lane) || lane.kinds.length !== 1 || lane.kinds[0] !== lane.id) errors.push(`lane ${lane.id}: a whole-repo lane reads its own kind on "*"`);
      continue;
    }
    if (lane.id === CLOSER_LANE) errors.push(`lane ${lane.id}: that name is reserved`);
    if (lane.entry_points.length === 0) errors.push(`lane ${lane.id}: no entry points`);
    if (JSON.stringify(lane.kinds) !== JSON.stringify(kinds)) errors.push(`lane ${lane.id}: reads ${lane.kinds.join(", ")}; this run reads ${kinds.join(", ")}`);
    for (const ep of lane.entry_points) {
      if (!scopeIds.has(ep)) errors.push(`lane ${lane.id}: ${ep} is not an entry point in the scope`);
      else if (owned.has(ep)) errors.push(`lane ${lane.id}: ${ep} is already in lane ${owned.get(ep)}`);
      else owned.set(ep, lane.id);
    }
  }
  if (l.kind === "audit" && l.depth === "standard" && !l.narrow) {
    const left = [...scopeIds].filter((id) => !owned.has(id));
    if (left.length) errors.push(`at the standard depth every entry point is in a lane; not in one: ${left.join(", ")}`);
  }
  return errors;
}

/**
 * Check a parsed ledger: version, closed keys, every value's form, the
 * structure's rules and the seal. Returns { errors }: none means the ledger
 * is one this module wrote and nobody changed.
 */
export function checkLedger(v) {
  const errors = [];
  const bad = (m) => errors.push(m);
  const closed = (o, keys, at) => {
    if (!isPlain(o)) return bad(`${at}: must be an object`), false;
    for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${at}.${k}: not a key here`);
    for (const k of keys) if (!(k in o)) bad(`${at}.${k}: missing`);
    return true;
  };
  const strings = (x) => Array.isArray(x) && x.every((s) => typeof s === "string" && s.length > 0);
  if (!closed(v, LEDGER_KEYS, "ledger")) return { errors };
  if (v.version !== LEDGER_VERSION) return { errors: [`ledger.version: must be ${LEDGER_VERSION}`] };
  if (typeof v.seal !== "string" || !HEX64.test(v.seal) || v.seal !== sealOf(v)) return { errors: ["the seal does not match: the ledger was changed by something other than security-run.mjs", ...errors] };
  if (!["audit", "closer"].includes(v.kind)) bad("ledger.kind: audit or closer");
  if (typeof v.run !== "string" || !RUN_ID_RE.test(v.run)) bad("ledger.run: a run id");
  if (typeof v.repo !== "string" || !REPO_RE.test(v.repo)) bad("ledger.repo: owner/name");
  if (typeof v.commit !== "string" || !/^[0-9a-f]{4,64}$/.test(v.commit)) bad("ledger.commit: hex");
  if (!isTime(v.started_at)) bad("ledger.started_at: a UTC time");
  if (typeof v.start_key !== "string" || !HEX64.test(v.start_key)) bad("ledger.start_key: a sha256");
  if (!Number.isInteger(v.slots_made) || v.slots_made < 0) bad("ledger.slots_made: a count");
  if (v.narrow !== null && !oneLine(v.narrow)) bad("ledger.narrow: one line or null");
  if (v.ended !== null && !oneLine(v.ended)) bad("ledger.ended: one line or null");
  if (v.kind === "audit") {
    if (typeof v.root !== "string" || !v.root.startsWith("/")) bad("ledger.root: an absolute path");
    if (!["quick", "standard"].includes(v.depth)) bad("ledger.depth: quick or standard");
    if (v.kinds !== null && !(strings(v.kinds) && v.kinds.length && v.narrow)) bad("ledger.kinds: a list, on a narrowed run, or null");
    if (v.closer !== null) bad("ledger.closer: only a closer look has one");
  } else {
    if (v.root !== null || v.depth !== null || v.kinds !== null) bad("ledger: a closer look has no root, depth or kinds");
    if (!oneLine(v.narrow)) bad("ledger.narrow: a closer look is narrowed");
    if (closed(v.closer, ["fingerprint", "finding"], "ledger.closer") && !(isPlain(v.closer.finding) && v.closer.finding.fingerprint === v.closer.fingerprint)) bad("ledger.closer.finding: the finding with that fingerprint");
  }
  if (closed(v.scope, ["entry_points", "key"], "ledger.scope")) {
    if (!Array.isArray(v.scope.entry_points) || !v.scope.entry_points.every((e) => closed(e, ["id", "paths"], "ledger.scope.entry_points[]") && typeof e.id === "string" && Array.isArray(e.paths)))
      bad("ledger.scope.entry_points: [{ id, paths }]");
    else if (v.scope.key !== digestOf(v.scope.entry_points)) bad("ledger.scope.key: does not match the entry points");
  }
  const slots = new Set();
  const slot = (s, at) => {
    if (typeof s !== "string" || !SLOT_RE.test(s)) return bad(`${at}.slot: <id>.<n>`);
    if (slots.has(s)) bad(`${at}.slot: ${s} is used twice`);
    if (Number(s.split(".")[1]) > v.slots_made) bad(`${at}.slot: ${s} was never made`);
    slots.add(s);
  };
  const worker = (w, keys, at) => {
    if (!closed(w, keys, at)) return false;
    if (typeof w.id !== "string" || !LANE_ID_RE.test(w.id)) bad(`${at}.id: kebab-case`);
    if (!STATES.includes(w.state)) bad(`${at}.state: ${STATES.join(", ")}`);
    slot(w.slot, at);
    if (!Number.isInteger(w.attempts) || w.attempts < 1) bad(`${at}.attempts: a count`);
    if ((w.state === "given-up") !== oneLine(w.reason)) bad(`${at}.reason: one line when given up, null otherwise`);
    if (w.state !== "given-up" && w.reason !== null) bad(`${at}.reason: null unless given up`);
    return true;
  };
  if (!Array.isArray(v.lanes)) bad("ledger.lanes: a list");
  else {
    const ids = new Set();
    v.lanes.forEach((lane, i) => {
      const at = `ledger.lanes[${i}]`;
      if (!worker(lane, LANE_KEYS, at)) return;
      if (ids.has(lane.id)) bad(`${at}.id: ${lane.id} twice`);
      ids.add(lane.id);
      if (!strings(lane.entry_points) || !strings(lane.kinds)) bad(`${at}: entry_points and kinds are lists of names`);
      if ((lane.state === "accepted") !== (lane.claims !== null)) bad(`${at}.claims: an accepted lane's claims, null otherwise`);
      if (lane.claims !== null && closed(lane.claims, CLAIM_KEYS, `${at}.claims`)) {
        const c = lane.claims;
        if (!Array.isArray(c.findings) || !Array.isArray(c.coverage) || !Array.isArray(c.notes) || !(Array.isArray(c.marks_ignored) && c.marks_ignored.every((x) => typeof x === "string"))) bad(`${at}.claims: lists`);
      }
    });
    if (!errors.length && isPlain(v.scope)) errors.push(...structureErrors(v));
  }
  if (v.batches !== null) {
    if (!Array.isArray(v.batches)) bad("ledger.batches: a list or null");
    else {
      const ids = new Set();
      v.batches.forEach((b, i) => {
        const at = `ledger.batches[${i}]`;
        if (!worker(b, BATCH_KEYS, at)) return;
        if (ids.has(b.id)) bad(`${at}.id: ${b.id} twice`);
        ids.add(b.id);
        if (!Array.isArray(b.findings) || !b.findings.length || !b.findings.every((x) => closed(x, ITEM_KEYS, `${at}.findings[]`) && typeof x.id === "string" && typeof x.fingerprint === "string" && HEX64.test(x.digest || "")))
          bad(`${at}.findings: [{ id, fingerprint, digest }]`);
        if ((b.state === "accepted") !== (b.verdicts !== null)) bad(`${at}.verdicts: an accepted batch's verdicts, null otherwise`);
        if (!(Array.isArray(b.verdicts_ignored) && b.verdicts_ignored.every((x) => typeof x === "string"))) bad(`${at}.verdicts_ignored: a list`);
      });
    }
  }
  if (v.joined !== null && closed(v.joined, JOINED_KEYS, "ledger.joined")) {
    if (!isTime(v.joined.ended_at)) bad("ledger.joined.ended_at: a UTC time");
    if (v.joined.map !== null && !closed(v.joined.map, MAP_KEYS, "ledger.joined.map")) bad("ledger.joined.map");
  }
  return { errors };
}

/** The phase, from a checked ledger. */
export function phase(l) {
  if (l.joined) return "JOINED";
  if (l.lanes.some((x) => x.state === "pending")) return "FINDING";
  if (l.batches === null) return "SETTLED";
  if (l.batches.some((b) => b.state === "pending")) return "READING";
  return "READY";
}

/** The step that gets a run in this phase moving, as a command or a step of audit.md. */
export function nextStep(l) {
  switch (phase(l)) {
    case "FINDING": {
      const pending = l.lanes.filter((x) => x.state === "pending").map((x) => x.id);
      return `accept --lane ${pending[0]} (once its finder has returned; pending: ${pending.join(", ")})`;
    }
    case "SETTLED":
      return "batches";
    case "READING": {
      const pending = l.batches.filter((b) => b.state === "pending").map((b) => b.id);
      return `accept --batch ${pending[0]} (once its second reader has returned; pending: ${pending.join(", ")})`;
    }
    case "READY":
      return "join";
    default:
      return "store";
  }
}

const refuseIn = (l, allowed, what) => {
  const p = phase(l);
  if (!allowed.includes(p)) throw new Refusal(`${what} is not a step of a run in ${p}`, nextStep(l));
};

// ---------------------------------------------------------------------------
// Transitions. Each takes a ledger (and what it reads) and returns
// { ledger, effects, unchanged? }. Effects, for the disk: mkSlots (folders to
// make before the ledger is written), rmSlots (folders to remove after it),
// clearOutputs (delete the run's five files before the ledger is written),
// inputs ([{ slot, name, text }] to write after it).

const noEffects = () => ({ mkSlots: [], rmSlots: [], clearOutputs: false, inputs: [] });
const unchanged = (l) => ({ ledger: l, effects: noEffects(), unchanged: true });
const newSlot = (l, id) => {
  l.slots_made += 1;
  return `${id}.${l.slots_made}`;
};

/** The worker reading of "<id>=<a>,<b>": { id, items }. */
export function namedList(value, what) {
  const eq = typeof value === "string" ? value.indexOf("=") : -1;
  if (eq <= 0) throw new Refusal(`${what} takes <id>=<name>,<name>...; got ${JSON.stringify(value)}`, `run the command again with ${what} <id>=<name>,<name>...`);
  return { id: value.slice(0, eq), items: value.slice(eq + 1).split(",").map((x) => x.trim()).filter(Boolean) };
}

const START_NEXT = "run start again with the lanes fixed, as the message says";

/**
 * What a start was asked for, as a digest: start run again with the same
 * arguments changes nothing; with others it is refused.
 */
export function startKey(a) {
  if (a.kind === "closer") return digestOf({ kind: "closer", repo: a.repo, commit: a.commit, fingerprint: a.fingerprint });
  return digestOf({ kind: "audit", root: a.root, repo: a.repo, commit: a.commit, depth: a.depth, narrow: a.narrow ?? null, kinds: a.kinds == null ? null : [...a.kinds].sort(sortStr), lanes: a.lanes.map((x) => ({ id: x.id, entry_points: x.entry_points })) });
}

/**
 * A new audit run. `scope` is scopeOf(the map's entry points); `lanes` the
 * door lanes the director named, [{ id, entry_points }]. The script adds the
 * whole-repo lanes itself.
 */
export function startAudit({ run, root, repo, commit, depth, narrow = null, kinds = null, lanes, scope, startedAt }) {
  if (!["quick", "standard"].includes(depth)) throw new Refusal("--depth must be quick or standard (deep is not available yet)", START_NEXT);
  if (narrow !== null && !oneLine(narrow)) throw new Refusal("--narrow takes one line naming what this run reads", START_NEXT);
  if (kinds !== null && narrow === null) throw new Refusal("--kinds narrows the run: give --narrow \"<what this run reads>\" too", START_NEXT);
  const allowed = [...DEPTH_KINDS[depth], ...(depth === "standard" ? REPO_KINDS : [])];
  if (kinds !== null && (!kinds.length || kinds.some((k) => !allowed.includes(k)))) throw new Refusal(`--kinds: kinds of the ${depth} depth (${allowed.join(", ")})`, START_NEXT);
  if (!REPO_RE.test(repo || "")) throw new Refusal("--repo: owner/name", START_NEXT);
  if (!/^[0-9a-f]{4,64}$/.test(commit || "")) throw new Refusal("--commit: the commit read, in hex", START_NEXT);
  const l = {
    version: LEDGER_VERSION,
    kind: "audit",
    run,
    repo,
    commit,
    root,
    depth,
    narrow,
    kinds: kinds === null ? null : allowed.filter((k) => kinds.includes(k)),
    started_at: startedAt,
    start_key: startKey({ kind: "audit", root, repo, commit, depth, narrow, kinds, lanes }),
    scope,
    closer: null,
    lanes: [],
    batches: null,
    slots_made: 0,
    ended: null,
    joined: null,
  };
  const doorKinds = readKinds(l);
  if (lanes.length && !doorKinds.length) throw new Refusal("--kinds names only whole-repo kinds: name no door lane", START_NEXT);
  for (const x of lanes) {
    if (!LANE_ID_RE.test(x.id)) throw new Refusal(`--lane ${x.id}: a lane's name is kebab-case`, START_NEXT);
    if (REPO_KINDS.includes(x.id) || x.id === CLOSER_LANE) throw new Refusal(`--lane ${x.id}: that name is the script's own; pick another`, START_NEXT);
    if (!x.entry_points.length) throw new Refusal(`--lane ${x.id}: name its entry points`, START_NEXT);
    if (l.lanes.some((y) => y.id === x.id)) throw new Refusal(`--lane ${x.id}: named twice`, START_NEXT);
    l.lanes.push({ id: x.id, entry_points: [...x.entry_points], kinds: doorKinds, state: "pending", slot: newSlot(l, x.id), attempts: 1, reason: null, claims: null });
  }
  for (const k of repoLanesOf(l)) l.lanes.push({ id: k, entry_points: [WHOLE_REPO], kinds: [k], state: "pending", slot: newSlot(l, k), attempts: 1, reason: null, claims: null });
  if (!l.lanes.length) throw new Refusal("nothing to read: name a lane with --lane, or a whole-repo kind with --kinds", START_NEXT);
  const errors = structureErrors(l);
  if (errors.length) throw new Refusal(`lanes not drawn:\n  ${errors.join("\n  ")}`, START_NEXT);
  const ledger = sealed(l);
  return { ledger, effects: { ...noEffects(), mkSlots: ledger.lanes.map((x) => x.slot) } };
}

/** A closer look: one finding from the store, copied without its verdict, read by a fresh second reader. */
export function startCloser({ run, repo, commit, fingerprint, finding, startedAt }) {
  if (!REPO_RE.test(repo || "")) throw new Refusal("--repo: owner/name", START_NEXT);
  if (!/^[0-9a-f]{4,64}$/.test(commit || "")) throw new Refusal("--commit: the commit read, in hex", START_NEXT);
  const copy = { ...finding };
  for (const k of [...VERDICT_FIELDS, ...NOT_A_FINDERS, "lanes", "commit"]) delete copy[k];
  Object.assign(copy, { state: "suspected", lanes: [CLOSER_LANE], fingerprint });
  const c = checkFinding(copy, `the finding ${fingerprint}`);
  if (c.errors.length) throw new Refusal(`the stored finding cannot be read again:\n  ${c.errors.join("\n  ")}`, "triage");
  const l = {
    version: LEDGER_VERSION,
    kind: "closer",
    run,
    repo,
    commit,
    root: null,
    depth: null,
    narrow: `a closer look at ${copy.id}`,
    kinds: null,
    started_at: startedAt,
    start_key: startKey({ kind: "closer", repo, commit, fingerprint }),
    scope: scopeOf([]),
    closer: { fingerprint, finding: copy },
    lanes: [],
    batches: null,
    slots_made: 0,
    ended: null,
    joined: null,
  };
  return { ledger: sealed(l), effects: noEffects() };
}

const reopenNext = (id) => `reopen --lane ${id} and brief a new finder; or reopen --lane ${id} --split <id>=<entry point>,... --split <id>=...; or give-up --lane ${id} --reason "<one line>"`;
const batchNext = (id) => `reopen --batch ${id} and brief a fresh second reader; or give-up --batch ${id} --reason "<one line>"`;

function laneOf(l, id) {
  const lane = l.lanes.find((x) => x.id === id);
  if (!lane) throw new Refusal(`no lane ${id} in this run (lanes: ${l.lanes.map((x) => x.id).join(", ") || "none"})`, "status");
  return lane;
}
function batchOf(l, id) {
  const b = (l.batches || []).find((x) => x.id === id);
  if (!b) throw new Refusal(`no batch ${id} in this run (batches: ${(l.batches || []).map((x) => x.id).join(", ") || "none drawn"})`, "status");
  return b;
}

/** Parse JSON lines. Returns { values, errors }. */
export function parseLines(text, where) {
  const values = [];
  const errors = [];
  String(text)
    .split("\n")
    .forEach((line, i) => {
      if (line.trim() === "") return;
      try {
        values.push(JSON.parse(line));
      } catch (e) {
        errors.push(`${where} line ${i + 1}: invalid JSON (${e.message})`);
      }
    });
  return { values, errors };
}

/** A finder's finding as the lane's claim: no grade, no verdict, suspected, credited to the lane. */
function claimFinding(f, lane) {
  const copy = { ...f };
  for (const k of NOT_A_FINDERS) delete copy[k];
  return { ...copy, state: "suspected", lanes: [lane] };
}

/** The pairs a lane owns: "<entry point>\n<kind>". */
const pairsOf = (lane) => new Set(lane.entry_points.flatMap((ep) => lane.kinds.map((k) => `${ep}\n${k}`)));

/**
 * Accept a lane: read its slot's files (`files`: { findings, coverage, notes },
 * each the file's text or null when absent) and copy its claims in. Marks for
 * pairs the lane does not own are left out and listed.
 */
export function acceptLane(l0, id, files) {
  const lane0 = laneOf(l0, id);
  if (lane0.state === "accepted") return unchanged(l0);
  if (lane0.state === "given-up") throw new Refusal(`lane ${id} was given up (${lane0.reason})`, `reopen --lane ${id}, to read it again`);
  const errors = [];
  const where = `slot ${lane0.slot}`;
  if (files.findings === null) errors.push(`${where}: no findings.jsonl (a lane that found nothing writes an empty one)`);
  if (files.coverage === null) errors.push(`${where}: no coverage.json`);
  const findings = [];
  if (files.findings !== null) {
    const p = parseLines(files.findings, `${where} findings.jsonl`);
    errors.push(...p.errors);
    p.values.forEach((f, i) => {
      const at = `${where} findings.jsonl line ${i + 1}`;
      if (!isPlain(f)) return errors.push(`${at}: not a JSON object`);
      if (!isText(f.id)) return errors.push(`${at}: no id`);
      if (typeof f.kind !== "string" || !KIND_RE.test(f.kind)) return errors.push(`${at} (${f.id}): kind must be lower-case letters, digits and -`);
      if (!parseSink(f.sink)) return errors.push(`${at} (${f.id}): every finding names its sink, <repo path>#<function>, where the check is missing`);
      const claim = claimFinding(f, id);
      const c = checkFinding({ ...claim, fingerprint: fingerprintOf(f.kind, f.sink) }, `${at} (${f.id})`);
      if (c.errors.length) return errors.push(...c.errors);
      findings.push(claim);
    });
  }
  let coverage = [];
  const ignored = [];
  if (files.coverage !== null) {
    let v;
    try {
      v = JSON.parse(files.coverage);
    } catch (e) {
      errors.push(`${where} coverage.json: invalid JSON (${e.message})`);
    }
    if (v !== undefined) {
      if (!isPlain(v) || !Array.isArray(v.entry_points)) errors.push(`${where} coverage.json: must be { "lane": "${id}", "entry_points": [...] }`);
      else if (v.lane !== undefined && v.lane !== id) errors.push(`${where} coverage.json: its lane is ${JSON.stringify(v.lane)}; this slot is lane ${id}'s`);
      else {
        const c = checkCoverage(JSON.stringify({ lanes: [{ lane: id, entry_points: v.entry_points }] }));
        if (c.errors.length) errors.push(...c.errors.map((e) => `${where} ${e}`));
        else {
          const own = pairsOf(lane0);
          for (const ep of v.entry_points) {
            const kinds = {};
            for (const [k, st] of Object.entries(ep.kinds)) {
              if (own.has(`${ep.node}\n${k}`)) kinds[k] = st;
              else ignored.push(`${id}: ${ep.node} ${k}`);
            }
            if (Object.keys(kinds).length) coverage.push({ node: ep.node, kinds, ...(isText(ep.notes) ? { notes: ep.notes } : {}) });
          }
        }
      }
    }
  }
  const notes = [];
  if (files.notes !== null && files.notes !== undefined) {
    const p = parseLines(files.notes, `${where} notes.jsonl`);
    errors.push(...p.errors);
    const stamped = p.values.map((n) => (isPlain(n) ? { ...n, lane: id } : n));
    const c = checkNotes(stamped.map((n) => JSON.stringify(n)).join("\n"));
    if (c.errors.length) errors.push(...c.errors.map((e) => `${where} ${e}`));
    else notes.push(...stamped);
  }
  if (errors.length) throw new Refusal(`lane ${id} not accepted; nothing changed:\n  ${errors.join("\n  ")}`, reopenNext(id));
  const l = plain(l0);
  const lane = laneOf(l, id);
  lane.state = "accepted";
  lane.claims = { findings, coverage, notes, marks_ignored: ignored };
  return { ledger: sealed(l), effects: noEffects() };
}

/** Clear every section below the lanes: batches and the join. */
function clearBelowLanes(l, effects) {
  if (l.batches) effects.rmSlots.push(...l.batches.map((b) => b.slot));
  l.batches = null;
  l.ended = null;
  if (l.joined) effects.clearOutputs = true;
  l.joined = null;
}

/**
 * Reopen a lane: pending again in a new slot, its claims dropped; or, with
 * `splits` ([{ id, entry_points }]), replaced by smaller lanes that partition
 * its entry points. Clears the batches and the join.
 */
export function reopenLane(l0, id, splits = []) {
  refuseIn(l0, ["FINDING", "SETTLED", "READING", "READY", "JOINED"], "reopen");
  const old = laneOf(l0, id);
  const l = plain(l0);
  const effects = noEffects();
  const at = l.lanes.findIndex((x) => x.id === id);
  if (splits.length) {
    const next = `reopen --lane ${id} --split <id>=<entry point>,... with each of ${id}'s entry points in exactly one new lane`;
    if (REPO_KINDS.includes(id)) throw new Refusal(`${id} reads the whole repo; it cannot be split`, `reopen --lane ${id}, or give-up --lane ${id} --reason "<one line>"`);
    if (splits.length < 2) throw new Refusal("a split makes at least two lanes", next);
    const seen = new Map();
    for (const s of splits) {
      if (!LANE_ID_RE.test(s.id) || REPO_KINDS.includes(s.id) || s.id === CLOSER_LANE) throw new Refusal(`--split ${s.id}: a free kebab-case name`, next);
      if (l.lanes.some((x) => x.id === s.id && x.id !== id) || splits.filter((t) => t.id === s.id).length > 1) throw new Refusal(`--split ${s.id}: that name is taken`, next);
      if (!s.entry_points.length) throw new Refusal(`--split ${s.id}: name its entry points`, next);
      for (const ep of s.entry_points) {
        if (!old.entry_points.includes(ep)) throw new Refusal(`--split ${s.id}: ${ep} is not one of ${id}'s entry points`, next);
        if (seen.has(ep)) throw new Refusal(`--split: ${ep} is in ${seen.get(ep)} and ${s.id}`, next);
        seen.set(ep, s.id);
      }
    }
    const left = old.entry_points.filter((ep) => !seen.has(ep));
    if (left.length) throw new Refusal(`--split: ${left.join(", ")} would be in no lane`, next);
    const made = splits.map((s) => ({ id: s.id, entry_points: [...s.entry_points], kinds: [...old.kinds], state: "pending", slot: newSlot(l, s.id), attempts: 1, reason: null, claims: null }));
    l.lanes.splice(at, 1, ...made);
    effects.mkSlots.push(...made.map((x) => x.slot));
  } else {
    const lane = l.lanes[at];
    lane.state = "pending";
    lane.slot = newSlot(l, id);
    lane.attempts += 1;
    lane.reason = null;
    lane.claims = null;
    effects.mkSlots.push(lane.slot);
  }
  effects.rmSlots.push(old.slot);
  clearBelowLanes(l, effects);
  const errors = structureErrors(l);
  if (errors.length) throw new Refusal(`not reopened:\n  ${errors.join("\n  ")}`, "status");
  return { ledger: sealed(l), effects };
}

/** Give a lane up: its claims dropped, its entry points shown as not read. Clears the batches and the join. */
export function giveUpLane(l0, id, reason) {
  refuseIn(l0, ["FINDING", "SETTLED", "READING", "READY", "JOINED"], "give-up");
  if (!oneLine(reason)) throw new Refusal("--reason takes one line saying why", `give-up --lane ${id} --reason "<one line>"`);
  const old = laneOf(l0, id);
  if (old.state === "given-up") return unchanged(l0);
  const l = plain(l0);
  const lane = laneOf(l, id);
  const effects = noEffects();
  lane.state = "given-up";
  lane.reason = reason;
  lane.claims = null;
  clearBelowLanes(l, effects);
  return { ledger: sealed(l), effects };
}

/**
 * The merge, worked out from the accepted lanes: one finding per kind and
 * sink. The first report (lanes by name, then line order) speaks; every lane
 * is credited and their evidence joined; ids stay unique. A closer look's one
 * finding is its merge. Returns { merged, across }.
 */
export function mergedOf(l) {
  if (l.kind === "closer") return { merged: [plain(l.closer.finding)], across: [] };
  const lanes = l.lanes.filter((x) => x.state === "accepted").sort((a, b) => sortStr(a.id, b.id));
  return mergeLanes(lanes.map((x) => ({ lane: x.id, findings: x.claims.findings })));
}

/** Merge lanes' findings by kind and sink. `lanes` is [{ lane, findings }]. Returns { merged, across }. */
export function mergeLanes(lanes) {
  const byFp = new Map();
  for (const { lane, findings } of [...lanes].sort((a, b) => sortStr(a.lane, b.lane))) {
    for (const f of findings) {
      const fp = fingerprintOf(f.kind, f.sink);
      const e = byFp.get(fp);
      if (!e) {
        byFp.set(fp, { ...plain(f), state: "suspected", lanes: [lane], fingerprint: fp });
        continue;
      }
      e.lanes = [...new Set([...e.lanes, lane])].sort(sortStr);
      const seen = new Set((e.evidence || []).map((x) => `${x.path}:${x.line ?? ""}`));
      for (const x of Array.isArray(f.evidence) ? f.evidence : []) {
        const k = `${x.path}:${x.line ?? ""}`;
        if (!seen.has(k)) {
          seen.add(k);
          e.evidence = [...(e.evidence || []), plain(x)];
        }
      }
    }
  }
  const ids = new Set();
  const merged = [...byFp.values()].map((e) => {
    let id = e.id;
    for (let n = 2; ids.has(id); n++) id = `${e.id}-${n}`;
    ids.add(id);
    return { ...e, id };
  });
  const across = merged.filter((f) => f.lanes.length > 1).map((f) => ({ fingerprint: f.fingerprint, lanes: f.lanes }));
  return { merged, across };
}

const findingsText = (list) => list.map((f) => JSON.stringify(f)).join("\n") + (list.length ? "\n" : "");

/** Each batch's input file for its reader, from the ledger. */
export function readerInputs(l) {
  if (!l.batches) return [];
  const byId = new Map(mergedOf(l).merged.map((f) => [f.id, f]));
  return l.batches.map((b) => ({ slot: b.slot, name: "findings.jsonl", text: findingsText(b.findings.map((x) => byId.get(x.id)).filter(Boolean)) }));
}

/** Batches from the merge: named ([{ id, items }]) or, with none named, eight a batch (one at the quick depth). */
function groupBatches(l, ids, named) {
  if (!named.length) {
    const size = l.depth === "quick" || l.kind === "closer" ? Math.max(ids.length, 1) : BATCH_SIZE;
    const out = [];
    for (let i = 0; i < ids.length; i += size) out.push({ id: `batch-${out.length + 1}`, items: ids.slice(i, i + size) });
    return out;
  }
  const next = "batches --batch <id>=<finding id>,... with every merged finding in exactly one batch";
  const listed = named.flatMap((b) => b.items);
  const unknown = listed.filter((x) => !ids.includes(x));
  const twice = listed.filter((x, i) => listed.indexOf(x) !== i);
  const left = ids.filter((x) => !listed.includes(x));
  if (unknown.length) throw new Refusal(`not merged findings: ${unknown.join(", ")}`, next);
  if (twice.length) throw new Refusal(`in two batches: ${[...new Set(twice)].join(", ")}`, next);
  if (left.length) throw new Refusal(`every merged finding is in a batch; not in one: ${left.join(", ")}`, next);
  for (const b of named) {
    if (!LANE_ID_RE.test(b.id)) throw new Refusal(`--batch ${b.id}: a batch's name is kebab-case`, next);
    if (named.filter((x) => x.id === b.id).length > 1) throw new Refusal(`--batch ${b.id}: named twice`, next);
    if (!b.items.length) throw new Refusal(`--batch ${b.id}: name its findings`, next);
  }
  if ((l.depth === "quick" || l.kind === "closer") && named.length > 1) throw new Refusal("the quick depth and a closer look have one second reader: one batch", next);
  const big = named.filter((b) => b.items.length > BATCH_SIZE).map((b) => b.id);
  if (l.depth === "standard" && big.length) throw new Refusal(`at most ${BATCH_SIZE} findings a batch: ${big.join(", ")}`, next);
  return named;
}

/**
 * Draw the batches from the merge (SETTLED). Each batch records, per finding,
 * its id, fingerprint and the digest of the merged finding, so a verdict can
 * only stand for the text its reader was given. Later, `batches` only writes
 * the readers' input files again.
 */
export function drawBatches(l0, named = []) {
  const p = phase(l0);
  if (["READING", "READY", "JOINED"].includes(p)) {
    if (named.length) {
      const drawn = JSON.stringify(l0.batches.map((b) => ({ id: b.id, items: b.findings.map((x) => x.id) })));
      if (drawn !== JSON.stringify(named.map((b) => ({ id: b.id, items: b.items })))) throw new Refusal("the batches are drawn already; they change only when a lane is reopened or given up", "status");
    }
    return { ledger: l0, effects: { ...noEffects(), inputs: readerInputs(l0) }, unchanged: true };
  }
  refuseIn(l0, ["SETTLED"], "batches");
  const { merged } = mergedOf(l0);
  const groups = groupBatches(l0, merged.map((f) => f.id), named);
  const l = plain(l0);
  const byId = new Map(merged.map((f) => [f.id, f]));
  l.batches = groups.map((g) => ({
    id: g.id,
    findings: g.items.map((fid) => ({ id: fid, fingerprint: byId.get(fid).fingerprint, digest: digestOf(byId.get(fid)) })),
    state: "pending",
    slot: newSlot(l, g.id),
    attempts: 1,
    reason: null,
    verdicts: null,
    verdicts_ignored: [],
  }));
  const ledger = sealed(l);
  return { ledger, effects: { ...noEffects(), mkSlots: ledger.batches.map((b) => b.slot), inputs: readerInputs(ledger) } };
}

/** A merged finding with its verdict joined in. */
function joinedLine(f, v, commit) {
  const { id, fingerprint, ...rest } = v;
  const line = { ...f, ...rest, id: f.id, fingerprint: f.fingerprint };
  if (line.severity === null || line.severity === undefined) delete line.severity;
  if (!line.commit && commit) line.commit = commit;
  return line;
}

/**
 * Accept a batch: its slot's verdicts.jsonl (text, or null when absent) holds
 * one valid verdict for every finding in the batch. Verdicts for findings
 * outside it are left out and listed.
 */
export function acceptBatch(l0, id, text) {
  refuseIn(l0, ["READING", "READY", "JOINED"], "accept --batch");
  const b0 = batchOf(l0, id);
  if (b0.state === "accepted") return unchanged(l0);
  if (b0.state === "given-up") throw new Refusal(`batch ${id} was given up (${b0.reason})`, `reopen --batch ${id}, to read it again`);
  const where = `slot ${b0.slot} verdicts.jsonl`;
  const errors = [];
  const ignored = [];
  const got = new Map();
  const byId = new Map(mergedOf(l0).merged.map((f) => [f.id, f]));
  if (text === null) errors.push(`${where}: missing`);
  else {
    const p = parseLines(text, where);
    errors.push(...p.errors);
    p.values.forEach((v, i) => {
      const at = `${where} line ${i + 1}`;
      if (!isPlain(v) || typeof v.id !== "string") return errors.push(`${at}: a verdict names its finding's id`);
      const item = b0.findings.find((x) => x.id === v.id);
      if (!item) return ignored.push(`${id}: ${v.id}`);
      if (got.has(v.id)) return errors.push(`${at}: a second verdict for ${v.id}; a finding has one`);
      if (v.fingerprint !== undefined && v.fingerprint !== null && v.fingerprint !== item.fingerprint) return errors.push(`${at}: ${v.id} is ${item.fingerprint}, not ${v.fingerprint}`);
      if (!VERDICTS.includes(v.state)) return errors.push(`${at}: ${v.id}: state must be one of ${VERDICTS.join(", ")}`);
      if (v.state === "confirmed" && !SEVERITIES.includes(v.severity)) return errors.push(`${at}: ${v.id}: a confirmed finding needs a severity (${SEVERITIES.join(", ")})`);
      if (v.state !== "confirmed" && v.severity !== undefined && v.severity !== null) return errors.push(`${at}: ${v.id}: only a confirmed finding is graded; ${/^[aeiou]/.test(v.state) ? "an" : "a"} ${v.state} one has no severity`);
      if (v.confidence !== undefined && v.confidence !== null && !CONFIDENCES.includes(v.confidence)) return errors.push(`${at}: ${v.id}: confidence must be one of ${CONFIDENCES.join(", ")}`);
      const kept = { id: v.id };
      for (const k of VERDICT_FIELDS) if (v[k] !== undefined && !(k === "severity" && v[k] === null)) kept[k] = v[k];
      const c = checkFinding(joinedLine(byId.get(v.id), kept, l0.commit), `${at} (${v.id})`);
      if (c.errors.length) return errors.push(...c.errors);
      got.set(v.id, kept);
    });
    const missing = b0.findings.filter((x) => !got.has(x.id)).map((x) => x.id);
    if (missing.length && !errors.length) errors.push(`${where}: no verdict for ${missing.join(", ")}`);
  }
  if (errors.length) throw new Refusal(`batch ${id} not accepted; nothing changed:\n  ${errors.join("\n  ")}`, batchNext(id));
  const l = plain(l0);
  const b = batchOf(l, id);
  b.state = "accepted";
  b.verdicts = b.findings.map((x) => got.get(x.id));
  b.verdicts_ignored = ignored;
  return { ledger: sealed(l), effects: noEffects() };
}

/** Clear the join. */
function clearJoin(l, effects) {
  if (l.joined) effects.clearOutputs = true;
  l.joined = null;
}

/** Reopen a batch: pending in a new slot, its verdicts dropped. Clears the join. */
export function reopenBatch(l0, id) {
  refuseIn(l0, ["READING", "READY", "JOINED"], "reopen --batch");
  const old = batchOf(l0, id);
  const l = plain(l0);
  const b = batchOf(l, id);
  const effects = noEffects();
  b.state = "pending";
  b.slot = newSlot(l, id);
  b.attempts += 1;
  b.reason = null;
  b.verdicts = null;
  b.verdicts_ignored = [];
  effects.mkSlots.push(b.slot);
  effects.rmSlots.push(old.slot);
  clearJoin(l, effects);
  const ledger = sealed(l);
  effects.inputs = readerInputs(ledger).filter((x) => x.slot === b.slot);
  return { ledger, effects };
}

/** Give a batch up: its findings stay suspected, not challenged. Clears the join. */
export function giveUpBatch(l0, id, reason) {
  refuseIn(l0, ["READING", "READY", "JOINED"], "give-up --batch");
  if (!oneLine(reason)) throw new Refusal("--reason takes one line saying why", `give-up --batch ${id} --reason "<one line>"`);
  const old = batchOf(l0, id);
  if (old.state === "given-up") return unchanged(l0);
  const l = plain(l0);
  const b = batchOf(l, id);
  const effects = noEffects();
  b.state = "given-up";
  b.reason = reason;
  b.verdicts = null;
  b.verdicts_ignored = [];
  clearJoin(l, effects);
  return { ledger: sealed(l), effects };
}

/**
 * End the run early (join --end): every pending lane and batch given up with
 * the reason; batches never drawn are drawn and given up, so every merged
 * finding is stored as not challenged.
 */
export function endRun(l0, reason) {
  refuseIn(l0, ["FINDING", "SETTLED", "READING", "READY", "JOINED"], "join --end");
  if (!oneLine(reason)) throw new Refusal("--end takes one line saying why the run ends here", 'join --end "<one line>"');
  let l = plain(l0);
  let changed = false;
  for (const lane of l.lanes)
    if (lane.state === "pending") {
      Object.assign(lane, { state: "given-up", reason, claims: null });
      changed = true;
    }
  if (l.batches === null) {
    l = plain(drawBatches(sealed(l)).ledger);
    for (const b of l.batches) Object.assign(b, { state: "given-up", reason });
    if (l.batches.length) changed = true;
  } else
    for (const b of l.batches)
      if (b.state === "pending") {
        Object.assign(b, { state: "given-up", reason });
        changed = true;
      }
  if (!changed) return unchanged(l0);
  l.ended = reason;
  const effects = noEffects();
  clearJoin(l, effects);
  return { ledger: sealed(l), effects };
}

/**
 * What join checks before it writes (I3 to I6): the structure, every worker
 * settled, the batches equal to the merge worked out again, and a valid
 * verdict per finding in every accepted batch. Returns errors.
 */
export function invariants(l) {
  const errors = [...structureErrors(l)];
  const pendingLanes = l.lanes.filter((x) => x.state === "pending").map((x) => x.id);
  if (pendingLanes.length) errors.push(`lanes not settled: ${pendingLanes.join(", ")}`);
  if (l.batches === null) {
    errors.push("no batches drawn");
    return errors;
  }
  const pendingBatches = l.batches.filter((b) => b.state === "pending").map((b) => b.id);
  if (pendingBatches.length) errors.push(`batches not settled: ${pendingBatches.join(", ")}`);
  const { merged } = mergedOf(l);
  const want = merged.map((f) => `${f.id}\n${f.fingerprint}\n${digestOf(f)}`).sort(sortStr);
  const have = l.batches.flatMap((b) => b.findings.map((x) => `${x.id}\n${x.fingerprint}\n${x.digest}`)).sort(sortStr);
  if (JSON.stringify(want) !== JSON.stringify(have)) errors.push("the batches do not hold exactly the findings the accepted lanes reported");
  const byId = new Map(merged.map((f) => [f.id, f]));
  for (const b of l.batches.filter((x) => x.state === "accepted")) {
    if (!Array.isArray(b.verdicts) || b.verdicts.length !== b.findings.length) {
      errors.push(`batch ${b.id}: not one verdict per finding`);
      continue;
    }
    b.findings.forEach((x, i) => {
      const v = b.verdicts[i];
      if (!v || v.id !== x.id || !VERDICTS.includes(v.state)) return errors.push(`batch ${b.id}: no valid verdict for ${x.id}`);
      if ((v.state === "confirmed") !== SEVERITIES.includes(v.severity)) errors.push(`batch ${b.id}: ${x.id}: a grade only, and always, on a confirmed finding`);
      const f = byId.get(x.id);
      if (f) errors.push(...checkFinding(joinedLine(f, v, l.commit), `batch ${b.id} ${x.id}`).errors);
    });
  }
  return errors;
}

/** Record the join: the end time and the map against the scope, kept if already recorded. */
export function markJoined(l0, endedAt, map) {
  refuseIn(l0, ["READY", "JOINED"], "join");
  if (l0.joined) return unchanged(l0);
  const errors = invariants(l0);
  if (errors.length) throw new Refusal(`not joined:\n  ${errors.join("\n  ")}`, "status");
  const l = plain(l0);
  const end = parseTime(endedAt) < parseTime(l.started_at) ? l.started_at : endedAt;
  l.joined = { ended_at: end, map: l.kind === "closer" ? null : map };
  return { ledger: sealed(l), effects: noEffects() };
}

// ---------------------------------------------------------------------------
// What a run says: coverage, fullness, the five files

/** The lanes' coverage as the run keeps it: accepted lanes' claims; a given-up lane's pairs as `not`. */
function laneCoverageOf(l) {
  return l.lanes
    .filter((x) => x.state !== "pending")
    .map((x) =>
      x.state === "accepted"
        ? { lane: x.id, entry_points: x.claims.coverage }
        : { lane: x.id, entry_points: x.entry_points.map((ep) => ({ node: ep, kinds: Object.fromEntries(x.kinds.map((k) => [k, "not"])), notes: `lane given up: ${x.reason}` })) },
    );
}

/** The coverage counts and the signs, for a ledger and the map compared with it. */
export function fullnessOf(l, map) {
  const entryPoints = l.scope.entry_points.map((e) => e.id);
  const cov = countCoverage(entryPoints, laneCoverageOf(l), readKinds(l), l.lanes);
  const givenUp = l.lanes.some((x) => x.state === "given-up") || (l.batches || []).some((b) => b.state === "given-up") || l.ended !== null;
  const f = isFull({ depth: l.depth, narrowed: l.narrow !== null, entryPoints, mapMatches: l.kind === "audit" && mapMatches(map), givenUp, cov });
  return { entryPoints, cov, ...f };
}

/** The findings.jsonl lines: each merged finding with its verdict, or as not challenged. */
function findingLines(l) {
  const byId = new Map(mergedOf(l).merged.map((f) => [f.id, f]));
  const lines = [];
  for (const b of l.batches || [])
    b.findings.forEach((x, i) => {
      const f = byId.get(x.id);
      if (b.state === "accepted") lines.push(joinedLine(f, b.verdicts[i], l.commit));
      else lines.push(joinedLine(f, { id: f.id, state: "suspected", reason: `not challenged: ${b.reason}` }, l.commit));
    });
  const sev = (f) => (f.state === "confirmed" ? SEVERITIES.indexOf(f.severity) : 0);
  return lines.sort((a, b) => RANK[a.state] - RANK[b.state] || sev(a) - sev(b) || sortStr(a.id, b.id));
}

/** summary.md: the coverage line first (a closer look's own line); never "secure" or "passed". */
export function summaryText({ l, cov, findings, across, notes, map }) {
  const n = (s) => findings.filter((f) => f.state === s);
  const confirmed = n("confirmed");
  const unclear = n("unclear");
  const unchallenged = n("suspected");
  const lines = [];
  if (l.kind === "closer") {
    const f = findings[0];
    const state = !f ? "not read" : f.state === "suspected" ? "not challenged" : `${f.state}${f.severity ? `, ${f.severity}` : ""}`;
    lines.push(`A closer look at ${l.closer.finding.id} (${l.closer.fingerprint}) at ${l.commit}: ${state}.`, "It re-read one finding and checked no entry point.");
  } else {
    const total = l.scope.entry_points.length;
    lines.push(
      `Checked ${cov.checked.length} of ${total} entry points at ${l.commit}, ${l.depth} depth${l.depth === "quick" ? " (access control only)" : ""}${l.narrow ? ` (${l.narrow})` : ""}.`,
      cov.partly.length ? `Partly read (${cov.partly.length}): ${cov.partly.map((id) => `${id} (${cov.partlyWhat[id].join(", ")})`).join("; ")}` : "Partly read: none",
      cov.notChecked.length ? `Not checked (${cov.notChecked.length}): ${cov.notChecked.join(", ")}` : "Not checked: none",
    );
    if (l.depth === "standard") lines.push(`Whole repo: ${REPO_KINDS.map((k) => `${k} ${cov.repoKinds[k]}`).join(", ")}`);
    const gone = l.lanes.filter((x) => x.state === "given-up");
    if (gone.length)
      lines.push(
        `Given up (${gone.length}): ${gone.map((x) => (REPO_KINDS.includes(x.id) ? `${x.id}, the whole repo: ${x.reason}` : `${x.id}, ${x.entry_points.length} entry point${x.entry_points.length === 1 ? "" : "s"} (${x.entry_points.join(", ")}): ${x.reason}`)).join("; ")}.`,
      );
    if (map && !map.readable) lines.push("The map could not be read again at the end of the run, so the run is not full.");
    else if (map && (map.added.length || map.removed.length || map.changed.length))
      lines.push(
        `The map changed during the run (${[map.added.length ? `added: ${map.added.join(", ")}` : "", map.removed.length ? `removed: ${map.removed.join(", ")}` : "", map.changed.length ? `paths changed: ${map.changed.join(", ")}` : ""].filter(Boolean).join("; ")}), so the run is not full.`,
      );
    const ignored = l.lanes.flatMap((x) => (x.claims ? x.claims.marks_ignored : []));
    if (ignored.length) lines.push(`Marks not counted, for an entry point or kind another lane owns (${ignored.length}): ${ignored.join("; ")}`);
  }
  lines.push("", `${confirmed.length} confirmed · ${unclear.length} unclear, would need the running app · ${n("refuted").length} disproved and dropped${unchallenged.length ? ` · ${unchallenged.length} not challenged` : ""}`, "");
  if (confirmed.length === 0) lines.push("Nothing confirmed in what was checked.");
  for (const s of SEVERITIES) {
    const at = confirmed.filter((f) => f.severity === s);
    if (!at.length) continue;
    lines.push(`${s[0].toUpperCase()}${s.slice(1)}`);
    for (const f of at) lines.push(`  ${f.id}   ${f.title}`);
  }
  if (unclear.length) {
    lines.push("Unclear");
    for (const f of unclear) lines.push(`  ${f.id}   ${f.title}. Would settle it: ${f.would_settle || "not said"}`);
  }
  if (unchallenged.length) lines.push(`Not challenged (${unchallenged.length}): ${unchallenged.map((f) => f.id).join(", ")}. These are suspicions, not findings.`);
  if (across.length) lines.push("", "Reached through more than one door (the strongest signal):", ...across.map((a) => `  ${a.fingerprint}   ${a.lanes.join(", ")}`));
  lines.push("", `Hardening notes: ${notes} (notes.jsonl; not findings, and not graded).`);
  lines.push("", "Nothing here says the app is safe. It says what a careful reading found.");
  return lines.join("\n") + "\n";
}

/**
 * The run's five files, made from a joined ledger only, so a second join gives
 * the same bytes. Returns { files: { "run.json": text, ... }, counts }.
 */
export function outputsOf(l) {
  if (!l.joined) throw new Refusal("the run is not joined", "join");
  const map = l.joined.map;
  const { entryPoints, cov, full, missing } = fullnessOf(l, map);
  const findings = findingLines(l);
  const { across } = mergedOf(l);
  const notes = l.lanes.filter((x) => x.state === "accepted").flatMap((x) => x.claims.notes);
  const coverage = { lanes: l.kind === "closer" ? [] : laneCoverageOf(l) };
  const run = {
    version: 1,
    id: l.run,
    source: SOURCE,
    repo: l.repo,
    commit: l.commit,
    depth: l.depth,
    scope: l.narrow !== null ? { full: false, note: l.narrow } : { full },
    started_at: l.started_at,
    ended_at: l.joined.ended_at,
  };
  const summary = summaryText({ l, cov, findings, across, notes: notes.length, map });
  const files = {
    "findings.jsonl": findingsText(findings),
    "coverage.json": JSON.stringify(coverage, null, 2) + "\n",
    "notes.jsonl": notes.map((x) => JSON.stringify(x)).join("\n") + (notes.length ? "\n" : ""),
    "summary.md": summary,
    "run.json": JSON.stringify(run, null, 2) + "\n",
  };
  const count = (s) => findings.filter((f) => f.state === s).length;
  const counts = {
    run: l.run,
    first_line: summary.split("\n")[0],
    checked: l.kind === "closer" ? 0 : cov.checked.length,
    total: entryPoints.length,
    partly: l.kind === "closer" ? [] : cov.partly,
    not_checked: l.kind === "closer" ? [] : cov.notChecked,
    confirmed: count("confirmed"),
    unclear: count("unclear"),
    refuted: count("refuted"),
    not_challenged: count("suspected"),
    by_severity: Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.state === "confirmed" && f.severity === s).length])),
    marks_ignored: l.lanes.flatMap((x) => (x.claims ? x.claims.marks_ignored : [])),
    verdicts_ignored: (l.batches || []).flatMap((b) => b.verdicts_ignored),
    missing_signs: missing,
    full: run.scope.full,
  };
  return { files, counts };
}
