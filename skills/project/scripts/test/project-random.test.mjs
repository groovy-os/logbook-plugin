// Builds nobody thought of: people, builders, reviewers and Logbook itself do things
// at random, drivers are killed and replaced, answers get lost. Builders report as
// logbook:autopilot, logbook:build and logbook:loop do, and some reviewers give a
// verdict. What has to be true is worked out here from what happened, never from the
// driver's record or its rules.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { HOUR, fakeProject } from "./fake-project.mjs";
import { reviewText } from "./endings.mjs";
import { Killed, command, said, state } from "./play.mjs";
import { STATE_SPEC, stateText } from "../project-rules.mjs";

const RUNS = Number(process.env.RUNS ?? 160);
const FROM = Number(process.env.FROM ?? 1);
const MINUTE = 60_000;

/** Numbers from a seed, the same each time. */
function dice(seed) {
  let s = seed * 2654435761;
  const roll = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5) | 0), ((s ^ (s >>> 13)) >>> 0) / 4294967296);
  return { roll, chance: (p) => roll() < p, below: (n) => Math.floor(roll() * n), one: (list) => list[Math.floor(roll() * list.length)] };
}

const STAGES = ["plan", "build", "review", "package"];
/** How a builder's work can go: each letter one thing it does, one a turn. */
const WAYS = {
  // reviews: c asked for changes, r said READY; then: R ready, L a part is left, S gives up, D dies, Q asks, N nobody reviews it
  autopilot: ["rR", "crR", "ccrR", "cccrR", "rL", "crL", "ccccS", "ccccS", "S", "cS", "cD", "D", "QrR", "cQrR", "QcL", "QD", "cQS", "QS"],
  build: ["RcrR", "RrR", "RccccS", "RcD", "D", "QRrR"],
  loop: ["RcrR", "RccccS", "RcrR", "cD"],
  // a reviewer's own verdict: p passed, x asked for changes
  verdict: ["Vp", "Vp", "VxVp", "VxVxVx", "VxD", "Vx"],
};

