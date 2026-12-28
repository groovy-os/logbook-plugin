// The rules of a project session (../references/modes/project.md), as functions
// without disk, network or clock: a draft and its briefs become the plan Logbook
// takes, what would be refused there or leave a builder guessing is found here,
// and the session is written into, and read back from, one spec on the project.
// project-plan.mjs does the reading, sending and saving.

import { createHash } from "node:crypto";
import { PLAN_KEY_RE, SLUG_MAX } from "./draft-rules.mjs";

/** The session itself on the project: for people to read, and for a session to go on from. */
export const SESSION_SPEC = "planning-session.md";
/** What is built and why, for every agent that builds a part of it. */
export const PROJECT_SPEC = "project-spec.md";

/** What Logbook takes (write_project_plan, update_project). */
export const LIMITS = {
  bytes: 1024 * 1024, epics: 30, logs: 200, tasks: 50, list: 50, entries: 100, edges: 300,
  title: 200, summary: 120, line: 500, text: 2000, overview: 4000, specSummary: 500,
};

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const some = (v) => typeof v === "string" && v.trim() !== "";
const count = (n) => n.toLocaleString("en-US");

// ---------------------------------------------------------------------------
// Text, as Logbook stores it: what is sent is already clean, so what comes back
// is the same text.

const INVISIBLE = /[\u200b\u200e\u200f\u061c\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;
const UNPRINTED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;
const HALF = /\p{Surrogate}/gu;

/** Text of several lines. */
export const cleanBody = (s) =>
  typeof s === "string" ? s.replace(HALF, "\ufffd").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(INVISIBLE, "").replace(UNPRINTED, " ").trim() : "";
/** One line: a title, a criterion that was wrapped in the draft. */
export const cleanLine = (s) => cleanBody(s).replace(/\s+/g, " ").trim();
const cleanLabel = (s) => cleanLine(s).toLowerCase().replace(/\s+/g, "-");
const cleanRepo = (s) => (some(s) ? s.trim().toLowerCase() : null);

export const digest = (v) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");

// ---------------------------------------------------------------------------
// Names

/** `PRJ-4`, `prj-4` or `4` as PRJ-4; null for anything else, a log's ref included. */
export function projectRef(text) {
  const m = /^(?:PRJ-)?([1-9]\d{0,9})$/i.exec(String(text ?? "").trim());
  return m ? `PRJ-${m[1]}` : null;
}

/** The folder a project's draft has on every Mac when no path was handed in. */
export function projectSlug(board, ref) {
  const tail = `-${ref.toLowerCase()}`;
  return board.slice(0, SLUG_MAX - tail.length).replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-") + tail;
}

// ---------------------------------------------------------------------------
// A brief: markdown under the headings of log-template.md

// Each section, by the headings it goes under. `needed`: a brief has it, filled.
const SECTIONS = [
  { id: "size", names: ["size risk tier", "size", "risk tier", "tier"] },
  { id: "problem", names: ["problem"], needed: "Problem" },
  { id: "context", names: ["context and background", "context", "background"], needed: "Context & background" },
  { id: "criteria", names: ["acceptance criteria"] },
  { id: "files", names: ["affected modules and files", "affected modules", "affected files"], needed: "Affected modules & files" },
  { id: "touches", names: ["touches"] },
  { id: "tests", names: ["test plan"], needed: "Test plan" },
  { id: "access", names: ["authorization isolation considerations", "authorization", "authorization and isolation"], needed: "Authorization / isolation considerations" },
  { id: "docs", names: ["docs to update"], needed: "Docs to update" },
  { id: "migration", names: ["migration notes", "migrations"], needed: "Migration notes" },
  { id: "scope", names: ["out of scope"], needed: "Out of scope" },
  { id: "people", names: ["what people see"] },
  { id: "rules", names: ["rules for the whole project"] },
  { id: "assumptions", names: ["assumptions"] },
];
const SECTION_OF = new Map(SECTIONS.flatMap((s) => s.names.map((n) => [n, s.id])));

/** A heading as a person or an agent writes it, as the name it stands for: `## 2. **Test plan** (ideate):` is "test plan". */
const headingName = (s) =>
  s.normalize("NFKC").toLowerCase().replace(/&/g, " and ").replace(/\((?:ideate|optional)\)/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^\d+ /, "");

/** A line without its comments, and whether one goes on after it: [text, open]. A `<!--` in inline code is code. */
function uncomment(line, open) {
  let text = "";
  let i = 0;
  while (i < line.length) {
    if (open) {
      const end = line.indexOf("-->", i);
      if (end < 0) return [text, true];
      open = false;
      i = end + 3;
      continue;
    }
    const next = /`+|<!--/g;
    next.lastIndex = i;
    const m = next.exec(line);
    if (!m) return [text + line.slice(i), false];
    let to = m.index;
    if (m[0] === "<!--") open = true;
    else {
      const end = line.indexOf(m[0], next.lastIndex);
      to = (end < 0 ? m.index : end) + m[0].length;
    }
    text += line.slice(i, to);
    i = open ? next.lastIndex : to;
  }
  return [text, open];
}

/**
 * A brief's sections: { found: Map(id → text), unclosed }. A heading is a line
 * with # signs, an underlined one, or a bold one, alone or with its text after
 * it; only the template's names start a section, so any other heading is part of
 * the section it stands in. Nothing in a code fence or a comment is a heading.
 * `unclosed`: "code fence" or "comment", when one never ends and would swallow
 * whatever follows it.
 */
export function readBrief(text) {
  const found = new Map();
  let into = null;
  let fence = null;
  let comment = false;
  const put = (line) => {
    if (into !== null) found.set(into, `${found.get(into)}${line}\n`);
  };
  const start = (name) => {
    const id = SECTION_OF.get(headingName(name));
    if (!id) return false;
    into = id;
    if (!found.has(id)) found.set(id, "");
    return true;
  };
  const lines = cleanBody(text).split("\n");
  lines.forEach((line, i) => {
    const mark = comment ? null : /^\s*(?:>\s*)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && mark[2].trim() === "") fence = null;
      return put(line);
    }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
      return put(line);
    }
    const [bare, open] = uncomment(line, comment);
    comment = open;
    const hash = /^ {0,3}#{1,6}\s*(.+?)\s*#*\s*$/.exec(bare);
    if (hash && start(hash[1])) return;
    if (/^ {0,3}(?:=+|-{3,})\s*$/.test(lines[i + 1] ?? "") && start(bare)) return;
    if (/^ {0,3}(?:=+|-{3,})\s*$/.test(bare) && i > 0 && SECTION_OF.has(headingName(lines[i - 1]))) return;
    const bold = /^\s*(?:[-*+]\s+)?(\*\*|__)(.+?)\1\s*:?\s*(.*)$/.exec(bare);
    if (bold && start(bold[2])) return bold[3] && put(bold[3]);
    put(bare);
  });
  return { found, unclosed: fence ? "code fence" : comment ? "comment" : null };
}

/** Whether a section says something: letters or numbers of any script, and more than "TBD" or a bare "N/A". */
const says = (text) => {
  const words = (text ?? "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
  return words !== "" && !["n a", "na", "tbd", "todo", "to do", "tbc"].includes(words);
};

/** Text compared by its words alone: markup, wrapping, list marks and checkboxes aside. */
const words = (s) => cleanBody(s).normalize("NFKC").replace(/\[[ xX]\]/g, " ").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().toLowerCase();

// The sections written from the draft, so a brief and its log can't disagree.
// A brief that has one of its own keeps it.
const generated = (d, l) => [
  ["criteria", list(l.acceptance).length ? `## Acceptance criteria\n${l.acceptance.map((a) => `- [ ] ${cleanLine(a)}`).join("\n")}` : ""],
  ["touches", touchesText(d, l)],
  ["rules", rulesText(d)],
  ["assumptions", `## Assumptions\n${assumed(d, l).map((a) => `- ${cleanLine(a.text)}`).join("\n") || "None: every decision was made in the session."}`],
];
const sizeText = (l) => `## Size / risk tier\n**Tier:** ${l.size}`;

/** The assumptions a log is built on: those that name it, and those that name none. */
const assumed = (d, l) => list(d.assumptions).filter((a) => isObject(a) && some(a.text) && (!Array.isArray(a.logs) || a.logs.includes(l.key)));

function touchesText(d, l) {
  const by = new Map();
  for (const t of touchesOf(d, l)) by.set(t.repo, [...(by.get(t.repo) ?? []), t]);
  const line = (t) => `- ${t.node ? `\`${t.node}\`` : t.paths.map((p) => `\`${p}\``).join(", ")} — ${t.change}${t.why ? ` (${t.why})` : ""}`;
  return by.size === 0 ? "" : `## Touches\n${[...by].map(([repo, ts]) => `**${repo ?? "This repo"}**\n${ts.map(line).join("\n")}`).join("\n\n")}`;
}

/** The readiness items every log of the project is bound by, whichever log they came up for. */
export const PROJECT_RULES = [
  ["limits", "Limits"],
  ["may-change", "May change"],
  ["must-not-change", "Must not change"],
  ["cannot-be-undone", "When a guess can't be undone"],
];
function rulesText(d) {
  const lines = PROJECT_RULES.flatMap(([id, title]) => {
    const r = list(d.readiness).find((x) => x?.id === id);
    return r && r.state !== "open" && some(r.evidence) ? [`- **${title}:** ${cleanLine(r.evidence)}`] : [];
  });
  return lines.length ? `## Rules for the whole project\n${lines.join("\n")}` : "";
}

/** How every brief begins: an agent that has only this one learns where the rest of the project is written down. */
const readFirst = ({ project: { ref, board } }) =>
  `**Read first:** \`${PROJECT_SPEC}\` on the project ${ref}: what is built in all, how the parts fit, and what was decided for every log. Logbook's tool \`get_project\` gives it: \`${JSON.stringify({ board, project: ref, spec: PROJECT_SPEC })}\`. Without that tool, ask whoever gave you this for the text; don't guess what it says.`;
const withoutFirst = (d, whole) => {
  const [first, text] = [readFirst(d), cleanBody(whole)];
  return text.startsWith(first) ? text.slice(first.length).trimStart() : text;
};

/** A log's whole brief: what was written for it, and the sections the draft holds. "" while nothing was written. */
export function fullBrief(d, l, text) {
  const own = cleanBody(text);
  if (!own) return "";
  const has = readBrief(own).found;
  return [readFirst(d), ...(has.has("size") ? [] : [sizeText(l)]), own, ...generated(d, l).flatMap(([id, block]) => (block && !has.has(id) ? [block] : []))].join("\n\n");
}

/** An epic's: what was written for it, else what the plan says of it. */
const epicSays = (e) => cleanBody(e.overview) || cleanLine(e.summary);
const epicBrief = (d, e, text) => [readFirst(d), cleanBody(text) || epicSays(e)].filter(Boolean).join("\n\n");

/** What was written for it, out of the whole brief: fullBrief, back. */
export function ownBrief(d, l, whole) {
  let text = withoutFirst(d, whole);
  for (const [, block] of generated(d, l).reverse()) if (block && text.endsWith(`\n\n${block}`)) text = text.slice(0, -block.length).trimEnd();
  const size = sizeText(l);
  return text.startsWith(`${size}\n\n`) ? text.slice(size.length).trimStart() : text;
}

const DONE_WHEN = /^\**\s*Done when\b/i;
/** The overview people read: the two sentences, the criteria word for word, then the rest. */
function fullOverview(l) {
  const [lead, ...rest] = cleanBody(l.overview).split(/\n{2,}/).filter((p) => !DONE_WHEN.test(p));
  if (!lead) return "";
  const criteria = list(l.acceptance).map((a) => `- ${cleanLine(a)}`);
  return [lead, ...(criteria.length ? [`**Done when**\n${criteria.join("\n")}`] : []), ...rest].join("\n\n");
}

// ---------------------------------------------------------------------------
// The plan

/** The logs' places, each after the logs it waits for, otherwise as they were listed. A circle's logs keep their order at the end. */
export function buildOrder(logs) {
  const left = logs.map((_, i) => i);
  const placed = new Set();
  const order = [];
  while (left.length) {
    const at = left.findIndex((i) => list(logs[i]?.blocked_by).every((b) => placed.has(b) || !logs[b] || b === i));
    const [i] = left.splice(Math.max(at, 0), 1);
    placed.add(i);
    order.push(i);
  }
  return order;
}

const under = (outer, inner) => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : `${outer}/`);

