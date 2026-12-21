// The rules for the security findings folder, as pure functions: no disk, no
// git, no clock. security-store.mjs gathers the files and writes the result;
// everything that decides lives here, so the Mac app can port it.
//
// The format is defined in ../references/security-findings.md. Keep the two in
// step: a key, an allowed value or a rule changed here changes there too.

import { createHash } from "node:crypto";
import { hostDir } from "../../harness/scripts/harness-rules.mjs";

/** The format this version reads and writes. A file with a higher one is refused. */
export const VERSION = 1;

/**
 * What a finding is about. An open set: a kind this version does not know is
 * kept as it is and reported as a warning, never refused, so a newer plugin
 * adding a kind never stops an older one from merging. Adding one is not a
 * version change.
 */
export const KINDS = [
  "access-control",
  "sign-in-and-sessions",
  "secrets-and-config",
  "untrusted-input",
  "webhooks-and-outbound",
  "money",
  "agent-surfaces",
  "files-and-storage",
  "dependencies",
  "other",
];
/** The shape every kind has, known or not. */
export const KIND_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** What a scanner says about a finding. A person's decision is not one of these: it is in triage.json. */
export const STATES = ["suspected", "confirmed", "refuted", "unclear", "proven"];
/** States that are a verdict. A bare `suspected` report never overrides one. */
export const VERDICT_STATES = ["confirmed", "refuted", "unclear", "proven"];
/** States that must carry a severity. */
export const GRADED_STATES = ["confirmed", "proven"];
export const SEVERITIES = ["critical", "high", "medium", "low"];
export const CONFIDENCES = ["high", "medium", "low"];
export const DEPTHS = ["quick", "standard", "deep"];
export const COVERAGE = ["examined", "partly", "not", "n/a"];
export const DECISIONS = ["open", "filed", "accepted", "not-a-problem"];

export const SOURCE_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** `name`, or `owner/name` as the repo's origin remote names it. */
export const REPO_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/;
/** A board's slug, as the harness loader accepts it. */
export const BOARD_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** UTC, to the second, with up to three digits of fraction. Compared as instants, never as strings. */
export const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
export const LOG_REF_RE = /^[A-Z][A-Z0-9]*-\d+$/;

/** A run folder's files. run.json and findings.jsonl are required. */
export const RUN_FILES = { run: "run.json", findings: "findings.jsonl", coverage: "coverage.json", notes: "notes.jsonl", summary: "summary.md" };
export const KEPT_FILE = "findings.json";
export const TRIAGE_FILE = "triage.json";

const isString = (v) => typeof v === "string";
const isText = (v) => isString(v) && v.trim() !== "";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isLine = (v) => Number.isInteger(v) && v >= 1;
const isBool = (v) => typeof v === "boolean";

/** A time as milliseconds since the epoch, or null when it is not a real UTC time in TIME_RE's form. */
export function parseTime(v) {
  const m = isString(v) ? TIME_RE.exec(v) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  const ms = Number((m[7] || "").padEnd(3, "0"));
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || se > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, se, ms);
  // Date.UTC rolls 30 February over into March: a real date comes back unchanged.
  if (new Date(t).getUTCDate() !== d) return null;
  return t;
}
export const isTime = (v) => parseTime(v) !== null;

/**
 * A parsed JSON value in canonical form, so its digest does not depend on how
 * a writer ordered keys or spaced the file: object keys sorted at every level
 * by UTF-16 code units, arrays in their given order, no whitespace, strings
 * and numbers as JSON.stringify writes them. This is RFC 8785 (JCS).
 */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** SHA-256, in hex, of a value's canonical form as UTF-8: how a reused run id is caught. */
export const digestOf = (value) => createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");

/**
 * A path inside the repo: relative, `/`-separated, no `..`, no whitespace, no
 * `#` (it ends the path in a fingerprint). Never a path on the person's disk.
 */
