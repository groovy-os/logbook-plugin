// A session can begin a command from many places: with a draft of its own that is
// up to date, behind, or older than this plugin; without one; taken over from
// someone; or after a Mac that stopped between two writes. What others did
// meanwhile is told from each of them, once, and what the leader said is there.
//
// STARTS is that list. Each start is run with everything someone else can do
// (ACTS), a bundle at a time, before each command.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeLogbook } from "./fake-logbook.mjs";
import { projectFiles } from "./fixtures.mjs";
import { DONE, mac, news, planned, whole } from "./mac.mjs";
import { ANSWERS, KINDS } from "../project-news.mjs";

const SESSION = "planning-session.md";
const SPEC = "project-spec.md";
const text = (b, name) => b.specs.get(name).at(-1).text;
const count = (all, part) => all.split(part).length - 1;
/** Without the numbers, which depend on where it began. */
const plain = (x) => x.replace(/[Vv]ersion \d+/g, "version #").replace(/LOG-\d+/g, "LOG-#");

// ---------------------------------------------------------------------------
// What someone else does, and what is said of it: { kind: words }. In both, Bo
// is whoever isn't leading the session: Ana, where Bo leads it.

const ACTS = {
  "the project itself": {
    does: (b, bo) => {
      b.person.edit({ title: "Sheds to rent", goal: "People rent sheds.", done_statement: "Sheds can be rented.", launch_on: "2027-06-01", repos: ["acme/plots", "acme/sheds"], people: [{ name: "Cy", email: "cy@acme.test" }] });
      b.project.finds.push({ number: b.project.finds.length + 1, description: "Refunds are missing.", source: "LOG-33", needed: true, found_by: `claude (${bo.name})`, at: "2026-12-29T07:08:09.000Z" });
      b.tools.update_project({ save_spec: { name: "sheds.md", text: "Six sheds." } }, bo);
    },
    said: {
      fact: ['title was changed; Logbook doesn\'t say by whom. Now: "Sheds to rent"', 'goal was changed; Logbook doesn\'t say by whom. Now: "People rent sheds."', 'done statement was changed; Logbook doesn\'t say by whom. Now: "Sheds can be rented."', 'launch date was changed; Logbook doesn\'t say by whom. Now: "2027-06-01"', 'Now: "acme/plots, acme/sheds"', 'list of people was changed; Logbook doesn\'t say by whom. Now: "Cy"'],
      find: ["Noticed while building LOG-# (the goal needs it), by Bo"],
      document: ["Bo saved sheds.md (version #) on the project"],
    },
    stands: ["title: Sheds to rent", "goal: People rent sheds.", "done statement: Sheds can be rented.", "launch date: 2027-06-01", "list of repositories: acme/plots, acme/sheds", "list of people: Cy", "finds: Refunds are missing. (the goal needs it), by Bo", "sheds.md (version #), by Bo"],
  },
  "a log of theirs": { does: (b, bo) => b.person.put(bo.name, "Swap plots", "Two renters asked."), said: { joined: ['LOG-# "Swap plots" is in the project now'] }, stands: ['LOG-# "Swap plots", by Bo'] },
  "their project spec": { does: (b, bo) => b.tools.update_project({ save_spec: { name: SPEC, text: "Bo's own words." } }, bo), said: { spec: [`Bo changed ${SPEC} on the project (version #)`] } },
  "an answer": { needs: (b) => b.versions.length, does: (b, bo) => b.person.say(bo.name, "By size.", "price", "One price, or by size?"), said: { said: ['Bo answered "One price, or by size?" (price)'] } },
  "in the leader's session": {
    needs: (b) => b.specs.has(SESSION),
    does: (b, bo) => b.tools.update_project({ save_spec: { name: SESSION, text: text(b, SESSION).replace("# Planning session", "# Our planning session") } }, bo),
    said: { session: ["Bo saved this planning session (version #)"] },
  },
  "the project closed": { needs: (b) => b.project.status === "open", does: (b, bo) => b.person.edit({ status: "closed" }), said: { fact: ['status was changed; Logbook doesn\'t say by whom. Now: "closed"'] }, stands: ["status: closed"] },
  "a plan of theirs": {
    needs: (b) => b.versions.length && b.versions.at(-1).state !== "accepted",
    does: (b, bo) => b.tools.write_project_plan({ draft: true, plan: { ...b.versions.at(-1).plan, assumptions: ["Bo's"] } }, bo),
    said: { plan: ["Bo wrote version # of the plan"] },
  },
  "the plan accepted": { needs: (b) => b.versions.at(-1)?.state === "ready", does: (b, bo) => b.person.accept(bo.name), said: { accepted: ["version # was accepted by Bo"], filed: [/Logbook filed \d+ of the plan's epics and logs/] } },
  "the plan sent back": { needs: (b) => ["ready", "accepted"].includes(b.versions.at(-1)?.state), does: (b, bo) => b.person.sendBack(bo.name, "Leave the price out."), said: { "sent-back": ["version # was sent back by Bo"] } },
  "filed logs": {
    needs: (b) => b.filed.length,
    does: (b, bo) => {
      const ref = (key) => b.logs.find((l) => l.key === key).ref;
      b.person.change(ref("table"), { deleted: true });
      b.person.change(ref("hold"), { archived: true });
      b.person.change(ref("page"), { in_project: false });
      b.person.change(ref("pay"), { title: "Pay for sheds" });
    },
    said: { gone: ["filed from the plan (table), was deleted", "filed from the plan (hold), was archived unfinished", "filed from the plan (page), was moved out of the project"], renamed: ['LOG-# "Pay by card" is now called "Pay for sheds"'] },
    stands: ['LOG-# "Bookings table", which was deleted', 'LOG-# "Hold a plot", which was archived unfinished', 'LOG-# "Free plots page", which was moved out of the project', 'LOG-# "Pay for sheds"'],
  },
};
/** Told nowhere here, and why. */
const NOT_HERE = {
  back: "a log can only come back after it was told as gone: project-news.test.mjs has it, from every command",
  passed: "it happens in the moment a plan is sent, not before a command begins",
};
/** Told by comparing with what the session had; where nothing recorded that, how it stands is told instead. */
const COMPARED = ["fact", "find", "document", "joined", "gone", "renamed", "filed"];
const all = ["the project itself", "a log of theirs", "their project spec", "an answer"];
const BUNDLES = [[], [...all, "the plan accepted"], [...all, "the plan sent back", "filed logs"], ["a plan of theirs", "a log of theirs"], ["in the leader's session", "their project spec"], ["the project closed", ...all]];

// ---------------------------------------------------------------------------
// Where a session can begin

const LAST = "Decided last: one price for all.";
const COMMANDS = { open: [], look: [], set: [[], { launch_on: "2027-03-01" }], save: [[], { "+said": ["More."] }], check: [], "put-forward": [] };
const specFile = (m) => join(dirname(m.path), SPEC);
/** What the leader decides last, in every part a save sends. */
const decides = async (m) => {
  writeFileSync(specFile(m), `# Rent a plot\n${LAST}\n`);
  m.briefs({ pay: `${projectFiles().briefs.pay}\n\n${LAST}` });
};
const LATER = { "+said": [LAST], "+logs": [{ key: "pay", title: "Pay by card" }] };
const change = (m, fn) => {
  const d = m.draft();
  fn(d);
  writeFileSync(m.path, JSON.stringify(d));
};
/** A draft as an earlier plugin left it: nothing of what was shown, of what the project was, or of where it was started. */
const older = (project) => ["shown", "facts", "server", "as_read"].forEach((k) => delete project[k]);
/** The saved session as an earlier plugin wrote it. */
const olderSession = (b) => {
  const last = b.specs.get(SESSION).at(-1);
  last.text = last.text.replace(/^(.*?)(\{.*"draft":.*)$/m, (line, mark, json) => {
    const v = JSON.parse(json);
    delete v.spec;
    older(v.draft.project);
    return mark + JSON.stringify(v);
  });
};

/**
 * name → how it comes about: `make(book, m)` from a plan of Ana's that is saved as a
 * draft; answers the Mac that goes on (none: one without a draft). `before`: words
 * that are told there though nobody did anything meanwhile, by kind; `begins`: the
 * same, but only by `open`, since an agent that begins hears what the session
 * hasn't been saved after; `always`: also beside what else is done here; `unseen`:
 * nothing recorded what the leader had seen; `holds: false`: what the leader
 * decided last never left the Mac that stopped, or nobody decided anything.
 */
const drafted = async (book, m) => (await decides(m), assert.equal((await m.run("save", [], LATER)).code, 0), m);
const forward = async (book, m) => (await drafted(book, m), assert.equal((await m.run("put-forward")).code, 0), m);
const STARTS = {
  "a draft that is up to date": { make: drafted },
  "a draft whose plan waits": { make: forward },
  "a draft beside a plan that was accepted": { make: async (book, m) => (await forward(book, m), book.person.accept("Bo"), await m.run("look"), m), begins: { accepted: ["version # was accepted by Bo"], filed: [/Logbook filed/] } },
  "a draft beside a plan that was sent back": { make: async (book, m) => (await forward(book, m), book.person.accept("Bo"), book.person.sendBack("Bo", "Smaller."), await m.run("look"), m), begins: { "sent-back": ["version # was sent back by Bo"], filed: [/Logbook filed/] } },
  "a draft of a project that was closed": { make: async (book, m) => (await drafted(book, m), book.person.edit({ status: "closed" }), await m.run("look"), m), begins: { fact: ['Now: "closed"'] } },
  "a draft whose leader was told something and hasn't gone on since": {
    make: async (book, m) => {
      const refs = ["Hoses", "Paths"].map((title) => book.person.put("Bo", title, "Two leak."));
      await m.run("look");
      await drafted(book, m); // so both are weighed
      book.person.change(refs[0], { in_project: false });
      book.person.put("Bo", "Keys", "Three are lost.");
      const locks = book.person.put("Bo", "Locks", "All new.");
      book.project.finds.push({ number: 1, description: "Mud on the paths.", source: "LOG-34", needed: false, found_by: "claude (Bo)", at: "2026-12-29T06:08:09.000Z" });
      book.tools.update_project({ save_spec: { name: "paths.md", text: "Two paths." } }, { name: "Bo" });
      await m.run("look");
      book.person.change(locks, { archived: true });
      book.person.change(refs[1], { in_project: false });
      return m;
    },
    before: { gone: ['LOG-# "Paths" is no longer in the project', 'LOG-# "Locks" was archived unfinished'] },
    begins: { gone: ['LOG-# "Hoses" is no longer in the project'], joined: ['LOG-# "Keys" is in the project now'], find: ["Noticed while building LOG-#, by Bo"], document: ["Bo saved paths.md (version #) on the project"] },
    always: true,
  },
  "a draft whose leader heard on another Mac that a log is gone": {
    make: async (book, m, other) => {
      await drafted(book, m);
      const ref = book.person.put("Bo", "Hoses", "Two leak.");
      await m.run("look");
      assert.equal((await other.open()).code, 0);
      book.person.change(ref, { in_project: false });
      assert.equal((await other.run("save", [], { "+said": ["One."] })).code, 0);
      return m;
    },
    before: { gone: ['LOG-# "Hoses" is no longer in the project'], session: ["Ana (the leader) saved this planning session (version #) from another place"] },
  },
  "a draft several versions behind": {
    make: async (book, m, other) => {
      assert.equal((await other.open()).code, 0);
      for (const more of ["One.", "Two."]) assert.equal((await other.run("save", [], { "+said": [more] })).code, 0);
      await drafted(book, other);
      return m;
    },
    before: { session: ["Ana (the leader) saved this planning session (version #) from another place"], spec: [`Ana (the leader) changed ${SPEC}`], plan: [] },
  },
  "a draft an earlier plugin left": { make: async (book, m) => (await drafted(book, m), change(m, (d) => older(d.project)), m), only: ["open"], unseen: true, asks: "in the leader's session" }, // whether this is the right Logbook, since that session isn't the one it saved
  "the same, on the Logbook it was started on": { make: async (book, m) => (await drafted(book, m), olderSession(book), change(m, (d) => { const { server } = d.project; older(d.project); d.project.server = server; }), m), unseen: true },
  "a session taken over from someone else": {
    by: "bo",
    make: async (book, m, other) => (await drafted(book, m), assert.equal((await other.open("--take-over")).code, 0), other),
  },
  // No draft: only `open` can begin.
  "no draft": { make: async (book, m) => void (await drafted(book, m)) },
  "no draft, and a plan that waits": { make: async (book, m) => void (await forward(book, m)) },
  "no draft, and a session an earlier plugin saved": { make: async (book, m) => (await drafted(book, m), olderSession(book)), none: true, unseen: true },
  "no draft, and someone else's session": { by: "bo", make: async (book, m) => void (await drafted(book, m)), stops: "someone-planning" },
  "no draft, and a project nobody has planned": { make: async (book) => void (book.specs.clear(), (book.versions.length = 0)), blank: true, holds: false },
  "no draft, and only a plan": { make: async (book, m) => (await drafted(book, m), book.specs.delete(SESSION), undefined), blank: true, stops: "newer-plan", holds: false },
  "no draft, and a session nobody can read": { make: async (book, m) => (await drafted(book, m), book.tools.update_project({ save_spec: { name: SESSION, text: "Oops." } }, { name: "Bo" }), undefined), blank: true, stops: "newer-plan", holds: false, unread: true },
};
// A save writes the session, the project's spec and the plan; putting forward writes the session a second time. `set` writes once.
for (const [cmd, writes] of [["save", 3], ["put-forward", 4]]) {
  for (let n = 0; n <= writes; n++) {
    for (const unheard of n ? (n < writes ? [false, true] : [true]) : [false]) {
      const stopped = async (book, m) => {
        await decides(m);
        change(m, (d) => { d.said.push(LAST); d.plan.logs.find((l) => l.key === "pay").title = "Pay by card"; });
        book.stop(() => m.child.kill("SIGKILL"), n, unheard);
        assert.equal((await m.run(cmd, [], cmd === "save" ? {} : undefined)).code, null);
        return m;
      };
      const name = `${cmd} stopped ${n ? `after ${n} of its ${writes} writes${unheard ? ", the last unheard of" : ""}` : "before it sent anything"}`;
      STARTS[name] = { make: stopped };
      if (!unheard || n === writes) STARTS[`no draft, and elsewhere a ${name}`] = { make: async (book, m) => void (await stopped(book, m)), holds: n > 0 };
    }
  }
}
const setStops = async (book, m) => {
  book.stop(() => m.child.kill("SIGKILL"), 1, true);
  assert.equal((await m.run("set", [], { goal: "Ana's own words." })).code, null);
  return m;
};
STARTS["set stopped before it heard that it was done"] = { make: async (book, m) => (await drafted(book, m), setStops(book, m)) };
// Logbook gives no name for it, so there it can't be known for hers.
STARTS["no draft, and elsewhere a set stopped before it heard that it was done"] = { make: async (book, m) => (await drafted(book, m), void (await setStops(book, m))), before: { fact: ["goal was changed; Logbook doesn't say by whom."] } };

/** Can't happen, and why. */
const NEVER = [
  "a draft newer than the session on the project: a save sends the session first, and an older copy there means it was never sent, which is `stopped before it sent anything`",
  "a plan accepted, sent back or closed since, unseen: that is what someone else did, so it is in ACTS, before every start",
  "`look`, `check` or `open` stopped between two writes: there is no such moment, since they send nothing",
];

// ---------------------------------------------------------------------------

const cleanups = [];
const seeds = {};
const folderOf = (m) => dirname(m.path);

before(async () => {
  const t = { after: (fn) => cleanups.push(fn) };
  const first = await fakeLogbook(t, { done: DONE });
  const m = await planned(t, first);
  await Promise.all(Object.entries(STARTS).map(async ([name, { make, by, none }]) => {
    const book = await fakeLogbook(t, { from: first.state() });
    const quick = !name.includes("stopped"); // that one has to be a process that can be stopped
    const own = copyOf(t, m, first.url, book.url, "ana", { quick });
    const other = mac(t, book.url, by, { quick });
    const goes = await make(book, own, other);
    seeds[name] = { state: book.state(), mac: none ? null : (goes ?? null), url: book.url };
  }));
});
after(() => cleanups.forEach((fn) => fn()));

/** The same Mac again, connected to a copy of that Logbook. */
function copyOf(t, m, was, url, who, how) {
  const it = mac(t, url, who, how);
  cpSync(folderOf(m), folderOf(it), { recursive: true });
  writeFileSync(it.path, readFileSync(it.path, "utf8").replaceAll(new URL(was).origin, new URL(url).origin));
  return it;
}
async function start(t, name) {
  const seed = seeds[name];
  const book = await fakeLogbook(t, { from: seed.state });
  const who = STARTS[name].by;
  return [book, seed.mac ? copyOf(t, seed.mac, seed.url, book.url, who, { quick: true }) : mac(t, book.url, who, { quick: true })];
}
const go = (m, cmd) => (cmd === "open" ? m.open() : m.run(cmd, ...COMMANDS[cmd]));

test("everything that is told is done by someone here, or stands with why not", () => {
  const done = new Set(Object.values(ACTS).flatMap((a) => Object.keys(a.said)));
  const told = new Set(Object.values(ANSWERS).flatMap((t) => Object.values(t).flatMap((how) => how.told ?? [])));
  assert.deepEqual([...told].filter((k) => !done.has(k) && !NOT_HERE[k]), []);
  assert.deepEqual(Object.keys(KINDS).filter((k) => !told.has(k)), ["unseen"]);
  assert.deepEqual(Object.keys(ACTS).filter((a) => !BUNDLES.flat().includes(a)), []);
});

Object.entries(STARTS).forEach(([name, how], s) => {
  const bo = { name: how.by === "bo" ? "Ana" : "Bo" };
  const said = (w) => (typeof w === "string" ? w.replaceAll("Bo", bo.name) : w);
  describe(name, { concurrency: 4 }, () => {
    BUNDLES.forEach((bundle, i) => {
      test(bundle.length ? `meanwhile: ${bundle.join(", ")}` : "nobody did anything", async (t) => {
        // One command for each bundle, another for each start, so every start meets all six; with no bundle also `open`, which has most to say.
        const cmds = Object.keys(COMMANDS);
        for (const cmd of !seeds[name].mac || how.only ? ["open"] : i ? [cmds[(s + i) % 6]] : new Set(["open", cmds[s % 6]])) {
          const [book, m] = await start(t, name);
          const acts = bundle.filter((a) => ACTS[a].needs?.(book) ?? true);
          for (const a of acts) ACTS[a].does(book, bo);
          const r = await go(m, cmd);
          const at = `${cmd} from ${name}:\n${r.out}${r.err}`;
          assert.ok([0, 1, 2].includes(r.code), at);
          const list = plain(news(r));
          const once = (w) => assert.equal(count(list, said(w)), 1, `should say ${said(w)} once. ${at}`);
          const asks = acts.includes(how.asks);
          if (asks) assert.equal(r.is("stopped"), "other-server", at);
          else if (how.blank && (acts.length || how.stops)) once(`Here is where the project stands. What changed since you last looked can't be told: ${how.unread ? "its planning session can't be read any more, as Bo last saved it" : "no planning session is saved on it"}`);
          else if (how.unseen) once("What changed here since you last looked can't be told");
          for (const a of asks ? [] : acts) {
            // On a Mac without a draft, a plan or a session of theirs is where it stands, so the question it stops with names them.
            if (!seeds[name].mac && (a === "a plan of theirs" || (a === "in the leader's session" && (how.stops || how.unread)))) {
              assert.match(r.is("say"), new RegExp(how.stops === "someone-planning" ? bo.name : a === "a plan of theirs" || how.unread ? "wrote version" : bo.name), at);
              continue;
            }
            for (const [kind, words] of Object.entries(ACTS[a].said)) if (!((how.unseen || how.blank) && COMPARED.includes(kind))) words.forEach(once);
            if (how.unseen) (ACTS[a].stands ?? []).forEach(once);
          }
          const told = Object.entries({ ...how.before, ...(cmd === "open" && how.begins) }).flatMap(([kind, words]) => [words, how.before?.[kind] ?? []].flat());
          if (!acts.length || how.always) new Set(told).forEach(once);
          if (!acts.length && !how.unseen && !(how.blank && how.stops)) assert.equal(list === "", !told.length, `nothing happened, so nothing is new. ${at}`);
          // Not again: whatever it stopped for, the next one says none of it.
          if (r.is("stopped") && cmd === "open") assert.equal((await m.open("--take-over")).code, 0, at);
          const next = await m.run("look");
          assert.deepEqual([news(next), next.is("new")], ["", "0"], `said again after ${at}`);
          // And going on writes nothing of theirs over.
          const saved = await m.run("save", [], {});
          if (acts.includes("their project spec")) assert.equal(text(book, SPEC), "Bo's own words.", `written over after ${at}${saved.out}`);
          if (acts.includes("in the leader's session") && r.is("stopped") && cmd !== "open") assert.equal(saved.is("stopped"), "newer-session", at);
        }
      });
    });

    if (how.holds !== false) {
      test("what the leader decided last is there, and is saved once", async (t) => {
        const [book, m] = await start(t, name);
        const r = await m.open();
        if (r.is("stopped")) assert.equal((await m.open("--take-over")).code, 0, r.out);
        const there = () => [m.draft().said.filter((x) => x === LAST).length, m.draft().plan.logs.find((l) => l.key === "pay").title, m.files()["pay.md"].includes(LAST), existsSync(specFile(m)) && readFileSync(specFile(m), "utf8").includes(LAST)];
        assert.deepEqual(there(), [1, "Pay by card", true, true], r.out);
        if (/accepted|closed/.test(name)) return; // nothing more is written then
        assert.equal((await m.run("save", [], {})).code, 0);
        const has = () => [book.specs.get(SESSION).length, book.specs.get(SPEC).length, book.versions.length];
        assert.ok(text(book, SPEC).includes(LAST) && text(book, SESSION).includes(LAST) && book.versions.at(-1).plan.logs.some((l) => l.title === "Pay by card" && l.description.includes(LAST)));
        const n = has();
        assert.equal((await m.run("save", [], {})).code, 0);
        assert.deepEqual([has(), there()], [n, [1, "Pay by card", true, true]]);
      });
    }
  });
});
// The same, landing between what a save has read and the first thing it writes. Filed logs are left out: once a plan is accepted, a save writes nothing.
describe("in the moment a save writes", { concurrency: 4 }, () => {
  for (const from of ["a draft that is up to date", "a draft whose plan waits"]) {
    for (const [name, act] of Object.entries(ACTS)) {
      if (name === "filed logs" || (/accepted|sent back/.test(name) && !/waits/.test(from))) continue;
      for (const dies of [false, true]) {
        test(`${name}, from ${from}, and then ${dies ? "that Mac is gone" : "on another Mac"}`, async (t) => {
          const seed = seeds[from];
          const book = await fakeLogbook(t, { from: seed.state });
          const m = copyOf(t, seed.mac, seed.url, book.url, "ana", { quick: !dies });
          book.before("update_project", () => act.does(book, { name: "Bo" }));
          if (dies) book.stop(() => m.child.kill("SIGKILL"), 1, true);
          const r = await m.run("save", [], { "+said": ["More."] });
          assert.equal(r.code === null, dies, r.out + r.err);
          const other = await mac(t, book.url, "ana", { quick: true }).open();
          // Told by the save itself, or else by the next one to look: as news, or in the question it stops with.
          const told = plain(`${news(r)}\n${news(other)}\n${other.is("stopped") ? other.is("say") : ""}`);
          for (const w of Object.values(act.said).flat()) {
            const said = name === "a plan of theirs" ? "Bo wrote version #" : name === "in the leader's session" ? "Bo" : w;
            assert.ok(said instanceof RegExp ? said.test(told) : told.includes(said), `should say ${said}.\n${r.out}${r.err}\n--- on the other Mac:\n${other.out}${other.err}`);
          }
        });
      }
    }
  }
});
test("a start that can't happen says why", () => NEVER.forEach((why) => assert.match(why, /: .{20,}/)));