/** A log's parts of the code, with what the draft's own touches say changes there. */
function touchesOf(d, l) {
  return list(l.touches).filter(isObject).map((t) => {
    const paths = list(t.paths).map(cleanLine).filter(Boolean);
    const of = list(d.touches).find((x) => isObject(x) && x.repo === t.repo && (t.node ? x.node === t.node : x.node === null && list(x.paths).some((o) => paths.some((p) => under(o, p)))));
    return { repo: cleanRepo(t.repo), node: t.node ?? null, paths, change: t.change ?? of?.change ?? "changed", why: cleanLine(t.why ?? of?.why) };
  });
}

const NODE_LINES = ["id", "title", "kind", "band", "parent", "feature"];
const mapPart = (x) => {
  if (typeof x === "string") return cleanLine(x);
  if (Array.isArray(x)) return x.map(mapPart);
  return isObject(x) ? Object.fromEntries(Object.keys(x).sort().filter((k) => x[k] !== null && x[k] !== undefined).map((k) => [k, mapPart(x[k])])) : x;
};
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
const mapNode = (n) => ({
  ...mapPart(pick(n, [...NODE_LINES, "order", "summary", "paths", "contract", "shared", "repo"])),
  ...(n.parent === null && { parent: null }),
  ...(some(n.description) && { description: cleanBody(n.description) }),
  ...(n.uses && { uses: list(n.uses).map((u) => mapPart(pick(u, ["to", "how", "at", "contract", "note"]))) }),
  ...(n.risks && { risks: list(n.risks).map((r) => mapPart(pick(r, ["id", "level", "kind", "note"]))) }),
});
const MODEL = ["model_class", "model", "effort"];

