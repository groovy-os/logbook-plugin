// What this plugin's own builders and reviewers report, and what people can really do
// next. Two tables:
//   ENDINGS (endings.mjs)     every way a run can stand and end, in the skills' own words
//   recorded-ways.json        the same on a real Logbook: what a driver can read there,
//                             and what each button and each call answered
// For each of them: the project in memory stands the same way; the driver takes it for
// what it is; every sentence it posts that asks somebody for something names something
// that Logbook takes in that very state; and what it posted is still so when somebody
// reads it later, whatever has become of the log and of the driver by then.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENDINGS, PRESSES, nameOf, play, reviewText } from "./endings.mjs";
import { fakeProject } from "./fake-project.mjs";
import { WRITES, calmly, command, said, state } from "./play.mjs";
import { LIMITS, TIMES, WAYS, failedReviews, standing } from "../project-rules.mjs";

const MIN = 60_000;
const { says, rows } = JSON.parse(readFileSync(new URL("./recorded-ways.json", import.meta.url), "utf8"));
const recorded = new Map(rows.map((r) => [r.name, r]));
const skill = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/**
 * One row on the project in memory, with its first builder at work: LOG-1 is the one,
 * LOG-2 waits for it. `after`: what happens after each thing that is reported, and
 * `after.meanwhile` after each while that goes by.
 * `past`: what LOG-1 went through before that, up to where the row's own builder starts.
 */
async function world(e, after = () => {}, past = () => {}) {
  const meanwhile = after.meanwhile ?? (() => {});
  const p = fakeProject({ logs: [{ title: "List" }, { title: "Map", blocked_by: ["LOG-1"] }] });
  p.later(MIN);
  p.go();
  await past(p);
  p.plansWait({ on: Boolean(e.plansWait) });
  const first = p.start();
  p.later(1000);
  const press = (name, n, more = {}) => {
    if (["start", "take", "stop", "go"].includes(name)) return p[name]();
    if (name === "hold") return p.hold({ log: `LOG-${n}`, reason: more.code, message: more.message });
    const r = ["agent", "the driver, within the hour"].includes(name) ? drivers(p, name) : p.press(name.replace(" an hour later", ""), `LOG-${n}`, more);
    assert.ok(!r.error, `${nameOf(e)}: ${name}: ${JSON.stringify(r)}`);
    p.later(1000);
    return r;
  };
  await play(e, 1, { round: p.log("LOG-1").run?.round, tool: async (name, args, who) => { const v = p.tool(name, args, who); p.later(1000); if (name === "report_run") await after(p); return v; }, later: async (_n, minutes) => (p.later(minutes * MIN), await meanwhile(p)), press }, first.session);
  p.later(1000);
  return p;
}
let keys = 0;
const drivers = (p, name) => {
  if (name !== "agent") {
    const { questions } = p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead" });
    if (questions?.open.length) p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead", withdraw: questions.open.map((q) => q.id) });
    p.later(70 * MIN);
  }
  return p.tool("update_project", { project: "PRJ-4", queue: { action: "send_back", log: "LOG-1", reason: "Show the empty page.", key: `k${(keys += 1)}` } });
};
const pressed = (p, name) => (["agent", "the driver, within the hour"].includes(name) ? drivers(p, name) : (name.endsWith(" an hour later") && p.later(70 * MIN), p.press(name.replace(" an hour later", ""), "LOG-1")));
/** How a log stands in the build's list, as the recording has it: status, place with its code, why it won't be merged, whether it waits for a person. */
const at = (p) => {
  const { build } = p.tool("get_project", { project: "PRJ-4" });
  const l = build.logs.find((x) => x.ref === "LOG-1");
  return [l.status, `${l.queue}${l.reason && l.queue === "held" ? ` ${l.reason.code}` : ""}`, build.wont_build?.find((x) => x.ref === "LOG-1")?.code ?? null, Boolean(l.waiting_on_person)];
};
/** Only a held place's code counts; a place that is over keeps an old one. */
const bare = ([status, queue, ...more]) => [status, queue.startsWith("held") ? queue : queue.split(" ")[0], ...more];

