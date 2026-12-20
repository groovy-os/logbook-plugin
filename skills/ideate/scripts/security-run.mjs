#!/usr/bin/env node
// The security audit's run folder: the mechanical steps between the workers'
// reports and the findings store, so the director merges, counts and writes by
// rule rather than by hand. No dependencies.
//
//   node security-run.mjs server
//       the Logbook server whose folder the findings go under: the address in
//       the person's logbook MCP entry (serverFor); prints server=, from= and
//       maybe note=; never a key
//   node security-run.mjs merge-lanes <run folder>
//       work/findings/<lane>.jsonl -> work/merged.jsonl: one finding per kind and
//       sink, crediting every lane that reached it; also work/merge.json, each
//       lane's findings file by hash, so join can tell the merge is current;
//       prints the counts as JSON
//   node security-run.mjs join <run folder> --repo <owner/name> --commit <sha>
//       --depth quick|standard --started-at <time> [--partial <note>]
//       work/merged.jsonl + work/verdicts/*.jsonl + work/coverage/*.json +
//       work/notes/*.jsonl + work/scope.json + work/lanes.json + work/merge.json -> run.json,
//       findings.jsonl, coverage.json, notes.jsonl and summary.md; prints the
//       counts as JSON
//   node security-run.mjs triage <run folder> [--also <run id>]...
//       the findings to triage, from the board's findings.json and triage.json:
//       every entry whose runs hold this run (or an --also run), whoever
//       reported it last; prints JSON, naming any --also run not in the store
//
// What "checked" and "full" mean (the coverage line and run.json's
// scope.full follow the same rule, so neither can overstate). Both start from
// "no" and need proof; a missing or unreadable sign counts against them.
//   - an entry point is checked when every kind the depth reads (quick:
//     access-control; standard: DOOR_KINDS) is marked for it by a drawn lane:
//     access-control and sign-in-and-sessions "examined", every other kind
//     "examined" or "n/a" with a reason (the entry point's notes name the
//     kind). A kind no lane listed is not read; an n/a with no reason, or on a
//     kind that always applies, is not read.
//   - a run is full when every sign in FULL_SIGNS holds (see SIGNS below).
//     join prints the missing ones as missing_signs.
//   - join refuses (exit 1, nothing written) a run whose own record is
//     broken: scope.json, lanes.json or merge.json not in its documented
//     shape, lanes.json for another depth, a coverage file under another
//     lane's name.
//
// Exit codes: 0 done, 1 refused (a finding with no sink, a merged finding with
// no verdict, a grade on a finding that is not confirmed, a file the store would
// refuse, a folder inside a git working tree, triage on a run not in the store;
// nothing written), 3 could not run (a missing or bad argument, a missing input
// file, deep asked for).

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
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

const USAGE = `usage:
  node security-run.mjs server
  node security-run.mjs merge-lanes <run folder>
  node security-run.mjs join <run folder> --repo <owner/name> --commit <sha> --depth quick|standard --started-at <time> [--partial <note>]
  node security-run.mjs triage <run folder> [--also <run id>]...`;

export const SOURCE = "logbook-audit";
/** The verdicts a second reader gives. `proven` needs the running app: not this audit. */
const VERDICTS = ["confirmed", "unclear", "refuted"];
/** The order findings.jsonl is written in: confirmed worst first, then unclear, then refuted. */
const RANK = { confirmed: 0, unclear: 1, refuted: 2 };
/** Keys a finder may not set: a grade is the second reader's. */
const GRADE_KEYS = ["severity", "confidence"];
/** The kinds a door lane reads on each of its entry points (references/security/kinds/). */
export const DOOR_KINDS = ["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound", "money", "agent-surfaces", "files-and-storage"];
/** The kinds a cross-cutting lane reads across the whole repo, recorded on the node "*". */
export const REPO_KINDS = ["secrets-and-config", "dependencies"];
export const WHOLE_REPO = "*";
/** What each depth reads on an entry point. Quick: access control only. */
export const DEPTH_KINDS = { quick: ["access-control"], standard: DOOR_KINDS };
/** Kinds that always apply to an entry point: never n/a. */
export const NEVER_NA = ["access-control", "sign-in-and-sessions"];
/** A lane's (and a batch's) id: kebab-case; it names the lane's files. */
export const LANE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * How a kind's statuses combine across lanes that list the same entry point:
 * the best reading counts. An n/a with no reason naming the kind, or on a kind
 * that always applies, is not a reading.
 */
