// What others do on Logbook is told, once, whichever command comes next. This
// starts from what Logbook answers: logbook-answers.json was recorded from its
// tools, with an invented garden and every optional field filled in. Record it
// again when an answer changes. Its "tools" are all those Logbook offers with
// "project" in the name or an argument that takes a project; each is read, or
// named as not read and why (NOT_READ). Each field stands in one table (ANSWERS),
// as told or as not told and why, and each told one is changed here by someone
// else, before every command.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fakeLogbook } from "./fake-logbook.mjs";
import { projectDraft, projectFiles } from "./fixtures.mjs";
import { DONE, mac, news, planned } from "./mac.mjs";
import { ANSWERS, KINDS, NOT_READ, advice, bearing, logsOf, when } from "../project-news.mjs";

const { tools: OFFERED, ...RECORDED } = JSON.parse(readFileSync(new URL("./logbook-answers.json", import.meta.url), "utf8"));
const TOOLS = Object.keys(RECORDED);

/** Every field of an answer as a path, `specs[].name`; `empty` for a list or an object with nothing in it here. */
function walk(v, path = "", out = { fields: new Set(), empty: new Set() }) {
  if (Array.isArray(v)) v.length ? v.forEach((x) => walk(x, `${path}[]`, out)) : out.empty.add(`${path}[]`);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, out);
  else (v === null ? out.empty : out.fields).add(path);
  return out;
}
const fields = (answers) => new Set(answers.flatMap((a) => [...walk(a).fields]));
/** A null or an empty list stands for what is under it. */
const covered = (path, table) => Object.keys(table).some((k) => k === path || k.startsWith(`${path}.`) || k.startsWith(`${path}[`));

