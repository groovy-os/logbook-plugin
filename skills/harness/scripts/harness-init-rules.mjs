// The rules for `/logbook:harness init`, as pure functions: no git, no disk,
// no clock, no network.
//
// Init builds a board's starter harness: product.md, architecture.md and
// design.md, a few starter rules per default stage, one always-on core rule,
// and a skill stub per stage. It fills what it can from the repos it was given
// (README, package manifests, CLAUDE.md / AGENTS.md) and marks every part it
// can't fill as a blank carrying a prompt — never filler. It decides whether
// to write or ask first: a board whose harness already has an active entry is
// asked before anything is added.
//
// harness-scan.mjs reads the files and the templates; the decisions are here.

import { splitSections, CORE_MAX, BODY_MAX, TITLE_MAX, DEFAULT_STAGE_KEYS, coreCost, coreUsed } from "./harness-import-rules.mjs";

// The server's DEFAULT_STAGES (logbook lib/harness/rules.ts): key and name.
export const DEFAULT_STAGES = [
  { key: "plan", name: "Plan" },
  { key: "build", name: "Build" },
  { key: "design", name: "Design / UX" },
  { key: "review", name: "Review" },
];

// ---------------------------------------------------------------------------
// Blanks

// A blank is visible in rendered markdown and easy to find: [[blank: <prompt>]].
export const BLANK_RE = /\[\[blank: ([^\]]*)\]\]/g;
export const blank = (prompt) => `[[blank: ${prompt}]]`;
/** The prompts of every blank in a text, in order. */
export const findBlanks = (text) => [...text.matchAll(BLANK_RE)].map((m) => m[1]);

// ---------------------------------------------------------------------------
// Templates

// {{key}} or {{key: prompt}}. A key with no value becomes a blank with its
// prompt; a key with neither is a template bug.
const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*(?::\s*([^}]*?))?\s*\}\}/g;

/** The placeholders a template uses: [{ key, prompt }]. */
export const placeholdersOf = (template) =>
  [...template.matchAll(PLACEHOLDER_RE)].map((m) => ({ key: m[1], prompt: m[2] ?? null }));

const present = (v) => typeof v === "string" && v.trim() !== "";

/** Fill a template's placeholders from `values`. Throws on a key with no value and no prompt. */
export function fillTemplate(template, values) {
  return template.replace(PLACEHOLDER_RE, (_, key, prompt) => {
    if (present(values[key])) return values[key].trim();
    if (prompt) return blank(prompt.trim());
    throw new Error(`template placeholder {{${key}}} has no value and no prompt`);
  });
}

/** A rules template: each `## Title` section is one rule. */
export function parseRuleTemplate(text) {
  return splitSections(text)
    .filter((s) => s.heading)
    .map((s) => ({ title: s.heading, body: s.body }));
}

// ---------------------------------------------------------------------------
// Facts from one repo's files

const README_RE = /^readme(\.md|\.markdown|\.txt)?$/i;

// Dependency name → what it tells an agent. `design` marks the UI kit.
const KNOWN_DEPS = [
  ["next", "Next.js"],
  ["react", "React"],
  ["vue", "Vue"],
  ["svelte", "Svelte"],
  ["@sveltejs/kit", "SvelteKit"],
  ["astro", "Astro"],
  ["express", "Express"],
  ["fastify", "Fastify"],
  ["hono", "Hono"],
  ["@nestjs/core", "NestJS"],
  ["prisma", "Prisma"],
  ["@prisma/client", "Prisma"],
  ["drizzle-orm", "Drizzle ORM"],
  ["typeorm", "TypeORM"],
  ["vitest", "Vitest"],
  ["jest", "Jest"],
  ["@playwright/test", "Playwright"],
  ["django", "Django"],
  ["flask", "Flask"],
  ["fastapi", "FastAPI"],
  ["sqlalchemy", "SQLAlchemy"],
  ["pytest", "pytest"],
  ["rails", "Rails"],
  ["tailwindcss", "Tailwind CSS", "design"],
  ["@mui/material", "MUI", "design"],
  ["@chakra-ui/react", "Chakra UI", "design"],
  ["styled-components", "styled-components", "design"],
  ["@mantine/core", "Mantine", "design"],
  ["@radix-ui/", "Radix UI", "design"],
  ["@storybook/", "Storybook", "design"],
  ["@headlessui/react", "Headless UI", "design"],
];

