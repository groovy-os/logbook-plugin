// Rules for an ideate draft file, run against the pure functions only.
//
//   node --test 'skills/ideate/scripts/test/*.test.mjs'

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, draftPath, draftsRoot, givenDraft, isRepoName, externalId, listDrafts, exitCodeFor, resumePoint, STATUSES, NOTES_MAX, SAID_MAX, MODES_BUILT, MODES_PLANNED, MODES_AUDIT, AUDIT_STAGES } from "../draft-rules.mjs";
import { quietSource, liveSource, readyDraft, openingDraft, auditDraft, auditReadyDraft, AUDIT_RUN } from "./fixtures.mjs";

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

  test("the optional keys (source, said, ui_label, reading, a log's repo, plan.source) may all be absent", () => {
    const d = readyDraft();
    delete d.said;
    delete d.ui_label;
    delete d.reading;
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(run(d).warnings, []);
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

  test("at filed, a plan with an epic needs the epic's ref; null is only for a single log, or mid-filing", () => {
    const d = readyDraft();
    const logs = d.plan.logs.map((l, i) => ({ key: l.key, ref: `LOG-${51 + i}` }));
    // ready, part-way through filing: the epic's ref may not be saved yet
    d.filed = { epic: null, logs };
    assert.deepEqual(run(d).errors, []);
    d.status = "filed";
    assert.deepEqual(keys(run(d).errors), ["incomplete filed.epic"]);
    d.filed.epic = "LOG-50";
    assert.deepEqual(run(d).errors, []);
    // a single-log plan has no epic, so null is right at filed
    const one = readyDraft();
    one.plan.epic = null;
    one.plan.logs = [{ ...one.plan.logs[0], blocked_by: [] }];
    one.status = "filed";
    one.filed = { epic: null, logs: [{ key: one.plan.logs[0].key, ref: "LOG-51" }] };
    assert.deepEqual(run(one).errors, []);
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

  test("a log carrying the board's UI label with no word on UX", () => {
    const d = readyDraft();
    d.plan.logs[2].ux = "none";
    assert.deepEqual(keys(run(d).warnings), ["ux-unsaid plan.logs[2].ux"]);
    // the board's own label, whatever it is called, case-insensitive
    d.ui_label = "Web";
    d.plan.logs[2].labels = ["web", "billing"];
    assert.deepEqual(keys(run(d).warnings), ["ux-unsaid plan.logs[2].ux"]);
    // not known yet: the script cannot tell, so it says nothing
    delete d.ui_label;
    assert.deepEqual(run(d).warnings, []);
  });

  test("ux: at-build on a log without the board's UI label is not enforced by anything", () => {
    const d = readyDraft();
    d.plan.logs[2].labels = ["billing"];
    assert.deepEqual(keys(run(d).warnings), ["ux-unenforced plan.logs[2].labels"]);
  });

  test("a log in another repo that does not say so", () => {
    const d = readyDraft();
    d.touches.push({ repo: "acme/pantry-ios", node: null, paths: ["Sources/Billing/"], change: "changed", why: "the iOS billing screen" });
    d.plan.logs[0].touches = [{ repo: "acme/pantry-ios", node: null, paths: ["Sources/Billing/InvoiceList.swift"] }];
    assert.deepEqual(keys(run(d).warnings), ["repo-unsaid plan.logs[0].repo"]);
    d.plan.logs[0].repo = "acme/pantry-ios";
    assert.deepEqual(run(d).warnings, []);
  });

  test("a reading note with no file:line evidence", () => {
    const d = readyDraft();
    d.reading[0].notes = "Billing is handled in the billing module.";
    assert.deepEqual(keys(run(d).warnings), ["reading-unevidenced reading[0].notes"]);
  });

  test("a single-log plan from a source log should update it, not file a twin", () => {
    const d = readyDraft();
    d.source = "LOG-46";
    d.source_seen = quietSource();
    d.plan.epic = null;
    d.plan.logs = [d.plan.logs[0]];
    d.plan.source = "keep";
    assert.deepEqual(keys(run(d).warnings), ["source-twin plan.source"]);
    // close: a new log replaces the source (its old tasks cannot be removed in place)
    d.plan.source = "close";
    assert.deepEqual(run(d).warnings, []);
    d.plan.source = "update";
    assert.deepEqual(run(d).warnings, []);
    d.status = "filed";
    d.filed = { epic: null, logs: [{ key: "invoices-table", ref: "LOG-60" }] };
    assert.deepEqual(keys(run(d).warnings), ["source-twin filed.logs[0].ref"]);
    d.filed.logs[0].ref = "LOG-46";
    assert.deepEqual(run(d).warnings, []);
    assert.deepEqual(run(d).errors, []);
  });

  test("a slug that is not its folder's name, when the folder is known", () => {
    const text = JSON.stringify(readyDraft());
    assert.deepEqual(keys(checkDraft(text, { folder: "other-name" }).warnings), ["slug-not-folder slug"]);
    assert.deepEqual(checkDraft(text, { folder: "pdf-invoices" }).warnings, []);
    assert.deepEqual(checkDraft(text, { folder: "Not A Slug" }).warnings, []);
  });
});

describe("plan logs: repos and touches with no map", () => {
  test("a plan log may touch a repo with no map by paths, matched by repo and path", () => {
    const d = readyDraft();
    d.touches.push({ repo: "acme/pantry-ios", node: null, paths: ["Sources/Billing/", "Package.swift"], change: "changed", why: "the iOS billing screen" });
    d.plan.logs.push({
      key: "ios-invoices",
      repo: "acme/pantry-ios",
      title: "Invoices on the iOS billing screen",
      summary: "List and open invoices on the iOS billing screen",
      size: "S",
      labels: ["billing"],
      touches: [{ repo: "acme/pantry-ios", node: null, paths: ["Sources/Billing/InvoiceList.swift", "Package.swift"] }],
      blocked_by: [1],
      acceptance: ["Owners see every invoice on the billing screen"],
      ux: "attached",
    });
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(run(d).warnings, []);
  });

  test("a no-map plan touch needs paths, and paths the draft does not list are a warning", () => {
    const d = readyDraft();
    d.touches.push({ repo: "acme/pantry-ios", node: null, paths: ["Sources/Billing"], change: "changed", why: "x" });
    d.plan.logs[0].touches = [{ repo: "acme/pantry-ios", node: null }];
    d.plan.logs[0].repo = "acme/pantry-ios";
    assert.deepEqual(keys(run(d).errors), ["missing-key plan.logs[0].touches[0].paths"]);
    d.plan.logs[0].touches[0].paths = ["Sources/Billing/A.swift", "Sources/BillingKit/B.swift"];
    assert.deepEqual(run(d).errors, []);
    // under a listed folder counts; a sibling with the same prefix does not
    assert.deepEqual(keys(run(d).warnings), ["untracked-touch plan.logs[0].touches[0].paths[1]"]);
    // the same path in a different repo does not count either
    d.plan.logs[0].touches[0].paths = ["Sources/Billing/A.swift"];
    d.plan.logs[0].touches[0].repo = "acme/other";
    d.plan.logs[0].repo = "acme/other";
    assert.deepEqual(keys(run(d).warnings), ["untracked-touch plan.logs[0].touches[0].paths[0]"]);
  });

  test("a log's repo is owner/name or null", () => {
    const d = readyDraft();
    d.plan.logs[0].repo = "pantry";
    d.plan.logs[1].repo = null;
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.logs[0].repo"]);
  });
});

describe("a session shaped like a real one", () => {
  test("three repos, two without a map, started from a rough log, on a board with no UI label", () => {
    const d = readyDraft();
    d.source = "LOG-46";
    d.source_seen = quietSource();
    d.ui_label = null;
    d.touches.push(
      { repo: "acme/pantry-plugin", node: null, paths: ["skills/map/references/format.md", "skills/map/scripts/"], change: "changed", why: "the format gains a document per node" },
      { repo: "acme/pantry-mac", node: null, paths: ["Sources/MapNodePanel.swift"], change: "changed", why: "the panel shows the document" },
    );
    d.reading.push(
      { repo: "acme/pantry-plugin", area: "map skill", notes: "The check ignores unknown files under .logbook/map (skills/map/scripts/map-rules.mjs:116)." },
      { repo: "acme/pantry-mac", area: "map panel", notes: "The panel is 380 points wide (Sources/MapNodePanel.swift:19)." },
    );
    d.plan.logs[2].ux = "attached";
    d.plan.logs.push(
      { key: "format-docs", repo: "acme/pantry-plugin", title: "Map format: a document per part", summary: "Add docs/<id>.md to the map format and its check", size: "M", labels: ["feature"], touches: [{ repo: "acme/pantry-plugin", node: null, paths: ["skills/map/references/format.md", "skills/map/scripts/map-check.mjs"] }], blocked_by: [], acceptance: ["format.md defines the document"], ux: "none" },
      { key: "panel-document", repo: "acme/pantry-mac", title: "The node panel shows the document", summary: "Show a part's document at the top of its panel", size: "S", labels: ["mac"], touches: [{ repo: "acme/pantry-mac", node: null, paths: ["Sources/MapNodePanel.swift"] }], blocked_by: [3], acceptance: ["The document is the first thing in the panel"], ux: "attached" },
    );
    d.plan.source = "close";
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(run(d).warnings, []);
  });
});

describe("the opening: a draft from the first second", () => {
  test("no mode, no title, nothing said, at understanding, is valid and quiet", () => {
    const r = run(openingDraft());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });

  test("once past understanding, the mode and the title are set", () => {
    const d = openingDraft();
    d.status = "reading";
    assert.deepEqual(keys(run(d).errors).sort(), ["incomplete mode", "invalid-value title"]);
    d.mode = "feature";
    d.title = "PDF invoices";
    assert.deepEqual(run(d).errors, []);
  });

  test("a planned mode is known; an unknown one is a warning, not an error", () => {
    const d = openingDraft();
    d.mode = "security";
    assert.deepEqual(run(d).warnings, []);
    d.mode = "performance";
    assert.deepEqual(keys(run(d).warnings), ["unknown-mode mode"]);
    assert.deepEqual(run(d).errors, []);
  });

  test("a title is still a string while opening", () => {
    const d = openingDraft();
    d.title = null;
    assert.deepEqual(keys(run(d).errors), ["invalid-value title"]);
  });
});

describe("said", () => {
  test("each entry is a non-empty string, capped one by one and in all", () => {
    const d = readyDraft();
    d.said.push("", 7, "x".repeat(SAID_MAX + 1));
    assert.deepEqual(keys(run(d).errors).sort(), ["invalid-value said[1]", "invalid-value said[2]", "invalid-value said[3]"]);
    const t = readyDraft();
    t.said = Array.from({ length: 6 }, () => "y".repeat(SAID_MAX));
    assert.deepEqual(keys(run(t).errors), ["invalid-value said"]);
  });

  test("said is optional, and an array when present", () => {
    const d = readyDraft();
    d.said = "everything";
    assert.deepEqual(keys(run(d).errors), ["invalid-value said"]);
    delete d.said;
    assert.deepEqual(run(d).errors, []);
  });
});

describe("reading", () => {
  test("each note names a repo and an area and stays short", () => {
    const d = readyDraft();
    d.reading.push({ repo: "pantry", area: "", notes: "x:1" });
    d.reading.push({ repo: null, area: "ios", notes: "see a.swift:1 " + "x".repeat(NOTES_MAX) });
    d.reading.push({ area: "web" });
    d.reading.push("billing");
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value reading[1].area",
      "invalid-value reading[1].repo",
      "invalid-value reading[2].notes",
      "invalid-value reading[4]",
      "missing-key reading[3].notes",
      "missing-key reading[3].repo",
    ]);
  });

  test("reading must be an array when present", () => {
    const d = readyDraft();
    d.reading = {};
    assert.deepEqual(keys(run(d).errors), ["invalid-value reading"]);
  });
});

