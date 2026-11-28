// Small fixture maps for the rule tests.
//
// `baseMap()` is a complete, clean map of a tiny repo. Each test copies it,
// breaks one thing, and turns it into the plain input `checkMap` takes with
// `toInput()`. Keeping the fixtures as data (not files) makes every case
// readable on its own, and gives a later reimplementation the exact inputs.

export function baseMap() {
  return {
    manifest: {
      version: 1,
      title: "demo",
      bands: [
        { id: "client", title: "Client" },
        { id: "routes", title: "Routes" },
        { id: "domain", title: "Domain" },
        { id: "data", title: "Data" },
        { id: "external", title: "External" },
      ],
      ignore: ["docs/**", "**/*.md"],
    },
    nodes: {
      "board-ui": {
        id: "board-ui",
        title: "Board",
        kind: "surface",
        band: "client",
        parent: null,
        order: 10,
        summary: "The board people work from.",
        description: "The main screen.",
        paths: ["app/page.tsx", "app/settings/"],
        uses: [{ to: "items-api", how: "calls" }],
        risks: [],
      },
      "items-api": {
        id: "items-api",
        title: "Items API",
        kind: "route",
        band: "routes",
        parent: null,
        order: 10,
        summary: "Creates and lists items.",
        description: "HTTP entry point for items.",
        paths: ["app/api/items/route.ts"],
        uses: [{ to: "items-module", how: "calls" }],
        risks: [{ id: "response-shape", level: "high", note: "Response shape is a public contract." }],
      },
      "items-module": {
        id: "items-module",
        title: "Items",
        kind: "module",
        band: "domain",
        parent: null,
        order: 10,
        summary: "Rules for items.",
        description: "Validation and writes.",
        paths: ["lib/items.ts"],
        uses: [
          { to: "items-table", how: "writes", note: "one row per item" },
          { to: "stripe", how: "calls" },
        ],
        risks: [],
      },
      database: {
        id: "database",
        title: "Database",
        kind: "table",
        band: "data",
        parent: null,
        order: 10,
        summary: "Postgres tables.",
        description: "Schema and migrations.",
        paths: ["lib/db/", "drizzle/**"],
        uses: [],
        risks: [],
      },
      "items-table": {
        id: "items-table",
        title: "items",
        kind: "table",
        band: "data",
        parent: "database",
        order: 10,
        summary: "One row per item.",
        description: "",
        paths: ["lib/db/schema.ts"],
        uses: [],
        risks: [],
      },
      stripe: {
        id: "stripe",
        title: "Stripe",
        kind: "service",
        band: "external",
        parent: null,
        order: 10,
        summary: "Takes card payments.",
        description: "External.",
        paths: [],
        uses: [],
        risks: [],
      },
    },
    flows: {
      "add-item": {
        id: "add-item",
        title: "Someone adds an item",
        actor: "User",
        steps: [
          { from: null, to: "board-ui", label: "clicks Add" },
          { from: "board-ui", to: "items-api", label: "POST /api/items", carries: "title" },
          { from: "items-api", to: "items-module", label: "validate" },
          { from: "items-module", to: "items-table", label: "insert row", carries: "item" },
        ],
      },
    },
    files: [
      "app/page.tsx",
      "app/settings/page.tsx",
      "app/settings/team/page.tsx",
      "app/api/items/route.ts",
      "lib/items.ts",
      "lib/db/schema.ts",
      "lib/db/client.ts",
      "drizzle/0001_init.sql",
      "docs/guide.txt",
      "README.md",
    ],
  };
}

// The base map with an area on every top-level node: one feature spanning
// three bands, a contract node, and a reads-writes edge a flow step walks.
export function featuredMap() {
  const m = baseMap();
  m.manifest = {
    version: 1,
    title: "demo",
    bands: m.manifest.bands,
    features: [
      { id: "items", title: "Items" },
      { id: "payments", title: "Payments" },
      { id: "platform", title: "Platform" },
    ],
    ignore: m.manifest.ignore,
  };
  tag(m, "board-ui", { feature: "items" });
  tag(m, "items-api", { feature: "items", contract: true });
  tag(m, "items-module", { feature: "items" });
  tag(m, "database", { feature: "platform" });
  tag(m, "stripe", { feature: "payments" });
  m.nodes["items-module"].uses[0] = { to: "items-table", how: "reads-writes", note: "one row per item" };
  return m;
}

// Insert optional keys into a node in the documented position:
// ..., parent, feature, contract, shared, repo, order, ...
export function tag(m, id, extra) {
  const { title, kind, band, parent, feature, contract, shared, repo, order, summary, description, paths, uses, risks } = m.nodes[id];
  const opt = Object.fromEntries(Object.entries({ feature, contract, shared, repo, ...extra }).filter(([, v]) => v !== undefined));
  const ordered = ["feature", "contract", "shared", "repo"].filter((k) => k in opt).map((k) => [k, opt[k]]);
  m.nodes[id] = { id, title, kind, band, parent, ...Object.fromEntries(ordered), order, summary, description, paths, uses, risks };
}

// A second repo's map, as checkMap-shaped input (no file list needed): a
// small "brain" service the demo app calls. `label` is how the command line
// names it (the path given to --with).
export function remoteMap(repo = "acme/brain", label = "../brain") {
  const text = (v) => JSON.stringify(v, null, 2) + "\n";
  const manifest = {
    version: 1,
    title: "brain",
    ...(repo === null ? {} : { repo }),
    bands: [
      { id: "routes", title: "Routes" },
      { id: "domain", title: "Domain" },
      { id: "data", title: "Data" },
    ],
    ignore: [],
  };
  return {
    label,
    manifest: text(manifest),
    nodes: [
      { name: "chat-api.json", text: text(node("chat-api", { kind: "route", band: "routes" })) },
      { name: "events-feed.json", text: text(node("events-feed", { kind: "route", band: "routes" })) },
    ],
    flows: [],
  };
}

const ROOT = ".logbook/map";

// Turn a fixture into `checkMap` input. Node and flow files are named after
// their key (not their `id`), so a test can make the two disagree. A value
// that is a string is used verbatim as the file text (for invalid JSON).
export function toInput(map) {
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n");
  const nodes = Object.entries(map.nodes).map(([k, v]) => ({ name: `${k}.json`, text: text(v) }));
  const flows = Object.entries(map.flows).map(([k, v]) => ({ name: `${k}.json`, text: text(v) }));
  const files = [
    ...map.files,
    ...(map.manifest === null ? [] : [`${ROOT}/map.json`]),
    ...nodes.map((n) => `${ROOT}/nodes/${n.name}`),
    ...flows.map((f) => `${ROOT}/flows/${f.name}`),
  ];
  return {
    files,
    manifest: map.manifest === null ? null : text(map.manifest),
    nodes,
    flows,
  };
}

// A node with sensible defaults, for tests that need many of them.
export function node(id, over = {}) {
  return {
    id,
    title: id,
    kind: "module",
    band: "domain",
    parent: null,
    order: 10,
    summary: id,
    description: "",
    paths: [],
    uses: [],
    risks: [],
    ...over,
  };
}