function depLabels(names) {
  const frameworks = [];
  const design = [];
  for (const [dep, label, area] of KNOWN_DEPS) {
    const hit = dep.endsWith("/") ? names.some((n) => n.startsWith(dep)) : names.includes(dep);
    if (!hit) continue;
    const list = area === "design" ? design : frameworks;
    if (!list.includes(label)) list.push(label);
  }
  return { frameworks, design };
}

const RUNNERS = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];
// package.json scripts that are checks an agent should run, in run order.
const CHECK_SCRIPTS = ["format:check", "lint", "typecheck", "type-check", "check", "test"];

function fromPackageJson(text, files) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return {};
  }
  if (!pkg || typeof pkg !== "object") return {};
  const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
  const runner = (RUNNERS.find(([lock]) => files.includes(lock)) ?? [null, "npm"])[1];
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const commands = CHECK_SCRIPTS.filter((s) => typeof scripts[s] === "string").map((s) =>
    s === "test" && runner === "npm" ? "npm test" : `${runner} run ${s}`,
  );
  const languages = names.includes("typescript") || files.includes("tsconfig.json") ? ["TypeScript"] : ["JavaScript"];
  return {
    name: typeof pkg.name === "string" ? pkg.name : null,
    description: typeof pkg.description === "string" ? pkg.description : null,
    languages,
    ...depLabels(names),
    commands,
  };
}