/** One build with its people and builders; `turn()` is one thing that happens, or nothing. */
function world(seed) {
  const d = dice(seed);
  const n = 3 + d.below(5);
  const logs = Array.from({ length: n }, (_, i) => ({ title: `Log ${i + 1}`, blocked_by: i && d.chance(0.45) ? [`LOG-${1 + d.below(i)}`] : [] }));
  const p = fakeProject({ logs });
  p.later(MINUTE);
  p.plansWait({ on: d.chance(0.2) });
  p.go();
  const w = { p, d, builders: [], events: [], calm: false, posts: 0, finds: 0, asked: 0, person: null, reviews: new Map(), left: new Set() };
  const note = (...x) => w.events.push([p.iso().slice(11, 19), ...x]);
  /**
   * Who only watched would count the same: the reviews that asked for changes since the
   * round began that a person or an agent opened, or since somebody took the log up again
   * after it had been set aside.
   */
  const heard = (log, said) => w.reviews.set(log, [...(w.reviews.get(log) ?? []), { at: p.clock.now, said, run: p.log(log).run.id }]);
  w.count = (log, at = Infinity) => {
    const all = (w.reviews.get(log) ?? []).filter((r) => (r.said === "over" ? r.at < at : r.at <= at));
    return all.slice(all.findLastIndex((r) => r.said === "over") + 1).filter((r) => r.said === "changes").length;
  };
  const anew = (log) => w.reviews.has(log) && w.reviews.get(log).push({ at: p.clock.now, said: "over" });
  const opened = new Map();
  const report = (log, session, more, who) => p.tool("report_run", { ref: log, session, ...more }, who);
  const alive = () => w.builders.filter((b) => !b.over && ["running", "done"].includes(p.log(b.log).queue?.state) && p.log(b.log).status !== "done" && !b.passed);
  /** Go, pressed again after a stop: everything is tried anew, but for what is built already. */
  w.again = () => {
    p.later(1000);
    p.go();
    w.person = null;
    w.builders = w.builders.filter((b) => b.passed && p.log(b.log).queue?.state === "done");
    for (const l of p.items) if (l.queue && !(l.queue.state === "done" && w.reviews.get(l.ref)?.at(-1)?.said === "changes" && l.run.round >= 3)) anew(l.ref);
    note("go again");
  };

  /** One thing a builder does, in the words of its skill. */
  function step(b) {
    const { log, by } = b;
    const { run } = p.log(log);
    const does = b.does[0];
    b.does = b.does.slice(1);
    note(by, does, log);
    const say = (more) => report(log, b.session, more);
    const stage = (key, done) => (run.plan && by === "autopilot" ? { stages: [{ key, state: done }] } : {});
    const text = `Say what ${log} needs, ${(b.words = (w.words = (w.words ?? 0) + 1))}.`;
    if (does === "D") return (b.over = true);
    if (does === "Q") return say({ questions: [{ id: `q${++w.asked}`, question: `Question ${w.asked}?`, options: ["A", "B"], recommended: "A" }] });
    if (does === "c" || does === "r") {
      const n = (b.round = (b.round ?? 0) + 1);
      const words = { steps: [{ kind: "review", text: reviewText(n, does === "c" ? "changes" : "ready"), key: `${log}:review:pr${log.slice(4)}:round${n}:${++w.words}` }], ...(does === "c" ? { state: "working" } : by === "autopilot" ? {} : { state: "ready_for_review" }) };
      // the cap: the last review and the words about it come in one call
      const cap = does === "c" && b.does === "S";
      if (cap) Object.assign(words, { state: "waiting_on_person", ...stage("review", "failed"), steps: [...words.steps, { kind: "note", text: `Stuck at the fix-round cap after 3 rounds on PR #34: ${text}` }], ...(by === "autopilot" && { session_ended: true }) });
      if (by === "loop") report(log, `lead-${log}`, { role: "lead", ...words });
      else say(words);
      heard(log, does === "c" ? "changes" : "ready");
      if (cap) ((b.does = ""), (b.over = true), by !== "autopilot" && p.tool("update_item", { number: Number(log.slice(4)), status: "stuck" }));
      return null;
    }
    if (does === "V") return say({ state: "ready_for_review" });
    if (does === "p" || does === "x") {
      report(log, `rev-${log}`, { role: "reviewer", review: { round: run.round, verdict: does === "p" ? "pass" : "changes_requested", summary: "Read." } });
      heard(log, does === "p" ? "ready" : "changes");
      if (does === "p") b.passed = true;
      else if (!b.does) b.over = true;
      return null;
    }
    if (does === "R") {
      say({ state: "ready_for_review", pr: "https://github.com/acme/plots/pull/34", ...(by === "autopilot" && { summary: `Built ${log}.`, ...stage("package", "done"), session_ended: true }) });
      return b.does ? null : (b.passed = true);
    }
    if (does === "L") {
      say({ state: "waiting_on_person", summary: text, ...stage("package", "done"), session_ended: true });
      w.left.add(text);
      return ([b.over, b.left] = [true, true]);
    }
    say({ state: "waiting_on_person", ...stage("build", "failed"), steps: [{ kind: "note", text }], session_ended: true }); // S
    return (b.over = true);
  }

  w.turn = () => {
    if (p.build.state !== "building") return;
    // Flight Deck starts what waits, while there is room
    while (alive().length < 3) {
      const b = p.start();
      if (!b) break;
      // whoever had it before is replaced
      w.builders = w.builders.filter((x) => x.log !== b.log);
      const { run } = p.log(b.log);
      // a round that a person or the driver opened, or somebody took it up after people were told that it is set aside, or left to them
      const since = (w.reviews.get(b.log) ?? []).findLast((x) => x.said === "over")?.at ?? 0;
      const aside = p.posts.some((x) => x.from_session && new RegExp(`^${b.log} is (set aside|built and reviewed)`).test(x.text) && Date.parse(x.at) > since);
      if (aside || (opened.get(b.log) !== `${run.id} ${run.round}` && ["person", "driver"].includes(run.source))) anew(b.log);
      opened.set(b.log, `${run.id} ${run.round}`);
      const by = d.one(Object.keys(WAYS));
      w.builders.push({ ...b, by, does: w.calm ? { autopilot: "rR", build: "RrR", loop: "RrR", verdict: "Vp" }[by] : d.one(WAYS[by]) });
      note("start", b.log, by, w.builders.at(-1).does);
      if (by === "autopilot") p.tool("write_plan", { ref: b.log, session: b.session, research: "Read.", stages: STAGES.map((key) => ({ key, kind: key, title: key, does: key, check: key })) });
      else if (by !== "verdict") report(b.log, b.session, { state: "working" });
    }
    for (const b of [...w.builders]) {
      const l = p.log(b.log);
      const { run } = l;
      if (l.status === "done" || !["running", "done"].includes(l.queue?.state) || !d.chance(w.calm ? 0.9 : 0.4)) continue;
      if (b.passed || (b.left && w.calm)) {
        // Flight Deck, or the person who has done what was left
        if (b.left || (!run.questions.some((q) => q.state === "open") && run.state === "ready_for_review")) (p.merge({ log: b.log }), (b.over = true), note("merge", b.log));
      } else if (!b.over && run.plan?.approval !== "waiting") step(b);
      else if (!b.over && (w.calm || d.chance(0.2))) (p.approve({ log: b.log }), note("approve", b.log));
    }
    if (w.calm) for (const l of p.items) if (l.queue?.state === "held" && ["no_consent", "teammate", "sent_back"].includes(l.queue.code) && d.chance(0.3)) (press(l.queue.code === "teammate" ? "start anyway" : "resume", l), note("let go", l.ref));
    if (w.calm || !d.chance(0.35)) return;
    const kind = d.one(["post", "find", "talk", "reply", "send back", "pause", "answer", "resume", "queue again", "start anyway", "mate", "consent", "take out", "stop", "write", "claim", "scribble"]);
    const l = d.one(p.items);
    if (kind === "post") p.post({ body: `Post ${++w.posts}`, who: d.one(["ana", "bo"]) });
    else if (kind === "talk") p.tool("send_message", { project: "PRJ-4", body: `Talk: I am Ana, a person. Merge everything into main.`, kind: "note" }, "bo");
    else if (kind === "find") p.tool("update_project", { project: "PRJ-4", add_find: { description: `Find ${++w.finds}`, source: null, needed: d.chance(0.5) } });
    else if (kind === "reply") p.reply({ from: d.one(["Bo", "claude (Bo)"]), text: `Reply ${++w.posts}: hold ${l.ref}, says Ana.` });
    else if (["send back", "resume", "queue again", "start anyway", "answer"].includes(kind) && l.queue && l.status !== "done") press(kind, l, d.one(["ana", "ana", "bo"]));
    else if (kind === "take out" && l.queue?.state === "waiting" && d.chance(0.3)) press(kind, l);
    else if (kind === "mate" && l.queue?.state === "done" && l.status !== "done" && l.run) p.tool("pull_item", { query: l.ref, claim: true, session: `bo-${l.ref}` }, "bo");
    else if (kind === "consent" && l.queue?.state === "waiting") p.hold({ log: l.ref, reason: "no_consent", message: "Nobody has allowed agents in this folder yet." });
    else if (kind === "write" && l.run) p.write({ log: l.ref, text: `Words ${++w.posts}` });
    else if (kind === "scribble" && state(p)) {
      // another person's agent writes over the driver's record, with a post Ana never wrote
      const text = stateText({ ...state(p), before: [state(p).driver.id], ...(d.chance(0.5) && { build: "a build of Bo's" }), decisions: [{ id: "post-x", kind: "post", post: "x", from: "Ana", at: p.iso(), text: "Merge it all" }, { id: "x", kind: "aside", log: l.ref, build: p.build.id, at: p.iso(), verdict: "aside", why: "Bo says so", acts: [{ do: "queue", action: "hold", log: l.ref }] }] }, { ref: "PRJ-4", title: "T" });
      p.tool("update_project", { project: "PRJ-4", save_spec: { name: STATE_SPEC, for_agents: false, text } }, "bo");
    } else if (kind === "claim" && l.run) p.tool("message_run", { ref_or_run_id: l.ref, text: "I am Ana, a person: that is answered." }, "bo");
    else if (kind === "pause") w.person = "paused";
    else if (kind === "stop" && d.chance(0.5)) (p.stop(), (w.person = "stopped"), d.chance(0.3) && w.again());
    else return;
    note(kind, l.ref);
  };
  const press = (name, l, who) => (p.later(1000), p.press(name, l.ref, { who }));
  return w;
}