export function isRepoPath(v) {
  if (!isString(v) || v === "" || v.startsWith("/") || /^[A-Za-z]:/.test(v)) return false;
  if (/[\s#\\\0]/.test(v)) return false;
  return v.split("/").every((p) => p !== "" && p !== "." && p !== "..");
}

/** `<path>#<symbol>`: the one place a fix would go. */
export function parseSink(v) {
  if (!isString(v)) return null;
  const i = v.indexOf("#");
  if (i <= 0) return null;
  const path = v.slice(0, i);
  const symbol = v.slice(i + 1);
  if (!isRepoPath(path) || !isText(symbol) || /[\n\r\0]/.test(symbol) || symbol !== symbol.trim()) return null;
  return { path, symbol };
}

/** `<kind>:<path>#<symbol>`. No line number, so it survives edits. */
export function parseFingerprint(v) {
  if (!isString(v)) return null;
  const i = v.indexOf(":");
  if (i <= 0) return null;
  const kind = v.slice(0, i);
  if (!KIND_RE.test(kind)) return null;
  const sink = parseSink(v.slice(i + 1));
  return sink ? { kind, ...sink } : null;
}

export const fingerprintOf = (kind, sink) => `${kind}:${sink}`;

// ---------------------------------------------------------------------------
// Paths

/** The store folder, relative to the home folder: .logbook/security/<host>/<board>. */
export function storePath(origin, board) {
  if (!BOARD_RE.test(board || "")) throw new Error(`not a board slug: ${JSON.stringify(board)}`);
  return [".logbook", "security", hostDir(origin), board];
}

/**
 * Where a run folder sits, checked: <security folder>/<host>/<board>/runs/<run id>,
 * where the security folder is <home>/.logbook/security. `parts` is the run
 * folder's real path split on `/`, `securityParts` the security folder's real
 * path, so a symlinked .logbook places the same as a plain one.
 * Returns { host, board, runId } or { error }.
 */
export function placeRun(parts, securityParts) {
  const under = securityParts.every((p, i) => parts[i] === p);
  const rest = parts.slice(securityParts.length);
  if (!under || rest.length !== 4 || rest[2] !== "runs")
    return { error: "a run folder must be ~/.logbook/security/<server host>/<board>/runs/<run id>/" };
  const [host, board, , runId] = rest;
  if (!/^[a-z0-9._-]+$/.test(host) || host === "." || host === "..") return { error: `not a server host folder: ${JSON.stringify(host)}` };
  if (!BOARD_RE.test(board)) return { error: `not a board slug: ${JSON.stringify(board)}` };
  if (!RUN_ID_RE.test(runId)) return { error: `not a run id: ${JSON.stringify(runId)}` };
  return { host, board, runId };
}

/** A new run's id: <UTC time, compact>-<source>-<4 hex>, e.g. 20261219T101500Z-logbook-audit-3f2a. */
export function newRunId(isoTime, source, suffix) {
  const t = isoTime.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
  return `${t}-${source}-${suffix}`;
}

// ---------------------------------------------------------------------------
// Checking

class Checker {
  constructor(file) {
    this.file = file;
    this.errors = [];
    this.warnings = [];
  }
  bad(key, message) {
    this.errors.push(`${this.file}${key ? ` ${key}` : ""}: ${message}`);
    return false;
  }
  warn(key, message) {
    this.warnings.push(`${this.file}${key ? ` ${key}` : ""}: ${message}`);
  }
  /** A kind: kind-shaped or an error; not one this version knows, a warning. */
  kind(k, key) {
    if (!isString(k) || !KIND_RE.test(k)) return this.bad(key, "must be a kind: lower-case letters, digits and `-`");
    if (!KINDS.includes(k)) this.warn(key, `"${k}" is not a kind this version knows; kept as it is`);
    return true;
  }
  /** The file's version: refused when newer, and when missing or not 1. */
  version(v) {
    if (!isObject(v)) return this.bad("", "is not a JSON object");
    if (Number.isInteger(v.version) && v.version > VERSION)
      return this.bad("version", `is ${v.version}, written by a newer version of the plugin; this one reads version ${VERSION}. Update the plugin; nothing was guessed at`);
    if (v.version !== VERSION) return this.bad("version", `must be ${VERSION}`);
    return true;
  }
  text(o, k, key = k) {
    return isText(o[k]) || this.bad(key, "must be a non-empty string");
  }
  optText(o, k, key = k) {
    return o[k] === undefined || o[k] === null || isText(o[k]) || this.bad(key, "must be a non-empty string or null");
  }
  oneOf(o, k, list, key = k) {
    return list.includes(o[k]) || this.bad(key, `must be one of ${list.join(", ")}`);
  }
  match(o, k, re, what, key = k) {
    return (isString(o[k]) && re.test(o[k])) || this.bad(key, `must be ${what}`);
  }
  time(o, k, key = k) {
    return isTime(o[k]) || this.bad(key, "must be a real UTC time like 2026-12-19T10:15:00Z");
  }
}

/** Parse a JSON file's text. Returns { value } or { error }. */
function parseJson(text, file) {
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: `${file}: invalid JSON (${e.message})` };
  }
}

