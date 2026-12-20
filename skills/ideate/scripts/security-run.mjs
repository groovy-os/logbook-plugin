#!/usr/bin/env node
// The security audit's run folder: the mechanical steps between the workers'
// reports and the findings store. Scripts own the structure of a run (the
// scope, which lane owns which entry point and kind, which batch reads which
// finding, what was merged from what); agents write only claims (a finder's
// findings, coverage marks and notes, a second reader's verdicts), and a claim
// counts only from the lane or batch the structure assigned it to. No
// dependencies.
//
//   node security-run.mjs server
//       the Logbook server whose folder the findings go under: the address in
//       the person's logbook MCP entry (serverFor); prints server=, from= and
//       maybe note=; never a key
//   node security-run.mjs draw-lanes <run folder> --depth quick|standard --lane <id>=<entry point>,...
//       [--partial [--kinds <kind>,...]]
//       work/scope.json -> work/lanes.json: each lane's entry points and kinds
//       (the depth's kinds), and at the standard depth the two whole-repo lanes;
//       with --partial, only the lanes named (and the kinds named)
//   node security-run.mjs closer <run folder> --from <first run folder> --finding <id>
//       a Look closer run: work/lanes.json with one lane, closer-look, and
//       work/findings/closer-look.jsonl, the finding copied from the first
//       run's findings.jsonl without its verdict
//   node security-run.mjs merge-lanes <run folder>
//       work/findings/<lane>.jsonl -> work/merged.jsonl, one finding per kind and
//       sink, and work/merge.json: each lane's findings file by hash with the
//       ids it reported, merged.jsonl's hash, and what each merged finding was
//       merged from
//   node security-run.mjs draw-batches <run folder> [--batch <id>=<finding id>,...]...
//       work/merged.jsonl -> work/batches.json: which second reader reads
//       which finding (without --batch: batches of eight in order; one batch at
//       the quick depth)
//   node security-run.mjs join <run folder> --repo <owner/name> --commit <sha>
//       --depth quick|standard --started-at <time> [--partial <note>]
//       the run's files: run.json, findings.jsonl, coverage.json, notes.jsonl
//       and summary.md; prints the counts as JSON
//   node security-run.mjs triage <run folder> [--also <run id>]...
//       the findings to triage, from the board's findings.json and triage.json:
//       every entry whose runs hold this run (or an --also run), whoever
//       reported it last; prints JSON, naming any --also run not in the store
//
// The rule for a checked entry point and a full run is in
// skills/ideate/references/security/audit.md (and the contract): an entry
// point is checked only by marks from the lane that owns each of its kinds;
// a run is full only when every sign in FULL_SIGNS says yes. join refuses a
// run whose structure is broken or would lose a finding.
//
// Exit codes: 0 done, 1 refused (nothing written, except that join tightens
// the run folder's file modes first), 3 could not run (a missing or bad
// argument, a missing input file: run the step that writes it).

import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KIND_RE,
  SEVERITIES,
  checkCoverage,
  checkFinding,
  checkKept,
  checkNotes,
  checkRun,
  checkTriage,
  KEPT_FILE,
  RUN_ID_RE,
  TRIAGE_FILE,
  fingerprintOf,
  isTime,
  parseSink,
} from "../../_shared/scripts/security-rules.mjs";
import { writeWhole } from "../../_shared/scripts/security-store.mjs";
import { DEFAULT_ORIGIN, originOf, validKey } from "../../harness/scripts/harness-rules.mjs";
import { readMcpConfig } from "../../harness/scripts/harness-io.mjs";
import { scopeFromMap } from "./security-scope.mjs";

const USAGE = `usage:
  node security-run.mjs server
  node security-run.mjs draw-lanes <run folder> --depth quick|standard --lane <id>=<entry point>,<entry point>... [--partial [--kinds <kind>,...]]
  node security-run.mjs closer <run folder> --from <first run folder> --finding <id>
  node security-run.mjs merge-lanes <run folder>
  node security-run.mjs draw-batches <run folder> [--batch <id>=<finding id>,<finding id>...]...
  node security-run.mjs join <run folder> --repo <owner/name> --commit <sha> --depth quick|standard --started-at <time> [--partial <note>]
  node security-run.mjs triage <run folder> [--also <run id>]...`;

export const SOURCE = "logbook-audit";
/** The verdict states a second reader may give. */
const VERDICTS = ["confirmed", "unclear", "refuted"];
/** How findings.jsonl is ordered: confirmed first, then unclear, then refuted. */
const RANK = { confirmed: 0, unclear: 1, refuted: 2 };
/** Keys a finder may not set: a grade is the second reader's. */
const GRADE_KEYS = ["severity", "confidence"];
/** The kinds a door lane reads on each of its entry points (references/security/kinds/). */
export const DOOR_KINDS = ["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound", "money", "agent-surfaces", "files-and-storage"];
/** The kinds a whole-repo lane reads, on the node "*"; each lane is named after its kind. */
export const REPO_KINDS = ["secrets-and-config", "dependencies"];
export const WHOLE_REPO = "*";
/** What each depth reads on an entry point. Quick: access control only. */
export const DEPTH_KINDS = { quick: ["access-control"], standard: DOOR_KINDS };
/** Kinds that always apply to an entry point: never n/a. */
export const NEVER_NA = ["access-control", "sign-in-and-sessions"];
/** A lane's or a batch's id: kebab-case; it names the lane's or batch's files. */
export const LANE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The one lane of a Look closer run. */
export const CLOSER_LANE = "closer-look";
/** At most this many findings per second reader at the standard depth. */
export const BATCH_SIZE = 8;
/** How bad a mark is: within one lane the worse of two marks for a pair counts. */
const STATUS_RANK = { examined: 4, "n/a": 3, partly: 2, not: 1, "n/a without a reason": 0, "n/a, but it always applies": 0 };
/** The verdict keys a closer look drops from the finding it copies. */
const VERDICT_KEYS = ["state", "severity", "confidence", "checked", "reason", "would_settle"];

class CannotRun extends Error {}
class Refused extends Error {}

// ---------------------------------------------------------------------------
// Pure steps (the tests drive most of them through the command line)

/**
 * Merge the lanes' findings: one per kind and sink. The first report (lanes by
 * name, then line order) speaks; every lane is credited and the evidence of all
 * is joined. `lanes` is [{ lane, findings: [...] }]. Returns { merged,
 * errors, across, reported, accounted }: across lists the fingerprints more
 * than one lane reached; accounted maps each merged id to the reports
 * ("<lane>/<id>") it came from, so join can prove none was lost.
 */
