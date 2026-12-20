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

// A security audit's draft at `stage` (status reading, steps 2 and 3): what
// the run has done, and no finding in it. Lanes and batches are marked done
// up to the stage.
export function auditDraft(stage = "finders", { lanesDone = true, batchesDone = true } = {}) {
  const order = ["scope", "doors", "finders", "merged", "second-readers", "written", "stored"];
  const past = (s) => order.indexOf(stage) >= order.indexOf(s);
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
      { id: "doors", title: "How callers are identified", state: past("doors") ? "code" : "open", evidence: past("doors") ? "doors.md, lib/session.ts:12" : "" },
      { id: "ownership", title: "Who owns what", state: "code", evidence: "team_id on every table, checked in lib/reports.ts:40" },
      { id: "open-on-purpose", title: "What is public by design", state: "code", evidence: "README.md:30 names the public share page" },
      { id: "what-matters-most", title: "What must not leak or be lost", state: "code", evidence: "reports-table, accounts-table" },
      { id: "coverage", title: "What was examined", state: past("written") ? "code" : "open", evidence: past("written") ? "Checked 4 of 6 entry points" : "" },
      { id: "second-reader", title: "Every finding was challenged", state: past("written") ? "code" : "open", evidence: past("written") ? "3 batches read" : "" },
    ],
    assumptions: [],
    risks: [],
    audit: {
      run: AUDIT_RUN,
      server: "https://www.example.test",
      board: "reports",
      commit: "1a2b3c4",
      started_at: "2026-12-19T09:40:00Z",
      stage,
      lanes: past("finders")
        ? [
            { id: "session-routes", done: lanesDone },
            { id: "agent-tools", done: true },
            { id: "secrets-and-config", done: true },
          ]
        : [],
      batches: past("second-readers") ? [{ id: "batch-1", done: batchesDone }, { id: "batch-2", done: true }] : [],
      coverage: past("written") ? { checked: 4, total: 6 } : null,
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
