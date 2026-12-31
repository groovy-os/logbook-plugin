// The rules of a project session: the draft it keeps, the plan made from it, the
// briefs as people write them, and the session read back from Logbook.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODES_BUILT, checkDraft, resumePoint } from "../draft-rules.mjs";
import {
  LIMITS, briefsOf, buildOrder, buildPlan, checkPlan, checklist, cleanBody, cleanLine, contentDigest, draftFromPlan, fullBrief, merge, ownBrief,
  planDigest, planTable, projectRef, projectSlug, readBrief, readSession, sessionText, withLines,
} from "../project-rules.mjs";
import { PLAN_SHAPE, PROJECT_PAGE, anyPlan, anySession, auditReadyDraft, brief, chance, openingDraft, projectDraft, projectFiles, readyDraft } from "./fixtures.mjs";

const check = (d) => checkDraft(JSON.stringify(d));
const errorsOf = (d) => check(d).errors.map((e) => `${e.key}: ${e.message}`);
const labels = ["backend", "front-end"];
const forward = (d = projectDraft(), files = projectFiles(), over = {}) => {
  const { errors, unwritten, ...rest } = checkPlan(d, files, { forward: true, labels, done: "Anyone can rent a plot.", items: checklist(PROJECT_PAGE), ...over });
  return { ...rest, errors: [...errors, ...unwritten] };
};
const only = (list, words) => {
  assert.equal(list.length, 1, JSON.stringify(list, null, 1));
  assert.match(list[0], words);
};
const change = (make, edit) => {
  const d = make();
  edit(d);
  return d;
};

describe("a project's draft", () => {
  test("several epics, each log under its own, waiting across epics", () => {
    assert.ok(MODES_BUILT.includes("project"));
    assert.deepEqual(check(projectDraft()), { errors: [], warnings: [] });
  });

  test("a log under an epic that isn't there, and a key used twice, are named", () => {
    only(errorsOf(change(projectDraft, (d) => (d.plan.logs[1].epic = "nowhere"))), /"Hold a plot" is under the epic "nowhere"/);
    only(errorsOf(change(projectDraft, (d) => (d.plan.logs[1].key = "booking"))), /key "booking" is used twice/);
    // each key is a file's name, and on a Mac Table.md is table.md
    only(errorsOf(change(projectDraft, (d) => (d.plan.logs[1].key = "Table"))), /"Table" and "table" differ only in capitals/);
  });

  test("a question without what was read, or why the code can't settle it, is refused; one that says neither where nor what was searched is warned of", () => {
    for (const line of ["read", "open_because"]) {
      for (const empty of [undefined, "", " "]) only(errorsOf(JSON.parse(JSON.stringify(change(projectDraft, (d) => (d.questions[1][line] = empty))))), new RegExp(`questions\\[1\\]\\.${line}`));
    }
    const warned = (read) => check(change(projectDraft, (d) => (d.questions[1].read = read))).warnings.map((w) => w.code);
    for (const read of ["db/001.sql:3", "the talk on LOG-12", "harness #4", 'searched all files for "refund": nothing']) assert.deepEqual(warned(read), [], read);
    assert.deepEqual(warned("the code"), ["question-unevidenced"]);
  });

  test("in every other session those two lines may be left out, and change nothing", () => {
    for (const make of [readyDraft, auditReadyDraft, openingDraft]) {
      const r = check(make());
      assert.deepEqual(r.errors, []);
      assert.ok(!r.warnings.some((w) => /^question/.test(w.code)));
    }
    assert.deepEqual(errorsOf(change(readyDraft, (d) => Object.assign(d.questions[0], { read: "lib/billing.ts:88", open_because: "nothing says who" }))), []);
    only(errorsOf(change(readyDraft, (d) => (d.questions[0].read = ""))), /questions\[0\]\.read/);
  });

  test("a circle of blockers across epics is refused, by the logs' titles", () => {
    only(errorsOf(change(projectDraft, (d) => (d.plan.logs[0].blocked_by = [3]))), /circle: .*"Bookings table" → "Pay for a plot" → "Hold a plot" → "Bookings table"/);
  });

  test("PRJ-4 is a project, never a log: not a source, not a blocker, not a filed ref", () => {
    only(errorsOf({ ...openingDraft(), source: "PRJ-4" }), /PRJ-4 is a project, not a log; plan it with \/logbook:ideate project PRJ-4/);
    only(errorsOf(change(readyDraft, (d) => (d.filed = { epic: "PRJ-4", logs: [] }))), /filed.epic/);
    only(errorsOf(change(readyDraft, (d) => (d.filed = { epic: null, logs: [{ key: "a", ref: "PRJ-4" }] }))), /filed.logs\[0\].ref/);
    assert.deepEqual(errorsOf({ ...openingDraft(), source: "LOG-4" }), []);
  });

  test("the project's own keys belong to a project's draft only", () => {
    assert.match(errorsOf({ ...readyDraft(), project: { ref: "PRJ-4", board: "plots" } }).join(), /only mode project plans a project/);
    assert.match(errorsOf(change(readyDraft, (d) => (d.plan.epics = []))).join(), /use plan.epic/);
    assert.match(errorsOf({ ...projectDraft(), project: null }).join(), /records its project/);
    assert.deepEqual(errorsOf({ ...projectDraft(), project: { ref: "PRJ-4", board: "plots" } }), ['project.server: missing "project.server"']);
    assert.match(errorsOf(change(projectDraft, (d) => (d.project.note = "x"))).join(), /project holds only/);
    assert.match(errorsOf(change(projectDraft, (d) => (d.project.ref = "LOG-4"))).join(), /project.ref/);
    assert.match(errorsOf(change(projectDraft, (d) => (d.plan.epic = { key: "e", title: "E", summary: "s" }))).join(), /its epics are in plan.epics/);
  });

  test("drafts saved before there were projects are as valid as they were, and go on where they did", () => {
    for (const d of [readyDraft(), openingDraft(), auditReadyDraft()]) assert.deepEqual(check(d), { errors: [], warnings: [] });
    assert.deepEqual(resumePoint(readyDraft()), { status: "ready", mode: "feature", next: "filing" });
    assert.equal(resumePoint(auditReadyDraft()).next, "filing");
    assert.deepEqual(resumePoint(projectDraft()), { status: "drafting", mode: "project", next: "project", project: "PRJ-4", board: "plots" });
  });

  test("a circle in a feature's draft is still told by place", () => {
    assert.match(errorsOf(change(readyDraft, (d) => (d.plan.logs[0].blocked_by = [1]))).join(), /circle: 0 → 1 → 0/);
  });

  test("open questions have keys, each its own", () => {
    only(errorsOf(change(projectDraft, (d) => (d.questions[1].key = "same-plot"))), /question key "same-plot" is used twice/);
    only(errorsOf(change(projectDraft, (d) => delete d.questions[1].key)), /questions\[1\].key/);
    assert.deepEqual(errorsOf(readyDraft()), []); // a feature's questions have none
  });
});

