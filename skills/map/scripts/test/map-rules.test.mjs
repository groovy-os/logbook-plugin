// Reference cases for the map check's rules. These run against the pure rule
// functions only (no git, no disk), so a reimplementation in another language
// can port them case for case.
//
//   node --test 'skills/map/scripts/test/*.test.mjs'

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkMap, checkStitch, mergeFindings, matchGlob, globProblem, exitCodeFor, selectMapFiles, RISK_KINDS } from "../map-rules.mjs";
import { baseMap, toInput, node, featuredMap, remoteMap, tag } from "./fixtures.mjs";

const run = (map) => checkMap(toInput(map));
const codes = (list) => list.map((e) => e.code);
const find = (list, code) => list.filter((e) => e.code === code);

describe("the base fixture", () => {
  test("is clean: no errors, no drift, full coverage, exit 0", () => {
    const r = run(baseMap());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.drift, []);
    assert.deepEqual(r.info, []);
    assert.deepEqual(r.coverage, { claimed: 8, total: 8, percent: 100 });
    assert.equal(exitCodeFor(r), 0);
  });
});

describe("glob semantics", () => {
  const cases = [
    // [pattern, path, expected]
    // literal
    ["lib/items.ts", "lib/items.ts", true],
    ["lib/items.ts", "lib/items.tsx", false],
    ["lib/items.ts", "src/lib/items.ts", false],
    // * stays within one segment
    ["lib/*.ts", "lib/items.ts", true],
    ["lib/*.ts", "lib/db/schema.ts", false],
    ["lib/*", "lib/items.ts", true],
    ["lib/*", "lib/db/schema.ts", false],
    ["*.json", "package.json", true],
    ["*.json", "a/package.json", false],
    ["lib/*.ts", "lib/.ts", true], // * may match nothing
    ["lib/*", "lib/.env", true], // no special case for dotfiles
    ["lib/i*s.ts", "lib/items.ts", true],
    ["lib/i*s.ts", "lib/item.ts", false],
    ["*/route.ts", "api/route.ts", true],
    ["*/route.ts", "app/api/route.ts", false],
    // ** crosses any number of segments, including none
    ["lib/**", "lib/items.ts", true],
    ["lib/**", "lib/db/schema.ts", true],
    ["lib/**", "lib", true], // zero segments: a file named exactly "lib"
    ["lib/**", "libx/items.ts", false],
    ["**/*.md", "README.md", true],
    ["**/*.md", "docs/a/b.md", true],
    ["**/*.md", "docs/a/b.mdx", false],
    ["app/**/route.ts", "app/route.ts", true],
    ["app/**/route.ts", "app/api/route.ts", true],
    ["app/**/route.ts", "app/api/mcp/route.ts", true],
    ["app/**/route.ts", "app/api/mcp/route.tsx", false],
    ["**", "anything/at/all.txt", true],
    ["a/**/b/**/c", "a/b/c", true],
    ["a/**/b/**/c", "a/x/b/y/z/c", true],
    ["a/**/b/**/c", "a/x/y/c", false],
    // ** only means "any segments" as a whole segment; inside one it is just *
    ["lib/**.ts", "lib/items.ts", true],
    ["lib/**.ts", "lib/db/schema.ts", false],
    // trailing / means everything under that directory (at least one segment)
    ["app/settings/", "app/settings/page.tsx", true],
    ["app/settings/", "app/settings/team/page.tsx", true],
    ["app/settings/", "app/settings", false],
    ["app/settings/", "app/settings.tsx", false],
    ["app/*/", "app/settings/page.tsx", true],
    ["app/*/", "app/page.tsx", false],
    ["**/fixtures/", "test/fixtures/a.json", true],
    ["**/fixtures/", "fixtures/a.json", true],
    // no other syntax: these characters are literal
    ["lib/?.ts", "lib/a.ts", false],
    ["lib/?.ts", "lib/?.ts", true],
    ["lib/[ab].ts", "lib/a.ts", false],
    ["lib/[ab].ts", "lib/[ab].ts", true],
    ["lib/{a,b}.ts", "lib/a.ts", false],
    ["lib/{a,b}.ts", "lib/{a,b}.ts", true],
    ["lib/!x.ts", "lib/!x.ts", true],
    // case-sensitive
    ["lib/Items.ts", "lib/items.ts", false],
  ];
  for (const [pattern, path, expected] of cases) {
    test(`${JSON.stringify(pattern)} ${expected ? "matches" : "does not match"} ${JSON.stringify(path)}`, () => {
      assert.equal(matchGlob(pattern, path), expected);
    });
  }

  test("pathological patterns stay fast", () => {
    const pattern = "**/".repeat(20) + "*a*a*a*a*a*b";
    const path = "x/".repeat(30) + "a".repeat(40);
    const start = Date.now();
    assert.equal(matchGlob(pattern, path), false);
    assert.ok(Date.now() - start < 500);
  });

  test("malformed patterns are named", () => {
    assert.equal(globProblem("lib/items.ts"), null);
    assert.equal(globProblem("lib/"), null);
    assert.equal(globProblem("**"), null);
    for (const bad of ["", "/lib/items.ts", "lib//items.ts", "./lib", "lib/../x", "lib/./x", "/"]) {
      assert.equal(typeof globProblem(bad), "string", `expected a problem for ${JSON.stringify(bad)}`);
    }
  });
});

