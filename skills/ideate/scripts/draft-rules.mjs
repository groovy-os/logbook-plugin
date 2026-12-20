// The rules for an ideate draft file, as pure functions: no disk, no git, no
// clock. draft-check.mjs and draft.mjs only gather input and write output;
// everything that decides lives here, so a native viewer can port it.
//
// The format is defined in ../references/draft-format.md.

import { BOARD_RE, RUN_ID_RE, isTime, parseFingerprint } from "../../_shared/scripts/security-rules.mjs";

export const VERSION = 1;
export const STATUSES = ["understanding", "reading", "asking", "drafting", "ready", "filed"];
export const DEPTHS = ["quick", "standard", "deep"];
export const CHANGES = ["changed", "new", "read"];
export const STATES = ["code", "person", "assumed", "open"];
export const SIZES = ["S", "M", "L", "XL"];
export const UX = ["none", "at-build", "attached"];
export const LEVELS = ["info", "watch", "high"];
// Copied from the map format (skills/map/references/format.md), which this
// skill reads; kept here because a skill cannot depend on another's files.
export const KINDS = ["surface", "route", "module", "job", "table", "store", "data", "library", "service"];
export const HOWS = ["calls", "reads", "writes", "reads-writes", "renders", "emits", "imports"];
export const ROUND_MAX = 4;
export const SUMMARY_MAX = 80; // a proposed node's summary, as in the map
export const EXTERNAL_ID_MAX = 200; // the server's limit on external_id
export const SLUG_MAX = 60;
export const NOTES_MAX = 2000; // one reading note: enough for a brief writer, short enough to keep the draft small
export const SOURCE_ACTIONS = ["close", "keep", "update"];
// A board item's statuses, as the logbook server has them. An unknown one is a
// warning: a newer server may add one.
export const ITEM_STATUSES = ["backlog", "in_progress", "done", "stuck"];
// A source log someone may be working on: closing it needs the person's
// explicit, named confirmation (plan.replace_confirmed).
export const LIVE_STATUSES = ["in_progress", "stuck"];
export const SAID_MAX = 4000; // one thing the person typed, verbatim
export const SAID_TOTAL_MAX = 20000; // everything in `said` together
// Mode ids a draft may carry: the built ones have a file in references/modes/;
// the planned ones are named so a viewer can label them. Unknown ids are a
// warning, not an error, so a new mode does not break an older viewer.
export const MODES_BUILT = ["feature", "security"];
export const MODES_PLANNED = ["cleanup", "e2e", "frontend", "backend"];
// Built modes whose file says `Shape: audit-led`: they run their own steps 3
// and 4 (findings, then triage) and keep an `audit` record in the draft.
export const MODES_AUDIT = ["security"];
// How far an audit's run has got, in order: the scope saved in the run
// folder, doors.md written, the finders sent out, their findings merged by
// sink, the second readers sent out, the run's files joined, the run merged
// into the findings store. A resumed session goes on from here.
export const AUDIT_STAGES = ["scope", "doors", "finders", "merged", "second-readers", "written", "stored"];
// Keys that would put a finding's text into the draft. The draft points at the
// run folder; the findings stay there.
const FINDING_KEYS = ["findings", "verdicts", "merged"];
// The audit record's keys, and its workers' and coverage's: a closed set, so
// nothing else can be put in the draft (no title, no note, no finding text).
// Findings, their text and the lanes' entry points stay in the run folder.
export const AUDIT_KEYS = ["run", "server", "board", "commit", "started_at", "stage", "lanes", "batches", "coverage", "closer_runs"];
const WORKER_KEYS = ["id", "done"];
// A lane's or a batch's id: kebab-case, as security-run.mjs names their files.
const WORKER_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A server origin: http(s), a host, maybe a port; no path, query or credentials. */
function isOrigin(x) {
  if (!isString(x)) return false;
  try {
    const u = new URL(x);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && u.origin === x;
  } catch {
    return false;
  }
}
const COVERAGE_KEYS = ["checked", "total"];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Z][A-Z0-9]*-\d+$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isString = (v) => typeof v === "string";
const isId = (v) => isString(v) && ID_RE.test(v);
const isRepo = (v) => isString(v) && REPO_RE.test(v) && !v.split("/").some((p) => p === "." || p === "..");
const isSlug = (v) => isId(v) && v.length <= SLUG_MAX;
const at = (status, name) => STATUSES.indexOf(status) >= STATUSES.indexOf(name);
// A file:line citation somewhere in a note ("lib/auth.ts:40", "MapLoader.swift:72").
const EVIDENCE_RE = /[A-Za-z0-9_.\/-]+\.[A-Za-z0-9]+:\d+/;
// A path named by a plan log is covered by a draft touch's path when it is that
// path or sits under it (a folder, with or without its trailing slash).
const covers = (outer, inner) => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : `${outer}/`);

/** The idempotency key an item is filed with: stable across retries. */
export function externalId(draft, key) {
  return `ideate:${draft.slug}:${key}`;
}

/** The folder every draft lives under: ~/.logbook/ideate. */
export function draftsRoot(home) {
  if (!isString(home) || !home.startsWith("/")) throw new Error(`the home directory must be an absolute path: ${JSON.stringify(home)}`);
  const parts = home.split("/").filter((p) => p !== "");
  return "/" + [...parts, ".logbook", "ideate"].join("/");
}

/**
 * A repo's folder name under the drafts root: one path segment, and not `.` or
 * `..`. A dot-prefixed name (`.work`, a checkout with no remote) is fine: it
 * cannot leave the root.
 */
export const isRepoName = (v) => isString(v) && v !== "" && v !== "." && v !== ".." && !v.includes("/") && !v.includes("\0");

/**
 * Where the draft lives, and its slug. A path handed in (`--draft <path>`,
 * else LOGBOOK_DRAFT, both set by a viewer such as Flight Deck) wins, and then
 * the slug is the name of the draft file's folder, so the viewer knows the
 * path before the session starts. Otherwise the slug is the one made from the
 * idea. Either way the path is ~/.logbook/ideate/<repo name>/<slug>/draft.json,
 * never in the repo. Returns { path, slug, given }.
 */