const STATUS_RANK = { examined: 4, "n/a": 3, partly: 2, not: 1, "n/a without a reason": 0, "n/a, but it always applies": 0 };
const READ = new Set(["examined", "n/a"]);

class CannotRun extends Error {}
class Refused extends Error {}

// ---------------------------------------------------------------------------
// Pure steps (the tests drive them through the command line)

/**
 * Merge the lanes' findings: one per kind and sink. The first report (lanes by
 * name, then line order) speaks; every lane is credited and the evidence of all
 * is joined. `lanes` is [{ lane, findings: [...] }]. Returns { merged,
 * errors, across }: across lists the fingerprints more than one lane reached.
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
  const merged = [...byFp.values()].map((e) => {
    let id = e.id;
    for (let n = 2; ids.has(id); n++) id = `${e.id}-${n}`;
    ids.add(id);
    const { reports, ...rest } = e;
    const out = { ...rest, id, lanes: [...e.lanes].sort() };
    if (reports.length > 1) out.merged_from = reports;
    return out;
  });
  for (const f of merged) {
    const c = checkFinding(f, `merged ${f.id}`);
    errors.push(...c.errors);
  }
  const across = merged.filter((f) => f.lanes.length > 1).map((f) => ({ fingerprint: f.fingerprint, lanes: f.lanes }));
  return { merged, errors, across, reported };
}

/** A finder's mark for one kind on one entry point, with its reason checked. */
function markOf(kind, status, notes) {
  if (status !== "n/a") return status;
  if (NEVER_NA.includes(kind)) return "n/a, but it always applies";
  return typeof notes === "string" && notes.includes(kind) ? "n/a" : "n/a without a reason";
}

/**
 * The coverage line's numbers, against the scope's entry points, by the rule
 * at the top of this file. Never rounded up: an entry point no lane mentions,
 * or a kind no lane listed for it, is not read. `lanes` is the coverage files'
 * content ({ lane, entry_points }), from drawn lanes only when lanes were
 * drawn. A whole-repo kind counts only from its own lane (the lane named after
 * it), on the node "*". Returns { checked, partly, partlyWhat, notChecked,
 * extra, repoKinds } (repoKinds: each whole-repo kind's mark, or "not listed").
 */
export function countCoverage(entryPoints, lanes, depth = "standard") {
  const kinds = DEPTH_KINDS[depth] || DOOR_KINDS;
  const best = new Map(); // node -> { kind: mark }
  const repo = {};
  const better = (have, k, m) => {
    if (!(m in STATUS_RANK)) return;
    if (!(k in have) || STATUS_RANK[m] > STATUS_RANK[have[k]]) have[k] = m;
  };
  for (const lane of Array.isArray(lanes) ? lanes : []) {
    for (const ep of Array.isArray(lane?.entry_points) ? lane.entry_points : []) {
      if (typeof ep?.node !== "string") continue;
      const marks = ep.kinds && typeof ep.kinds === "object" ? Object.entries(ep.kinds) : [];
      if (ep.node === WHOLE_REPO) {
        for (const [k, st] of marks) if (REPO_KINDS.includes(k) && lane.lane === k) better(repo, k, markOf(k, st, ep.notes));
        continue;
      }
      const have = best.get(ep.node) || {};
      for (const [k, st] of marks) better(have, k, markOf(k, st, ep.notes));
      best.set(ep.node, have);
    }
  }
  const checked = [];
  const partly = [];
  const notChecked = [];
  const partlyWhat = {};
  for (const id of entryPoints) {
    const have = best.get(id) || {};
    const read = (k) => READ.has(have[k]) && !(NEVER_NA.includes(k) && have[k] !== "examined");
    if (kinds.every(read)) checked.push(id);
    else if (Object.values(have).some((m) => m === "examined" || m === "partly")) {
      partly.push(id);
      partlyWhat[id] = kinds.filter((k) => !read(k)).map((k) => `${k} ${have[k] ?? "not listed"}`);
    } else notChecked.push(id);
  }
  const repoKinds = Object.fromEntries(REPO_KINDS.map((k) => [k, repo[k] ?? "not listed"]));
  const extra = [...best.keys()].filter((id) => !entryPoints.includes(id)).sort();
  return { checked, partly, partlyWhat, notChecked, extra, repoKinds };
}