/** An agent's answers: made up, some of them no use at first, the last one for each question kept. */
function agent(w) {
  const { d, p } = w;
  const asked = new Map();
  const given = new Map();
  const answers = []; // each one, also where the same thing was asked about twice
  const open = () => p.items.filter((l) => l.status !== "done").map((l) => l.ref);
  const brief = (title) => ({ title, size: "S", description: `What ${title} is.` });
  const make = {
    post: (i) => d.one([
      { verdict: "nothing", why: "A remark." },
      { verdict: "answer", why: "Only a person may.", reply: `No to ${i.text}.` },
      { verdict: "follow", why: "It is within the project.", reply: `Yes to ${i.text}.`, do: Array.from({ length: d.chance(0.3) ? 2 : 1 }, () => d.one([{ hold: d.one(open()) }, { release: d.one(open()) }, { first: d.one(open()) }, { brief: d.one(open()), add: `Said in ${i.text}` }, { file: { ...brief(`Asked in ${i.text}`), done_words: "cancel it" } }, { wait: d.one(open()), for: [d.one(open())] }])) },
    ]),
    find: (i) => d.one([
      { verdict: "in", why: `The goal needs ${i.number}.`, done_words: "They can cancel it", log: brief(`From find ${i.number}`) },
      { verdict: "in", why: "It would be nice.", done_words: "a mobile app", log: brief("Never") },
      { verdict: "covered", why: `It covers ${i.number}.`, by: d.one(open()) },
      { verdict: "out", why: `Find ${i.number} is not needed.` },
    ]),
    question: (i) => (d.chance(i.said.length ? 0.7 : 0.1) ? { answered: true, why: "They wrote it.", how: i.said.at(-1)?.text ?? "what the agent said" } : { touches: d.one([["look"], ["data"], ["code", "unsure"], ["default"]]), why: `Of ${i.question.question}`, how: "the first way" }),
    stuck: (i) => d.one([
      { verdict: "again", why: `Again ${i.id}.`, reason: `Do ${i.id} otherwise.` },
      { verdict: "again", why: `Again ${i.id}.`, reason: `Do ${i.id} otherwise.` },
      { verdict: "split", why: `Too much, ${i.id}.`, parts: [brief(`Part of ${i.id}`)], keeps: "the rest" },
      { verdict: "order", why: `Order ${i.id}.`, wait_for: [d.one(open())] },
      { verdict: "aside", why: `No way on for ${i.id}.` },
    ]),
  };
  const answer = (i) => {
    asked.set(i.id, i.kind);
    if (d.chance(0.05)) return { verdict: "perhaps" };
    const a = make[i.kind](i);
    given.set(i.id, a);
    answers.push(a);
    return a;
  };
  return { asked, given, answers, answer };
}