export function draftPath({ env, home, repoName, slug, flag }) {
  const handed = isString(flag) && flag !== "" ? flag : env.LOGBOOK_DRAFT || null;
  if (handed !== null) {
    const { path, slug: folder } = givenDraft(handed, home);
    if (slug != null && slug !== folder) throw new Error(`the draft path names its slug "${folder}" (its folder); do not pass a different one (${JSON.stringify(slug)})`);
    return { path, slug: folder, given: true };
  }
  if (!isSlug(slug)) throw new Error(`slug must be kebab-case, at most ${SLUG_MAX} characters: ${JSON.stringify(slug)}`);
  if (!isRepoName(repoName)) throw new Error(`bad repo name: ${JSON.stringify(repoName)}`);
  return { path: `${draftsRoot(home)}/${repoName}/${slug}/draft.json`, slug, given: false };
}

/**
 * Check a draft path: the one a viewer hands in, and every path `save` is
 * given. It must be exactly <drafts root>/<repo name>/<slug>/draft.json:
 * absolute, no `.` or `..` segments, under ~/.logbook/ideate, one folder for
 * the repo, one named like a slug, and the file draft.json. So a draft is
 * never written into a repo or anywhere else. Returns { path, slug }.
 */
export function givenDraft(path, home) {
  const root = draftsRoot(home);
  const shape = `${root}/<repo name>/<slug>/draft.json`;
  if (!isString(path) || !path.startsWith("/")) throw new Error(`the draft path must be absolute (${shape}): ${JSON.stringify(path)}`);
  const parts = path.split("/").filter((p) => p !== "");
  if (parts.some((p) => p === "." || p === "..")) throw new Error(`the draft path must not contain . or .. segments: ${JSON.stringify(path)}`);
  const rootParts = root.split("/").filter((p) => p !== "");
  const inRoot = rootParts.every((p, i) => parts[i] === p);
  if (!inRoot || parts.length !== rootParts.length + 3 || parts[parts.length - 1] !== "draft.json") {
    throw new Error(`the draft path must be ${shape}: ${JSON.stringify(path)}`);
  }
  const repo = parts[parts.length - 3];
  if (!isRepoName(repo)) throw new Error(`bad repo name in the draft path: ${JSON.stringify(repo)}`);
  const folder = parts[parts.length - 2];
  if (!isSlug(folder)) throw new Error(`the draft's folder is its slug, so it must be kebab-case, at most ${SLUG_MAX} characters: ${JSON.stringify(folder)}`);
  return { path: "/" + parts.join("/"), slug: folder };
}

// When a draft was last saved, as a number to sort by; null when it is not a
// date. Compared as instants, not strings: "10:00+02:00" is before "09:00Z".
const savedAt = (row) => {
  const t = Date.parse(row.updated_at);
  return Number.isNaN(t) ? null : t;
};

/**
 * Summaries of saved drafts ({slug, text} each), newest first by the instant
 * in `updated_at`; drafts with no readable date after those with one; broken
 * ones last; ties by slug.
 */