describe("the source log and the UI label", () => {
  test("source is a board ref, and at ready the plan says what happens to it", () => {
    const d = readyDraft();
    d.source = "log 46";
    assert.deepEqual(keys(run(d).errors).sort(), ["invalid-value source"]);
    d.source = "LOG-46";
    assert.deepEqual(keys(run(d).errors).sort(), ["incomplete plan.source", "incomplete source_seen"]);
    d.source_seen = quietSource();
    assert.deepEqual(keys(run(d).errors), ["incomplete plan.source"]);
    d.plan.source = "close";
    assert.deepEqual(run(d).errors, []);
    d.plan.source = "keep";
    assert.deepEqual(run(d).errors, []);
    d.status = "drafting";
    delete d.plan.source;
    assert.deepEqual(run(d).errors, []);
    d.source = null;
    assert.deepEqual(keys(run(d).errors), ["invalid-value source_seen"]);
    delete d.source_seen;
    assert.deepEqual(run(d).errors, []);
  });

  test("plan.source: one of close, keep, update; update needs a single log; none without a source", () => {
    const d = readyDraft();
    d.plan.source = "close";
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.source"]);
    d.source = "LOG-46";
    d.source_seen = quietSource();
    d.plan.source = "delete";
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.source"]);
    d.plan.source = "update";
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.source"]);
  });

  test("source_seen: where the source stood, each list of the right shape", () => {
    const d = readyDraft();
    d.source = "LOG-46";
    d.plan.source = "keep";
    d.source_seen = { ...quietSource(), status: "", assignees: [""], prs: [3], blocked_by: ["log 40"], blocks: "LOG-87" };
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value source_seen.assignees[0]",
      "invalid-value source_seen.blocked_by[0]",
      "invalid-value source_seen.blocks",
      "invalid-value source_seen.prs[0]",
      "invalid-value source_seen.status",
    ]);
    d.source_seen = quietSource();
    delete d.source_seen.seen_at;
    assert.deepEqual(keys(run(d).errors), ["missing-key source_seen.seen_at"]);
    d.source_seen = { ...quietSource(), status: "archived" };
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(keys(run(d).warnings), ["unknown-status source_seen.status"]);
    // before ready it may be absent
    d.status = "drafting";
    delete d.source_seen;
    assert.deepEqual(run(d).errors, []);
  });

  test("replacing a live source needs the person's named confirmation; a quiet one does not", () => {
    const d = readyDraft();
    d.source = "LOG-46";
    d.plan.source = "close";
    d.source_seen = quietSource();
    assert.deepEqual(run(d).errors, []);
    // each sign of life on its own makes it live
    for (const live of [{ status: "in_progress" }, { status: "stuck" }, { assignees: ["Ana"] }, { prs: ["https://github.com/acme/pantry/pull/12"] }, { blocks: ["LOG-87"] }]) {
      d.source_seen = { ...quietSource(), ...live };
      assert.deepEqual(keys(run(d).errors), ["unconfirmed-replace plan.replace_confirmed"], JSON.stringify(live));
    }
    // its own blockers do not make it live: they move with it
    d.source_seen = { ...quietSource(), blocked_by: ["LOG-40"] };
    assert.deepEqual(run(d).errors, []);
    d.source_seen = liveSource();
    const e = run(d).errors[0];
    assert.match(e.message, /in progress, someone is assigned, a pull request is linked, other logs wait on it/);
    d.plan.replace_confirmed = true;
    assert.deepEqual(run(d).errors, []);
    // keep and update never close it, so need no confirmation
    delete d.plan.replace_confirmed;
    d.plan.source = "keep";
    assert.deepEqual(run(d).errors, []);
    // before ready it is a warning: the person has not been asked yet
    d.plan.source = "close";
    d.status = "drafting";
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(keys(run(d).warnings), ["unconfirmed-replace plan.replace_confirmed"]);
    // a confirmation without a replacement is a mistake
    d.plan.source = "keep";
    d.plan.replace_confirmed = true;
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.replace_confirmed"]);
  });

  test("a replacement called off on resume falls back to keep, without the old confirmation", () => {
    // Filing stopped after step 6.4 of a confirmed replacement of a live source;
    // on resume someone else has taken the source, and the person now says no.
    const d = readyDraft();
    d.source = "LOG-46";
    d.source_seen = liveSource();
    d.plan.source = "close";
    d.plan.replace_confirmed = true;
    d.filed = { epic: "LOG-50", logs: d.plan.logs.map((l, i) => ({ key: l.key, ref: `LOG-${51 + i}` })) };
    assert.deepEqual(run(d).errors, []);
    // the fallback the skill writes: keep, refreshed source_seen, confirmation removed
    d.plan.source = "keep";
    d.source_seen = { ...liveSource(), assignees: ["bo@acme.test"] };
    delete d.plan.replace_confirmed;
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(run(d).warnings, []);
    d.status = "filed";
    assert.deepEqual(run(d).errors, []);
    // leaving the confirmation behind would make save refuse the draft mid-filing
    d.plan.replace_confirmed = true;
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.replace_confirmed"]);
    // and a source never closed by this session has no source_closed
    delete d.plan.replace_confirmed;
    d.filed.source_closed = true;
    assert.deepEqual(keys(run(d).errors), ["invalid-value filed.source_closed"]);
  });

  test("superseded tasks belong to an in-place update and are not criteria", () => {
    const d = readyDraft();
    d.source = "LOG-46";
    d.source_seen = liveSource();
    d.plan.epic = null;
    d.plan.logs = [{ ...d.plan.logs[0], blocked_by: [] }];
    d.plan.source = "update";
    d.plan.superseded_tasks = ["Email the invoice as an attachment"];
    // update keeps a live source as it is: no confirmation needed
    assert.deepEqual(run(d).errors, []);
    d.plan.superseded_tasks.push(d.plan.logs[0].acceptance[0], "");
    assert.deepEqual(keys(run(d).errors).sort(), ["invalid-value plan.superseded_tasks[1]", "invalid-value plan.superseded_tasks[2]"]);
    d.plan.superseded_tasks = ["Email the invoice as an attachment"];
    d.plan.source = "close";
    d.plan.replace_confirmed = true;
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.superseded_tasks"]);
    d.plan.superseded_tasks = [];
    assert.deepEqual(run(d).errors, []);
  });

  test("filed records the documents attached and whether this session closed the source", () => {
    const d = readyDraft();
    d.filed = { epic: "LOG-50", logs: [], documents: [{ ref: "LOG-50", name: "feature-spec.md", size: 4210 }, { ref: "LOG-53", name: "ux-spec.md", size: 0 }] };
    assert.deepEqual(run(d).errors, []);
    d.filed.documents.push({ ref: "log 53", name: "spec.txt", size: -1 }, { ref: "LOG-53", name: "ux-spec.md" });
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value filed.documents[2].name",
      "invalid-value filed.documents[2].ref",
      "invalid-value filed.documents[2].size",
      "missing-key filed.documents[3].size",
    ]);
    d.filed.documents = [];
    d.filed.source_closed = true;
    assert.deepEqual(keys(run(d).errors), ["invalid-value filed.source_closed"]);
    d.source = "LOG-46";
    d.source_seen = quietSource();
    d.plan.source = "close";
    assert.deepEqual(run(d).errors, []);
    d.filed.source_closed = "yes";
    assert.deepEqual(keys(run(d).errors), ["invalid-value filed.source_closed"]);
  });

  test("ui_label is a label name or null", () => {
    const d = readyDraft();
    d.ui_label = "";
    assert.deepEqual(keys(run(d).errors), ["invalid-value ui_label"]);
    d.ui_label = null;
    d.plan.logs[2].ux = "attached";
    assert.deepEqual(run(d).errors, []);
  });

  test("with no UI label on the board, a surface log built later has nothing to gate it", () => {
    const d = readyDraft();
    d.ui_label = null;
    assert.deepEqual(keys(run(d).errors), ["ux-unenforced plan.logs[2].ux"]);
    d.status = "drafting";
    assert.deepEqual(run(d).errors, []);
    assert.deepEqual(keys(run(d).warnings), ["ux-unenforced plan.logs[2].ux"]);
  });
});

