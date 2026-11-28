// The complete example in references/format.md must pass the check: the
// skill teaches from it, so it may never drift from the rules.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMap, exitCodeFor } from "../map-rules.mjs";

const FORMAT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "references", "format.md");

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
  // the prose quotes this number
  assert.match(md, new RegExp(`coverage 100% \\(${result.coverage.claimed} of ${result.coverage.total} files\\)`));
});