describe("errors", () => {
  test("no manifest", () => {
    const m = baseMap();
    m.manifest = null;
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["missing-manifest"]);
    assert.equal(exitCodeFor(r), 1);
  });

  test("no map at all: one error, no drift, no coverage", () => {
    const r = checkMap({ files: ["a.ts", "b.ts"], manifest: null, nodes: [], flows: [] });
    assert.deepEqual(codes(r.errors), ["missing-manifest"]);
    assert.deepEqual(r.drift, []);
    assert.equal(r.coverage, null);
    assert.equal(exitCodeFor(r), 1);
  });

  test("invalid JSON in the manifest", () => {
    const m = baseMap();
    m.manifest = '{ "version": 1,';
    const r = run(m);
    const e = find(r.errors, "invalid-json");
    assert.equal(e.length, 1);
    assert.equal(e[0].file, "map.json");
    // band checks are skipped rather than reporting every node's band as unknown
    assert.deepEqual(find(r.errors, "unknown-band"), []);
  });

  test("invalid JSON in a node: reported once, no cascade from references to it", () => {
    const m = baseMap();
    m.nodes["items-module"] = '{ "id": "items-module", ';
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["invalid-json"]);
    assert.equal(r.errors[0].file, "nodes/items-module.json");
    // items-api uses items-module and the flow walks through it: no unknown-node
    assert.deepEqual(find(r.errors, "unknown-node"), []);
    assert.equal(exitCodeFor(r), 1);
  });

  test("invalid JSON in a flow", () => {
    const m = baseMap();
    m.flows["add-item"] = "not json";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["invalid-json"]);
    assert.equal(r.errors[0].file, "flows/add-item.json");
  });

  test("a file that is JSON but not an object", () => {
    const m = baseMap();
    m.nodes.stripe = "[1, 2]";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["invalid-value"]);
    assert.equal(r.errors[0].file, "nodes/stripe.json");
  });

  test("missing required keys: manifest, node, edge, risk, flow, step", () => {
    const m = baseMap();
    delete m.manifest.ignore;
    delete m.nodes["items-api"].summary;
    delete m.nodes["items-api"].parent; // parent must be present, even when null
    delete m.nodes["items-module"].uses[1].how;
    delete m.nodes["items-api"].risks[0].note;
    delete m.flows["add-item"].actor;
    delete m.flows["add-item"].steps[2].label;
    const r = run(m);
    const missing = find(r.errors, "missing-key").map((e) => `${e.file} ${e.key}`).sort();
    assert.deepEqual(missing, [
      "flows/add-item.json actor",
      "flows/add-item.json steps[2].label",
      "map.json ignore",
      "nodes/items-api.json parent",
      "nodes/items-api.json risks[0].note",
      "nodes/items-api.json summary",
      "nodes/items-module.json uses[1].how",
    ]);
  });

  test("optional keys may be left out: uses[].note and steps[].carries", () => {
    const m = baseMap();
    delete m.nodes["items-module"].uses[0].note;
    delete m.flows["add-item"].steps[1].carries;
    assert.deepEqual(run(m).errors, []);
  });

  test("id not equal to the file name", () => {
    const m = baseMap();
    m.nodes.stripe.id = "stripe-payments";
    m.flows["add-item"].id = "create-item";
    const r = run(m);
    const e = find(r.errors, "id-mismatch").map((x) => x.file).sort();
    assert.deepEqual(e, ["flows/add-item.json", "nodes/stripe.json"]);
  });

  test("duplicate node id", () => {
    const m = baseMap();
    // a second file claiming the id "stripe"
    m.nodes["stripe-copy"] = { ...m.nodes.stripe };
    const r = run(m);
    const dup = find(r.errors, "duplicate-id");
    assert.equal(dup.length, 1);
    assert.equal(dup[0].file, "nodes/stripe-copy.json");
    assert.equal(dup[0].id, "stripe");
    // and it is also an id/file-name mismatch
    assert.equal(find(r.errors, "id-mismatch").length, 1);
  });

  test("duplicate band id", () => {
    const m = baseMap();
    m.manifest.bands.push({ id: "data", title: "Data again" });
    const r = run(m);
    const dup = find(r.errors, "duplicate-id");
    assert.equal(dup.length, 1);
    assert.equal(dup[0].file, "map.json");
  });

  test("unknown band", () => {
    const m = baseMap();
    m.nodes["items-module"].band = "dmain";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["unknown-band"]);
    assert.equal(r.errors[0].file, "nodes/items-module.json");
  });

  test("parent, uses.to and flow steps naming a node that does not exist", () => {
    const m = baseMap();
    m.nodes["items-table"].parent = "db";
    m.nodes["items-api"].uses.push({ to: "queue", how: "emits" });
    m.flows["add-item"].steps.push({ from: "items-table", to: "audit-log", label: "record" });
    m.flows["add-item"].steps.push({ from: "ghost", to: "board-ui", label: "x" });
    const r = run(m);
    const e = find(r.errors, "unknown-node").map((x) => `${x.file} ${x.key} ${x.id}`).sort();
    assert.deepEqual(e, [
      "flows/add-item.json steps[4].to audit-log",
      "flows/add-item.json steps[5].from ghost",
      "nodes/items-api.json uses[1].to queue",
      "nodes/items-table.json parent db",
    ]);
    // a step with an unknown end is an error, not also drift
    assert.deepEqual(find(r.drift, "unmatched-step"), []);
  });

  test("nesting deeper than one level", () => {
    const m = baseMap();
    m.nodes["items-row"] = node("items-row", { band: "data", parent: "items-table" });
    const r = run(m);
    const e = find(r.errors, "nesting-depth");
    assert.equal(e.length, 1);
    assert.equal(e[0].file, "nodes/items-row.json");
  });

  test("a child in a different band from its parent", () => {
    const m = baseMap();
    m.nodes["items-table"].band = "domain"; // its parent, database, is in data
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["band-mismatch"]);
    assert.deepEqual(
      { file: r.errors[0].file, key: r.errors[0].key, band: r.errors[0].band, parent: r.errors[0].parent },
      { file: "nodes/items-table.json", key: "band", band: "domain", parent: "database" },
    );
    assert.equal(exitCodeFor(r), 1);
  });

  test("a child of a parent in an unknown band is not also a band mismatch when the bands agree", () => {
    const m = baseMap();
    m.nodes.database.band = "storage";
    m.nodes["items-table"].band = "storage";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["unknown-band", "unknown-band"]);
  });

  test("a node that is its own parent, and a parent cycle", () => {
    const m = baseMap();
    m.nodes.stripe.parent = "stripe";
    m.nodes.a = node("a", { parent: "b" });
    m.nodes.b = node("b", { parent: "a" });
    const r = run(m);
    const e = find(r.errors, "nesting-depth").map((x) => x.file).sort();
    assert.deepEqual(e, ["nodes/a.json", "nodes/b.json", "nodes/stripe.json"]);
  });

  test("size limit: more than 12 top-level nodes in one band", () => {
    const m = baseMap();
    for (let i = 1; i <= 12; i++) m.nodes[`mod-${i}`] = node(`mod-${i}`, { order: i * 10 });
    // domain now has items-module + 12 = 13
    const r = run(m);
    const e = find(r.errors, "size-limit");
    assert.equal(e.length, 1);
    assert.equal(e[0].band, "domain");
  });

  test("size limit: exactly 12 top-level nodes in a band is fine", () => {
    const m = baseMap();
    for (let i = 1; i <= 11; i++) m.nodes[`mod-${i}`] = node(`mod-${i}`);
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
  });

  // Seven bands (the most a map may have) give room for 84 top-level nodes at
  // 12 per band, so the overall limits can be tested on their own.
  const BANDS = ["client", "routes", "domain", "data", "external", "extra-1", "extra-2"];
  function widen(m) {
    m.manifest.bands.push({ id: "extra-1", title: "Extra 1" }, { id: "extra-2", title: "Extra 2" });
    return m;
  }
  // Add `count` top-level nodes of `kind`, each in the first band that still
  // has room under the per-band limit.
  function addTopLevel(m, count, kind, prefix) {
    const perBand = (band) => Object.values(m.nodes).filter((n) => n.parent === null && n.band === band).length;
    for (let i = 0; i < count; i++) {
      const band = BANDS.find((b) => perBand(b) < 12);
      m.nodes[`${prefix}-${i}`] = node(`${prefix}-${i}`, { kind, band });
    }
  }

  test("size limit: more than 60 top-level nodes overall", () => {
    const m = widen(baseMap());
    // base has 4 counted top-level nodes (stripe is a service and does not count)
    addTopLevel(m, 56, "module", "mod");
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
    addTopLevel(m, 1, "module", "one-more");
    const e = find(run(m).errors, "size-limit");
    assert.equal(e.length, 1, JSON.stringify(e));
    assert.equal(e[0].file, "map.json");
    assert.match(e[0].message, /61 top-level nodes other than library and service; at most 60/);
  });

  test("size limit: library and service nodes do not count toward the 60", () => {
    const m = widen(baseMap());
    // base: 4 counted, 1 service. 60 counted plus 20 library/service.
    addTopLevel(m, 56, "module", "mod");
    addTopLevel(m, 10, "library", "lib");
    addTopLevel(m, 9, "service", "svc");
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
  });

  test("size limit: data nodes count toward the 60", () => {
    const m = widen(baseMap());
    addTopLevel(m, 57, "data", "d");
    assert.equal(find(run(m).errors, "size-limit").length, 1);
  });

  test("size limit: more than 20 top-level library and service nodes together", () => {
    const m = baseMap();
    // base has 1 service; 10 libraries and 10 services make 21
    addTopLevel(m, 10, "library", "lib");
    addTopLevel(m, 10, "service", "svc");
    const r = run(m);
    const e = find(r.errors, "size-limit");
    assert.equal(e.length, 1, JSON.stringify(e));
    assert.equal(e[0].file, "map.json");
    assert.match(e[0].message, /21 top-level library and service nodes/);
  });

  test("size limit: library and service children count toward neither overall limit", () => {
    const m = baseMap();
    m.nodes.sdks = node("sdks", { kind: "library", band: "external" });
    for (let i = 1; i <= 12; i++) m.nodes[`sdk-${i}`] = node(`sdk-${i}`, { kind: "library", band: "external", parent: "sdks" });
    addTopLevel(m, 18, "service", "svc"); // 1 + 1 + 18 = 20 top-level library/service
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
  });

  test("size limit: an unknown kind counts toward the 60", () => {
    const m = widen(baseMap());
    addTopLevel(m, 56, "worker", "w"); // 4 + 56 = 60: fine
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
    addTopLevel(m, 1, "worker", "extra");
    assert.equal(find(run(m).errors, "size-limit").length, 1);
  });

  test("size limit: library and service nodes still count toward their band's 12", () => {
    const m = baseMap();
    // external has stripe; 12 more libraries there makes 13
    for (let i = 1; i <= 12; i++) m.nodes[`lib-${i}`] = node(`lib-${i}`, { kind: "library", band: "external" });
    const e = find(run(m).errors, "size-limit");
    assert.equal(e.length, 1, JSON.stringify(e));
    assert.equal(e[0].band, "external");
  });

  test("size limit: children do not count toward the top-level limits", () => {
    const m = baseMap();
    // data already has 1 top-level node (database) and 1 child; 11 more children makes 12
    for (let i = 1; i <= 11; i++) m.nodes[`t-${i}`] = node(`t-${i}`, { band: "data", parent: "database", kind: "table" });
    assert.deepEqual(find(run(m).errors, "size-limit"), []);
  });

  test("size limit: more than 12 children under one parent", () => {
    const m = baseMap();
    for (let i = 1; i <= 12; i++) m.nodes[`t-${i}`] = node(`t-${i}`, { band: "data", parent: "database", kind: "table" });
    // database now has items-table + 12 = 13 children
    const r = run(m);
    const e = find(r.errors, "size-limit");
    assert.equal(e.length, 1);
    assert.equal(e[0].parent, "database");
  });

  test("size limit: 3 to 7 bands", () => {
    const few = baseMap();
    few.manifest.bands = few.manifest.bands.slice(0, 2);
    // nodes in removed bands also become unknown-band errors; only the band count is under test
    assert.equal(find(run(few).errors, "size-limit").length, 1);

    const many = baseMap();
    for (const id of ["a", "b", "c"]) many.manifest.bands.push({ id, title: id });
    assert.equal(find(run(many).errors, "size-limit").length, 1);
  });

  test("unsupported version", () => {
    const m = baseMap();
    m.manifest.version = 2;
    assert.deepEqual(codes(run(m).errors), ["unsupported-version"]);
  });

  test("invalid values", () => {
    const m = baseMap();
    m.nodes["board-ui"].order = "10";
    m.nodes["items-api"].uses[0].how = "invokes";
    m.nodes["items-api"].risks[0].level = "critical";
    m.nodes["items-module"].summary = "x".repeat(81);
    m.nodes.database.paths = ["lib/db/", "/drizzle/**"];
    m.nodes.stripe.paths = "none";
    m.manifest.ignore = ["docs/**", ""];
    m.flows["add-item"].steps = [];
    const r = run(m);
    const e = find(r.errors, "invalid-value").map((x) => `${x.file} ${x.key}`).sort();
    assert.deepEqual(e, [
      "flows/add-item.json steps",
      "map.json ignore[1]",
      "nodes/board-ui.json order",
      "nodes/database.json paths[1]",
      "nodes/items-api.json risks[0].level",
      "nodes/items-api.json uses[0].how",
      "nodes/items-module.json summary",
      "nodes/stripe.json paths",
    ]);
  });

  test("summary length counts characters (code points), not bytes", () => {
    const m = baseMap();
    m.nodes.stripe.summary = "é".repeat(80);
    assert.deepEqual(run(m).errors, []);
    m.nodes.stripe.summary = "😀".repeat(80); // 80 code points, 160 UTF-16 units
    assert.deepEqual(run(m).errors, []);
    m.nodes.stripe.summary = "😀".repeat(81);
    assert.deepEqual(codes(run(m).errors), ["invalid-value"]);
  });

  test("ids must be lowercase kebab-case", () => {
    const m = baseMap();
    m.nodes["Items_API"] = node("Items_API");
    const r = run(m);
    const e = find(r.errors, "invalid-value");
    assert.equal(e.length, 1);
    assert.equal(e[0].key, "id");
  });

  test("an error makes the exit code 1 even when there is drift", () => {
    const m = baseMap();
    m.nodes.stripe.band = "nowhere";
    m.files.push("lib/new.ts");
    const r = run(m);
    assert.ok(r.drift.length > 0);
    assert.equal(exitCodeFor(r), 1);
  });
});

