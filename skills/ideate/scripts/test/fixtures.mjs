import { readFileSync } from "node:fs";
import { checklist } from "../project-rules.mjs";

/** The page a project session follows; its table is the checklist. */
export const PROJECT_PAGE = readFileSync(new URL("../../references/modes/project.md", import.meta.url), "utf8");

// A complete, valid draft (status `ready`) for an invented feature, used by
// the rule tests. Each test copies it and breaks one thing. It carries the
// optional `said`, `ui_label` and `reading`; `source` is added by the tests
// that need it.

export function readyDraft() {
  return {
    version: 1,
    mode: "feature",
    depth: "standard",
    slug: "pdf-invoices",
    repo: "acme/pantry",
    title: "PDF invoices for each payment",
    pitch: "Account owners can download a PDF invoice for every payment, so their accountant stops asking for screenshots of Stripe emails.",
    said: [
      "Our accountant keeps asking for screenshots of Stripe emails every month. Owners should just be able to download a proper PDF invoice for each payment. Admins too, but not regular members.",
    ],
    status: "ready",
    updated_at: "2026-11-28T15:04:05.000Z",
    map: true,
    ui_label: "front-end",
    touches: [
      { repo: "acme/pantry", node: "billing", change: "changed", why: "creates an invoice when a payment succeeds" },
      { repo: "acme/pantry", node: "stripe-webhook", change: "changed", why: "hands the paid event to billing" },
      { repo: "acme/pantry", node: "invoices-table", change: "new", why: "one row per invoice, numbered per account" },
      { repo: "acme/pantry", node: "pantry-ui", change: "changed", why: "an Invoices list on the billing page" },
      { repo: "acme/pantry", node: "photo-store", change: "read", why: "the PDFs are stored beside photos, private" },
    ],
    reading: [
      {
        repo: "acme/pantry",
        area: "billing",
        notes: "Payments arrive through app/api/stripe/route.ts:31, which calls recordPayment in lib/billing.ts:88. Tests live in lib/billing.test.ts; run npm test -- billing.",
      },
    ],
    proposed: {
      nodes: [
        {
          id: "invoices-table",
          title: "invoices",
          kind: "table",
          band: "data",
          parent: "database",
          feature: "billing",
          order: 30,
          summary: "One row per invoice, numbered without gaps per account.",
          description: "Written by billing when Stripe confirms a payment.",
          paths: [],
          uses: [],
          risks: [],
        },
      ],
      edges: [
        { from: "billing", to: "invoices-table", how: "reads-writes" },
        { from: "billing", to: "photo-store", how: "writes", note: "the rendered PDF" },
      ],
    },
    questions: [
      {
        round: 1,
        readiness: "permissions-and-tenancy",
        trigger: "shared",
        text: "Who can download invoices?",
        options: ["Account owners and admins", "Every member of the account"],
        recommended: "Account owners and admins",
        reason: "Invoices show card digits and the billing address.",
        answer: "Account owners and admins",
      },
      {
        round: 1,
        readiness: "data-and-migrations",
        trigger: "new-table",
        text: "Create invoices for past payments too?",
        options: ["Only new payments", "Backfill the last 12 months"],
        recommended: "Only new payments",
        reason: "A backfill needs Stripe history and a numbering decision for old payments.",
        answer: null,
      },
    ],
    readiness: [
      { id: "who-and-job", title: "Who and what job", state: "person", evidence: "Account owners, for their accountant" },
      { id: "where-it-lives", title: "Where it lives", state: "code", evidence: "billing, stripe-webhook, pantry-ui; new invoices-table" },
      { id: "data-and-migrations", title: "Data and migrations", state: "assumed", evidence: "new table; no backfill" },
      { id: "permissions-and-tenancy", title: "Permissions and tenancy", state: "person", evidence: "owners and admins only" },
      { id: "done-when", title: "How we know it is done", state: "code", evidence: "acceptance criteria per log" },
    ],
    assumptions: [{ readiness: "data-and-migrations", text: "Only payments made after release get an invoice; no backfill." }],
    risks: [{ repo: "acme/pantry", node: "billing", risk: "replay-doubles-period", level: "watch", note: "A replayed webhook must not create a second invoice." }],
    plan: {
      epic: {
        key: "epic",
        title: "PDF invoices",
        summary: "Account owners download a PDF invoice for every payment",
      },
      logs: [
        {
          key: "invoices-table",
          title: "Invoices table and numbering",
          summary: "Add the invoices table with gapless per-account numbers",
          size: "M",
          labels: ["backend", "billing"],
          touches: [{ repo: "acme/pantry", node: "invoices-table" }],
          blocked_by: [],
          acceptance: ["Each account's invoice numbers start at 1 and have no gaps", "Migration adds the table with no backfill"],
          ux: "none",
        },
        {
          key: "invoice-on-payment",
          title: "Create an invoice when a payment succeeds",
          summary: "Billing writes one invoice and its PDF per confirmed payment",
          size: "M",
          labels: ["backend", "billing"],
          touches: [
            { repo: "acme/pantry", node: "billing" },
            { repo: "acme/pantry", node: "stripe-webhook" },
          ],
          blocked_by: [0],
          acceptance: ["A confirmed payment creates exactly one invoice, even when Stripe replays the event"],
          ux: "none",
        },
        {
          key: "invoices-list",
          title: "Invoices list on the billing page",
          summary: "Show and download invoices on the billing page for owners and admins",
          size: "S",
          labels: ["front-end", "billing"],
          touches: [{ repo: "acme/pantry", node: "pantry-ui" }],
          blocked_by: [1],
          acceptance: ["Owners and admins see every invoice with date, amount and a Download button"],
          ux: "at-build",
        },
      ],
    },
    filed: null,
  };
}