export function listDrafts(entries) {
  const rows = entries.map(({ slug, text }) => {
    try {
      const d = JSON.parse(text);
      if (!isObject(d)) throw new Error("not an object");
      return { slug, ok: true, status: String(d.status ?? "?"), title: String(d.title ?? ""), mode: String(d.mode ?? ""), updated_at: String(d.updated_at ?? "") };
    } catch {
      return { slug, ok: false, status: "?", title: "(unreadable draft)", mode: "", updated_at: "" };
    }
  });
  const byTime = (a, b) => {
    const ta = savedAt(a);
    const tb = savedAt(b);
    if (ta === null || tb === null) return ta === tb ? 0 : ta === null ? 1 : -1;
    return tb - ta;
  };
  return rows.sort((a, b) => Number(b.ok) - Number(a.ok) || byTime(a, b) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** The short text report both command lines print. */
export function report(result) {
  const lines = [];
  for (const e of result.errors) lines.push(`error    ${e.code}  ${e.message}`);
  for (const w of result.warnings) lines.push(`warning  ${w.code}  ${w.message}`);
  lines.push(result.errors.length ? `draft: ${result.errors.length} error(s)` : "draft: valid");
  return lines.join("\n") + "\n";
}

export function exitCodeFor(result) {
  return result.errors.length > 0 ? 1 : 0;
}

/**
 * Check a draft's text. Returns { errors, warnings }, each finding
 * { code, key, message }. `folder`, when given, is the name of the folder the
 * draft is saved in; a slug that differs from it is a warning.
 */
export function checkDraft(text, { folder } = {}) {
  const errors = [];
  const warnings = [];
  const err = (code, key, message) => errors.push({ code, key, message });
  const warn = (code, key, message) => warnings.push({ code, key, message });

  let d;
  try {
    d = JSON.parse(text);
  } catch (e) {
    err("invalid-json", "", `invalid JSON: ${e.message}`);
    return { errors, warnings };
  }
  const v = new Validator(err);
  if (!v.object(d, "")) return { errors, warnings };

  // ---- top level
  if (v.has(d, "version") && d.version !== VERSION) err("unsupported-version", "version", `version ${JSON.stringify(d.version)} is not supported (expected ${VERSION})`);
  const status = v.has(d, "status") && v.oneOf(d.status, STATUSES, "status") ? d.status : null;
  const opening = status === "understanding";
  const auditLed = MODES_AUDIT.includes(d.mode);
  // mode: null only while the session opens (status understanding), before the
  // person has said what kind of session it is.
  if (v.has(d, "mode")) {
    if (d.mode === null) {
      if (status !== null && !opening) err("incomplete", "mode", `at ${status} the session has a mode`);
    } else if (v.id(d.mode, "mode") && !MODES_BUILT.includes(d.mode) && !MODES_PLANNED.includes(d.mode)) {
      warn("unknown-mode", "mode", `mode "${d.mode}" is not one this version knows`);
    }
  }
  if (v.has(d, "depth")) v.oneOf(d.depth, DEPTHS, "depth");
  const slugOk = v.has(d, "slug") && v.id(d.slug, "slug") && (d.slug.length <= SLUG_MAX || v.bad("slug", `at most ${SLUG_MAX} characters`));
  if (slugOk && isString(folder) && isSlug(folder) && folder !== d.slug) warn("slug-not-folder", "slug", `the slug "${d.slug}" is not the name of the draft's folder ("${folder}")`);
  if (v.has(d, "repo") && d.repo !== null && !isRepo(d.repo)) v.bad("repo", "must be owner/name, or null");
  // source: the log the session started from (/logbook:ideate LOG-46), or null.
  let source = null;
  if ("source" in d && d.source !== null) {
    if (isString(d.source) && REF_RE.test(d.source)) source = d.source;
    else v.bad("source", "the board ref of the log the session started from, such as LOG-46, or null");
  }
  // source_seen: where the source log stood when the session read it.
  let sourceLive = null; // null: unknown
  const liveWhy = [];
  if ("source_seen" in d && d.source_seen !== null) {
    if (source === null) v.bad("source_seen", "records the source log, but the draft has no source");
    else if (v.object(d.source_seen, "source_seen")) {
      const ss = d.source_seen;
      if (v.has(ss, "status", "source_seen") && v.nonEmpty(ss.status, "source_seen.status")) {
        if (!ITEM_STATUSES.includes(ss.status)) warn("unknown-status", "source_seen.status", `status "${ss.status}" is not one this version knows`);
        if (LIVE_STATUSES.includes(ss.status)) liveWhy.push(ss.status === "stuck" ? "it is stuck" : "it is in progress");
      }
      const list = (key, test, what) => {
        const k = `source_seen.${key}`;
        if (!v.has(ss, key, "source_seen") || !v.array(ss[key], k)) return [];
        ss[key].forEach((x, i) => { if (!test(x)) v.bad(`${k}[${i}]`, what); });
        return ss[key];
      };
      if (list("assignees", (x) => isString(x) && x.trim() !== "", "a non-empty name or email").length > 0) liveWhy.push("someone is assigned");
      if (list("prs", (x) => isString(x) && x.trim() !== "", "a pull request's URL").length > 0) liveWhy.push("a pull request is linked");
      list("blocked_by", (x) => isString(x) && REF_RE.test(x), "a board ref such as LOG-12");
      if (list("blocks", (x) => isString(x) && REF_RE.test(x), "a board ref such as LOG-12").length > 0) liveWhy.push("other logs wait on it");
      if (v.has(ss, "seen_at", "source_seen")) v.nonEmpty(ss.seen_at, "source_seen.seen_at");
      sourceLive = liveWhy.length > 0;
    }
  } else if (source !== null && status !== null && at(status, "ready")) {
    err("incomplete", "source_seen", `at ${status} the draft records where ${source} stood (source_seen)`);
  }
  // title: may be "" only while the session opens; the idea names it in step 1.
  if (v.has(d, "title") && v.string(d.title, "title") && d.title.trim() === "" && !opening) v.bad("title", "must be a non-empty string once step 1 is done");
  if (v.has(d, "pitch")) v.string(d.pitch, "pitch");
  // said: what the person typed, verbatim, so nothing they said is asked again.
  if ("said" in d && v.array(d.said, "said")) {
    let total = 0;
    d.said.forEach((x, i) => {
      if (!v.nonEmpty(x, `said[${i}]`)) return;
      const n = [...x].length;
      total += n;
      if (n > SAID_MAX) v.bad(`said[${i}]`, `at most ${SAID_MAX} characters; keep the part that carries intent, verbatim`);
    });
    if (total > SAID_TOTAL_MAX) v.bad("said", `at most ${SAID_TOTAL_MAX} characters in all; drop the parts that carry no intent`);
  }
  if (v.has(d, "updated_at")) v.nonEmpty(d.updated_at, "updated_at");
  if (v.has(d, "map")) v.boolean(d.map, "map");
  // ui_label: absent until the board's labels are read; then the label that
  // marks UI work (it makes logbook:loop require a UX spec), or null for none.
  const uiLabel = "ui_label" in d ? d.ui_label : undefined;
  if (uiLabel !== undefined && uiLabel !== null) v.nonEmpty(uiLabel, "ui_label");

  // ---- audit: an audit-led mode's run, by reference only
  for (const k of FINDING_KEYS) if (k in d) err("findings-in-draft", k, `the draft holds no findings; they stay in the run folder (audit.run)`);
  if ("audit" in d && d.audit !== null) {
    if (!auditLed) v.bad("audit", `only an audit-led mode (${MODES_AUDIT.join(", ")}) keeps an audit record`);
    else if (v.object(d.audit, "audit")) checkAudit(d.audit, v, err);
  }
  if (auditLed && status !== null && at(status, "asking")) {
    if (!isObject(d.audit)) err("incomplete", "audit", `at ${status} an audit's draft records its run (audit)`);
    else if (d.audit.stage !== "stored") err("incomplete", "audit.stage", `at ${status} the run is in the findings store (stage stored); triage reads it from there`);
  }

  // ---- touches
  const touched = new Set(); // "repo\nnode" and "repo\nnode\nnew"
  const touchedPaths = new Map(); // repo -> paths of its no-map touches
  if (v.has(d, "touches") && v.array(d.touches, "touches")) {
    d.touches.forEach((t, i) => {
      const k = `touches[${i}]`;
      if (!v.object(t, k)) return;
      if (v.has(t, "repo", k) && t.repo !== null && !isRepo(t.repo)) v.bad(`${k}.repo`, "must be owner/name, or null");
      let node = null;
      if (v.has(t, "node", k) && t.node !== null && v.id(t.node, `${k}.node`)) node = t.node;
      if (t.node === null) {
        if (!("paths" in t)) err("missing-key", `${k}.paths`, `missing "${k}.paths": a touch with no node names the paths it changes`);
        else if (v.array(t.paths, `${k}.paths`)) {
          t.paths.forEach((p, j) => v.nonEmpty(p, `${k}.paths[${j}]`));
          const list = touchedPaths.get(t.repo) ?? [];
          list.push(...t.paths.filter(isString));
          touchedPaths.set(t.repo, list);
        }
      }
      if (v.has(t, "change", k)) v.oneOf(t.change, CHANGES, `${k}.change`);
      if (v.has(t, "why", k)) v.string(t.why, `${k}.why`);
      if (node !== null) {
        touched.add(`${t.repo}\n${node}`);
        if (t.change === "new") touched.add(`${t.repo}\n${node}\nnew`);
      }
    });
  }

  // ---- reading: what step 2 read, kept for the brief writers in step 6
  if ("reading" in d && v.array(d.reading, "reading")) {
    d.reading.forEach((r, i) => {
      const k = `reading[${i}]`;
      if (!v.object(r, k)) return;
      if (v.has(r, "repo", k) && r.repo !== null && !isRepo(r.repo)) v.bad(`${k}.repo`, "must be owner/name, or null");
      if (v.has(r, "area", k)) v.nonEmpty(r.area, `${k}.area`);
      if (v.has(r, "notes", k) && v.nonEmpty(r.notes, `${k}.notes`)) {
        if ([...r.notes].length > NOTES_MAX) v.bad(`${k}.notes`, `at most ${NOTES_MAX} characters; keep what a brief needs and its file:line evidence`);
        else if (!EVIDENCE_RE.test(r.notes)) warn("reading-unevidenced", `${k}.notes`, "a reading note carries its file:line evidence");
      }
    });
  }

  // ---- proposed map changes, in the map's own shapes
  if (v.has(d, "proposed") && v.object(d.proposed, "proposed")) {
    const p = d.proposed;
    if (v.has(p, "nodes", "proposed") && v.array(p.nodes, "proposed.nodes")) {
      p.nodes.forEach((n, i) => {
        const k = `proposed.nodes[${i}]`;
        if (!v.object(n, k)) return;
        const idOk = v.has(n, "id", k) && v.id(n.id, `${k}.id`);
        if (v.has(n, "title", k)) v.nonEmpty(n.title, `${k}.title`);
        if (v.has(n, "kind", k) && v.nonEmpty(n.kind, `${k}.kind`) && !KINDS.includes(n.kind)) warn("unknown-kind", `${k}.kind`, `kind "${n.kind}" is not a map kind; viewers draw it as a module`);
        if (v.has(n, "band", k)) v.nonEmpty(n.band, `${k}.band`);
        if (v.has(n, "parent", k) && n.parent !== null) v.id(n.parent, `${k}.parent`);
        if (v.has(n, "summary", k) && v.nonEmpty(n.summary, `${k}.summary`) && [...n.summary].length > SUMMARY_MAX) v.bad(`${k}.summary`, `at most ${SUMMARY_MAX} characters`);
        if ("feature" in n) v.id(n.feature, `${k}.feature`);
        if (idOk && ![...touched].some((t) => t.endsWith(`\n${n.id}\nnew`))) warn("untracked-touch", k, `proposed node "${n.id}" is not in touches with change "new"`);
      });
    }
    if (v.has(p, "edges", "proposed") && v.array(p.edges, "proposed.edges")) {
      p.edges.forEach((e, i) => {
        const k = `proposed.edges[${i}]`;
        if (!v.object(e, k)) return;
        if (v.has(e, "from", k)) v.id(e.from, `${k}.from`);
        if (v.has(e, "to", k)) v.id(e.to, `${k}.to`);
        if (v.has(e, "how", k)) v.oneOf(e.how, HOWS, `${k}.how`);
        if ("at" in e) v.id(e.at, `${k}.at`);
        if ("contract" in e) v.boolean(e.contract, `${k}.contract`);
        if ("note" in e) v.string(e.note, `${k}.note`);
      });
    }
  }

  // ---- readiness
  const readiness = new Map(); // id -> state
  if (v.has(d, "readiness") && v.array(d.readiness, "readiness")) {
    d.readiness.forEach((r, i) => {
      const k = `readiness[${i}]`;
      if (!v.object(r, k)) return;
      let id = null;
      if (v.has(r, "id", k) && v.id(r.id, `${k}.id`)) {
        if (readiness.has(r.id)) err("duplicate-id", `${k}.id`, `readiness item "${r.id}" is listed twice`);
        else id = r.id;
      }
      if (v.has(r, "title", k)) v.nonEmpty(r.title, `${k}.title`);
      const stateOk = v.has(r, "state", k) && v.oneOf(r.state, STATES, `${k}.state`);
      if (v.has(r, "evidence", k) && v.string(r.evidence, `${k}.evidence`) && stateOk && r.state !== "open" && r.evidence.trim() === "") {
        v.bad(`${k}.evidence`, `a "${r.state}" item says how it was settled`);
      }
      if (id !== null) readiness.set(id, stateOk ? r.state : null);
      if (stateOk && r.state === "open" && status !== null && at(status, "ready")) err("incomplete", `${k}.state`, `"${r.id}" is still open; at ${status} every item is settled or assumed`);
    });
  }
  const refReadiness = (value, key) => {
    if (value === null) return;
    if (v.id(value, key) && !readiness.has(value)) err("unknown-ref", key, `no readiness item "${value}"`);
  };

  // ---- questions
  if (v.has(d, "questions") && v.array(d.questions, "questions")) {
    const perRound = new Map();
    d.questions.forEach((q, i) => {
      const k = `questions[${i}]`;
      if (!v.object(q, k)) return;
      if (v.has(q, "round", k) && v.positiveInt(q.round, `${k}.round`)) perRound.set(q.round, (perRound.get(q.round) ?? 0) + 1);
      if (v.has(q, "readiness", k)) refReadiness(q.readiness, `${k}.readiness`);
      if ("trigger" in q) v.string(q.trigger, `${k}.trigger`);
      if (v.has(q, "text", k)) v.nonEmpty(q.text, `${k}.text`);
      if ("options" in q && v.array(q.options, `${k}.options`)) q.options.forEach((o, j) => v.nonEmpty(o, `${k}.options[${j}]`));
      if (v.has(q, "recommended", k)) v.nonEmpty(q.recommended, `${k}.recommended`);
      if (v.has(q, "reason", k)) v.nonEmpty(q.reason, `${k}.reason`);
      if (v.has(q, "answer", k) && q.answer !== null) v.string(q.answer, `${k}.answer`);
    });
    for (const [round, n] of [...perRound].sort((a, b) => a[0] - b[0])) {
      if (n > ROUND_MAX) warn("round-too-long", `questions`, `round ${round} has ${n} questions; at most ${ROUND_MAX} at a time`);
    }
  }

  // ---- assumptions
  const assumedWritten = new Set();
  if (v.has(d, "assumptions") && v.array(d.assumptions, "assumptions")) {
    d.assumptions.forEach((a, i) => {
      const k = `assumptions[${i}]`;
      if (!v.object(a, k)) return;
      if (v.has(a, "readiness", k)) {
        refReadiness(a.readiness, `${k}.readiness`);
        if (isString(a.readiness)) assumedWritten.add(a.readiness);
      }
      if (v.has(a, "text", k)) v.nonEmpty(a.text, `${k}.text`);
    });
  }
  if (Array.isArray(d.readiness)) {
    d.readiness.forEach((r, i) => {
      if (isObject(r) && r.state === "assumed" && isString(r.id) && !assumedWritten.has(r.id)) {
        warn("assumed-unwritten", `readiness[${i}]`, `"${r.id}" is assumed, but no assumption says what was assumed`);
      }
    });
  }

  // ---- risks
  if (v.has(d, "risks") && v.array(d.risks, "risks")) {
    d.risks.forEach((r, i) => {
      const k = `risks[${i}]`;
      if (!v.object(r, k)) return;
      if ("repo" in r && r.repo !== null && !isRepo(r.repo)) v.bad(`${k}.repo`, "must be owner/name, or null");
      if ("node" in r && r.node !== null) v.id(r.node, `${k}.node`);
      if ("risk" in r && r.risk !== null) v.id(r.risk, `${k}.risk`);
      if (v.has(r, "level", k)) v.oneOf(r.level, LEVELS, `${k}.level`);
      if (v.has(r, "note", k)) v.nonEmpty(r.note, `${k}.note`);
    });
  }

  // ---- plan
  const logKeys = [];
  if (v.has(d, "plan")) {
    if (d.plan === null) {
      if (status !== null && at(status, "ready")) err("incomplete", "plan", `at ${status} the draft has a plan`);
    } else if (v.object(d.plan, "plan")) {
      const p = d.plan;
      if (v.has(p, "epic", "plan") && p.epic !== null && v.object(p.epic, "plan.epic")) {
        if (v.has(p.epic, "key", "plan.epic") && v.id(p.epic.key, "plan.epic.key") && slugOk) checkExternal(d, p.epic.key, "plan.epic.key", v);
        if (v.has(p.epic, "title", "plan.epic")) v.nonEmpty(p.epic.title, "plan.epic.title");
        if (v.has(p.epic, "summary", "plan.epic")) v.nonEmpty(p.epic.summary, "plan.epic.summary");
      }
      if (v.has(p, "logs", "plan") && v.array(p.logs, "plan.logs")) {
        if (p.logs.length === 0 && status !== null && at(status, "ready")) err("incomplete", "plan.logs", `at ${status} the plan has at least one log`);
        const seen = new Set(isObject(p.epic) && isString(p.epic.key) ? [p.epic.key] : []);
        p.logs.forEach((l, i) => {
          const k = `plan.logs[${i}]`;
          logKeys.push(isObject(l) && isString(l.key) ? l.key : null);
          if (!v.object(l, k)) return;
          if (v.has(l, "key", k) && v.id(l.key, `${k}.key`)) {
            if (seen.has(l.key)) err("duplicate-id", `${k}.key`, `key "${l.key}" is used twice in the plan`);
            seen.add(l.key);
            if (slugOk) checkExternal(d, l.key, `${k}.key`, v);
          }
          if (v.has(l, "title", k)) v.nonEmpty(l.title, `${k}.title`);
          if (v.has(l, "summary", k) && v.nonEmpty(l.summary, `${k}.summary`) && [...l.summary].length > 120) v.bad(`${k}.summary`, "at most 120 characters (the board's index row)");
          if (v.has(l, "size", k) && v.oneOf(l.size, SIZES, `${k}.size`) && l.size === "XL") warn("xl-log", `${k}.size`, "an XL log is almost always an epic of smaller logs");
          const labels = v.has(l, "labels", k) && v.array(l.labels, `${k}.labels`) ? l.labels.filter((x) => v.nonEmpty(x, `${k}.labels`)) : [];
          // repo: where the log is built; optional, defaulting to the draft's.
          let logRepo = d.repo;
          if ("repo" in l) {
            if (l.repo !== null && !isRepo(l.repo)) v.bad(`${k}.repo`, "must be owner/name, or null");
            else logRepo = l.repo;
          }
          if (v.has(l, "touches", k) && v.array(l.touches, `${k}.touches`)) {
            const repos = new Set();
            l.touches.forEach((t, j) => {
              const tk = `${k}.touches[${j}]`;
              if (!v.object(t, tk)) return;
              if (v.has(t, "repo", tk)) {
                if (t.repo !== null && !isRepo(t.repo)) v.bad(`${tk}.repo`, "must be owner/name, or null");
                else repos.add(t.repo);
              }
              if (!v.has(t, "node", tk)) return;
              if (t.node === null) {
                // A repo with no map: the touch names paths, matched against the
                // draft's no-map touches for the same repo.
                if (!("paths" in t)) err("missing-key", `${tk}.paths`, `missing "${tk}.paths": a touch with no node names the paths it changes`);
                else if (v.array(t.paths, `${tk}.paths`)) {
                  const known = touchedPaths.get(t.repo) ?? [];
                  t.paths.forEach((p, n) => {
                    if (v.nonEmpty(p, `${tk}.paths[${n}]`) && !known.some((q) => covers(q, p))) {
                      warn("untracked-touch", `${tk}.paths[${n}]`, `"${p}" is not among the draft's touched paths for ${t.repo ?? "this repo"}`);
                    }
                  });
                }
              } else if (v.id(t.node, `${tk}.node`) && !touched.has(`${t.repo}\n${t.node}`)) {
                warn("untracked-touch", tk, `"${t.node}" is not in the draft's touches`);
              }
            });
            if (repos.size === 1 && !repos.has(logRepo)) {
              const [only] = repos;
              warn("repo-unsaid", `${k}.repo`, `every touch of this log is in ${only ?? "this repo"}, but it would be built in ${logRepo ?? "this repo"}; set its repo`);
            }
          }
          if (v.has(l, "blocked_by", k) && v.array(l.blocked_by, `${k}.blocked_by`)) {
            for (const b of l.blocked_by) {
              if (!Number.isInteger(b) || b < 0) v.bad(`${k}.blocked_by`, "holds indexes of other logs in plan.logs");
              else if (b === i) v.bad(`${k}.blocked_by`, "a log cannot block itself");
              else if (b >= p.logs.length) err("unknown-ref", `${k}.blocked_by`, `no log at index ${b}`);
            }
          }
          if (v.has(l, "acceptance", k) && v.array(l.acceptance, `${k}.acceptance`)) {
            l.acceptance.forEach((a, j) => v.nonEmpty(a, `${k}.acceptance[${j}]`));
            if (l.acceptance.length === 0 && status !== null && at(status, "ready")) err("incomplete", `${k}.acceptance`, "a log has acceptance criteria before it is ready");
          }
          if (v.has(l, "ux", k) && v.oneOf(l.ux, UX, `${k}.ux`)) {
            if (l.ux === "none" && isString(uiLabel) && labels.some((x) => x.toLowerCase() === uiLabel.toLowerCase())) {
              warn("ux-unsaid", `${k}.ux`, `a log labelled "${uiLabel}" (the board's UI label) should say ux: at-build or attached`);
            }
            if (l.ux === "at-build" && uiLabel === null) {
              // No UI label on the board: nothing makes logbook:loop run logbook:ux
              // later, so the spec has to be attached at filing.
              const f = status !== null && at(status, "ready") ? err : warn;
              f("ux-unenforced", `${k}.ux`, "the board has no UI label, so nothing will run logbook:ux before the build; attach the UX spec (ux: attached)");
            } else if (l.ux === "at-build" && isString(uiLabel) && !labels.some((x) => x.toLowerCase() === uiLabel.toLowerCase())) {
              warn("ux-unenforced", `${k}.labels`, `ux: at-build relies on the board's UI label "${uiLabel}", which this log does not carry`);
            }
          }
        });
        // closes: an audit's fix log names the findings it closes, by
        // fingerprint, so filing records each decision in triage.json.
        // not_a_problem: a log that writes down why findings decided "Not a
        // problem" are safe names them here instead; filing records nothing
        // for them (their decision was recorded at triage). Every audit log
        // names at least one finding, and a finding is named by one log only.
        const named = new Map();
        let docLog = null;
        const fingerprints = (l, key, k) => {
          if (!(key in l)) return [];
          if (!auditLed) {
            v.bad(`${k}.${key}`, "only an audit-led mode's logs name findings");
            return [];
          }
          if (!v.array(l[key], `${k}.${key}`)) return [];
          l[key].forEach((fp, j) => {
            if (!parseFingerprint(fp)) return v.bad(`${k}.${key}[${j}]`, "a finding's fingerprint, <kind>:<path>#<symbol>");
            if (named.has(fp)) err("duplicate-id", `${k}.${key}[${j}]`, `${fp} is already named by ${named.get(fp)}; one log per finding`);
            else named.set(fp, k);
          });
          return l[key];
        };
        p.logs.forEach((l, i) => {
          if (!isObject(l)) return;
          const k = `plan.logs[${i}]`;
          const closes = fingerprints(l, "closes", k);
          const safe = fingerprints(l, "not_a_problem", k);
          if (auditLed && Array.isArray(l.not_a_problem) && l.not_a_problem.length > 0) {
            if (docLog !== null) err("duplicate-id", `${k}.not_a_problem`, `${docLog} is already the documentation log; one log holds every not-a-problem line`);
            else docLog = k;
          }
          if (auditLed && status !== null && at(status, "ready") && closes.length === 0 && safe.length === 0 && !(Array.isArray(l.not_a_problem) && l.not_a_problem.length > 0)) {
            err("incomplete", `${k}.closes`, "a fix log names the findings it closes, by fingerprint (a log writing down why findings are not a problem names them in not_a_problem)");
          }
        });
        const cycle = findCycle(p.logs);
        if (cycle) err("blocked-by-cycle", "plan.logs", `blocked_by goes round in a circle: ${cycle.join(" → ")}`);
      }
      // source: what happens to the log the session started from.
      if ("source" in p && p.source !== null) {
        if (v.oneOf(p.source, SOURCE_ACTIONS, "plan.source")) {
          if (source === null) v.bad("plan.source", "says what happens to the source log, but the draft has no source");
          else if (p.source === "update" && !(p.epic === null && Array.isArray(p.logs) && p.logs.length === 1)) v.bad("plan.source", "update (the source log is rewritten in place) needs a single-log plan with no epic");
          // A single log that replaces the source closes it (close is right when
          // the source has tasks the plan drops and the board cannot remove
          // tasks); keeping the source open beside it files a twin.
          else if (p.source === "keep" && p.epic === null && Array.isArray(p.logs) && p.logs.length === 1) warn("source-twin", "plan.source", `a single-log plan with keep leaves ${source} open beside a second log for the same work; update it in place (source: update), or replace it (close) if the person chose that`);
          // close replaces the source: never on a live source without the
          // person's explicit, named confirmation.
          if (p.source === "close" && source !== null && sourceLive === true && p.replace_confirmed !== true) {
            const f = status !== null && at(status, "ready") ? err : warn;
            f("unconfirmed-replace", "plan.replace_confirmed", `${source} is live (${liveWhy.join(", ")}); replacing it needs the person's explicit confirmation (plan.replace_confirmed: true)`);
          }
        }
      } else if (source !== null && status !== null && at(status, "ready")) {
        err("incomplete", "plan.source", `at ${status} the plan says what happens to ${source}: close, keep or update`);
      }
      if ("replace_confirmed" in p && v.boolean(p.replace_confirmed, "plan.replace_confirmed") && p.replace_confirmed && p.source !== "close") {
        v.bad("plan.replace_confirmed", "confirms replacing the source, but the plan does not replace it (source: close)");
      }
      // superseded_tasks: the source's old tasks an in-place update leaves on its
      // checklist, marked superseded, because the board cannot remove them.
      if ("superseded_tasks" in p && v.array(p.superseded_tasks, "plan.superseded_tasks")) {
        const criteria = new Set(Array.isArray(p.logs) ? p.logs.flatMap((l) => (isObject(l) && Array.isArray(l.acceptance) ? l.acceptance : [])) : []);
        p.superseded_tasks.forEach((t, i) => {
          if (!v.nonEmpty(t, `plan.superseded_tasks[${i}]`)) return;
          if (criteria.has(t)) v.bad(`plan.superseded_tasks[${i}]`, "is also an acceptance criterion; a task either still holds or no longer applies");
        });
        if (p.superseded_tasks.length > 0 && p.source !== "update") v.bad("plan.superseded_tasks", "belongs to an in-place update of the source (source: update)");
      }
    }
  }

  // ---- filed
  if (v.has(d, "filed")) {
    if (d.filed === null) {
      if (status === "filed") err("incomplete", "filed", "a filed draft records the refs it filed");
    } else if (v.object(d.filed, "filed")) {
      if (v.has(d.filed, "epic", "filed")) {
        if (d.filed.epic !== null && !(isString(d.filed.epic) && REF_RE.test(d.filed.epic))) v.bad("filed.epic", "a board ref such as LOG-12, or null");
        // A plan with an epic files it in the same call as its logs; at filed
        // its ref must be here. null is right only for a single-log plan, or
        // at ready, while filing is still under way.
        if (d.filed.epic === null && status === "filed" && isObject(d.plan) && isObject(d.plan.epic)) err("incomplete", "filed.epic", "no ref for the epic; the plan has one");
      }
      // documents: what this session attached, so a resume never overwrites a
      // document someone changed since.
      if ("documents" in d.filed && v.array(d.filed.documents, "filed.documents")) {
        d.filed.documents.forEach((x, i) => {
          const k = `filed.documents[${i}]`;
          if (!v.object(x, k)) return;
          if (v.has(x, "ref", k) && !(isString(x.ref) && REF_RE.test(x.ref))) v.bad(`${k}.ref`, "a board ref such as LOG-12");
          if (v.has(x, "name", k) && v.nonEmpty(x.name, `${k}.name`) && !x.name.endsWith(".md")) v.bad(`${k}.name`, "a markdown file name such as ux-spec.md");
          if (v.has(x, "size", k) && !(Number.isInteger(x.size) && x.size >= 0)) v.bad(`${k}.size`, "the size in bytes the tool reported");
        });
      }
      // source_closed: this session closed the source (the last step of a
      // replacement), so a resume can tell "not closed yet" from "reopened".
      if ("source_closed" in d.filed && v.boolean(d.filed.source_closed, "filed.source_closed") && d.filed.source_closed && !(isObject(d.plan) && d.plan.source === "close")) {
        v.bad("filed.source_closed", "only a plan that replaces its source (source: close) closes it");
      }
      if (v.has(d.filed, "logs", "filed") && v.array(d.filed.logs, "filed.logs")) {
        const got = new Set();
        d.filed.logs.forEach((f, i) => {
          const k = `filed.logs[${i}]`;
          if (!v.object(f, k)) return;
          if (v.has(f, "key", k) && v.id(f.key, `${k}.key`)) got.add(f.key);
          if (v.has(f, "ref", k) && !(isString(f.ref) && REF_RE.test(f.ref))) v.bad(`${k}.ref`, "a board ref such as LOG-12");
        });
        const missing = logKeys.filter((key) => key !== null && !got.has(key));
        if (status === "filed" && missing.length > 0) err("incomplete", "filed.logs", `no ref for ${missing.join(", ")}`);
        if (source !== null && isObject(d.plan) && d.plan.source === "update" && d.filed.logs.length === 1 && isObject(d.filed.logs[0]) && d.filed.logs[0].ref !== source) {
          warn("source-twin", "filed.logs[0].ref", `the plan updates ${source} in place, but the log was filed as ${d.filed.logs[0].ref}`);
        }
      }
    }
  }

  return { errors: sort(errors), warnings: sort(warnings) };
}

/** An audit's run folder: <home>/.logbook/security/<host>/<board>/runs/<run id>, absolute. */
function isRunFolder(path) {
  if (!isString(path) || !path.startsWith("/")) return false;
  const parts = path.split("/").slice(1);
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  const tail = parts.slice(-6);
  return (
    tail.length === 6 &&
    tail[0] === ".logbook" &&
    tail[1] === "security" &&
    /^[a-z0-9._-]+$/.test(tail[2]) &&
    BOARD_RE.test(tail[3]) &&
    tail[4] === "runs" &&
    RUN_ID_RE.test(tail[5])
  );
}

function checkAudit(a, v, err) {
  const closed = (obj, allowed, at) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) err("findings-in-draft", `${at}.${k}`, `${at} holds only ${allowed.join(", ")}; findings and their text stay in the run folder (audit.run)`);
  };
  closed(a, AUDIT_KEYS, "audit");
  if (v.has(a, "run", "audit") && !isRunFolder(a.run)) v.bad("audit.run", "the run folder security-store.mjs new-run made: ~/.logbook/security/<server host>/<board>/runs/<run id>, as an absolute path");
  if (v.has(a, "server", "audit") && !isOrigin(a.server)) v.bad("audit.server", "the server's origin, https://host[:port], no path");
  if (v.has(a, "board", "audit") && !(isString(a.board) && BOARD_RE.test(a.board))) v.bad("audit.board", "the board's slug");
  if (v.has(a, "commit", "audit") && a.commit !== null && !(isString(a.commit) && /^[0-9a-f]{4,64}$/.test(a.commit))) v.bad("audit.commit", "the commit read, as hex, or null");
  if (v.has(a, "started_at", "audit") && !isTime(a.started_at)) v.bad("audit.started_at", "a UTC time like 2026-12-19T09:40:00Z");
  const stage = v.has(a, "stage", "audit") && v.oneOf(a.stage, AUDIT_STAGES, "audit.stage") ? AUDIT_STAGES.indexOf(a.stage) : -1;
  const past = (name) => stage >= AUDIT_STAGES.indexOf(name);
  const workers = (key) => {
    const k = `audit.${key}`;
    if (!v.has(a, key, "audit") || !v.array(a[key], k)) return null;
    a[key].forEach((w, i) => {
      if (!v.object(w, `${k}[${i}]`)) return;
      closed(w, WORKER_KEYS, `${k}[${i}]`);
      if (v.has(w, "id", `${k}[${i}]`) && !(isString(w.id) && WORKER_ID_RE.test(w.id))) v.bad(`${k}[${i}].id`, "a lane's or batch's name, kebab-case (session-routes, batch-1)");
      if (v.has(w, "done", `${k}[${i}]`)) v.boolean(w.done, `${k}[${i}].done`);
    });
    return a[key];
  };
  const lanes = workers("lanes");
  const batches = workers("batches");
  if (lanes && stage >= 0) {
    if (past("finders") && lanes.length === 0) err("incomplete", "audit.lanes", "from the finders on, the audit lists its lanes");
    else if (past("merged") && lanes.some((l) => isObject(l) && l.done !== true)) err("incomplete", "audit.lanes", "the merge waits for every finder: a lane is not done");
  }
  if (batches && stage >= 0 && past("written") && batches.some((b) => isObject(b) && b.done !== true)) err("incomplete", "audit.batches", "the join waits for every second reader: a batch is not done");
  if (v.has(a, "coverage", "audit") && a.coverage !== null) {
    const c = a.coverage;
    const n = (x) => Number.isInteger(x) && x >= 0;
    if (isObject(c)) closed(c, COVERAGE_KEYS, "audit.coverage");
    if (!isObject(c) || !n(c.checked) || !n(c.total) || c.checked > c.total) v.bad("audit.coverage", "{ checked, total }: whole numbers, checked at most total; or null");
  }
  // closer_runs: the Look closer runs made in this session, by run id, so a
  // resumed triage selects their findings too (security-run.mjs triage --also).
  if ("closer_runs" in a && v.array(a.closer_runs, "audit.closer_runs")) {
    const seen = new Set();
    a.closer_runs.forEach((id, i) => {
      if (!(isString(id) && RUN_ID_RE.test(id))) return v.bad(`audit.closer_runs[${i}]`, "a run id, as security-store.mjs new-run made it");
      if (seen.has(id)) err("duplicate-id", `audit.closer_runs[${i}]`, `${id} is listed twice`);
      seen.add(id);
    });
  }
}