describe("features, contracts and reads-writes", () => {
  const featured = featuredMap;

  test("a map using features, contract and reads-writes is clean", () => {
    const r = run(featured());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.drift, []);
    assert.deepEqual(r.info, []);
    assert.equal(exitCodeFor(r), 0);
  });

  test("feature, contract and the manifest's features list are all optional", () => {
    // the base fixture has none of them and is clean (see "the base fixture")
    const m = featured();
    delete m.manifest.features;
    for (const n of Object.values(m.nodes)) {
      delete n.feature;
      delete n.contract;
    }
    assert.deepEqual(run(m).errors, []);
  });

  test("contract: false is allowed", () => {
    const m = featured();
    m.nodes.stripe.contract = false;
    assert.deepEqual(run(m).errors, []);
  });

  test("a node naming a feature that is not in the manifest", () => {
    const m = featured();
    m.nodes["items-table"].feature = "inventory";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["unknown-feature"]);
    assert.deepEqual(
      { file: r.errors[0].file, key: r.errors[0].key, feature: r.errors[0].feature },
      { file: "nodes/items-table.json", key: "feature", feature: "inventory" },
    );
  });

  test("a node naming a feature when the manifest lists none", () => {
    const m = featured();
    delete m.manifest.features;
    const r = run(m);
    assert.deepEqual(
      find(r.errors, "unknown-feature").map((e) => e.file).sort(),
      ["nodes/board-ui.json", "nodes/database.json", "nodes/items-api.json", "nodes/items-module.json", "nodes/stripe.json"],
    );
    assert.equal(r.errors.length, 5);
  });

  test("a broken manifest does not turn every feature into an unknown-feature error", () => {
    const m = featured();
    m.manifest = '{ "version": 1,';
    const r = run(m);
    assert.deepEqual(find(r.errors, "unknown-feature"), []);
  });

  test("a malformed features list does not cascade into unknown-feature errors", () => {
    const m = featured();
    m.manifest.features = "items";
    const r = run(m);
    assert.deepEqual(codes(r.errors), ["invalid-value"]);
    assert.equal(r.errors[0].key, "features");
  });

  test("feature ids are unique", () => {
    const m = featured();
    m.manifest.features.push({ id: "items", title: "Items again" });
    const r = run(m);
    const dup = find(r.errors, "duplicate-id");
    assert.equal(dup.length, 1);
    assert.deepEqual({ file: dup[0].file, key: dup[0].key }, { file: "map.json", key: "features[3].id" });
  });

  test("feature entries need a kebab-case id and a title", () => {
    const m = featured();
    m.manifest.features.push({ id: "Big Thing", title: "Big thing" });
    m.manifest.features.push({ id: "untitled" });
    m.manifest.features.push("payments");
    const r = run(m);
    assert.deepEqual(
      r.errors.map((e) => `${e.code} ${e.key}`).sort(),
      ["invalid-value features[3].id", "invalid-value features[5]", "missing-key features[4].title"],
    );
  });

  test("a node's feature must be a kebab-case id, and contract a boolean", () => {
    const m = featured();
    m.nodes["board-ui"].feature = "Items";
    m.nodes["items-module"].feature = null;
    m.nodes["items-api"].contract = "yes";
    const r = run(m);
    assert.deepEqual(
      r.errors.map((e) => `${e.code} ${e.file} ${e.key}`).sort(),
      [
        "invalid-value nodes/board-ui.json feature",
        "invalid-value nodes/items-api.json contract",
        "invalid-value nodes/items-module.json feature",
      ],
    );
  });

  test("reads-writes is a valid how, and a flow step matches it in either direction", () => {
    const m = featured();
    m.flows["add-item"].steps.push({ from: "items-table", to: "items-module", label: "return the new id" });
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.drift, []);
  });

  test("a child may name a feature its parent does not", () => {
    const m = featured();
    m.nodes["items-table"].feature = "items";
    assert.deepEqual(run(m).errors, []);
  });
});