export function mergeLanes(lanes) {
  const errors = [];
  const byFp = new Map();
  let reported = 0;
  for (const { lane, findings } of [...lanes].sort((a, b) => (a.lane < b.lane ? -1 : a.lane > b.lane ? 1 : 0))) {
    findings.forEach((f, i) => {
      reported++;
      const where = `${lane} line ${i + 1}${f && typeof f.id === "string" ? ` (${f.id})` : ""}`;
      if (!f || typeof f !== "object") return errors.push(`${where}: not a JSON object`);
      if (!parseSink(f.sink)) return errors.push(`${where}: every finding names its sink, <repo path>#<function>, where the check is missing; send it back to the lane's finder`);
      if (!KIND_RE.test(f.kind || "")) return errors.push(`${where}: kind must be lower-case letters, digits and -`);
      const fp = fingerprintOf(f.kind, f.sink);
      const own = { ...f };
      for (const k of GRADE_KEYS) delete own[k];
      const lanesOf = [...new Set([...(Array.isArray(f.lanes) ? f.lanes : []), lane])];
      const e = byFp.get(fp);
      if (!e) {
        byFp.set(fp, { ...own, state: "suspected", lanes: lanesOf, fingerprint: fp, reports: [`${lane}/${f.id}`] });
        return;
      }
      e.lanes = [...new Set([...e.lanes, ...lanesOf])].sort();
      const seen = new Set((e.evidence || []).map((x) => `${x.path}:${x.line ?? ""}`));
      for (const x of Array.isArray(f.evidence) ? f.evidence : []) {
        const k = `${x.path}:${x.line ?? ""}`;
        if (!seen.has(k)) {
          seen.add(k);
          e.evidence = [...(e.evidence || []), x];
        }
      }
      e.reports.push(`${lane}/${f.id}`);
    });
  }
  // Ids stay unique: a second finding under a taken id gets a suffix.
  const ids = new Set();
  const accounted = {};
  const merged = [...byFp.values()].map((e) => {
    let id = e.id;
    for (let n = 2; ids.has(id); n++) id = `${e.id}-${n}`;
    ids.add(id);
    const { reports, ...rest } = e;
    const out = { ...rest, id, lanes: [...e.lanes].sort() };
    if (reports.length > 1) out.merged_from = reports;
    accounted[id] = reports;
    return out;
  });
  for (const f of merged) {
    const c = checkFinding(f, `merged ${f.id}`);
    errors.push(...c.errors);
  }
  const across = merged.filter((f) => f.lanes.length > 1).map((f) => ({ fingerprint: f.fingerprint, lanes: f.lanes }));
  return { merged, errors, across, reported, accounted };
}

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
function markOf(kind, status, notes) {
  if (status !== "n/a") return status;
  if (NEVER_NA.includes(kind)) return "n/a, but it always applies";
  return naReason(notes, kind) ? "n/a" : "n/a without a reason";
}

/**
 * The coverage line's numbers, by the rule in audit.md. `drawn` is
 * lanes.json's lanes: a mark for an entry point and a kind counts only from
 * the lane drawn with that pair; any other mark is ignored and reported. A
 * pair its lane did not list is not read ("not listed"); a pair no lane was
 * drawn with is "not drawn". Returns { checked, partly, partlyWhat,
 * notChecked, repoKinds, ignored }.
 */