describe("every field Logbook answers", () => {
  for (const tool of TOOLS) {
    test(`${tool}: each is told, or says why not`, () => {
      const table = ANSWERS[tool] ?? {};
      const all = RECORDED[tool].map((a) => walk(a));
      const missing = [...new Set(all.flatMap(({ fields: f, empty }) => [...[...f].filter((x) => !(x in table)), ...[...empty].filter((x) => !covered(x, table))]))];
      assert.deepEqual(missing, [], `${tool} answers what the table says nothing of: ${missing.join(", ")}`);
      const recorded = fields(RECORDED[tool]);
      assert.deepEqual(Object.keys(table).filter((x) => !recorded.has(x) && !all.some((a) => a.empty.has(x))), [], "in the table, and in no recorded answer");
      for (const [path, how] of Object.entries(table)) {
        if (how.told) assert.ok(recorded.has(path), `${path} is told, and no recorded answer has it filled in`);
        assert.ok(how.told ? how.told.every((k) => KINDS[k]) : / \w+ /.test(how.quiet), path);
      }
    });
  }
  test("each tool that takes a project is read, or says why not", () => {
    assert.deepEqual(OFFERED.filter((x) => !(x in ANSWERS) && !(x in NOT_READ)), [], "offered, and neither read nor named as not read");
    assert.deepEqual(Object.keys(NOT_READ).filter((x) => !OFFERED.includes(x) || x in ANSWERS), [], "named as not read, and read or not on offer");
    for (const [tool, why] of Object.entries(NOT_READ)) assert.match(why, / \w+ /, tool);
  });
  test("no other tool is read by the script", () => {
    // its own calls, and those of the reads it shares
    const script = ["../project-plan.mjs", "../../../_shared/scripts/logbook-call.mjs"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
    const called = [...script.matchAll(/call\(conn, "(\w+)", (.*)/g)].map(([, tool, rest]) => (/^\{[^}]*\bspec: /.test(rest) ? `${tool} with spec` : tool));
    assert.deepEqual([...new Set(called)].sort(), Object.keys(ANSWERS).sort());
    assert.deepEqual(TOOLS.sort(), Object.keys(ANSWERS).sort());
  });
});

// ---------------------------------------------------------------------------
// Each told field, changed by someone else

const bo = { name: "Bo" };
const AT = "2026-12-29T07:08:09.000Z";
const at = "2026-12-29 07:08";
const find = (over) => (b) => b.project.finds.push({ number: 1, description: "Refunds are missing.", source: "LOG-9", needed: false, found_by: "claude (Bo)", at: AT, ...over });
const spec = (name, over = {}) => (b) => {
  b.tools.update_project({ save_spec: { name, text: `Bo's ${name}` } }, bo);
  Object.assign(b.specs.get(name).at(-1), over);
};
const wrote = (over = {}, draft = true) => (b) => {
  b.tools.write_project_plan({ draft, plan: { ...b.versions[0].plan, assumptions: ["Bo's"] } }, bo);
  Object.assign(b.versions.at(-1), over);
};
const put = (over = {}) => (b) => {
  const ref = b.person.put("Bo", "Swap plots", "Two renters asked.");
  const { added, ...rest } = over;
  const log = b.person.change(ref, rest);
  if (added) Object.assign(log.added, added);
};
const change = (ref, over) => (b) => b.person.change(ref, over);
const accept = (over = {}) => (b) => (b.person.accept("Bo"), Object.assign(b.versions.at(-1).accepted, over));
const sendBack = (over = {}) => (b) => (b.person.sendBack("Bo", "Leave the price out."), Object.assign(b.versions.at(-2).sent_back, over));
/** Accepted and sent back again before anyone looked: what was filed is still news. */
const inOneGo = (over = {}) => (b) => (b.person.accept("Bo"), b.person.change("LOG-1", over), b.person.sendBack("Bo", "Smaller."));
const say = (over = {}, ...about) => (b) => (b.person.say("Bo", "By size.", ...about), Object.assign(b.said.at(-1), over));
const answer = (over) => say(over, "price", "One price, or by size?");
const post = (over = {}, text = "Leave the shed out.") => (b) => b.person.post("Bo", text, over);

/**
 * What someone else does, for each told field and each way it is told, and the
 * words that say it. `from`: where the project stands (the seeds); "waiting" when left
 * out. `during`: it happens in the moment the plan is sent, which only that command does.
 */
const CASES = {
  get_project: {
    title: { fact: [(b) => b.person.edit({ title: "Sheds to rent" }), 'title was changed; Logbook doesn\'t say by whom. Now: "Sheds to rent". Before: "Rent a plot online"'] },
    goal: { fact: [(b) => b.person.edit({ goal: "People rent\nsheds too." }), "goal was changed; Logbook doesn't say by whom. It is now:\n  > People rent\n  > sheds too.\n  It was:\n  > People rent a garden plot without phoning.\n"] },
    done_statement: { fact: [(b) => b.person.edit({ done_statement: "Sheds can be rented." }), 'done statement was changed; Logbook doesn\'t say by whom. Now: "Sheds can be rented."'] },
    launch_on: { fact: [(b) => b.person.edit({ launch_on: "2027-06-01" }), 'Now: "2027-06-01". Before: "(empty)"'] },
    status: { fact: [(b) => b.person.edit({ status: "done" }), 'status was changed; Logbook doesn\'t say by whom. Now: "done". Before: "open"'] },
    "repos[]": { fact: [(b) => b.person.edit({ repos: ["acme/plots", "acme/sheds"] }), 'Now: "acme/plots, acme/sheds"'] },
    "people[].name": { fact: [(b) => b.person.edit({ people: [{ name: "Cy", email: "cy@acme.test" }] }), 'list of people was changed; Logbook doesn\'t say by whom. Now: "Cy"'] },
    "finds[].description": { find: [find({ description: "The gate\nis locked." }), "\n  > The gate\n  > is locked.\n"] },
    "finds[].source": { find: [find({ source: "LOG-33" }), "Noticed while building LOG-33, by"] },
    "finds[].needed": { find: [find({ needed: true }), "(the goal needs it)"] },
    "finds[].found_by": { find: [find({ found_by: "claude (Cy)" }), "by Cy,"] },
    "finds[].at": { find: [find(), at] },
    "specs[].name": { document: [spec("sheds.md"), "Bo saved sheds.md (version 1)"] },
    "specs[].version": { document: [spec("prices.md"), "saved prices.md (version 2)"] }, // one that was there before
    "specs[].saved_by": { document: [spec("prices.md", { saved_by: "claude (Cy)" }), "Cy saved prices.md"] },
    "specs[].saved_at": { document: [spec("prices.md", { saved_at: AT }), at] },
    "specs[].summary": { document: [spec("prices.md", { summary: "What it costs." }), "> What it costs."] },
    "added_after_start[].ref": { joined: [put(), 'LOG-7 "Swap plots" is in the project now', "accepted"] },
    "added_after_start[].kind": { joined: [put({ kind: "epic" }), 'The epic LOG-7 "Swap plots"', "accepted"] },
    "added_after_start[].title": { joined: [put({ title: "Swap plots\nin spring" }), '"Swap plots in spring"', "accepted"] },
    "added_after_start[].reason": { joined: [put(), "> Two renters asked.", "accepted"] },
    "added_after_start[].by": { joined: [put(), "put there by Bo,", "accepted"] },
    "added_after_start[].at": { joined: [put({ added: { at: AT } }), at, "accepted"] },
  },
  "get_project with spec": {
    "spec.version": { spec: [spec("project-spec.md"), "changed project-spec.md on the project (version 2)"], session: [spec("planning-session.md"), "saved this planning session (version 4)"] },
    "spec.saved_by": { spec: [spec("project-spec.md", { saved_by: "claude (Cy)" }), "Cy changed project-spec.md"], session: [spec("planning-session.md", { saved_by: "claude (Cy)" }), "Cy saved this planning session"] },
    "spec.saved_at": { spec: [spec("project-spec.md", { saved_at: AT }), at], session: [spec("planning-session.md", { saved_at: AT }), at] },
  },
  list_backlog: {
    "items[].ref": { joined: [put(), 'LOG-1 "Swap plots" is in the project now'] },
    "items[].kind": { joined: [put({ kind: "epic" }), 'The epic LOG-1 "Swap plots"'] },
    "items[].title": { joined: [put({ title: "Swap plots in spring" }), '"Swap plots in spring"'], renamed: [change("LOG-7", { title: "Swap sheds" }), 'LOG-7 "Hoses" is now called "Swap sheds"', "back"] },
    "items[].created_by": { joined: [put({ created_by: "Cy" }), "filed by Cy"] },
    "items[].summary": { joined: [put({ summary: "Spring only." }), "> Spring only."], rescoped: [change("LOG-7", { summary: "Also replaces\nthe taps." }), "LOG-7 \"Hoses\" was given another summary; Logbook doesn't say by whom:\n  > Also replaces\n  > the taps.\n", "back"] },
    "items[].status": { gone: [change("LOG-6", { status: "stuck" }), "was archived unfinished", "archived"], back: [change("LOG-5", { status: "done" }), 'LOG-5 "Free plots page" is in the project again', "archived"] },
    "items[].archived": { gone: [change("LOG-4", { archived: true }), 'LOG-4 "Hold a plot", filed from the plan (hold), was archived unfinished', "back"], back: [change("LOG-5", { archived: false }), 'LOG-5 "Free plots page" is in the project again', "archived"] },
  },
  read_project_plan: {
    version: { plan: [wrote(), "wrote version 2 of the plan"] },
    state: { plan: [wrote({}, false), "wrote version 2 of the plan and put it forward"] },
    written_by: { plan: [wrote({ written_by: "claude (Cy)" }), "Cy wrote version 2"] },
    written_at: { plan: [wrote({ written_at: AT }), at] },
    "accepted.by": { accepted: [accept({ by: "Cy" }), "accepted by Cy"] },
    "accepted.at": { accepted: [accept({ at: AT }), at] },
    "accepted.complete": { accepted: [(b) => b.person.accept("Bo", 2), "not all of it is filed yet"] },
    "sent_back.version": { "sent-back": [sendBack(), "Version 1 was sent back"] },
    "sent_back.by": { "sent-back": [sendBack({ by: "Cy" }), "sent back by Cy"] },
    "sent_back.at": { "sent-back": [sendBack({ at: AT }), at] },
    "sent_back.note": { "sent-back": [sendBack({ note: "Leave the price\nout." }), "\n  > Leave the price\n  > out.\n"] },
    "responses[].kind": { said: [say(), "commented on version 1"] },
    "responses[].version": { said: [answer({ version: 9 }), "asked in version 9"] },
    "responses[].question": { said: [answer({ question: "cost" }), "(cost)"] },
    "responses[].asked": { said: [answer({ asked: "What does it cost?" }), 'answered "What does it cost?"'] },
    "responses[].by": { said: [say({ by: "Cy" }), "Cy commented"] },
    "responses[].at": { said: [say({ at: AT }), at] },
    "responses[].text": { said: [say({ text: "By size,\nnot by place." }), "\n  > By size,\n  > not by place.\n"] },
    "filed[].ref": { filed: [accept(), "Logbook filed 6 of the plan's epics and logs: LOG-1 "] },
    "filed[].title": { filed: [inOneGo({ title: "Book it" }), 'LOG-1 "Book it" (booking)'], renamed: [change("LOG-3", { title: "Book twice" }), 'LOG-3 "Bookings table" is now called "Book twice"', "back"] },
    "filed[].note": { filed: [inOneGo({ note: "Filed without its epic." }), "LOG-1:\n  > Filed without its epic."] },
    "filed[].deleted": { gone: [change("LOG-3", { deleted: true }), 'LOG-3 "Bookings table", filed from the plan (table), was deleted', "back"] },
    "filed[].in_project": { gone: [change("LOG-3", { in_project: false }), 'LOG-3 "Bookings table", filed from the plan (table), was moved out of the project', "back"], back: [change("LOG-8", { in_project: true }), 'LOG-8 "Pay for sheds" is in the project again', "archived"] },
  },
  read_project_channel: {
    "posts[].by": { post: [post({ by: "agent" }), "- Bo's agent wrote in the project's conversation, "] },
    "posts[].from": { post: [post(), "- Bo wrote in the project's conversation, "] },
    "posts[].at": { post: [post({ at: AT }), at] },
    "posts[].kind": { post: [post({ kind: "warning" }), "conversation (a warning), "] },
    "posts[].log": { post: [post({ log: "LOG-9" }), "conversation (about LOG-9), "] },
    "posts[].mentions[]": { post: [post({ kind: "warning", log: "LOG-9", mentions: ["Ana", "Cy"] }), "conversation (a warning, about LOG-9, to Ana, Cy), "] },
    "posts[].text": { post: [post({}, "Leave the shed\nout."), "\n  > Leave the shed\n  > out.\n"] },
    older: { earlier: [(b) => { for (let i = 0; i < 60; i++) b.person.post("Bo", `Word ${i}.`); }, "goes back further than what is read here", "waiting"] },
  },
  write_project_plan: { version: { passed: [wrote(), "Someone else wrote version 2 of the plan in the same moment", "waiting", "put-forward"] } },
};
const COMMANDS = { open: [], look: [], set: [[], { launch_on: "2027-03-01" }], save: [[], { "+said": ["More."] }], check: [], "put-forward": [] };
const go = (m, cmd) => (cmd === "open" ? m.open() : m.run(cmd, ...COMMANDS[cmd]));
const count = (text, part) => text.split(part).length - 1;

const cleanups = [];
const seeds = {};
/** A copy of a Mac and of the Logbook it knows, as one of the seeds has them. */
async function start(t, name) {
  const { state, folder, server } = seeds[name];
  const book = await fakeLogbook(t, { from: state });
  const m = mac(t, book.url, "ana", { quick: true });
  cpSync(folder, dirname(m.path), { recursive: true });
  writeFileSync(m.path, readFileSync(m.path, "utf8").replaceAll(server, new URL(book.url).origin)); // the same Logbook, at another port
  return [book, m];
}

/** Where the project stands when someone else does something. */
before(async () => {
  const t = { after: (fn) => cleanups.push(fn) };
  const book = await fakeLogbook(t, { done: DONE });
  book.tools.update_project({ save_spec: { name: "prices.md", text: "Ten a year." } }, bo);
  const m = await planned(t, book);
  await m.run("put-forward");
  const seed = (name) => (cpSync(dirname(m.path), `${m.HOME}/${name}`, { recursive: true }), (seeds[name] = { state: book.state(), folder: `${m.HOME}/${name}`, server: new URL(book.url).origin }));
  // Version 1 waits, and the leader has changed the plan since.
  const later = async () => m.run("save", [], { "+logs": [{ key: "pay", title: "Pay by card" }] });
  await later();
  seed("waiting");
  // Accepted, with its six filed as LOG-1 to LOG-6.
  book.person.accept("Bo");
  await m.run("look");
  seed("accepted");
  // Sent back, and heard: a log of Bo's is in it too.
  book.person.put("Bo", "Hoses", "Two leak.");
  book.person.sendBack("Bo", "Smaller.");
  await m.run("look");
  assert.equal((await later()).code, 0);
  seed("back");
  // One was put away unfinished, one put away done, and one of Bo's went elsewhere.
  book.person.change("LOG-5", { archived: true });
  book.person.change("LOG-6", { archived: true, status: "done" });
  book.person.change(book.person.put("Bo", "Pay for sheds", "Later."), { in_project: false });
  Object.assign(book.logs.at(-1), { key: "sheds" });
  await m.run("look");
  assert.equal((await later()).code, 0);
  seed("archived");
});
after(() => cleanups.forEach((fn) => fn()));

describe("each told field, changed by someone else", () => {
  test("each has its case, for every way it is told", () => {
    const told = Object.entries(ANSWERS).flatMap(([tool, table]) => Object.entries(table).flatMap(([path, how]) => (how.told ?? []).map((kind) => `${tool} ${path}: ${kind}`)));
    assert.deepEqual(told.filter((x) => !Object.entries(CASES).some(([tool, paths]) => Object.entries(paths).some(([path, kinds]) => Object.keys(kinds).some((kind) => x === `${tool} ${path}: ${kind}`)))), []);
  });

  for (const [tool, path, kind] of [["get_project", "title", "fact"], ["get_project", "finds[].description", "find"], ["get_project", "specs[].version", "document"], ["list_backlog", "items[].ref", "joined"], ["read_project_plan", "filed[].deleted", "gone"], ["list_backlog", "items[].summary", "rescoped"], ["read_project_channel", "posts[].text", "post"]]) {
    test(`${kind}: a session that begins hears it, here and on another Mac, until this one went on after it`, async (t) => {
      const [does, words, from = "waiting"] = CASES[tool][path][kind];
      const [book, m] = await start(t, from);
      does(book);
      const says = async (r) => count(news(await r), words);
      assert.deepEqual([await says(m.run("look")), await says(m.open()), await says(mac(t, book.url).open())], [1, 1, 1]);
      assert.equal((await m.run("save", [], {})).code, 0); // going on is having weighed it
      assert.deepEqual([await says(m.open()), await says(mac(t, book.url).open())], [0, 0]);
    });
  }

  for (const [tool, paths] of Object.entries(CASES)) {
    describe(tool, { concurrency: 4 }, () => {
      for (const [path, kinds] of Object.entries(paths)) {
        for (const [kind, [does, words, from = "waiting", during = null]] of Object.entries(kinds)) {
          test(`${path} (${kind}): ${during ?? "every command"} says it once, and not again`, async (t) => {
            assert.ok(ANSWERS[tool][path].told.includes(kind));
            await Promise.all(
              (during ? [during] : Object.keys(COMMANDS)).map(async (cmd) => {
                const [book, m] = await start(t, from);
                if (during) book.before("write_project_plan", () => does(book));
                else does(book);
                const r = await go(m, cmd);
                const said = during ? r.out : news(r);
                assert.equal(count(said, words), 1, `${cmd} should say ${JSON.stringify(words)} once:\n${r.out}${r.err}`);
                const next = await m.run("look");
                assert.equal(count(news(next), words), 0, `said again after ${cmd}:\n${next.out}`);
              }),
            );
          });
        }
      }
    });
  }
});

describe("what others put into the project, or took out of it", () => {
  const { plan: p } = projectDraft();
  const swap = { ...p.logs[0], key: "swap", title: "Swap a plot", epic: "site", blocked_by: [] };

  test("after the plan was accepted: told with who and why, beside what was filed; put forward stops for it once", async (t) => {
    const [book, m] = await start(t, "accepted");
    book.person.put("Bo", "Swap plots between renters", "Two renters asked.");
    book.person.sendBack("Bo", "Add swapping.");
    const r = await m.open();
    assert.match(news(r), /^- LOG-7 "Swap plots between renters" is in the project now, put there by Bo, .*:\n  > Two renters asked\.$/m);
    assert.match(r.is("note"), /Compare each log that joined, or has another summary, with the plan\. Is one the same work\? Then ask which of the two stays; recommend the one on the board/);
    assert.match(news(r), /^- Logbook filed 6 of the plan's epics and logs: /m);
    assert.deepEqual([r.all("filed_before"), r.all("in_project")], [[], []]); // not a second time
    assert.deepEqual((await m.run("save", [], { "+logs": [swap] })).code, 0);
    m.briefs({ swap: projectFiles().briefs.table });
    const again = await m.open();
    assert.deepEqual([again.all("filed_before").length, again.all("in_project")], [6, ["LOG-7 Swap plots between renters, by Bo: Two renters asked."]]); // the state, every time
    book.person.put("Bo", "Hoses", "Two leak.");
    const stop = await m.run("put-forward");
    assert.match(stop.is("say"), /^Nothing is put forward yet: LOG-8 joined the project since you last heard\. Shall I change the plan/);
    assert.equal((await m.run("put-forward")).code, 0);
  });

  test("before any plan was accepted: told as well, by who filed it; what is there already is on the first list", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    book.person.put("Bo", "The old page", "As it is.");
    const m = mac(t, book.url);
    const first = await m.open();
    assert.equal(news(first), "- This is the project's first planning session. What is in the project already:\n  > LOG-1 The old page, by Bo: As it is.\n");
    assert.deepEqual(first.all("in_project"), []); // not a second time
    assert.deepEqual((await m.open()).all("in_project"), ["LOG-1 The old page, by Bo: As it is."]);
    book.person.put("Ana", "Swap plots", "");
    assert.match(news(await m.run("save", [], {})), /^- LOG-2 "Swap plots" is in the project now, filed by Ana \(the leader\)$/m);
  });

  test("a filed log that was deleted is never said to stay: the plan doesn't go forward with a hole in it", async (t) => {
    const [book, m] = await start(t, "back");
    book.person.change("LOG-3", { deleted: true });
    book.person.change("LOG-4", { in_project: false });
    const r = await m.open();
    assert.match(r.is("note"), /Ask whether what is gone is planned again or left out of the plan\. Logbook files a key once, so planned again it needs a new one\./);
    await m.run("save", [], {});
    const again = await m.open();
    assert.deepEqual(again.all("filed_before").slice(2, 5), ["LOG-3 Bookings table (table), deleted since", "LOG-4 Hold a plot (hold), moved out of the project since", "LOG-5 Free plots page (page)"]);
    for (const x of [r, again]) assert.doesNotMatch(x.out, /stays? as (it is|they are)/);
    const stop = await m.run("put-forward");
    assert.equal(stop.is("put_forward"), "no");
    assert.match(stop.is("problem"), /^Log "Bookings table" \(table\) was filed before as LOG-3, which was deleted since\. Accepting this plan doesn't bring it back: plan it again under a new key, or take it out$/);
    assert.ok(stop.all("warning").some((w) => /^Log "Hold a plot" \(hold\) was filed before as LOG-4, which is not in the project any more\./.test(w)));
    m.briefs({ "table-2": projectFiles().briefs.table });
    assert.equal((await m.run("save", [], { "+logs": [{ ...p.logs[0], key: "table-2" }, { key: "hold", blocked_by: ["table-2"] }], "-logs": ["table"] })).code, 0);
    assert.equal((await m.run("put-forward")).code, 0);
    book.person.accept("Bo");
    assert.deepEqual(book.filed.filter((f) => f.title === "Bookings table").map((f) => [f.ref, f.deleted]), [["LOG-3", true], ["LOG-8", false]]);
  });

  test("one that leaves again is told, and one that is finished and archived hasn't left", async (t) => {
    const [book, m] = await start(t, "back");
    book.person.change("LOG-7", { in_project: false });
    book.person.change("LOG-3", { status: "done", archived: true });
    assert.match(news(await m.run("look")), /^- LOG-7 "Hoses" is no longer in the project\n$/);
  });

  test("one that came and was put away before anyone looked is told when it comes back, with who and why", async (t) => {
    const [book, m] = await start(t, "accepted");
    const ref = book.person.put("Bo", "Swap plots", "Two renters asked.");
    book.person.change(ref, { archived: true });
    assert.equal((await m.run("look")).is("new"), "0");
    book.person.change(ref, { archived: false });
    assert.match(news(await m.run("look")), /^- LOG-7 "Swap plots" is in the project now, put there by Bo, .*:\n  > Two renters asked\.\n$/);
  });

  test("more than one page of them is read whole, also while they shift", async (t) => {
    const [book, m] = await start(t, "back");
    book.rows = 2;
    book.after("list_backlog", () => book.person.change("LOG-7", { in_project: false })); // the first page's
    const r = await m.run("look");
    assert.equal(news(r), '- LOG-7 "Hoses" is no longer in the project\n', r.out);
  });
  test("pages that never bring the list to an end: it says so and stops, and tells nobody that a log is gone", async (t) => {
    const [book, m] = await start(t, "back");
    book.rows = 1;
    const r = await m.run("look");
    assert.deepEqual([r.code, r.is("stopped"), news(r)], [2, "logs-moving", ""]);
    book.rows = 200;
    assert.equal((await m.run("look")).is("new"), "0");
  });
});

describe("the project's conversation", () => {
  const posts = (r) => [...news(r).matchAll(/^  > (Word \d+)\.$/gm)].map((x) => x[1]);
  const talk = (book, from, to) => { for (let i = from; i <= to; i++) book.person.post("Bo", `Word ${i}.`); };
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `Word ${from + i}`);

  test("a plan put forward stops for it once, whoever's agent or person wrote", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.post("Bo", "Leave the shed out.");
    book.person.post("Cy", "The shed is closed.", { by: "agent" });
    const r = await m.run("put-forward");
    assert.equal(r.is("say"), "Nothing is put forward yet: Bo and Cy's agent wrote in the project's conversation since you last heard. Shall I change the plan for it, or put it forward as it is?");
    assert.match(news(r), /^- Bo wrote in the project's conversation, .*:\n  > Leave the shed out\.\n- Cy's agent wrote in the project's conversation, .*:\n  > The shed is closed\.\n$/);
    assert.match((await m.run("put-forward")).is("put_forward"), /^version 2 /);
  });

  test("one written while the plan is checked stops it too", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.after("list_labels", () => book.person.post("Bo", "Leave the shed out."));
    const r = await m.run("put-forward");
    assert.deepEqual([r.is("stopped"), count(news(r), "> Leave the shed out."), book.versions.length], ["news", 1, 1], r.out);
  });

  test("the first time only its newest page is read, and that there is more is said; from then on all of it, in the order it was written", async (t) => {
    const book = await fakeLogbook(t, { done: DONE });
    talk(book, 1, 120);
    const m = mac(t, book.url);
    const r = await m.open();
    assert.deepEqual([posts(r), count(news(r), "goes back further than what is read here")], [range(71, 120), 1]);
    talk(book, 121, 250);
    const next = await m.run("look");
    assert.deepEqual([posts(next), count(news(next), "goes back further")], [range(121, 250), 0]);
    assert.equal((await m.run("look")).is("new"), "0");
    // Another Mac goes on from what the saved session weighed, not from the newest page.
    assert.equal((await m.run("save", [], {})).code, 0);
    talk(book, 251, 320);
    assert.deepEqual(posts(await mac(t, book.url).open()), range(251, 320));
  });

  test("what the leader's other agents write is told, as theirs and once, and so is what the leader wrote in the app", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.post("Ana", "The taps leak too.", { by: "agent", kind: "warning", log: "LOG-9" });
    book.person.post("Ana", "Cash only, please.");
    const r = await m.run("put-forward");
    assert.match(news(r), /^- Your agent wrote in the project's conversation \(a warning, about LOG-9\), .*:\n  > The taps leak too\.\n- Ana \(the leader\) wrote in the project's conversation, .*:\n  > Cash only, please\.\n$/);
    assert.match(r.is("say"), /^Nothing is put forward yet: your agent and you wrote in the project's conversation since you last heard\./);
    assert.match(r.is("note"), /What Ana said in the app is the leader's own/);
    assert.match((await m.run("put-forward")).is("put_forward"), /^version 2 /);
    book.person.post("Ana", "Two taps now.", { by: "agent" });
    assert.doesNotMatch((await m.run("look")).is("note"), /leader's own/); // an agent's word never is
  });

  test("a Mac behind the saved session doesn't tell again what was weighed on the other one", async (t) => {
    const [book, first] = await start(t, "waiting");
    talk(book, 1, 1);
    assert.deepEqual(posts(await first.run("look")), range(1, 1));
    await first.run("save", [], {});
    talk(book, 2, 3);
    const other = mac(t, book.url);
    assert.deepEqual(posts(await other.open()), range(2, 3));
    assert.equal((await other.run("save", [], { "+said": ["Weighed."] })).code, 0);
    talk(book, 4, 4);
    assert.deepEqual([posts(await first.run("look")), posts(await first.run("look"))], [range(4, 4), []]);
    assert.deepEqual(posts(await first.open("--take-over")), range(4, 4)); // whoever begins hears what was not weighed yet, and no more
  });

  test("what is there for people only isn't shown to agents: said wherever someone is sent there, or may miss it", async (t) => {
    const [book, m] = await start(t, "waiting");
    assert.match((await m.open()).all("note").join("\n"), /for people only isn't shown to agents: the leader reads that in the app/);
    assert.match((await mac(t, book.url, "bo").open()).is("say"), /write in the project's conversation \(not for people only: agents aren't shown that\); or take over/);
  });

  test("Logbook's own lines are no news, and no reason to save the session again", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.post("Bo", "Leave the shed out.");
    await m.run("look");
    await m.run("save", [], {});
    const had = book.specs.get("planning-session.md").length;
    book.person.post("Logbook", "LOG-1 was merged.", { by: "logbook", kind: "status", milestone: "merged", log: "LOG-1" });
    const other = mac(t, book.url);
    for (const r of [await m.run("save", [], {}), await m.open(), await other.open(), await other.run("save", [], {})]) assert.deepEqual([r.code, r.is("new"), count(r.out, "Leave the shed out")], [0, "0", 0], r.out);
    assert.equal(book.specs.get("planning-session.md").length, had);
  });

  test("whoever takes the session over hears what was written there, by its former leader too", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.post("Cy", "The shed is closed.");
    book.person.post("Ana", "Bo, take it from here.");
    await m.run("look");
    await m.run("save", [], {});
    const b = mac(t, book.url, "bo");
    const told = async (r) => ["> The shed is closed.", "- Ana wrote in the project's conversation"].map((x) => count(news(r), x));
    assert.deepEqual(await told(await b.open("--take-over")), [1, 1]);
    assert.deepEqual(await told(await b.open()), [1, 1]); // until Bo has gone on after it
    await b.run("save", [], {});
    assert.deepEqual(await told(await b.open()), [0, 0]);
  });

  test("a place in it that Logbook doesn't take any more: it is read from the newest again, so nothing is lost", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.post("Bo", "Leave the shed out.");
    await m.run("look");
    const d = m.draft();
    d.project.shown.channel.cursor = "gone";
    writeFileSync(m.path, JSON.stringify(d));
    book.person.post("Bo", "And the taps.");
    assert.deepEqual([count(news(await m.run("look")), "> And the taps."), (await m.run("look")).is("new")], [1, "0"]);
  });

  test("a Logbook without it: all the rest goes on as it did, and nobody is sent there", async (t) => {
    const book = await fakeLogbook(t, { done: DONE, noTools: /channel/ });
    const m = await planned(t, book);
    book.person.say("Bo", "By size.");
    assert.equal(count(news(await m.run("look")), "Bo commented on version 1"), 1);
    assert.match((await m.run("put-forward")).is("put_forward"), /^version 1 /);
    const asks = async (b) => (await mac(t, b.url, "bo").open()).is("say");
    assert.match(await asks(book), /You can leave it to them and answer or comment on the plan; or take over/);
    assert.doesNotMatch((await m.open()).out, /for people only/);
  });
});