describe("external ids, paths and listings", () => {
  test("external ids come from the slug and a stable key", () => {
    assert.equal(externalId({ slug: "pdf-invoices" }, "epic"), "ideate:pdf-invoices:epic");
    assert.equal(externalId({ slug: "pdf-invoices" }, "invoices-table"), "ideate:pdf-invoices:invoices-table");
  });

  test("the draft path: under the home directory by slug, never in the repo", () => {
    assert.deepEqual(draftPath({ env: {}, home: "/Users/a/", repoName: "pantry", slug: "pdf-invoices" }), {
      path: "/Users/a/.logbook/ideate/pantry/pdf-invoices/draft.json",
      slug: "pdf-invoices",
      given: false,
    });
    assert.equal(draftPath({ env: { LOGBOOK_DRAFT: "" }, home: "/Users/a", repoName: "pantry", slug: "s" }).path, "/Users/a/.logbook/ideate/pantry/s/draft.json");
    assert.throws(() => draftPath({ env: {}, home: "/Users/a", repoName: "pantry", slug: "../etc" }));
    assert.throws(() => draftPath({ env: {}, home: "/Users/a", repoName: "pantry", slug: null }));
  });

  test("a dot-prefixed repo name is a folder like any other; . and .. are refused", () => {
    assert.equal(draftPath({ env: {}, home: "/Users/a", repoName: ".work", slug: "s" }).path, "/Users/a/.logbook/ideate/.work/s/draft.json");
    assert.equal(draftPath({ env: {}, home: "/Users/a", repoName: "..dots", slug: "s" }).path, "/Users/a/.logbook/ideate/..dots/s/draft.json");
    for (const bad of [".", "..", "", "a/b", "../x", null, undefined, 7]) {
      assert.equal(isRepoName(bad), false, String(bad));
      assert.throws(() => draftPath({ env: {}, home: "/Users/a", repoName: bad, slug: "s" }), /repo name/, String(bad));
    }
  });

  test("a handed-in path wins (--draft over LOGBOOK_DRAFT), and its folder is the slug", () => {
    const root = "/Users/a/.logbook/ideate/pantry";
    const env = { LOGBOOK_DRAFT: `${root}/from-env/draft.json` };
    assert.deepEqual(draftPath({ env, home: "/Users/a", repoName: "pantry", slug: null }), { path: `${root}/from-env/draft.json`, slug: "from-env", given: true });
    assert.deepEqual(draftPath({ env, home: "/Users/a", repoName: "pantry", slug: null, flag: `${root}/from-flag/draft.json` }), {
      path: `${root}/from-flag/draft.json`,
      slug: "from-flag",
      given: true,
    });
    // the same slug may be passed; a different one is refused
    assert.equal(draftPath({ env: {}, home: "/h", repoName: "p", slug: "x", flag: "/h/.logbook/ideate/p/x/draft.json" }).slug, "x");
    assert.throws(() => draftPath({ env: {}, home: "/h", repoName: "p", slug: "y", flag: "/h/.logbook/ideate/p/x/draft.json" }), /folder/);
    // a handed-in path outside the drafts root is refused, not used as given
    assert.throws(() => draftPath({ env: { LOGBOOK_DRAFT: "/lab/from-env/draft.json" }, home: "/Users/a", repoName: "pantry", slug: null }), /must be/);
  });

  test("a draft path is exactly <drafts root>/<repo name>/<slug>/draft.json", () => {
    assert.equal(draftsRoot("/Users/a/"), "/Users/a/.logbook/ideate");
    assert.throws(() => draftsRoot("relative/home"));
    const home = "/Users/a";
    assert.deepEqual(givenDraft("/Users/a/.logbook//ideate/pantry/pdf-invoices/draft.json", home), { path: "/Users/a/.logbook/ideate/pantry/pdf-invoices/draft.json", slug: "pdf-invoices" });
    assert.deepEqual(givenDraft("/Users/a/.logbook/ideate/.work/session-20261129-143210/draft.json", home).slug, "session-20261129-143210");
    for (const bad of [
      "lab/x/draft.json", // relative: would land wherever the shell is, the repo included
      ".logbook/ideate/pantry/x/draft.json",
      "/lab/x/draft.json", // outside the drafts root
      "/tmp/x/Not A Slug/evil.txt", // the reviewer's case
      "/Users/a/.logbook/ideate/pantry/Not A Slug/evil.txt",
      "/Users/a/.logbook/ideate/pantry/x/evil.txt", // not draft.json
      "/Users/a/.logbook/ideate/pantry/x/draft.txt",
      "/Users/a/.logbook/ideate/pantry/x/", // no file
      "/Users/a/.logbook/ideate/x/draft.json", // no repo folder
      "/Users/a/.logbook/ideate/pantry/sub/x/draft.json", // one folder too deep
      "/Users/a/.logbook/ideate/pantry/Not A Slug/draft.json",
      `/Users/a/.logbook/ideate/pantry/${"a".repeat(61)}/draft.json`,
      "/Users/a/.logbook/ideate/../ideate/pantry/x/draft.json", // .. even when it would land inside
      "/Users/a/.logbook/ideate/pantry/../x/draft.json",
      "/Users/a/.logbook/ideate/./pantry/x/draft.json",
      "/Users/a/.logbook/ideate-other/pantry/x/draft.json",
      "/Users/ab/.logbook/ideate/pantry/x/draft.json", // a prefix of the home is not the home
      "/Users/a/repo/.logbook/ideate/pantry/x/draft.json",
      null,
    ]) {
      assert.throws(() => givenDraft(bad, home), undefined, String(bad));
    }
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

  test("listing sorts by the instant saved, not the text of the timestamp", () => {
    const at = (slug, updated_at) => ({ slug, text: JSON.stringify({ ...readyDraft(), slug, updated_at }) });
    // 10:00+02:00 is 08:00Z: an hour older than 09:00Z, though it sorts after it as text
    const list = listDrafts([
      at("offset-older", "2026-11-29T10:00:00+02:00"),
      at("utc-newer", "2026-11-29T09:00:00Z"),
      at("west-newest", "2026-11-29T05:30:00-05:00"),
      at("no-date", "sometime"),
      at("empty-date", ""),
      { slug: "broken", text: "{" },
    ]);
    assert.deepEqual(list.map((x) => x.slug), ["west-newest", "utc-newer", "offset-older", "empty-date", "no-date", "broken"]);
    // same instant, different text: ties go by slug
    const tie = listDrafts([at("b", "2026-11-29T10:00:00+02:00"), at("a", "2026-11-29T08:00:00.000Z")]);
    assert.deepEqual(tie.map((x) => x.slug), ["a", "b"]);
  });
});

describe("an audit-led mode: security", () => {
  test("security is built; the planned modes are the rest; security is audit-led", () => {
    assert.ok(MODES_BUILT.includes("security"));
    assert.ok(!MODES_PLANNED.includes("security"));
    assert.deepEqual(MODES_AUDIT, ["security"]);
    assert.deepEqual(AUDIT_STAGES, ["scope", "doors", "finders", "merged", "second-readers", "written", "stored"]);
  });

  test("an audit draft at every stage is clean", () => {
    for (const stage of AUDIT_STAGES) {
      const r = run(auditDraft(stage));
      assert.deepEqual(r.errors, [], stage);
      assert.deepEqual(r.warnings, [], stage);
    }
    assert.deepEqual(run(auditReadyDraft()).errors, []);
  });

  test("a draft an older plugin saved with mode security (Stop here) still opens", () => {
    const d = openingDraft();
    d.mode = "security";
    const r = run(d);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });

  test("the run folder is the findings store's, never somewhere else", () => {
    for (const bad of ["relative/runs/x", "/repo/.logbook/map/runs/x", "/home/sam/.logbook/security/www.example.test/reports/x", "/home/sam/.logbook/security/www.example.test/reports/runs/../x"]) {
      const d = auditDraft();
      d.audit.run = bad;
      assert.deepEqual(keys(run(d).errors), ["invalid-value audit.run"], bad);
    }
  });

  test("the draft holds no finding: findings stay in the run folder", () => {
    const d = auditDraft("stored");
    d.audit.findings = [{ id: "reports-api/x", title: "A member can read another team's reports" }];
    assert.deepEqual(keys(run(d).errors), ["findings-in-draft audit.findings"]);
    const top = auditDraft("stored");
    top.findings = [];
    assert.deepEqual(keys(run(top).errors), ["findings-in-draft findings"]);
  });

  test("the audit record is a closed set of keys: nothing else, so no finding text, can be put in it", () => {
    const d = auditDraft("stored");
    d.audit.notes = "A member can read another team's reports";
    assert.deepEqual(keys(run(d).errors), ["findings-in-draft audit.notes"]);
    const lane = auditDraft("finders");
    lane.audit.lanes[0].title = "reports-api lets any member export";
    lane.audit.batches = [{ id: "batch-1", done: false, findings: ["reports-api/x"] }];
    assert.deepEqual(keys(run(lane).errors).sort(), ["findings-in-draft audit.batches[0].findings", "findings-in-draft audit.lanes[0].title"]);
    const cov = auditDraft("written");
    cov.audit.coverage.partly = ["reports-api"];
    assert.deepEqual(keys(run(cov).errors), ["findings-in-draft audit.coverage.partly"]);
  });

  test("every value has a strict form, so no sentence fits in one: lane and batch ids, the server, the start time", () => {
    const sentence = "A member can read another team's reports";
    const d = auditDraft("second-readers");
    d.audit.lanes[0].id = sentence;
    d.audit.batches[0].id = "Batch One";
    d.audit.server = sentence;
    d.audit.started_at = sentence;
    assert.deepEqual(keys(run(d).errors).sort(), ["invalid-value audit.batches[0].id", "invalid-value audit.lanes[0].id", "invalid-value audit.server", "invalid-value audit.started_at"]);
    for (const server of ["https://www.example.test/api/mcp", "https://user:pw@www.example.test", "ftp://www.example.test", "https://www.example.test?k=1"]) {
      const e = auditDraft("scope");
      e.audit.server = server;
      assert.deepEqual(keys(run(e).errors), ["invalid-value audit.server"], server);
    }
    const ok = auditDraft("scope");
    ok.audit.server = "http://localhost:3000";
    assert.deepEqual(run(ok).errors, []);
  });

  test("closer_runs: the run ids of the Look closer runs made in this session, nothing else", () => {
    const d = auditDraft("stored");
    d.status = "asking";
    d.audit.closer_runs = ["20261219T110000Z-logbook-audit-9c1d"];
    assert.deepEqual(run(d).errors, []);
    d.audit.closer_runs = ["a closer look at reports-api/x", "20261219T110000Z-logbook-audit-9c1d", "20261219T110000Z-logbook-audit-9c1d"];
    assert.deepEqual(keys(run(d).errors).sort(), ["duplicate-id audit.closer_runs[2]", "invalid-value audit.closer_runs[0]"]);
    d.audit.closer_runs = "20261219T110000Z-logbook-audit-9c1d";
    assert.deepEqual(keys(run(d).errors), ["invalid-value audit.closer_runs"]);
  });

  test("its shape: stage, lanes, batches, coverage, board, commit", () => {
    const d = auditDraft("written");
    d.audit.stage = "lanes";
    d.audit.lanes = [{ id: "", done: "yes" }];
    d.audit.coverage = { checked: 7, total: 6 };
    d.audit.board = "Reports Board";
    d.audit.commit = "not-a-sha";
    assert.deepEqual(keys(run(d).errors).sort(), [
      "invalid-value audit.board",
      "invalid-value audit.commit",
      "invalid-value audit.coverage",
      "invalid-value audit.lanes[0].done",
      "invalid-value audit.lanes[0].id",
      "invalid-value audit.stage",
    ]);
  });

  test("the merge waits for every finder, and the join for every second reader", () => {
    assert.deepEqual(keys(run(auditDraft("merged", { lanesDone: false })).errors), ["incomplete audit.lanes"]);
    assert.deepEqual(keys(run(auditDraft("written", { batchesDone: false })).errors), ["incomplete audit.batches"]);
    assert.deepEqual(run(auditDraft("finders", { lanesDone: false })).errors, []);
    const none = auditDraft("finders");
    none.audit.lanes = [];
    assert.deepEqual(keys(run(none).errors), ["incomplete audit.lanes"]);
  });

  test("triage, the plan and filing come only after the run is in the store", () => {
    const d = auditDraft("written");
    d.status = "asking";
    assert.deepEqual(keys(run(d).errors), ["incomplete audit.stage"]);
    const none = auditDraft("stored");
    none.status = "asking";
    delete none.audit;
    assert.deepEqual(keys(run(none).errors), ["incomplete audit"]);
    const ok = auditDraft("stored");
    ok.status = "asking";
    assert.deepEqual(run(ok).errors, []);
  });

  test("an audit belongs to an audit-led mode", () => {
    const d = readyDraft();
    d.audit = auditDraft().audit;
    assert.deepEqual(keys(run(d).errors), ["invalid-value audit"]);
  });

  test("each fix log names the findings it closes, by fingerprint, each in one log", () => {
    const d = auditReadyDraft();
    d.plan.logs[0].closes = [];
    assert.deepEqual(keys(run(d).errors), ["incomplete plan.logs[0].closes"]);
    d.plan.logs[0].closes = ["lib/reports.ts line 40"];
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.logs[0].closes[0]"]);
    const twice = auditReadyDraft();
    twice.plan.logs.push({ ...structuredClone(twice.plan.logs[0]), key: "second-fix" });
    assert.deepEqual(keys(run(twice).errors), ["duplicate-id plan.logs[1].closes[0]"]);
    const feature = readyDraft();
    feature.plan.logs[0].closes = ["access-control:lib/reports.ts#loadReports"];
    assert.deepEqual(keys(run(feature).errors), ["invalid-value plan.logs[0].closes"]);
  });

  test("a log that writes down why findings are not a problem names them in not_a_problem, and closes nothing", () => {
    const d = auditReadyDraft();
    d.plan.logs.push({ ...structuredClone(d.plan.logs[0]), key: "note-public-share", closes: [], not_a_problem: ["access-control:app/share/[token]/page.tsx#SharePage"] });
    assert.deepEqual(run(d).errors, []);
    d.plan.logs[1].not_a_problem = [];
    assert.deepEqual(keys(run(d).errors), ["incomplete plan.logs[1].closes"]);
    d.plan.logs[1].not_a_problem = ["the share page"];
    assert.deepEqual(keys(run(d).errors), ["invalid-value plan.logs[1].not_a_problem[0]"]);
    d.plan.logs[1].not_a_problem = [d.plan.logs[0].closes[0]];
    assert.deepEqual(keys(run(d).errors), ["duplicate-id plan.logs[1].not_a_problem[0]"]);
    const noCloses = auditReadyDraft();
    noCloses.plan.logs.push({ ...structuredClone(noCloses.plan.logs[0]), key: "note-public-share", not_a_problem: ["access-control:app/share/[token]/page.tsx#SharePage"] });
    delete noCloses.plan.logs[1].closes;
    assert.deepEqual(run(noCloses).errors, []);
    const feature = readyDraft();
    feature.plan.logs[0].not_a_problem = ["access-control:lib/reports.ts#loadReports"];
    assert.deepEqual(keys(run(feature).errors), ["invalid-value plan.logs[0].not_a_problem"]);
  });

  test("at most one documentation log: a second log naming not-a-problem findings is refused", () => {
    const d = auditReadyDraft();
    const doc = (key, fp) => ({ ...structuredClone(d.plan.logs[0]), key, closes: [], not_a_problem: [fp] });
    d.plan.logs.push(doc("note-public-share", "access-control:app/share/[token]/page.tsx#SharePage"));
    assert.deepEqual(run(d).errors, []);
    d.plan.logs.push(doc("note-public-feed", "access-control:app/feed/route.ts#GET"));
    assert.deepEqual(keys(run(d).errors), ["duplicate-id plan.logs[2].not_a_problem"]);
  });
});

describe("resumePoint: where a session goes on", () => {
  const next = (d) => resumePoint(d).next;

  test("an interview-led draft follows its status", () => {
    const d = readyDraft();
    assert.equal(next({ ...d, status: "understanding" }), "understanding");
    assert.equal(next({ ...d, status: "reading" }), "reading");
    assert.equal(next({ ...d, status: "asking" }), "questions");
    assert.equal(next({ ...d, status: "drafting" }), "plan");
    assert.equal(next(d), "filing");
    assert.equal(next({ ...d, status: "filed" }), "done");
  });

  test("an audit goes on from the stage it reached, not from the start", () => {
    assert.equal(next(auditDraft("scope")), "doors");
    assert.equal(next(auditDraft("doors")), "finders");
    assert.equal(next(auditDraft("merged")), "second-readers");
    assert.equal(next(auditDraft("written")), "store");
    assert.equal(next(auditDraft("stored")), "findings");
    const reading = auditDraft();
    delete reading.audit;
    assert.equal(next(reading), "reading");
  });

  test("after the finders finished, the merge; with a finder still out, only that lane", () => {
    assert.equal(next(auditDraft("finders")), "merge");
    const r = resumePoint(auditDraft("finders", { lanesDone: false }));
    assert.equal(r.next, "finders");
    assert.deepEqual(r.lanes, ["session-routes"]);
    const b = resumePoint(auditDraft("second-readers", { batchesDone: false }));
    assert.deepEqual([b.next, b.batches], ["second-readers", ["batch-1"]]);
    assert.equal(next(auditDraft("second-readers")), "join");
  });

  test("triage, then the plan and filing as for any mode", () => {
    const d = auditDraft("stored");
    assert.equal(next({ ...d, status: "asking" }), "triage");
    assert.equal(next({ ...d, status: "drafting" }), "plan");
    assert.equal(next(auditReadyDraft()), "filing");
    assert.equal(resumePoint(auditDraft("finders")).run, AUDIT_RUN);
  });

  test("a resumed triage gets the closer-look runs back, to select its findings by", () => {
    const d = auditDraft("stored");
    d.status = "asking";
    assert.deepEqual(resumePoint(d).closer_runs, []);
    d.audit.closer_runs = ["20261219T110000Z-logbook-audit-9c1d"];
    assert.deepEqual(resumePoint(d).closer_runs, ["20261219T110000Z-logbook-audit-9c1d"]);
    assert.equal(resumePoint(readyDraft()).closer_runs, undefined);
  });
});