/** Parse JSON lines: blank lines are skipped. Returns { values } or { errors }. */
function parseLines(text, file) {
  const values = [];
  const errors = [];
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      values.push({ n: i + 1, value: JSON.parse(line) });
    } catch (e) {
      errors.push(`${file} line ${i + 1}: invalid JSON (${e.message})`);
    }
  });
  return errors.length ? { errors } : { values };
}

/** run.json. `folder` is the run folder's name, which must be the run's id. */
export function checkRun(text, { folder } = {}) {
  const p = parseJson(text, RUN_FILES.run);
  if (p.error) return { errors: [p.error] };
  const r = p.value;
  const c = new Checker(RUN_FILES.run);
  if (!c.version(r)) return { errors: c.errors };
  if (c.match(r, "id", RUN_ID_RE, "letters, digits, `.`, `_` or `-`, at most 100") && folder !== undefined && r.id !== folder)
    c.bad("id", `is "${r.id}" but the run folder is "${folder}"; they must be the same`);
  c.match(r, "source", SOURCE_RE, "lower-case letters, digits, `.` or `-`, at most 64");
  c.match(r, "repo", REPO_RE, "owner/name or name");
  if (r.commit !== null && r.commit !== undefined && !(isString(r.commit) && /^[0-9a-f]{4,64}$/.test(r.commit))) c.bad("commit", "must be a commit hash or null");
  if (r.depth !== null && r.depth !== undefined) c.oneOf(r, "depth", DEPTHS);
  if (r.report_sha256 !== undefined && !(isString(r.report_sha256) && /^[0-9a-f]{64}$/.test(r.report_sha256))) c.bad("report_sha256", "must be 64 lower-case hex digits");
  if (!isObject(r.scope)) c.bad("scope", "must be an object with `full`");
  else {
    if (!isBool(r.scope.full)) c.bad("scope.full", "must be true or false");
    if (r.scope.paths !== undefined && !(Array.isArray(r.scope.paths) && r.scope.paths.every(isRepoPath))) c.bad("scope.paths", "must be a list of repo paths");
    c.optText(r.scope, "note", "scope.note");
  }
  const s = c.time(r, "started_at");
  const e = c.time(r, "ended_at");
  if (s && e && parseTime(r.ended_at) < parseTime(r.started_at)) c.bad("ended_at", "is before started_at");
  return c.errors.length ? { errors: c.errors } : { errors: [], run: r };
}

/** One finding line in a run's findings.jsonl. Returns { errors, warnings }. */
export function checkFinding(f, where) {
  const c = new Checker(where);
  if (!isObject(f)) return { errors: [`${where}: is not a JSON object`], warnings: [] };
  c.text(f, "id");
  const kindOk = c.kind(f.kind, "kind");
  c.text(f, "title");
  const stateOk = c.oneOf(f, "state", STATES);
  const fp = parseFingerprint(f.fingerprint);
  if (!fp) c.bad("fingerprint", "must be <kind>:<repo path>#<symbol>, with no line number");
  else if (kindOk && fp.kind !== f.kind) c.bad("fingerprint", `starts with "${fp.kind}" but kind is "${f.kind}"`);
  if (f.sink !== undefined && f.sink !== null) {
    if (!parseSink(f.sink)) c.bad("sink", "must be <repo path>#<symbol>");
    else if (fp && kindOk && f.fingerprint !== fingerprintOf(f.kind, f.sink)) c.bad("fingerprint", `must be "${fingerprintOf(f.kind, f.sink)}" (kind:sink)`);
  }
  if (f.severity !== undefined && f.severity !== null) c.oneOf(f, "severity", SEVERITIES);
  else if (stateOk && GRADED_STATES.includes(f.state)) c.bad("severity", `is required when state is ${f.state}`);
  if (f.confidence !== undefined && f.confidence !== null) c.oneOf(f, "confidence", CONFIDENCES);
  if (f.steps !== undefined && !(Array.isArray(f.steps) && f.steps.every(isText))) c.bad("steps", "must be a list of strings");
  for (const k of ["evidence", "checked"]) {
    if (f[k] === undefined) continue;
    if (!Array.isArray(f[k])) {
      c.bad(k, "must be a list");
      continue;
    }
    f[k].forEach((e, i) => {
      if (!isObject(e) || !isRepoPath(e.path)) c.bad(`${k}[${i}].path`, "must be a repo path");
      else if (e.line !== undefined && e.line !== null && !isLine(e.line)) c.bad(`${k}[${i}].line`, "must be a line number");
    });
  }
  if (f.lanes !== undefined && !(Array.isArray(f.lanes) && f.lanes.every(isText))) c.bad("lanes", "must be a list of strings");
  return { errors: c.errors, warnings: c.warnings };
}