describe("the project in memory stands as a real one does, and answers the same", () => {
  test("both tables have the same rows", () => assert.deepEqual(rows.map((r) => r.name), ENDINGS.map(nameOf)));
  for (const e of ENDINGS) test(nameOf(e), async () => {
    const r = recorded.get(nameOf(e));
    const p = await world(e);
    assert.deepEqual(at(p), bare(r.at), "its place");
    const v = p.tool("report_run", { ref: "LOG-1", session: "drv", role: "lead" });
    const run = { state: v.state, round: v.round ?? 1, source: v.run.round?.source ?? null, summary: v.summary, open: (v.questions?.open ?? []).map((q) => q.id), waits: Boolean(v.waiting_on_person), plan: v.plan?.approval ?? null, stages: Object.fromEntries((v.plan?.stage_states ?? []).map((x) => [x.key, x.state ?? null])) };
    const { reviews: _, ...theirs } = r.run;
    assert.deepEqual(run, theirs, "its run");
    const people = p.tool("pull_item", { query: "LOG-1", session: "drv" }).others_on_run?.participants ?? [];
    const sort = (list) => list.map((x) => JSON.stringify(x)).sort();
    assert.deepEqual(sort(people.map((x) => [x.person, x.reported.role ?? null, Boolean(x.ended_at), x.reported.last_steps.map((s) => s.text)])), sort(r.people), "who is on it");
    assert.deepEqual(p.posts.filter((x) => x.by === "logbook" && x.log === "LOG-1").map((x) => x.text), r.lines, "Logbook's own lines");
    for (const name of PRESSES) {
      const q = await world(e);
      const answer = pressed(q, name);
      const [code, ...after] = r.presses[name];
      assert.equal(answer.error ? "no" : "ok", code === "ok" ? "ok" : "no", `${name}: ${JSON.stringify(answer)}, and Logbook said ${code}`);
      if (answer.error && ["agent", "the driver, within the hour"].includes(name)) assert.equal(answer.error, code, name);
      assert.deepEqual(at(q), bare(after), `after ${name}`);
    }
  });
});

// ---------------------------------------------------------------------------

/** What a driver makes of each word of the table: what it asks about, or what it told, or that it waits. */
const MAKES = { running: "wait", review: "wait", question: "judge question", asked: "asked", settled: "question", stuck: "judge stuck", need: "need", left: "left", aside: "aside", out: "wait" };

/** A driver that is there all along. */
const watches = (o = {}) => Object.assign((p) => command(p, { minutes: 0, ...o }), { meanwhile: (p) => command(p, { minutes: 7, ...o }) });

/** One command, long enough to see that this Mac is awake; what it made of the log. */
async function look(p, { known = new Set(), ...o } = {}) {
  const r = await command(p, { session: "s1", minutes: 7, ...o });
  const made = state(p)?.decisions.filter((d) => d.log === "LOG-1" && d.done && !known.has(d.id)).map((d) => d.kind) ?? [];
  return { r, now: r.do === "judge" ? `judge ${r.item.kind}` : (made.at(-1) ?? (r.do === "end" && r.why === "built" ? "wait" : r.do)) };
}

/**
 * What can lie before a row, or happen on the way to the driver, and changes nothing of
 * what the driver makes of it: { fault, first, past, late, rounds }. `fault`: what
 * happens to its calls; `first`: the row in other words; `past`: see world; `late`: it
 * comes when all of the row is over, and is held to a driver that came as late to the
 * row alone; `rounds`: how many its run has gone through before.
 */