export function countCoverage(entryPoints, laneCov, depth, drawn) {
  const kinds = DEPTH_KINDS[depth] || DOOR_KINDS;
  const owner = new Map();
  for (const l of Array.isArray(drawn) ? drawn : []) for (const ep of l.entry_points) for (const k of l.kinds) owner.set(`${ep}\n${k}`, l.id);
  const marks = new Map();
  const ignored = [];
  for (const c of Array.isArray(laneCov) ? laneCov : []) {
    for (const ep of Array.isArray(c?.entry_points) ? c.entry_points : []) {
      if (typeof ep?.node !== "string" || !ep.kinds || typeof ep.kinds !== "object") continue;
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
    if (kinds.every((k) => read(id, k))) checked.push(id);
    else if (Object.values(marks.get(id) || {}).some((m) => m === "examined" || m === "partly" || m === "n/a")) {
      partly.push(id);
      partlyWhat[id] = kinds.filter((k) => !read(id, k)).map((k) => `${k} ${markFor(id, k)}`);
    } else notChecked.push(id);
  }
  const repoKinds = Object.fromEntries(REPO_KINDS.map((k) => [k, markFor(WHOLE_REPO, k)]));
  return { checked, partly, partlyWhat, notChecked, repoKinds, ignored };
}

/**
 * The signs of a full run, in order. Each reads the evidence join gathered and
 * says yes only when the sign is there and right; anything missing or throwing
 * is a no. Structure that is broken, or a merge that would lose a finding, is
 * not a sign: join refuses it outright. Evidence: { depth, partial,
 * entryPoints, scopeMatchesMap, cov }.
 */
const SIGNS = [
  ["standard-depth", (e) => e.depth === "standard"],
  ["not-narrowed", (e) => "partial" in e && e.partial === undefined],
  ["scope-has-entry-points", (e) => Array.isArray(e.entryPoints) && e.entryPoints.length > 0],
  ["scope-matches-map", (e) => e.scopeMatchesMap === true],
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

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const strings = (x) => Array.isArray(x) && x.every((s) => typeof s === "string" && s.length > 0);
const closedKeys = (v, keys, at, bad) => {
  for (const k of Object.keys(v)) if (!keys.includes(k)) bad(`${at}${k}: not a key here (${keys.join(", ")})`);
};

/**
 * work/lanes.json, as draw-lanes or closer writes it: { depth, lanes: [{ id,
 * entry_points, kinds }] }, closed keys. A door lane: entry points from the
 * scope, each in one lane only, kinds from DOOR_KINDS (both lists empty only
 * for the closer-look lane). A whole-repo lane: named after its kind, ["*"],
 * [its kind]. Returns { errors, depth, lanes }.
 */
export function checkLanesRecord(v, scopeIds) {
  const errors = [];
  const bad = (m) => errors.push(`work/lanes.json ${m}`);
  if (!isPlain(v)) return { errors: ["work/lanes.json: must be an object { depth, lanes }, as draw-lanes writes it"] };
  closedKeys(v, ["depth", "lanes"], "", bad);
  if (!["quick", "standard"].includes(v.depth)) bad("depth: must be quick or standard");
  if (!Array.isArray(v.lanes) || v.lanes.length === 0) {
    bad("lanes: must be a list of at least one lane");
    return { errors };
  }
  const ids = new Set();
  const owned = new Map();
  v.lanes.forEach((l, i) => {
    const at = `lanes[${i}]`;
    if (!isPlain(l)) return bad(`${at}: must be an object { id, entry_points, kinds }`);
    closedKeys(l, ["id", "entry_points", "kinds"], `${at}.`, bad);
    if (typeof l.id !== "string" || !LANE_ID_RE.test(l.id)) return bad(`${at}.id: a lane's name, kebab-case`);
    if (ids.has(l.id)) bad(`${at}.id: ${l.id} is listed twice`);
    ids.add(l.id);
    if (!strings(l.entry_points) || !strings(l.kinds)) return bad(`${at}: entry_points and kinds are lists of names`);
    if (REPO_KINDS.includes(l.id)) {
      if (l.entry_points.length !== 1 || l.entry_points[0] !== WHOLE_REPO) bad(`${at}.entry_points: the ${l.id} lane reads the whole repo, ["*"]`);
      if (l.kinds.length !== 1 || l.kinds[0] !== l.id) bad(`${at}.kinds: the ${l.id} lane reads its own kind, ["${l.id}"]`);
      return;
    }
    if ((l.entry_points.length === 0) !== (l.kinds.length === 0) || (l.entry_points.length === 0 && l.id !== CLOSER_LANE)) bad(`${at}: a lane has entry points and kinds (only ${CLOSER_LANE} has neither)`);
    for (const k of l.kinds) if (!DOOR_KINDS.includes(k)) bad(`${at}.kinds: ${k} is not a door kind`);
    for (const ep of l.entry_points) {
      if (ep === WHOLE_REPO) bad(`${at}.entry_points: "*" belongs to the whole-repo lanes`);
      else if (scopeIds && !scopeIds.includes(ep)) bad(`${at}.entry_points: ${ep} is not an entry point in work/scope.json`);
      else if (owned.has(ep)) bad(`${at}.entry_points: ${ep} is already in lane ${owned.get(ep)}; an entry point is in one lane`);
      else owned.set(ep, l.id);
    }
  });
  return errors.length ? { errors } : { errors, depth: v.depth, lanes: v.lanes };
}

/** work/merge.json, as merge-lanes writes it. Returns { errors, record }. */
function checkMergeRecord(v) {
  const errors = [];
  const bad = (m) => errors.push(`work/merge.json ${m}; run merge-lanes again`);
  if (!isPlain(v)) return { errors: ["work/merge.json: must be an object, as merge-lanes writes it; run merge-lanes again"] };
  closedKeys(v, ["lanes", "merged_sha256", "findings"], "", bad);
  const hex = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
  if (!hex(v.merged_sha256)) bad("merged_sha256: must be a sha256");
  if (!isPlain(v.lanes) || !Object.values(v.lanes).every((l) => isPlain(l) && hex(l.sha256) && Array.isArray(l.ids) && l.ids.every((x) => typeof x === "string"))) bad("lanes: must map each lane to { sha256, ids }");
  if (!isPlain(v.findings) || !Object.values(v.findings).every(strings)) bad("findings: must map each merged id to the reports it came from");
  return errors.length ? { errors } : { errors, record: v };
}

/** work/batches.json, as draw-batches writes it. Returns { errors, batches }. */
function checkBatchesRecord(v) {
  const errors = [];
  const bad = (m) => errors.push(`work/batches.json ${m}`);
  if (!isPlain(v) || !Array.isArray(v.batches)) return { errors: ["work/batches.json: must be { batches: [...] }, as draw-batches writes it"] };
  closedKeys(v, ["batches"], "", bad);
  const ids = new Set();
  const seen = new Set();
  v.batches.forEach((b, i) => {
    const at = `batches[${i}]`;
    if (!isPlain(b)) return bad(`${at}: must be an object { id, findings }`);
    closedKeys(b, ["id", "findings"], `${at}.`, bad);
    if (typeof b.id !== "string" || !LANE_ID_RE.test(b.id) || ids.has(b.id)) bad(`${at}.id: a batch's name, kebab-case, once`);
    ids.add(b.id);
    if (!strings(b.findings) || b.findings.length === 0) return bad(`${at}.findings: a list of finding ids`);
    for (const f of b.findings) {
      if (seen.has(f)) bad(`${at}.findings: ${f} is in two batches`);
      seen.add(f);
    }
  });
  return errors.length ? { errors } : { errors, batches: v.batches };
}

/** work/scope.json, as security-scope.mjs --into writes it. Returns { errors, entryPoints, scope }. */
function checkScope(v) {
  if (!isPlain(v) || !Array.isArray(v.entry_points)) return { errors: ["work/scope.json: must be security-scope.mjs's output, with a list entry_points"] };
  const ids = v.entry_points.map((e) => e?.id);
  if (!ids.every((id) => typeof id === "string" && id.length > 0)) return { errors: ["work/scope.json: every entry point has an id"] };
  if (new Set(ids).size !== ids.length) return { errors: ["work/scope.json: an entry point is listed twice"] };
  return { errors: [], entryPoints: ids, scope: v };
}

/** Whether the scope is the map's whole scope as it stands: read the map again at the recorded root. */
function scopeMatchesMap(scope) {
  if (typeof scope.root !== "string" || !scope.root) return false;
  try {
    const now = scopeFromMap(join(scope.root, ".logbook", "map"));
    return JSON.stringify(now.entry_points) === JSON.stringify(scope.entry_points);
  } catch {
    return false;
  }
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Join merged findings with their verdicts. Returns { findings, errors }. */
export function joinVerdicts(merged, verdicts, commit) {
  const errors = [];
  const byId = new Map();
  for (const v of verdicts) {
    if (!v || typeof v.id !== "string") {
      errors.push("a verdict with no id");
      continue;
    }
    if (!merged.some((f) => f.id === v.id)) errors.push(`verdict for ${v.id}: not a merged finding`);
    else if (byId.has(v.id)) errors.push(`${v.id}: two verdicts; a finding has one`);
    else byId.set(v.id, v);
  }
  const findings = [];
  for (const f of merged) {
    const v = byId.get(f.id);
    if (!v) {
      errors.push(`${f.id}: no verdict; every finding goes to a second reader before it is shown`);
      continue;
    }
    if (!VERDICTS.includes(v.state)) {
      errors.push(`${f.id}: verdict state must be one of ${VERDICTS.join(", ")}`);
      continue;
    }
    if (v.state === "confirmed" && !SEVERITIES.includes(v.severity)) errors.push(`${f.id}: a confirmed finding needs a severity (${SEVERITIES.join(", ")})`);
    if (v.state !== "confirmed" && v.severity !== undefined && v.severity !== null) errors.push(`${f.id}: only a confirmed finding is graded; a ${v.state} one has no severity`);
    const { id, fingerprint, ...verdictKeys } = v;
    const line = { ...f, ...verdictKeys, id: f.id, fingerprint: f.fingerprint };
    if (line.severity === null || line.severity === undefined) delete line.severity;
    if (!line.commit && commit) line.commit = commit;
    findings.push(line);
  }
  const sev = (f) => (f.state === "confirmed" ? SEVERITIES.indexOf(f.severity) : 0);
  findings.sort((a, b) => RANK[a.state] - RANK[b.state] || sev(a) - sev(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { findings, errors };
}

/** summary.md: the coverage line first; never "secure" or "passed". */
export function summaryText({ cov, total, commit, depth, partial, findings, across, notes }) {
  const n = (s) => findings.filter((f) => f.state === s);
  const confirmed = n("confirmed");
  const unclear = n("unclear");
  const lines = [
    `Checked ${cov.checked.length} of ${total} entry points at ${commit || "an unknown commit"}, ${depth} depth${depth === "quick" ? " (access control only)" : ""}${partial ? ` (${partial})` : ""}.`,
    cov.partly.length ? `Partly read (${cov.partly.length}): ${cov.partly.map((id) => `${id} (${cov.partlyWhat[id].join(", ")})`).join("; ")}` : "Partly read: none",
    cov.notChecked.length ? `Not checked (${cov.notChecked.length}): ${cov.notChecked.join(", ")}` : "Not checked: none",
  ];
  if (depth === "standard") lines.push(`Whole repo: ${REPO_KINDS.map((k) => `${k} ${cov.repoKinds[k]}`).join(", ")}`);
  if (cov.ignored.length) lines.push(`Marks not counted, from a lane not drawn with that entry point and kind (${cov.ignored.length}): ${cov.ignored.join("; ")}`);
  lines.push("", `${confirmed.length} confirmed · ${unclear.length} unclear, would need the running app · ${n("refuted").length} disproved and dropped`, "");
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
  if (across.length) lines.push("", "Reached through more than one door (the strongest signal):", ...across.map((a) => `  ${a.fingerprint}   ${a.lanes.join(", ")}`));
  lines.push("", `Hardening notes: ${notes} (notes.jsonl; not findings, and not graded).`);
  lines.push("", "Nothing here says the app is safe. It says what a careful reading found.");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Disk

function parseArgs(args, flags) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (!flags.includes(name)) throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
    if (eq > 0) out[name] = a.slice(eq + 1);
    else if (i + 1 < args.length) out[name] = args[++i];
    else throw new CannotRun(`--${name} needs a value\n${USAGE}`);
  }
  return out;
}

/** The git working tree holding `dir`, or null: findings never go into a repo. */
function refuseGitTree(dir) {
  let d = realpathSync(dir);
  for (;;) {
    try {
      lstatSync(join(d, ".git"));
      throw new Refused(`${dir} is inside the git working tree ${d}. Findings never go into a repo; use the run folder security-store.mjs new-run made. Nothing written.`);
    } catch (e) {
      if (e instanceof Refused) throw e;
    }
    const up = dirname(d);
    if (up === d) return;
    d = up;
  }
}

function runFolder(arg) {
  if (!arg) throw new CannotRun(`a run folder is required\n${USAGE}`);
  const dir = resolve(arg);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) throw new CannotRun(`no run folder at ${dir}`);
  refuseGitTree(dir);
  return dir;
}

/** Every <name>.<ext> file in a work/ subfolder, by name. */
function filesIn(dir, ext) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(ext) && !f.startsWith("."))
    .sort()
    .map((f) => ({ name: f.slice(0, -ext.length), text: readFileSync(join(dir, f), "utf8") }));
}

function parseLines(text, where, errors) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      out.push(JSON.parse(line));
    } catch (e) {
      errors.push(`${where} line ${i + 1}: invalid JSON (${e.message})`);
    }
  });
  return out;
}