/** The plan as Logbook takes it: `files` is { briefs: {key: text} }. Logs in build order, epics by their first log. */
export function buildPlan(d, files = {}) {
  const briefs = files.briefs ?? {};
  const p = isObject(d.plan) ? d.plan : {};
  const all = list(p.logs);
  const logs = buildOrder(all).map((i) => all[i]);
  const repos = new Set(logs.map((l) => cleanRepo("repo" in l ? l.repo : d.repo)).filter(Boolean));
  const firstLog = (e) => { const i = logs.findIndex((l) => l.epic === e.key); return i < 0 ? logs.length : i; };
  const work = (x, brief, overview) => ({
    key: x.key,
    title: cleanLine(x.title),
    summary: cleanLine(x.summary),
    priority: x.priority ?? "medium",
    labels: [...new Set(list(x.labels).map(cleanLabel).filter(Boolean))],
    problem: (readBrief(brief).found.get("problem") ?? "").trim(),
    overview,
    description: brief,
  });
  return {
    questions: list(d.questions).filter((q) => q.answer === null).map((q) => ({
      key: q.key, text: cleanBody(q.text), options: list(q.options).map(cleanLine), recommendation: cleanBody(q.recommended), reason: cleanBody(q.reason),
    })),
    assumptions: list(d.assumptions).map((a) => cleanBody(a.text)).filter(Boolean),
    risks: list(d.risks).map((r) => ({ level: r.level ?? null, repo: cleanRepo(r.repo), node: r.node ?? null, risk: r.risk ?? null, note: cleanBody(r.note) })),
    jobs: list(p.jobs).map((j) => ({ name: cleanLine(j.name), ...pick(j, MODEL) })),
    epics: list(p.epics).slice().sort((a, b) => firstLog(a) - firstLog(b)).map((e) => work(e, epicBrief(d, e, briefs[e.key]), cleanBody(e.overview))),
    logs: logs.map((l) => {
      const repo = cleanRepo("repo" in l ? l.repo : d.repo);
      return {
        ...work(l, fullBrief(d, l, briefs[l.key]), fullOverview(l)),
        epic: l.epic ?? null,
        size: l.size,
        blocked_by: [...new Set(list(l.blocked_by).map((b) => all[b]?.key).filter(Boolean))].sort(),
        touches: touchesOf(d, l),
        tasks: list(l.acceptance).map(cleanLine),
        links: repos.size > 1 && repo ? [{ kind: "url", value: `https://github.com/${repo}` }] : [],
        ...pick(l, MODEL),
      };
    }),
    map: { nodes: list(d.proposed?.nodes).map(mapNode), edges: list(d.proposed?.edges).map((e) => mapPart(pick(e, ["from", "to", "how", "at", "contract", "note"]))) },
  };
}

