#!/usr/bin/env node
// The scope of a security audit, read from a repo's architecture map. Prints the
// entry points (route, surface and job nodes), the outside callers (service nodes
// with an edge into the repo) and the stores (table, store and data nodes), as
// JSON. The number of entry points is the denominator of the audit's coverage
// line, so it comes from the map and not from a model's reading. No dependencies.
//
//   node security-scope.mjs <repo root> [--text]
//   node security-scope.mjs <repo root> --into <run folder>
//       writes <run folder>/work/scope.json itself (work/ 0700, the file 0600),
//       with the repo root it was read from, so join can read the map again
//       and confirm the scope is the map's whole scope
//
// Reads only `.logbook/map/`. Leaves out every risk note on purpose: a finder
// that is handed the map's risks is no longer an independent reading.
//
// Exit codes: 0 printed, 1 the repo has no map (the audit needs one; nothing
// printed on stdout), 3 could not run (no repo given, a node file that does not
// parse).

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeWhole } from "../../_shared/scripts/security-store.mjs";
import { fileURLToPath } from "node:url";

const ENTRY_KINDS = new Set(["route", "surface", "job"]);
const STORE_KINDS = new Set(["table", "store", "data"]);

export function scopeFromMap(mapDir) {
  const nodesDir = join(mapDir, "nodes");
  const nodes = readdirSync(nodesDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(nodesDir, f), "utf8")));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map();
  for (const n of nodes) {
    if (n.parent) children.set(n.parent, [...(children.get(n.parent) ?? []), n.id]);
  }

  // A node's own paths, or its parent's when it has none (tool groups that share a file).
  const pathsOf = (n) => {
    if (n.paths?.length) return { paths: n.paths, inherited: false };
    const parent = n.parent ? byId.get(n.parent) : null;
    return { paths: parent?.paths ?? [], inherited: Boolean(parent?.paths?.length) };
  };

  // Stores reached by following `uses` edges, at most three hops, never through another
  // entry point (that one is audited in its own right).
  const reaches = (start) => {
    const seen = new Set([start.id]);
    const found = new Map();
    let frontier = [start];
    for (let hop = 0; hop < 3 && frontier.length; hop++) {
      const next = [];
      for (const n of frontier) {
        for (const edge of n.uses ?? []) {
          const to = byId.get(edge.to);
          if (!to || seen.has(to.id)) continue;
          seen.add(to.id);
          if (STORE_KINDS.has(to.kind)) {
            if (!found.has(to.id)) found.set(to.id, hop === 0 ? edge.how : "through " + n.id);
          } else if (!ENTRY_KINDS.has(to.kind) && to.kind !== "service") {
            next.push(to);
          }
        }
      }
      frontier = next;
    }
    return [...found].map(([id, how]) => ({ id, how }));
  };

  const callers = new Map();
  for (const n of nodes) {
    if (n.kind !== "service") continue;
    for (const edge of n.uses ?? []) {
      callers.set(edge.to, [...(callers.get(edge.to) ?? []), n.id]);
    }
  }
  const calledBy = (n) => [
    ...new Set([...(callers.get(n.id) ?? []), ...(n.parent ? callers.get(n.parent) ?? [] : [])]),
  ];

  const entryPoints = [];
  const groups = [];
  for (const n of nodes) {
    if (!ENTRY_KINDS.has(n.kind)) continue;
    const kids = children.get(n.id) ?? [];
    const { paths, inherited } = pathsOf(n);
    // A parent with children is a group: its children are the entry points. A parent with
    // paths of its own is listed too, because code lives there.
    if (kids.length && !n.paths?.length) {
      groups.push({ id: n.id, kind: n.kind, title: n.title, children: kids });
      continue;
    }
    entryPoints.push({
      id: n.id,
      kind: n.kind,
      title: n.title,
      area: n.feature ?? (n.parent ? byId.get(n.parent)?.feature : null) ?? null,
      parent: n.parent ?? null,
      contract: Boolean(n.contract),
      summary: n.summary ?? "",
      paths,
      paths_from_parent: inherited,
      called_by: calledBy(n),
      reaches: reaches(n),
    });
  }

  const stores = nodes
    .filter((n) => STORE_KINDS.has(n.kind))
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      summary: s.summary ?? "",
      paths: s.paths ?? [],
      written_by: nodes
        .filter((n) => (n.uses ?? []).some((e) => e.to === s.id && /writes/.test(e.how)))
        .map((n) => n.id),
      read_by: nodes
        .filter((n) => (n.uses ?? []).some((e) => e.to === s.id && /reads/.test(e.how)))
        .map((n) => n.id),
    }));

  const outside = nodes
    .filter((n) => n.kind === "service")
    .map((n) => ({
      id: n.id,
      title: n.title,
      summary: n.summary ?? "",
      calls_in: (n.uses ?? []).map((e) => e.to).filter((id) => byId.has(id)),
      called_from: nodes.filter((m) => (m.uses ?? []).some((e) => e.to === n.id)).map((m) => m.id),
    }));

  return {
    counts: { entry_points: entryPoints.length, groups: groups.length, stores: stores.length, outside: outside.length },
    entry_points: entryPoints,
    groups,
    stores,
    outside,
  };
}

