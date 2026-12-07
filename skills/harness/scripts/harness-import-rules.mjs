// The rules for `/logbook:harness import`, as pure functions: no git, no disk,
// no clock, no network.
//
// Import reads a repo's CLAUDE.md / AGENTS.md, splits it into sections, and
// sorts each one into a stage rule, a guiding doc, or kept-as-is (it stays in
// the file). It lists duplicates and contradictions against the board's
// harness for the person to resolve, and never resolves one itself. The trim
// shrinks the file to a pointer to the harness plus the kept sections.
//
// harness-scan.mjs only gathers the input (file text, the get_harness answer)
// and does the git work for the trim; every decision is made here.

// The server's limits (logbook lib/harness/rules.ts) and the core budget from
// the harness epic: sessions load the always-on core at start, and Claude
// Code's start-of-session context is capped at 10,000 characters.
export const CORE_MAX = 8_000;
export const CORE_ENTRY_MAX = 1_500; // one imported section may join the core only up to this size
export const BODY_MAX = 50_000;
export const TITLE_MAX = 200;
export const NOTE_MAX = 2_000;
// The server's DEFAULT_STAGES keys, in loop order.
export const DEFAULT_STAGE_KEYS = ["plan", "build", "design", "review"];
export const BUCKETS = ["rule", "doc", "kept"];
// A section carrying this marker always stays in the file.
export const KEEP_MARK = "<!-- logbook:keep -->";

// Where general material goes once it can't (or shouldn't) be in the core.
const GENERAL_RULE_STAGES = ["build", "review"];
const GENERAL_DOC_STAGES = ["plan", "build"];

