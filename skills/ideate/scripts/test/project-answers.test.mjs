// What a project session makes of every answer Logbook has: data, nothing there
// yet, a refusal, or no answer at all. logbook-replies.json holds what its tools
// answered when it wasn't the usual (logbook-answers.json has that), recorded from
// a Logbook with invented data; each is given here to every command that asks the
// tool. `{tool}` stands for the tool's name.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeLogbook } from "./fake-logbook.mjs";
import { projectFiles } from "./fixtures.mjs";
import { DONE, mac, plan, planned, whole } from "./mac.mjs";

const REPLIES = JSON.parse(readFileSync(new URL("./logbook-replies.json", import.meta.url), "utf8"));
const EVERY = ["open", "look", "set", "save", "check", "put-forward"];
/** Which commands ask which tool. */
const ASKED_BY = {
  whoami: ["list", ...EVERY], list_projects: ["list"], list_labels: ["check", "put-forward"], get_project: EVERY, list_backlog: EVERY,
  read_project_plan: EVERY, read_project_channel: EVERY, update_project: ["set", "save", "check", "put-forward"], write_project_plan: ["save", "check", "put-forward"],
};
/** What each command needs so that it has something to save, however often it is run. */
const given = (cmd, i) => (cmd === "set" ? { goal: `People rent plot ${i}.` } : cmd === "save" ? { "+said": [`Kept ${i}.`], "+logs": [{ key: "table", summary: `Plot ${i}` }] } : undefined);
/** What the leader is told when nobody knows whether it was done. */
const LOST = /didn't answer|not certain|in a moment|again before we go on|sends it all again/;

const framed = (message) => [200, "text/event-stream", `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, ...message })}\n\n`];
const reply = ({ status = 200, isError, text, json }, tool) => {
  const said = text?.replaceAll("{tool}", tool) ?? JSON.stringify(json, null, 2);
  return status === 200 ? framed({ result: { content: [{ type: "text", text: said }], ...(isError && { isError }) } }) : [status, "application/json", said];
};
const words = ({ text, json }) => (text ?? json.message ?? json.error).replace(/^Error: /, "").replace(/\s+/g, " ").slice(0, 120);
const isRefusal = (r) => Boolean(r.isError || r.status || /^Error: /.test(r.text ?? "") || typeof r.json?.error === "string");

/** Every command that asks `tool`, run while it gives `answer`: `each(what was run, what it printed)`. */
async function against(book, m, tool, answer, each) {
  for (const [i, cmd] of ASKED_BY[tool].entries()) {
    if (cmd === "check") m.briefs({ table: `${projectFiles().briefs.table}\n\nFor ${tool}.` }); // something new to save
    book.always(tool, ...answer);
    const r = await m.run(cmd, cmd === "open" ? ["PRJ-4"] : [], given(cmd, i));
    book.always(tool);
    each(cmd, r, `${cmd}, ${tool}:\n${r.out}${r.err}`);
  }
}

describe("a refusal is told as one, in Logbook's own words, by every command", () => {
  for (const r of REPLIES.filter(isRefusal)) {
    test(`${r.when}: ${words(r).slice(0, 60)}`, async (t) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book, "ana", { quick: true });
      for (const tool of r.tools) {
        if (tool === "read_project_channel" && r.when.startsWith("a tool")) continue; // a Logbook with projects may be without that one: project-news.test.mjs
        await against(book, m, tool, reply(r, tool), (cmd, x, about) => {
          assert.deepEqual([x.code, plan(book)], [2, [[1, "draft"]]], about);
          assert.doesNotMatch(x.out.replace(words(r), ""), LOST, about);
          if (!["not_enabled", "no-tool"].includes(x.is("stopped"))) assert.ok(x.is("say").includes(words(r)), about);
          if (cmd === "save") assert.ok(m.draft().said.at(-1).startsWith("Kept "), about); // what was said stays here
        });
      }
    });
  }

  test("one that comes before any tool is asked", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    const m = await planned(t, book, "ana", { quick: true });
    await against(book, m, "get_project", framed({ error: { code: -32600, message: "One call at a time." } }), (cmd, x, about) => {
      assert.deepEqual([x.code, x.is("say")], [2, "Logbook couldn't do it. It says: One call at a time."], about);
    });
  });

  test("a board the key can't reach, named to open: it won't be there the next time either", async (t) => {
    const m = mac(t, (await fakeLogbook(t)).url);
    const r = await m.open("--board", "nosuch");
    assert.deepEqual([r.code, r.is("stopped"), r.is("say")], [2, "error", 'Logbook couldn\'t do it. It says: No board "nosuch" that this key can reach. Call list_boards for the slugs you can use.']);
  });
});

