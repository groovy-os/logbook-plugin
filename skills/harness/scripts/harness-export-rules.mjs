// The rules for `/logbook:harness export`, as pure functions: no network, no
// disk, no clock, no git.
//
// Export writes a one-way snapshot of a board's harness into the repo, as one
// pull request, so a team can keep, share or leave with its harness. It reads
// the same plain-markdown files a session loads (logbook LOG-213):
//
//   GET {origin}/api/harness/{board}/core          the always-on core
//   GET {origin}/api/harness/{board}/stages/{key}  plan, build, design, review
//                                                   (a default stage's file
//                                                   holds its custom stages)
//
// and turns them into repo files:
//
//   CLAUDE.md, AGENTS.md                 the core, in place of the old files
//                                        (the owner's decision, 2026-12-06:
//                                        a board's harness replaces them; it
//                                        is not merged into them)
//   .logbook/harness/README.md           what this export is, and its files
//   .logbook/harness/stages/<key>.md     each stage that has entries
//   .logbook/harness/docs/<name>.md      each guiding doc
//   .claude/skills/<name>/SKILL.md       each skill
//   .claude/CLAUDE.md                    when the base holds one of the team's
//                                        own: replaced with a short pointer
//                                        (the notice, no copy of the core),
//                                        retired with CLAUDE.md (LOG-250)
//
// Every file opens with the snapshot notice (a SKILL.md opens with the
// frontmatter Claude Code needs, then the notice). No file ever holds a key
// or a server URL: nothing here writes either, and leaks() is the check the
// wrapper runs before it writes anything.
//
// harness-export.mjs does the I/O (the fetch, the worktree, the commit).

import { CORE_BUDGET, DEFAULT_STAGE_KEYS, EXPORT_REST_HEADING, SNAPSHOT_MARK, isEmptyHarness, isSnapshot } from "./harness-rules.mjs";

// The words every exported file opens with, and the check for them, live in
// harness-rules.mjs (the session loader reads them too).
export { SNAPSHOT_MARK, isSnapshot };

/** The folder for stages, docs and the README. */
export const HARNESS_DIR = ".logbook/harness";
/** The folder exported skills go in, one folder each (Claude Code's project skills). */
export const SKILLS_DIR = ".claude/skills";
/** The agent files the core replaces. */
export const AGENT_FILES = ["CLAUDE.md", "AGENTS.md"];
/**
 * The agent files an export retires the way it retires CLAUDE.md, by
 * replacing them (owner's decision, LOG-250), but with a short pointer
 * rather than the core: a second copy would load the core twice. Only a file
 * the team wrote is replaced; a pointer an earlier export wrote stays as it
 * is.
 */
export const RETIRED_FILES = [".claude/CLAUDE.md"];

const NAME_MAX = 64;
const DESCRIPTION_MAX = 300;

/** The notice that opens every exported file. Names the board, never a server. */
export function snapshotNotice({ board, date }) {
  return (
    `${SNAPSHOT_MARK} Exported from the \`${board}\` board's Logbook harness on ${date}. ` +
    `It will not update itself: the harness on Logbook stays the source of truth, edits here are ` +
    `never read back, and a change there needs a new export (\`/logbook:harness export\`).\n`
  );
}

// ---------------------------------------------------------------------------
// Reading the served files

// How the server renders an entry (lib/harness/delivery.ts renderEntry):
//   ## <title>
//
//   *<kind> #<n> · v<version>[ · tier: <tier>]*
//
//   <body>
const CITE_RE = /^\*([a-z]+) #(\d+) · v(\d+)(?: · tier: ([a-z]+))?\*$/;
const CUSTOM_RE = /^# Custom stage: (.+) \(`([a-z0-9-]+)`\)$/;

/**
 * The entries in one served file, in order: { kind, number, version, tier,
 * title, body, custom } (custom: the key of the custom stage section it sits
 * in, or null). An entry starts at a `## ` title whose cite line follows a
 * blank line; it runs to the next entry or custom-stage heading.
 */
