// The research and the questions in a project session (project-plan.mjs), against
// a Logbook in memory: what was read is on the project before anyone is asked,
// and goes along to another Mac.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeLogbook } from "./fake-logbook.mjs";
import { openingDraft, projectDraft } from "./fixtures.mjs";
import { DONE, mac, planned, whole } from "./mac.mjs";
import { RESEARCH_SPEC } from "../project-rules.mjs";

const RECORD = { given: { words: ["plot"], titles: ["garden"], nodes: [], parts: [] }, asked: "", at: {}, goOn: [], parts: [], lost: [], outside: [], reports: {}, checked: {} };
const text = (summary, record = RECORD) => `# What the code says\n\n## In short, for people\n${summary}\n\n{"codebase_research":1,${JSON.stringify(record).slice(1)}\n`;
const at = (m, f) => join(dirname(m.path), f);
const write = (m, summary) => writeFileSync(at(m, RESEARCH_SPEC), text(summary));
const here = (m) => readFileSync(at(m, RESEARCH_SPEC), "utf8");
const there = (book) => (book.specs.get(RESEARCH_SPEC) ?? []).map((v) => v.summary);
const refusal = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ error: "forbidden", message: "You can only read here." }) }], isError: true } });
const fine = (r) => (assert.equal(r.code, 0, r.out + r.err), r);
const [, PRICE] = projectDraft().questions;

describe("a question to the person", () => {
  test("without its two lines nothing is saved, here or there; with them the team reads both beside the question", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = mac(t, book.url);
    await m.open();
    write(m, "Renting works.");
    const { read, open_because, ...bare } = PRICE;
    const before = readFileSync(m.path, "utf8");
    for (const [q, line] of [[bare, "read"], [{ ...bare, read }, "open_because"]]) {
      const r = await m.run("save", [], { "+questions": [q] });
      assert.equal(r.code, 1);
      assert.match(r.err, new RegExp(`questions\\[0\\]\\.${line}`));
    }
    const secret = await m.run("save", [], { "+questions": [{ ...PRICE, read: `lib/pay.ts:3 has ${"sk_" + "live_51HxYzAbCdEfGhIjKlMn"}` }] });
    assert.deepEqual([secret.code, /Question "price": its read holds what looks like a secret/.test(secret.err), secret.err.includes("51Hx")], [1, true, false]);
    assert.deepEqual([readFileSync(m.path, "utf8"), book.specs.size, book.versions.length], [before, 0, 0]);
    fine(await m.run("save", [], { "+questions": [PRICE] }));
    assert.match(book.versions[0].plan.questions[0].reason, /^Plots have no sizes today\.\n\nRead: the plots table \(db\/001\.sql:3\)\n\nWhy the code can't settle it: a price for all/);
  });

  test("asked before anyone read the code: it says so, for each round, and not of an answer", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = mac(t, book.url);
    await m.open();
    const early = (r) => /nobody has read the code for them: don't ask them yet/.test(fine(r).is("warning") ?? "");
    assert.ok(early(await m.run("save", [], { "+questions": [PRICE] })));
    assert.ok(!early(await m.run("save", [], { "+questions": [{ key: "price", answer: "One price" }] })));
    write(m, "Renting works.");
    assert.ok(!early(await m.run("save", [], { "+questions": [{ ...PRICE, key: "refund" }] })));
  });

  test("a session from before the two lines opens, saves and goes on as it was", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    const older = (x) => JSON.parse(JSON.stringify(x), (k, v) => (["read", "open_because"].includes(k) && typeof v === "string" ? undefined : v));
    writeFileSync(m.path, JSON.stringify(older(m.draft())));
    assert.equal(fine(await m.open()).is("session"), "resumed");
    fine(await m.run("save", [], { "+said": ["Thursday."] }));
    assert.match(m.draft().questions[1].read, /^Not written down$/);
    assert.ok(!book.versions.at(-1).plan.questions[0].reason.includes("Not written down"));
  });
});