/** Whether a draft plan would say anything yet. */
export const planSays = (p) => ["questions", "assumptions", "risks", "epics", "logs"].some((k) => p[k].length > 0) || p.map.nodes.length > 0;

/** A plan's fingerprint, the same for one built here and for the same one read back from Logbook. */
export function planDigest(plan) {
  const models = (x) => ({ model_class: x.model_class ?? null, model: x.model ?? null, effort: x.effort ?? null });
  const work = (x) => pick(x, ["key", "title", "summary", "priority", "labels", "problem", "overview", "description"]);
  return digest([
    list(plan.questions).map((q) => [q.key, q.text, q.options, q.recommendation, q.reason]),
    plan.assumptions,
    list(plan.risks).map((r) => [r.level, r.repo, r.node, r.risk, r.note]),
    list(plan.jobs).map((j) => [j.name, models(j)]),
    list(plan.epics).map((e) => Object.entries(work(e)).sort()),
    list(plan.logs).map((l) => [Object.entries(work(l)).sort(), l.epic, l.size, [...list(l.blocked_by)].sort(), list(l.touches).map((t) => [t.repo, t.node, t.paths, t.change, t.why]), l.tasks, list(l.links).map((x) => [x.kind, x.value]), models(l)]),
    list(plan.map?.nodes).map(mapNode).map(mapPart),
    list(plan.map?.edges).map(mapPart),
  ]);
}

// ---------------------------------------------------------------------------
// The project itself

const plain = (name, keep = (v) => cleanBody(v)) => ({ keep, changes: (was, now) => [{ name, was, now }] });
const otherSpecs = (v) => list(v).filter((x) => ![SESSION_SPEC, PROJECT_SPEC].includes(x.name)); // those two are told of by what is in them

/**
 * All that is read of a project, and how the person is told of a change: `keep`
 * is what is remembered to know one by, `changes(was, now, value)` the events it
 * makes. A field whose change isn't worth telling says why instead: { quiet: "…" }.
 * No other field can be read (projectView), so none is used and forgotten here.
 */
export const PROJECT_FACTS = {
  status: plain("status"),
  title: plain("title"),
  goal: plain("goal"),
  done_statement: plain("done statement"),
  launch_on: plain("launch date"),
  repos: plain("list of repositories", (v) => list(v).join(", ")),
  finds: {
    keep: (v) => Math.max(0, ...list(v).map((f) => f.number)),
    changes: (was, _, v) => list(v).filter((f) => f.number > was).map((find) => ({ find })),
  },
  specs: {
    keep: (v) => Object.fromEntries(otherSpecs(v).map((x) => [x.name, x.version]).sort()),
    changes: (was, _, v) => otherSpecs(v).filter((x) => x.version !== was?.[x.name]).map((spec) => ({ spec })),
  },
};