describe("names", () => {
  test("a project's ref in the forms people type; a log's ref is not one", () => {
    for (const x of ["PRJ-4", "prj-4", " Prj-4 ", "4"]) assert.equal(projectRef(x), "PRJ-4");
    for (const x of ["LOG-4", "PRJ-0", "PRJ-", "PRJ-4x", "", null, "the shop"]) assert.equal(projectRef(x), null);
  });
  test("a project has one folder per board, at most 60 characters", () => {
    assert.equal(projectSlug("plots", "PRJ-4"), "plots-prj-4");
    const boards = ["x".repeat(64), "x".repeat(63), `${"x".repeat(53)}-y-z`, `${"x".repeat(53)}-y`, "a--b", "a-b", "a---b", "a-b-", "a"];
    const slugs = [...boards.map((b) => projectSlug(b, "PRJ-12")), projectSlug("a-b", "PRJ-12", "https://logbook.acme.test"), projectSlug("a-b", "PRJ-12", "https://other.acme.test")];
    for (const slug of slugs) {
      assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(slug.length <= 60);
    }
    assert.equal(new Set(slugs).size, slugs.length, "two boards, or two servers, share a folder");
    assert.equal(projectSlug("a-b", "PRJ-12"), "a-b-prj-12");
  });
});

describe("what a session sends", () => {
  test("a key takes the place of the draft's; + adds, or changes what has that key or id", () => {
    const { draft, errors } = merge(projectDraft(), {
      status: "asking",
      "+said": ["More."],
      "+questions": [{ key: "price", answer: "By size" }, { key: "new", text: "?" }],
      "+readiness": [{ id: "limits", state: "person" }],
      "+logs": [{ key: "hold", size: "S" }],
      "+epics": [{ key: "third", title: "T", summary: "s" }],
    });
    assert.deepEqual(errors, []);
    assert.equal(draft.status, "asking");
    assert.deepEqual(draft.said, ["More."]);
    assert.deepEqual(draft.questions.map((q) => [q.key, q.answer]), [["same-plot", "First to pay"], ["price", "By size"], ["new", undefined]]);
    assert.deepEqual(draft.readiness.map((r) => [r.id, r.state, r.evidence]).find(([id]) => id === "limits"), ["limits", "person", "One price for every plot."]);
    assert.deepEqual([draft.plan.logs[1].size, draft.plan.logs[1].title, draft.plan.logs.length, draft.plan.epics.length], ["S", "Hold a plot", 4, 3]);
  });
  test("a key that is mistyped, or not the session's to write, is refused by name", () => {
    for (const k of ["readyness", "project", "filed", "slug", "+title", "+plan", "-said"]) only(merge(projectDraft(), { [k]: [] }).errors, new RegExp(`"${k.replace("+", "\\+")}" is not a key`));
  });
  test("a log names what it waits for by key; one that isn't there is named", () => {
    const { draft } = merge(projectDraft(), { "+logs": [{ key: "page", blocked_by: ["table", "hold"] }] });
    assert.deepEqual(draft.plan.logs[2].blocked_by, [0, 1]);
    only(merge(projectDraft(), { "+logs": [{ key: "page", blocked_by: ["tabel"] }] }).errors, /"Free plots page".*waits for "tabel"/);
  });
  test("the same words sent again, as after a stop, are there once", () => {
    const patch = { "+said": ["More."], "+risks": [{ level: "info", note: "x" }] };
    const once = merge(projectDraft(), patch).draft;
    assert.deepEqual(merge(once, patch).draft, once);
  });
  test("a log is dropped by its key, and what waits for the others still does", () => {
    const { draft, errors } = merge(projectDraft(), { "+logs": [{ key: "pay", blocked_by: ["hold"] }], "-logs": ["page"] });
    assert.deepEqual(errors, []);
    assert.deepEqual(draft.plan.logs.map((l) => [l.key, l.blocked_by]), [["table", []], ["hold", [0]], ["pay", [1]]]);
    only(merge(projectDraft(), { "-logs": ["page"] }).errors, /"Pay for a plot" \(pay\) waits for "page", and the plan has no log with that key/);
    only(merge(projectDraft(), { "-epics": ["sight"] }).errors, /has no "sight"/);
  });
  test("the first log of a session makes the plan", () => {
    const { draft } = merge({ ...projectDraft(), plan: null }, { "+epics": [{ key: "a", title: "A", summary: "a" }] });
    assert.deepEqual(draft.plan, { epic: null, epics: [{ key: "a", title: "A", summary: "a" }], logs: [] });
  });
});