/**
 * Where a saved session goes on. Interview-led drafts follow their status (the
 * resume table in SKILL.md); an audit-led draft at `reading` goes on from the
 * stage its run reached, so a session resumed after the finders finished goes
 * to the merge, not back to the start. Returns { status, mode, next, run?,
 * lanes?, batches? }: `next` is one of understanding, reading, doors, finders,
 * merge, second-readers, join, store, findings, questions, triage, plan,
 * filing, done; `lanes` and `batches` name the workers still to run.
 */
export function resumePoint(d) {
  const out = { status: d.status, mode: d.mode ?? null };
  const auditLed = MODES_AUDIT.includes(d.mode);
  const a = auditLed && isObject(d.audit) ? d.audit : null;
  if (a) {
    out.run = a.run;
    out.closer_runs = Array.isArray(a.closer_runs) ? a.closer_runs.filter((id) => isString(id)) : [];
  }
  const pending = (list) => (Array.isArray(list) ? list.filter((w) => isObject(w) && w.done !== true).map((w) => w.id) : []);
  switch (d.status) {
    case "understanding":
      return { ...out, next: "understanding" };
    case "reading": {
      if (!a) return { ...out, next: "reading" };
      if (a.stage === "scope") return { ...out, next: "doors" };
      if (a.stage === "doors") return { ...out, next: "finders" };
      if (a.stage === "finders") {
        const lanes = pending(a.lanes);
        return lanes.length ? { ...out, next: "finders", lanes } : { ...out, next: "merge" };
      }
      if (a.stage === "merged") return { ...out, next: "second-readers" };
      if (a.stage === "second-readers") {
        const batches = pending(a.batches);
        return batches.length ? { ...out, next: "second-readers", batches } : { ...out, next: "join" };
      }
      if (a.stage === "written") return { ...out, next: "store" };
      if (a.stage === "stored") return { ...out, next: "findings" };
      return { ...out, next: "reading" };
    }
    case "asking":
      return { ...out, next: auditLed ? "triage" : "questions" };
    case "drafting":
      return { ...out, next: "plan" };
    case "ready":
      return { ...out, next: "filing" };
    case "filed":
      return { ...out, next: "done" };
    default:
      return { ...out, next: "understanding" };
  }
}

