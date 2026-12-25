#!/usr/bin/env node
// Brings another scanner's results into the security findings list: a Claude
// Security report folder, or any SARIF 2.1.0 file. No dependencies.
//
//   node security-import.mjs <CLAUDE-SECURITY-<timestamp> folder> --server <origin> --board <slug>
//   node security-import.mjs --sarif <file> --server <origin> --board <slug>
//       [--repo <owner/name>] [--repo-dir <path>] [--home <dir>] [--json]
//
// It never reads or writes findings.json. A finding's fingerprint comes from
// the report alone (<kind>:<sink>). It asks security-store.mjs for a run folder
// named after the report (new-run --id: the scanner's own scan id, else a
// digest of the report), writes run.json and findings.jsonl there whole, and
// calls the store's merge. When the store says that run is already merged, the
// report's digest decides: the same report changes nothing; a changed one is
// refused.
//
// The repo is --repo-dir, else the git working tree holding the report, else
// the folder the report sits in. Its name is --repo, else owner/name from its
// origin remote, else (SARIF) the log's repositoryUri, else the folder's
// name. Its `.logbook/map/`, when there is one, names each finding's node.
//
// Exit codes: 0 done (a report imported before is "already imported"), 1
// refused (a report that is not one, an invalid file, a merge the store
// refused; nothing imported), 3 could not run. The mapping from each
// scanner's states, severities and categories is in
// ../references/security-findings.md, "Importing another scanner's results".

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIDENCES, REPO_RE, RUN_FILES, RUN_ID_RE, SEVERITIES, SOURCE_RE, VERSION, digestOf, fingerprintOf, isRepoPath } from "./security-rules.mjs";
import { writeWhole } from "./security-store.mjs";
import { MAP_ROOT, matchGlob, selectMapFiles } from "../../map/scripts/map-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE = join(HERE, "security-store.mjs");

const USAGE = `usage:
  node security-import.mjs <CLAUDE-SECURITY folder> --server <origin> --board <slug> [options]
  node security-import.mjs --sarif <file> --server <origin> --board <slug> [options]
options: --repo <owner/name>  --repo-dir <path>  --home <dir>  --json`;

class CannotRun extends Error {}
class Refused extends Error {}

/** The source a Claude Security report is filed under. */
export const CLAUDE_SECURITY = "claude-security";
export const RESULTS_FILE = "CLAUDE-SECURITY-RESULTS.jsonl";
export const STAMP_PREFIX = "CLAUDE-SECURITY-REVISION-";
/** The stamp modes of a vulnerability scan. An attack surface analysis (`scan.attack-surface`) or a triage is not one. */
export const SCAN_MODES = ["scan.full", "scan.changes", "scan.commit"];

// ---------------------------------------------------------------------------
// Kinds from CWEs. The same table is in the reference file, and a test keeps
// the two equal. A CWE not listed is `other`. `money` has no CWE: a scanner's
// result is never placed there.

export const CWE_KINDS = {
  "access-control": [200, 250, 266, 267, 268, 269, 270, 271, 272, 273, 274, 276, 280, 281, 284, 285, 359, 425, 566, 639, 648, 668, 732, 862, 863, 915, 1220],
  "sign-in-and-sessions": [287, 288, 289, 290, 294, 302, 303, 304, 305, 306, 307, 308, 352, 384, 521, 565, 613, 614, 620, 640, 916, 1004, 1275, 1390, 1391],
  "secrets-and-config": [11, 16, 209, 215, 256, 257, 259, 260, 311, 312, 313, 315, 319, 321, 326, 327, 328, 330, 331, 335, 338, 489, 497, 522, 532, 538, 547, 798, 922, 942, 1021, 1188],
  "untrusted-input": [20, 74, 75, 77, 78, 79, 80, 83, 87, 88, 89, 90, 91, 93, 94, 95, 96, 113, 116, 117, 134, 138, 150, 159, 470, 502, 601, 611, 643, 652, 776, 838, 917, 943, 1236, 1284, 1321, 1333],
  "webhooks-and-outbound": [295, 297, 345, 346, 347, 354, 441, 610, 918, 924, 940],
  "files-and-storage": [22, 23, 24, 35, 36, 41, 59, 61, 62, 73, 377, 379, 434, 552],
  dependencies: [426, 427, 428, 494, 829, 830, 937, 1035, 1104, 1357, 1395],
  "agent-surfaces": [1039, 1426, 1427],
};
const KIND_OF_CWE = new Map(Object.entries(CWE_KINDS).flatMap(([kind, cwes]) => cwes.map((n) => [n, kind])));

/** Credential CWEs: a finding of one never carries its snippet, which quotes the credential. */
const CREDENTIAL_CWES = new Set([256, 257, 259, 260, 312, 313, 315, 321, 522, 532, 547, 798]);

/** A CWE's number from "CWE-89", "cwe-089", "89" or 89; null when it is none. */
export function cweNumber(v) {
  const m = /^(?:CWE-)?0*([1-9][0-9]{0,4})$/i.exec(String(v ?? "").trim().replace(/_/g, "-"));
  return m ? Number(m[1]) : null;
}