// The draft as it is saved in the first second of a session opened with no
// idea (`/logbook:ideate --draft <path>`): no mode, no title, nothing said yet.
export function openingDraft(slug = "session-20261129-143210") {
  return {
    version: 1,
    mode: null,
    depth: "standard",
    slug,
    repo: "acme/pantry",
    title: "",
    pitch: "",
    said: [],
    status: "understanding",
    updated_at: "2026-11-29T14:32:10.000Z",
    map: false,
    touches: [],
    proposed: { nodes: [], edges: [] },
    questions: [],
    readiness: [],
    assumptions: [],
    risks: [],
    plan: null,
    filed: null,
  };
}

// Where a source log stood when the session read it (`source_seen`): open,
// nobody on it, no pull request, nothing waiting on it — not live.
export function quietSource() {
  return { status: "backlog", assignees: [], prs: [], blocked_by: [], blocks: [], seen_at: "2026-11-28T15:00:00.000Z" };
}

// A source log someone is working on: in progress, assigned, a pull request
// linked, two logs waiting on it — live.
export function liveSource() {
  return {
    status: "in_progress",
    assignees: ["ana@acme.test"],
    prs: ["https://github.com/acme/pantry/pull/12"],
    blocked_by: ["LOG-40"],
    blocks: ["LOG-87", "LOG-89"],
    seen_at: "2026-11-28T15:00:00.000Z",
  };
}

// The run folder an audit draft records: the findings store's folder for an
// invented board, never the repo.
export const AUDIT_RUN = "/home/sam/.logbook/security/www.example.test/reports/runs/20261219T094000Z-logbook-audit-3f2a";

// A security audit's draft at `stage` (status reading, step 3): where its run
// is, and no finding in it. The run's own ledger holds the rest.
export function auditDraft(stage = "running") {
  const past = () => stage === "stored";
  return {
    version: 1,
    mode: "security",
    depth: "standard",
    slug: "security-audit-20261219",
    repo: "example-org/reports-app",
    title: "Security audit of reports-app",
    pitch: "Read every entry point for ways to misuse the app, have a second reader try to disprove each finding, then decide what to fix.",
    said: ["Mostly worried about the agent tools: they were added fast."],
    status: "reading",
    updated_at: "2026-12-19T10:00:00.000Z",
    map: true,
    touches: [],
    proposed: { nodes: [], edges: [] },
    questions: [],
    readiness: [
      { id: "scope", title: "What is audited", state: "code", evidence: "example-org/reports-app at 1a2b3c4; 6 entry points from the map" },
      { id: "doors", title: "How callers are identified", state: "code", evidence: "doors.md, lib/session.ts:12" },
      { id: "ownership", title: "Who owns what", state: "code", evidence: "team_id on every table, checked in lib/reports.ts:40" },
      { id: "open-on-purpose", title: "What is public by design", state: "code", evidence: "README.md:30 names the public share page" },
      { id: "what-matters-most", title: "What must not leak or be lost", state: "code", evidence: "reports-table, accounts-table" },
      { id: "coverage", title: "What was examined", state: past() ? "code" : "open", evidence: past() ? "Checked 4 of 6 entry points" : "" },
      { id: "second-reader", title: "Every finding was challenged", state: past() ? "code" : "open", evidence: past() ? "3 batches read" : "" },
    ],
    assumptions: [],
    risks: [],
    audit: {
      run: AUDIT_RUN,
      server: "https://www.example.test",
      board: "reports",
      stage,
    },
    plan: null,
    filed: null,
  };
}