/** A project as Logbook answered it, with the fields PROJECT_FACTS names and no other. */
export function projectView(answer) {
  const fields = Object.fromEntries(Object.keys(PROJECT_FACTS).map((k) => [k, answer[k] ?? null]));
  return new Proxy(fields, {
    get(o, k) {
      if (typeof k === "string" && !(k in o) && k !== "then") throw new Error(`the project's ${k} is read, and PROJECT_FACTS doesn't say how a change of it is told`);
      return o[k];
    },
  });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Whether `value` is what the project was last known to have there. */
export const isFact = (field, value, known) => same(PROJECT_FACTS[field].keep(value), known);

// ---------------------------------------------------------------------------
// What is new on Logbook

/** Whether the plan on Logbook is the one this session last read or sent there. A copy a send-back opened holds the same plan. */
export function planKnown(d, plan) {
  const p = d.project;
  if (plan.version === null) return true;
  if (plan.version === p.version && plan.written_at === p.written_at) return true;
  if (plan.copy_of !== null && plan.copy_of === p.version) return true;
  return p.sent?.plan !== undefined && planDigest(plan.plan) === p.sent.plan;
}

/** The version someone else wrote between the one this session had read (`was`) and its own on top of it (`is`); null when there is none. */
export const passedOver = (was, is) => (is > (was ?? 0) + 1 ? is - 1 : null);

/**
 * What happened on Logbook that this session has not shown the person: the one
 * place that says so, for every command, so none forgets what another remembers.
 * `now`, as just read: { project, plan, session, spec }, the last two someone's
 * newer save of the session or the project spec ({ version, by, at }), or null.
 * `anew`: an agent that begins knows none of it, so it hears all that still
 * counts: a note the plan was sent back with counts until a version after it was
 * put forward, and a change of the project itself until the session was saved
 * after it (`now.facts`: the project as the session was last saved for).
 *
 * Returns { events, shown }: `shown` is for the draft's record once every event
 * was printed, and not before.
 */
export function newsOf(d, { project, plan, session = null, spec = null, facts = null }, { anew = false } = {}) {
  const before = d?.project?.shown ?? {};
  const events = [];
  const shown = { ...before };
  const tell = (kind, id, event, counts = true) => {
    if ((anew && counts) || before[kind] !== id) events.push({ kind, ...event });
    shown[kind] = id;
  };
  const told = before.facts ?? {};
  const weighed = anew && isObject(facts) ? facts : {};
  const own = d?.project?.sent?.facts ?? {}; // sent from here, and the answer was lost
  shown.facts = {};
  for (const [field, { quiet, keep, changes }] of Object.entries(PROJECT_FACTS)) {
    if (quiet) continue;
    const is = (shown.facts[field] = keep(project[field]));
    const was = [told, weighed].find((x) => field in x && !same(x[field], is));
    const ours = (field in own && isFact(field, own[field], is)) || (was === weighed && same(d?.project?.facts?.[field], is));
    if (was && !ours) events.push(...changes(was[field], is, project[field]).map((e) => ({ kind: "project", field, ...e })));
  }
  if (plan.sent_back) tell("sent-back", `${plan.sent_back.version} ${plan.sent_back.at}`, plan.sent_back, plan.state === "draft");
  if (plan.accepted) tell("accepted", `${plan.version} ${plan.accepted.at} ${list(plan.filed).length}`, { version: plan.version, by: plan.accepted.by, at: plan.accepted.at });
  if (d && !planKnown(d, plan)) tell("plan", `${plan.version} ${plan.written_at}`, { version: plan.version, by: plan.written_by, at: plan.written_at });
  const passed = d && plan.copy_of === null && passedOver(Math.max(d.project.version ?? 0, Number.parseInt(before.plan, 10) || 0), plan.version);
  if (passed && planKnown(d, plan)) tell("passed", passed, { version: passed });
  if (session) tell("session", session.version, session);
  if (spec) tell("spec", spec.version, spec);
  const last = anew ? (d?.project?.heard ?? 0) : Math.max(d?.project?.heard ?? 0, before.said ?? 0);
  for (const r of list(plan.said)) if (r.number > last) events.push({ ...r, said: r.kind, kind: "said" });
  shown.said = Math.max(before.said ?? 0, last, ...list(plan.said).map((r) => r.number));
  return { events, shown };
}

// ---------------------------------------------------------------------------
// The checks

const nameOf = (x) => `"${cleanLine(x?.title) || x?.key}"${x?.key && x.key !== x.title ? ` (${x.key})` : ""}`;

/**
 * What stands between this plan and Logbook, as { errors, unwritten, warnings }
 * (`unwritten`: the briefs and the spec that aren't there yet), each a
 * sentence that names the epic or log it is about. Always: what Logbook would
 * refuse. With `forward` (the plan is about to be put forward for people to
 * accept): also what would leave the agent that builds a log guessing, since
 * accepting files every log as it is. `labels`: the board's, when known.
 * `items`: the checklist of the mode's page, all of which a plan put forward has.
 */
export function checkPlan(d, files, { forward = false, labels = null, done = "", items = [] } = {}) {
  const errors = [];
  const warnings = [];
  const plan = buildPlan(d, files);
  const source = new Map(list(d.plan?.logs).map((l) => [l.key, l]));
  const over = (who, what, text, max) => {
    if (text.length > max) errors.push(`${who}: ${what} is ${count(text.length)} characters, and Logbook takes at most ${count(max)}`);
  };
  const many = (who, what, items, max) => {
    if (items.length > max) errors.push(`${who} has ${count(items.length)} ${what}, and Logbook takes at most ${count(max)}`);
  };

  many("The plan", "epics", plan.epics, LIMITS.epics);
  many("The plan", "logs", plan.logs, LIMITS.logs);
  for (const k of ["questions", "assumptions", "risks", "jobs"]) many("The plan", k, plan[k], LIMITS.entries);
  many("The plan", "new map nodes", plan.map.nodes, LIMITS.entries);
  many("The plan", "new map edges", plan.map.edges, LIMITS.edges);
  plan.questions.forEach((q) => {
    const who = `Question "${q.key}"`;
    if (!PLAN_KEY_RE.test(q.key ?? "")) errors.push(`${who} needs a key of letters, digits, ".", "_" or "-"`);
    for (const k of ["text", "recommendation", "reason"]) over(who, `its ${k}`, q[k], LIMITS.text);
    q.options.forEach((o) => over(who, "an option", o, LIMITS.line));
  });
  plan.assumptions.forEach((a) => over(`The assumption "${cleanLine(a).slice(0, 40)}…"`, "it", a, LIMITS.text));
  plan.risks.forEach((r) => over(`The risk "${cleanLine(r.note).slice(0, 40)}…"`, "it", r.note, LIMITS.text));
  const work = (who, x) => {
    over(who, "its title", x.title, LIMITS.title);
    over(who, "its summary", x.summary, LIMITS.summary);
    over(who, "its overview with the criteria", x.overview, LIMITS.overview);
    many(who, "labels", x.labels, LIMITS.list);
    if (!["low", "medium", "high", "urgent"].includes(x.priority)) errors.push(`${who}: priority "${x.priority}" is not one of low, medium, high, urgent`);
    const strange = labels ? x.labels.filter((l) => !labels.map(cleanLabel).includes(l)) : [];
    if (strange.length) errors.push(`${who}: the board has no label ${strange.map((l) => `"${l}"`).join(", ")}. It has ${labels.join(", ") || "none"}`);
  };
  for (const e of plan.epics) work(`Epic ${nameOf(e)}`, e);
  for (const l of plan.logs) {
    const who = `Log ${nameOf(l)}`;
    work(who, l);
    many(who, "criteria", l.tasks, LIMITS.tasks);
    l.tasks.forEach((t, i) => over(who, `criterion ${i + 1}`, t, LIMITS.line));
    many(who, "touches", l.touches, LIMITS.list);
    l.touches.forEach((t) => {
      many(`${who}: a touch`, "paths", t.paths, LIMITS.list);
      over(who, `why it touches ${t.node ?? t.paths[0]}`, t.why, LIMITS.line);
      if (!t.node && !t.paths.length) errors.push(`${who}: a touch names neither a map node nor a path`);
    });
    many(who, "logs it waits for", l.blocked_by, LIMITS.list);
  }
  const bytes = Buffer.byteLength(JSON.stringify(plan), "utf8");
  if (bytes > LIMITS.bytes) {
    const big = plan.logs.map((l) => [l, l.description.length]).sort((a, b) => b[1] - a[1]).slice(0, 3);
    errors.push(`The plan is ${count(bytes)} bytes, and Logbook takes at most ${count(LIMITS.bytes)}. The longest briefs: ${big.map(([l]) => nameOf(l)).join(", ")}. Move what several briefs share into ${PROJECT_SPEC}`);
  }
  const unwritten = [];
  if (!forward) return { errors, unwritten, warnings, plan, bytes };

  if (!some(done)) errors.push("The project has no done statement: ask for it and save it (project-plan.mjs set)");
  if (!some(files?.spec)) unwritten.push(`There is no ${PROJECT_SPEC} beside the draft: write what is built and what was decided`);
  for (const r of list(d.readiness)) if (r.state === "open") errors.push(`"${r.title}" is still open: settle it, or write down what is assumed`);
  const lacking = items.filter((x) => !list(d.readiness).some((r) => r?.id === x.id));
  if (lacking.length) errors.push(`The checklist lacks ${lacking.map((x) => `"${x.title}" (${x.id})`).join(", ")}: add each to readiness, settled or assumed`);
  if (!plan.logs.length) errors.push("The plan has no logs, so there is nothing to accept");
  const titles = new Map();
  const bare = [];
  for (const e of plan.epics) {
    const who = `Epic ${nameOf(e)}`;
    if (!plan.logs.some((l) => l.epic === e.key)) errors.push(`${who} has no logs: put its key on the logs that belong to it, or leave it out`);
    if (!some(e.overview)) errors.push(`${who} has no overview: two plain sentences on what it is and why`);
  }
  for (const l of plan.logs) {
    const who = `Log ${nameOf(l)}`;
    const own = files?.briefs?.[l.key];
    if (l.size === "XL") errors.push(`${who} is XL: no agent builds that alone. Split it`);
    if (!l.touches.length) errors.push(`${who} names no part of the code it touches`);
    if (!some(l.overview)) errors.push(`${who} has no overview: two plain sentences for people who won't read the brief`);
    if (!l.tasks.length) errors.push(`${who} has no acceptance criteria`);
    const twice = l.tasks.find((t, i) => l.tasks.findIndex((x) => words(x) === words(t)) < i);
    if (twice) errors.push(`${who} has the same criterion twice: "${twice}"`);
    if (titles.has(words(l.title))) warnings.push(`${who} has the same title as ${titles.get(words(l.title))}`);
    titles.set(words(l.title), nameOf(l));
    if (!some(own)) {
      bare.push(l);
      continue;
    }
    const { found, unclosed } = readBrief(own);
    if (unclosed) errors.push(`${who}: its brief opens a ${unclosed} and never closes it, so what follows would not be read`);
    const lacking = SECTIONS.filter((s) => s.needed && !says(found.get(s.id))).map((s) => s.needed);
    if (lacking.length) errors.push(`${who}: its brief says nothing under ${lacking.join(", ")} (write "N/A — why" where a section doesn't apply)`);
    if (source.get(l.key)?.ux === "at-build" && !says(found.get("people"))) errors.push(`${who} changes what people see, and its brief has no "What people see": the states, the words and the main action, so nobody has to ask during the build`);
    if (found.has("criteria")) {
      const has = ` ${words(found.get("criteria"))} `;
      const missing = l.tasks.filter((t) => !has.includes(` ${words(t)} `));
      if (missing.length) errors.push(`${who}: the Acceptance criteria in its brief lack "${missing[0]}"${missing.length > 1 ? ` and ${missing.length - 1} more` : ""}. Leave the section out of the brief: it is written from the log's own criteria`);
    }
  }
  if (bare.length) unwritten.push(`${bare.length === 1 ? `Log ${nameOf(bare[0])} has` : `${bare.length} logs have`} no brief yet. Write, beside the draft: ${bare.map((l) => `briefs/${l.key}.md`).join(", ")}`);
  for (const a of list(d.assumptions)) if (Array.isArray(a.logs) && !a.logs.length) errors.push(`The assumption "${cleanLine(a.text).slice(0, 60)}…" is in no log: name the logs it affects, or leave "logs" out for all of them`);
  for (const q of plan.questions) warnings.push(`Still open: ${cleanLine(q.text)} Without an answer: ${cleanLine(q.recommendation)}`);
  return { errors, unwritten, warnings, plan, bytes };
}

/** The plan as lines a person can read: number, title, size, epic, what it waits for. */
export function planTable(plan) {
  const at = new Map(plan.logs.map((l, i) => [l.key, i + 1]));
  const epics = new Map(plan.epics.map((e) => [e.key, e.title]));
  let last;
  return plan.logs.flatMap((l, i) => {
    const after = l.blocked_by.map((k) => at.get(k)).sort((a, b) => a - b);
    const line = ` ${String(i + 1).padStart(3)}  ${l.size.padEnd(2)}  ${l.title}${after.length ? `  (after ${after.join(", ")})` : ""}`;
    const head = l.epic !== last ? [epics.get(l.epic) ?? "In no epic"] : [];
    last = l.epic;
    return [...head, line];
  });
}

// ---------------------------------------------------------------------------
// The session, as one spec on the project

const MARK = '{"ideate_session":1,';

/** The checklist a mode's page sets out in its table, every item still open. */
export const checklist = (page) =>
  [...(/^## Readiness checklist\n([^]*?)(?=^## )/m.exec(page)?.[1] ?? "").matchAll(/^\| `([a-z0-9-]+)` \| ([^|]+) \|/gm)].map(([, id, title]) => ({ id, title: title.trim(), state: "open", evidence: "" }));

/** The draft's keys a session sends; the script writes the rest. */
const SENT = ["depth", "repo", "title", "pitch", "said", "status", "map", "ui_label", "touches", "reading", "proposed", "questions", "readiness", "assumptions", "risks", "plan"];
const LISTS = ["said", "touches", "reading", "questions", "readiness", "assumptions", "risks", "logs", "epics"];

/**
 * A draft with what changed put in, as { draft, errors }. A key takes the place
 * of the draft's own. A list's name with a plus ("+said", "+readiness", "+logs")
 * adds to that list, and an entry whose `key` or `id` is there already changes
 * only the fields it names. A log may name the logs it waits for by key.
 */
export function merge(draft, patch) {
  const errors = [];
  const d = { ...draft };
  const add = (had, more) => {
    const all = [...list(had)];
    for (const x of more) {
      const name = isObject(x) ? (x.key ?? x.id) : undefined;
      // Without a name, the same words twice are one: a command run again after a stop adds nothing.
      const at = all.findIndex((y) => (name === undefined ? JSON.stringify(y) === JSON.stringify(x) : (y?.key ?? y?.id) === name));
      if (at < 0) all.push(x);
      else if (name !== undefined) all[at] = { ...all[at], ...x };
    }
    return all;
  };
  const planned = () => (d.plan = { epic: null, epics: [], logs: [], ...(isObject(d.plan) ? d.plan : {}) });
  for (const [name, value] of Object.entries(patch)) {
    const key = name.replace(/^\+|^-(?=(logs|epics)$)/, "");
    if (name === "-logs" || name === "-epics") {
      const { logs } = planned();
      const byKey = logs.map((l) => (Array.isArray(l?.blocked_by) ? { ...l, blocked_by: l.blocked_by.map((b) => logs[b]?.key ?? b) } : l)); // places move when one goes
      d.plan.logs = byKey;
      for (const k of list(value)) if (!d.plan[key].some((x) => x?.key === k)) errors.push(`"${name}": the plan has no "${k}"`);
      d.plan[key] = d.plan[key].filter((x) => !list(value).includes(x?.key));
    } else if (name === key ? !SENT.includes(key) : !LISTS.includes(key)) {
      errors.push(`"${name}" is not a key a session sends. It takes ${SENT.join(", ")}, and to add to a list ${LISTS.map((k) => `+${k}`).join(", ")}`);
    } else if (name === key) d[key] = value;
    else if (!Array.isArray(value)) errors.push(`"${name}" takes a list`);
    else if (key === "logs" || key === "epics") planned()[key] = add(d.plan[key], value);
    else d[key] = add(d[key], value);
  }
  if (isObject(d.plan) && Array.isArray(d.plan.logs)) {
    const logs = d.plan.logs;
    const at = (l, b) => {
      const i = logs.findIndex((x) => x?.key === b);
      if (i < 0) errors.push(`Log ${nameOf(l)} waits for "${b}", and the plan has no log with that key`);
      return i;
    };
    d.plan = { epic: null, epics: [], ...d.plan, logs: logs.map((l) => (list(l?.blocked_by).some((b) => typeof b === "string") ? { ...l, blocked_by: l.blocked_by.map((b) => (typeof b === "string" ? at(l, b) : b)) } : l)) };
  }
  return { draft: d, errors };
}

/** What a session holds that would be lost with this Mac: one fingerprint for all of it. */
export function contentDigest(d, files) {
  const { project, updated_at, ...rest } = d;
  return digest([rest, project?.heard ?? 0, project?.facts ?? null, Object.entries(files.briefs).sort(([a], [b]) => (a < b ? -1 : 1)), files.spec ?? ""]);
}

/** Whether Logbook has all of it. The plan there moves the status between these three; that is nothing of this Mac's. */
export const isSaved = (d, files) => [d.status, "drafting", "ready", "filed"].some((status) => contentDigest({ ...d, status }, files) === d.project?.saved);

/**
 * The session as a spec: what stands where, for people, then one line that holds
 * the draft and every brief the plan on Logbook doesn't have (`stored`, as it was
 * read), so nothing depends on which of the two was saved last. `by`: a
 * fingerprint of who saved it, never their address.
 */
export function sessionText(d, files, { by, facts = {}, stored = null }) {
  const { specs, shown, sent, saved, version, written_at, state, ...project } = d.project;
  const plan = buildPlan(d, files);
  const kept = new Map([...list(stored?.epics), ...list(stored?.logs)].map((x) => [x.key, x.description]));
  const built = new Map([...plan.epics, ...plan.logs].map((x) => [x.key, x.description]));
  const briefs = Object.fromEntries(Object.entries(files.briefs ?? {}).filter(([key]) => !kept.has(key) || kept.get(key) !== built.get(key)));
  const line = `${MARK}${JSON.stringify({ by, draft: { ...d, project }, briefs }).slice(1)}`
    .replace(HALF, "\ufffd")
    .replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const block = (title, lines, none) => `## ${title}\n${lines.length ? lines.map((x) => `- ${x}`).join("\n") : none}`;
  const answered = list(d.questions).filter((q) => q.answer !== null);
  return `${[
    `# Planning session: ${cleanLine(d.title)}`,
    `Saved by /logbook:ideate after every step, so the session can go on from any Mac and the team can see where it stands. Don't change it here: comment on the plan, or answer its open questions there.`,
    [`**Goal:** ${cleanLine(facts.goal || d.pitch) || "not said yet"}`, `**Done when:** ${cleanLine(facts.done_statement) || "not said yet"}`, `**By:** ${facts.launch_on || "no date yet"}`, `**Step:** ${STEP[d.status] ?? d.status}`].join("\n"),
    block("Decided", answered.map((q) => `${cleanLine(q.text)} **${cleanLine(q.answer)}**`), "Nothing yet."),
    block("Assumed", list(d.assumptions).map((a) => cleanLine(a.text)), "Nothing."),
    block("Still open", plan.questions.map((q) => `${cleanLine(q.text)} Recommended: ${cleanLine(q.recommendation)}. ${cleanLine(q.reason)}`), "Nothing."),
    ...(plan.logs.length ? [`## The plan so far\n\`\`\`\n${planTable(plan).join("\n").replaceAll("```", "'''")}\n\`\`\``] : []),
    `## The session's own record\nRead by the next session. Don't edit it.`,
    line,
  ].join("\n\n")}\n`;
}
/** The steps by their status, as people know them. */
export const STEP = { understanding: "the goal", reading: "reading the code", asking: "questions", drafting: "the plan", ready: "put forward, waiting for the team", filed: "accepted and filed" };

/**
 * The record in a planning-session spec, as { by, draft, briefs }; null when it
 * has none that can be read. Anyone on the team can write that spec, and a
 * brief's key becomes a file's name: only what is a key is let through.
 */
export function readSession(text) {
  const line = String(text ?? "").split("\n").findLast((l) => l.startsWith(MARK));
  try {
    const v = JSON.parse(line);
    if (!isObject(v.draft) || !isObject(v.briefs)) return null;
    return { by: v.by, draft: v.draft, briefs: Object.fromEntries(Object.entries(v.briefs).filter(([key, x]) => PLAN_KEY_RE.test(key) && typeof x === "string")) };
  } catch {
    return null;
  }
}

/** The briefs of a plan read from Logbook, by key, less what fullBrief added. */
export function briefsOf(d, plan) {
  const logs = new Map(list(d.plan?.logs).map((l) => [l.key, l]));
  return Object.fromEntries([
    ...list(plan?.epics).map((e) => [e.key, withoutFirst(d, e.description)]).filter(([, text], i) => text && text !== epicSays(plan.epics[i])),
    ...list(plan?.logs).filter((l) => l.description).map((l) => [l.key, logs.has(l.key) ? ownBrief(d, logs.get(l.key), l.description) : l.description]),
  ]);
}

/** The parts of a draft a plan read from Logbook can fill: used when another agent wrote it and no session was saved. */
export function draftFromPlan(plan) {
  const at = new Map(list(plan.logs).map((l, i) => [l.key, i]));
  const touches = new Map();
  for (const t of list(plan.logs).flatMap((l) => l.touches)) touches.set(JSON.stringify([t.repo, t.node, t.paths]), { repo: t.repo, node: t.node, ...(t.node ? {} : { paths: t.paths }), change: t.change ?? "changed", why: t.why });
  return {
    touches: [...touches.values()],
    questions: list(plan.questions).map((q) => ({ key: q.key, round: 1, readiness: null, text: q.text, options: q.options, recommended: q.recommendation || "None given", reason: q.reason || "None given", answer: null })),
    assumptions: list(plan.assumptions).map((text) => ({ readiness: null, text })),
    risks: list(plan.risks).map((r) => ({ ...pick(r, ["repo", "node", "risk"]), level: r.level ?? "watch", note: r.note })),
    plan: {
      epic: null,
      epics: list(plan.epics).map((e) => ({ ...pick(e, ["key", "title", "priority", "labels", "overview"]), summary: e.summary || e.title })),
      logs: list(plan.logs).map((l) => ({
        key: l.key, epic: l.epic, title: l.title, summary: l.summary || l.title.slice(0, LIMITS.summary), size: l.size, labels: l.labels, priority: l.priority,
        touches: l.touches.map((t) => ({ repo: t.repo, node: t.node, ...(t.node ? {} : { paths: t.paths }) })),
        blocked_by: l.blocked_by.map((k) => at.get(k)), acceptance: l.tasks, overview: l.overview, ux: "none", ...pick(l, MODEL),
      })),
    },
  };
}
