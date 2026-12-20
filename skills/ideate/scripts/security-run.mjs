#!/usr/bin/env node
// The security audit's run folder: the mechanical steps between the workers'
// reports and the findings store, so the director merges, counts and writes by
// rule rather than by hand. No dependencies.
//
//   node security-run.mjs server
//       the Logbook server whose folder the findings go under, by the harness
//       loader's own rule (resolveServer); prints server=, from= and maybe note=
//   node security-run.mjs merge-lanes <run folder>
//       work/findings/<lane>.jsonl -> work/merged.jsonl: one finding per kind and
//       sink, crediting every lane that reached it; prints the counts as JSON
//   node security-run.mjs join <run folder> --repo <owner/name> --commit <sha>
//       --depth quick|standard --started-at <time> [--partial <note>]
//       work/merged.jsonl + work/verdicts/*.jsonl + work/coverage/*.json +
//       work/notes/*.jsonl + work/scope.json (+ work/lanes.json) -> run.json,
//       findings.jsonl, coverage.json, notes.jsonl and summary.md; prints the
//       counts as JSON
//   node security-run.mjs triage <run folder> [--also <run id>]...
//       the findings to triage, from the board's findings.json and triage.json:
//       every entry whose runs hold this run (or an --also run), whoever
//       reported it last; prints JSON
//
// What "checked" and "full" mean (the coverage line and run.json's
// scope.full follow the same rule, so neither can overstate):
//   - an entry point is checked when a lane marked access-control "examined"
//     and every other kind the depth reads "examined" or "n/a" (quick reads
//     access-control only; standard reads DOOR_KINDS). A kind no lane listed
//     for it counts as not read; "n/a" counts only when a finder wrote it.
//   - a run is full only at the standard depth, not narrowed (--partial), with
//     every entry point checked, both whole-repo kinds (REPO_KINDS) marked
//     "examined" on the whole repo (node "*") by their lanes, and, when
//     work/lanes.json lists the lanes drawn, a coverage file from each.
//
// The run folder is the one `security-store.mjs new-run` made; the workers
// write only under its work/ folder. After `join`, `security-store.mjs merge
// <run folder>` merges it into the board's kept list. The formats are in
// skills/_shared/references/security-findings.md.
//
// Exit codes: 0 done, 1 refused (a finding with no sink, a merged finding with
// no verdict, a grade on a finding that is not confirmed, a file the store would
// refuse, a folder inside a git working tree, triage on a run not in the store;
// nothing written), 3 could not run (a missing or bad argument, a missing input
// file, deep asked for).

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
/** How a kind's statuses combine across lanes that list the same entry point: the best reading counts. */
const STATUS_RANK = { examined: 3, "n/a": 2, partly: 1, not: 0 };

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

/**
 * The coverage line's numbers, against the scope's entry points, by the rule
 * at the top of this file. Never rounded up: an entry point no lane mentions,
 * or a kind no lane listed for it, is not read. Returns { checked, partly,
 * partlyWhat, notChecked, extra, repoKinds } (repoKinds: each whole-repo
 * kind's best status, or "not listed").
 */
export function countCoverage(entryPoints, lanes, depth = "standard") {
  const kinds = DEPTH_KINDS[depth] || DOOR_KINDS;
  const best = new Map(); // node -> { kind: status }
  for (const lane of lanes) {
    for (const ep of lane.entry_points || []) {
      const have = best.get(ep.node) || {};
      for (const [k, st] of Object.entries(ep.kinds || {})) {
        if (!(st in STATUS_RANK)) continue;
        if (!(k in have) || STATUS_RANK[st] > STATUS_RANK[have[k]]) have[k] = st;
      }
      best.set(ep.node, have);
    }
  }
  const checked = [];
  const partly = [];
  const notChecked = [];
  const partlyWhat = {};
  for (const id of entryPoints) {
    const have = best.get(id) || {};
    const read = (k) => (k === "access-control" ? have[k] === "examined" : have[k] === "examined" || have[k] === "n/a");
    if (kinds.every(read)) checked.push(id);
    else if (Object.values(have).some((st) => st === "examined" || st === "partly")) {
      partly.push(id);
      partlyWhat[id] = kinds.filter((k) => !read(k)).map((k) => `${k} ${have[k] ?? "not listed"}`);
    } else notChecked.push(id);
  }
  const whole = best.get(WHOLE_REPO) || {};
  const repoKinds = Object.fromEntries(REPO_KINDS.map((k) => [k, whole[k] ?? "not listed"]));
  const extra = [...best.keys()].filter((id) => id !== WHOLE_REPO && !entryPoints.includes(id)).sort();
  return { checked, partly, partlyWhat, notChecked, extra, repoKinds };
}