/**
 * The signs of a full run, in order. Each reads the evidence `join` gathered
 * and says yes only when the sign is there and right; anything missing,
 * unreadable or throwing is a no. Evidence: { depth, partial, entryPoints,
 * cov, lanes (lanes.json's lanes, or null when there is none), coverageLanes,
 * findingsLanes (the lane names of the files in work/coverage and
 * work/findings), mergeCurrent }.
 */
const SIGNS = [
  ["standard-depth", (e) => e.depth === "standard"],
  ["not-narrowed", (e) => "partial" in e && e.partial === undefined],
  ["scope-has-entry-points", (e) => Array.isArray(e.entryPoints) && e.entryPoints.length > 0],
  ["lanes-recorded", (e) => Array.isArray(e.lanes) && e.lanes.length > 0],
  ["every-entry-point-in-a-lane", (e) => e.entryPoints.length > 0 && e.entryPoints.every((ep) => e.lanes.some((l) => !REPO_KINDS.includes(l.id) && l.entry_points.includes(ep)))],
  ["whole-repo-lanes-drawn", (e) => REPO_KINDS.every((k) => e.lanes.some((l) => l.id === k))],
  ["every-lane-wrote-coverage", (e) => e.lanes.length > 0 && e.lanes.every((l) => e.coverageLanes.includes(l.id))],
  ["every-lane-wrote-findings", (e) => e.lanes.length > 0 && e.lanes.every((l) => e.findingsLanes.includes(l.id))],
  ["no-undrawn-lanes", (e) => [...e.coverageLanes, ...e.findingsLanes].every((id) => e.lanes.some((l) => l.id === id))],
  ["merge-is-current", (e) => e.mergeCurrent === true],
  ["every-entry-point-checked", (e) => e.entryPoints.length > 0 && e.cov.checked.length === e.entryPoints.length && e.entryPoints.every((ep) => e.cov.checked.includes(ep))],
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
 * work/lanes.json, checked: { depth, lanes: [{ id, entry_points, kinds }] },
 * no other keys. Door lanes: entry points by map node id (not "*"), kinds from
 * DOOR_KINDS. Whole-repo lanes: id one of REPO_KINDS, entry_points ["*"],
 * kinds [their id]. Returns { errors, depth, lanes }.
 */
export function checkLanesRecord(v) {
  const errors = [];
  const bad = (m) => errors.push(`work/lanes.json ${m}`);
  if (!v || typeof v !== "object" || Array.isArray(v)) return { errors: ["work/lanes.json: must be an object { depth, lanes }"] };
  for (const k of Object.keys(v)) if (!["depth", "lanes"].includes(k)) bad(`${k}: not a key of lanes.json (depth, lanes)`);
  if (!["quick", "standard"].includes(v.depth)) bad("depth: must be quick or standard");
  if (!Array.isArray(v.lanes)) {
    bad("lanes: must be a list");
    return { errors };
  }
  const ids = new Set();
  const strings = (x) => Array.isArray(x) && x.length > 0 && x.every((s) => typeof s === "string" && s.length > 0);
  v.lanes.forEach((l, i) => {
    const at = `lanes[${i}]`;
    if (!l || typeof l !== "object" || Array.isArray(l)) return bad(`${at}: must be an object { id, entry_points, kinds }`);
    for (const k of Object.keys(l)) if (!["id", "entry_points", "kinds"].includes(k)) bad(`${at}.${k}: not a key of a lane (id, entry_points, kinds)`);
    if (typeof l.id !== "string" || !LANE_ID_RE.test(l.id)) return bad(`${at}.id: a lane's name, kebab-case`);
    if (ids.has(l.id)) bad(`${at}.id: ${l.id} is listed twice`);
    ids.add(l.id);
    if (!strings(l.entry_points)) bad(`${at}.entry_points: a list of map node ids`);
    if (!strings(l.kinds)) bad(`${at}.kinds: a list of kinds`);
    if (!strings(l.entry_points) || !strings(l.kinds)) return;
    if (REPO_KINDS.includes(l.id)) {
      if (l.entry_points.length !== 1 || l.entry_points[0] !== WHOLE_REPO) bad(`${at}.entry_points: the ${l.id} lane reads the whole repo, ["*"]`);
      if (l.kinds.length !== 1 || l.kinds[0] !== l.id) bad(`${at}.kinds: the ${l.id} lane reads its own kind, ["${l.id}"]`);
    } else {
      if (l.entry_points.includes(WHOLE_REPO)) bad(`${at}.entry_points: "*" belongs to the whole-repo lanes (${REPO_KINDS.join(", ")})`);
      for (const k of l.kinds) if (!DOOR_KINDS.includes(k)) bad(`${at}.kinds: ${k} is not a door kind (${DOOR_KINDS.join(", ")})`);
    }
  });
  return errors.length ? { errors } : { errors, depth: v.depth, lanes: v.lanes };
}

/** work/merge.json, checked: { lanes: { <lane>: <sha256 of its findings file> } }. */
function checkMergeRecord(v) {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some((k) => k !== "lanes") || !v.lanes || typeof v.lanes !== "object" || Array.isArray(v.lanes))
    return { errors: ["work/merge.json: must be { lanes: { <lane>: <sha256> } }, as merge-lanes writes it; run merge-lanes again"] };
  for (const [k, h] of Object.entries(v.lanes)) if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) return { errors: [`work/merge.json lanes.${k}: must be a sha256; run merge-lanes again`] };
  return { errors: [], lanes: v.lanes };
}