/**
 * The server whose folder the findings go under. Only its address is needed,
 * never the key: the person's own `logbook` MCP entry (local scope, then user
 * scope, as the harness loader reads it) gives the address whether or not its
 * key can be read; with no entry, LOGBOOK_API_KEY means the hosted Logbook, as
 * it does for the loader; with neither, the hosted Logbook is assumed.
 * Returns { origin, from, note? }. Never a key: originOf refuses an address
 * that carries one, and nothing else of the entry is printed.
 */
export function serverFor({ envKey = "", mcp = {} }) {
  const own = mcp.local || mcp.user || null;
  if (own) {
    const origin = originOf(own.url);
    if (origin) return { origin, from: "config" };
    return {
      origin: DEFAULT_ORIGIN,
      from: "default",
      note: "The logbook entry in your Claude Code config has no address that can be used (it is missing, names a variable, or carries credentials), so the hosted Logbook's folder is assumed. Say so once; if the person's Logbook is elsewhere, use its address instead.",
    };
  }
  if (validKey(envKey)) return { origin: DEFAULT_ORIGIN, from: "config" };
  return {
    origin: DEFAULT_ORIGIN,
    from: "default",
    note: "There is no logbook entry in your Claude Code config and no LOGBOOK_API_KEY, so the hosted Logbook's folder is assumed. Say so once; if the person's Logbook is elsewhere, use its address instead.",
  };
}

function server() {
  const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const s = serverFor({ envKey: process.env.LOGBOOK_API_KEY || "", mcp: readMcpConfig(dir) });
  process.stdout.write(`server=${s.origin}\nfrom=${s.from}\n${s.note ? `note=${s.note}\n` : ""}`);
  return 0;
}