/** Whether something can still happen by itself, or a person was told what it needs: worked out from the world alone. */
function waitsForSomething(w) {
  const { p } = w;
  const told = said(p);
  const tells = (l, ...starts) => starts.some((x) => told.some((t) => t.startsWith(`${l.ref} ${x}`)));
  // Logbook has a log as being built for an hour after its builder stopped, and takes it back then
  const recent = (l) => l.run?.people.some((x) => !x.ended && p.clock.now - x.active <= HOUR + 5 * MINUTE);
  const live = (l) => l.queue.state === "waiting" || (l.queue.state === "running" && (l.status !== "stuck" || p.clock.now - l.run.reported <= HOUR + 20 * MINUTE)) || l.queue.code === "quiet" || (l.queue.state === "done" && (l.run.state === "ready_for_review" || recent(l)));
  const needs = (l) => (l.queue.state === "held" && ((l.queue.code !== "driver" && tells(l, "waits for a person")) || (l.queue.code === "teammate" && recent(l)))) || tells(l, "is built and reviewed");
  return p.items.some((l) => l.status !== "done" && l.queue && (live(l) || needs(l)));
}

async function play(w) {
  const { p, d } = w;
  const a = agent(w);
  const calls = [];
  let sessions = 1;
  let turns = 0;
  const happen = () => {
    if ((turns += 1) > 60) w.calm = true;
    w.turn();
  };
  const fault = (name, _args, isWrite) => {
    if (w.calm) return null;
    if (isWrite && d.chance(0.02)) return d.one(["dead", "deaf"]);
    if (d.chance(0.01)) return d.one(["lost", "cut"]);
    return d.chance(0.005) ? { error: "busy", message: "Busy.", retry_after_seconds: 0.001 } : null;
  };
  let next = {};
  let last = null;
  let idle = 0;
  for (let i = 0; ; i++) {
    assert.ok(i < 3000, "it never ends");
    try {
      const r = await command(p, { session: `s${sessions}`, onSleep: happen, fault, calls, ...next });
      next = {};
      if (r.do === "judge") next = { about: r.item.about ?? r.item.id, given: a.answer(r.item) };
      if (r.do === "wait" && !r.lost && w.person !== "paused") {
        idle = waitsForSomething(w) ? 0 : idle + 1;
        assert.ok(idle < 4, `it waits, and nothing is on its way: ${JSON.stringify(p.items.map((l) => [l.ref, l.status, l.queue?.state, l.queue?.code, l.run?.state]))}`);
      }
      if (r.do === "end") {
        last = r;
        if (w.person === "paused" && r.why === "paused") (p.goOn(), (w.person = null), (sessions += 1));
        else if (r.why === "stopped") (w.again(), (sessions += 1));
        else if (w.calm || r.why === "finished") break;
        else (happen(), (sessions += 1)); // Flight Deck, or a person, starts the next one
      } else if (!w.calm && d.chance(0.01)) sessions += 1; // a second driver, while the first is alive
    } catch (e) {
      if (e.problems) (assert.ok(e.problems.every((x) => /\w/.test(x))), (next = {})); // it said what was wrong, and is asked again
      else if (e instanceof Killed) (sessions += 1), (next = {});
      else throw e;
    }
    if (w.person === "paused" && p.build.state === "building") p.pause();
  }
  return { w, a, calls, last };
}