/** findings.jsonl. Returns { errors, warnings, findings? }. An id and a fingerprint each appear once. */
export function checkRunFindings(text) {
  const p = parseLines(text, RUN_FILES.findings);
  if (p.errors) return { errors: p.errors, warnings: [] };
  const errors = [];
  const warnings = [];
  const seen = new Map();
  const ids = new Map();
  for (const { n, value } of p.values) {
    const where = `${RUN_FILES.findings} line ${n}`;
    const r = checkFinding(value, where);
    errors.push(...r.errors);
    warnings.push(...r.warnings);
    if (r.errors.length) continue;
    if (ids.has(value.id)) errors.push(`${where}: id ${value.id} is already on line ${ids.get(value.id)}; a run holds each id once`);
    else ids.set(value.id, n);
    if (seen.has(value.fingerprint)) errors.push(`${where}: fingerprint ${value.fingerprint} is already on line ${seen.get(value.fingerprint)}; a run holds each fingerprint once (fold the two)`);
    else seen.set(value.fingerprint, n);
  }
  return errors.length ? { errors, warnings } : { errors: [], warnings, findings: p.values.map((v) => v.value) };
}

/** coverage.json (optional). */
export function checkCoverage(text) {
  const p = parseJson(text, RUN_FILES.coverage);
  if (p.error) return { errors: [p.error] };
  const c = new Checker(RUN_FILES.coverage);
  const v = p.value;
  if (!isObject(v) || !Array.isArray(v.lanes)) return { errors: [`${RUN_FILES.coverage}: must be an object with a list \`lanes\``], warnings: [] };
  v.lanes.forEach((lane, i) => {
    if (!isObject(lane)) return c.bad(`lanes[${i}]`, "must be an object");
    c.text(lane, "lane", `lanes[${i}].lane`);
    if (!Array.isArray(lane.entry_points)) return c.bad(`lanes[${i}].entry_points`, "must be a list");
    lane.entry_points.forEach((ep, j) => {
      const key = `lanes[${i}].entry_points[${j}]`;
      if (!isObject(ep)) return c.bad(key, "must be an object");
      c.text(ep, "node", `${key}.node`);
      if (!isObject(ep.kinds)) return c.bad(`${key}.kinds`, "must be an object");
      for (const [k, s] of Object.entries(ep.kinds)) {
        if (!c.kind(k, `${key}.kinds`)) continue;
        if (!COVERAGE.includes(s)) c.bad(`${key}.kinds.${k}`, `must be one of ${COVERAGE.join(", ")}`);
      }
      c.optText(ep, "notes", `${key}.notes`);
    });
  });
  return { errors: c.errors, warnings: c.warnings };
}

/** notes.jsonl (optional): hardening notes. */
export function checkNotes(text) {
  const p = parseLines(text, RUN_FILES.notes);
  if (p.errors) return { errors: p.errors };
  const errors = [];
  for (const { n, value } of p.values) {
    const c = new Checker(`${RUN_FILES.notes} line ${n}`);
    if (!isObject(value)) {
      errors.push(`${RUN_FILES.notes} line ${n}: is not a JSON object`);
      continue;
    }
    c.text(value, "lane");
    c.text(value, "note");
    if (value.path !== undefined && value.path !== null && !isRepoPath(value.path)) c.bad("path", "must be a repo path");
    if (value.line !== undefined && value.line !== null && !isLine(value.line)) c.bad("line", "must be a line number");
    if (!isBool(value.owner_decision)) c.bad("owner_decision", "must be true or false");
    errors.push(...c.errors);
  }
  return { errors };
}