/** Flags that may repeat (--lane, --batch) next to ones that may not, and switches. */
function parseRepeated(args, single, repeated, switches = []) {
  const out = { _: [] };
  for (const w of switches) out[w] = false;
  for (const r of repeated) out[r] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (switches.includes(name) && eq < 0) {
      out[name] = true;
      continue;
    }
    if (!single.includes(name) && !repeated.includes(name)) throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
    let value;
    if (eq > 0) value = a.slice(eq + 1);
    else if (i + 1 < args.length) value = args[++i];
    else throw new CannotRun(`--${name} needs a value\n${USAGE}`);
    if (repeated.includes(name)) out[name].push(value);
    else out[name] = value;
  }
  return out;
}

/** "<id>=<a>,<b>" -> { id, items }. */
function namedList(value, what) {
  const eq = value.indexOf("=");
  if (eq <= 0) throw new CannotRun(`${what} takes <id>=<name>,<name>...; got ${JSON.stringify(value)}`);
  return { id: value.slice(0, eq), items: value.slice(eq + 1).split(",").map((x) => x.trim()).filter(Boolean) };
}

const readJsonFile = (path, name) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Refused(`work/${name}: invalid JSON (${e.message}); nothing written`);
  }
};

/** A structure file the run needs: missing means its step has not run (exit 3). */
function need(work, name, step) {
  const path = join(work, name);
  if (!existsSync(path)) throw new CannotRun(`no work/${name}: ${step} first`);
  return readJsonFile(path, name);
}

function readScopeFile(work) {
  const sc = checkScope(need(work, "scope.json", "write the scope with security-scope.mjs <repo root> --into <run folder>"));
  if (sc.errors.length) throw new Refused(sc.errors.join("\n  "));
  return sc;
}

function readLanesFile(work, scopeIds) {
  const lr = checkLanesRecord(need(work, "lanes.json", "draw the lanes with draw-lanes"), scopeIds);
  if (lr.errors.length) throw new Refused(`nothing written:\n  ${lr.errors.join("\n  ")}`);
  return lr;
}

function workDir(dir) {
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true, mode: 0o700 });
  chmodSync(work, 0o700);
  return work;
}

function drawLanesCmd(args) {
  const opts = parseRepeated(args, ["depth", "kinds"], ["lane"], ["partial"]);
  if (opts._.length !== 1) throw new CannotRun(`draw-lanes needs one run folder\n${USAGE}`);
  if (!["quick", "standard"].includes(opts.depth)) throw new CannotRun(`--depth must be quick or standard\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const work = workDir(dir);
  const { entryPoints } = readScopeFile(work);
  if (existsSync(join(work, "lanes.json"))) throw new Refused("work/lanes.json is already drawn; a resumed run reads it and never draws again");
  if (opts.kinds !== undefined && !opts.partial) throw new CannotRun("--kinds narrows the run: give --partial too");
  const asked = opts.kinds === undefined ? null : opts.kinds.split(",").map((k) => k.trim()).filter(Boolean);
  if (asked && (asked.length === 0 || asked.some((k) => !DEPTH_KINDS[opts.depth].includes(k) && !(opts.depth === "standard" && REPO_KINDS.includes(k)))))
    throw new CannotRun(`--kinds: kinds of the ${opts.depth} depth (${[...DEPTH_KINDS[opts.depth], ...(opts.depth === "standard" ? REPO_KINDS : [])].join(", ")})`);
  const kinds = asked ? DEPTH_KINDS[opts.depth].filter((k) => asked.includes(k)) : DEPTH_KINDS[opts.depth];
  if (opts.lane.length === 0 && !(asked && kinds.length === 0)) throw new CannotRun(`name at least one lane: --lane <id>=<entry point>,...\n${USAGE}`);
  if (opts.lane.length > 0 && kinds.length === 0) throw new CannotRun("--kinds names only whole-repo kinds: draw no door lane");
  const lanes = opts.lane.map((v) => {
    const { id, items } = namedList(v, "--lane");
    if (REPO_KINDS.includes(id) || id === CLOSER_LANE) throw new Refused(`--lane ${id}: that name is the script's own; pick another`);
    if (items.length === 0) throw new Refused(`--lane ${id}: name its entry points`);
    return { id, entry_points: items, kinds };
  });
  // A whole run: at the standard depth, every entry point in a lane and both
  // whole-repo lanes. A narrowed one (--partial): the lanes named, and the
  // whole-repo lanes only when --kinds names them.
  if (opts.depth === "standard" && !opts.partial) {
    const inLane = new Set(lanes.flatMap((l) => l.entry_points));
    const left = entryPoints.filter((ep) => !inLane.has(ep));
    if (left.length) throw new Refused(`at the standard depth every entry point is in a lane (or give --partial); not in one: ${left.join(", ")}`);
  }
  if (opts.depth === "standard") for (const k of REPO_KINDS) if (!opts.partial || asked?.includes(k)) lanes.push({ id: k, entry_points: [WHOLE_REPO], kinds: [k] });
  const record = { depth: opts.depth, lanes };
  const lr = checkLanesRecord(record, entryPoints);
  if (lr.errors.length) throw new Refused(`lanes not drawn:\n  ${lr.errors.join("\n  ")}`);
  writeWhole(join(work, "lanes.json"), JSON.stringify(record, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ lanes: lanes.map((l) => l.id) }, null, 2) + "\n");
  return 0;
}

