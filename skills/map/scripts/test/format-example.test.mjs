// The complete example in references/format.md must pass the check: the
// skill teaches from it, so it may never drift from the rules.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMap, checkStitch, exitCodeFor, RISK_KINDS } from "../map-rules.mjs";

const FORMAT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "references", "format.md");

// The documented key order (format.md, "Key order"); an absent optional key is skipped.
const ORDER = {
  manifest: ["version", "title", "repo", "bands", "features", "ignore"],
  node: ["id", "title", "kind", "band", "parent", "feature", "contract", "shared", "repo", "order", "summary", "description", "paths", "uses", "risks"],
  edge: ["to", "how", "at", "contract", "note"],
  risk: ["id", "level", "kind", "note"],
  flow: ["id", "title", "actor", "steps"],
  step: ["meanwhile", "from", "to", "label", "carries"],
};

test("the complete example in format.md is clean, with full coverage", () => {
  const md = readFileSync(FORMAT, "utf8");
  const example = md.slice(md.indexOf("## A complete example"));
  assert.ok(example.length > 0, "format.md has no complete example");

  // The file tree is the first fenced block without a language.
  const tree = example.match(/```\n([\s\S]*?)```/)[1].trim().split("\n");
  // Each map file is a "### `path`" heading followed by a json block.
  const blocks = [...example.matchAll(/### `([^`]+)`\n\n```json\n([\s\S]*?)```/g)].map(([, path, text]) => ({ path, text }));

  const manifest = blocks.find((b) => b.path === "map.json");
  const nodes = blocks.filter((b) => b.path.startsWith("nodes/")).map((b) => ({ name: b.path.slice(6), text: b.text }));
  const flows = blocks.filter((b) => b.path.startsWith("flows/")).map((b) => ({ name: b.path.slice(6), text: b.text }));
  assert.ok(manifest && nodes.length > 0 && flows.length >= 3);

  const files = [...tree, ...blocks.map((b) => `.logbook/map/${b.path}`)];
  const result = checkMap({ files, manifest: manifest.text, nodes, flows });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.drift, []);
  assert.deepEqual(result.info, []);
  assert.equal(result.coverage.percent, 100);
  assert.equal(exitCodeFor(result), 0);
  // every map file in the example is in the on-disk layout the format requires
  for (const b of blocks) {
    assert.equal(b.text, JSON.stringify(JSON.parse(b.text), null, 2) + "\n", `${b.path} is not in JSON.stringify(value, null, 2) layout`);
  }
  // keys follow the documented order (an absent optional key is skipped)
  const inOrder = (obj, order, where) => {
    const keys = Object.keys(obj);
    assert.deepEqual(keys, order.filter((k) => keys.includes(k)), `${where}: keys out of order`);
    assert.deepEqual(keys.filter((k) => !order.includes(k)), [], `${where}: undocumented key`);
  };
  inOrder(JSON.parse(manifest.text), ORDER.manifest, "map.json");
  for (const n of nodes) {
    const v = JSON.parse(n.text);
    inOrder(v, ORDER.node, n.name);
    v.uses.forEach((u, i) => inOrder(u, ORDER.edge, `${n.name} uses[${i}]`));
    v.risks.forEach((r, i) => inOrder(r, ORDER.risk, `${n.name} risks[${i}]`));
  }
  for (const f of flows) {
    const v = JSON.parse(f.text);
    inOrder(v, ORDER.flow, f.name);
    v.steps.forEach((s, i) => inOrder(s, ORDER.step, `${f.name} steps[${i}]`));
  }
  // the example shows every optional key at least once
  const all = blocks.map((b) => b.text).join("\n");
  for (const k of ['"features"', '"feature"', '"contract"', '"shared"', '"id": "', '"reads-writes"', '"note"', '"carries"']) assert.ok(all.includes(k), `example never shows ${k}`);
  // every risk in the example says what it is about, and between them they show every kind
  const risks = nodes.flatMap((n) => JSON.parse(n.text).risks);
  assert.deepEqual(risks.filter((r) => !("kind" in r)).map((r) => r.id), [], "a risk in the example has no kind");
  assert.deepEqual([...new Set(risks.map((r) => r.kind))].sort(), [...RISK_KINDS].sort(), "the example does not show every risk kind");
  // an area on every top-level node
  assert.deepEqual(result.areas, { topLevel: result.areas.topLevel, missing: 0 });
  // the prose quotes this number
  assert.match(md, new RegExp(`coverage 100% \\(${result.coverage.claimed} of ${result.coverage.total} files\\)`));
});

// Map files in a section of format.md: "### `path`" or "#### `path`" headings
// followed by a json block.
function blocksIn(text) {
  return [...text.matchAll(/####? `([^`]+)`\n\n```json\n([\s\S]*?)```/g)].map(([, path, text]) => ({ path, text }));
}

test("the several-repos snippet in format.md fits the example, and stitches against the other repo", () => {
  const md = readFileSync(FORMAT, "utf8");
  const start = md.indexOf("## Several repos");
  assert.ok(start > 0, "format.md has no Several repos section");
  const snippet = blocksIn(md.slice(start, md.indexOf("\n## ", start + 1)));
  assert.ok(snippet.length >= 2);
  for (const b of snippet) {
    assert.equal(b.text, JSON.stringify(JSON.parse(b.text), null, 2) + "\n", `${b.path} layout`);
    const v = JSON.parse(b.text);
    const keys = Object.keys(v);
    assert.deepEqual(keys, ORDER.node.filter((k) => keys.includes(k)), `${b.path} key order`);
    for (const u of v.uses) assert.deepEqual(Object.keys(u), ORDER.edge.filter((k) => k in u), `${b.path} edge key order`);
  }

  // The complete example with the snippet's files swapped in is still clean.
  const example = md.slice(md.indexOf("## A complete example"));
  const tree = example.match(/```\n([\s\S]*?)```/)[1].trim().split("\n");
  const files = new Map(blocksIn(example).map((b) => [b.path, b.text]));
  for (const b of snippet) files.set(b.path, b.text);
  const nodes = [...files].filter(([p]) => p.startsWith("nodes/")).map(([p, text]) => ({ name: p.slice(6), text }));
  const flows = [...files].filter(([p]) => p.startsWith("flows/")).map(([p, text]) => ({ name: p.slice(6), text }));
  const input = { files: [...tree, ...[...files.keys()].map((p) => `.logbook/map/${p}`)], manifest: files.get("map.json"), nodes, flows };
  const result = checkMap(input);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.drift, []);
  assert.deepEqual(result.info, []);

  // Stitched against a map of the other repo that has the node `at` names.
  const service = snippet.map((b) => JSON.parse(b.text)).find((n) => n.repo);
  const landings = snippet.flatMap((b) => JSON.parse(b.text).uses).filter((u) => u.at);
  assert.ok(service && landings.length >= 2 && landings.every((u) => u.to === service.id), "the snippet shows a service with repo and several landings on it");
  const other = (ids) => ({
    label: "../other",
    manifest: JSON.stringify({ version: 1, title: "other", repo: service.repo, bands: [], ignore: [] }),
    nodes: ids.map((id) => ({ name: `${id}.json`, text: "{}" })),
  });
  assert.deepEqual(checkStitch(input, [other(landings.map((u) => u.at))]), { errors: [], drift: [], info: [] });
  assert.deepEqual(checkStitch(input, [other(landings.slice(1).map((u) => u.at))]).drift.map((d) => d.code), ["unknown-remote-node"]);
});