// The featured map plus a second repo: a `brain` service node naming its repo,
// and an edge to it that says where in the brain's map the call lands.
function twoRepoMap() {
  const m = featuredMap();
  const { version, title, ...rest } = m.manifest;
  m.manifest = { version, title, repo: "acme/demo", ...rest };
  m.nodes.brain = node("brain", { kind: "service", band: "external", order: 20 });
  tag(m, "brain", { feature: "items", repo: "acme/brain" });
  m.nodes["items-module"].uses.push({ to: "brain", how: "calls", at: "chat-api", note: "suggest a category" });
  return m;
}

describe("repo, at and shared", () => {
  test("a map naming its repo, a service repo, an at and a shared hub is clean", () => {
    const m = twoRepoMap();
    tag(m, "database", { shared: true });
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.drift, []);
    assert.deepEqual(r.info, []);
  });

  test("inside one repo, an at is checked for form only (the other map is not loaded)", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "no-such-node-anywhere";
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.drift, []);
  });

  test("repo must be owner/name, in the manifest and on a node", () => {
    for (const bad of ["demo", "acme/demo/x", "/demo", "acme/", "", "acme demo/x", 7]) {
      const m = twoRepoMap();
      m.manifest.repo = bad;
      m.nodes.brain.repo = bad;
      const r = run(m);
      assert.deepEqual(r.errors.map((e) => `${e.code} ${e.file} ${e.key}`).sort(), ["invalid-value map.json repo", "invalid-value nodes/brain.json repo"], JSON.stringify(bad));
    }
    for (const good of ["acme/demo", "Acme-Co/my_repo.v2", "a/b"]) {
      const m = twoRepoMap();
      m.manifest.repo = good;
      assert.deepEqual(run(m).errors, [], good);
    }
  });

  test("repo on a node that is not a service is misplaced", () => {
    const m = twoRepoMap();
    tag(m, "items-module", { repo: "acme/items" });
    const r = run(m);
    assert.deepEqual(r.errors.map((e) => `${e.code} ${e.file} ${e.key}`), ["misplaced-key nodes/items-module.json repo"]);
  });

  test("at is allowed only on an edge to a service node that has a repo", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[1].at = "charges"; // to stripe: a service with no repo
    m.nodes["items-api"].uses[0].at = "validate"; // to items-module: not a service
    const r = run(m);
    assert.deepEqual(
      r.errors.map((e) => `${e.code} ${e.file} ${e.key}`).sort(),
      ["misplaced-key nodes/items-api.json uses[0].at", "misplaced-key nodes/items-module.json uses[1].at"],
    );
  });

  test("at must be a kebab-case id", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "Chat API";
    assert.deepEqual(run(m).errors.map((e) => `${e.code} ${e.key}`), ["invalid-value uses[2].at"]);
  });

  test("an at on an edge to a node that does not exist is only the unknown-node error", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].to = "ghost";
    assert.deepEqual(codes(run(m).errors), ["unknown-node"]);
  });

  test("shared must be true or false", () => {
    const m = twoRepoMap();
    tag(m, "database", { shared: false });
    assert.deepEqual(run(m).errors, []);
    m.nodes.database.shared = "yes";
    assert.deepEqual(run(m).errors.map((e) => `${e.code} ${e.key}`), ["invalid-value shared"]);
  });
});