function closerCmd(args) {
  const opts = parseArgs(args, ["from", "finding"]);
  if (opts._.length !== 1 || !opts.from || !opts.finding) throw new CannotRun(`closer needs a run folder, --from and --finding\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const from = runFolder(opts.from);
  if (dirname(from) !== dirname(dir) || from === dir) throw new Refused("--from must be another run of the same board's folder");
  const work = workDir(dir);
  readScopeFile(work);
  if (existsSync(join(work, "lanes.json"))) throw new Refused("work/lanes.json is already drawn; a closer look is a run of its own: new-run first");
  const fromFindings = join(from, "findings.jsonl");
  if (!existsSync(fromFindings)) throw new CannotRun(`no findings.jsonl in ${from}: that run was not joined`);
  const errors = [];
  const line = parseLines(readFileSync(fromFindings, "utf8"), "findings.jsonl", errors).find((f) => f?.id === opts.finding);
  if (errors.length) throw new Refused(errors.join("\n  "));
  if (!line) throw new Refused(`no finding ${opts.finding} in ${from}/findings.jsonl`);
  const copy = { ...line };
  for (const k of [...VERDICT_KEYS, "lanes", "merged_from", "fingerprint", "commit"]) delete copy[k];
  copy.state = "suspected";
  copy.lanes = [CLOSER_LANE];
  mkdirSync(join(work, "findings"), { recursive: true, mode: 0o700 });
  writeWhole(join(work, "findings", `${CLOSER_LANE}.jsonl`), JSON.stringify(copy) + "\n");
  writeWhole(join(work, "lanes.json"), JSON.stringify({ depth: "standard", lanes: [{ id: CLOSER_LANE, entry_points: [], kinds: [] }] }, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ lane: CLOSER_LANE, finding: copy.id }, null, 2) + "\n");
  return 0;
}

function mergeLanesCmd(args) {
  const opts = parseArgs(args, []);
  if (opts._.length !== 1) throw new CannotRun(`merge-lanes needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const work = join(dir, "work");
  const { lanes: drawn } = readLanesFile(work, null);
  const drawnIds = drawn.map((l) => l.id);
  const files = filesIn(join(work, "findings"), ".jsonl");
  const undrawn = files.filter((f) => !drawnIds.includes(f.name)).map((f) => f.name);
  if (undrawn.length) throw new Refused(`findings from a lane not drawn in work/lanes.json: ${undrawn.join(", ")}; nothing merged`);
  const unfinished = drawnIds.filter((id) => !files.some((f) => f.name === id));
  if (unfinished.length) throw new Refused(`no findings file from ${unfinished.join(", ")}: that finder has not finished (a lane that found nothing writes an empty file); nothing merged`);
  const errors = [];
  const lanes = files.map(({ name, text }) => ({ lane: name, findings: parseLines(text, `${name}.jsonl`, errors) }));
  if (errors.length) throw new Refused(`lanes not merged:\n  ${errors.join("\n  ")}`);
  const r = mergeLanes(lanes);
  if (r.errors.length) throw new Refused(`lanes not merged; nothing written:\n  ${r.errors.join("\n  ")}`);
  const mergedText = r.merged.map((f) => JSON.stringify(f)).join("\n") + (r.merged.length ? "\n" : "");
  writeWhole(join(work, "merged.jsonl"), mergedText);
  const record = {
    lanes: Object.fromEntries(lanes.map(({ lane, findings }, i) => [lane, { sha256: sha256(files[i].text), ids: findings.map((f) => `${lane}/${f.id}`) }])),
    merged_sha256: sha256(mergedText),
    findings: r.accounted,
  };
  writeWhole(join(work, "merge.json"), JSON.stringify(record, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ lanes: lanes.length, reported: r.reported, merged: r.merged.length, across_lanes: r.across }, null, 2) + "\n");
  return 0;
}

/** merged.jsonl, checked against merge.json: refused when it changed, or a reported finding is not in it. */
function readMerged(work) {
  const { record } = (() => {
    const m = checkMergeRecord(need(work, "merge.json", "run merge-lanes"));
    if (m.errors.length) throw new Refused(m.errors.join("\n  "));
    return m;
  })();
  const mergedPath = join(work, "merged.jsonl");
  if (!existsSync(mergedPath)) throw new CannotRun("no work/merged.jsonl: run merge-lanes first");
  const text = readFileSync(mergedPath, "utf8");
  if (sha256(text) !== record.merged_sha256) throw new Refused("work/merged.jsonl changed since merge-lanes wrote it; nobody edits it by hand: run merge-lanes again");
  const files = filesIn(join(work, "findings"), ".jsonl");
  const now = Object.fromEntries(files.map(({ name, text: t }) => [name, sha256(t)]));
  const was = record.lanes;
  const changed = [...new Set([...Object.keys(now), ...Object.keys(was)])].filter((k) => now[k] !== was[k]?.sha256).sort();
  if (changed.length) throw new Refused(`findings changed since merge-lanes (${changed.join(", ")}): run merge-lanes again`);
  const errors = [];
  const merged = parseLines(text, "merged.jsonl", errors);
  if (errors.length) throw new Refused(errors.join("\n  "));
  const mergedIds = merged.map((f) => f?.id);
  const keys = Object.keys(record.findings);
  const accounted = new Set(Object.values(record.findings).flat());
  const lost = Object.values(was).flatMap((l) => l.ids).filter((x) => !accounted.has(x));
  if (lost.length || keys.length !== mergedIds.length || !keys.every((k) => mergedIds.includes(k)))
    throw new Refused(`a reported finding is not in work/merged.jsonl${lost.length ? ` (${lost.join(", ")})` : ""}; storing this run would lose it: run merge-lanes again`);
  return merged;
}