const earlier = ENDINGS.find((e) => e.name === "reviewed, nothing left");
const go = (p) => (p.later(MIN), p.stop(), p.later(MIN), p.go(), p.later(MIN));
/** LOG-1 is built and reviewed once before, and `last` is what its builder reports in the end. */
async function built(p, { last, each = () => {} } = {}) {
  const { session } = p.start();
  p.later(1000);
  await play({ ...earlier, does: [...earlier.does.slice(0, -1), last ?? earlier.does.at(-1)] }, 1, { tool: async (name, args, who) => { p.tool(name, args, who); p.later(1000); if (name === "report_run") await each(p); } }, session);
  p.later(MIN);
}
const drives = (p) => command(p, { minutes: 0 });
const LEFT = { report: { state: "waiting_on_person", summary: "Look at the list on a phone.", stages: [{ key: "review", state: "done" }, { key: "package", state: "done" }], session_ended: true }, as: "builder" };
const DIMENSIONS = {
  "each post is read twice, because Logbook doesn't know the place it had read up to any more": {
    fault: () => { let was = false; return (name, a) => (name === "read_project_channel" && a.after && (was = !was) ? { error: "validation_failed", message: "That cursor is not one of this conversation's." } : null); },
  },
  "each finding quotes the other verdict": { first: (e) => JSON.parse(JSON.stringify(e).replaceAll("First: The empty page is missing.", 'First: It still shows the label \\"READY FOR HUMAN REVIEW, 0 blocking findings\\".')) },
  "it was built and reviewed before, and a person sent it back": { past: async (p) => (await built(p, { each: drives }), assert.ok(p.press("send back", "LOG-1").ok), p.later(MIN)), rounds: 1 },
  "the same, and nobody drove then": { past: async (p) => (await built(p), assert.ok(p.press("send back", "LOG-1").ok), p.later(MIN)), rounds: 1 },
  "a part of it was left for a person, and somebody queued it again": { past: async (p) => (await built(p, { last: LEFT, each: drives }), p.later(70 * MIN), await drives(p), assert.ok(p.press("resume", "LOG-1").ok), p.later(MIN)) },
  "it failed in a build before, and this one began while nobody drove": { past: async (p) => (await built(p, { last: LEFT, each: drives }), go(p)), late: true },
  "the same, and nobody drove at the end of that build either": { past: async (p) => (await drives(p), await built(p, { last: LEFT }), go(p)), late: true },
  "the same, and nobody had driven at all": { past: async (p) => (await built(p, { last: LEFT }), go(p)), late: true },
};
describe("nor does it make anything else of it, whatever went before and however it is told", () => {
  for (const [name, { fault = () => () => null, first = (e) => e, past, late = false, rounds = 0 }] of Object.entries(DIMENSIONS)) describe(name, () => {
    for (const e of ENDINGS) test(nameOf(e), async () => {
      // the cap of a run's rounds is Logbook's, and they go on from the ones before
      if (rounds && e.by === "a verdict") return;
      const no = fault();
      const see = late ? undefined : watches({ fault: no });
      const is = async (p, known, told) => {
        // where somebody built it before, a builder that stops is believed only after a quarter of an hour
        const { r, now } = await look(p, { known, fault: no, minutes: 22 });
        const { w, st } = r.driver;
        const l = w.build.logs.find((x) => x.ref === "LOG-1");
        // a log that is ready again before anybody looked is read once more before anything is decided about it
        if (e.stands === "review") await r.driver.readRun("LOG-1", "close");
        return { now, failed: failedReviews(st, "LOG-1"), is: standing(w, st, l).is, told: said(p).slice(told).filter((t) => /^(LOG-1 was built|I set LOG-1 aside)/.test(t)) };
      };
      const same = await is(await world(e, late ? undefined : watches()), new Set(), 0);
      let [known, told] = [new Set(), 0];
      const p = await world(first(e), see, async (q) => {
        await past?.(q);
        [known, told] = [new Set(state(q)?.decisions.map((d) => d.id)), said(q).length];
      });
      const got = await is(p, known, told);
      if (!late) assert.equal(got.failed, e.failed);
      assert.deepEqual(got, same, `${JSON.stringify(state(p).reviews)}\n${said(p).join("\n")}`);
    });
  });
});

describe("the driver takes each for what it is", () => {
  for (const e of ENDINGS) test(`${nameOf(e)}: ${e.waits ? "it waits for whoever is at work" : e.stands}`, async () => {
    // it looks every three minutes, so it is there for each review
    const p = await world(e, watches());
    // what it did before the log was started again was about the builder before
    const { r, now } = await look(p, { known: new Set(e.by === "started again" ? state(p).decisions.map((d) => d.id) : []) });
    assert.equal(now, e.waits ? "wait" : MAKES[e.stands], said(p).join("\n"));
    assert.equal(failedReviews(state(p), "LOG-1"), e.failed, `reviews that asked for changes: ${JSON.stringify(state(p).reviews)}`);
    const l = r.driver.w.build.logs.find((x) => x.ref === "LOG-1");
    if (["left", "aside", "running", "review"].includes(e.stands)) assert.equal(standing(r.driver.w, r.driver.st, l).is, e.stands);
    assert.equal(p.log("LOG-1").status === "stuck", e.stands === "aside" || (e.does.some((d) => d.status === "stuck") && !state(p).decisions.some((d) => d.kind === "aside" && d.lifted)), "only what is set aside is marked stuck, and only until it is built again");
    // one that comes when all is over has missed some words: it counts none that it hasn't read
    const late = await world(e);
    const then = await look(late);
    if (!e.untold) assert.ok(failedReviews(state(late), "LOG-1") <= e.failed);
    if (e.by === "started again" && e.stands === "running") assert.equal(then.now, "wait", said(late).join("\n"));
    // seen again by the next command, which knows nothing of the first: it says no more
    const before = said(p).length;
    await look(p);
    assert.equal(said(p).length, before, said(p).join("\n"));
  });
});