describe("areas (no-area)", () => {
  test("with a features list, a top-level node with no feature is info", () => {
    const m = featuredMap();
    delete m.nodes.stripe.feature;
    delete m.nodes.database.feature;
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(find(r.info, "no-area").map((i) => `${i.file} ${i.node}`), ["nodes/database.json database", "nodes/stripe.json stripe"]);
    assert.equal(exitCodeFor(r), 0);
  });

  test("a child with no feature inherits its parent's area and is not reported", () => {
    const r = run(featuredMap()); // items-table, a child of database, has no feature
    assert.deepEqual(find(r.info, "no-area"), []);
  });

  test("a child under a parent with no area is not reported; the parent is", () => {
    const m = featuredMap();
    delete m.nodes.database.feature;
    assert.deepEqual(find(run(m).info, "no-area").map((i) => i.node), ["database"]);
  });

  test("without a features list, nothing is reported", () => {
    assert.deepEqual(find(run(baseMap()).info, "no-area"), []);
  });

  test("a malformed features list reports no no-area", () => {
    const m = featuredMap();
    m.manifest.features = "items";
    assert.deepEqual(find(run(m).info, "no-area"), []);
  });
});

describe("flow jumps and meanwhile", () => {
  test("a flow that always continues, or returns to a node it already passed, has no jump", () => {
    const m = baseMap();
    // items-module -> items-table, then back at items-module calling stripe
    m.flows["add-item"].steps.push({ from: "items-module", to: "stripe", label: "charge" });
    assert.deepEqual(run(m).info, []);
  });

  test("a step starting at a node the flow has not reached is a flow-jump (info, not drift)", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: "stripe", to: "items-module", label: "payment confirmed" });
    const r = run(m);
    assert.deepEqual(r.drift, []);
    const j = find(r.info, "flow-jump");
    assert.equal(j.length, 1);
    assert.deepEqual({ file: j[0].file, flow: j[0].flow, step: j[0].step, from: j[0].from }, { file: "flows/add-item.json", flow: "add-item", step: 4, from: "stripe" });
    assert.equal(exitCodeFor(r), 0);
  });

  test("the actor stepping in again after the first step is a jump", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: null, to: "items-api", label: "a second request" });
    assert.deepEqual(find(run(m).info, "flow-jump").map((j) => j.step), [4]);
  });

  test("meanwhile: true marks a deliberate jump, which is then not reported", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ meanwhile: true, from: "stripe", to: "items-module", label: "payment confirmed" });
    m.flows["add-item"].steps.push({ meanwhile: true, from: null, to: "items-api", label: "a second request" });
    assert.deepEqual(run(m).info, []);
  });

  test("meanwhile must be true or false; false behaves as absent", () => {
    const m = baseMap();
    m.flows["add-item"].steps[1].meanwhile = false;
    assert.deepEqual(run(m).errors, []);
    m.flows["add-item"].steps[1].meanwhile = "yes";
    assert.deepEqual(run(m).errors.map((e) => `${e.code} ${e.key}`), ["invalid-value steps[1].meanwhile"]);
  });

  test("a step with an unknown end is not also a jump", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: "ghost", to: "board-ui", label: "x" });
    assert.deepEqual(find(run(m).info, "flow-jump"), []);
  });
});