// The same audit once the person has triaged it and approved one fix log.
export function auditReadyDraft() {
  const d = auditDraft("stored");
  d.status = "ready";
  d.touches = [{ repo: "example-org/reports-app", node: "reports-lib", change: "changed", why: "the fix goes where the check is missing" }];
  d.plan = {
    epic: null,
    logs: [
      {
        key: "reports-team-check",
        title: "Reports are read only within the caller's team",
        summary: "Check the caller's team inside loadReports, for every door that reaches it",
        size: "M",
        labels: ["security"],
        touches: [{ repo: "example-org/reports-app", node: "reports-lib" }],
        blocked_by: [],
        acceptance: ["A member of another team gets a not-found answer from every door that loads reports", "A test fails before the fix and passes after it"],
        ux: "none",
        closes: ["access-control:lib/reports.ts#loadReports"],
      },
    ],
  };
  return d;
}

// A project's draft with two epics and four logs, one waiting across epics, and
// the files beside it: everything a plan needs to be put forward. An invented
// garden society's app.
export function projectDraft() {
  const touch = (path) => ({ repo: "acme/plots", node: null, paths: [path] });
  const log = (key, epic, title, over) => ({
    key, epic, title, summary: `${title}, briefly`, size: "M", labels: ["backend"], touches: [touch("lib/plots.ts")], blocked_by: [],
    acceptance: [`${title}: someone can see it happened`], ux: "none", overview: `${title}. It ends the evenings on the phone.`, ...over,
  });
  return {
    ...openingDraft("plots-prj-4"),
    mode: "project",
    repo: "acme/plots",
    title: "Rent a plot online",
    pitch: "Anyone rents a free garden plot on the website.",
    status: "drafting",
    project: { ref: "PRJ-4", board: "plots", server: "https://logbook.test", specs: {}, heard: 0, facts: {} },
    ui_label: "front-end",
    touches: [
      { ...touch("lib/plots.ts"), change: "changed", why: "renting has no lock today" },
      { ...touch("app/"), change: "new", why: "the page people rent on" },
    ],
    questions: [
      { key: "same-plot", round: 1, readiness: "choices", text: "Two people pick one plot at once: who gets it?", options: ["First to pay", "First to click"], recommended: "First to pay", reason: "Clicks that never pay are today's problem.", read: "how a plot is given away (lib/plots.ts:12)", open_because: "it takes whoever comes last, and nothing says that is meant", answer: "First to pay" },
      { key: "price", round: 2, readiness: "limits", text: "One price, or by size?", options: ["One price", "By size"], recommended: "One price", reason: "Plots have no sizes today.", read: "the plots table (db/001.sql:3)", open_because: "a price for all and a price by size would both fit it", answer: null },
    ],
    readiness: checklist(PROJECT_PAGE).map((r) => ({
      ...r, state: "code", evidence: `${r.title}: lib/plots.ts:12`,
      ...{
        choices: { state: "person", evidence: "first to pay gets it" },
        limits: { state: "assumed", evidence: "One price for every plot." },
        "must-not-change": { state: "person", evidence: "The chair can still rent out a plot by hand." },
      }[r.id],
    })),
    assumptions: [{ readiness: "limits", text: "One price for every plot, until the committee decides.", logs: ["pay"] }],
    plan: {
      epic: null,
      epics: [
        { key: "booking", title: "Booking", summary: "Book a plot once", overview: "A plot is booked once. Two families never get the same one." },
        { key: "site", title: "The site", summary: "Rent on the site", overview: "People rent on the site. The chair stops answering the phone." },
      ],
      logs: [
        log("table", "booking", "Bookings table"),
        log("hold", "booking", "Hold a plot", { blocked_by: [0] }),
        log("page", "site", "Free plots page", { blocked_by: [1], labels: ["front-end"], touches: [touch("app/")], ux: "at-build" }),
        log("pay", "site", "Pay for a plot", { blocked_by: [1, 2] }),
      ],
    },
  };
}

/** A brief as project.md asks for it: every section but the four the script writes. */
export const brief = (what = "Two people can rent the same plot.") => `## Problem
${what}

## Context & background
See db/001.sql.

## Affected modules & files
lib/plots.ts

## Test plan
npm test -- plots

## Authorization / isolation considerations
N/A: no documented gate.

## Docs to update
README.md

## Migration notes
N/A: no schema change.

## Out of scope
Refunds.`;