/** scope.json, checked: entry_points a list of { id } with unique string ids. Returns { errors, entryPoints }. */
function checkScope(v) {
  if (!v || typeof v !== "object" || !Array.isArray(v.entry_points)) return { errors: ["work/scope.json: must be security-scope.mjs's output, with a list entry_points"] };
  const ids = v.entry_points.map((e) => e?.id);
  if (!ids.every((id) => typeof id === "string" && id.length > 0)) return { errors: ["work/scope.json: every entry point has an id"] };
  if (new Set(ids).size !== ids.length) return { errors: ["work/scope.json: an entry point is listed twice"] };
  return { errors: [], entryPoints: ids };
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
  if (cov.extra.length) lines.push(`Also read, not on the map: ${cov.extra.join(", ")}`);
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

function mergeLanesCmd(args) {
  const opts = parseArgs(args, []);
  if (opts._.length !== 1) throw new CannotRun(`merge-lanes needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const errors = [];
  const files = filesIn(join(dir, "work", "findings"), ".jsonl");
  const lanes = files.map(({ name, text }) => ({ lane: name, findings: parseLines(text, `${name}.jsonl`, errors) }));
  if (errors.length) throw new Refused(`lanes not merged:\n  ${errors.join("\n  ")}`);
  const r = mergeLanes(lanes);
  if (r.errors.length) throw new Refused(`lanes not merged; nothing written:\n  ${r.errors.join("\n  ")}`);
  writeWhole(join(dir, "work", "merged.jsonl"), r.merged.map((f) => JSON.stringify(f)).join("\n") + (r.merged.length ? "\n" : ""));
  writeWhole(join(dir, "work", "merge.json"), JSON.stringify({ lanes: Object.fromEntries(files.map(({ name, text }) => [name, sha256(text)])) }, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ lanes: lanes.length, reported: r.reported, merged: r.merged.length, across_lanes: r.across }, null, 2) + "\n");
  return 0;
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
  const work = join(dir, "work");
  const errors = [];

  const scopePath = join(work, "scope.json");
  const mergedPath = join(work, "merged.jsonl");
  if (!existsSync(scopePath)) throw new CannotRun(`no ${scopePath}: save security-scope.mjs's output there first`);
  if (!existsSync(mergedPath)) throw new CannotRun(`no ${mergedPath}: run merge-lanes first`);
  const readJson = (path, name) => {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new Refused(`work/${name}: invalid JSON (${e.message}); nothing written`);
    }
  };
  const sc = checkScope(readJson(scopePath, "scope.json"));
  if (sc.errors.length) throw new Refused(`run not joined; nothing written:\n  ${sc.errors.join("\n  ")}`);
  const entryPoints = sc.entryPoints;
  const merged = parseLines(readFileSync(mergedPath, "utf8"), "merged.jsonl", errors);
  const verdicts = filesIn(join(work, "verdicts"), ".jsonl").flatMap(({ name, text }) => parseLines(text, `verdicts/${name}.jsonl`, errors));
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
  const findingsLanes = filesIn(join(work, "findings"), ".jsonl");
  // The lanes drawn (work/lanes.json) and the merge (work/merge.json): absent
  // is a missing sign; present but broken is a broken record, refused.
  let drawn = null;
  const lanesPath = join(work, "lanes.json");
  if (existsSync(lanesPath)) {
    const lr = checkLanesRecord(readJson(lanesPath, "lanes.json"));
    if (lr.errors.length) throw new Refused(`run not joined; nothing written:\n  ${lr.errors.join("\n  ")}`);
    if (lr.depth !== opts.depth) throw new Refused(`run not joined; nothing written: work/lanes.json was drawn for the ${lr.depth} depth, and join was given --depth ${opts.depth}`);
    drawn = lr.lanes;
  }
  let mergeCurrent = false;
  const mergeRecPath = join(work, "merge.json");
  if (existsSync(mergeRecPath)) {
    const mr = checkMergeRecord(readJson(mergeRecPath, "merge.json"));
    if (mr.errors.length) throw new Refused(`run not joined; nothing written:\n  ${mr.errors.join("\n  ")}`);
    const now = Object.fromEntries(findingsLanes.map(({ name, text }) => [name, sha256(text)]));
    const a = Object.keys(mr.lanes).sort();
    const b = Object.keys(now).sort();
    mergeCurrent = a.length === b.length && a.every((k, i) => k === b[i] && mr.lanes[k] === now[k]);
  }
  const notes = filesIn(join(work, "notes"), ".jsonl").flatMap(({ name, text }) => parseLines(text, `notes/${name}.jsonl`, errors));
  if (errors.length) throw new Refused(`run not joined; nothing written:\n  ${errors.join("\n  ")}`);

  const j = joinVerdicts(merged, verdicts, opts.commit);
  if (j.errors.length) throw new Refused(`run not joined; nothing written:\n  ${j.errors.join("\n  ")}`);
  const coverage = { lanes: laneCov };
  const coverageText = JSON.stringify(coverage, null, 2) + "\n";
  const notesText = notes.map((x) => JSON.stringify(x)).join("\n") + (notes.length ? "\n" : "");
  // Coverage from a lane not drawn is not counted, when lanes were drawn.
  const coverageLanes = laneCov.map((l) => l.lane);
  const drawnIds = drawn ? drawn.map((l) => l.id) : null;
  const cov = countCoverage(entryPoints, drawnIds ? laneCov.filter((l) => drawnIds.includes(l.lane)) : laneCov, opts.depth);
  const fullness = isFull({
    depth: opts.depth,
    partial: opts.partial,
    entryPoints,
    cov,
    lanes: drawn,
    coverageLanes,
    findingsLanes: findingsLanes.map((f) => f.name),
    mergeCurrent,
  });
  const full = fullness.full;
  const lanesWithoutCoverage = drawnIds ? drawnIds.filter((id) => !coverageLanes.includes(id)) : [];
  const lanesWithoutFindings = drawnIds ? drawnIds.filter((id) => !findingsLanes.some((f) => f.name === id)) : [];
  const lanesNotDrawn = drawnIds ? [...new Set([...coverageLanes, ...findingsLanes.map((f) => f.name)])].filter((id) => !drawnIds.includes(id)).sort() : [];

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
    scope: opts.partial !== undefined ? { full: false, note: opts.partial } : { full },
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
    repo_kinds_not_read: opts.depth === "standard" ? REPO_KINDS.filter((k) => cov.repoKinds[k] !== "examined") : [],
    lanes_without_coverage: lanesWithoutCoverage,
    lanes_without_findings: lanesWithoutFindings,
    lanes_not_drawn: lanesNotDrawn,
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
    if (cmd === "merge-lanes") return mergeLanesCmd(rest);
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