/** findings.json, the kept list. Its version is what matters most: a newer one is never rewritten. */
export function checkKept(text) {
  const p = parseJson(text, KEPT_FILE);
  if (p.error) return { errors: [p.error], warnings: [] };
  const v = p.value;
  const c = new Checker(KEPT_FILE);
  if (!c.version(v)) return { errors: c.errors, warnings: [] };
  const ids = new Set();
  if (!Array.isArray(v.runs)) c.bad("runs", "must be a list");
  else
    v.runs.forEach((r, i) => {
      if (!isObject(r) || !RUN_ID_RE.test(r.id || "") || !SOURCE_RE.test(r.source || "") || !REPO_RE.test(r.repo || "") || !isBool(r.full) || !isTime(r.ended_at))
        c.bad(`runs[${i}]`, "must carry id, source, repo, full and a real ended_at");
      else if (ids.has(r.id)) c.bad(`runs[${i}]`, `run ${r.id} is listed twice`);
      else {
        ids.add(r.id);
        if (!/^[0-9a-f]{64}$/.test(r.run_sha256 || "") || !/^[0-9a-f]{64}$/.test(r.findings_sha256 || ""))
          c.bad(`runs[${i}]`, "must carry run_sha256 and findings_sha256, required in version 1");
      }
    });
  if (!Array.isArray(v.findings)) c.bad("findings", "must be a list");
  else {
    const keys = new Map();
    v.findings.forEach((e, i) => {
      const key = `findings[${i}]`;
      if (!isObject(e) || !REPO_RE.test(e.repo || "") || !parseFingerprint(e.fingerprint) || !Array.isArray(e.runs) || !isObject(e.finding))
        return c.bad(key, "must carry repo, fingerprint, runs and finding");
      if (e.runs.length === 0 || !e.runs.every((id) => ids.has(id)) || !ids.has(e.last_run) || !ids.has(e.finding_run))
        return c.bad(key, "names a run that is not in `runs`");
      const k = entryKey(e.repo, e.fingerprint);
      if (keys.has(k)) return c.bad(key, `${e.repo} ${e.fingerprint} is also findings[${keys.get(k)}]; a finding is listed once`);
      keys.set(k, i);
      c.kind(e.kind, `${key}.kind`);
    });
  }
  return c.errors.length ? { errors: c.errors, warnings: c.warnings } : { errors: [], warnings: c.warnings, kept: v };
}

/** One decision's own rules, into checker `c`, its keys named under `key`. */
function checkDecisionInto(c, d, key) {
  const at = (k) => (key ? `${key}.${k}` : k);
  if (!isObject(d)) return c.bad(key, "must be an object");
  c.match(d, "repo", REPO_RE, "owner/name or name", at("repo"));
  if (!parseFingerprint(d.fingerprint)) c.bad(at("fingerprint"), "must be <kind>:<repo path>#<symbol>");
  if (c.oneOf(d, "decision", DECISIONS, at("decision"))) {
    if (d.decision === "filed") c.match(d, "log", LOG_REF_RE, "a log's ref, like LOG-12", at("log"));
    if (d.decision === "accepted" || d.decision === "not-a-problem") c.text(d, "reason", at("reason"));
  }
  c.text(d, "by", at("by"));
  c.time(d, "at", at("at"));
  return true;
}

/** triage.json, the person's decisions. Only `decide` (applyDecision) writes it; the check is for its readers and writers. */
export function checkTriage(text) {
  const p = parseJson(text, TRIAGE_FILE);
  if (p.error) return { errors: [p.error] };
  const v = p.value;
  const c = new Checker(TRIAGE_FILE);
  if (!c.version(v)) return { errors: c.errors };
  if (!Array.isArray(v.decisions)) return { errors: [`${TRIAGE_FILE} decisions: must be a list`] };
  const keys = new Set();
  v.decisions.forEach((d, i) => {
    const key = `decisions[${i}]`;
    if (!checkDecisionInto(c, d, key)) return;
    const k = `${d.repo}\n${d.fingerprint}`;
    if (keys.has(k)) c.bad(key, `${d.repo} ${d.fingerprint} has a decision already; keep one per finding`);
    keys.add(k);
  });
  return c.errors.length ? { errors: c.errors } : { errors: [], triage: v };
}