export const projectFiles = () => ({
  briefs: { table: brief(), hold: brief(), pay: brief("People promise to pay and don't."), page: `${brief("People phone to ask which plots are free.")}\n\n## What people see\nA list of free plots. None: "Every plot is rented."` },
  spec: "## Project spec: Rent a plot online\nAnyone rents a free plot.",
});

// ---------------------------------------------------------------------------
// Plans by chance, the same ones every time

/** What a plan may hold, as write_project_plan's own description lists it. */
const WORK = ["key", "title", "summary", "priority", "labels", "problem", "overview", "description"];
const MODEL = ["model_class", "model", "effort"];
export const PLAN_SHAPE = {
  plan: ["epics", "logs", "jobs", "map", "risks", "assumptions", "questions"],
  epic: WORK,
  log: [...WORK, "epic", "size", "blocked_by", "touches", "tasks", "links", ...MODEL],
  job: ["name", ...MODEL],
  touch: ["repo", "node", "paths", "change", "why"],
  link: ["kind", "value"],
  risk: ["level", "note", "repo", "node", "risk"],
  question: ["key", "text", "options", "recommendation", "reason"],
  node: ["id", "title", "kind", "band", "parent", "feature", "order", "summary", "description", "paths", "uses", "risks", "contract", "shared", "repo"],
  edge: ["from", "to", "how", "at", "contract", "note"],
};

/** Chance with a seed: `n(max)`, `one(list)`, `often(p)`, `some(max, make)`. */
export function chance(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = { n: (max) => Math.floor(next() * max), often: (p) => next() < p, one: (list) => list[Math.floor(next() * list.length)] };
  r.some = (max, make) => Array.from({ length: r.n(max + 1) }, (_, i) => make(i));
  return r;
}

const LINES = ["Rent a plot", "Leie en jordlapp på nett", "植物を借りる", "**Done when** it rains", "A `<!-- mark` in code", "Limits: two a year", "50 % off, \"today\"", "- not a list", "## not a heading", "x"];
const PROSE = [...LINES, "Two people\nrent it.\n\nThen a third.", "## Problem\nThey phone.\n\n## Assumptions\n- The chair answers.", "Before `code that\ngoes on <!-- over` lines.\n\n## Rules for the whole project\n- **Limits:** one a year\n  and family\n- Mine alone.\n\nAfter.", "It lets.\n\n**Done when**\n- somebody says so\n\nAnd more."];

/**
 * One plan as Logbook could hold it, written by any agent: every field of
 * PLAN_SHAPE is there in some, left out or empty in others, and nothing is as
 * this skill would have written it.
 */