export function parseEntries(markdown) {
  if (typeof markdown !== "string") return [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let custom = null;
  let cur = null;
  const close = () => {
    if (!cur) return;
    cur.body = cur.lines.join("\n").trim();
    delete cur.lines;
    out.push(cur);
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cm = line.match(CUSTOM_RE);
    if (cm) {
      close();
      custom = cm[2];
      continue;
    }
    if (line.startsWith("## ") && lines[i + 1] === "" && CITE_RE.test(lines[i + 2] || "")) {
      close();
      const m = lines[i + 2].match(CITE_RE);
      cur = { kind: m[1], number: Number(m[2]), version: Number(m[3]), tier: m[4] || null, title: line.slice(3).trim(), custom, lines: [] };
      i += 2;
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  close();
  return out;
}

/** The board's name, from the core's `# Harness core: <name>` title; else the slug. */
export function boardName(coreMarkdown, slug) {
  const m = typeof coreMarkdown === "string" && coreMarkdown.match(/^# Harness core: (.+)$/m);
  return m ? m[1].trim() : slug;
}

/**
 * Is the board's core over the 8,000-character budget? The server says so in
 * X-Logbook-Harness-Core-Chars / X-Logbook-Harness-Over-Budget, and in an
 * "Over budget." notice at the top of the file. Returns null when it fits,
 * else { chars, budget, left_out: [numbers], more } (`more`: how many past
 * the ones named).
 */
export function coreBudget(markdown, headers = {}) {
  const h = (name) => {
    const v = headers[name] ?? headers[name.toLowerCase()];
    return typeof v === "string" ? v : null;
  };
  const coreChars = Number(h("x-logbook-harness-core-chars"));
  const overHeader = h("x-logbook-harness-over-budget");
  const notice = typeof markdown === "string" ? markdown.match(/^> \*\*Over budget\.\*\* .*$/m) : null;
  const length = typeof markdown === "string" ? markdown.length : 0;
  const over = Boolean(overHeader) || Boolean(notice) || (Number.isFinite(coreChars) && coreChars > CORE_BUDGET) || length > CORE_BUDGET;
  if (!over) return null;

  let leftOut = [];
  let more = 0;
  if (overHeader) {
    for (const part of overHeader.split(",")) {
      const p = part.trim();
      if (/^\d+$/.test(p)) leftOut.push(Number(p));
      else if (/^\+\d+$/.test(p)) more = Number(p.slice(1));
    }
  } else if (notice) {
    leftOut = [...notice[0].matchAll(/#(\d+) "/g)].map((m) => Number(m[1]));
    const rest = notice[0].match(/and (\d+) more/);
    if (rest) more = Number(rest[1]);
  }
  const noticeChars = notice ? notice[0].match(/core is ([\d,]+) characters/) : null;
  const chars = Number.isFinite(coreChars) && coreChars > 0 ? coreChars : noticeChars ? Number(noticeChars[1].replace(/,/g, "")) : length;
  return { chars, budget: CORE_BUDGET, left_out: leftOut, more };
}

// ---------------------------------------------------------------------------
// Names

/** "Release checklist!" → "release-checklist"; at most 64 characters, never empty. */
export function slugify(title, fallback = "entry") {
  const s = String(title || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_MAX)
    .replace(/-+$/, "");
  return s || fallback;
}

/** `base` with `suffix`, held to 64 characters. */
const withSuffix = (base, suffix) => `${base.slice(0, NAME_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;

/**
 * Unique names for entries, in number order. A name another entry took, or
 * one in `taken` (a folder the team wrote by hand), becomes `-<number>`, then
 * `-<number>-2`, … until it is free. Names are compared without regard to
 * case: on a case-insensitive disk (macOS, by default) `Release/` and
 * `release/` are one folder. `clash` on an entry names the taken folder it
 * moved away from, spelled as the team spelled it.
 */
export function nameEntries(entries, fallback, taken = []) {
  const fold = (name) => name.toLowerCase();
  const held = new Map([...taken].map((name) => [fold(name), name]));
  const used = new Set();
  return entries.map((e) => {
    const want = slugify(e.title, `${fallback}-${e.number}`);
    let name = want;
    for (let n = 1; used.has(fold(name)) || held.has(fold(name)); n++) name = withSuffix(want, n === 1 ? `-${e.number}` : `-${e.number}-${n}`);
    used.add(fold(name));
    return { ...e, name, ...(name !== want && held.has(fold(want)) ? { clash: held.get(fold(want)) } : {}) };
  });
}

// ---------------------------------------------------------------------------
// Rendering

const cite = (e) => `*${[`${e.kind} #${e.number}`, `v${e.version}`, ...(e.tier ? [`tier: ${e.tier}`] : [])].join(" · ")}*`;

/** A body's own frontmatter (a skill written as a SKILL.md), split off; its description kept. */
export function splitFrontmatter(body) {
  const m = typeof body === "string" ? body.match(/^---\n([\s\S]*?)\n---\n?/) : null;
  if (!m) return { body, description: null };
  const d = m[1].match(/^description:\s*(.+)$/m);
  let description = d ? d[1].trim() : null;
  if (description && /^(["']).*\1$/.test(description)) description = description.slice(1, -1);
  return { body: body.slice(m[0].length).trim(), description };
}

/** One line for a skill's frontmatter: its title and its first plain line, cut short. */
export function skillDescription(entry, board, own = null) {
  const first = (entry.body || "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#") && !l.startsWith("[[blank") && !/^[-*_]{3,}$/.test(l));
  const lead = own || [entry.title, first ? first.replace(/[*_`>]/g, "").replace(/^[-+] /, "") : null].filter(Boolean).join(": ");
  const flat = lead.replace(/\s+/g, " ").trim();
  const cut = flat.length > DESCRIPTION_MAX ? `${flat.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…` : flat;
  return `${cut} (A snapshot of skill #${entry.number} in the \`${board}\` board's harness.)`;
}

/** A YAML double-quoted scalar: JSON's string syntax is valid YAML. */
const yamlString = (s) => JSON.stringify(s);

function skillFile(entry, ctx) {
  const { body, description } = splitFrontmatter(entry.body);
  const front = `---\nname: ${entry.name}\ndescription: ${yamlString(skillDescription({ ...entry, body }, ctx.board, description))}\n---\n`;
  return `${front}\n${ctx.notice}\n# ${entry.title}\n\n${cite(entry)}\n\n${body.trim()}\n`;
}

/** What replaces a retired agent file: the notice and where the rules are now. No copy of the core. */
function pointerFile(ctx) {
  return (
    `${ctx.notice}\n# Agent rules\n\n` +
    `This repo's agent rules now live in the \`${ctx.board}\` board's Logbook harness, exported to the root \`CLAUDE.md\` and \`AGENTS.md\`. ` +
    "This file holds no copy of them, so a session doesn't load them twice.\n"
  );
}

function docFile(entry, ctx) {
  return `${ctx.notice}\n# ${entry.title}\n\n${cite(entry)}\n\n${entry.body.trim()}\n`;
}

const stagePath = (key) => `${HARNESS_DIR}/stages/${key}.md`;
const docPath = (name) => `${HARNESS_DIR}/docs/${name}.md`;
const skillPath = (name) => `${SKILLS_DIR}/${name}/SKILL.md`;

function agentFile(ctx) {
  // The session loader takes EXPORT_REST_HEADING as part of its proof that a file holds the exported core.
  const lines = [ctx.notice, ctx.core.trimEnd(), "", "---", "", EXPORT_REST_HEADING, ""];
  lines.push(
    "The always-on core is above. The rest of the board's harness was exported with it; read a stage's file when its work starts.",
    "",
  );
  if (ctx.stages.length) {
    lines.push("**Stages**", "");
    for (const s of ctx.stages) lines.push(`- \`${s.key}\`: \`${stagePath(s.key)}\``);
    lines.push("");
  }
  if (ctx.docs.length) {
    lines.push("**Guiding docs**", "");
    for (const d of ctx.docs) lines.push(`- ${d.title} (doc #${d.number}): \`${docPath(d.name)}\``);
    lines.push("");
  }
  if (ctx.skills.length) {
    lines.push("**Skills**", "");
    for (const s of ctx.skills) lines.push(`- ${s.title} (skill #${s.number}): \`${skillPath(s.name)}\``);
    lines.push("");
  }
  lines.push(`What this export is: \`${HARNESS_DIR}/README.md\`.`, "");
  return lines.join("\n");
}

const flagLines = (flags) => flags.map((f) => `- ${f.message}`);

function readmeFile(ctx, files) {
  const lines = [
    ctx.notice,
    `# Harness export: ${ctx.name}`,
    "",
    `A snapshot of the \`${ctx.board}\` board's harness: the rules, guiding docs and skills its agent sessions work by. ` +
      `On Logbook the harness is served to every session and can change at any time; these files are a copy taken on ${ctx.date}, ` +
      "for people and tools that don't read it from Logbook.",
    "",
    `The ${CORE_BUDGET.toLocaleString("en-US")}-character budget is the core's as Logbook serves it (what a session loads at its start); ` +
      "CLAUDE.md and AGENTS.md add the snapshot notice and the list of files to it. A skill folder the team wrote by hand is never written into: " +
      "an exported skill that would share its name takes another one.",
    "",
    "| File | What |",
    "|---|---|",
    ...files.map((f) => `| \`${f.path}\` | ${f.what} |`),
    "",
  ];
  if (ctx.flags.length) lines.push("## Needs attention", "", ...flagLines(ctx.flags), "");
  return lines.join("\n");
}

/**
 * The whole export, from what the server served. Inputs:
 *   board   the board's slug
 *   date    YYYY-MM-DD
 *   core    { markdown, headers }   the core file and its response headers
 *   stages  { <key>: { markdown } } each default stage's file
 *   takenSkills  skill folder names the team wrote by hand (any case)
 *   retire  which of RETIRED_FILES the base holds as the team's own file;
 *           each is replaced with a pointer and listed as `retired`
 *
 * Returns { empty, board, name, files: [{ path, text, what }], stages, docs,
 * skills, flags, retired, report }. `empty` (the board has no harness: no entry in
 * the core or any stage) means write nothing.
 */
export function planExport({ board, date, core, stages = {}, takenSkills = [], retire = [] }) {
  const coreMd = core && typeof core.markdown === "string" ? core.markdown : "";
  const stageFiles = DEFAULT_STAGE_KEYS.map((key) => ({ key, markdown: (stages[key] && stages[key].markdown) || "" }));
  const live = stageFiles.filter((s) => !isEmptyHarness(s.markdown));
  const coreLive = !isEmptyHarness(coreMd);
  const name = boardName(coreMd, board);
  if (!coreLive && live.length === 0) {
    return { empty: true, board, name, files: [], stages: [], docs: [], skills: [], flags: [], retired: [], report: noHarnessReport(board) };
  }

  // Every entry once, by number: a core entry may also sit in a stage, and an
  // entry filed under two stages shows in both files.
  const byNumber = new Map();
  for (const e of [...parseEntries(coreMd), ...live.flatMap((s) => parseEntries(s.markdown))]) {
    if (!byNumber.has(e.number)) byNumber.set(e.number, e);
  }
  const all = [...byNumber.values()].sort((a, b) => a.number - b.number);
  const docs = nameEntries(all.filter((e) => e.kind === "doc"), "doc");
  // A skill folder the team wrote by hand is never written into: the export's skill takes another name.
  const skills = nameEntries(all.filter((e) => e.kind === "skill"), "skill", takenSkills);

  const flags = [];
  const budget = coreBudget(coreMd, core && core.headers);
  if (budget) {
    const missing = budget.left_out.filter((n) => !byNumber.has(n));
    const named = budget.left_out.map((n) => `#${n}`).join(", ") + (budget.more ? `, and ${budget.more} more` : "");
    flags.push({
      kind: "core-over-budget",
      chars: budget.chars,
      budget: budget.budget,
      left_out: budget.left_out,
      not_exported: missing,
      message:
        `The core is over budget: ${budget.chars.toLocaleString("en-US")} characters against ${budget.budget.toLocaleString("en-US")}. ` +
        (named ? `Logbook left ${named} out of the core file, so CLAUDE.md and AGENTS.md don't hold ${budget.left_out.length + budget.more === 1 ? "it" : "them"}. ` : "") +
        (missing.length || budget.more
          ? `${missing.length ? missing.map((n) => `#${n}`).join(", ") : "Some of them"} ${missing.length === 1 ? "is" : "are"} in no stage either, so ${missing.length === 1 ? "it is" : "they are"} not in this export. `
          : "") +
        "Move entries out of the core into a stage, or shorten them, then export again.",
    });
  }

  for (const s of skills.filter((x) => x.clash)) {
    flags.push({
      kind: "skill-renamed",
      number: s.number,
      name: s.name,
      clash: s.clash,
      message:
        `Skill #${s.number} "${s.title}" goes to \`${skillPath(s.name)}\`: \`${SKILLS_DIR}/${s.clash}/\` is the team's own skill, ` +
        "which the export leaves as it is.",
    });
  }

  const notice = snapshotNotice({ board, date });
  const ctx = { board, name, date, notice, core: coreMd, stages: live, docs, skills, flags };
  const files = [];
  const agent = agentFile(ctx);
  // The budget is the served core's (it is what a session start loads). The
  // written CLAUDE.md adds the notice and the list of files, so say when that
  // takes it past 8,000 too.
  if (!budget && agent.length > CORE_BUDGET) {
    flags.push({
      kind: "agent-file-long",
      chars: agent.length,
      budget: CORE_BUDGET,
      message:
        `CLAUDE.md and AGENTS.md are ${agent.length.toLocaleString("en-US")} characters: the core is within its ` +
        `${CORE_BUDGET.toLocaleString("en-US")}-character budget, but the snapshot notice and the list of files take the written file past it. ` +
        "A shorter core keeps it under.",
    });
  }
  for (const path of AGENT_FILES) files.push({ path, text: agent, what: "The always-on core, and where the rest is" });
  for (const s of live) files.push({ path: stagePath(s.key), text: `${notice}\n${s.markdown.trimEnd()}\n`, what: `The \`${s.key}\` stage` });
  for (const d of docs) files.push({ path: docPath(d.name), text: docFile(d, ctx), what: `Guiding doc #${d.number}: ${d.title}` });
  for (const s of skills) files.push({ path: skillPath(s.name), text: skillFile(s, ctx), what: `Skill #${s.number}: ${s.title}` });
  const retired = RETIRED_FILES.filter((p) => retire.includes(p));
  for (const path of retired) files.push({ path, text: pointerFile(ctx), what: "Retired with CLAUDE.md: a pointer to it, no copy of the core" });
  const readme = { path: `${HARNESS_DIR}/README.md`, what: "This file" };
  // A retired file's pointer is written once; the README doesn't list it, so a later export that leaves the pointer alone writes the same README.
  readme.text = readmeFile(ctx, [readme, ...files.filter((f) => !retired.includes(f.path))]);
  files.splice(2, 0, readme);

  const result = {
    empty: false,
    board,
    name,
    files,
    stages: live.map((s) => s.key),
    docs: docs.map((d) => ({ number: d.number, title: d.title, path: docPath(d.name) })),
    skills: skills.map((s) => ({ number: s.number, title: s.title, name: s.name, path: skillPath(s.name), ...(s.clash ? { clash: s.clash } : {}) })),
    flags,
    retired,
  };
  result.report = renderExportReport(result);
  return result;
}

export function noHarnessReport(board) {
  return `The \`${board}\` board has no harness: no entry in its core or any stage. There is nothing to export, and nothing was written.`;
}

/** The plan as markdown, for the person. */
export function renderExportReport(plan) {
  if (plan.empty) return noHarnessReport(plan.board);
  const lines = [
    `Export of the \`${plan.board}\` board's harness: ${plan.files.length} files, each opening with a notice that it is a snapshot and will not update itself.`,
    "",
    "| File | What | Characters |",
    "|---|---|---|",
    ...plan.files.map((f) => `| \`${f.path}\` | ${f.what} | ${f.text.length.toLocaleString("en-US")} |`),
    "",
    "CLAUDE.md and AGENTS.md are replaced by the harness version, not merged into.",
    ...(plan.retired || []).map((p) => `\`${p}\` is replaced with a pointer to CLAUDE.md: it is retired with CLAUDE.md, and holds no copy of the core.`),
  ];
  if (plan.flags.length) lines.push("", "**Needs attention**", "", ...flagLines(plan.flags));
  return lines.join("\n");
}

/**
 * Any file holding the key or the server's URL: [{ path, what }]. The
 * wrapper writes nothing when this finds one. `origin` is checked with and
 * without a leading `www.`.
 */
export function leaks(files, { key = null, origin = null } = {}) {
  const needles = [];
  if (key) needles.push({ text: key, what: "the Logbook key" });
  if (origin) {
    const u = new URL(origin);
    const bare = u.hostname.replace(/^www\./, "");
    const port = u.port ? `:${u.port}` : "";
    for (const host of new Set([u.hostname, bare, `www.${bare}`])) {
      needles.push({ text: `${u.protocol}//${host}${port}`, what: "the Logbook server's URL" });
    }
  }
  const out = [];
  for (const f of files) {
    const hit = needles.find((n) => f.text.toLowerCase().includes(n.text.toLowerCase()));
    if (hit) out.push({ path: f.path, what: hit.what });
  }
  return out;
}