describe("stitched check (checkStitch)", () => {
  const stitch = (m, others) => checkStitch(toInput(m), others);

  test("an at naming a node in the loaded map is fine", () => {
    assert.deepEqual(stitch(twoRepoMap(), [remoteMap()]), { errors: [], drift: [], info: [] });
  });

  test("an at naming no node in the loaded map is drift (unknown-remote-node)", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "chat-endpoint";
    const r = stitch(m, [remoteMap()]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.drift.length, 1);
    const d = r.drift[0];
    assert.deepEqual(
      { code: d.code, file: d.file, key: d.key, node: d.node, id: d.id, repo: d.repo },
      { code: "unknown-remote-node", file: "nodes/items-module.json", key: "uses[2].at", node: "brain", id: "chat-endpoint", repo: "acme/brain" },
    );
  });

  test("edges with no at are not checked against the loaded map", () => {
    const m = twoRepoMap();
    delete m.nodes["items-module"].uses[2].at;
    assert.deepEqual(stitch(m, [remoteMap()]), { errors: [], drift: [], info: [] });
  });

  test("a node file in the loaded map that does not parse still counts by its file name", () => {
    const other = remoteMap();
    other.nodes[0].text = "{ broken";
    assert.deepEqual(stitch(twoRepoMap(), [other]).drift, []);
  });

  test("a service repo with no loaded map is info", () => {
    const m = twoRepoMap();
    m.nodes.runner = node("runner", { kind: "service", band: "external", order: 30 });
    tag(m, "runner", { feature: "items", repo: "acme/runner" });
    const r = stitch(m, [remoteMap()]);
    assert.deepEqual(r.drift, []);
    assert.deepEqual(r.info.map((i) => `${i.code} ${i.node} ${i.repo}`), ["repo-not-loaded runner acme/runner"]);
  });

  test("a loaded map whose manifest names no repo is an error, saying how to fix it", () => {
    const r = stitch(twoRepoMap(), [remoteMap(null, "../anon")]);
    assert.deepEqual(r.errors.map((e) => `${e.code} ${e.map}`), ["unnamed-map ../anon"]);
    assert.match(r.errors[0].message, /add "repo": "<owner>\/<name>" to/);
    assert.deepEqual(r.info.map((i) => i.code), ["repo-not-loaded"]);
  });

  test("two loaded maps with the same repo are an error", () => {
    const r = stitch(twoRepoMap(), [remoteMap("acme/brain", "../brain"), remoteMap("acme/brain", "../brain-2")]);
    assert.deepEqual(r.errors.map((e) => `${e.code} ${e.repo} ${e.maps.join(",")}`), ["duplicate-repo acme/brain ../brain,../brain-2"]);
  });

  test("a loaded map with the same repo as the primary is an error", () => {
    const r = stitch(twoRepoMap(), [remoteMap("acme/demo", "../demo-copy")]);
    assert.deepEqual(r.errors.map((e) => e.code), ["duplicate-repo"]);
  });

  test("a broken primary node or manifest does not throw", () => {
    const m = twoRepoMap();
    m.nodes["items-module"] = "{ nope";
    m.manifest = "{ nope";
    assert.doesNotThrow(() => stitch(m, [remoteMap()]));
  });

  test("results do not depend on the order the maps are given in", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "missing";
    const a = remoteMap("acme/brain", "../brain");
    const b = remoteMap(null, "../anon");
    assert.deepEqual(stitch(m, [a, b]), stitch(m, [b, a]));
  });

  test("mergeFindings folds stitched findings into a check result, sorted", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "missing";
    const merged = mergeFindings(run(m), stitch(m, [remoteMap()]));
    assert.deepEqual(codes(merged.drift), ["unknown-remote-node"]);
    assert.equal(exitCodeFor(merged), 2);
    assert.deepEqual(merged.coverage, run(m).coverage);
  });
});

// The brain's map, seen from the brain: it names the demo app as an outside
// client (a service node with repo acme/demo) whose edges are `uses`.
function brainWithClient(clientUses, extraNodes = []) {
  const text = (v) => JSON.stringify(v, null, 2) + "\n";
  const other = remoteMap();
  other.nodes.push({ name: "demo-app.json", text: text(node("demo-app", { kind: "service", band: "routes", repo: "acme/demo", uses: clientUses })) });
  for (const n of extraNodes) other.nodes.push({ name: `${n.id}.json`, text: text(n) });
  return other;
}

describe("several landings, client-side at, and one-sided links", () => {
  const stitch = (m, others) => checkStitch(toInput(m), others);

  test("a node may have several edges to one service when each has a different at", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses.push({ to: "brain", how: "calls", at: "events-feed" });
    assert.deepEqual(run(m).errors, []);
    assert.deepEqual(stitch(m, [remoteMap()]).drift, []);
  });

  test("each landing is checked against the loaded map", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses.push({ to: "brain", how: "calls", at: "no-such-route" });
    const r = stitch(m, [remoteMap()]);
    assert.deepEqual(r.drift.map((d) => `${d.code} ${d.key} ${d.id}`), ["unknown-remote-node uses[3].at no-such-route"]);
  });

  test("two edges with the same to, how and at are a duplicate-edge error", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses.push({ to: "brain", how: "calls", at: "chat-api", note: "again" });
    m.nodes["board-ui"].uses.push({ to: "items-api", how: "calls" }); // same to and how, neither has at
    const r = run(m);
    assert.deepEqual(
      r.errors.map((e) => `${e.code} ${e.file} ${e.key}`).sort(),
      ["duplicate-edge nodes/board-ui.json uses[1]", "duplicate-edge nodes/items-module.json uses[3]"],
    );
  });

  test("the same to and at with a different how is not a duplicate", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses.push({ to: "brain", how: "emits", at: "chat-api" });
    assert.deepEqual(run(m).errors, []);
  });

  test("an outside client's own edges may carry at: the node in its repo's map at that end", () => {
    const m = twoRepoMap();
    // the brain also calls back into the demo app's items API, from its chat-api node
    m.nodes.brain.uses = [{ to: "items-api", how: "calls", at: "chat-api" }];
    assert.deepEqual(run(m).errors, []);
    assert.deepEqual(stitch(m, [remoteMap()]).drift, []);
    m.nodes.brain.uses[0].at = "ghost";
    assert.deepEqual(stitch(m, [remoteMap()]).drift.map((d) => `${d.code} ${d.file} ${d.key}`), ["unknown-remote-node nodes/brain.json uses[0].at"]);
  });

  test("at on an edge between two ordinary nodes is still misplaced", () => {
    const m = twoRepoMap();
    m.nodes.stripe.uses = [{ to: "items-api", how: "calls", at: "x" }]; // stripe has no repo
    assert.deepEqual(run(m).errors.map((e) => `${e.code} ${e.key}`), ["misplaced-key uses[0].at"]);
  });

  test("one-sided link: the other map names this repo as a client but has no edge from it to the at", () => {
    const m = twoRepoMap(); // items-module -> brain at chat-api
    const r = stitch(m, [brainWithClient([{ to: "events-feed", how: "calls" }])]);
    assert.deepEqual(r.drift, []);
    assert.deepEqual(r.info.map((i) => `${i.code} ${i.file} ${i.key} ${i.id} ${i.node}`), ["one-sided-link nodes/items-module.json uses[2].at chat-api brain"]);
  });

  test("no one-sided link when the other side has the edge", () => {
    const m = twoRepoMap();
    assert.deepEqual(stitch(m, [brainWithClient([{ to: "chat-api", how: "calls" }])]).info, []);
  });

  test("no one-sided link when the other map does not name this repo at all", () => {
    assert.deepEqual(stitch(twoRepoMap(), [remoteMap()]).info, []);
  });

  test("an at that names nothing is drift, not also a one-sided link", () => {
    const m = twoRepoMap();
    m.nodes["items-module"].uses[2].at = "ghost";
    const r = stitch(m, [brainWithClient([])]);
    assert.deepEqual(codes(r.drift), ["unknown-remote-node"]);
    assert.deepEqual(r.info, []);
  });
});