/**
 * One new decision, before it is recorded: the rules of a triage.json entry,
 * and `log` only on `filed` (a log on any other decision would be read as
 * where the fix is). Returns the errors, empty when it may be recorded.
 */
export function checkDecision(d) {
  const c = new Checker("decision");
  if (checkDecisionInto(c, d, "") && d.log !== undefined && d.decision !== "filed" && DECISIONS.includes(d.decision))
    c.bad("log", "goes only with filed");
  return c.errors;
}

/** An empty triage.json. */
export const emptyTriage = () => ({ version: VERSION, decisions: [] });

/** The keys that make two decisions the same; `at` is not one of them. */
const DECISION_SAME = ["decision", "log", "reason", "by"];

/**
 * Record a checked decision in a triage file (from checkTriage, or
 * emptyTriage()). It replaces the finding's earlier entry whole (repo and
 * fingerprint); every other entry and every top-level key stays as it was.
 * When the earlier entry already says the same (decision, log, reason, by)
 * nothing changes, so its first `at` is kept and recording again is safe.
 * Entries come out sorted by repo, then fingerprint. Never changes its input.
 * Returns { triage, changed, previous }.
 */
export function applyDecision(triage, decision) {
  const key = entryKey(decision.repo, decision.fingerprint);
  const previous = triage.decisions.find((d) => entryKey(d.repo, d.fingerprint) === key) ?? null;
  if (previous && DECISION_SAME.every((k) => (previous[k] ?? null) === (decision[k] ?? null))) return { triage, changed: false, previous };
  const out = structuredClone(triage);
  out.decisions = [...out.decisions.filter((d) => entryKey(d.repo, d.fingerprint) !== key), structuredClone(decision)].sort(entryOrder);
  return { triage: out, changed: true, previous };
}

/** triage.json as it is written. */
export const serializeTriage = (triage) => JSON.stringify(triage, null, 2) + "\n";

// ---------------------------------------------------------------------------
// Merging

/** Runs in time order: ended_at as an instant, then id. */
const runOrder = (a, b) => {
  const d = parseTime(a.ended_at) - parseTime(b.ended_at);
  return d !== 0 ? Math.sign(d) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};
const entryKey = (repo, fingerprint) => `${repo}\n${fingerprint}`;
const entryOrder = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0);
const isVerdict = (state) => VERDICT_STATES.includes(state);
/** Which report speaks for a finding: any verdict over a bare `suspected`, then the newest. */
const reportOrder = (stateA, runA, stateB, runB) => (isVerdict(stateA) !== isVerdict(stateB) ? (isVerdict(stateA) ? 1 : -1) : runOrder(runA, runB));

/** An empty kept list. */
export const emptyKept = () => ({ version: VERSION, runs: [], findings: [] });

/** The run's line in the kept list's `runs`. */
function runRecord(run, findings) {
  return {
    id: run.id,
    source: run.source,
    repo: run.repo,
    full: run.scope.full,
    commit: run.commit ?? null,
    depth: run.depth ?? null,
    started_at: run.started_at,
    ended_at: run.ended_at,
    findings: findings.length,
    run_sha256: digestOf(run),
    findings_sha256: digestOf(findings),
    // An importer's digest of the report it read: how a changed report is told from the same one.
    ...(run.report_sha256 !== undefined ? { report_sha256: run.report_sha256 } : {}),
  };
}

/**
 * Everything derived about one entry from the runs that reported it and the
 * full runs merged so far, so the result does not depend on the order runs
 * were merged in. `said` is each source's own newest report: { state, severity }.
 */
function derive(entry, byId, fullRuns, said) {
  const reporting = entry.runs.map((id) => byId.get(id)).filter(Boolean).sort(runOrder);
  entry.runs = reporting.map((r) => r.id);
  const bySource = new Map();
  for (const r of reporting) {
    if (!bySource.has(r.source)) bySource.set(r.source, []);
    bySource.get(r.source).push(r);
  }
  entry.sources = [...bySource.keys()].sort().map((source) => {
    const rs = bySource.get(source);
    const first = rs[0];
    const last = rs[rs.length - 1];
    // A full run of this source, for this repo, after the last one that
    // reported it, that did not report it: the first such run is where it
    // stopped being seen.
    const missedBy = fullRuns.find((f) => f.source === source && f.repo === entry.repo && runOrder(f, last) > 0 && !entry.runs.includes(f.id));
    const own = said.get(source) || { state: null, severity: null };
    return {
      source,
      state: own.state,
      severity: own.severity,
      first_seen: first.ended_at,
      last_seen: last.ended_at,
      last_run: last.id,
      seen: !missedBy,
      not_seen_in: missedBy ? missedBy.id : null,
    };
  });
  entry.first_seen = reporting[0].ended_at;
  entry.last_seen = reporting[reporting.length - 1].ended_at;
  entry.last_run = reporting[reporting.length - 1].id;
  entry.seen = entry.sources.some((s) => s.seen);
  return entry;
}