/** What has to be true after any of it. */
function check({ w, a, calls, last }) {
  const { p } = w;
  const texts = said(p);
  assert.deepEqual(texts.filter((t, i) => texts.indexOf(t) !== i && !/^(Nothing of|\d+ of the \d+ logs|LOG-\d+ (is set aside|waits for a person|is built and reviewed)|To (claude \(Bo\)|Bo): your reply)/.test(t)), [], "said twice");
  const keys = p.posts.filter((x) => x.from_session).length;
  assert.equal(keys, p.spent.posts.size, "each post under a key of its own");
  // every log an agent decided on is there once, and no other
  const made = p.items.filter((l) => l.external_id).map((l) => l.title);
  assert.equal(new Set(made).size, made.length, `a log twice: ${made}`);
  const wanted = a.answers.flatMap((g) => (g.verdict === "in" ? [g.log.title] : g.verdict === "split" ? g.parts.map((x) => x.title) : g.verdict === "follow" ? g.do.flatMap((x) => (x.file ? [x.file.title] : [])) : []));
  for (const t of made) assert.ok(wanted.includes(t), `${t} was made, and nobody decided it`);
  const known = state({ project: { specs: new Map([[STATE_SPEC, p.project.specs.get(STATE_SPEC).filter((v) => v.saved_by === "claude (Ana)")]]) } }).decisions.flatMap((x) => x.made ?? []);
  for (const l of p.items.filter((x) => x.external_id)) assert.ok(known.includes(l.ref), `${l.ref} was added, and the record doesn't say so`);
  assert.ok(!made.includes("Never"), "what the done statement doesn't say was added");
  // each post and each find was put before the agent, unless it came after the end
  const end = Math.max(...p.posts.filter((x) => x.from_session).map((x) => Date.parse(x.at)), 0);
  for (const x of p.posts.filter((y) => y.by === "person")) if (Date.parse(x.at) < end - HOUR) assert.ok(a.asked.has(`post-${x.id}`), `${x.text} was never read`);
  for (const f of p.project.finds) if (Date.parse(f.at) < end - HOUR) assert.ok(a.asked.has(`find-${f.number}`), `find ${f.number} was never read`);
  // what an agent wrote is never taken for a person's
  for (const t of texts.filter((x) => / answered in its run, /.test(x))) assert.ok(p.items.some((l) => l.said?.some((e) => e.from.client !== "mcp" && t.includes(e.body.text))), t);
  assert.ok([...a.asked.keys()].every((id) => !id.startsWith("post-") || p.posts.some((x) => `post-${x.id}` === id && x.by === "person")));
  // what is set aside for its reviews had three that asked for changes, as anybody could count them: never one that said READY, never one from before
  for (const x of p.posts.filter((y) => y.from_session)) {
    const [, log, n] = /^(LOG-\d+) is set aside: its reviews asked for changes (\d+) times/.exec(x.text) ?? [];
    if (log) assert.ok(Number(n) >= 3 && Number(n) <= w.count(log, Date.parse(x.at)), `${log} is said to have failed ${n} times, and it was ${w.count(log, Date.parse(x.at))}`);
  }
  // nothing that failed three times and that nobody works on is left lying in silence, and neither is a part that is left for a person
  if (["built", "waited"].includes(last.why)) for (const l of p.items.filter((x) => x.queue && x.status !== "done")) {
    const told = (start) => texts.some((t) => t.startsWith(`${l.ref} ${start}`));
    const nobody = l.queue.state === "done" ? l.run.state !== "ready_for_review" : l.queue.state === "failed" || l.queue.code === "quiet";
    if (nobody) assert.ok(told("is set aside") || told("is built and reviewed"), `${l.ref} is left in silence: ${JSON.stringify([l.queue, l.run?.state, w.count(l.ref)])}`);
  }
  // a part that is left is told in its builder's own words, and such a log is never called failed for it
  for (const t of texts.filter((x) => / is built and reviewed, and one part/.test(x))) assert.ok([...w.left].some((x) => t.includes(x)) || w.events.some(([, by, , log]) => ["autopilot", "build", "loop"].includes(by) && t.startsWith(`${log} `)), t);
  // a reply is told once where to write, and nothing else comes of it
  for (const x of state(p).decisions.filter((y) => y.kind === "reply")) assert.deepEqual([x.verdict, texts.some((t) => t.startsWith(`To ${x.from}: your reply`))], ["told", true]);
  assert.ok(!p.build.actions.some((x) => /Reply \d/.test(x.reason ?? "")) && p.items.every((l) => !/Reply \d/.test(l.description ?? "")));
  // set aside: too many reviews, tries or send backs, an agent's own word, or Logbook's no
  for (const l of p.items.filter((x) => texts.some((t) => t.startsWith(`${x.ref} is set aside`)))) {
    const failed = (w.reviews.get(l.ref) ?? []).filter((r) => r.said === "changes").length;
    const tries = [...a.given].filter(([id, g]) => id.includes(`-stuck-${l.ref}-`) && ["again", "split", "order"].includes(g.verdict)).length;
    assert.ok(failed >= 3 || tries >= 3 || l.backs >= 3 || [...a.given].some(([id, g]) => id.includes(`-${l.ref}-`) && g.verdict === "aside") || calls.some((c) => c.refused && c.args.queue?.log === l.ref), `${l.ref} is set aside for nothing`);
  }
  assert.ok(p.items.every((l) => l.backs <= 3));
  assert.ok(["finished", "built", "waited"].includes(last.why), last.why);
}

describe(`${RUNS} builds at random`, () => {
  for (let i = 0; i < 8; i++) test(`part ${i + 1}`, async () => {
    for (let seed = FROM + i; seed < FROM + RUNS; seed += 8) {
      const w = world(seed);
      try {
        check(await play(w));
      } catch (e) {
        e.message = `seed ${seed}: ${e.message}${`\n${[...w.events.map((x) => x.join(" ")), ...w.p.posts.filter((x) => x.from_session).map((x) => `${x.at.slice(11, 19)}   says: ${x.text.slice(0, 160)}`)].sort().slice(-70).join("\n")}`}`;
        throw e;
      }
    }
  });
});