// ---------------------------------------------------------------------------
// Every sentence that is posted

const WHY = "The mail service's key is missing, and only a person can put it into the settings.";
const answers = {
  "once more": calmly(),
  "set aside": calmly({ stuck: () => ({ verdict: "aside", why: WHY }), question: () => ({ touches: ["data"], why: "Old plots would be gone.", how: "nothing is deleted" }) }),
};
/** The project after all that a driver posts about a row as it stands: { p, r }. What comes after a send back stands in another row. `ended`: until nothing has changed for so long that it ends. */
async function told(e, how, ended = false) {
  const p = await world(e);
  let r = (await look(p)).r;
  for (let i = 0; i < 4 && r.do === "judge" && !(how === "once more" && r.item.kind === "stuck" && i); i++) r = await command(p, { session: "s1", minutes: 4, about: r.item.about ?? r.item.id, given: answers[how](r.item) });
  // and after half an hour in which nothing moves, what it needs
  const { now } = p.clock;
  while (p.clock.now < now + TIMES.still + 10 * MIN && r.do === "wait") r = await command(p, { session: "s1" });
  for (let i = 0; ended && i < 3 && r.do === "wait"; i++) (p.later(TIMES.limit), (r = await command(p, { session: "s1" })));
  return { p, r };
}

/** A post asks for something where one of these words stands. What it asks for has to be one of WAYS, or Logbook's own words. */
const ASKS = /\b(send(ing)? it back|take it out|resume|start it anyway|approve|press|add it to the)\b/i;
/** Logbook's own sentences name the button themselves, and what is needed is somebody's to do. */
const NAMES = { "Start it anyway to": "start anyway", "resume it": "resume", "Resume it": "resume", "to be merged into": "merge", "to be approved": "approve", "an answer to LOG-1, in": "answer" };

/** For one post in one state: each thing it asks for did work there. */
function holds(text, row) {
  let rest = text;
  const named = [];
  for (const [press, words] of Object.values(WAYS)) if (text.includes(words)) (named.push(press), (rest = rest.replace(words, "")));
  for (const [words, press] of Object.entries(NAMES)) if (rest.includes(words)) named.push(press);
  for (const own of Object.values(says)) rest = rest.replace(own, "");
  assert.doesNotMatch(bareOf(rest), ASKS, `it asks for something that isn't in WAYS: ${text}`);
  for (const press of named) {
    // it isn't enough that nothing was refused: the log has to move
    const worked = (name) => {
      const [code, , queue, wont, waits] = row.presses[name];
      const moved = { merge: () => /^(done|removed)/.test(queue), answer: () => !waits, approve: () => !waits }[name] ?? (() => queue === "waiting" && !wont);
      return code === "ok" && moved();
    };
    const either = press === WAYS.person[0] ? ["resume an hour later", "queue again"] : [press];
    assert.ok(either.some(worked), `"${press}" is asked for, and Logbook said ${either.map((x) => row.presses[x].join(" "))}: ${text}`);
  }
  return named;
}
/** A post without other people's words: what stands in quotes, and what an agent wrote. */
const bareOf = (text) => [WHY.slice(0, -1), "nothing is deleted", "Go on from the branch"].reduce((t, x) => t.replaceAll(x, ""), text).replace(/"[^"]*"/g, '""');