describe("the research on the project", () => {
  test("the saved session holds each question's two lines where its plan has them, for a plugin that knows no other place, and nothing of what only this Mac knows", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, "Renting works.");
    fine(await m.run("save", [], {}));
    fine(await m.run("save", [], { "+said": ["Once more, when the first one has landed."] }));
    const saved = book.specs.get("planning-session.md").at(-1).text.trim().split("\n").at(-1);
    const { draft } = JSON.parse(saved);
    const [asked] = book.versions.at(-1).plan.questions;
    assert.equal(draft.questions.find((q) => q.key === asked.key).reason, asked.reason);
    for (const q of draft.questions) assert.deepEqual([/\n\nRead: .+\n\nWhy the code can't settle it: .+$/.test(q.reason), "read" in q, "open_because" in q], [true, false, false], q.key);
    for (const k of ["landed", "sent", "saved", "shown", "server"]) assert.ok(!(k in draft.project), k);
    assert.ok(m.draft().project.landed[RESEARCH_SPEC]);
    // And that plugin's save, which has them in the reasons only, comes back in their own places.
    const other = mac(t, book.url);
    fine(await other.open());
    assert.deepEqual(other.draft().questions, m.draft().questions);
  });

  test("it is saved for agents, with a summary for people, once for each time it changed, and is no news to who wrote it", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = mac(t, book.url);
    await m.open();
    write(m, "Renting works.");
    assert.match(fine(await m.run("save", [], whole())).is("research"), /^saved on PRJ-4, for agents$/);
    const [spec] = book.specs.get(RESEARCH_SPEC);
    assert.deepEqual([spec.for_agents, spec.summary, spec.text], [true, "Renting works.", here(m)]);
    for (const cmd of ["save", "look", "check"]) assert.doesNotMatch((await m.run(cmd, [], {})).out, /codebase-research/);
    write(m, "Renting works, paying doesn't.");
    const r = fine(await m.run("save", [], {}));
    assert.deepEqual([r.is("new"), there(book)], ["0", ["Renting works.", "Renting works, paying doesn't."]]);
  });

  test("another Mac gets it with the session, and what that Mac had made of an older one goes", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const first = await planned(t, book);
    write(first, "Renting works.");
    fine(await first.run("save", [], {}));
    const second = mac(t, book.url);
    assert.equal(fine(await second.open()).is("session"), "rebuilt");
    assert.equal(here(second), here(first));
    write(second, "Read again.");
    fine(await second.run("save", [], { "+said": ["Second Mac."] }));
    (mkdirSync(at(first, "research"), { recursive: true }), writeFileSync(at(first, "research/plan.json"), "{}"));
    const r = fine(await first.open());
    assert.match(r.out, /note=the research is now the one Ana saved/);
    assert.deepEqual([here(first), existsSync(at(first, "research")), existsSync(join(r.is("set_aside"), "research/plan.json"))], [text("Read again."), false, true]);
    assert.deepEqual([(await first.run("save", [], {})).is("research"), there(book).length], [undefined, 2]);
  });

  test("someone else's is never written over unasked, and --over keeps theirs under it", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, "Renting works.");
    fine(await m.run("save", [], {}));
    const [one] = book.specs.get(RESEARCH_SPEC);
    book.specs.set(RESEARCH_SPEC, [one, { ...one, version: 2, text: text("Bo read it."), summary: "Bo read it.", saved_by: "claude (Bo)" }]);
    fine(await m.run("look")); // no news of it, but research.mjs goes by what was learned here
    assert.deepEqual([m.draft().project.shown.research, m.draft().project.specs[RESEARCH_SPEC]], [2, 1]);
    write(m, "Read again.");
    const r = fine(await m.run("save", [], {}));
    assert.match(r.is("warning"), /codebase-research\.md was not saved: Bo saved another one/);
    assert.deepEqual(there(book), ["Renting works.", "Bo read it."]);
    assert.match(fine(await m.run("save", ["--over"], {})).is("research"), /for agents; the one Bo saved .* is kept under it/);
    assert.deepEqual(there(book), ["Renting works.", "Bo read it.", "Read again."]);
  });

  test("--over puts an older reading over a newer one only where the person said to go on without that very commit", async (t) => {
    const git = (m, ...args) => execFileSync("git", ["-c", "user.name=Ana", "-c", "user.email=ana@acme.test", "-c", "commit.gpgsign=false", ...args], { cwd: m.repo, encoding: "utf8" }).trim();
    const ask = async (mine, theirs, words) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book);
      const commits = Object.fromEntries(["older", "newer"].map((x) => (git(m, "commit", "-q", "--allow-empty", "-m", x), [x, git(m, "rev-parse", "HEAD")])));
      const read = (who, at, goOn = []) => text(who, { ...RECORD, at: { "": commits[at] }, goOn });
      writeFileSync(at(m, RESEARCH_SPEC), read("Ours.", mine));
      fine(await m.run("save", [], {}));
      const [one] = book.specs.get(RESEARCH_SPEC);
      book.specs.set(RESEARCH_SPEC, [one, { ...one, version: 2, text: read("Bo's.", theirs), summary: "Bo's.", saved_by: "claude (Bo)" }]);
      writeFileSync(at(m, RESEARCH_SPEC), read("Ours again.", mine, words ? [{ repo: "", lacks: commits[words], words: "Go on." }] : []));
      return { r: fine(await m.run("save", ["--over"], { "+said": ["Said meanwhile."] })), last: there(book).at(-1), said: book.specs.get("planning-session.md").at(-1).text.includes("Said meanwhile.") };
    };
    const no = await ask("older", "newer");
    assert.match(no.r.is("warning"), /codebase-research\.md was not saved: the one Bo saved, .* was looked up at a commit that this one wasn't read on/);
    assert.match(no.r.is("saved"), /^PRJ-4 on plots, without codebase-research\.md: see above$/);
    assert.deepEqual([no.last, no.said], ["Bo's.", true], "what the person said is saved all the same");
    for (const [mine, theirs, words] of [["newer", "older"], ["older", "newer", "newer"]]) assert.equal((await ask(mine, theirs, words)).last, "Ours again.");
    assert.equal((await ask("older", "newer", "older")).last, "Bo's.", "said of another commit");
  });

  test("what the person said to the research here is in the copy when a newer one takes its place, and there is no copy when the project has it all", async (t) => {
    const words = "Go on with what is here, the other branch is dead.";
    for (const kept of [false, true]) {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book);
      const goOn = [{ repo: "", lacks: "a".repeat(40), words }];
      writeFileSync(at(m, RESEARCH_SPEC), text("Ours.", kept ? { ...RECORD, goOn } : RECORD));
      fine(await m.run("save", [], {}));
      (mkdirSync(at(m, "research"), { recursive: true }), writeFileSync(at(m, "research/plan.json"), JSON.stringify({ ...RECORD, skipped: {}, goOn })));
      const [one] = book.specs.get(RESEARCH_SPEC);
      book.specs.set(RESEARCH_SPEC, [one, { ...one, version: 2, text: text("Bo's."), summary: "Bo's.", saved_by: "claude (Bo)" }]);
      const r = fine(await m.open());
      assert.deepEqual([here(m), r.all("set_aside").length, m.aside().length], [text("Bo's."), kept ? 0 : 1, kept ? 0 : 1]);
      if (!kept) assert.ok(readFileSync(join(r.is("set_aside"), "research/plan.json"), "utf8").includes(words));
    }
  });

  test("the session of a plan that was accepted fetches no research: nothing is planned from it any more", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, "Ours.");
    fine(await m.run("save", [], {}));
    fine(await m.run("put-forward", [], {}));
    book.person.accept("Bo");
    const [one] = book.specs.get(RESEARCH_SPEC);
    book.specs.set(RESEARCH_SPEC, [one, { ...one, version: 2, text: text("Bo's."), summary: "Bo's.", saved_by: "claude (Bo)" }]);
    book.calls.length = 0;
    fine(await m.open());
    assert.deepEqual([here(m), book.calls.filter((c) => JSON.stringify(c).includes(RESEARCH_SPEC))], [text("Ours."), []]);
  });

  test("a text no session can go on from doesn't take the place of this Mac's", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, "Renting works.");
    fine(await m.run("save", [], {}));
    const [one] = book.specs.get(RESEARCH_SPEC);
    book.specs.set(RESEARCH_SPEC, [one, { ...one, version: 2, text: "# Notes\n", saved_by: "Bo" }]);
    assert.match(fine(await m.open()).out, /note=Bo rewrote codebase-research\.md on the project/);
    assert.equal(here(m), text("Renting works."));
  });

  // The session and the project's spec go first, and then the research.
  const third = (book, fn) => book.after("update_project", () => queueMicrotask(() => book.after("update_project", fn)));
  for (const [name, does, code, landed] of [
    ["landed, and its answer was lost", (book) => third(book, () => book.lose("update_project")), 0, 1],
    ["never landed", (book) => third(book, () => book.cut("update_project")), 2, 0],
  ]) {
    test(`a save of it that ${name}: it is there once in the end`, async (t) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book);
      await m.run("save", [], {});
      write(m, "Renting works.");
      does(book);
      assert.deepEqual([(await m.run("save", [], { "+said": ["Thursday."] })).code, there(book).length], [code, landed]);
      book.cut("update_project", false);
      fine(await m.run("save", [], {}));
      fine(await m.run("save", [], {}));
      assert.deepEqual(there(book), ["Renting works."]);
    });
  }

  // The first one is there; a newer one is written. Each time: what this Mac is told, and what the project has after the next ordinary save.
  for (const [name, does, stopped] of [
    ["the connection broke before it was heard", (book) => (book.cut("update_project"), () => book.cut("update_project", false)), "no-answer"],
    ["Logbook refused it", (book) => (book.always("update_project", 200, "application/json", refusal), () => book.always("update_project")), "forbidden"],
    ["Logbook broke off", (book) => (book.always("update_project", 502, "text/html", "<html>"), () => book.always("update_project")), "no-answer"],
  ]) {
    test(`a newer one that never landed because ${name}: nothing says it is saved, and the next save sends it`, async (t) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book);
      write(m, "Renting works.");
      fine(await m.run("save", [], {}));
      write(m, "Read again.");
      const mended = does(book);
      for (const how of [[], [], ["--over"]]) {
        const r = await m.run("save", how, {});
        assert.deepEqual([r.code, r.is("stopped"), r.is("saved"), r.is("research")], [2, stopped, undefined, undefined], how.join());
      }
      assert.deepEqual(there(book), ["Renting works."]);
      mended();
      assert.match(fine(await m.run("save", [], {})).is("research"), /^saved on PRJ-4, for agents$/);
      assert.deepEqual(there(book), ["Renting works.", "Read again."]);
      assert.equal(fine(await m.run("save", [], {})).is("research"), undefined, "and once is enough");
    });
  }

  test("the Mac stopped right after one landed: it is known for its own, also when a newer one was written since, and what was read since stays", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    fine(await m.run("save", [], {}));
    for (const [first, next, cmd] of [["One.", "Two.", "save"], ["Three.", "Four.", "open"], ["Five.", "Five.", "open"]]) {
      write(m, first);
      m.cwd = m.repo;
      book.stop(() => m.child.kill("SIGKILL"), 1, true);
      await m.run("save", [], {});
      assert.equal(there(book).at(-1), first);
      write(m, next);
      (mkdirSync(at(m, "research"), { recursive: true }), writeFileSync(at(m, "research/plan.json"), '{"since":1}'));
      if (cmd === "open") {
        const r = fine(await m.open());
        assert.deepEqual([r.is("set_aside"), here(m), readFileSync(at(m, "research/plan.json"), "utf8")], [undefined, text(next), '{"since":1}']);
      }
      const r = fine(await m.run("save", [], {}));
      assert.ok(!r.out.includes("saved another one"), r.out);
      assert.equal(there(book).at(-1), next);
    }
    assert.deepEqual(there(book), ["One.", "Two.", "Three.", "Four.", "Five."]);
  });

  test("what isn't on the project in the end is named beside saved=", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, "Renting works.");
    writeFileSync(at(m, "project-spec.md"), "# Ours\n");
    assert.equal(fine(await m.run("save", [], {})).is("saved"), "PRJ-4 on plots");
    for (const name of [RESEARCH_SPEC, "project-spec.md"]) {
      const all = book.specs.get(name);
      book.specs.set(name, [...all, { ...all.at(-1), version: all.length + 1, text: "# Bo's\n", saved_by: "claude (Bo)" }]);
    }
    write(m, "Read again.");
    writeFileSync(at(m, "project-spec.md"), "# Ours, newer\n");
    assert.equal(fine(await m.run("save", [], {})).is("saved"), "PRJ-4 on plots, without project-spec.md and codebase-research.md: see above");
    book.project.status = "done";
    await m.run("save", [], {});
    const r = await m.run("put-forward", [], {});
    assert.match(r.all("say").at(-1), /Nothing was put forward, because PRJ-4 is not open\. All but project-spec\.md and codebase-research\.md is saved\./);
  });

  test("someone put an older text of this Mac's back on purpose: that is theirs, and isn't written over", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    const by = (words) => {
      const all = book.specs.get(RESEARCH_SPEC);
      book.specs.set(RESEARCH_SPEC, [...all, { ...all[0], version: all.length + 1, text: text(words), summary: words, saved_by: "claude (Bo)" }]);
    };
    write(m, "Ours.");
    fine(await m.run("save", [], {}));
    by("Bo's.");
    fine(await m.open());
    assert.equal(here(m), text("Bo's."));
    write(m, "Ours, from Bo's.");
    by("Ours.");
    assert.match(fine(await m.run("save", [], {})).is("warning"), /was not saved: Bo saved another one/);
    assert.deepEqual(there(book), ["Ours.", "Bo's.", "Ours."]);
  });

  test("a reading that was begun here is set aside, not lost, when another one came meanwhile", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const [first, second] = [await planned(t, book), mac(t, book.url)];
    fine(await first.run("save", [], {}));
    (mkdirSync(at(first, "research"), { recursive: true }), writeFileSync(at(first, "research/plan.json"), '{"mine":1}'));
    fine(await second.open());
    write(second, "Read there.");
    fine(await second.run("save", [], {}));
    const r = fine(await first.open());
    assert.match(r.out, /note=the research is now the one Ana saved/);
    assert.deepEqual([here(first), readFileSync(join(r.is("set_aside"), "research/plan.json"), "utf8")], [text("Read there."), '{"mine":1}']);
  });

  test("a secret someone put into the file by hand stays on this Mac", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    write(m, `The key is ${"AK" + "IAIOSFODNN7EXAMPLE"}.`);
    const r = fine(await m.run("save", [], {}));
    assert.match(r.is("warning"), /was not saved: it holds what looks like a secret/);
    assert.deepEqual([there(book), r.out.includes("IOSFODNN")], [[], false]);
  });
});

