// Rules for an ideate draft file, run against the pure functions only.
//
//   node --test 'skills/ideate/scripts/test/*.test.mjs'

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, draftPath, externalId, listDrafts, exitCodeFor, STATUSES } from "../draft-rules.mjs";
import { readyDraft } from "./fixtures.mjs";

const run = (d) => checkDraft(typeof d === "string" ? d : JSON.stringify(d, null, 2) + "\n");
const codes = (list) => list.map((f) => f.code);
const keys = (list) => list.map((f) => `${f.code} ${f.key}`);

describe("a valid draft", () => {
  test("the fixture is clean", () => {
    const r = run(readyDraft());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    assert.equal(exitCodeFor(r), 0);
  });

  test("an early draft needs no plan, readiness or questions yet", () => {
    const d = readyDraft();
    Object.assign(d, { status: "understanding", touches: [], questions: [], readiness: [], assumptions: [], risks: [], plan: null });
    d.proposed = { nodes: [], edges: [] };
    assert.deepEqual(run(d).errors, []);
  });

  test("the statuses, in order", () => {
    assert.deepEqual(STATUSES, ["understanding", "reading", "asking", "drafting", "ready", "filed"]);
  });
});

describe("errors", () => {
  test("not JSON, or not an object", () => {
    assert.deepEqual(codes(run("{ nope").errors), ["invalid-json"]);
    assert.deepEqual(codes(run("[]").errors), ["invalid-value"]);
  });

  test("wrong version", () => {
    const d = readyDraft();
    d.version = 2;
    assert.deepEqual(codes(run(d).errors), ["unsupported-version"]);
  });

  test("missing required keys", () => {
    const d = readyDraft();
    delete d.pitch;
    delete d.touches;
    delete d.plan.logs[0].acceptance;
    delete d.questions[0].recommended;
    assert.deepEqual(keys(run(d).errors).sort(), [
      "missing-key pitch",
      "missing-key plan.logs[0].acceptance",
      "missing-key questions[0].recommended",
      "missing-key touches",
    ]);
  });

  test("values outside their lists", () => {
    const d = readyDraft();
    d.depth = "medium";
    d.status = "done";
    d.touches[0].change = "edited";
    d.readiness[0].state = "maybe";
    d.plan.logs[0].size = "XXL";
    d.plan.logs[2].ux = "later";
    d.proposed.edges[0].how = "touches";
    d.risks[0].level = "critical";
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value depth",
      "invalid-value plan.logs[0].size",
      "invalid-value plan.logs[2].ux",
      "invalid-value proposed.edges[0].how",
      "invalid-value readiness[0].state",
      "invalid-value risks[0].level",
      "invalid-value status",
      "invalid-value touches[0].change",
    ]);
  });

  test("ids, slugs and repos have a form", () => {
    const d = readyDraft();
    d.slug = "PDF Invoices";
    d.mode = "Feature";
    d.repo = "pantry";
    d.touches[0].node = "Billing";
    d.readiness[0].id = "who and job";
    d.plan.logs[0].key = "Table";
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value mode",
      "invalid-value plan.logs[0].key",
      "invalid-value readiness[0].id",
      "invalid-value repo",
      "invalid-value slug",
      "invalid-value touches[0].node",
    ]);
  });

  test("a touch names a node, or paths when there is no map", () => {
    const d = readyDraft();
    d.touches[0].node = null;
    assert.deepEqual(keys(run(d).errors), ["missing-key touches[0].paths"]);
    d.touches[0].paths = ["lib/billing.ts"];
    assert.deepEqual(run(d).errors, []);
  });

  test("duplicate readiness ids and log keys", () => {
    const d = readyDraft();
    d.readiness.push({ ...d.readiness[0] });
    d.plan.logs[1].key = "invoices-table";
    assert.deepEqual(keys(run(d).errors).sort(), ["duplicate-id plan.logs[1].key", "duplicate-id readiness[5].id"]);
  });

  test("a question or assumption names a readiness item that does not exist", () => {
    const d = readyDraft();
    d.questions[0].readiness = "pricing";
    d.assumptions[0].readiness = "rollout";
    assert.deepEqual(keys(run(d).errors).sort(), ["unknown-ref assumptions[0].readiness", "unknown-ref questions[0].readiness"]);
  });

  test("blocked_by must point at another log in the plan, without cycles", () => {
    const d = readyDraft();
    d.plan.logs[0].blocked_by = [0];
    d.plan.logs[1].blocked_by = [7];
    assert.deepEqual(keys(run(d).errors).sort(), ["invalid-value plan.logs[0].blocked_by", "unknown-ref plan.logs[1].blocked_by"]);
    const c = readyDraft();
    c.plan.logs[0].blocked_by = [2]; // 0 <- 2 <- 1 <- 0
    assert.deepEqual(codes(run(c).errors), ["blocked-by-cycle"]);
  });

  test("at ready or filed, nothing is open and the plan is complete", () => {
    const d = readyDraft();
    d.readiness[2].state = "open";
    d.plan.logs[0].acceptance = [];
    assert.deepEqual(keys(run(d).errors).sort(), ["incomplete plan.logs[0].acceptance", "incomplete readiness[2].state"]);
    const e = readyDraft();
    e.plan = null;
    assert.deepEqual(keys(run(e).errors), ["incomplete plan"]);
    const f = readyDraft();
    f.plan.logs = [];
    assert.deepEqual(keys(run(f).errors), ["incomplete plan.logs"]);
  });

  test("an evidence line is required for every settled item", () => {
    const d = readyDraft();
    d.readiness[1].evidence = "";
    assert.deepEqual(keys(run(d).errors), ["invalid-value readiness[1].evidence"]);
  });

  test("filed needs the refs, for the epic and every log by key", () => {
    const d = readyDraft();
    d.status = "filed";
    assert.deepEqual(keys(run(d).errors), ["incomplete filed"]);
    d.filed = { epic: "LOG-50", logs: [{ key: "invoices-table", ref: "LOG-51" }, { key: "invoice-on-payment", ref: "LOG-52" }] };
    assert.deepEqual(keys(run(d).errors), ["incomplete filed.logs"]);
    d.filed.logs.push({ key: "invoices-list", ref: "log 53" });
    assert.deepEqual(keys(run(d).errors), ["invalid-value filed.logs[2].ref"]);
    d.filed.logs[2].ref = "LOG-53";
    assert.deepEqual(run(d).errors, []);
  });

  test("a proposed node has the map's node shape", () => {
    const d = readyDraft();
    delete d.proposed.nodes[0].band;
    d.proposed.nodes[0].summary = "x".repeat(81);
    d.proposed.nodes[0].id = "Invoices";
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value proposed.nodes[0].id",
      "invalid-value proposed.nodes[0].summary",
      "missing-key proposed.nodes[0].band",
    ]);
  });

  test("an external id derived from the slug and a key stays within the server's 200 characters", () => {
    const d = readyDraft();
    d.slug = "a".repeat(60);
    d.plan.logs[0].key = "b".repeat(140); // ideate: + 60 + : + 140 = 208
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.logs[0].key"]);
  });

  test("a slug is at most 60 characters", () => {
    const d = readyDraft();
    d.slug = "a".repeat(61);
    assert.deepEqual(keys(run(d).errors), ["invalid-value slug"]);
  });
});