function asText(scope) {
  const lines = [
    `${scope.counts.entry_points} entry points, ${scope.counts.stores} stores, ${scope.counts.outside} outside services`,
    "",
  ];
  const byArea = new Map();
  for (const e of scope.entry_points) byArea.set(e.area ?? "-", [...(byArea.get(e.area ?? "-") ?? []), e]);
  for (const [area, list] of byArea) {
    lines.push(area);
    for (const e of list) {
      const marks = [e.kind, e.parent ? "under " + e.parent : "", e.contract ? "contract" : ""].filter(Boolean).join(" · ");
      lines.push(`  ${e.id.padEnd(28)} ${marks}`);
      lines.push(`      ${e.paths.slice(0, 4).join(" ")}${e.paths.length > 4 ? ` +${e.paths.length - 4}` : ""}${e.paths_from_parent ? " (parent's)" : ""}`);
      if (e.reaches.length) lines.push(`      reaches ${e.reaches.map((r) => r.id).join(", ")}`);
    }
  }
  return lines.join("\n");
}

/** The git working tree holding `dir`, or null: a run folder never sits in a repo. */
function gitTree(dir) {
  let d = realpathSync(dir);
  for (;;) {
    try {
      lstatSync(join(d, ".git"));
      return d;
    } catch {
      // not here
    }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function main(argv) {
  const [root, flag, into] = argv;
  const usage = "usage: node security-scope.mjs <repo root> [--text | --into <run folder>]\n";
  if (!root || (flag !== undefined && flag !== "--text" && flag !== "--into") || (flag === "--into" ? argv.length !== 3 : argv.length > 2)) {
    process.stderr.write(usage);
    return 3;
  }
  if (flag === "--into" && !(existsSync(into) && lstatSync(into).isDirectory())) {
    process.stderr.write(`security-scope: no run folder at ${into}; make it with security-store.mjs new-run\n`);
    return 3;
  }
  if (flag === "--into" && gitTree(into)) {
    process.stderr.write(`security-scope: ${into} is inside a git working tree; findings never go into a repo. Nothing written.\n`);
    return 1;
  }
  const mapDir = join(root, ".logbook", "map");
  if (!existsSync(join(mapDir, "nodes"))) {
    process.stderr.write(
      `security-scope: ${root} has no architecture map (.logbook/map/nodes). The audit takes its entry points from the map; ` +
        `run /logbook:map init to draw one, then start the audit again.\n`,
    );
    return 1;
  }
  let scope;
  try {
    scope = scopeFromMap(mapDir);
  } catch (e) {
    process.stderr.write(`security-scope: cannot read the map: ${e.message}\n`);
    return 3;
  }
  if (flag === "--into") {
    const work = join(realpathSync(into), "work");
    mkdirSync(work, { recursive: true, mode: 0o700 });
    chmodSync(work, 0o700);
    const file = join(work, "scope.json");
    writeWhole(file, JSON.stringify({ root: realpathSync(root), ...scope }, null, 2) + "\n");
    process.stdout.write(`${file}\n`);
    return 0;
  }
  process.stdout.write((flag === "--text" ? asText(scope) : JSON.stringify(scope, null, 2)) + "\n");
  return 0;
}

// Run only as a command (also through a symlink); the tests import scopeFromMap.
const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === self) process.exitCode = main(process.argv.slice(2));