describe("the words", () => {
  const event = (kind, over) => ({ kind, by: "Bo", at: AT, version: 1, note: "n", ...over });
  test("what the leader did in the app is theirs, and isn't asked again", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.say("Ana", "By size.", "price", "One price, or by size?");
    book.person.sendBack("Ana", "Smaller.");
    const r = await m.run("put-forward");
    assert.match(news(r), /^- Version 1 was sent back by Ana \(the leader\), [^]*^- Ana \(the leader\) answered "One price, or by size\?"/m);
    assert.match(r.is("note"), /What Ana said in the app is the leader's own: take it as decided, and don't ask it again\./);
    assert.match(r.is("say"), /^Nothing is put forward yet: you sent the plan back, you answered or commented since you last heard\./);
    assert.doesNotMatch(advice([event("said")], "Ana"), /leader's own/);
  });
  test("times are the ones on the person's own clock", async (t) => {
    const [book, m] = await start(t, "waiting");
    post({ at: AT })(book);
    m.env.TZ = "America/Los_Angeles";
    assert.match(news(await m.run("look")), /conversation, 2026-12-28 23:08:/);
    assert.equal(when("soon"), "Invalid Date"); // whatever comes, it doesn't stop there
  });
  test("the lists of open say of a filed log what it was filed without, and of each whether it is done or stuck", async (t) => {
    const [book, m] = await start(t, "back");
    book.person.change("LOG-3", { note: "Filed without its epic.", status: "stuck" });
    book.person.change("LOG-4", { status: "done" });
    book.person.change("LOG-7", { status: "stuck" });
    const r = await m.open();
    assert.deepEqual([...r.all("filed_before").slice(2, 4), ...r.all("in_project")], ["LOG-3 Bookings table (table), stuck: Filed without its epic.", "LOG-4 Hold a plot (hold), done", "LOG-7 Hoses, stuck, by Bo: Two leak."]);
  });
  test("only what bears on the plan stops it; several things are one sentence", () => {
    assert.equal(bearing([event("sent-back"), { kind: "joined", ref: "LOG-7" }, { kind: "joined", ref: "LOG-9" }, { kind: "gone", ref: "LOG-1", state: "deleted" }, { kind: "gone", ref: "LOG-2", state: "deleted" }], "Ana"), "Bo sent the plan back, LOG-7 and LOG-9 joined the project, LOG-1 and LOG-2 were deleted");
    assert.equal(bearing([{ kind: "rescoped", ref: "LOG-7" }, { kind: "rescoped", ref: "LOG-9" }], "Ana"), "LOG-7 and LOG-9 were given another summary");
    assert.equal(bearing([{ kind: "fact", name: "title" }, { kind: "find", needed: false }, { kind: "document" }, { kind: "renamed" }], "Ana"), "");
  });
  test("what is told without stopping, put-forward tells and goes on", async (t) => {
    const [book, m] = await start(t, "waiting");
    book.person.edit({ title: "Sheds", people: [{ name: "Cy", email: "cy@acme.test" }] });
    find({ needed: false })(book);
    spec("prices.md")(book);
    const r = await m.run("put-forward");
    assert.deepEqual([r.code, r.is("new"), r.is("put_forward")], [0, "4", "version 2 of PRJ-4: 2 epics, 4 logs"], r.out);
  });
  test("what the first list of open has is not what it has just told", async (t) => {
    const [book, m] = await start(t, "waiting");
    find({})(book);
    spec("sheds.md")(book);
    book.person.edit({ goal: "People rent sheds." });
    put()(book);
    const { out } = await m.open();
    for (const words of ["Refunds are missing.", "sheds.md", "People rent sheds.", "Swap plots"]) assert.equal(count(out, words), 1, `${words}\n${out}`);
    const again = (await m.open(), await m.run("save", [], {}), await m.open()).out;
    for (const words of ["Refunds are missing.", "sheds.md", "People rent sheds.", "Swap plots"]) assert.equal(count(again, words), 1, `${words}\n${again}`);
  });
  test("a log is known by whichever answer has it: what the plan says of it goes first, then why it was added", () => {
    const rows = [{ ref: "LOG-10", title: "Ten", created_by: "Cy", summary: "In short", status: "done", archived: true }, { ref: "LOG-9", title: "Nine", created_by: "Cy", status: "backlog", archived: true }];
    const [nine, ten, gone] = logsOf({ added_after_start: [{ ref: "LOG-10", kind: "log", title: "Ten", reason: "Asked for", by: "claude (Bo)", at: AT }] }, rows, [{ ref: "LOG-11", key: "k", kind: "log", title: "Gone", deleted: true, in_project: false, note: null }]);
    assert.deepEqual([nine.state, ten.state, ten.by, ten.why, gone.state], ["archived", "", "claude (Bo)", "Asked for", "deleted"]);
  });
});

