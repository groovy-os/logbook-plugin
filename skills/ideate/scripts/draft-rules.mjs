// The rules for an ideate draft file, as pure functions: no disk, no git, no
// clock. draft-check.mjs and draft.mjs only gather input and write output;
// everything that decides lives here, so a native viewer can port it.
//
// The format is defined in ../references/draft-format.md.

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
export const UI_LABELS = ["front-end", "frontend", "ui"];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Z][A-Z0-9]*-\d+$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isString = (v) => typeof v === "string";
const isId = (v) => isString(v) && ID_RE.test(v);
const isRepo = (v) => isString(v) && REPO_RE.test(v) && !v.split("/").some((p) => p === "." || p === "..");
const at = (status, name) => STATUSES.indexOf(status) >= STATUSES.indexOf(name);

/** The idempotency key an item is filed with: stable across retries. */
export function externalId(draft, key) {
  return `ideate:${draft.slug}:${key}`;
}

/**
 * Where the draft lives. LOGBOOK_DRAFT (set by a viewer such as Flight Deck)
 * wins; otherwise ~/.logbook/ideate/<repo name>/<slug>/draft.json. Never in
 * the repo.
 */
export function draftPath({ env, home, repoName, slug }) {
  if (env.LOGBOOK_DRAFT) return env.LOGBOOK_DRAFT;
  if (!isId(slug) || slug.length > SLUG_MAX) throw new Error(`slug must be kebab-case, at most ${SLUG_MAX} characters: ${JSON.stringify(slug)}`);
  if (!isString(repoName) || repoName === "" || repoName.includes("/") || repoName.startsWith(".")) {
    throw new Error(`bad repo name: ${JSON.stringify(repoName)}`);
  }
  return `${home.replace(/\/+$/, "")}/.logbook/ideate/${repoName}/${slug}/draft.json`;
}

/** Summaries of saved drafts ({slug, text} each), newest first; broken ones last. */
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
  return rows.sort((a, b) => Number(b.ok) - Number(a.ok) || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0) || (a.slug < b.slug ? -1 : 1));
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

/** Check a draft's text. Returns { errors, warnings }, each finding { code, key, message }. */
export function checkDraft(text) {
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
  if (v.has(d, "mode")) v.id(d.mode, "mode");
  if (v.has(d, "depth")) v.oneOf(d.depth, DEPTHS, "depth");
  const slugOk = v.has(d, "slug") && v.id(d.slug, "slug") && (d.slug.length <= SLUG_MAX || v.bad("slug", `at most ${SLUG_MAX} characters`));
  if (v.has(d, "repo") && d.repo !== null && !isRepo(d.repo)) v.bad("repo", "must be owner/name, or null");
  if (v.has(d, "title")) v.nonEmpty(d.title, "title");
  if (v.has(d, "pitch")) v.string(d.pitch, "pitch");
  const status = v.has(d, "status") && v.oneOf(d.status, STATUSES, "status") ? d.status : null;
  if (v.has(d, "updated_at")) v.nonEmpty(d.updated_at, "updated_at");
  if (v.has(d, "map")) v.boolean(d.map, "map");

  // ---- touches
  const touched = new Set(); // "repo\nnode" and "repo\nnode\nnew"
  if (v.has(d, "touches") && v.array(d.touches, "touches")) {
    d.touches.forEach((t, i) => {
      const k = `touches[${i}]`;
      if (!v.object(t, k)) return;
      if (v.has(t, "repo", k) && t.repo !== null && !isRepo(t.repo)) v.bad(`${k}.repo`, "must be owner/name, or null");
      let node = null;
      if (v.has(t, "node", k) && t.node !== null && v.id(t.node, `${k}.node`)) node = t.node;
      if (t.node === null) {
        if (!("paths" in t)) err("missing-key", `${k}.paths`, `missing "${k}.paths": a touch with no node names the paths it changes`);
        else if (v.array(t.paths, `${k}.paths`)) t.paths.forEach((p, j) => v.nonEmpty(p, `${k}.paths[${j}]`));
      }
      if (v.has(t, "change", k)) v.oneOf(t.change, CHANGES, `${k}.change`);
      if (v.has(t, "why", k)) v.string(t.why, `${k}.why`);
      if (node !== null) {
        touched.add(`${t.repo}\n${node}`);
        if (t.change === "new") touched.add(`${t.repo}\n${node}\nnew`);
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
          if (v.has(l, "touches", k) && v.array(l.touches, `${k}.touches`)) {
            l.touches.forEach((t, j) => {
              const tk = `${k}.touches[${j}]`;
              if (!v.object(t, tk)) return;
              if (v.has(t, "repo", tk) && t.repo !== null && !isRepo(t.repo)) v.bad(`${tk}.repo`, "must be owner/name, or null");
              if (v.has(t, "node", tk) && v.id(t.node, `${tk}.node`) && !touched.has(`${t.repo}\n${t.node}`)) {
                warn("untracked-touch", tk, `"${t.node}" is not in the draft's touches`);
              }
            });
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
          if (v.has(l, "ux", k) && v.oneOf(l.ux, UX, `${k}.ux`) && l.ux === "none" && labels.some((x) => UI_LABELS.includes(x))) {
            warn("ux-unsaid", `${k}.ux`, "a log labelled as UI work should say ux: at-build or attached");
          }
        });
        const cycle = findCycle(p.logs);
        if (cycle) err("blocked-by-cycle", "plan.logs", `blocked_by goes round in a circle: ${cycle.join(" → ")}`);
      }
    }
  }

  // ---- filed
  if (v.has(d, "filed")) {
    if (d.filed === null) {
      if (status === "filed") err("incomplete", "filed", "a filed draft records the refs it filed");
    } else if (v.object(d.filed, "filed")) {
      if (v.has(d.filed, "epic", "filed") && d.filed.epic !== null && !(isString(d.filed.epic) && REF_RE.test(d.filed.epic))) v.bad("filed.epic", "a board ref such as LOG-12, or null");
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
      }
    }
  }

  return { errors: sort(errors), warnings: sort(warnings) };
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