/** The kind of the first listed CWE among `cwes` (primary first); `other` when none is listed. */
export function kindOfCwes(cwes) {
  for (const c of cwes) {
    const k = KIND_OF_CWE.get(cweNumber(c));
    if (k) return k;
  }
  return "other";
}

const cweName = (v) => (cweNumber(v) === null ? null : `CWE-${cweNumber(v)}`);

// ---------------------------------------------------------------------------
// Secrets. A finding never holds a secret's value: a value shaped like a key
// or token is withheld from every text the importer carries, and a snippet
// that holds one (or belongs to a credential finding) is dropped.

const WITHHELD = "[withheld]";
const SECRET_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
// `apiKey = "…"`, `password: '…'`: the name stays, the value goes.
const SECRET_ASSIGNMENT = /((?:secret|token|passw(?:or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*)(["'`])([^"'`\s]{8,})\2/gi;

/** `text` with every value shaped like a secret withheld. */
export function withholdSecrets(text) {
  if (typeof text !== "string") return text;
  let out = text;
  for (const re of SECRET_SHAPES) out = out.replace(re, WITHHELD);
  return out.replace(SECRET_ASSIGNMENT, (_, name, q) => `${name}${q}${WITHHELD}${q}`);
}
export const holdsSecret = (text) => typeof text === "string" && withholdSecrets(text) !== text;

const textOf = (v) => (typeof v === "string" && v.trim() !== "" ? withholdSecrets(v.trim()) : null);
const textsOf = (v) => (Array.isArray(v) ? v.map(textOf).filter(Boolean) : []);

// ---------------------------------------------------------------------------
// Paths and sinks

/**
 * A scanner's file as a repo path the store accepts: `/`-separated, `./` and
 * inner `..` folded, never climbing out. Whitespace, `#`, `%` and `\` are
 * written %XX, so a file name holding one still makes a sink. Null when it
 * is not inside the repo.
 */
export function storePath(raw) {
  if (typeof raw !== "string" || raw === "" || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
  const folded = posix.normalize(raw.replace(/\\/g, "/"));
  if (folded === "." || folded === ".." || folded.startsWith("../") || folded.startsWith("/")) return null;
  const encoded = folded.replace(/[\s#%\\\0]/g, (c) => [...Buffer.from(c, "utf8")].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join(""));
  return isRepoPath(encoded) ? encoded : null;
}

/** A symbol as a sink carries it: one line, trimmed. */
const symbolOf = (v) => (typeof v === "string" ? v.replace(/[\r\n\0]+/g, " ").trim() : "");

/** The sink `<path>#<symbol>`; with no symbol, the rule in brackets: `(CWE-89)`, `(js/sql-injection)`. */
export const sinkOf = (path, symbol, rule) => `${path}#${symbolOf(symbol) || `(${symbolOf(rule) || "file"})`}`;

// ---------------------------------------------------------------------------
// The map: which node's paths hold a file. Read with the map skill's own
// selectMapFiles and matchGlob.

/** The map's nodes as { id, parent, paths }, or [] when the repo has no map. Never throws. */
export function readMapNodes(repoDir) {
  const root = join(repoDir, MAP_ROOT);
  const nodesDir = join(root, "nodes");
  let names;
  try {
    names = readdirSync(nodesDir);
  } catch {
    return [];
  }
  const files = names.map((n) => `${MAP_ROOT}/nodes/${n}`);
  const nodes = [];
  for (const f of selectMapFiles(files).nodes) {
    try {
      const n = JSON.parse(readFileSync(join(repoDir, f), "utf8"));
      const id = typeof n.id === "string" ? n.id : basename(f, ".json");
      const paths = Array.isArray(n.paths) ? n.paths.filter((p) => typeof p === "string" && p !== "") : [];
      nodes.push({ id, parent: typeof n.parent === "string" ? n.parent : null, paths });
    } catch {
      // a broken node file names no finding's node; map-check reports it
    }
  }
  return nodes;
}

/** The node whose paths hold `path`: a child over its parent, then the first by id; null when none does. */
export function nodeFor(path, nodes) {
  const hits = nodes.filter((n) => n.paths.some((g) => matchGlob(g, path)));
  const parents = new Set(hits.map((n) => n.parent).filter(Boolean));
  const best = hits.filter((n) => !parents.has(n.id)).map((n) => n.id).sort();
  return best[0] ?? null;
}

// ---------------------------------------------------------------------------
// Times

/** A time as the store writes it (UTC, `Z`, milliseconds only when there are some); null when unreadable. */
export function utc(v) {
  const t = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().replace(/\.000Z$/, "Z");
}

// ---------------------------------------------------------------------------
// Claude Security

const LOWER = (v) => (typeof v === "string" ? v.trim().toLowerCase() : null);

/** A Claude Security JSONL file name, as written: %XX read back when that is how it was written. */
function unpercent(file) {
  try {
    return decodeURIComponent(file);
  } catch {
    return file;
  }
}

/**
 * Read a Claude Security report folder's two files: the JSONL and the
 * REVISION stamp. Returns the report, or throws Refused.
 */
export function readClaudeSecurity(folder) {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new CannotRun(`no report folder at ${folder}`);
  const names = readdirSync(folder);
  const stamps = names.filter((n) => n.startsWith(STAMP_PREFIX) && n.endsWith(".json"));
  if (!names.includes(RESULTS_FILE))
    throw new Refused(`${folder} holds no ${RESULTS_FILE}: not a Claude Security scan report (an attack surface analysis or a triage is not one). Nothing imported.`);
  if (stamps.length === 0) throw new Refused(`${folder} holds no ${STAMP_PREFIX}<commit>.json: the report was not finished. Nothing imported.`);
  if (stamps.length > 1) throw new Refused(`${folder} holds ${stamps.length} ${STAMP_PREFIX}*.json files; a finished report has one. Nothing imported.`);
  return claudeSecurityReport({
    jsonl: readFileSync(join(folder, RESULTS_FILE), "utf8"),
    stamp: readFileSync(join(folder, stamps[0]), "utf8"),
    stampName: stamps[0],
  });
}

/**
 * A Claude Security report, from its files' text. Every finding it reports
 * passed its verification panel, so each is `confirmed` (`suspected` when the
 * stamp says the report is unverified). Returns { source, scan, rows,
 * warnings, digest }.
 */
export function claudeSecurityReport({ jsonl, stamp, stampName }) {
  let s;
  try {
    s = JSON.parse(stamp);
  } catch (e) {
    throw new Refused(`${stampName}: invalid JSON (${e.message}). Nothing imported.`);
  }
  if (s === null || typeof s !== "object") throw new Refused(`${stampName}: not a JSON object. Nothing imported.`);
  if (!SCAN_MODES.includes(s.mode))
    throw new Refused(`${stampName}: mode ${JSON.stringify(s.mode)} is not a scan's; only a scan's findings are imported. Nothing imported.`);
  const ended = utc(s.generated_at);
  if (!ended) throw new Refused(`${stampName}: generated_at is not a time. Nothing imported.`);
  const started = typeof s.duration_s === "number" && s.duration_s >= 0 ? utc(Date.parse(ended) - Math.round(s.duration_s * 1000)) : ended;
  const rev = s.revision && typeof s.revision === "object" ? s.revision : {};
  const commit = typeof rev.commit === "string" && /^[0-9a-f]{4,64}$/.test(rev.commit) ? rev.commit : null;
  const dirty = typeof rev.dirty === "boolean" ? rev.dirty : commit ? /-dirty\.json$/.test(stampName) : null;
  const prefix = typeof s.scan_prefix === "string" ? s.scan_prefix : "";
  const scope = Array.isArray(s.scope) ? s.scope : [];
  const verified = !s.verification || s.verification.status !== "unverified";
  const state = verified ? "confirmed" : "suspected";

  const warnings = [];
  const rows = [];
  const records = [];
  let left = 0;
  jsonl.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    let r;
    try {
      r = JSON.parse(line);
    } catch (e) {
      throw new Refused(`${RESULTS_FILE} line ${i + 1}: invalid JSON (${e.message}). Nothing imported.`);
    }
    records.push(r);
    const where = `${RESULTS_FILE} line ${i + 1}`;
    const skip = (why) => {
      left++;
      warnings.push(`${where}${r && typeof r.id === "string" ? ` (${r.id})` : ""}: ${why}; left out`);
    };
    if (r === null || typeof r !== "object" || typeof r.id !== "string" || r.id.trim() === "") return skip("no id");
    const raw = typeof r.file === "string" ? unpercent(r.file) : null;
    const file = raw === null ? null : posix.normalize(prefix + raw);
    const path = storePath(file);
    if (!path) return skip("no file inside the repo");
    const severity = LOWER(r.severity);
    if (!SEVERITIES.includes(severity)) return skip(`severity ${JSON.stringify(r.severity)} is not one the store knows`);
    const confidence = CONFIDENCES.includes(LOWER(r.confidence)) ? LOWER(r.confidence) : null;
    const cwe = cweName(r.cwe_id);
    const others = (Array.isArray(r.other_cwe_ids) ? r.other_cwe_ids : []).map(cweName).filter(Boolean);
    const credential = [cwe, ...others].some((c) => CREDENTIAL_CWES.has(cweNumber(c)));
    const snippet = typeof r.snippet === "string" && r.snippet.trim() !== "" && !credential && !holdsSecret(r.snippet) ? r.snippet : null;
    const line_ = Number.isInteger(r.line) && r.line >= 1 ? r.line : null;
    const also = (Array.isArray(r.also_at) ? r.also_at : []).flatMap((a) => {
      const p = a && typeof a.file === "string" ? storePath(posix.normalize(prefix + unpercent(a.file))) : null;
      if (!p) return [];
      return [
        {
          id: typeof a.id === "string" ? a.id : null,
          path: p,
          line: Number.isInteger(a.line) && a.line >= 1 ? a.line : null,
          title: textOf(a.title),
          cwe: cweName(a.cwe_id),
          severity: SEVERITIES.includes(LOWER(a.severity)) ? LOWER(a.severity) : null,
          recommendation: textOf(a.recommendation),
          scanner_id: typeof a.claudeSecurityPluginFindingId === "string" ? a.claudeSecurityPluginFindingId : null,
        },
      ];
    });
    rows.push({
      id: r.id.trim(),
      file: file,
      path,
      line: line_,
      sink: sinkOf(path, r.symbol, cwe || r.category),
      kind: kindOfCwes([cwe, ...others].filter(Boolean)),
      title: textOf(r.title) || `${r.category || cwe || "A weakness"} in ${path}`,
      state,
      severity,
      confidence,
      cwe,
      other_cwes: others,
      carry: {
        impact: textOf(r.impact),
        description: textOf(r.description),
        scenario: textOf(r.exploit_scenario),
        preconditions: textsOf(r.preconditions),
        recommendation: textOf(r.recommendation),
        category: textOf(r.category),
        snippet,
        scanner_id: typeof r.claudeSecurityPluginFindingId === "string" ? r.claudeSecurityPluginFindingId : null,
      },
      also,
    });
  });
  const why = notFull(s);
  if (left) warnings.push(`${left} row(s) left out, so the run is not counted as full: a full run would mark their earlier entries no longer seen`);
  // The report's digest leaves out when it was rendered: the same findings
  // rendered again are the same report.
  const { generated_at: _g, duration_s: _d, ...stampContent } = s;
  return {
    source: CLAUDE_SECURITY,
    identity: typeof s.scan_id === "string" ? s.scan_id : null,
    scan: {
      commit,
      dirty,
      started_at: started,
      ended_at: ended,
      full: why === null && left === 0,
      paths: scope.map(storePath).filter(Boolean),
      note: `Claude Security ${typeof s.plugin_version === "string" ? s.plugin_version + " " : ""}${s.mode}${verified ? "" : ", unverified"}${prefix ? `, under ${prefix}` : ""}, imported`,
      scanner_version: typeof s.plugin_version === "string" ? s.plugin_version : null,
    },
    rows,
    warnings,
    digest: digestOf({ findings: records, stamp: stampContent }),
  };
}

/**
 * Why a Claude Security stamp is not a full scan, or null when it is: a
 * verified `scan.full` of the whole repo, and nothing in its run_shape says
 * part of it went unread. Every sign must be there and clean; one missing
 * counts against it.
 */
export function notFull(s) {
  const shape = s.run_shape && typeof s.run_shape === "object" ? s.run_shape : null;
  const cov = shape && shape.research_coverage && typeof shape.research_coverage === "object" ? shape.research_coverage : null;
  if (s.mode !== "scan.full") return `mode ${s.mode}`;
  if (s.verification?.status !== "verified") return "not verified";
  if ((s.scan_prefix ?? "") !== "" || (Array.isArray(s.scope) && s.scope.length)) return "a scan of part of the repo";
  if (!shape) return "no run_shape";
  if (!Array.isArray(shape.skipped_components) || shape.skipped_components.length) return "skipped components";
  if (shape.completeness_check_outcome !== "checked") return `completeness check ${shape.completeness_check_outcome ?? "missing"}`;
  if (!Array.isArray(shape.unaccounted_top_level_dirs) || shape.unaccounted_top_level_dirs.length) return "top-level folders unaccounted for";
  if (shape.inventory_fallback !== null) return shape.inventory_fallback === undefined ? "no inventory_fallback" : "an inventory fallback";
  if (!cov) return "no research coverage";
  if (cov.not_reached !== 0 || cov.unaccounted !== 0) return "files not reached or in no account";
  // A cut list's counts cannot show that every file was read.
  if (cov.capped !== false) return "a coverage list cut short";
  return null;
}

// ---------------------------------------------------------------------------
// SARIF 2.1.0

/** A tool's name as a source: lower-case letters, digits, `.` and `-`. */
export function sourceOf(name) {
  const s = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return SOURCE_RE.test(s) ? s : "sarif";
}

/** SARIF's `security-severity` (a CVSS-like number), as GitHub grades it; null when absent. */
export function severityFromScore(v) {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n >= 9 ? "critical" : n >= 7 ? "high" : n >= 4 ? "medium" : "low";
}
const LEVEL_SEVERITY = { error: "high", warning: "medium", note: "low", none: null };
const PRECISION = { "very-high": "high", high: "high", medium: "medium", low: "low" };

/** Every CWE a rule or result names: in its tags (`external/cwe/cwe-079`, `CWE-79`) or its CWE relationships and taxa. */
function cwesOf(...bags) {
  const out = [];
  for (const b of bags) {
    if (!b || typeof b !== "object") continue;
    for (const t of b.properties?.tags ?? []) {
      const m = /(?:^|[/:])cwe[-/:]?0*([1-9][0-9]{0,4})$/i.exec(String(t));
      if (m) out.push(`CWE-${Number(m[1])}`);
    }
    for (const rel of [...(b.relationships ?? []).map((r) => r.target), ...(b.taxa ?? [])]) {
      if (rel && /cwe/i.test(rel.toolComponent?.name ?? "") && cweNumber(rel.id) !== null) out.push(`CWE-${cweNumber(rel.id)}`);
    }
  }
  return [...new Set(out)];
}

/** A SARIF location's file as a repo path: relative URIs as they are, file: URIs made relative to the repo. */
function sarifPath(loc, run, repoDir) {
  const art = loc?.physicalLocation?.artifactLocation;
  if (!art) return null;
  let uri = art.uri;
  let base = art.uriBaseId;
  if (typeof uri !== "string" && Number.isInteger(art.index)) {
    const a = run.artifacts?.[art.index]?.location;
    uri = a?.uri;
    base = base ?? a?.uriBaseId;
  }
  if (typeof uri !== "string" || uri === "") return null;
  // A relative URI is relative to the repo's top: a base such as %SRCROOT% is
  // where the tool's checkout was (often a CI runner's path), so it is not
  // followed, unless the base is itself a folder inside the repo.
  const baseUri = typeof base === "string" ? run.originalUriBaseIds?.[base]?.uri : undefined;
  const hasScheme = (u) => /^[a-z][a-z0-9+.-]*:/i.test(u);
  if (!hasScheme(uri) && typeof baseUri === "string" && baseUri !== "" && !hasScheme(baseUri) && !baseUri.startsWith("/")) uri = posix.join(baseUri, uri);
  if (uri.startsWith("file:")) {
    let abs;
    try {
      abs = fileURLToPath(uri);
    } catch {
      return null;
    }
    const rel = relative(repoDir, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
    return { file: rel.split(sep).join("/"), path: storePath(rel.split(sep).join("/")) };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return null;
  const file = posix.normalize(unpercent(uri.replace(/^\.\//, "")));
  return { file, path: storePath(file) };
}

/**
 * The rule a result names, as SARIF 2.1.0 looks it up (§3.27.6-7, §3.52): the
 * tool component `result.rule.toolComponent` names (by index into
 * tool.extensions, guid or name; the driver when absent), then the index
 * (`rule.index`, else `ruleIndex`) into that component's rules. A rule found
 * there whose id is not the result's ruleId is not taken: the id is then
 * looked up in that component, then in the driver and every extension.
 */
export function ruleOf(res, run) {
  const driver = run?.tool?.driver ?? {};
  const extensions = Array.isArray(run?.tool?.extensions) ? run.tool.extensions : [];
  const ref = res.rule && typeof res.rule === "object" ? res.rule : {};
  const tc = ref.toolComponent && typeof ref.toolComponent === "object" ? ref.toolComponent : null;
  let component = driver;
  if (tc) {
    component =
      (Number.isInteger(tc.index) ? extensions[tc.index] : null) ??
      [driver, ...extensions].find((c) => (typeof tc.guid === "string" && c.guid === tc.guid) || (typeof tc.name === "string" && c.name === tc.name)) ??
      null;
  }
  const id = typeof res.ruleId === "string" ? res.ruleId : typeof ref.id === "string" ? ref.id : null;
  const rulesOf = (c) => (c && Array.isArray(c.rules) ? c.rules : []);
  const index = Number.isInteger(ref.index) ? ref.index : Number.isInteger(res.ruleIndex) ? res.ruleIndex : null;
  const byIndex = index !== null ? rulesOf(component)[index] : null;
  if (byIndex && (id === null || byIndex.id === id)) return byIndex;
  if (id === null) return null;
  for (const c of [component, driver, ...extensions]) {
    const hit = rulesOf(c).find((r) => r && r.id === id);
    if (hit) return hit;
  }
  return null;
}

/** A result's function or symbol: its first logical location's qualified name, or name. */
function sarifSymbol(loc, run) {
  for (const l of loc?.logicalLocations ?? []) {
    const ref = Number.isInteger(l.index) ? run.logicalLocations?.[l.index] : null;
    const name = l.fullyQualifiedName || l.name || ref?.fullyQualifiedName || ref?.name;
    if (typeof name === "string" && name.trim() !== "") return name;
  }
  return "";
}

/**
 * A SARIF log's runs, one report each (a log may hold several tools' runs).
 * Every result is `suspected`: SARIF says what a tool matched, not that a
 * person or a checker confirmed it. Left out: results whose kind is not a
 * failure (`pass`, `notApplicable`, `informational`), results a suppression
 * accepted, results with baselineState `absent`, and results with no file in
 * the repo. `mtime` stands in for a run with no invocation times.
 */
export function sarifReports(text, { repoDir, mtime }) {
  let log;
  try {
    log = JSON.parse(text);
  } catch (e) {
    throw new Refused(`not a SARIF file: invalid JSON (${e.message}). Nothing imported.`);
  }
  if (!log || typeof log !== "object" || !Array.isArray(log.runs)) throw new Refused("not a SARIF file: no `runs` list. Nothing imported.");
  if (log.version !== undefined && log.version !== "2.1.0") throw new Refused(`SARIF version ${JSON.stringify(log.version)}; this reads 2.1.0. Nothing imported.`);
  return log.runs.map((run, ri) => {
    const driver = run?.tool?.driver ?? {};
    const source = sourceOf(driver.name);
    const inv = (run.invocations ?? [])[0] ?? {};
    const ended = utc(inv.endTimeUtc) || utc(inv.startTimeUtc) || utc(mtime);
    const started = utc(inv.startTimeUtc) || ended;
    const vcp = (run.versionControlProvenance ?? [])[0] ?? {};
    const commit = typeof vcp.revisionId === "string" && /^[0-9a-f]{4,64}$/.test(vcp.revisionId) ? vcp.revisionId : null;
    const warnings = [];
    const skipped = { notFailure: 0, suppressed: 0, absent: 0, noFile: 0 };
    const rows = [];
    (run.results ?? []).forEach((res, i) => {
      if (!res || typeof res !== "object") return;
      if (res.kind !== undefined && res.kind !== "fail" && res.kind !== "open" && res.kind !== "review") return skipped.notFailure++;
      if ((res.suppressions ?? []).some((s) => s && (s.status === undefined || s.status === "accepted"))) return skipped.suppressed++;
      if (res.baselineState === "absent") return skipped.absent++;
      const rule = ruleOf(res, run) ?? {};
      const ruleId = res.ruleId ?? res.rule?.id ?? rule.id ?? null;
      const loc = (res.locations ?? [])[0];
      const where = sarifPath(loc, run, repoDir);
      if (!where || !where.path) return skipped.noFile++;
      const line = loc?.physicalLocation?.region?.startLine;
      const cwes = cwesOf(res, rule);
      const severity =
        severityFromScore(res.properties?.["security-severity"]) ??
        severityFromScore(rule.properties?.["security-severity"]) ??
        LEVEL_SEVERITY[res.level ?? rule.defaultConfiguration?.level ?? "warning"] ??
        null;
      const message = textOf(res.message?.text) || textOf(rule.messageStrings?.[res.message?.id]?.text);
      const title = textOf(rule.shortDescription?.text) || textOf(rule.name) || (message ? message.split(/(?<=\.)\s/)[0].slice(0, 200) : null) || `${ruleId ?? "A result"} in ${where.path}`;
      const snippet = loc?.physicalLocation?.region?.snippet?.text;
      rows.push({
        id: typeof res.guid === "string" && res.guid !== "" ? res.guid : `${ruleId ?? `result-${i + 1}`}@${where.path}:${Number.isInteger(line) ? line : 0}`,
        file: where.file,
        path: where.path,
        line: Number.isInteger(line) && line >= 1 ? line : null,
        sink: sinkOf(where.path, sarifSymbol(loc, run), ruleId),
        kind: kindOfCwes(cwes),
        title,
        state: "suspected",
        severity,
        confidence: PRECISION[rule.properties?.precision] ?? null,
        cwe: cwes[0] ?? null,
        other_cwes: cwes.slice(1),
        carry: {
          description: message,
          recommendation: textOf(rule.help?.text) || textOf(rule.fullDescription?.text),
          rule: typeof ruleId === "string" ? ruleId : null,
          snippet: typeof snippet === "string" && snippet.trim() !== "" && !holdsSecret(snippet) && !cwes.some((c) => CREDENTIAL_CWES.has(cweNumber(c))) ? snippet : null,
        },
        also: [],
      });
    });
    if (skipped.notFailure) warnings.push(`${skipped.notFailure} result(s) of run ${ri} are not failures (pass, notApplicable, informational); left out`);
    if (skipped.suppressed) warnings.push(`${skipped.suppressed} result(s) of run ${ri} are suppressed; left out`);
    if (skipped.absent) warnings.push(`${skipped.absent} result(s) of run ${ri} are absent from the baseline; left out`);
    if (skipped.noFile) warnings.push(`${skipped.noFile} result(s) of run ${ri} name no file inside the repo; left out`);
    if (!ended) throw new Refused(`run ${ri} of the SARIF file has no time and the file's own time is unreadable. Nothing imported.`);
    const guid = run.automationDetails?.guid;
    return {
      source,
      repo: (run.versionControlProvenance ?? []).map((v) => repoFromRemote(v.repositoryUri)).find(Boolean) ?? null,
      identity: typeof guid === "string" && guid !== "" ? guid : null,
      scan: {
        commit,
        dirty: null,
        started_at: started,
        ended_at: ended,
        full: false,
        paths: [],
        note: `${typeof driver.name === "string" ? driver.name : "A SARIF tool"}${typeof driver.version === "string" ? ` ${driver.version}` : ""} (SARIF), imported`,
        scanner_version: typeof driver.version === "string" ? driver.version : typeof driver.semanticVersion === "string" ? driver.semanticVersion : null,
      },
      rows,
      warnings,
      digest: digestOf(run),
    };
  });
}

// ---------------------------------------------------------------------------
// From rows to a run

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };

/** A row as a findings.jsonl line, its places as evidence. */
function lineOf(row, node, commit, folded) {
  const also = [...row.also, ...folded];
  const evidence = [
    { path: row.path, ...(row.line ? { line: row.line } : {}), shows: "where the scanner reports it" },
    ...also.map((a) => ({ path: a.path, ...(a.line ? { line: a.line } : {}), shows: `also at${a.title ? `: ${a.title}` : ""}` })),
  ];
  const out = {
    id: row.id,
    kind: row.kind,
    title: row.title,
    node,
    sink: row.sink,
    cwe: row.cwe,
    ...(row.other_cwes.length ? { other_cwes: row.other_cwes } : {}),
    state: row.state,
    severity: row.severity,
    confidence: row.confidence,
    evidence,
    ...(also.length ? { also_at: also.map(({ id, path, line, title, cwe, severity, recommendation, scanner_id }) => ({ id, path, line, title, cwe, severity, recommendation, ...(scanner_id ? { scanner_id } : {}) })) } : {}),
  };
  for (const [k, v] of Object.entries(row.carry)) if (v !== null && !(Array.isArray(v) && v.length === 0)) out[k] = v;
  out.commit = commit;
  out.fingerprint = fingerprintOf(row.kind, row.sink);
  return out;
}

/**
 * A run's id: `<source>-<the report's own id>-<6 hex of the repo>`. The
 * report's own id is the scanner's (Claude Security's scan_id, a SARIF run's
 * automationDetails.guid), else 16 hex of the report's digest: never a time a
 * file system gave, so a touched or copied report is the same run.
 */
export function runIdOf(report, repo) {
  const own = typeof report.identity === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(report.identity) ? report.identity : null;
  const part = own ?? (report.identity ? digestOf(report.identity) : report.digest).slice(0, 16);
  const tag = digestOf(repo).slice(0, 6);
  const room = 100 - part.length - tag.length - 2;
  const id = `${report.source.slice(0, room).replace(/[.-]+$/, "")}-${part}-${tag}`;
  return RUN_ID_RE.test(id) ? id : `import-${digestOf([report.source, part]).slice(0, 16)}-${tag}`;
}

/**
 * The run's run.json and findings for a report, from the report alone: one
 * finding per row, its fingerprint `<kind>:<sink>`, its map node and its
 * places. Rows of one kind at one sink are one finding: folded into one line,
 * the higher severity (then confidence) first, the others kept as places.
 * Rows of different kinds never fold.
 */
export function buildRun(report, { repo, nodes = [] }) {
  const groups = new Map();
  for (const row of report.rows) {
    const fp = fingerprintOf(row.kind, row.sink);
    if (!groups.has(fp)) groups.set(fp, []);
    groups.get(fp).push(row);
  }
  const ids = new Set();
  const findings = [];
  for (const rows of groups.values()) {
    const [first, ...rest] = [...rows].sort(
      (a, b) => (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) || (CONFIDENCE_RANK[b.confidence] ?? 0) - (CONFIDENCE_RANK[a.confidence] ?? 0),
    );
    const folded = rest.map((r) => ({ id: r.id, path: r.path, line: r.line, title: r.title, cwe: r.cwe, severity: r.severity, recommendation: r.carry.recommendation ?? null, scanner_id: r.carry.scanner_id ?? null }));
    let id = first.id;
    for (let n = 2; ids.has(id); n++) id = `${first.id}~${n}`;
    ids.add(id);
    findings.push(lineOf({ ...first, id }, nodeFor(first.file ?? first.path, nodes), report.scan.commit, folded));
  }
  const run = {
    version: VERSION,
    id: runIdOf(report, repo),
    source: report.source,
    repo,
    commit: report.scan.commit,
    dirty: report.scan.dirty,
    depth: null,
    scope: { full: report.scan.full, ...(report.scan.paths.length ? { paths: report.scan.paths } : {}), note: report.scan.note },
    started_at: report.scan.started_at,
    ended_at: report.scan.ended_at,
    ...(report.identity ? { scan_id: report.identity } : {}),
    report_sha256: report.digest,
    ...(report.scan.scanner_version ? { scanner_version: report.scan.scanner_version } : {}),
  };
  return { run, findings };
}

// ---------------------------------------------------------------------------
// The repo

/** owner/name from a remote URL (`git@host:owner/name.git`, `https://host/owner/name`); null when it is none. */
export function repoFromRemote(url) {
  if (typeof url !== "string") return null;
  const m = /[/:]([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim());
  const r = m ? `${m[1]}/${m[2]}` : null;
  return r && REPO_RE.test(r) && !r.split("/").some((p) => p === "." || p === "..") ? r : null;
}

function git(dir, args) {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The command line

function parseArgs(args) {
  const out = { _: [] };
  const values = ["server", "board", "home", "repo", "repo-dir", "sarif"];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    const name = a.startsWith("--") ? (eq > 0 ? a.slice(2, eq) : a.slice(2)) : null;
    if (name === null) out._.push(a);
    else if (name === "json") out.json = true;
    else if (values.includes(name)) {
      if (eq > 0) out[name] = a.slice(eq + 1);
      else if (i + 1 < args.length) out[name] = args[++i];
      else throw new CannotRun(`--${name} needs a value\n${USAGE}`);
    } else throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
  }
  return out;
}

/** Run the store's command line: { code, stdout, message }. */
function storeCall(args, home) {
  const r = spawnSync(process.execPath, [STORE, ...args, ...(home ? ["--home", home] : [])], { encoding: "utf8", env: process.env });
  return { code: r.status, stdout: r.stdout, message: (r.stderr || "").trim().replace(/^security-store: /, "") || `security-store.mjs ${args[0]} failed` };
}
/** Run the store's command line. Returns its stdout; its refusal is ours. */
function store(args, home) {
  const r = storeCall(args, home);
  if (r.code === 0) return r.stdout;
  throw r.code === 1 ? new Refused(r.message) : new CannotRun(r.message);
}
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function main(argv) {
  const opts = parseArgs(argv);
  if (!opts.server) throw new CannotRun(`--server is required\n${USAGE}`);
  if (!opts.board) throw new CannotRun(`--board is required\n${USAGE}`);
  if (opts.sarif ? opts._.length !== 0 : opts._.length !== 1) throw new CannotRun(`give one Claude Security report folder, or --sarif <file>\n${USAGE}`);
  if (opts.repo !== undefined && !(REPO_RE.test(opts.repo) && !opts.repo.split("/").some((p) => p === "." || p === ".."))) throw new CannotRun(`--repo must be owner/name\n${USAGE}`);
  const home = opts.home;

  const input = resolve(opts.sarif ?? opts._[0]);
  if (!existsSync(input)) throw new CannotRun(`nothing at ${input}`);
  // The folder the report sits in: a Claude Security folder sits in the repo it scanned.
  const near = dirname(input);
  const repoDir = realpathSync(resolve(opts["repo-dir"] ?? git(near, ["rev-parse", "--show-toplevel"]) ?? near));

  let reports;
  if (opts.sarif) {
    if (!statSync(input).isFile()) throw new CannotRun(`--sarif needs a file: ${input}`);
    reports = sarifReports(readFileSync(input, "utf8"), { repoDir, mtime: statSync(input).mtimeMs });
  } else reports = [readClaudeSecurity(input)];

  const repo =
    opts.repo ??
    repoFromRemote(git(repoDir, ["remote", "get-url", "origin"])) ??
    (opts.sarif ? reports.map((r) => r.repo).find(Boolean) : null) ??
    basename(repoDir);
  if (!REPO_RE.test(repo)) throw new CannotRun(`cannot name the repo from ${repoDir}; pass --repo owner/name`);

  const nodes = readMapNodes(repoDir);
  const results = [];
  for (const report of reports) {
    for (const w of report.warnings) process.stderr.write(`security-import: warning: ${w}\n`);
    const { run, findings } = buildRun(report, { repo, nodes });
    // The store hands out the run's folder, or, under merge's lock, says the
    // run is already merged and with which report.
    const made = storeCall(["new-run", "--server", opts.server, "--board", opts.board, "--source", run.source, "--id", run.id, "--json"], home);
    const answer = parsed(made.stdout);
    if (made.code === 1 && answer?.merged === true) {
      if (answer.report_sha256 !== run.report_sha256)
        throw new Refused(
          `${run.source}: the report changed since it was imported as run ${run.id} (the same scan, other findings). ` +
            `A merged run is never rewritten; nothing imported.\n` +
            `To bring in new results, scan again, so the new report has its own scan id, and import that; or put this report back as it was.`,
        );
      results.push({ run: run.id, source: run.source, findings: findings.length, imported: false });
      if (!opts.json) process.stdout.write(`${run.source}: already imported as run ${run.id}; nothing changed\n`);
      continue;
    }
    if (made.code !== 0 || !answer?.run) throw made.code === 1 ? new Refused(made.message) : new CannotRun(made.message);
    // Written whole, by a temporary file and a rename: a symlink left there is replaced, never followed.
    writeWhole(join(answer.run, RUN_FILES.run), JSON.stringify(run, null, 2) + "\n");
    writeWhole(join(answer.run, RUN_FILES.findings), findings.map((f) => JSON.stringify(f)).join("\n") + (findings.length ? "\n" : ""));
    const merged = JSON.parse(store(["merge", answer.run, "--json"], home));
    results.push({ run: run.id, source: run.source, findings: findings.length, imported: true, ...merged });
    if (!opts.json)
      process.stdout.write(
        `${run.source}: imported ${findings.length} finding(s) as run ${run.id}: ${merged.added} new, ${merged.again} already listed, ${merged.not_seen} no longer seen\n`,
      );
  }
  if (opts.json) process.stdout.write(JSON.stringify(results, null, 2) + "\n");
  return 0;
}

const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === self) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`security-import: ${e.message}\n`);
    process.exitCode = e instanceof Refused ? 1 : 3;
  }
}