describe("the stand-in the other tests use", () => {
  test("answers as Logbook does: every field it gives is a recorded one, and every told one is there", async (t) => {
    const [book] = await start(t, "archived");
    const b = book;
    find({})(b);
    b.person.edit({ people: [{ name: "Cy", email: "cy@acme.test" }], repos: ["acme/plots"], launch_on: "2027-03-01" });
    b.tools.write_project_plan({ plan: { ...b.versions.at(-1).plan, logs: [...b.versions.at(-1).plan.logs, { ...b.versions.at(-1).plan.logs[0], key: "x" }] } }, bo);
    b.person.say("Bo", "By size.", "price", "One price, or by size?");
    b.person.change("LOG-1", { deleted: true });
    b.person.accept("Bo");
    b.person.put("Bo", "Shears", "Blunt.");
    for (let i = 0; i < 60; i++) b.person.post("Bo", "Blunt.", { log: "LOG-1", mentions: ["Ana"] });
    const { tools } = b;
    const at4 = { project: "PRJ-4" };
    const answers = {
      whoami: [tools.whoami({}, { name: "Ana", email: "ana@acme.test" })],
      list_projects: [tools.list_projects()],
      list_labels: [tools.list_labels()],
      get_project: [tools.get_project(at4)],
      "get_project with spec": [tools.get_project({ ...at4, spec: "project-spec.md" })],
      list_backlog: [tools.list_backlog({ ...at4, include_done: true, include_archived: true, limit: 200 }), tools.list_backlog({ ...at4, limit: 1 })],
      read_project_plan: [tools.read_project_plan(at4), tools.read_project_plan({ ...at4, since: 0 })],
      update_project: [tools.update_project({ save_spec: { name: "a.md", text: "a" } }, bo)],
      read_project_channel: [tools.read_project_channel(at4), tools.read_project_channel({ ...at4, after: tools.read_project_channel(at4).cursor })],
      write_project_plan: [tools.write_project_plan({ draft: true, plan: { ...b.versions[0].plan } }, bo)],
    };
    assert.equal(answers.write_project_plan[0].error, "conflict"); // accepted: nothing is written
    answers.write_project_plan = [(b.person.sendBack("Bo", "Smaller."), tools.write_project_plan({ draft: true, plan: { ...b.versions[0].plan } }, bo))];
    for (const [tool, given] of Object.entries(answers)) {
      const table = ANSWERS[tool];
      const has = fields(given);
      assert.deepEqual([...has].filter((x) => !(x in table)), [], `${tool}: not a field of Logbook's`);
      assert.deepEqual(Object.keys(table).filter((x) => table[x].told && !has.has(x)), [], `${tool}: told, and not in the stand-in's answer`);
    }
  });
});