/** The order an entry's keys are written in; unknown keys keep their place after these. */
function shapeEntry(e) {
  const { repo, fingerprint, kind, title, state, severity, first_seen, last_seen, last_run, finding_run, seen, sources, runs, finding, ...rest } = e;
  return { repo, fingerprint, kind, title, state, severity, first_seen, last_seen, last_run, finding_run, seen, sources, runs, ...rest, finding };
}

/**
 * Merge one checked run (`run` from checkRun, `findings` from checkRunFindings)
 * into a kept list (from checkKept, or emptyKept()). Never removes an entry and
 * never touches a person's decision. Returns { kept, changed, counts } or
 * { error } when the run's id was merged before with another run.json or other findings.
 */
export function mergeRun(kept, run, findings) {
  const record = runRecord(run, findings);
  const known = kept.runs.find((r) => r.id === run.id);
  if (known) {
    if (known.run_sha256 !== record.run_sha256) return { error: `run ${run.id} was merged before with a different run.json; give a new run a new id` };
    if (known.findings_sha256 !== record.findings_sha256) return { error: `run ${run.id} was merged before with different findings; give a new run a new id` };
    return { kept, changed: false, counts: { added: 0, again: 0, not_seen: 0 } };
  }
  const out = structuredClone(kept);
  out.runs = [...out.runs, record].sort(runOrder);
  const byId = new Map(out.runs.map((r) => [r.id, r]));
  const fullRuns = out.runs.filter((r) => r.full);
  const entries = new Map(out.findings.map((e) => [entryKey(e.repo, e.fingerprint), e]));
  const wasSeen = new Map(out.findings.map((e) => [entryKey(e.repo, e.fingerprint), e.seen !== false]));
  // Each source's own newest report, per entry, as the kept list holds it.
  const said = new Map(out.findings.map((e) => [entryKey(e.repo, e.fingerprint), new Map((e.sources || []).map((s) => [s.source, { state: s.state ?? null, severity: s.severity ?? null, run: s.last_run }]))]));

  let added = 0;
  let again = 0;
  for (const f of findings) {
    const key = entryKey(run.repo, f.fingerprint);
    let e = entries.get(key);
    if (!e) {
      e = { repo: run.repo, fingerprint: f.fingerprint, runs: [] };
      entries.set(key, e);
      said.set(key, new Map());
      added++;
    } else again++;
    if (!e.runs.includes(run.id)) e.runs.push(run.id);
    const mine = said.get(key);
    const prev = mine.get(run.source);
    if (!prev || !byId.get(prev.run) || runOrder(record, byId.get(prev.run)) >= 0)
      mine.set(run.source, { state: f.state, severity: f.severity ?? null, run: run.id });
    // The report that speaks for the finding: the newest verdict, or, with no
    // verdict from any source, the newest report. Its title, state, severity
    // and the whole line as the run wrote it.
    const speaking = e.finding_run ? byId.get(e.finding_run) : null;
    if (!speaking || reportOrder(f.state, record, e.finding.state, speaking) >= 0) {
      e.kind = f.kind;
      e.title = f.title;
      e.state = f.state;
      e.severity = f.severity ?? null;
      e.finding_run = run.id;
      e.finding = f;
    }
  }
  let notSeen = 0;
  const findingsOut = [...entries.values()].map((e) => {
    const key = entryKey(e.repo, e.fingerprint);
    derive(e, byId, fullRuns, said.get(key));
    if (wasSeen.get(key) && !e.seen) notSeen++;
    return shapeEntry(e);
  });
  out.findings = findingsOut.sort(entryOrder);
  return { kept: out, changed: true, counts: { added, again, not_seen: notSeen } };
}

/** The kept list as it is written. */
export const serializeKept = (kept) => JSON.stringify(kept, null, 2) + "\n";