describe("before anything made here is replaced, all of it is set aside: once, and where no other copy can land", { concurrency: 4 }, () => {
  /** Every file of a session, or of a copy of one, by its name; the draft without what the script keeps in it. */
  const all = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).filter((f) => !f.startsWith("before-") && statSync(join(dir, f)).isFile()).sort().map((f) => {
    const held = readFileSync(join(dir, f), "utf8");
    const { project, updated_at, ...d } = f === "draft.json" ? JSON.parse(held) : {};
    return [f, f === "draft.json" ? d : held];
  }));
  /** What the person and the readers made here since the last save. */
  const work = (m, n) => {
    const d = m.draft();
    writeFileSync(m.path, JSON.stringify({ ...d, said: [...d.said, `Said here, ${n}.`], readiness: d.readiness.map((r, i) => (i ? r : { ...r, state: "person", evidence: `Asked here, ${n}` })) }));
    m.briefs({ pay: `Cards only, ${n}.` });
    writeFileSync(at(m, "project-spec.md"), `# Written here, ${n}\n`);
    write(m, `Read here, ${n}.`);
    (mkdirSync(at(m, "research"), { recursive: true }), writeFileSync(at(m, "research/renting.report.json"), `{"n":${n}}`));
  };
  /** The same person's other Mac saved a session, a spec and research after that. */
  const elsewhere = async (other, n) => {
    fine(await other.open("--take-over"));
    writeFileSync(at(other, "project-spec.md"), `# From there, ${n}\n`);
    write(other, `Read there, ${n}.`);
    fine(await other.run("save", [], { "+said": [`Said there, ${n}.`] }));
  };
  const byAgent = (book) => {
    const theirs = structuredClone(book.versions.at(-1).plan);
    theirs.logs[0].title = "Bookings, by Bo's agent";
    book.versions.push({ version: book.versions.length + 1, state: "draft", plan: theirs, by: "Bo", written_by: "codex (Bo)", written_at: "2026-12-28T12:00:00.000Z", copy_of: null });
  };

  for (const [what, meanwhile, command, now] of [
    ["the newer session is taken over", (book, other) => elsewhere(other, 1), (m) => m.open("--take-over"), { said: "Said there, 1.", research: "Read there, 1." }],
    ["another agent's plan is taken over, and the research was read again as well", async (book, other) => (await elsewhere(other, 1), byAgent(book)), (m) => m.open("--take-over"), { research: "Read there, 1." }],
    ["the plan was accepted, and a save finds that out", async (book) => (Object.assign(book.versions.at(-1), { state: "ready" }), book.person.accept("Bo")), (m) => m.run("save", [], {}), { research: "Read here, 1." }],
    ["the plan was accepted, and a look finds that out", async (book) => (Object.assign(book.versions.at(-1), { state: "ready" }), book.person.accept("Bo")), (m) => m.run("look"), { research: "Read here, 1." }],
  ]) {
    test(what, async (t) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book);
      const other = mac(t, book.url);
      write(m, "Renting works.");
      fine(await m.run("save", [], {}));
      await meanwhile(book, other);
      work(m, 1);
      const was = all(dirname(m.path));
      const r = await command(m);
      assert.deepEqual([r.all("set_aside"), m.aside().length], [m.aside(), 1], r.out + r.err);
      assert.deepEqual(all(m.aside()[0]), was);
      if (now.said) assert.equal(m.draft().said.at(-1), now.said);
      assert.equal(here(m), text(now.research));
    });
  }

  test("a save that met someone's is refused, and what was typed into it is in the copy the take-over makes", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    await elsewhere(mac(t, book.url), 1);
    work(m, 1);
    assert.equal((await m.run("save", [], { "+said": ["Typed into the save."], "+questions": [{ ...PRICE, key: "typed" }] })).is("stopped"), "newer-session");
    const was = all(dirname(m.path));
    fine(await m.open("--take-over"));
    assert.deepEqual([all(m.aside()[0]), was["draft.json"].said.at(-1), m.aside().length], [was, "Typed into the save.", 1]);
    // Or theirs is written over: then theirs is what is kept, on the project, and nothing here changes.
    work(m, 2);
    await elsewhere(mac(t, book.url), 2);
    const mine = all(dirname(m.path));
    await m.run("save", ["--over"], {}); // it is shown first
    fine(await m.run("save", ["--over"], {}));
    assert.deepEqual([all(dirname(m.path)), m.aside().length], [mine, 1]);
    assert.ok(there(book).includes("Read there, 2.") && there(book).at(-1) === "Read here, 2.");
  });

  test("two commands in the same second: each copy has a folder of its own", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    const other = mac(t, book.url);
    m.env.NODE_OPTIONS = '--import=data:text/javascript,Date.prototype.toISOString=()=>`2026-12-30T10:00:00.000Z`';
    const kept = [];
    for (const n of [1, 2]) {
      await elsewhere(other, n);
      work(m, n);
      kept.push(all(dirname(m.path)));
      fine(await m.open("--take-over"));
    }
    assert.deepEqual(new Set(m.aside().map((d) => JSON.stringify(all(d)))), new Set(kept.map((x) => JSON.stringify(x))));
  });

  test("one thing alone is enough: evidence for the checklist, a brief, a spec, or what a draft held before it had a project; and when nothing would be lost there is no copy", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book);
    const other = mac(t, book.url);
    for (const [n, make] of [
      () => {},
      () => writeFileSync(m.path, JSON.stringify({ ...m.draft(), readiness: m.draft().readiness.map((r, i) => (i ? r : { ...r, state: "person", evidence: "Asked here" })) })),
      () => m.briefs({ pay: "Cards only." }),
      () => writeFileSync(at(m, "project-spec.md"), "# Written here\n"),
    ].entries()) {
      fine(await other.open("--take-over"));
      fine(await other.run("save", [], { "+said": [`Said there, ${n}.`] }));
      make();
      const was = all(dirname(m.path));
      const r = fine(await m.open("--take-over"));
      assert.deepEqual(r.all("set_aside").map(all), n ? [was] : [], `${n}`);
      assert.equal(m.draft().said.at(-1), `Said there, ${n}.`);
    }
    const begun = mac(t, book.url);
    (mkdirSync(dirname(begun.path), { recursive: true }), writeFileSync(begun.path, JSON.stringify({ ...openingDraft("plots-prj-4"), said: ["Before the project."], pitch: "Pitched here." })));
    fine(await begun.open("--take-over"));
    assert.deepEqual(JSON.parse(readFileSync(join(begun.aside()[0], "draft.json"), "utf8")).said, ["Before the project."]);
  });
});