describe("warnings (never block)", () => {
  test("more than four questions in one round", () => {
    const d = readyDraft();
    for (let i = 0; i < 4; i++) d.questions.push({ ...d.questions[0], text: `q${i}`, answer: "x" });
    assert.deepEqual(codes(run(d).warnings), ["round-too-long"]);
    assert.equal(exitCodeFor(run(d)), 0);
  });

  test("an assumed item with no assumption written down", () => {
    const d = readyDraft();
    d.assumptions = [];
    assert.deepEqual(keys(run(d).warnings), ["assumed-unwritten readiness[2]"]);
  });

  test("a log touching a node the draft does not list, and a proposed node not marked new", () => {
    const d = readyDraft();
    d.plan.logs[0].touches.push({ repo: "acme/pantry", node: "items" });
    d.touches = d.touches.filter((t) => t.node !== "invoices-table");
    assert.deepEqual(keys(run(d).warnings).sort(), [
      "untracked-touch plan.logs[0].touches[0]",
      "untracked-touch plan.logs[0].touches[1]",
      "untracked-touch proposed.nodes[0]",
    ]);
  });

  test("an XL log is a warning: it is usually an epic", () => {
    const d = readyDraft();
    d.plan.logs[0].size = "XL";
    assert.deepEqual(codes(run(d).warnings), ["xl-log"]);
  });

  test("a log with UI and no word on UX", () => {
    const d = readyDraft();
    d.plan.logs[2].ux = "none";
    assert.deepEqual(keys(run(d).warnings), ["ux-unsaid plan.logs[2].ux"]);
  });
});

describe("external ids, paths and listings", () => {
  test("external ids come from the slug and a stable key", () => {
    assert.equal(externalId({ slug: "pdf-invoices" }, "epic"), "ideate:pdf-invoices:epic");
    assert.equal(externalId({ slug: "pdf-invoices" }, "invoices-table"), "ideate:pdf-invoices:invoices-table");
  });

  test("the draft path: LOGBOOK_DRAFT wins, else under the home directory, never in the repo", () => {
    assert.equal(draftPath({ env: { LOGBOOK_DRAFT: "/tmp/x/draft.json" }, home: "/Users/a", repoName: "pantry", slug: "pdf-invoices" }), "/tmp/x/draft.json");
    assert.equal(draftPath({ env: {}, home: "/Users/a", repoName: "pantry", slug: "pdf-invoices" }), "/Users/a/.logbook/ideate/pantry/pdf-invoices/draft.json");
    assert.equal(draftPath({ env: { LOGBOOK_DRAFT: "" }, home: "/Users/a", repoName: "pantry", slug: "s" }), "/Users/a/.logbook/ideate/pantry/s/draft.json");
    assert.throws(() => draftPath({ env: {}, home: "/Users/a", repoName: "pantry", slug: "../etc" }));
  });

  test("listing saved drafts: newest first, broken files named, not hidden", () => {
    const a = readyDraft();
    const b = { ...readyDraft(), slug: "csv-export", title: "CSV export", status: "asking", updated_at: "2026-11-29T09:00:00.000Z" };
    const list = listDrafts([
      { slug: "pdf-invoices", text: JSON.stringify(a) },
      { slug: "csv-export", text: JSON.stringify(b) },
      { slug: "broken", text: "{" },
    ]);
    assert.deepEqual(
      list.map((x) => `${x.slug} ${x.status} ${x.ok}`),
      ["csv-export asking true", "pdf-invoices ready true", "broken ? false"],
    );
  });
});