function checkExternal(d, key, k, v) {
  if (externalId(d, key).length > EXTERNAL_ID_MAX) v.bad(k, `makes an external id over ${EXTERNAL_ID_MAX} characters with this slug; shorten the key or the slug`);
}

// The first cycle in blocked_by (indexes), or null.
function findCycle(logs) {
  const edges = logs.map((l) => (isObject(l) && Array.isArray(l.blocked_by) ? l.blocked_by.filter((b) => Number.isInteger(b) && b >= 0 && b < logs.length) : []));
  const state = new Array(logs.length).fill(0); // 0 new, 1 on stack, 2 done
  const stack = [];
  const visit = (i) => {
    state[i] = 1;
    stack.push(i);
    for (const b of edges[i]) {
      if (b === i) continue;
      if (state[b] === 1) return [...stack.slice(stack.indexOf(b)), b];
      if (state[b] === 0) {
        const c = visit(b);
        if (c) return c;
      }
    }
    stack.pop();
    state[i] = 2;
    return null;
  };
  for (let i = 0; i < logs.length; i++) {
    if (state[i] === 0) {
      const c = visit(i);
      if (c) return c;
    }
  }
  return null;
}

function sort(list) {
  return list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

class Validator {
  constructor(err) {
    this.err = err;
  }
  has(obj, key, prefix = "") {
    if (key in obj) return true;
    const full = prefix ? `${prefix}.${key}` : key;
    this.err("missing-key", full, `missing "${full}"`);
    return false;
  }
  bad(key, message) {
    this.err("invalid-value", key, key ? `${key}: ${message}` : message);
    return false;
  }
  object(v, key) {
    return isObject(v) || this.bad(key, "must be an object");
  }
  array(v, key) {
    return Array.isArray(v) || this.bad(key, "must be an array");
  }
  string(v, key) {
    return isString(v) || this.bad(key, "must be a string");
  }
  nonEmpty(v, key) {
    return (isString(v) && v.trim().length > 0) || this.bad(key, "must be a non-empty string");
  }
  boolean(v, key) {
    return typeof v === "boolean" || this.bad(key, "must be true or false");
  }
  positiveInt(v, key) {
    return (Number.isInteger(v) && v > 0) || this.bad(key, "must be a whole number from 1");
  }
  id(v, key) {
    return isId(v) || this.bad(key, "must be lowercase kebab-case");
  }
  oneOf(v, allowed, key) {
    return (isString(v) && allowed.includes(v)) || this.bad(key, `must be one of ${allowed.join(", ")}`);
  }
}