/**
 * Whether a run is full: standard, not narrowed, every entry point checked,
 * every whole-repo kind examined, and every lane drawn (lanes.json) reported.
 */
export function isFull({ depth, partial, entryPoints, cov, lanesWithoutCoverage = [] }) {
  return (
    depth === "standard" &&
    partial === undefined &&
    entryPoints.length > 0 &&
    cov.checked.length === entryPoints.length &&
    REPO_KINDS.every((k) => cov.repoKinds[k] === "examined") &&
    lanesWithoutCoverage.length === 0
  );
}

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
  const lanes = filesIn(join(dir, "work", "findings"), ".jsonl").map(({ name, text }) => ({ lane: name, findings: parseLines(text, `${name}.jsonl`, errors) }));
  if (errors.length) throw new Refused(`lanes not merged:\n  ${errors.join("\n  ")}`);
  const r = mergeLanes(lanes);
  if (r.errors.length) throw new Refused(`lanes not merged; nothing written:\n  ${r.errors.join("\n  ")}`);
  writeWhole(join(dir, "work", "merged.jsonl"), r.merged.map((f) => JSON.stringify(f)).join("\n") + (r.merged.length ? "\n" : ""));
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
  const scope = JSON.parse(readFileSync(scopePath, "utf8"));
  const entryPoints = (scope.entry_points || []).map((e) => e.id);
  const merged = parseLines(readFileSync(mergedPath, "utf8"), "merged.jsonl", errors);
  const verdicts = filesIn(join(work, "verdicts"), ".jsonl").flatMap(({ name, text }) => parseLines(text, `verdicts/${name}.jsonl`, errors));
  const laneCov = filesIn(join(work, "coverage"), ".json").map(({ name, text }) => {
    try {
      return JSON.parse(text);
    } catch (e) {
      errors.push(`coverage/${name}.json: invalid JSON (${e.message})`);
      return { lane: name, entry_points: [] };
    }
  });
  const notes = filesIn(join(work, "notes"), ".jsonl").flatMap(({ name, text }) => parseLines(text, `notes/${name}.jsonl`, errors));
  if (errors.length) throw new Refused(`run not joined; nothing written:\n  ${errors.join("\n  ")}`);

  const j = joinVerdicts(merged, verdicts, opts.commit);
  if (j.errors.length) throw new Refused(`run not joined; nothing written:\n  ${j.errors.join("\n  ")}`);
  const coverage = { lanes: laneCov };
  const coverageText = JSON.stringify(coverage, null, 2) + "\n";
  const notesText = notes.map((x) => JSON.stringify(x)).join("\n") + (notes.length ? "\n" : "");
  const cov = countCoverage(entryPoints, laneCov, opts.depth);
  // The lanes drawn (work/lanes.json, when the director saved it): each must have reported.
  let lanesWithoutCoverage = [];
  const lanesPath = join(work, "lanes.json");
  if (existsSync(lanesPath)) {
    let drawn;
    try {
      drawn = JSON.parse(readFileSync(lanesPath, "utf8"));
    } catch (e) {
      throw new Refused(`work/lanes.json: invalid JSON (${e.message}); nothing written`);
    }
    const reported = new Set(laneCov.map((l) => l.lane));
    lanesWithoutCoverage = (Array.isArray(drawn?.lanes) ? drawn.lanes : []).map((l) => l?.id).filter((id) => typeof id === "string" && !reported.has(id));
  }
  const full = isFull({ depth: opts.depth, partial: opts.partial, entryPoints, cov, lanesWithoutCoverage });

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
  process.stdout.write(JSON.stringify(triageList(k.kept, triage, runIds), null, 2) + "\n");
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
