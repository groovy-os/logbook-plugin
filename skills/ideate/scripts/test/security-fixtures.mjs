// An invented app for the security audit's script tests: a small reports app
// with a map, and what an audit's workers would write about it. Its paths,
// names and commit describe no real code.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPO = "example-org/reports-app";
export const COMMIT = "1a2b3c4";

/** The map's nodes: six entry points, one group, two tables, one outside service. */
export function mapNodes() {
  return [
    { id: "reports-page", title: "Reports page", kind: "surface", band: "ui", parent: null, feature: "reports", summary: "Lists a team's reports", paths: ["app/reports/page.tsx"], uses: [{ to: "reports-api", how: "calls" }], risks: [] },
    { id: "reports-api", title: "Reports API", kind: "route", band: "server", parent: null, feature: "reports", summary: "Reads and exports reports", paths: ["app/api/reports/route.ts"], uses: [{ to: "reports-lib", how: "calls" }], risks: [{ id: "team-scope", level: "high", note: "a risk note a finder must never see" }] },
    { id: "reports-lib", title: "Reports library", kind: "module", band: "server", parent: null, feature: "reports", summary: "Report queries", paths: ["lib/reports.ts"], uses: [{ to: "reports-table", how: "reads-writes" }], risks: [] },
    { id: "export-job", title: "Nightly export", kind: "job", band: "server", parent: null, feature: "reports", summary: "Exports reports at night", paths: ["app/api/cron/export/route.ts"], uses: [{ to: "reports-table", how: "reads" }], risks: [] },
    { id: "agent-tools", title: "Agent tools", kind: "route", band: "server", parent: null, feature: "agents", summary: "Tools agents call", paths: [], uses: [], risks: [] },
    { id: "tool-list", title: "list_reports tool", kind: "route", band: "server", parent: "agent-tools", summary: "Lists reports for an agent", paths: ["lib/tools/list.ts"], uses: [{ to: "reports-lib", how: "calls" }], risks: [] },
    { id: "tool-export", title: "export_report tool", kind: "route", band: "server", parent: "agent-tools", summary: "Exports one report", paths: ["lib/tools/export.ts"], uses: [{ to: "reports-lib", how: "calls" }], risks: [] },
    { id: "payments-webhook", title: "Payments webhook", kind: "route", band: "server", parent: null, feature: "billing", summary: "Takes payment events", paths: ["app/api/payments/route.ts"], uses: [{ to: "accounts-table", how: "writes" }], risks: [] },
    { id: "reports-table", title: "reports", kind: "table", band: "data", parent: null, feature: "reports", summary: "One row per report", paths: ["db/schema.ts"], uses: [], risks: [] },
    { id: "accounts-table", title: "accounts", kind: "table", band: "data", parent: null, feature: "billing", summary: "Plan per account", paths: ["db/schema.ts"], uses: [], risks: [] },
    { id: "payments-provider", title: "Payments provider", kind: "service", band: "outside", parent: null, summary: "Sends payment events", paths: [], uses: [{ to: "payments-webhook", how: "calls" }], risks: [] },
  ];
}

export const ENTRY_POINTS = ["export-job", "payments-webhook", "reports-api", "reports-page", "tool-export", "tool-list"];

/** Write the invented app's `.logbook/map/` under `root`. */
export function writeMap(root) {
  const nodes = join(root, ".logbook", "map", "nodes");
  mkdirSync(nodes, { recursive: true });
  writeFileSync(join(root, ".logbook", "map", "map.json"), JSON.stringify({ version: 1, title: "Reports app", bands: [] }, null, 2));
  for (const n of mapNodes()) writeFileSync(join(nodes, `${n.id}.json`), JSON.stringify(n, null, 2));
}

/** A finder's finding, as a lane writes it: suspected, with a sink, no grade. */
export function suspected(sink, { lane = "session-routes", kind = "access-control", id, line = 31, path = "app/api/reports/route.ts" } = {}) {
  const fn = sink.split("#")[1];
  return {
    id: id ?? `reports-api/${fn.toLowerCase()}`,
    kind,
    title: `A member of one team can reach another team's data through ${fn}`,
    node: "reports-api",
    attacker: "signed-in member of another tenant",
    starts_with: "their own session and a team id",
    steps: ["Call the route with another team's id", "The query filters by team id only"],
    gain: "reads another team's reports",
    evidence: [{ path, line, shows: `reached from ${lane}` }],
    sink,
    would_disprove: "a membership check inside the function",
    state: "suspected",
    lanes: [lane],
    commit: COMMIT,
  };
}

/** A second reader's verdict on one merged finding. */
export function verdict(id, state, { severity = state === "confirmed" ? "high" : undefined, would_settle = null } = {}) {
  return {
    id,
    state,
    ...(severity ? { severity } : {}),
    confidence: "high",
    checked: [{ path: "lib/session.ts", line: 52, shows: "the session helper sets the user, not the team" }],
    reason: state === "refuted" ? "A membership check in the wrapper covers every call." : "No guard between the route and the query.",
    would_settle,
  };
}

/**
 * A lane's coverage file. `kinds` per entry point: { node: { kind: status } }.
 * A finder gives a reason for every n/a, naming the kind in `notes`; pass
 * { reasons: false } for a finder that did not.
 */
export function laneCoverage(lane, kinds, { reasons = true } = {}) {
  return {
    lane,
    entry_points: Object.entries(kinds).map(([node, k]) => {
      const na = Object.keys(k).filter((kind) => k[kind] === "n/a");
      return reasons && na.length ? { node, kinds: k, notes: na.map((kind) => `${kind}: does not apply here, nothing of that kind on this path.`).join(" ") } : { node, kinds: k };
    }),
  };
}

export const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

/** The kinds a door lane checks on every entry point at the standard depth. */
export const DOOR_KINDS = ["access-control", "sign-in-and-sessions", "untrusted-input", "webhooks-and-outbound", "money", "agent-surfaces", "files-and-storage"];

/** Every door kind examined, with some marked n/a by the finder: a fully read entry point. */
export function allKinds(overrides = {}) {
  return { ...Object.fromEntries(DOOR_KINDS.map((k) => [k, "examined"])), money: "n/a", ...overrides };
}

/** A cross-cutting lane's coverage: its kind across the whole repo ("*"). */
export function repoLaneCoverage(kind, status = "examined") {
  return { lane: kind, entry_points: [{ node: "*", kinds: { [kind]: status } }] };
}

/** The door lanes of a standard run over the invented app; draw-lanes adds the two whole-repo lanes. */
export const DOOR_LANES = {
  "session-routes": ["export-job", "payments-webhook", "reports-api", "reports-page"],
  "agent-tools": ["tool-export", "tool-list"],
};

/** The invented app's entry points with their paths, as security-scope.mjs gives them. */
export function scopeEntryPoints() {
  const byId = new Map(mapNodes().map((n) => [n.id, n]));
  return ENTRY_POINTS.map((id) => ({ id, paths: byId.get(id).paths }));
}

/**
 * A finder's three slot files, as text: findings (a list), coverage marking
 * `kinds` on each of `eps` (or the whole-repo kind on "*"), notes (a list).
 */
export function slotFiles({ lane, findings = [], marks, notes = [] }) {
  return {
    findings: jsonl(findings),
    coverage: JSON.stringify(laneCoverage(lane, marks), null, 2),
    notes: jsonl(notes.map((note) => ({ lane, note, owner_decision: false }))),
  };
}