describe("a brief, as people write it", () => {
  const styles = {
    "hash headings": (n, x) => `## ${n}\n${x}`,
    "one hash, no space, a colon": (n, x) => `#${n}:\n${x}`,
    "closed hashes": (n, x) => `### ${n} ###\n\n${x}`,
    "a bold line": (n, x) => `**${n}**\n\n${x}`,
    "a bold line with a colon inside": (n, x) => `**${n}:** ${x}`,
    "a bullet that starts bold": (n, x) => `- **${n}**: ${x}`,
    "underlined": (n, x) => `${n}\n=====\n${x}`,
    "underlined with dashes": (n, x) => `${n}\n---\n\n${x}`,
    "numbered, bold in a heading, capitals": (n, x) => `## 3. **${n.toUpperCase()}** (ideate)\n${x}`,
    "Windows line ends": (n, x) => `## ${n}\r\n${x}\r\n`,
  };
  for (const [name, style] of Object.entries(styles)) {
    test(name, () => {
      const text = brief().split(/^## /m).filter(Boolean).map((part) => {
        const [head, ...rest] = part.split("\n");
        return style(head, rest.join("\n").trim());
      }).join("\n\n");
      const files = { ...projectFiles(), briefs: { ...projectFiles().briefs, table: text } };
      assert.deepEqual(forward(projectDraft(), files).errors, []);
      assert.match(buildPlan(projectDraft(), files).logs[0].problem, /^Two people can rent the same plot\.$/);
    });
  }
  test("words in any script fill a section; an empty one, a comment, TBD and a bare N/A don't", () => {
    for (const [words, ok] of [["借りる人が二人いる。", true], ["شخصان يستأجران نفس القطعة", true], ["Две семьи", true], ["", false], ["<!-- what is broken -->", false], ["<!--\nwhat is\nbroken\n-->", false], ["TBD", false], ["N/A", false], ["…", false]]) {
      const { errors } = forward(projectDraft(), { ...projectFiles(), briefs: { ...projectFiles().briefs, hold: brief(words) } });
      if (ok) assert.deepEqual(errors, [], words);
      else only(errors, /Log "Hold a plot" \(hold\): its brief says nothing under Problem /);
    }
  });
  test("a heading in a code fence is code, and one the template doesn't have belongs to the section it is in", () => {
    const { found } = readBrief("## Problem\nOne.\n```md\n## Out of scope\nnot this\n```\n### Why now\nTwo.\n\n## Out of scope\nThis.");
    assert.match(found.get("problem"), /One\.[^]*not this[^]*Why now\nTwo\./);
    assert.equal(found.get("scope").trim(), "This.");
  });
  test("a comment hides only itself: the words after it count, and one in code is code", () => {
    const problem = (text) => readBrief(`## Problem\n${text}\n## Out of scope\nThis.`);
    for (const [text, shown] of [
      ["<!-- why\n## Test plan\n--> Two people rent one plot.", "Two people rent one plot."],
      ["Two <!-- or three --> people <!-- a\nb --> rent <!-- c --> it.", "Two people rent it."],
      ["The page leaves a `<!--` behind.", "The page leaves a `<!--` behind."],
      ["The marker ``<!-- `x` -->`` stays.", "The marker ``<!-- `x` -->`` stays."],
      ["A lone ` and then <!-- this --> goes.", "A lone ` and then goes."],
      ["<!-- `code -->` Here.", "` Here."],
      ["Leave `code that\ngoes on <!-- over` lines.", "Leave `code that goes on <!-- over` lines."],
      ["- A list, `code <!-- that\n  goes on` there.", "- A list, `code <!-- that goes on` there."],
      ["Leave `code that\ngoes on\n<!-- over` three.", "Leave `code that goes on <!-- over` three."],
      ["A lone ` here.\n\nAnd <!-- this ` --> goes.", "A lone ` here. And goes."], // its partner is in another paragraph
    ]) {
      const { found, unclosed } = problem(text);
      assert.deepEqual([found.get("problem").replace(/\s+/g, " ").trim(), found.get("scope")?.trim(), found.has("tests"), unclosed], [shown, "This.", false, null], text);
    }
  });
  test("a fence or a comment that never ends would swallow what follows, and is named", () => {
    for (const [end, what] of [["\n```\ncode", "code fence"], ["\n<!-- note", "comment"]]) {
      const { errors } = forward(projectDraft(), { ...projectFiles(), briefs: { ...projectFiles().briefs, pay: brief() + end } });
      only(errors, new RegExp(`"Pay for a plot" \\(pay\\): its brief opens a ${what} and never closes it`));
    }
  });

  test("the whole brief: the criteria, the touches, the project's rules and the assumptions come from the draft", () => {
    const d = projectDraft();
    const whole = buildPlan(d, projectFiles()).logs.find((l) => l.key === "pay").description;
    assert.match(whole, /\n\n## Size \/ risk tier\n\*\*Tier:\*\* M\n\n## Problem\nPeople promise to pay and don't\./);
    assert.match(whole, /## Acceptance criteria\n- \[ \] Pay for a plot: someone can see it happened\n\n## Touches\n\*\*acme\/plots\*\*\n- `lib\/plots.ts` — changed \(renting has no lock today\)/);
    assert.match(whole, /## Rules for the whole project\n- \*\*Limits:\*\* One price for every plot\.\n- \*\*May change:\*\* [^\n]+\n- \*\*Must not change:\*\* The chair can still rent out a plot by hand\./);
    assert.match(whole, /## Assumptions\n- One price for every plot, until the committee decides\.$/);
    // an assumption that names its logs is in those only
    assert.match(buildPlan(d, projectFiles()).logs[0].description, /## Assumptions\nNone: every decision was made in the session\.$/);
  });
  test("every brief, an epic's too, begins with where the rest of the project is written down", () => {
    const first = "**Read first:** `project-spec.md` on the project PRJ-4: what is built in all, how the parts fit, and what was decided for every log. Logbook's tool `get_project` gives it: `{\"board\":\"plots\",\"project\":\"PRJ-4\",\"spec\":\"project-spec.md\"}`. Without that tool, ask whoever gave you this for the text. Nobody to ask: build from this brief alone, guess nothing about the rest, and note on the log that you built it without the project's spec.";
    const [d, files] = [projectDraft(), projectFiles()];
    const plan = buildPlan(d, files);
    for (const x of [...plan.logs, ...plan.epics]) assert.deepEqual(x.description.split("\n\n")[0], first, x.key);
    // an epic nobody wrote a brief for has what the plan says of it, and is given back as having none
    assert.deepEqual(plan.epics.map((e) => e.description.split("\n\n").slice(1).join("\n\n")), d.plan.epics.map((e) => e.overview));
    assert.deepEqual(briefsOf(d, plan), files.briefs);
    const own = { ...files, briefs: { ...files.briefs, site: "The site only shows; booking decides." } };
    assert.equal(buildPlan(d, own).epics.find((e) => e.key === "site").description, `${first}\n\nThe site only shows; booking decides.`);
    assert.deepEqual(briefsOf(d, buildPlan(d, own)), own.briefs);
    // and there is one such line, also in a brief that came with it in other words
    const older = "**Read first:** `project-spec.md` on the project PRJ-4. Ask for it.\n\nThe site only shows.";
    assert.equal(buildPlan(d, { ...files, briefs: { ...files.briefs, site: older } }).epics.find((e) => e.key === "site").description, `${first}\n\nThe site only shows.`);
  });
  test("read back, a brief is what was written, whatever style it has", () => {
    const d = projectDraft();
    const l = d.plan.logs[3];
    for (const own of [brief(), `${brief()}\n\n## Assumptions\nMy own words.`, "Just text.", "## Size\nM, one table."]) {
      assert.equal(ownBrief(d, l, fullBrief(d, l, own)), own);
      assert.equal(fullBrief(d, l, ownBrief(d, l, fullBrief(d, l, own))), fullBrief(d, l, own));
    }
    assert.equal(fullBrief(d, l, " \n"), "");
  });
  test("a brief with criteria of its own must have the log's, however they are wrapped or marked", () => {
    const d = change(projectDraft, (x) => (x.plan.logs[0].acceptance = ["A second booking of a plot is refused, with a message that names the plot"]));
    const withCriteria = (text) => ({ ...projectFiles(), briefs: { ...projectFiles().briefs, table: `${brief()}\n\n## Acceptance criteria\n${text}` } });
    for (const text of ["- [ ] A second booking of a plot is refused, with a message that names the plot", "1. A **second** booking of a plot is refused,\n   with a message that\n   names the plot.", "* [x] a second booking of a plot is refused, with a message that names the plot"]) assert.deepEqual(forward(d, withCriteria(text)).errors, []);
    only(forward(d, withCriteria("- A second booking is refused")).errors, /"Bookings table" \(table\): the Acceptance criteria in its brief lack "A second booking of a plot/);
  });
});

describe("the plan", () => {
  test("logs come after what they wait for, and epics in the order of their first log", () => {
    assert.deepEqual(buildOrder([{ blocked_by: [2] }, { blocked_by: [] }, { blocked_by: [1] }]), [1, 2, 0]);
    const d = change(projectDraft, (x) => {
      x.plan.logs = [x.plan.logs[3], x.plan.logs[2], x.plan.logs[1], x.plan.logs[0]].map((l, _, all) => ({ ...l, blocked_by: { table: [], hold: ["table"], page: ["hold"], pay: ["hold", "page"] }[l.key].map((k) => all.findIndex((y) => y.key === k)) }));
      x.plan.epics.reverse();
    });
    const plan = buildPlan(d, projectFiles());
    assert.deepEqual(plan.logs.map((l) => [l.key, l.blocked_by]), [["table", []], ["hold", ["table"]], ["page", ["hold"]], ["pay", ["hold", "page"]]]);
    assert.deepEqual(plan.epics.map((e) => e.key), ["booking", "site"]);
    assert.deepEqual(planTable(plan), ["Booking", "   1  M   Bookings table", "   2  M   Hold a plot  (after 1)", "The site", "   3  M   Free plots page  (after 2)", "   4  M   Pay for a plot  (after 2, 3)"]);
  });
  test("only unanswered questions are on it, with the recommendation and why", () => {
    assert.deepEqual(buildPlan(projectDraft()).questions, [{ key: "price", text: "One price, or by size?", options: ["One price", "By size"], recommendation: "One price", reason: "Plots have no sizes today.\n\nRead: the plots table (db/001.sql:3)\n\nWhy the code can't settle it: a price for all and a price by size would both fit it" }]);
  });
  test("a question's two lines come back out of a plan; one without them, or with one, stays the same plan", () => {
    const had = projectDraft();
    const plan = buildPlan(had, projectFiles());
    const [q] = draftFromPlan(had, plan).questions;
    assert.deepEqual([q.reason, q.read, q.open_because], [had.questions[1].reason, had.questions[1].read, had.questions[1].open_because]);
    for (const over of [{ read: undefined }, { open_because: undefined }, { read: undefined, open_because: undefined }]) {
      const older = JSON.parse(JSON.stringify(change(projectDraft, (d) => Object.assign(d.questions[1], over))));
      const now = withLines(older);
      assert.ok(now.questions.every((x) => x.read && x.open_because));
      assert.equal(contentDigest(now, projectFiles()), contentDigest(older, projectFiles()));
      const built = buildPlan(now, projectFiles());
      assert.ok(!built.questions[0].reason.includes("Not written down"));
      assert.equal(planDigest(buildPlan(draftFromPlan(now, built), projectFiles())), planDigest(built));
    }
  });
  test("a criterion wrapped over lines is one task, word for word, and the overview lists the same ones", () => {
    const d = change(projectDraft, (x) => (x.plan.logs[0].acceptance = ["The page says\n  who has\tthe plot"]));
    const [l] = buildPlan(d, projectFiles()).logs;
    assert.deepEqual(l.tasks, ["The page says who has the plot"]);
    assert.match(l.overview, /\*\*Done when\*\*\n- The page says who has the plot$/);
  });
  test("a second repository is linked on every log, so each says where it is built", () => {
    const d = change(projectDraft, (x) => (x.plan.logs[3].repo = "acme/plots-mac"));
    assert.deepEqual(buildPlan(d).logs.map((l) => l.links[0].value), ["https://github.com/acme/plots", "https://github.com/acme/plots", "https://github.com/acme/plots", "https://github.com/acme/plots-mac"]);
    assert.deepEqual(buildPlan(projectDraft()).logs.map((l) => l.links), [[], [], [], []]);
  });
  test("no model is chosen, and one that is there is kept", () => {
    assert.ok(buildPlan(projectDraft()).logs.every((l) => !("model" in l) && !("model_class" in l)));
    assert.equal(buildPlan(change(projectDraft, (d) => (d.plan.logs[0].model_class = "light"))).logs[0].model_class, "light");
  });
  test("a plan read back has the fingerprint of the one that was sent, and any change another", () => {
    const sent = buildPlan(projectDraft(), projectFiles());
    const stored = structuredClone(sent);
    for (const l of stored.logs) Object.assign(l, { model: null, model_class: null, effort: null });
    assert.equal(planDigest(stored), planDigest(sent));
    for (const edit of [(p) => (p.logs[0].tasks[0] += "."), (p) => (p.logs[1].model_class = "light"), (p) => p.logs.reverse(), (p) => (p.questions[0].reason = "x"), (p) => p.jobs.push({ name: "Final review" }), (p) => (p.epics[0].overview = "")]) {
      assert.notEqual(planDigest(change(() => structuredClone(stored), edit)), planDigest(sent), String(edit));
    }
  });
});

describe("before it is put forward", () => {
  test("a whole plan has nothing to fix, and its open question is said aloud", () => {
    const { errors, warnings } = forward();
    assert.deepEqual(errors, []);
    only(warnings, /^Still open: One price, or by size\? Without an answer: One price$/);
  });
  const cases = [
    ["an XL log", (d) => (d.plan.logs[1].size = "XL"), /^Log "Hold a plot" \(hold\) is XL/],
    ["no criteria", (d) => (d.plan.logs[1].acceptance = []), /^Log "Hold a plot" \(hold\) has no acceptance criteria/],
    ["the same criterion twice", (d) => d.plan.logs[1].acceptance.push("hold a plot: someone can see it happened."), /^Log "Hold a plot" \(hold\) has the same criterion twice/],
    ["no part of the code", (d) => (d.plan.logs[1].touches = []), /^Log "Hold a plot" \(hold\) names no part of the code/],
    ["no overview", (d) => (d.plan.logs[1].overview = ""), /^Log "Hold a plot" \(hold\) has no overview/],
    ["an epic without logs", (d) => d.plan.epics.push({ key: "later", title: "Later", summary: "s", overview: "o" }), /^Epic "Later" \(later\) has no logs/],
    ["an epic without an overview", (d) => delete d.plan.epics[0].overview, /^Epic "Booking" \(booking\) has no overview/],
    ["a label the board doesn't have", (d) => (d.plan.logs[1].labels = ["Back End"]), /^Log "Hold a plot" \(hold\): the board has no label "back-end"\. It has backend, front-end/],
    ["an item still open", (d) => (d.readiness[0] = { ...d.readiness[0], state: "open" }), /^"What done looks like" is still open/],
    ["an item of the checklist that was left out", (d) => (d.readiness = d.readiness.filter((r) => !["limits", "cannot-be-undone"].includes(r.id))), /^The checklist lacks "Limits" \(limits\), "Guesses that can't be undone" \(cannot-be-undone\): add each/],
    ["no checklist at all", (d) => (d.readiness = []), /^The checklist lacks "What done looks like" \(done-statement\).*\(needs-a-person\)/],
    ["an assumption no log has", (d) => (d.assumptions[0].logs = []), /^The assumption "One price.*is in no log/],
    ["an open question whose item is assumed, and nowhere what", (d) => (d.assumptions = []), /^Question "price" is open and "Limits" is assumed, but no assumption says what is built meanwhile: add one to assumptions with "readiness": "limits"/],
    ["a summary over the limit", (d) => (d.plan.logs[1].summary = "x".repeat(121)), /^Log "Hold a plot" \(hold\): its summary is 121 characters, and Logbook takes at most 120/],
    ["a criterion over the limit", (d) => (d.plan.logs[1].acceptance = ["x".repeat(501)]), /^Log "Hold a plot" \(hold\): criterion 1 is 501 characters/],
    ["a page whose brief doesn't say what people see", (d, f) => (f.briefs.page = brief()), /^Log "Free plots page" \(page\) changes what people see/],
    ["one brief missing", (d, f) => delete f.briefs.hold, /^Log "Hold a plot" \(hold\) has no brief yet.*briefs\/hold\.md$/],
    ["several briefs missing", (d, f) => (f.briefs = { table: f.briefs.table }), /^3 logs have no brief yet.*briefs\/hold\.md, briefs\/page\.md, briefs\/pay\.md$/],
    ["no project spec", (d, f) => (f.spec = null), /^There is no project-spec\.md/],
  ];
  for (const [name, edit, words] of cases) {
    test(name, () => {
      const [d, f] = [projectDraft(), projectFiles()];
      edit(d, f);
      only(forward(d, f).errors, words);
    });
  }
  test("no done statement", () => only(forward(undefined, undefined, { done: " " }).errors, /no done statement/));
  test("more than Logbook takes: logs, and the plan's size with the longest briefs named", () => {
    const many = change(projectDraft, (d) => (d.plan.logs = Array.from({ length: LIMITS.logs + 1 }, (_, i) => ({ ...d.plan.logs[0], key: `l${i}`, title: `L${i}` }))));
    assert.match(checkPlan(many, {}).errors.join(), /The plan has 201 logs, and Logbook takes at most 200/);
    const files = projectFiles();
    files.briefs.pay = `${brief()}\n${"ø".repeat(LIMITS.bytes / 2)}`;
    only(forward(undefined, files).errors, /The plan is [\d,]+ bytes, and Logbook takes at most 1,048,576\. The longest briefs: "Pay for a plot" \(pay\)/);
  });
  test("a draft of the plan may still lack all of that", () => {
    assert.deepEqual(checkPlan(change(projectDraft, (d) => (d.plan.logs[0].overview = "")), {}).errors, []);
  });
});

describe("the session on the project", () => {
  const save = (d, files, stored = null) => sessionText(d, files, { by: "me", facts: { goal: "Rent plots", done_statement: "It is rented.", launch_on: "2027-03-01" }, stored });
  test("people read what is decided, assumed and open; the next session gets its draft and briefs back", () => {
    const [d, files] = [projectDraft(), projectFiles()];
    const text = save(d, files);
    assert.match(text, /\*\*Done when:\*\* It is rented\.\n\*\*By:\*\* 2027-03-01\n\*\*Step:\*\* the plan/);
    assert.match(text, /## Decided\n- Two people pick one plot at once: who gets it\? \*\*First to pay\*\*/);
    assert.match(text, /## Still open\n- One price, or by size\? Recommended: One price\./);
    const back = readSession(text);
    assert.deepEqual([back.by, back.briefs], ["me", files.briefs]);
    assert.deepEqual(withLines(back.draft), { ...d, project: { ref: "PRJ-4", board: "plots", heard: 0, facts: {} } });
  });
  test("a brief the plan on Logbook has is not kept twice; one it lacks, or has older, is", () => {
    const [d, files] = [projectDraft(), projectFiles()];
    const stored = buildPlan(d, files);
    assert.deepEqual(readSession(save(d, files, stored)).briefs, {});
    assert.deepEqual(briefsOf(d, stored), files.briefs);
    const later = { ...files, briefs: { ...files.briefs, pay: brief("Newer.") } };
    assert.deepEqual(readSession(save(d, later, stored)).briefs, { pay: brief("Newer.") });
  });
  test("words in any script, code, quotes and stray characters come back; nothing Logbook refuses is in the text", () => {
    const said = 'Kari: "ja"\n```js\n{"ideate_session":1,"draft":{}}\n```\n植物 👩‍🌾 \u0007\u0085\u2028 \\n </script>';
    const text = save({ ...projectDraft(), said: [said, "half \ud83d"], title: "Leie\n```\nav plott" }, projectFiles());
    assert.doesNotMatch(text, /[\u0000-\u0008\u000b\u000e-\u001f]|\p{Surrogate}/u);
    assert.equal(readSession(text).draft.said[0], said);
    assert.equal(readSession(text).draft.title, "Leie\n```\nav plott");
  });
  test("a spec with no record, or a broken one, is no session", () => {
    for (const x of ["", null, "# Notes", '{"ideate_session":1,"draft":', '{"ideate_session":1,"draft":[]}']) assert.equal(readSession(x), null);
    // Each part of it is needed: without one there is nothing to compare what is on Logbook with.
    const text = save(projectDraft(), projectFiles());
    const line = text.trimEnd().split("\n").at(-1);
    for (const part of [["draft"], ["draft", "project"], ["draft", "project", "facts"], ["briefs"], ["spec"], ["spec", "version"], ["plan"]]) {
      const v = JSON.parse(line);
      delete part.slice(0, -1).reduce((x, k) => x[k], v)[part.at(-1)];
      assert.equal(readSession(JSON.stringify(v)), null, part.join("."));
    }
    assert.ok(readSession(line));
  });
  test("what counts as changed: the words, a brief, the answers and posts weighed; not when it was saved, or that Logbook wrote a line of its own", () => {
    const [d, files] = [projectDraft(), projectFiles()];
    const was = contentDigest(d, files);
    assert.equal(contentDigest({ ...d, updated_at: "2027-01-01T00:00:00.000Z", project: { ...d.project, version: 3, sent: {} } }, files), was);
    assert.notEqual(contentDigest({ ...d, said: ["x"] }, files), was);
    assert.notEqual(contentDigest(d, { ...files, spec: "x" }), was);
    assert.notEqual(contentDigest({ ...d, project: { ...d.project, heard: 1 } }, files), was);
    const heard = (channel) => contentDigest({ ...d, project: { ...d.project, channel } }, files);
    assert.equal(heard({ cursor: "a", at: null }), was);
    assert.notEqual(heard({ cursor: "a", at: "2026-12-28T10:00:00.000Z" }), was);
    assert.equal(heard({ cursor: "a", at: "2026-12-28T10:00:00.000Z" }), heard({ cursor: "b", at: "2026-12-28T10:00:00.000Z" }));
    assert.notEqual(contentDigest({ ...d, project: { ...d.project, facts: { goal: "x" } } }, files), was);
  });
});

describe("a plan read back into a draft", () => {
  /** The draft of a session that just began on another Mac: it knows the project and nothing else. */
  const fresh = (over = {}) => ({ ...openingDraft("plots-prj-4"), mode: "project", repo: "acme/plots", title: "Rent a plot online", status: "drafting", project: { ref: "PRJ-4", board: "plots", server: "https://logbook.test", specs: {}, heard: 0, facts: {} }, readiness: checklist(PROJECT_PAGE), ...over });
  /** As Logbook stores and answers it: what was left out is null or empty. */
  const stored = (plan) => ({ ...structuredClone(plan), jobs: plan.jobs.map((j) => ({ model: null, model_class: null, effort: null, ...j })), logs: plan.logs.map((l) => ({ model: null, model_class: null, effort: null, ...structuredClone(l) })) });
  /** What a plan says: a field that is null or empty says the same as one that isn't there, but a node's parent. */
  const says = (v) => JSON.stringify(v, (k, x) => (k === "blocked_by" ? [...x].sort() : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().filter((y) => x[y] !== "" && (x[y] !== null || y === "parent") && !(Array.isArray(x[y]) && !x[y].length)).map((y) => [y, x[y]])) : x), 1);
  const back = (d, plan) => buildPlan(d, { briefs: briefsOf(d, plan) });
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1);
  /** The fields each part of these plans has between them. */
  const fields = (plans) => {
    const all = (list) => [...new Set(list.flatMap((x) => Object.keys(x)))].sort();
    const logs = plans.flatMap((p) => p.logs);
    const nodes = plans.flatMap((p) => p.map.nodes);
    return { plan: all(plans), epic: all(plans.flatMap((p) => p.epics)), log: all(logs), job: all(plans.flatMap((p) => p.jobs)), touch: all(logs.flatMap((l) => l.touches)), link: all(logs.flatMap((l) => l.links)), risk: all(plans.flatMap((p) => p.risks)), question: all(plans.flatMap((p) => p.questions)), node: all(nodes), edge: all(plans.flatMap((p) => p.map.edges)) };
  };
  const shape = Object.fromEntries(Object.entries(PLAN_SHAPE).map(([k, v]) => [k, [...v].sort()]));

  test("what this skill wrote comes back whole, briefs too, in the draft's own places", () => {
    const plans = seeds.map((seed) => {
      const [d, files] = anySession(chance(seed));
      assert.deepEqual(errorsOf(d), [], `seed ${seed}`);
      const plan = stored(buildPlan(d, files));
      const next = draftFromPlan(fresh(), plan);
      assert.deepEqual(errorsOf(next), [], `seed ${seed}`);
      assert.equal(says(back(next, plan)), says(plan), `seed ${seed}`);
      assert.equal(next.project.as_read, undefined, `seed ${seed}: the draft has no place for ${JSON.stringify(next.project.as_read)}`);
      assert.deepEqual(briefsOf(next, plan), files.briefs, `seed ${seed}`);
      return plan;
    });
    // Every field the script can write was in one of them: a new one goes into anySession and PLAN_SHAPE, and is then read back or fails here.
    assert.deepEqual(fields(plans), shape);
  });
  test("any plan Logbook takes comes back as it was, whoever wrote it; only a brief gains what every brief has", () => {
    const plans = seeds.map((seed) => {
      const plan = anyPlan(chance(seed));
      const d = draftFromPlan(fresh(), plan);
      assert.deepEqual(errorsOf(d), [], `seed ${seed}`);
      const again = back(d, plan);
      for (const part of ["epics", "logs"]) {
        again[part].forEach((x, i) => {
          const said = plan[part][i].description;
          assert.ok(cleanLine(x.description).includes(cleanLine(said)), `seed ${seed}: ${x.key} lost some of its brief\n${said}\n---\n${x.description}`);
          x.description = said;
        });
      }
      assert.equal(says(again), says(plan), `seed ${seed}`);
      // and what was written then is read back the same, brief and all
      const second = back(d, plan);
      assert.equal(says(back(draftFromPlan(fresh(), second), second)), says(second), `seed ${seed}`);
      return plan;
    });
    assert.deepEqual(fields(plans), shape);
  });
  test("a field this script has never heard of goes back too", () => {
    const plan = { ...stored(buildPlan(projectDraft(), projectFiles())), phases: ["spring"] };
    plan.logs[2].reviewer = "Bo";
    plan.jobs = [{ name: "Final review", reviewer: "Bo" }];
    plan.risks = [{ level: "high", note: "Rain", owner: "Ana" }];
    assert.equal(says(back(draftFromPlan(fresh(), plan), plan)), says(plan));
  });
  test("what is changed here is as it was changed, and all the rest stays as it was read", () => {
    const plan = stored(buildPlan(projectDraft(), projectFiles()));
    Object.assign(plan.logs[1], { summary: "", overview: "In one line", problem: "Not in its brief" });
    plan.risks = [{ level: null, note: "Rain" }, { level: null, note: "Snow" }];
    const d = draftFromPlan(fresh(), plan);
    d.plan.logs[1].overview = "Another line.";
    d.risks.shift();
    d.plan.jobs = [{ name: "Final review" }];
    const now = back(d, plan);
    assert.equal(now.logs[1].overview, "Another line.\n\n**Done when**\n- Hold a plot: someone can see it happened");
    assert.deepEqual([now.logs[1].summary, now.logs[1].problem, now.risks, now.jobs], ["", "Not in its brief", [{ level: null, note: "Snow" }], [{ name: "Final review" }]]);
    assert.equal(says(now.logs.toSpliced(1, 1)), says(plan.logs.toSpliced(1, 1)));
  });
  test("a log of another repository is still built there when one of this repository joins it", () => {
    const only = change(projectDraft, (d) => d.plan.logs.forEach((l) => l.touches.forEach((t) => (t.repo = "acme/plots-mac"))));
    only.repo = "acme/plots-mac";
    for (const [plan, repos] of [
      [buildPlan(change(projectDraft, (d) => (d.plan.logs[3].repo = "acme/plots-mac"))), ["plots", "plots", "plots", "plots-mac"]],
      [buildPlan(only), ["plots-mac", "plots-mac", "plots-mac", "plots-mac"]],
    ]) {
      const d = draftFromPlan(fresh(), stored(plan));
      d.plan.logs.push({ ...projectDraft().plan.logs[0], key: "more" });
      assert.deepEqual(buildPlan(d).logs.map((l) => l.links.map((x) => x.value).join()), [...repos, "plots"].map((x) => `https://github.com/acme/${x}`));
    }
  });
});

describe("a project rule that changes", () => {
  const rule = (d, id, evidence) => ({ ...d, readiness: d.readiness.map((r) => (r.id === id ? { ...r, state: "person", evidence } : r)) });
  const section = (text) => /## Rules for the whole project\n([^]*?)(?=\n\n## |$)/.exec(text)?.[1];
  const [OLD, NEW] = ["One price for every plot.", "A price for each size."];

  test("is in every brief: one written here, one read back from the project, and one a person edited", () => {
    const [first, files] = [projectDraft(), projectFiles()];
    const plan = buildPlan(first, files);
    const read = draftFromPlan({ ...first, readiness: checklist(PROJECT_PAGE) }, plan);
    const edited = { ...briefsOf(read, plan), hold: plan.logs[1].description.replace("One price for every plot.", "One price for every plot,\n  whatever its size."), page: `${brief()}\n\n## Rules for the whole project\n1. **Limits**: ${OLD}\n2. Ask Bo about the pump.\n\n## What people see\nA list.`, pay: plan.logs[3].description };
    for (const [d, briefs, how] of [[first, files.briefs, "written here"], [read, briefsOf(read, plan), "read back"], [first, briefsOf(first, plan), "read back into the same draft"], [read, edited, "edited"]]) {
      const now = buildPlan(rule(d, "limits", NEW), { briefs });
      for (const l of now.logs) {
        assert.equal(l.description.split(NEW).length, 2, `${how}: ${l.key}\n${l.description}`);
        assert.ok(section(l.description).includes(`- **Limits:** ${NEW}`) && l.description.split("Limits").length === 2, `${how}: ${l.key}\n${l.description}`);
        assert.ok(section(l.description).includes("The chair can still rent out a plot by hand."), `${how}: ${l.key}`);
      }
      if (how === "edited") assert.match(now.logs[2].description, /1?\.? ?\*\*Limits[^\n]*\n2\. Ask Bo about the pump\.\n[^]*\n\n## What people see\nA list\./);
    }
  });
  test("however the brief has it, and whatever else stands there stays", () => {
    const d = rule(projectDraft(), "limits", NEW);
    const l = d.plan.logs[0];
    for (const old of ["- **Limits:** One\n  price\n  - for all", "* __Limits__: One price", "Limits: One price", "### Limits\nOne price.\n\n- for all", "- **limits**\n  One price", "1. **LIMITS:** One\nprice", "- **Limits:** One price\n- **Limits:** Two prices"]) {
      const whole = fullBrief(d, l, `${brief()}\n\n## Rules for the whole project\nMy line.\n${old}\n\n### Mine\nAlso mine.\n\n## What people see\nPlots.`);
      assert.equal(whole.split("Limits:").length, 2, `${old}\n---\n${whole}`);
      assert.doesNotMatch(whole, /One\s+price|for all|Two prices/, old);
      assert.match(whole, /My line\.\n[^]*A price for each size\.[^]*### Mine\nAlso mine\.[^]*## What people see\nPlots\./, old);
    }
    const epic = buildPlan(d, { briefs: { site: "The site.\n\n## Rules for the whole project\n- **Limits:** One price" } }).epics.find((e) => e.key === "site");
    assert.match(epic.description, /The site\.\n\n## Rules for the whole project\n- \*\*Limits:\*\* A price for each size\./);
  });
  test("one that is still open leaves the briefs alone; one the briefs disagree on is open again, and the leader is told what his answer changed", () => {
    const [d, files] = [projectDraft(), projectFiles()];
    const plan = buildPlan(d, files);
    plan.logs[1].description = plan.logs[1].description.replace(OLD, "Two prices.");
    const read = draftFromPlan(d, plan);
    assert.deepEqual(read.readiness.filter((r) => ["limits", "must-not-change"].includes(r.id)).map((r) => [r.state, r.evidence]), [["open", ""], ["person", "The chair can still rent out a plot by hand."]]);
    const briefs = briefsOf(read, plan);
    assert.deepEqual(buildPlan(read, { briefs }).logs.map((l) => /Limits:\*\* (.*)/.exec(l.description)[1]), [OLD, "Two prices.", OLD, OLD]);
    const settled = rule(read, "limits", OLD);
    assert.ok(buildPlan(settled, { briefs }).logs.every((l) => l.description.includes(OLD) && !l.description.includes("Two prices")));
    const { warnings } = forward(settled, { ...files, briefs });
    assert.match(warnings[0], /^Under "Rules for the whole project" the brief of "Hold a plot" \(hold\) said something else than what is decided, and goes out with what is decided/);
    assert.equal(forward(d, files).warnings.length, 1);
  });
});

describe("the page and the rules agree", () => {
  const page = PROJECT_PAGE;
  test("the checklist a session starts with is the page's table", () => {
    const items = checklist(page);
    assert.deepEqual(items.map((r) => r.id), ["done-statement", "date", "who-and-job", "where-it-lives", "data-and-migrations", "permissions-and-tenancy", "first-version", "order", "states-and-edges", "tests", "choices", "limits", "may-change", "must-not-change", "cannot-be-undone", "needs-a-person"]);
    assert.ok(items.every((r) => r.title && r.state === "open"));
  });
  test("the skill page: the opener asks what it asked before, and a project's ref is never read as a log", () => {
    const skill = readFileSync(new URL("../../SKILL.md", import.meta.url), "utf8");
    const opener = /> \*\*What kind of session is this\?\*\*\n>\n((?:> - .*\n)+)/.exec(skill)[1];
    assert.deepEqual(opener.trim().split("\n"), ["> - A new feature or a change", "> - A security audit", "> - UI and UX work (not built yet)", "> - Cleanup or tests (not built yet)"]);
    const flat = skill.replace(/\s+/g, " ");
    assert.match(flat, /`project` is never one of them/);
    assert.match(flat, /\*\*A project's ref\*\* \(`PRJ-4`[^.]*\*\*never a log\*\*: don't `pull_item` it/);
    assert.match(flat, /`project` is the mode only before such a ref or alone; "project templates for teams" is an idea/);
  });
  test("no depth lets the night round be assumed unasked", () => {
    for (const id of ["choices", "limits", "may-change", "must-not-change", "cannot-be-undone", "needs-a-person"]) assert.match(page, new RegExp(`^\\| \`${id}\` \\|.*\\| settle \\| settle \\| settle \\|$`, "m"));
  });
  test("the brief asks for the sections the log template has", () => {
    const template = readFileSync(new URL("../../references/log-template.md", import.meta.url), "utf8");
    const { found } = readBrief(template.slice(template.indexOf("## Size / risk tier"), template.indexOf("# The overview")));
    for (const id of ["size", "problem", "context", "criteria", "files", "touches", "tests", "access", "docs", "migration", "scope", "assumptions"]) assert.ok(found.has(id), id);
  });
});

test("text is cleaned to what Logbook keeps: lines ended one way, nothing invisible, joined emoji whole", () => {
  assert.equal(cleanBody(" a\r\nb\u2028c\u200b\u202ed \u0000"), "a\nb\nc d");
  assert.equal(cleanLine("a\n\t b"), "a b");
  assert.equal(cleanLine("👩‍🌾"), "👩‍🌾");
});