describe("no answer, and only that, leaves open what became of it", () => {
  for (const [name, answer, why] of [
    ["the server says that it can't", [503, "text/plain", "Back in a minute."], "only an error came back, 503: Back in a minute."],
    ["a page of something in front of it", [502, "text/html", "<html><b>Bad gateway</b></html>"], "only an error came back, 502"],
    ["an answer that broke off", [200, "text/event-stream", 'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"error\\": \\"'], "Logbook's answer could not be read"],
    ["an empty one", framed({ result: { content: [] } }), "its answer was empty"],
  ]) {
    test(name, async (t) => {
      const book = await fakeLogbook(t, { done: DONE });
      const m = await planned(t, book, "ana", { quick: true });
      for (const tool of ["get_project", "update_project", "write_project_plan"]) {
        await against(book, m, tool, answer, (cmd, x, about) => {
          assert.deepEqual([x.code, x.is("stopped"), plan(book)], [2, "no-answer", [[1, "draft"]]], about);
          assert.ok(x.is("say").startsWith(`Logbook didn't answer (${why}). `), about);
          assert.match(x.is("say").slice(why.length + 26), LOST, about);
        });
      }
    });
  }
});

describe("nothing there yet is an answer like any other", () => {
  for (const r of REPLIES.filter((x) => !isRefusal(x))) {
    test(`${r.when}: ${r.tools[0]}`, async (t) => {
      const [tool] = r.tools;
      const book = await fakeLogbook(t, { done: DONE });
      const starts = ["get_project", "list_backlog", "read_project_plan", "read_project_channel"].includes(tool);
      const m = starts ? mac(t, book.url) : await planned(t, book);
      for (const cmd of starts ? ["open"] : r.when === "the same again" ? ["save"] : ASKED_BY[tool]) {
        book.answer(tool, ...reply(r, tool));
        const x = await m.run(cmd, cmd === "open" ? ["PRJ-4"] : [], given(cmd, 1));
        assert.deepEqual([x.code, x.is("stopped"), x.all("problem").every((p) => p.endsWith("It has none"))], [tool === "list_labels" ? 1 : 0, undefined, true], `${cmd}:\n${x.out}${x.err}`); // the plan has labels
      }
    });
  }

  test("a whole session on a board without labels, from open to filed", async (t) => {
    const book = await fakeLogbook(t, { labels: [] });
    const m = mac(t, book.url);
    assert.equal((await m.open()).code, 0);
    assert.equal((await m.run("set", [], { done_statement: DONE, launch_on: "2027-03-01" })).code, 0);
    const w = whole();
    const labelled = await m.run("save", [], w);
    assert.deepEqual([labelled.code, labelled.is("stopped")], [2, "validation_failed"]);
    assert.match(labelled.is("say"), /^Logbook said no: This plan can't be saved: this board has no label "backend"/);
    const bare = (xs) => xs.map(({ key }) => ({ key, labels: [] }));
    assert.equal((await m.run("save", [], { ui_label: null, "+epics": bare(w.plan.epics), "+logs": bare(w.plan.logs) })).code, 0);
    m.briefs(projectFiles().briefs);
    writeFileSync(join(dirname(m.path), "project-spec.md"), projectFiles().spec);
    const c = await m.run("check");
    assert.deepEqual([c.code, c.is("ready")], [0, "yes: 2 epics, 4 logs"], c.out);
    assert.match((await m.run("put-forward")).is("put_forward"), /^version 1 of PRJ-4: 2 epics, 4 logs$/);
    book.person.accept("Bo");
    const r = await m.run("look");
    assert.deepEqual([r.is("stopped"), m.draft().status, plan(book), book.filed.length], ["accepted", "filed", [[1, "accepted"]], 6], r.out);
  });
});