// ---------------------------------------------------------------------------
// Splitting markdown into sections

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t]*(?:[ \t]#+[ \t]*)?$/;
const INCLUDE_RE = /^\s*@[^\s]+\s*$/; // `@AGENTS.md`: Claude Code pulls that file in
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const COMMENT_LINE_RE = /^\s*<!--[\s\S]*?-->\s*$/; // tested one line at a time
// A comment that closes a block (`<!-- END:x -->`, `<!-- /x -->`) ends the section above it.
const CLOSING_COMMENT_RE = /^\s*<!--\s*(?:\/|end\b)/i;
// Text with its HTML comments gone, for reading only (never for output). Any
// stray angle bracket left behind goes too, so no partial comment survives.
const withoutComments = (text) => text.replace(COMMENT_RE, " ").replace(/[<>]/g, " ");

const normalizeNewlines = (text) => text.replace(/\r\n?/g, "\n");

// The headings of a markdown text, outside fenced code blocks: { line, level, text }.
function headingsOf(lines) {
  const out = [];
  let fence = null;
  lines.forEach((line, i) => {
    const f = line.match(FENCE_RE);
    if (f) {
      const mark = f[1];
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return;
    }
    if (fence !== null) return;
    const h = line.match(HEADING_RE);
    if (h) out.push({ line: i, level: h[1].length, text: h[2].trim() });
  });
  return out;
}

const trimBlankLines = (lines) => {
  let a = 0;
  let b = lines.length;
  while (a < b && lines[a].trim() === "") a++;
  while (b > a && lines[b - 1].trim() === "") b--;
  return lines.slice(a, b);
};

/**
 * Split markdown into sections. A lone leading H1 is the document's title and
 * stays in the preamble; sections start at the shallowest heading level below
 * it (or at the shallowest level overall). Deeper headings stay inside their
 * section. Text before the first section heading is the preamble (heading
 * null), returned only when it holds something.
 *
 * Each section: { index (from 1), heading, level, title (the document title,
 * preamble only), body (without the heading line), raw (verbatim lines) }.
 */
export function splitSections(text) {
  const lines = normalizeNewlines(text).split("\n");
  const heads = headingsOf(lines);
  if (heads.length === 0) {
    const body = trimBlankLines(lines).join("\n");
    return body ? [{ index: 1, heading: null, level: 0, title: null, body, raw: body }] : [];
  }
  let titleHead = null;
  let candidates = heads;
  const h1s = heads.filter((h) => h.level === 1);
  if (h1s.length === 1 && heads[0].level === 1 && heads.length > 1) {
    titleHead = heads[0];
    candidates = heads.slice(1);
  }
  const level = Math.min(...candidates.map((h) => h.level));
  const starts = candidates.filter((h) => h.level <= level);

  // Full-line comments right above a section's heading belong to it, so a
  // paired `<!-- BEGIN:x -->` … `<!-- END:x -->` block isn't split across two
  // sections (and a trim never leaves half of one behind). A keep marker is
  // the exception: it marks the section it is written in, so one on the last
  // line of a section stays with that section, never the next.
  const from = starts.map((h, k) => {
    const floor = k > 0 ? starts[k - 1].line : titleHead ? titleHead.line : -1;
    let a = h.line;
    for (let i = h.line - 1; i > floor; i--) {
      if (CLOSING_COMMENT_RE.test(lines[i]) || lines[i].includes(KEEP_MARK)) break;
      if (COMMENT_LINE_RE.test(lines[i])) a = i;
      else if (lines[i].trim() !== "") break;
    }
    return a;
  });

  const sections = [];
  const firstStart = starts.length ? from[0] : lines.length;
  const preLines = lines.slice(0, firstStart);
  const preRaw = trimBlankLines(preLines).join("\n");
  if (preRaw) {
    const bodyLines = titleHead ? preLines.filter((_, i) => i !== titleHead.line) : preLines;
    sections.push({
      heading: null,
      level: 0,
      title: titleHead ? titleHead.text : null,
      body: trimBlankLines(bodyLines).join("\n"),
      raw: preRaw,
    });
  }
  starts.forEach((h, k) => {
    const end = k + 1 < starts.length ? from[k + 1] : lines.length;
    sections.push({
      heading: h.text,
      level: h.level,
      title: null,
      body: trimBlankLines(lines.slice(h.line + 1, end)).join("\n"),
      raw: trimBlankLines(lines.slice(from[k], end)).join("\n"),
    });
  });
  return sections.map((s, i) => ({ index: i + 1, ...s }));
}

// ---------------------------------------------------------------------------
// Words, directives, similarity

const STOPWORDS = new Set(
  (
    "a an the and or but if then else of to in on at by for from with without into onto over under " +
    "is are was were be been being it its this that these those there here as so such than too very " +
    "you your we our us they them their he she his her i me my not no nor only also just more most " +
    "can could may might will would shall should must do does did done don't doesn't didn't never " +
    "always avoid prefer please make sure ensure each every any all some one before after when while " +
    "what which who whom how why where use using used via per etc e.g i.e instead rather than other"
  ).split(/\s+/),
);

const NEGATIVE_RE =
  /\b(never|don't|do not|does not|doesn't|must not|mustn't|should not|shouldn't|cannot|can't|avoid|no longer)\b|^no\b/i;
const MODAL_RE = /\b(must|never|always|should|shouldn't|do not|don't|must not|avoid|prefer|only ever|is required)\b/i;
const IMPERATIVES = new Set(
  (
    "add always ask avoid build call check commit create delete deploy describe do don't document ensure explain fail file " +
    "fix follow generate heed honor honour include install keep link lint list make mark merge migrate name " +
    "never open pass prefer push put read record refuse remove rename respect return review run say set ship " +
    "skip split squash start stop tag test treat update use validate verify wait write"
  ).split(/\s+/),
);

function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && /(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** The content words of a text: lowercase, stopwords out, lightly stemmed, as a Set. */
export function contentWords(text) {
  const words = withoutComments(text)
    .toLowerCase()
    .replace(/[`*_>#[\]()|"“”]/g, " ")
    .split(/[^a-z0-9'+.-]+/)
    .map((w) => w.replace(/^['.-]+|['.-]+$/g, ""))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
  return new Set(words.map(stem));
}

const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

// A text's clauses: its paragraphs and list items (hard-wrapped lines joined
// back up), split into sentences, markdown stripped. Code blocks are skipped.
function clausesOf(text) {
  const blocks = [];
  let current = null;
  let fence = false;
  for (const raw of withoutComments(normalizeNewlines(text)).split("\n")) {
    if (FENCE_RE.test(raw)) {
      fence = !fence;
      current = null;
      continue;
    }
    if (fence) continue;
    if (raw.trim() === "" || HEADING_RE.test(raw)) {
      current = null;
      continue;
    }
    // (Blockquote markers are gone already: withoutComments drops every < and >.)
    if (LIST_ITEM_RE.test(raw) || current === null) {
      current = [raw.replace(LIST_ITEM_RE, "")];
      blocks.push(current);
    } else current.push(raw.trim());
  }
  const out = [];
  for (const b of blocks) {
    const line = b.join(" ").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
    for (const c of line.split(/(?<=[.!?;:])\s+|\s+[—–]\s+/)) {
      const clause = c.trim();
      if (clause) out.push(clause);
    }
  }
  return out;
}

function isDirective(clause) {
  const first = clause.toLowerCase().replace(/^[^a-z]+/, "").split(/[^a-z']+/)[0];
  return IMPERATIVES.has(first) || MODAL_RE.test(clause);
}

/** The directive clauses of a text: { text, negative, words }. */
export function directivesOf(text) {
  return clausesOf(text)
    .filter(isDirective)
    .map((t) => ({ text: t, negative: NEGATIVE_RE.test(t), words: contentWords(t) }));
}

function overlap(a, b) {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 0;
  const n = overlap(a, b);
  return n / (a.size + b.size - n);
}

const normTitle = (t) => (t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const DUPLICATE_MIN = 0.6; // word-set Jaccard of two bodies
const CONTRADICTION_SHARED_MIN = 2; // shared content words between two opposite directives
const CONTRADICTION_RATIO_MIN = 0.6; // shared / the smaller directive's words

/** Is b a duplicate of a? { why } or null. Titles alone count when a body is missing. */
export function duplicateOf(a, b) {
  if (normTitle(a.title) && normTitle(a.title) === normTitle(b.title)) return { why: "same title" };
  if (!a.body || !b.body) return null;
  const wa = contentWords(a.body);
  const wb = contentWords(b.body);
  if (Math.min(wa.size, wb.size) < 4) return null;
  const j = jaccard(wa, wb);
  return j >= DUPLICATE_MIN ? { why: `${Math.round(j * 100)}% the same words` } : null;
}

/** Directive pairs in a and b that say opposite things about the same subject. */
export function contradictionsBetween(aText, bText) {
  const out = [];
  const da = directivesOf(aText);
  const db = directivesOf(bText);
  for (const x of da) {
    for (const y of db) {
      if (x.negative === y.negative) continue;
      const shared = overlap(x.words, y.words);
      if (shared < CONTRADICTION_SHARED_MIN) continue;
      if (shared / Math.min(x.words.size, y.words.size) < CONTRADICTION_RATIO_MIN) continue;
      out.push({ ours: x.text, theirs: y.text });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sorting a section

const KEPT_HEADING_RE = /\b(licen[cs]e|credits?|contact|maintainers?|changelog|acknowledg\w*|authors?)\b/i;
const RULE_HEADING_RE =
  /\b(rules?|conventions?|guidelines?|gates?|polic(y|ies)|standards?|principles?|musts?|don'?ts?|dos|workflow|checklist|requirements?|etiquette|hygiene)\b/i;
const DOC_HEADING_RE =
  /\b(overview|about|architecture|structure|layout|stack|glossary|concepts?|background|context|how it works|introduction|product|domain|reference|commands|setup|directory|directories|tech|map|modules?|description)\b/i;
const DIRECTIVE_SHARE_MIN = 0.3;

const STAGE_WORDS = {
  plan: /\b(plan(s|ning)?|specs?|specifications?|ideat\w*|backlog|tickets?|issues?|scop(e|ing)|estimat\w*|acceptance criteria|requirements?|roadmap|epics?|briefs?)\b/gi,
  build: /\b(build(s|ing)?|code|coding|implement\w*|tests?|testing|lint\w*|migrations?|schema|commits?|branch(es)?|CI|deploy\w*|refactor\w*|type-?check\w*|typescript|dependenc(y|ies)|install\w*|compil\w*|npm|pnpm|yarn|cargo|pytest|database)\b/gi,
  design: /\b(design(s|ers?)?|UX|UI|user interface|accessib\w*|a11y|CSS|styling|visual\w*|microcopy|copy ?writing|typograph\w*|colou?rs?|tokens?|figma|screens?|brand\w*)\b/gi,
  review: /\b(review\w*|pull requests?|PRs?|approv\w*|merg(e|es|ed|ing)|sign-?off)\b/gi,
};

const count = (re, text) => (text.match(re) || []).length;

/** The default stages a section is about, by heading (weighted 3) and body keywords; [] if general. */
export function stagesFor(heading, body) {
  const scores = DEFAULT_STAGE_KEYS.map((k) => 3 * count(STAGE_WORDS[k], heading ?? "") + count(STAGE_WORDS[k], body));
  const top = Math.max(...scores);
  if (top < 2) return [];
  return DEFAULT_STAGE_KEYS.filter((_, i) => scores[i] >= 2 && scores[i] >= top / 2);
}

/**
 * A section body's `@file` include lines (outside code blocks, where Claude
 * Code expands them) and the body without them. Nothing on the server expands
 * an include, so an entry never carries one: the trim keeps them in the file.
 */
export function splitIncludes(body) {
  const includes = [];
  const rest = [];
  let fence = null;
  for (const line of normalizeNewlines(body).split("\n")) {
    const f = line.match(FENCE_RE);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      rest.push(line);
    } else if (fence === null && INCLUDE_RE.test(line)) includes.push(line.trim());
    else rest.push(line);
  }
  return { includes, rest: trimBlankLines(rest).join("\n") };
}

// What a section says once includes, comments and blank lines are set aside.
const substance = (body) => withoutComments(splitIncludes(body).rest).trim();

/**
 * Sort one section: { bucket: rule|doc|kept, reason, stages (topic stages,
 * [] when general) }. Depends on the section alone — never on the harness —
 * so the import and the trim always agree on what was imported.
 */
export function classifySection(section) {
  const { heading, body, raw } = section;
  if (raw.includes(KEEP_MARK)) return { bucket: "kept", reason: "marked to keep in the file", stages: [] };
  if (!substance(body)) {
    if (splitIncludes(body).includes.length)
      return { bucket: "kept", reason: "an include line (@file): it stays so the file still pulls that file in", stages: [] };
    const reason = heading
      ? "a heading with nothing under it"
      : section.title
        ? "the document's title"
        : "nothing but comments";
    return { bucket: "kept", reason, stages: [] };
  }
  if (heading && KEPT_HEADING_RE.test(heading))
    return { bucket: "kept", reason: "about the repo, not guidance for agents", stages: [] };
  if (raw.length > BODY_MAX)
    return {
      bucket: "kept",
      reason: `over ${BODY_MAX.toLocaleString("en-US")} characters, too long for one entry: split it by hand`,
      stages: [],
    };

  const stages = stagesFor(heading, body);
  if (heading && RULE_HEADING_RE.test(heading)) return { bucket: "rule", reason: "a rules heading", stages };
  if (heading && DOC_HEADING_RE.test(heading)) return { bucket: "doc", reason: "a descriptive heading", stages };
  const clauses = clausesOf(body);
  const share = clauses.length ? clauses.filter(isDirective).length / clauses.length : 0;
  if (share >= DIRECTIVE_SHARE_MIN)
    return { bucket: "rule", reason: `${Math.round(share * 100)}% of it is instructions`, stages };
  return { bucket: "doc", reason: "mostly description", stages };
}

// ---------------------------------------------------------------------------
// The import plan

const sectionId = (path, index) => `${path}#${index}`;

function entryTitle(path, section) {
  const t = section.heading ?? (section.title ? `${section.title} (${path})` : path);
  return t.length > TITLE_MAX ? t.slice(0, TITLE_MAX - 1) + "…" : t;
}

const activeEntries = (harness) =>
  ((harness && Array.isArray(harness.entries) && harness.entries) || []).filter((e) => e && e.status !== "retired");

// ---------------------------------------------------------------------------
// The core budget, counted the way the server renders core.md
//
// The server (logbook lib/harness/delivery.ts, assembleCore) caps the whole
// rendered core file at CORE_MAX characters: a header naming the board, then
// each core entry as `renderEntry` writes it, joined by newlines, kept in
// number order while they fit. Bodies alone undercount it. These mirror that
// format exactly; keep them in step with delivery.ts.

/** The core file's header, as delivery.ts `coreHeader` writes it. */
export function coreHeader(board) {
  return (
    `# Harness core: ${board.name}\n\n` +
    `The always-on rules and docs for every agent session on the Logbook board \`${board.slug}\`. ` +
    `Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.\n`
  );
}

/** One entry as delivery.ts `renderEntry` writes it. */
export function renderEntry(e) {
  const meta = [`${e.kind} #${e.number}`, `v${e.version}`];
  if (e.tier) meta.push(`tier: ${e.tier}`);
  return `## ${e.title}\n\n*${meta.join(" · ")}*\n\n${e.body.trim()}\n`;
}

// When the board's name and slug aren't given, reserve the header for long
// ones (create_board allows an 80-character name; a slug is at most 64).
const RESERVED_BOARD = { name: "n".repeat(120), slug: "s".repeat(64) };
// A new entry's number isn't known yet: count it as six digits.
const NEW_NUMBER = 999_999;

/** What one entry costs in core.md: its rendered block plus the joining newline. */
export function coreCost(e) {
  // An index row (get_harness without bodies) has `chars`, not `body`.
  const body = typeof e.body === "string" ? e.body : "x".repeat(typeof e.chars === "number" ? e.chars : 0);
  return renderEntry({ kind: e.kind, number: e.number ?? NEW_NUMBER, version: e.version ?? 1, tier: e.tier ?? null, title: e.title, body }).length + 1;
}

/** The characters the board's core.md already takes: the header plus every active core entry. */
export function coreUsed(harness, board = null) {
  const header = coreHeader(board && board.name && board.slug ? board : RESERVED_BOARD).length;
  return activeEntries(harness)
    .filter((e) => e.core)
    .reduce((n, e) => n + coreCost(e), header);
}

/**
 * Plan an import. Nothing is written: the plan lists the entries to create,
 * the sections held for a decision, and the kept ones.
 *
 * files:   [{ path, text }] — repo-relative paths, in the order to import
 * harness: the get_harness answer (include_bodies: true for body checks), or null
 * date:    "YYYY-MM-DD", for each entry's note
 * board:   { name, slug }, to count core.md's header exactly (else reserved)
 *
 * Returns { sections, creates, held, held_entries, kept, core: { used, added,
 * max }, counts }. held_entries holds what each held section would create,
 * and its `replaces`: what replacing each harness entry it collides with
 * would send (see planReplaces).
 * A section that duplicates or contradicts a harness entry or an earlier
 * section is held: listed with what it collides with, never created and
 * never resolved here.
 */
export function planImport({ files, harness = null, date, board = null }) {
  const existing = activeEntries(harness);
  const used = coreUsed(harness, board);
  let coreTotal = used;
  const sections = [];
  const creates = [];
  const heldEntries = []; // what each held section would create, if the person says so
  const accepted = []; // earlier non-kept sections, for intra-import checks

  for (const file of files) {
    for (const s of splitSections(file.text)) {
      const id = sectionId(file.path, s.index);
      const c = classifySection(s);
      const title = entryTitle(file.path, s);
      const row = {
        id,
        file: file.path,
        heading: s.heading ?? (s.title ? `${s.title} (title)` : "(preamble)"),
        chars: s.raw.length,
        bucket: c.bucket,
        reason: c.reason,
        stages: [],
        core: false,
        held: false,
        duplicates: [],
        contradictions: [],
      };
      sections.push(row);
      if (c.bucket === "kept") continue;

      // An include line can't live in an entry: it stays in the file, and the
      // trim carries it over. The entry holds the rest of the section.
      const { includes, rest: body } = splitIncludes(s.body);
      if (includes.length) {
        row.includes = includes;
        row.reason += `; its include line${includes.length === 1 ? "" : "s"} (${includes.join(", ")}) stay${includes.length === 1 ? "s" : ""} in the file`;
      }
      const candidate = { title, body };
      for (const e of existing) {
        const d = duplicateOf(candidate, { title: e.title, body: e.body });
        if (d) row.duplicates.push({ entry: e.number, title: e.title, why: d.why });
        if (e.body)
          for (const x of contradictionsBetween(body, e.body))
            row.contradictions.push({ entry: e.number, title: e.title, ...x });
      }
      for (const prev of accepted) {
        const d = duplicateOf(candidate, prev);
        if (d) row.duplicates.push({ section: prev.id, title: prev.title, why: d.why });
        for (const x of contradictionsBetween(body, prev.body))
          row.contradictions.push({ section: prev.id, title: prev.title, ...x });
      }
      accepted.push({ id, title, body });

      if (c.stages.length) {
        row.stages = c.stages;
      } else if (
        c.bucket === "rule" &&
        body.length <= CORE_ENTRY_MAX &&
        coreTotal + coreCost({ kind: "rule", tier: "judgement", title, body }) <= CORE_MAX
      ) {
        row.core = true;
        row.reason += "; applies everywhere, so it joins the always-on core";
      } else if (c.bucket === "rule") {
        row.stages = GENERAL_RULE_STAGES;
        row.reason +=
          body.length > CORE_ENTRY_MAX
            ? `; applies everywhere but is too long for the core, so it goes to ${GENERAL_RULE_STAGES.join(" and ")}`
            : `; the core would pass ${CORE_MAX.toLocaleString("en-US")} characters, so it goes to ${GENERAL_RULE_STAGES.join(" and ")}`;
      } else {
        row.stages = GENERAL_DOC_STAGES;
        row.reason += `; a general doc, filed under ${GENERAL_DOC_STAGES.join(" and ")}`;
      }

      // A held section's core share is reserved too, so creating it once the
      // person chooses to can't push the core over its budget.
      if (row.core) coreTotal += coreCost({ kind: "rule", tier: "judgement", title, body });
      const entry = {
        source: id,
        kind: c.bucket,
        title,
        body,
        stages: row.stages,
        core: row.core,
        note: `Imported by /logbook:harness import from ${file.path} § ${row.heading}, ${date}.`.slice(0, NOTE_MAX),
      };
      if (c.bucket === "rule") entry.tier = "judgement";
      if (row.duplicates.length || row.contradictions.length) {
        row.held = true;
        heldEntries.push(entry);
      } else creates.push(entry);
    }
  }

  coreTotal = planReplaces({ sections, heldEntries, existing, coreTotal });

  const held = sections.filter((r) => r.held).map((r) => r.id);
  const kept = sections.filter((r) => r.bucket === "kept").map((r) => r.id);
  return {
    sections,
    creates,
    held,
    held_entries: heldEntries,
    kept,
    core: { used, added: coreTotal - used, max: CORE_MAX },
    counts: {
      sections: sections.length,
      rule: sections.filter((r) => r.bucket === "rule").length,
      doc: sections.filter((r) => r.bucket === "doc").length,
      kept: kept.length,
      held: held.length,
      creates: creates.length,
    },
  };
}

/**
 * "Replace harness #n with it": what each held section's replace would send.
 * Replacing a core entry with a longer body grows core.md, so each held entry
 * gets `replaces: [{ entry, fits_core, update }]`, one per harness entry it
 * collides with. `update` is exactly what update_harness_entry takes besides
 * `number`, `expected_version` and `note`: the new body, and, when the core
 * would pass CORE_MAX as the server renders it (the update bumps the version
 * too), `core: false` with stages, so the entry leaves the core instead of
 * overflowing it. Each held section reserves the larger of its create share
 * and its largest fitting replace's growth (it can be one or the other), so
 * any mix of choices stays inside the budget. Two sections that could both
 * replace the same entry each reserve their own growth: safe, if generous.
 *
 * Returns the new core total.
 */
function planReplaces({ sections, heldEntries, existing, coreTotal }) {
  const byNumber = new Map(existing.map((e) => [e.number, e]));
  const rows = new Map(sections.map((r) => [r.id, r]));
  let total = coreTotal;
  for (const entry of heldEntries) {
    const row = rows.get(entry.source);
    const numbers = [...new Set([...row.duplicates, ...row.contradictions].filter((x) => x.entry !== undefined).map((x) => x.entry))];
    // Creating the section and replacing with it are one choice or the other:
    // a core section's create share is already in the total, so a replace is
    // checked without it, and only what it needs beyond that share is added.
    const own = entry.core ? coreCost(entry) : 0;
    let reserve = 0;
    entry.replaces = numbers.map((number) => {
      const e = byNumber.get(number);
      if (!e || !e.core) return { entry: number, fits_core: true, update: { body: entry.body } };
      const growth = coreCost({ ...e, body: entry.body, version: (e.version ?? 1) + 1 }) - coreCost(e);
      if (total - own + growth <= CORE_MAX) {
        reserve = Math.max(reserve, growth);
        return { entry: number, fits_core: true, update: { body: entry.body } };
      }
      const general = e.kind === "doc" ? GENERAL_DOC_STAGES : GENERAL_RULE_STAGES;
      const stages = entry.stages.length ? entry.stages : general;
      return { entry: number, fits_core: false, update: { body: entry.body, core: false, stages: [...stages] } };
    });
    total += Math.max(0, reserve - own);
  }
  return total;
}

// ---------------------------------------------------------------------------
// The report

const cell = (s) => String(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");

const n = (k, one, many = one + "s") => `${k} ${k === 1 ? one : many}`;

function withName(x) {
  return x.entry !== undefined ? `harness #${x.entry} "${x.title}"` : `${x.section} "${x.title}"`;
}

/** The import report, as markdown: every section exactly once, then what needs a decision. */
export function renderImportReport(plan) {
  const out = [];
  out.push("| Section | From | Lands as | Stages | Notes |", "|---|---|---|---|---|");
  for (const r of plan.sections) {
    const lands = r.bucket === "kept" ? "kept in the file" : r.bucket === "rule" ? "stage rule" : "guiding doc";
    const where = r.bucket === "kept" ? "—" : r.core ? "core" : r.stages.join(", ");
    const notes = r.held ? `**held: needs your decision** · ${r.reason}` : r.reason;
    out.push(`| ${cell(r.heading)} | \`${cell(r.id)}\` | ${lands} | ${where} | ${cell(notes)} |`);
  }
  const c = plan.counts;
  out.push(
    "",
    `${n(c.sections, "section")}: ${n(c.rule, "rule")}, ${n(c.doc, "doc")}, ${c.kept} kept in the file. ` +
      `${n(c.creates, "entry", "entries")} ready to create; ${c.held} held. ` +
      `Core file: ${plan.core.used.toLocaleString("en-US")} + ${plan.core.added.toLocaleString("en-US")} of ${plan.core.max.toLocaleString("en-US")} characters, as the server renders it.`,
  );
  const heldRows = plan.sections.filter((r) => r.held);
  if (heldRows.length) {
    out.push("", "**Needs your decision** (nothing below is created or changed until you choose):", "");
    for (const r of heldRows) {
      for (const d of r.duplicates) out.push(`- \`${r.id}\` "${r.heading}" duplicates ${withName(d)} (${d.why}).`);
      for (const x of r.contradictions)
        out.push(`- \`${r.id}\` "${r.heading}" contradicts ${withName(x)}: "${x.ours}" vs "${x.theirs}".`);
      const entry = (plan.held_entries ?? []).find((e) => e.source === r.id);
      for (const x of (entry && entry.replaces) || [])
        if (!x.fits_core)
          out.push(
            `  Replacing harness #${x.entry} with it would take the core past ${plan.core.max.toLocaleString("en-US")} characters, ` +
              `so that choice also moves #${x.entry} out of the core, to ${x.update.stages.join(", ")}.`,
          );
    }
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// The trim

/**
 * The file shrunk to a pointer: its title, a short note that its rules moved
 * to the board's harness, and everything else. Only the sections whose id is
 * in `moved` go: the ones whose entry the harness now holds (created,
 * replaced into an entry, or skipped because the harness already had them).
 * A section that never reached the harness stays, and so does a kept one.
 * Include lines (`@file`) from a moved section are carried over, so the file
 * still pulls in what it pulled in before.
 *
 * Returns { text, changed, removed, kept, includes }.
 */
export function trimFile({ path, text, board, date, moved = [] }) {
  const sections = splitSections(text);
  const stays = [];
  const removed = [];
  const includes = [];
  let title = null;
  for (const s of sections) {
    const id = sectionId(path, s.index);
    if (s.heading === null && s.title) title = s.title;
    if (classifySection(s).bucket !== "kept" && moved.includes(id)) {
      removed.push(id);
      includes.push(...splitIncludes(s.body).includes);
    } else stays.push({ id, s });
  }
  const kept = stays.map((x) => x.id);
  if (removed.length === 0) return { text, changed: false, removed, kept, includes };

  const parts = [];
  if (title) parts.push(`# ${title}`);
  parts.push(
    [
      `> The rules and guiding docs for agents in this repo moved to the Logbook harness of the`,
      `> \`${board}\` board: the logbook plugin loads them into each session. Read and change them`,
      `> there (Flight Deck's Harness tab, or the harness tools), not here.`,
      `> (${n(removed.length, "section")} moved from this file on ${date}.)`,
    ].join("\n"),
  );
  if (includes.length) parts.push(includes.join("\n"));
  for (const { s } of stays) {
    // The preamble's title is already written above; keep the rest of it.
    const chunk = s.heading === null && s.title ? s.body : s.raw;
    if (chunk.trim()) parts.push(chunk);
  }
  return { text: parts.join("\n\n") + "\n", changed: true, removed, kept, includes };
}