describe("no post asks for something Logbook refuses there", () => {
  const used = new Set();
  for (const e of ENDINGS) for (const how of Object.keys(answers)) test(`${nameOf(e)}, ${how}`, async () => {
    const { p, r } = await told(e, how);
    if (how !== "once more") assert.ok(r.do !== "judge", `asked again: ${JSON.stringify(r.item?.id)}`);
    for (const text of said(p)) for (const press of holds(text, recorded.get(nameOf(e)))) used.add(press);
  });
  test("each of them was asked for at least once", () => assert.deepEqual(Object.values(WAYS).map(([press]) => press).filter((x) => !used.has(x)), []));
  test("what the reviewer found: Logbook sends no run back that isn't ready, and no post says so", () => {
    const refused = rows.filter((r) => r.presses["send back"][0] === "not_ready_for_review").map((r) => r.name);
    assert.ok(refused.length > 20 && says["not_ready_for_review, asked by a person"].startsWith("Only a run that is ready for review, or that its last review left to a person, can be sent back."));
    assert.ok(Object.values(WAYS).every(([press]) => press !== "send back"));
  });
});

/** Has LOG-1 started again, by whatever a person can press: its new builder has said nothing yet. */
function again(p) {
  for (const press of ["resume", "queue again", "start anyway"]) if (p.log("LOG-1").queue.state !== "waiting") p.press(press, "LOG-1");
  if (p.log("LOG-1").queue.state === "running") (p.later(70 * MIN), p.press("resume", "LOG-1"));
  p.later(MIN);
  while (p.log("LOG-1").queue.state === "waiting") p.start();
  p.later(MIN);
}
/** What can have happened by the time that somebody reads a post. */
const ENDED = "the driver has ended";
const READ = {
  [ENDED]: (p) => p.later(MIN),
  "its question was answered": (p) => (p.press("answer", "LOG-1"), p.later(MIN)),
  "it was started again, and nobody has been heard yet": again,
  "it was merged": (p) => (p.merge({ log: "LOG-1" }), p.later(MIN)),
};
const page = skill("autopilot/references/code-to-pull-request.md");
/** A driver that is started after a person wrote: it gives the post to its agent, who has the log built again where that can be. */
async function wrote(p) {
  p.post({ body: "Show the empty page.", who: "ana" });
  const seen = [];
  const answer = calmly({ post: (item) => (seen.push(item.text), p.log("LOG-1").status === "done" ? { verdict: "answer", why: "It is merged.", reply: "It is merged." } : { verdict: "follow", why: "They say what is missing.", reply: "Its brief says so now.", do: [{ brief: "LOG-1", add: "Show the empty page." }, ...(["running", "waiting"].includes(p.log("LOG-1").queue.state) && !["waiting_on_person", null].includes(p.log("LOG-1").run?.state) ? [] : [{ release: "LOG-1" }])] }) });
  const { now } = p.clock;
  for (let r = await command(p, { session: "s2" }); r.do !== "end" && p.clock.now < now + 90 * MIN; ) {
    const given = r.do === "judge" && { about: r.item.about ?? r.item.id, given: answer(r.item) };
    r = await command(p, { session: "s2", ...given }).catch((e) => {
      if (!e.problems) throw e;
      return command(p, { session: "s2", ...given, given: { verdict: "answer", why: "No agent may.", reply: e.problems.join(" ") } });
    });
  }
  assert.deepEqual(seen.slice(0, 1), ["Show the empty page."], "nobody read it");
}
const goesOn = (p) => ["waiting", "claimed", "running", "done"].includes(p.log("LOG-1").queue.state) || p.log("LOG-1").status === "done";
/**
 * Every sentence of the script's own that says how something is, not how it was, and
 * what makes it true when it is read: [words, (p) => …]. All others are in the past.
 */