export function anyPlan(r) {
  const line = () => `${r.one(LINES)}${r.often(0.3) ? ` ${r.n(99)}` : ""}`;
  const maybe = (make, none = null) => (r.often(0.7) ? make() : none);
  const model = () => ({ model_class: maybe(() => r.one(["light", "standard", "strongest"])), model: maybe(() => "opus"), effort: maybe(() => r.one(["low", "max"])) });
  const repo = () => maybe(() => r.one(["acme/plots", "acme/plots-mac", "acme/.site"]));
  const work = (key) => ({ key, title: line(), summary: maybe(line, ""), priority: r.one(["low", "medium", "high", "urgent"]), labels: [...new Set(r.some(2, () => r.one(["backend", "front-end", "植物"])))], problem: maybe(() => r.one(PROSE), ""), overview: maybe(() => r.one(PROSE), ""), description: maybe(() => r.one(PROSE), "") });
  const epics = r.some(3, (i) => work(`E.${i}`));
  const keys = r.some(6, (i) => `${r.one(["log", "constructor", "order", "9_"])}-${i}`);
  const logs = keys.map((key, i) => ({
    ...work(key), epic: epics.length ? maybe(() => r.one(epics).key) : null, size: r.one(["S", "M", "L", "XL"]), blocked_by: keys.filter((_, b) => b > i && r.often(0.3)).reverse(),
    touches: r.some(3, () => ({ repo: repo(), ...r.one([{ node: "Plot Page", paths: [] }, { node: "plots", paths: ["lib/plots.ts"] }, { node: null, paths: ["app/", "lib/a b.ts"] }]), change: maybe(() => r.one(["changed", "new", "read"])), why: maybe(line, "") })),
    tasks: r.some(3, line), links: r.some(3, () => ({ kind: r.one(["url", "pr", "branch", "file"]), value: r.one(["https://github.com/acme/plots-mac", "https://github.com/acme/plots/pull/3", "docs/plots.md"]) })), ...model(),
  }));
  const edge = () => ({ to: "plots", ...(r.often(0.6) && { how: r.one(["calls", "phones"]) }), ...(r.often(0.3) && { at: "Row 3", contract: r.often(0.5), note: line() }) });
  const node = () => ({
    id: r.one(["plots", "Plot Page"]), title: line(), ...(r.often(0.5) && { kind: r.one(["table", "shed"]), band: "data", summary: r.one([line(), "long ".repeat(40).trim()]) }), ...(r.often(0.6) && { parent: r.one([null, "Plot Page"]) }),
    ...(r.often(0.5) && { feature: "Rent a plot", order: r.n(50), description: r.one(PROSE), paths: ["app/"], contract: true, shared: false, repo: repo() ?? "acme/plots" }), ...(r.often(0.4) && { uses: r.some(2, edge), risks: [{ id: "Late", level: "watch", kind: "people", note: line() }] }),
  });
  return {
    questions: r.some(3, (i) => ({ key: `Q${i}`, text: r.one(PROSE), options: r.some(2, line), recommendation: maybe(() => r.one(PROSE), ""), reason: maybe(line, "") })),
    assumptions: r.some(3, () => r.one(PROSE)),
    risks: r.some(3, () => ({ level: maybe(() => r.one(["info", "watch", "high"])), repo: repo(), node: maybe(() => "Plot Page"), risk: maybe(() => "Late rain"), note: r.one(PROSE) })),
    jobs: r.some(2, (i) => ({ name: `Final review ${i}`, ...model() })),
    epics, logs,
    map: { nodes: r.some(3, node), edges: r.some(3, () => ({ from: "Plot Page", ...edge() })) },
  };
}

/** One project session's draft and files with every part this skill can put in a plan, some of them left out. */
export function anySession(r) {
  const d = projectDraft();
  const { briefs, spec } = projectFiles();
  const model = () => (r.often(0.3) ? { model_class: "light", model: "haiku", effort: "low" } : {});
  for (const l of d.plan.logs) {
    Object.assign(l, model(), { size: r.one(["S", "M", "L"]), acceptance: [...new Set(["Someone can see it", ...r.some(3, () => r.one(LINES))])], priority: r.one(["low", "high"]) });
    if (r.often(0.3)) l.repo = "acme/plots-mac";
    if (r.often(0.3)) l.links = [{ kind: "file", value: "docs/plots.md" }];
    if (r.often(0.3)) l.touches = [{ repo: "acme/plots", node: "plots", change: "read", why: r.one(LINES) }, ...l.touches];
    if (r.often(0.2)) delete briefs[l.key];
    else if (r.often(0.3)) briefs[l.key] += "\n\n## Assumptions\nMy own words.";
  }
  if (r.often(0.5)) briefs.site = "The site only shows; booking decides.";
  d.assumptions = r.some(4, (i) => ({ readiness: null, text: `${r.one(PROSE)} (${i})`, ...(r.often(0.5) && { logs: d.plan.logs.filter(() => r.often(0.5)).map((l) => l.key) }) })).filter((a) => a.logs?.length !== 0);
  d.risks = r.some(3, () => ({ level: r.one(["info", "watch", "high"]), note: r.one(PROSE), ...(r.often(0.5) && { repo: "acme/plots", node: "plots", risk: "late-rain" }) }));
  if (r.often(0.6)) d.plan.jobs = [{ name: "Final review", ...model() }, { name: "Words", ...model() }];
  d.proposed = {
    nodes: r.some(2, (i) => ({ id: `node-${i}`, title: "Plots", kind: "table", band: "data", parent: r.one([null, "database"]), summary: "One row per plot.", ...(r.often(0.5) && { feature: "booking", order: 10 * i, description: r.one(PROSE), paths: ["db/001.sql"], uses: [{ to: "mail", how: "calls", at: "send", contract: true, note: "n" }], risks: [{ id: "late", level: "watch", kind: "data", note: "n" }], contract: true, shared: true, repo: "acme/plots" }) })),
    edges: r.some(2, () => ({ from: "plots", to: "node-0", how: "reads", ...(r.often(0.5) && { at: "find", contract: false, note: "n" }) })),
  };
  return [d, { briefs, spec }];
}