describe("risk ids, data nodes, edge contracts, high-risk inflation", () => {
  test("a risk id is a kebab-case id, unique within its node", () => {
    const m = baseMap();
    m.nodes["items-api"].risks.push({ id: "response-shape", level: "watch", note: "again" });
    m.nodes["items-api"].risks.push({ id: "Bad Id", level: "info", note: "x" });
    const r = run(m);
    assert.deepEqual(
      r.errors.map((e) => `${e.code} ${e.key}`).sort(),
      ["duplicate-id risks[1].id", "invalid-value risks[2].id"],
    );
  });

  test("the same risk id on two different nodes is fine", () => {
    const m = baseMap();
    m.nodes["items-module"].risks.push({ id: "response-shape", level: "watch", note: "x" });
    assert.deepEqual(run(m).errors, []);
  });

  test("a risk without an id is info (risk-no-id)", () => {
    const m = baseMap();
    delete m.nodes["items-api"].risks[0].id;
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.info.map((i) => `${i.code} ${i.file} ${i.key}`), ["risk-no-id nodes/items-api.json risks[0]"]);
    assert.equal(exitCodeFor(r), 0);
  });

  test("a risk may carry each of the five kinds", () => {
    const m = baseMap();
    m.nodes["items-api"].risks = RISK_KINDS.map((kind) => ({ id: `r-${kind}`, level: "watch", kind, note: `a ${kind} risk` }));
    assert.deepEqual(RISK_KINDS, ["security", "data", "failure", "performance", "upkeep"]);
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.info, []);
    assert.equal(exitCodeFor(r), 0);
  });

  test("a risk with no kind is valid: it is unsorted", () => {
    const m = baseMap();
    assert.equal("kind" in m.nodes["items-api"].risks[0], false);
    const r = run(m);
    assert.deepEqual([r.errors, r.drift, r.info], [[], [], []]);
  });

  test("an unknown risk kind is info (unknown-risk-kind), never an error", () => {
    const m = baseMap();
    m.nodes["items-api"].risks[0].kind = "safety";
    m.nodes["items-api"].risks.push({ id: "odd", level: "info", kind: 3, note: "x" });
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(
      r.info.map((i) => `${i.code} ${i.file} ${i.key} ${i.node} ${JSON.stringify(i.kind)}`),
      ['unknown-risk-kind nodes/items-api.json risks[0].kind items-api "safety"', "unknown-risk-kind nodes/items-api.json risks[1].kind items-api 3"],
    );
    assert.match(r.info[0].message, /"safety" is not one of security, data, failure, performance, upkeep/);
    assert.equal(exitCodeFor(r), 0);
  });

  test("a risk kind is not a node kind: a node kind on a risk is unknown, and the node-kind code is not used", () => {
    const m = baseMap();
    m.nodes["items-api"].risks[0].kind = "route";
    assert.deepEqual(codes(run(m).info), ["unknown-risk-kind"]);
  });

  test("data is a known kind", () => {
    const m = baseMap();
    m.nodes.prompts = node("prompts", { kind: "data", band: "data", paths: ["docs/guide.txt"] });
    assert.deepEqual(run(m).info, []);
    assert.deepEqual(run(m).errors, []);
  });

  test("an edge may carry contract: true or false; anything else is invalid", () => {
    const m = baseMap();
    m.nodes["items-module"].uses[1].contract = true;
    m.nodes["board-ui"].uses[0].contract = false;
    assert.deepEqual(run(m).errors, []);
    m.nodes["board-ui"].uses[0].contract = "yes";
    assert.deepEqual(run(m).errors.map((e) => `${e.code} ${e.key}`), ["invalid-value uses[0].contract"]);
  });

  // `n` risks on stripe, the first `high` of them high
  function withRisks(n, high) {
    const m = baseMap();
    m.nodes["items-api"].risks = [];
    m.nodes.stripe.risks = Array.from({ length: n }, (_, i) => ({ id: `r-${i}`, level: i < high ? "high" : "watch", note: `risk ${i}` }));
    return m;
  }

  test("more than a quarter of 12 or more risks high is info (many-high-risks)", () => {
    const r = run(withRisks(12, 4));
    assert.deepEqual(r.info.map((i) => i.code), ["many-high-risks"]);
    assert.match(r.info[0].message, /4 of 12 risks are high/);
    assert.equal(exitCodeFor(r), 0);
  });

  test("exactly a quarter is fine, and so is a small map", () => {
    assert.deepEqual(run(withRisks(12, 3)).info, []);
    assert.deepEqual(run(withRisks(11, 11)).info, []);
  });
});