const tomlString = (text, section, key) => {
  const block = text.split(/^\[/m).find((b) => b.startsWith(section + "]"));
  const m = block && block.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"));
  return m ? m[1] : null;
};

function fromPyproject(text) {
  const names = [...text.matchAll(/["']([A-Za-z0-9_.-]+)\s*[<>=!~\[;"']/g)].map((m) => m[1].toLowerCase());
  const commands = [];
  if (/^\[tool\.ruff/m.test(text)) commands.push("ruff check .");
  if (/^\[tool\.mypy/m.test(text)) commands.push("mypy .");
  if (/^\[tool\.pytest/m.test(text) || names.includes("pytest")) commands.push("pytest");
  return {
    name: tomlString(text, "project", "name") ?? tomlString(text, "tool.poetry", "name"),
    description: tomlString(text, "project", "description") ?? tomlString(text, "tool.poetry", "description"),
    languages: ["Python"],
    ...depLabels(names),
    commands,
  };
}

function fromRequirements(text) {
  const names = text
    .split("\n")
    .map((l) => l.trim().split(/[<>=!~\[;\s]/)[0].toLowerCase())
    .filter(Boolean);
  return { languages: ["Python"], ...depLabels(names) };
}

const fromCargo = (text) => ({
  name: tomlString(text, "package", "name"),
  description: tomlString(text, "package", "description"),
  languages: ["Rust"],
  commands: ["cargo fmt --check", "cargo clippy", "cargo test"],
});

const fromGoMod = (text) => {
  const m = text.match(/^module\s+(\S+)/m);
  return { name: m ? m[1] : null, languages: ["Go"], commands: ["go vet ./...", "go test ./..."] };
};

const fromPackageSwift = (text) => {
  const m = text.match(/name:\s*"([^"]+)"/);
  return { name: m ? m[1] : null, languages: ["Swift"], commands: ["swift test"] };
};

const fromGemfile = (text) => {
  const names = [...text.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  return {
    languages: ["Ruby"],
    ...depLabels(names),
    commands: names.includes("rspec") || names.includes("rspec-rails") ? ["bundle exec rspec"] : [],
  };
};

export const MANIFESTS = {
  "package.json": fromPackageJson,
  "pyproject.toml": fromPyproject,
  "requirements.txt": fromRequirements,
  "Cargo.toml": fromCargo,
  "go.mod": fromGoMod,
  "Package.swift": fromPackageSwift,
  Gemfile: fromGemfile,
};

/** A README's title and first paragraph of prose (badges, images and HTML skipped). */
export function readmeFacts(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const h = lines.find((l) => /^#\s+\S/.test(l));
  const title = h ? h.replace(/^#\s+/, "").replace(/\s+#*\s*$/, "").trim() : null;
  let para = [];
  let fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const t = l.trim();
    const prose = t && !/^(#|!\[|\[!\[|<|>|\||[-*+] |---|===|\d+\. )/.test(t);
    if (prose) para.push(t);
    else if (para.length) break;
  }
  let summary = para.join(" ").trim() || null;
  if (summary && summary.length > 400) summary = summary.slice(0, 399).replace(/\s+\S*$/, "") + "…";
  return { title, summary };
}

// Which existing sections fill which doc's "From the repo" part.
const NOTE_HEADINGS = {
  // Anchored at both ends of the word: "Overviews" or "Productivity" is not product notes.
  product: /^(about|overview|introduction|what (it|this) (is|does)|why|features|the product|product)\b/i,
  architecture: /(architecture|project structure|code structure|repo(sitory)? (layout|structure)|layout|how it works|modules|directory)/i,
  design: /(design system|\bdesign\b|\bui\b|\bux\b|style guide|styling|theming|\bbrand)/i,
};
const NOTE_MAX = 1_500;

function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const para = cut.lastIndexOf("\n\n");
  return (para > max / 2 ? cut.slice(0, para) : cut.replace(/\s+\S*$/, "")) + "\n\n…";
}

/**
 * Facts from one repo's scan: { repo, name, summary, languages, frameworks,
 * design, commands, notes: { product?, architecture?, design? }, agentFiles }.
 *
 * scan: { repo: "owner/name", files: [{ path, text }], present: [paths that
 * exist but weren't read, e.g. lockfiles] } — what harness-scan.mjs gathers.
 */
export function repoFacts(scan) {
  const facts = {
    repo: scan.repo,
    name: null,
    summary: null,
    languages: [],
    frameworks: [],
    design: [],
    commands: [],
    notes: {},
    agentFiles: [],
  };
  const names = [...scan.files.map((f) => f.path), ...(scan.present ?? [])];
  const add = (key, values) => {
    for (const v of values ?? []) if (!facts[key].includes(v)) facts[key].push(v);
  };
  const ordered = [...scan.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of ordered) {
    const parse = MANIFESTS[f.path];
    if (!parse) continue;
    const m = parse(f.text, names);
    facts.name ??= m.name ?? null;
    facts.summary ??= m.description ?? null;
    add("languages", m.languages);
    add("frameworks", m.frameworks);
    add("design", m.design);
    add("commands", m.commands);
  }
  const readme = scan.files.find((f) => README_RE.test(f.path));
  const agents = scan.files.filter((f) => f.agent);
  if (readme) {
    const r = readmeFacts(readme.text);
    if (r.title) facts.name = r.title;
    if (r.summary) facts.summary = r.summary;
  }
  for (const f of agents) facts.agentFiles.push({ path: f.path, chars: f.text.length });
  for (const f of [readme, ...agents].filter(Boolean)) {
    for (const s of splitSections(f.text)) {
      if (!s.heading || !s.body.trim()) continue;
      for (const [kind, re] of Object.entries(NOTE_HEADINGS)) {
        if (facts.notes[kind] || !re.test(s.heading)) continue;
        if (kind === "design" && /\bcode\b/i.test(s.heading)) continue;
        facts.notes[kind] = { from: `${f.path} § ${s.heading}`, text: clip(s.body.trim(), NOTE_MAX) };
      }
    }
  }
  return facts;
}

// ---------------------------------------------------------------------------
// The pack

const byRepo = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0);

/**
 * The template values for a board, from every repo read (and the names of
 * linked repos that weren't). Repos are sorted by name, so the values do not
 * depend on which repo init ran in.
 */
export function templateValues(factsList, linked = []) {
  const facts = [...factsList].sort(byRepo);
  const seen = new Set(facts.map((f) => f.repo));
  const unread = [...new Set(linked)].filter((r) => !seen.has(r)).sort();
  const many = facts.length + unread.length > 1;
  const label = (f) => (many ? `\`${f.repo}\`: ` : "");
  const list = (pick) => {
    const lines = facts.filter((f) => pick(f).length).map((f) => `- ${label(f)}${pick(f).join(", ")}`);
    return lines.join("\n");
  };
  const v = {};
  v.name = !many && facts[0] ? facts[0].name : null;
  v.summary = !many && facts[0] ? facts[0].summary : null;
  v.repos = [
    ...facts.map((f) => {
      const stack = [...f.languages, ...f.frameworks].join(", ");
      const what = f.summary ?? blank(`What does ${f.repo} do, in one line?`);
      return `- \`${f.repo}\` — ${what}${stack ? ` (${stack})` : ""}`;
    }),
    ...unread.map((r) => `- \`${r}\` — ${blank(`What does ${r} do, in one line? Its checkout was not read.`)}`),
  ].join("\n");
  v.stack = list((f) => [...f.languages, ...f.frameworks]);
  v.design_libs = list((f) => f.design);
  v.commands = facts
    .filter((f) => f.commands.length)
    .map((f) => (many ? `- \`${f.repo}\`: ` : "- ") + f.commands.map((c) => `\`${c}\``).join(", "))
    .join("\n");
  for (const kind of ["product", "architecture", "design"]) {
    v[`${kind}_notes`] = facts
      .filter((f) => f.notes[kind])
      .map((f) => `${f.notes[kind].text}\n\n_From ${many ? `${f.repo}: ` : ""}${f.notes[kind].from}._`)
      .join("\n\n");
  }
  return v;
}

/**
 * The starter pack: entries ready for create_harness_entry, each with the
 * prompts of its blanks. templates: { product, architecture, design,
 * rules: { core, plan, build, design, review }, skill }.
 */
export function buildPack({ facts, linked = [], templates, date }) {
  const values = templateValues(facts, linked);
  const note = `Starter pack from /logbook:harness init, ${date}.`;
  const entries = [];
  const doc = (title, template, stages) => entries.push({ kind: "doc", title, body: fillTemplate(template, values), stages, core: false, note });
  doc("product.md", templates.product, ["plan", "design"]);
  doc("architecture.md", templates.architecture, ["plan", "build", "review"]);
  doc("design.md", templates.design, ["design", "review"]);
  for (const r of parseRuleTemplate(templates.rules.core))
    entries.push({ kind: "rule", title: r.title, body: fillTemplate(r.body, values), stages: [], tier: "judgement", core: true, note });
  for (const { key } of DEFAULT_STAGES)
    for (const r of parseRuleTemplate(templates.rules[key]))
      entries.push({ kind: "rule", title: r.title, body: fillTemplate(r.body, values), stages: [key], tier: "judgement", core: false, note });
  for (const { key, name } of DEFAULT_STAGES)
    entries.push({
      kind: "skill",
      title: `${name} playbook`,
      body: fillTemplate(templates.skill, { ...values, stage_name: name, stage_lower: key }),
      stages: [key],
      core: false,
      note,
    });
  return entries.map((e) => ({ ...e, blanks: findBlanks(e.body) }));
}

/** Why an entry would be refused by the server, or null. Mirrors checkEntryFields. */
export function entryProblem(e) {
  if (!["rule", "doc", "skill"].includes(e.kind)) return `unknown kind ${e.kind}`;
  if (!e.title || !e.title.trim() || e.title.length > TITLE_MAX) return "bad title";
  if (!e.body || !e.body.trim() || e.body.length > BODY_MAX) return "bad body";
  if (!Array.isArray(e.stages) || e.stages.some((k) => !DEFAULT_STAGE_KEYS.includes(k))) return "unknown stage";
  if (e.stages.length === 0 && !e.core) return "no stage and not core";
  if (e.kind !== "rule" && e.tier != null) return "a tier on a non-rule";
  return null;
}

// ---------------------------------------------------------------------------
// Write or ask

const normTitle = (t) => (t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Decide what init may write. A board with no active harness entry gets the
 * whole pack. A board that already has one gets nothing until the person
 * says yes (confirmed): then only entries whose title it doesn't already
 * have. Returns { decision: "write"|"ask", reason, existing, creates,
 * proposed, skipped, core: { used, added, max, moved_to_stages } }. `board`
 * ({ name, slug }) counts core.md's header exactly; without it, it is reserved.
 */
export function planInit({ pack, harness = null, confirmed = false, board = null }) {
  const active = ((harness && harness.entries) || []).filter((e) => e && e.status !== "retired");
  const have = new Set(active.map((e) => normTitle(e.title)));
  const skipped = pack.filter((e) => have.has(normTitle(e.title))).map((e) => e.title);
  // Counted as the server renders core.md: header plus each entry's block.
  const used = coreUsed(harness, board);
  // A starter core rule that would push the core past its cap is filed under
  // every default stage instead: it still loads wherever a stage runs.
  let added = 0;
  const moved = [];
  const proposed = pack
    .filter((e) => !have.has(normTitle(e.title)))
    .map((e) => {
      if (!e.core) return e;
      const cost = coreCost(e);
      if (used + added + cost <= CORE_MAX) {
        added += cost;
        return e;
      }
      moved.push(e.title);
      return { ...e, core: false, stages: [...DEFAULT_STAGE_KEYS] };
    });
  const core = { used, added, max: CORE_MAX, moved_to_stages: moved };
  if (active.length === 0)
    return { decision: "write", reason: "This board has no harness yet.", existing: 0, creates: proposed, proposed, skipped: [], core };
  const reason = `This board's harness already has ${active.length} active entr${active.length === 1 ? "y" : "ies"}.`;
  if (!confirmed) return { decision: "ask", reason, existing: active.length, creates: [], proposed, skipped, core };
  return { decision: "write", reason, existing: active.length, creates: proposed, proposed, skipped, core };
}

/** The init report, as markdown. */
export function renderInitReport(plan, facts) {
  const out = [];
  out.push(plan.reason);
  if (plan.decision === "ask")
    out.push(
      "",
      `**Nothing has been written.** Add the ${plan.proposed.length} starter ${plan.proposed.length === 1 ? "entry" : "entries"} it doesn't already have` +
        (plan.skipped.length ? ` (skipping ${plan.skipped.map((t) => `"${t}"`).join(", ")})` : "") +
        "? Re-run with `--confirmed` once the person says yes.",
    );
  out.push("", "| Entry | Kind | Stages | Blanks to fill |", "|---|---|---|---|");
  for (const e of plan.proposed)
    out.push(`| ${e.title} | ${e.kind} | ${e.core ? "core" : e.stages.join(", ")} | ${e.blanks.length} |`);
  const blanks = plan.proposed.reduce((n, e) => n + e.blanks.length, 0);
  const n = (k, one, many = one + "s") => `${k} ${k === 1 ? one : many}`;
  out.push("", `${n(plan.proposed.length, "entry", "entries")}, ${n(blanks, "blank")} marked \`[[blank: …]]\`, each with its prompt.`);
  if (plan.core.moved_to_stages.length)
    out.push(
      "",
      `The board's core file already takes ${plan.core.used.toLocaleString("en-US")} of ${plan.core.max.toLocaleString("en-US")} characters, ` +
        `so ${plan.core.moved_to_stages.map((t) => `"${t}"`).join(", ")} is filed under every stage instead of the core.`,
    );
  // Sorted by repo, then path: the same line whichever repo init runs from.
  const agentFiles = facts
    .flatMap((f) => f.agentFiles.map((a) => ({ repo: f.repo, path: a.path, key: `${f.repo}\0${a.path}` })))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((a) => `\`${a.path}\` in ${a.repo}`);
  if (agentFiles.length)
    out.push(
      "",
      `Found ${agentFiles.join(", ")}. Run \`/logbook:harness import\` to bring its rules into the harness too.`,
    );
  return out.join("\n");
}