function drawBatchesCmd(args) {
  const opts = parseRepeated(args, [], ["batch"]);
  if (opts._.length !== 1) throw new CannotRun(`draw-batches needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const work = join(dir, "work");
  const { depth } = readLanesFile(work, null);
  const ids = readMerged(work).map((f) => f.id);
  if (existsSync(join(work, "batches.json"))) throw new Refused("work/batches.json is already drawn; a resumed run reads it and never draws again");
  let batches;
  if (opts.batch.length === 0) {
    const size = depth === "quick" ? Math.max(ids.length, 1) : BATCH_SIZE;
    batches = [];
    for (let i = 0; i < ids.length; i += size) batches.push({ id: `batch-${batches.length + 1}`, findings: ids.slice(i, i + size) });
  } else {
    batches = opts.batch.map((v) => {
      const { id, items } = namedList(v, "--batch");
      return { id, findings: items };
    });
    const listed = batches.flatMap((b) => b.findings);
    const unknown = listed.filter((x) => !ids.includes(x));
    const left = ids.filter((x) => !listed.includes(x));
    if (unknown.length) throw new Refused(`not merged findings: ${unknown.join(", ")}`);
    if (left.length) throw new Refused(`every merged finding is in a batch; not in one: ${left.join(", ")}`);
    if (depth === "quick" && batches.length > 1) throw new Refused("the quick depth has one second reader: one batch");
    const big = batches.filter((b) => b.findings.length > BATCH_SIZE).map((b) => b.id);
    if (depth === "standard" && big.length) throw new Refused(`at most ${BATCH_SIZE} findings a batch: ${big.join(", ")}`);
  }
  const record = { batches };
  const br = checkBatchesRecord(record);
  if (br.errors.length) throw new Refused(`batches not drawn:\n  ${br.errors.join("\n  ")}`);
  writeWhole(join(work, "batches.json"), JSON.stringify(record, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ batches: batches.map((b) => ({ id: b.id, findings: b.findings.length })) }, null, 2) + "\n");
  return 0;
}

/**
 * Every file under the run folder 0600 and every folder 0700, whoever wrote
 * it: workers write with their own tools and their own umask. A link is
 * refused: the run folder holds plain files only.
 */
function tighten(dir) {
  const walk = (d) => {
    chmodSync(d, 0o700);
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Refused(`${p} is a link; the run folder holds plain files only. Nothing joined.`);
      if (st.isDirectory()) walk(p);
      else chmodSync(p, 0o600);
    }
  };
  walk(dir);
}

function joinCmd(args) {
  const opts = parseArgs(args, ["repo", "commit", "depth", "started-at", "partial"]);
  if (opts._.length !== 1) throw new CannotRun(`join needs one run folder\n${USAGE}`);
  if (opts.depth === "deep") throw new CannotRun("the deep depth (trying findings against a running app) is not available yet; run standard");
  if (!["quick", "standard"].includes(opts.depth)) throw new CannotRun(`--depth must be quick or standard\n${USAGE}`);
  if (!opts.repo) throw new CannotRun(`--repo is required\n${USAGE}`);
  if (!isTime(opts["started-at"])) throw new CannotRun(`--started-at must be a UTC time like 2026-12-19T10:15:00Z\n${USAGE}`);
  if (opts.partial !== undefined && opts.partial.trim() === "") throw new CannotRun("--partial needs a one-line note on what was audited");
  const dir = runFolder(opts._[0]);
  tighten(dir);
  const work = join(dir, "work");

  // Structure: written by scripts, checked here; broken means refused.
  const { entryPoints, scope } = readScopeFile(work);
  const { depth: drawnDepth, lanes: drawn } = readLanesFile(work, entryPoints);
  if (drawnDepth !== opts.depth) throw new Refused(`nothing written: work/lanes.json was drawn for the ${drawnDepth} depth, and join was given --depth ${opts.depth}`);
  const merged = readMerged(work);
  const br = checkBatchesRecord(need(work, "batches.json", "draw the batches with draw-batches"));
  if (br.errors.length) throw new Refused(br.errors.join("\n  "));
  const mergedIds = merged.map((f) => f.id);
  const batched = br.batches.flatMap((b) => b.findings);
  const unbatched = mergedIds.filter((x) => !batched.includes(x));
  const strays = batched.filter((x) => !mergedIds.includes(x));
  if (unbatched.length || strays.length) throw new Refused(`work/batches.json does not match work/merged.jsonl (${[...unbatched.map((x) => `${x} in no batch`), ...strays.map((x) => `${x} not merged`)].join(", ")}); nothing written`);

  // Claims: each counts only from the lane or batch it was assigned to.
  const errors = [];
  const drawnIds = drawn.map((l) => l.id);
  const verdictsIgnored = [];
  const verdicts = filesIn(join(work, "verdicts"), ".jsonl").flatMap(({ name, text }) => {
    const mine = br.batches.find((b) => b.id === name)?.findings ?? [];
    return parseLines(text, `verdicts/${name}.jsonl`, errors).filter((v) => {
      if (mine.includes(v?.id)) return true;
      verdictsIgnored.push(`${name}: ${v?.id}`);
      return false;
    });
  });
  const laneCov = filesIn(join(work, "coverage"), ".json").map(({ name, text }) => {
    try {
      const v = JSON.parse(text);
      if (v?.lane !== name) errors.push(`coverage/${name}.json: its lane is ${JSON.stringify(v?.lane)}; a lane's coverage file is named after the lane`);
      return v;
    } catch (e) {
      errors.push(`coverage/${name}.json: invalid JSON (${e.message})`);
      return { lane: name, entry_points: [] };
    }
  });
  const noteFiles = filesIn(join(work, "notes"), ".jsonl");
  const notesIgnored = noteFiles.filter((f) => !drawnIds.includes(f.name)).map((f) => f.name);
  const notes = noteFiles.filter((f) => drawnIds.includes(f.name)).flatMap(({ name, text }) => parseLines(text, `notes/${name}.jsonl`, errors));
  if (errors.length) throw new Refused(`run not joined; nothing written:\n  ${errors.join("\n  ")}`);

  const j = joinVerdicts(merged, verdicts, opts.commit);
  if (j.errors.length) throw new Refused(`run not joined; nothing written:\n  ${j.errors.join("\n  ")}`);
  const coverage = { lanes: laneCov.filter((l) => drawnIds.includes(l.lane)) };
  const coverageText = JSON.stringify(coverage, null, 2) + "\n";
  const notesText = notes.map((x) => JSON.stringify(x)).join("\n") + (notes.length ? "\n" : "");
  const cov = countCoverage(entryPoints, laneCov, opts.depth, drawn);
  const fullness = isFull({ depth: opts.depth, partial: opts.partial, entryPoints, scopeMatchesMap: scopeMatchesMap(scope), cov });

  // A join run again before the store's merge keeps the run's end, so the run
  // stays the same run (the store refuses one id with two run.json files).
  const runPath = join(dir, "run.json");
  let endedAt = new Date().toISOString();
  if (existsSync(runPath)) {
    try {
      const old = JSON.parse(readFileSync(runPath, "utf8"));
      if (isTime(old.ended_at)) endedAt = old.ended_at;
    } catch {
      // rewritten below
    }
  }
  const run = {
    version: 1,
    id: basename(dir),
    source: SOURCE,
    repo: opts.repo,
    commit: opts.commit ?? null,
    depth: opts.depth,
    scope: opts.partial !== undefined ? { full: false, note: opts.partial } : { full: fullness.full },
    started_at: opts["started-at"],
    ended_at: endedAt,
  };
  const runText = JSON.stringify(run, null, 2) + "\n";
  const findingsText = j.findings.map((f) => JSON.stringify(f)).join("\n") + (j.findings.length ? "\n" : "");

  // The store's own checks, before anything is written.
  const check = [...checkRun(runText, { folder: basename(dir) }).errors, ...checkCoverage(coverageText).errors, ...checkNotes(notesText).errors];
  j.findings.forEach((f, i) => check.push(...checkFinding(f, `findings.jsonl line ${i + 1}`).errors));
  if (check.length) throw new Refused(`run not joined; the store would refuse it:\n  ${check.join("\n  ")}`);

  const across = merged.filter((f) => Array.isArray(f.lanes) && f.lanes.length > 1).map((f) => ({ fingerprint: f.fingerprint, lanes: f.lanes }));
  const summary = summaryText({ cov, total: entryPoints.length, commit: opts.commit, depth: opts.depth, partial: opts.partial, findings: j.findings, across, notes: notes.length });
  writeWhole(join(dir, "findings.jsonl"), findingsText);
  writeWhole(join(dir, "coverage.json"), coverageText);
  writeWhole(join(dir, "notes.jsonl"), notesText);
  writeWhole(join(dir, "summary.md"), summary);
  writeWhole(runPath, runText);

  const count = (s) => j.findings.filter((f) => f.state === s).length;
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, j.findings.filter((f) => f.state === "confirmed" && f.severity === s).length]));
  const out = {
    run: run.id,
    first_line: summary.split("\n")[0],
    checked: cov.checked.length,
    total: entryPoints.length,
    partly: cov.partly,
    not_checked: cov.notChecked,
    confirmed: count("confirmed"),
    unclear: count("unclear"),
    refuted: count("refuted"),
    by_severity: bySeverity,
    marks_ignored: cov.ignored,
    verdicts_ignored: verdictsIgnored,
    notes_ignored: notesIgnored,
    missing_signs: fullness.missing,
    full: run.scope.full,
  };
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  return 0;
}

