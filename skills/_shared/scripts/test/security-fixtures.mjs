// Invented runs and findings for the security store's tests. The app, its
// paths and its commits are made up: they describe no real code.

export const REPO = "example-org/reports-app";
export const OTHER_REPO = "example-org/billing-app";

let n = 0;
/** A run.json. `at` is the run's end, `full` whether it read the whole repo. */
export function run({ id, source = "logbook-audit", repo = REPO, full = true, at = "2026-12-01T10:00:00Z", depth = "standard", commit = "1a2b3c4" } = {}) {
  n++;
  return {
    version: 1,
    id: id ?? `20261201T100000Z-${source}-${String(n).padStart(4, "0")}`,
    source,
    repo,
    commit,
    depth,
    scope: full ? { full: true } : { full: false, paths: ["lib/reports.ts"], note: "the files a pull request changed" },
    started_at: at.replace(/T\d\d/, "T09"),
    ended_at: at,
  };
}

/** A confirmed finding at `sink`, of `kind`. */
export function finding(sink = "lib/reports.ts#loadReports", { kind = "access-control", state = "confirmed", severity = "high", title } = {}) {
  const slug = sink.split("#")[1].toLowerCase();
  return {
    id: `reports-api/${slug}`,
    kind,
    title: title ?? `A member of one team can reach another team's data through ${sink.split("#")[1]}`,
    node: "reports-api",
    attacker: "signed-in member of another tenant",
    starts_with: "their own session and a team id",
    steps: ["Call the route with another team's id", "The query filters by team id only"],
    gain: "reads another team's reports",
    evidence: [{ path: "app/api/reports/route.ts", line: 31, shows: "team id taken from the query" }],
    sink,
    would_disprove: "a membership check inside the function",
    state,
    ...(severity ? { severity } : {}),
    confidence: "high",
    fingerprint: `${kind}:${sink}`,
  };
}

export const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