describe("drift", () => {
  test("unclaimed: a tracked file no node claims", () => {
    const m = baseMap();
    m.files.push("lib/new.ts", "scripts/seed.ts");
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(
      find(r.drift, "unclaimed").map((d) => d.path),
      ["lib/new.ts", "scripts/seed.ts"],
    );
    assert.equal(exitCodeFor(r), 2);
    assert.deepEqual(r.coverage, { claimed: 8, total: 10, percent: 80 });
  });

  test("ignored files and the map's own files are never unclaimed", () => {
    const m = baseMap();
    m.files.push("docs/deep/a.png", "lib/NOTES.md", ".logbook/map/README.txt");
    const r = run(m);
    assert.deepEqual(r.drift, []);
    assert.equal(r.coverage.total, 8);
  });

  test("other files under .logbook/ are not exempt", () => {
    const m = baseMap();
    m.files.push(".logbook/harness.json");
    assert.deepEqual(find(run(m).drift, "unclaimed").map((d) => d.path), [".logbook/harness.json"]);
  });

  test("dead: a path glob matching no tracked file", () => {
    const m = baseMap();
    m.nodes["items-api"].paths.push("app/api/old/**");
    const r = run(m);
    const d = find(r.drift, "dead");
    assert.equal(d.length, 1);
    assert.deepEqual(
      { file: d[0].file, node: d[0].node, pattern: d[0].pattern },
      { file: "nodes/items-api.json", node: "items-api", pattern: "app/api/old/**" },
    );
    assert.equal(exitCodeFor(r), 2);
  });

  test("a path that matches only ignored files is not dead", () => {
    const m = baseMap();
    m.nodes["items-module"].paths.push("docs/guide.txt");
    assert.deepEqual(run(m).drift, []);
  });

  test("a trailing-slash path whose directory is gone is dead", () => {
    const m = baseMap();
    m.files = m.files.filter((f) => !f.startsWith("app/settings/"));
    const d = find(run(m).drift, "dead");
    assert.deepEqual(d.map((x) => x.pattern), ["app/settings/"]);
  });

  test("library and service nodes may have no paths", () => {
    const m = baseMap();
    m.nodes.drizzle = node("drizzle", { kind: "library", band: "external" });
    assert.deepEqual(run(m).drift, []);
  });

  test("a flow step with no matching edge", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: "board-ui", to: "items-table", label: "reads directly" });
    const r = run(m);
    const d = find(r.drift, "unmatched-step");
    assert.equal(d.length, 1);
    assert.deepEqual(
      { flow: d[0].flow, step: d[0].step, from: d[0].from, to: d[0].to },
      { flow: "add-item", step: 4, from: "board-ui", to: "items-table" },
    );
    assert.equal(exitCodeFor(r), 2);
  });

  test("a step may follow an edge in either direction", () => {
    const m = baseMap();
    // stripe -> items-module: the edge is stored as items-module uses stripe
    m.flows["add-item"].steps.push({ from: "stripe", to: "items-module", label: "payment confirmed" });
    assert.deepEqual(run(m).drift, []);
  });

  test("a step entering from outside (from: null) needs no edge", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: null, to: "items-table", label: "manual fix" });
    assert.deepEqual(run(m).drift, []);
  });

  test("an edge on a child does not satisfy a step that names its parent", () => {
    const m = baseMap();
    m.flows["add-item"].steps.push({ from: "items-module", to: "database", label: "write" });
    assert.equal(find(run(m).drift, "unmatched-step").length, 1);
  });
});

describe("info", () => {
  test("a file claimed by more than one node", () => {
    const m = baseMap();
    m.nodes["items-api"].paths.push("lib/items.ts");
    const r = run(m);
    assert.deepEqual(r.info, [{ code: "multi-claim", path: "lib/items.ts", nodes: ["items-api", "items-module"], message: r.info[0].message }]);
    assert.equal(exitCodeFor(r), 0);
  });

  test("a parent and its own child claiming the same file is not reported", () => {
    // in the base fixture, database claims lib/db/ and its child items-table claims lib/db/schema.ts
    assert.deepEqual(run(baseMap()).info, []);
  });

  test("two children of the same parent claiming the same file are reported", () => {
    const m = baseMap();
    m.nodes["users-table"] = node("users-table", { kind: "table", band: "data", parent: "database", paths: ["lib/db/schema.ts"] });
    const r = run(m);
    const i = find(r.info, "multi-claim");
    assert.equal(i.length, 1);
    assert.deepEqual(i[0].nodes, ["items-table", "users-table"]);
  });

  test("an unknown kind is info, not an error (viewers draw it as a module)", () => {
    const m = baseMap();
    m.nodes["items-module"].kind = "worker";
    const r = run(m);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(codes(r.info), ["unknown-kind"]);
  });

  test("coverage with nothing to cover is 100%", () => {
    const m = baseMap();
    m.files = ["README.md"];
    for (const n of Object.values(m.nodes)) n.paths = [];
    const r = run(m);
    assert.deepEqual(r.coverage, { claimed: 0, total: 0, percent: 100 });
  });

  test("coverage is rounded to one decimal", () => {
    const m = baseMap();
    m.files.push("x/1.ts", "x/2.ts", "x/3.ts"); // 8 of 11
    assert.equal(run(m).coverage.percent, 72.7);
  });
});

describe("output is deterministic", () => {
  test("the same map in a different file order gives the same result", () => {
    const a = toInput(baseMap());
    const m = baseMap();
    m.files.push("z.ts", "a.ts");
    m.nodes.stripe.band = "nowhere";
    const b1 = toInput(m);
    const b2 = { ...b1, files: [...b1.files].reverse(), nodes: [...b1.nodes].reverse(), flows: [...b1.flows].reverse() };
    assert.deepEqual(checkMap(b1), checkMap(b2));
    assert.deepEqual(checkMap(a).errors, []);
  });
});

describe("selectMapFiles", () => {
  test("picks the manifest, direct node and flow .json files, nothing else", () => {
    const sel = selectMapFiles([
      "lib/x.ts",
      ".logbook/map/map.json",
      ".logbook/map/nodes/a.json",
      ".logbook/map/nodes/b.json",
      ".logbook/map/nodes/sub/c.json",
      ".logbook/map/nodes/notes.txt",
      ".logbook/map/flows/f.json",
      "other/.logbook/map/nodes/z.json",
    ]);
    assert.deepEqual(sel, {
      manifest: ".logbook/map/map.json",
      nodes: [".logbook/map/nodes/a.json", ".logbook/map/nodes/b.json"],
      flows: [".logbook/map/flows/f.json"],
    });
  });

  test("no manifest", () => {
    assert.deepEqual(selectMapFiles(["a.ts"]), { manifest: null, nodes: [], flows: [] });
  });
});