/**
 * The findings to triage: every kept entry whose runs hold this audit's run
 * or one of the --also runs (a closer look made in this session), read from
 * findings.json as it stands, whoever reported it last. Its state and severity
 * are the entry's (the newest verdict). Confirmed ones with no decision, or an
 * open one, are to decide, worst first; decided ones are listed apart; unclear
 * ones are listed with what would settle them; refuted ones are left out.
 */
export function triageList(kept, triage, runIds) {
  const decisions = new Map((triage?.decisions || []).map((d) => [`${d.repo}\n${d.fingerprint}`, d]));
  const mine = kept.findings.filter((e) => Array.isArray(e.runs) && e.runs.some((id) => runIds.includes(id)));
  const row = (e) => ({
    repo: e.repo,
    fingerprint: e.fingerprint,
    id: e.finding?.id ?? null,
    kind: e.kind,
    title: e.title,
    state: e.state,
    severity: e.severity ?? null,
    ...(e.state === "unclear" ? { would_settle: e.finding?.would_settle ?? null } : {}),
  });
  const sev = (e) => SEVERITIES.indexOf(e.severity);
  const byWorst = (a, b) => sev(a) - sev(b) || (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0);
  const toDecide = [];
  const decided = [];
  for (const e of mine.filter((x) => x.state === "confirmed" || x.state === "proven").sort(byWorst)) {
    const d = decisions.get(`${e.repo}\n${e.fingerprint}`);
    if (d && d.decision !== "open") decided.push({ ...row(e), decision: d.decision, ...(d.log ? { log: d.log } : {}) });
    else toDecide.push(row(e));
  }
  const unclear = mine.filter((x) => x.state === "unclear").map(row);
  return { to_decide: toDecide, decided, unclear };
}

function triageCmd(args) {
  const runIds = [];
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--also") {
      if (i + 1 >= args.length) throw new CannotRun(`--also needs a run id\n${USAGE}`);
      runIds.push(args[++i]);
    } else if (args[i].startsWith("--also=")) runIds.push(args[i].slice(7));
    else if (args[i].startsWith("--")) throw new CannotRun(`unexpected argument ${JSON.stringify(args[i])}\n${USAGE}`);
    else rest.push(args[i]);
  }
  for (const id of runIds) if (!RUN_ID_RE.test(id)) throw new CannotRun(`--also takes a run id, as new-run made it; got ${JSON.stringify(id)}`);
  if (rest.length !== 1) throw new CannotRun(`triage needs one run folder\n${USAGE}`);
  const dir = runFolder(rest[0]);
  const store = dirname(dirname(dir));
  runIds.unshift(basename(dir));
  const keptPath = join(store, KEPT_FILE);
  if (!existsSync(keptPath)) throw new Refused(`run ${basename(dir)} is not in the store yet (no ${keptPath}): merge it first`);
  const k = checkKept(readFileSync(keptPath, "utf8"));
  if (k.errors.length) throw new Refused(`${keptPath} cannot be read:\n  ${k.errors.join("\n  ")}`);
  if (!k.kept.runs.some((r) => r.id === basename(dir))) throw new Refused(`run ${basename(dir)} is not in the store yet: merge it first`);
  const triagePath = join(store, TRIAGE_FILE);
  let triage = null;
  if (existsSync(triagePath)) {
    const t = checkTriage(readFileSync(triagePath, "utf8"));
    if (t.errors.length) throw new Refused(`${triagePath} cannot be read:\n  ${t.errors.join("\n  ")}`);
    triage = t.triage;
  }
  // A closer-look run cut short (never joined and merged) is not in the
  // store: its finding is not lost silently, it is named.
  const stored = new Set(k.kept.runs.map((r) => r.id));
  const missing = runIds.slice(1).filter((id) => !stored.has(id));
  for (const id of missing) process.stderr.write(`security-run: closer-look run ${id} is not in the store (cut short before join and merge); tell the person, and offer to look again\n`);
  process.stdout.write(JSON.stringify({ ...triageList(k.kept, triage, runIds), also_not_in_store: missing }, null, 2) + "\n");
  return 0;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "server" && rest.length === 0) return server();
    if (cmd === "draw-lanes") return drawLanesCmd(rest);
    if (cmd === "closer") return closerCmd(rest);
    if (cmd === "merge-lanes") return mergeLanesCmd(rest);
    if (cmd === "draw-batches") return drawBatchesCmd(rest);
    if (cmd === "join") return joinCmd(rest);
    if (cmd === "triage") return triageCmd(rest);
    throw new CannotRun(`unknown command\n${USAGE}`);
  } catch (e) {
    process.stderr.write(`security-run: ${e.message}\n`);
    return e instanceof Refused ? 1 : 3;
  }
}

const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === self) process.exitCode = main(process.argv.slice(2));