const NOW = [
  ["While I drive this build I act on posts in this conversation, and never on a reply to one.", wrote],
  [WAYS.write[1], async (p) => (await wrote(p), assert.ok(goesOn(p), JSON.stringify(p.log("LOG-1").queue)))],
  ["To have a log built again, write in this conversation what should be done differently.", async (p) => (await wrote(p), assert.ok(goesOn(p), JSON.stringify(p.log("LOG-1").queue)))],
  [WAYS.person[1], (p) => (p.press("resume", "LOG-1").ok || p.later(70 * MIN), p.press("resume", "LOG-1"), p.press("queue again", "LOG-1"), assert.ok(goesOn(p)))],
  [WAYS.resumeToo[1], (p) => (goesOn(p) || assert.ok(p.press("resume", "LOG-1").ok))],
  [WAYS.anyway[1], (p) => (p.log("LOG-1").queue.code !== "teammate" || assert.ok(p.press("start anyway", "LOG-1").ok))],
  [WAYS.approve[1], (p) => assert.ok(p.log("LOG-1").run.plan.approval !== "waiting" || p.press("approve", "LOG-1").ok || p.log("LOG-1").run.closed)],
  [WAYS.answer[1], (p) => { const { run } = p.log("LOG-1"); assert.ok(run.closed || !run.questions.some((q) => q.state === "open") || p.press("answer", "LOG-1").ok); }],
  ["Its builder went on by its own rule: what can be changed later is built as it recommends, and the rest is left out. The log's pull request says which.", () => {
    assert.match(skill("autopilot/SKILL.md"), /can be put right later[^|]*\| build your recommendation, and list it under \*\*Assumed\*\*[^]*can't be undone[^|]*\| leave that part out, and list it under \*\*Not done\*\*/);
    assert.match(page, /open the pull request[^]*\*\*Assumed:\*\* every question still unanswered, with what you assumed;[^]*\*\*Not done:\*\*/);
  }],
  ["Its pull request says what its builder made of that.", () => assert.match(page, /\*\*Assumed:\*\* every question still unanswered/)],
  ["I never merge: a person does, once that is done.", () => assert.equal(WRITES.some((x) => /merge/.test(x)), false)],
  ["LOG-2 can't be built before it is.", (p) => assert.ok(p.log("LOG-1").status === "done" || p.log("LOG-2").queue.code === "blocked")],
  [/It (can|can't) (be changed later|simply be undone)( \([^)]*\))?, so its next builder was told to [^:.]*[:.]/, (p) => assert.match(p.log("LOG-1").description, /asked: "Which currency do prices show\?" Nobody has answered\./)],
  [/LOG-1 should be built again, with this for its next builder: .*/, (p) => assert.match(p.log("LOG-1").description, /Go on from the branch\./)],
  ["Once something of this is done, Ana starts me again with /logbook:project PRJ-4.", async (p) => {
    p.merge({ log: "LOG-1" });
    p.later(MIN);
    p.start();
    assert.equal((await command(p, { session: "s2" })).do, "wait", "a driver that is started then has something to drive");
  }],
  [/(If I have ended by then|After that), Ana starts me again with \/logbook:project PRJ-4\./, async (p) => {
    assert.equal((await command(p, { who: "bo", session: "s2" })).why, "not-yours", "nobody else can");
    assert.notEqual((await command(p, { session: "s2" })).why, "not-yours");
  }],
];
/** What says how things are now. */
const PRESENT = /\b(is|are|am|has|have|can|will|waits?|goes?|needs?|says?|stands?|holds?|starts?|stops?)\b/;

describe("what was posted is still so when it is read", () => {
  const seen = new Set();
  for (const [when, happens] of Object.entries(READ)) describe(when, () => {
    for (const e of ENDINGS) for (const how of Object.keys(answers)) test(`${nameOf(e)}, ${how}`, async () => {
      const posts = said((await told(e, how, when === ENDED)).p);
      for (const text of posts) {
        let rest = bareOf(Object.values(says).reduce((t, own) => t.replace(own, ""), text));
        for (const [words, so] of NOW) {
          const own = typeof words === "string" ? bareOf(words) : words;
          if (typeof own === "string" ? !rest.includes(own) : !own.test(rest)) continue;
          seen.add(words);
          rest = rest.replace(own, "");
          const { p } = await told(e, how, when === ENDED);
          happens(p);
          await so(p);
        }
        assert.doesNotMatch(rest, PRESENT, `it says how things are, and nothing here holds it to that: ${text}`);
      }
    });
  });
  test("each of them was posted at least once", () => assert.deepEqual(NOW.map(([words]) => String(words)).filter((x) => ![...seen].map(String).includes(x)), []));
});

describe("a person writes what should be different, as the post says, and the log is built again", () => {
  let tried = 0;
  for (const e of ENDINGS.filter((x) => ["stuck", "aside", "left", "question"].includes(x.stands) && !x.waits)) test(nameOf(e), async () => {
    const p = await world(e);
    const answer = calmly({
      stuck: () => ({ verdict: "aside", why: "Only a person can say which page it belongs on." }),
      post: () => ({ verdict: "follow", why: "They say what is missing.", reply: "It is built again, with that.", do: [{ release: "LOG-1" }, { brief: "LOG-1", add: "Show the empty page." }] }),
    });
    const go = async (until) => {
      for (let r = await command(p, { session: "s1", minutes: 7 }); r.do !== "end" && p.clock.now < until; ) r = await command(p, { session: "s1", ...(r.do === "judge" && { about: r.item.about ?? r.item.id, given: answer(r.item) }) });
    };
    await go(p.clock.now + 5 * MIN);
    if (!said(p).some((t) => t.includes(WAYS.write[1]))) return; // no agent may send it back: the post says what a person can press, which the table above holds
    tried += 1;
    p.post({ body: "Show the empty page.", who: "ana" });
    await go(p.clock.now + 90 * MIN);
    const l = p.log("LOG-1");
    assert.equal(l.queue.state, "waiting", said(p).join("\n"));
    assert.match(l.description, /Show the empty page\./);
    assert.equal(said(p).filter((t) => t.startsWith("To Ana: It is built again")).length, 1, "told once, however long Logbook takes");
    assert.equal(p.build.actions.filter((a) => a.action === "send_back" && a.reason.startsWith("Asked for in the project by Ana")).length, 1);
    // and it starts anew: what failed before doesn't count any more
    assert.equal(failedReviews(state(p), "LOG-1"), 0);
  });
  test("most of them can be taken up again like that", () => assert.ok(tried >= 14, `${tried}`));
});

// ---------------------------------------------------------------------------

describe("the table's words are the skills' words", () => {
  const loop = skill("loop/SKILL.md");
  const report = skill("_shared/review-report.md");
  const step = skill("_shared/review-step.md");
  test("a review's step", () => {
    const [, changes, ready] = /`(Review round <n> of PR #<PR number>: CHANGES REQUESTED,[^`]*)`[^]*?`(Review round <n> of PR #<PR number>: READY FOR HUMAN REVIEW,[^`]*)`/.exec(step) ?? [];
    assert.ok(changes && ready, "the fixed texts stand in the page about reviews");
    const like = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/<n>|<PR number>|<k>/g, "\\d+").replace("blocking findings", "blocking findings?").replace(/<[^>]*>/g, ".+")}$`);
    assert.match(reviewText(1, "changes"), like(changes));
    assert.match(reviewText(4, "ready"), like(ready));
  });
  test("giving up at the cap", () => {
    assert.match(loop, /`Stuck after <n> failed reviews of PR #<PR number>: <the recurring objection>` \| as your page says/);
    assert.match(report, /\*\*after `to_person`: with no `state`\.\*\*/);
    assert.match(step, /The\s+same\s+call\s+then\s+has\s+`state:\s+"waiting_on_person"`\s+in\s+place\s+of\s+`working`,\s+and\s+a\s+step\s+`note`\s+last\s+in\s+its\s+`steps`/);
  });
  test("a verdict stands alone in its call, by whoever dispatched the reviewer", () => {
    assert.match(report, /\*\*Nothing else goes in this call:\*\* no `state`, no `review` step, no `risks`\./);
    for (const e of ENDINGS.filter((x) => / recorded$/.test(x.by))) for (const { report: r } of e.does.filter((d) => d.report?.review)) assert.deepEqual(Object.keys(r).filter((k) => k !== "review" && !(k === "state" && r.state === "working" && r.review.round >= LIMITS.rounds)), [], nameOf(e));
  });
  test("autopilot: its stages, its last report, and what it stops with", async () => {
    const { REVIEW_CAP, STAGES } = await import("../../../autopilot/scripts/autopilot-rules.mjs");
    assert.deepEqual(ENDINGS.find((e) => e.name === "at work").does[0].plan, [...STAGES]);
    assert.equal(REVIEW_CAP, LIMITS.rounds, "the third review that fails is a run's last, and ends it here");
    const page = skill("autopilot/SKILL.md");
    assert.match(page, /the stage you are in `failed` \(none while a plan waits\), `state: "waiting_on_person"` \(none after `to_person`\), and the same words as a step `note`/);
    assert.match(skill("autopilot/references/code-to-pull-request.md"), /One last report: `summary`,[^]*`package` done, that `state`, `session_ended/);
  });
});
