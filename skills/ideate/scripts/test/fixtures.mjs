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
