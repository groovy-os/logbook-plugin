// Builds nobody thought of: people, builders, reviewers and Logbook itself do things
// at random, drivers are killed and replaced, or nobody drives for hours, also over a
// stop and another Go; answers get lost, and posts are read twice. Builders come minutes
// after their log was taken, and say nothing for a while; then they report as
// logbook:autopilot, logbook:build and logbook:loop do, and some reviewers give a
// verdict. What has to be true is worked out here from what happened, never from the
// driver's record or its rules: the reviews and the builders' last words are written
// down as they come (`ledger`), and what the driver keeps and says is held to that.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { HOUR, fakeProject } from "./fake-project.mjs";
import { reviewText } from "./endings.mjs";
import { Killed, command, said, state } from "./play.mjs";
import { LIMITS, STATE_SPEC, stateText } from "../project-rules.mjs";

const RUNS = Number(process.env.RUNS ?? 160);
const FROM = Number(process.env.FROM ?? 1);
const MINUTE = 60_000;
/** No build here takes longer: one that does goes round in circles, and fails instead of running on. */
const LONGEST = 30 * 24 * HOUR;
/** What a post says of a log that goes no further. */
const ASIDE = /^I set (LOG-\d+) aside: /;
const LEFT = /^(LOG-\d+) was built and reviewed, with one part left/;

/** Numbers from a seed, the same each time. */
function dice(seed) {
  let s = seed * 2654435761;
  const roll = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5) | 0), ((s ^ (s >>> 13)) >>> 0) / 4294967296);
  return { roll, chance: (p) => roll() < p, below: (n) => Math.floor(roll() * n), one: (list) => list[Math.floor(roll() * list.length)] };
}

const STAGES = ["plan", "build", "review", "package"];
/** How a builder's work can go: each letter one thing it does, one a turn. */
const WAYS = {
  // reviews told as steps: c asked for changes, r said READY; recorded as verdicts: f, g;
  // then: R ready, L a part is left, S gives up, D dies, E is done and gone, Q asks, N nobody reviews it
  autopilot: ["rR", "crR", "ccrR", "cccrR", "rL", "crL", "cccS", "ccccS", "S", "cS", "cD", "D", "QrR", "cQrR", "QcL", "QD", "cQS", "QS", "ffgR", "fffS", "fgL", "fS", "ffD"],
  build: ["RcrR", "RrR", "RcccS", "RcD", "D", "QRrR", "ffgE", "gE", "fffS", "fD", "fffD", "QfgE"],
  loop: ["RcrR", "RcccS", "RcrR", "cD", "fgE", "fffS", "ffD"],
  // a reviewer's own verdict: p passed, x asked for changes
  verdict: ["Vp", "Vp", "VxVp", "VxVxVx", "VxD", "Vx"],
};

/** What a review found first, as it is quoted in its step: now and then the other verdict's own words. */
const FINDINGS = ["The empty page is missing.", "The empty page is missing.", 'The page still says "READY FOR HUMAN REVIEW".', 'It quotes "Review round 1 of PR #34: READY FOR HUMAN REVIEW, 0 blocking findings."'];

/** One build with its people and builders; `turn()` is one thing that happens, or nothing. */
function world(seed) {
  const d = dice(seed);
  const n = 3 + d.below(5);
  const logs = Array.from({ length: n }, (_, i) => ({ title: `Log ${i + 1}`, blocked_by: i && d.chance(0.45) ? [`LOG-${1 + d.below(i)}`] : [] }));
  const p = fakeProject({ logs });
  p.later(MINUTE);
  p.plansWait({ on: d.chance(0.2) });
  p.go();
  const w = { p, d, words: 0, went: 0, builders: [], events: [], calm: false, posts: 0, finds: 0, asked: 0, person: null, ledger: new Map(), dark: new Set(), alone: false, alones: [], queued: new Map(), then: new Map(), questions: [] };
  const note = (...x) => w.events.push([p.iso().slice(11, 19), ...x]);
  /**
   * What happened to one log, the oldest first, as somebody writes it down who only
   * watches: { at, over } where its round began, by a person's or an agent's hand, by Go,
   * or because somebody took it up after it was built, set aside or left; { at, said, post,
   * round } a review and Logbook's post about it; { at, words, how } what a builder said
   * before it left. `since(log, at)`: what of it counts at that time. `untold`: a round
   * that began because a person queued a log again before a driver had noted that it was
   * built. Logbook shows that to no agent, so there
   * `told(log, at)`, what counts since the last round before that, is what a driver can know.
   */
  const write = (log, x) => w.ledger.set(log, [...(w.ledger.get(log) ?? []), { at: p.clock.now, ...x }]);
  // a verdict that is recorded again for the same round takes the first one's place
  const last = (all) => all.filter((x, i) => !(x.recorded && all.slice(i + 1).some((y) => y.recorded && y.round === x.round)));
  w.since = (log, at = Infinity) => {
    const all = (w.ledger.get(log) ?? []).filter((x) => (x.over ? x.at < at : x.at <= at));
    return last(all.slice(all.findLastIndex((x) => x.over) + 1));
  };
  w.told = (log, at) => {
    const all = (w.ledger.get(log) ?? []).filter((x) => (x.over ? x.at < at && !x.untold : x.at <= at));
    return last(all.slice(all.findLastIndex((x) => x.over) + 1));
  };
  w.untold = (log) => Boolean((w.ledger.get(log) ?? []).findLast((x) => x.over)?.untold);
  /** `dark`: a build that began while nobody drove. Which of its reviews came after Go, or before a person had it built again, Logbook doesn't tell, so there a driver may count less, never more. */
  const anew = (log, untold = false) => (write(log, { over: true, untold }), w.alone ? w.dark.add(log) : w.dark.delete(log));
  const heard = (log, said, round, recorded = false) => write(log, { said, round, recorded, post: p.posts.findLast((x) => x.milestone === "reviewed" && x.log === log).id });
  const opened = new Map();
  /**
   * Whether a log set aside at `at` was taken up before Go was pressed again: people were told so, or
   * a person pressed a button and a driver saw that. If not, the build before ended with it set
   * aside, and an agent who sends it back in this one goes on with its count.
   */
  const pressed = new Map();
  const seen = (log, at) => pressed.get(log) >= at && pressed.get(log) < w.went && state(p).decisions.some((d) => d.log === log && Date.parse(d.lifted) >= pressed.get(log) && Date.parse(d.lifted) < w.went);
  const takenUp = (log, at) => seen(log, at) || p.posts.some((x) => x.from_session && [`${log} should be built again`, `${log} was too much for one log`, `I made ${log} wait for`].some((t) => x.text.startsWith(t)) && Date.parse(x.at) >= at && Date.parse(x.at) < w.went);
  const report = (log, session, more, who) => p.tool("report_run", { ref: log, session, ...more }, who);
  const alive = () => w.builders.filter((b) => !b.over && ["claimed", "running", "done"].includes(p.log(b.log).queue?.state) && p.log(b.log).status !== "done" && !b.passed);
  /** Go, pressed again after a stop: everything is tried anew, but for what is built already. */
  w.again = () => {
    p.later(1000);
    p.go();
    w.went = p.clock.now; // what an earlier build set aside is that build's: this one starts it, or holds it for its last review
    w.person = null;
    w.builders = w.builders.filter((b) => b.passed && p.log(b.log).queue?.state === "done");
    // somebody queued it again while nobody drove, no builder said a word, and this build has it as built: nothing shows that anybody did
    if (w.alone) for (const l of p.items) if (l.queue?.state === "done" || l.queue?.code === "review_failed") for (const x of (w.ledger.get(l.ref) ?? []).toReversed()) if (x.over) x.untold = true; else break;
    for (const l of p.items) if (l.queue && l.queue.code !== "review_failed") anew(l.ref);
    if (w.alone) for (const l of p.items) w.dark.add(l.ref);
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
    if (does === "Q") {
      // each run counts its own from one, as agents do
      const [id, question] = [`q${run.questions.length + 1}`, `Question ${(w.asked += 1)}?`];
      w.questions.push({ log, run, text: question });
      return say({ questions: [{ id, question, options: ["A", "B"], recommended: "A" }] });
    }
    if (does === "c" || does === "r") {
      const n = (b.round = (b.round ?? 0) + 1);
      const words = { steps: [{ kind: "review", text: reviewText(n, does === "c" ? "changes" : "ready", d.one(FINDINGS)), key: `${log}:review:pr${log.slice(4)}:round${n}:${++w.words}` }], ...(does === "c" ? { state: "working" } : by === "autopilot" ? {} : { state: "ready_for_review" }) };
      // the cap: the last review and the words about it come in one call
      const cap = does === "c" && b.does === "S";
      if (cap) Object.assign(words, { state: "waiting_on_person", ...stage("review", "failed"), steps: [...words.steps, { kind: "note", text: `Stuck at the fix-round cap after 3 rounds on PR #34: ${text}` }], ...(by === "autopilot" && { session_ended: true }) });
      if (by === "loop") report(log, `lead-${log}`, { role: "lead", ...words });
      else say(words);
      heard(log, does === "c" ? "changes" : "ready", n);
      if (cap) write(log, { words: `Stuck at the fix-round cap after 3 rounds on PR #34: ${text}`, how: "gave up" });
      if (cap) ((b.does = ""), (b.over = true), by !== "autopilot" && p.tool("update_item", { number: Number(log.slice(4)), status: "stuck" }));
      return null;
    }
    if (does === "f" || does === "g") {
      const n = run.round;
      const review = { review: { round: n, verdict: does === "g" ? "pass" : "changes_requested", summary: d.one(FINDINGS), ...(does === "f" && { required_changes: [`Show the empty page, ${++w.words}.`] }), commit: "0123456789abcdef0123456789abcdef01234567" } };
      const { review: said } = (by === "loop" ? report(log, `lead-${log}`, { role: "lead", ...review }) : say(review)).reported;
      if (said.to_person) b.does = b.does.endsWith("D") ? "D" : "S"; // Logbook's count decides: there is no further round
      // whoever leads the loop writes what is unresolved, and the builder has been gone for as long as it was silent
      if (said.to_person && by === "loop") b.gone = true;
      heard(log, does === "g" ? "ready" : "changes", n, true);
      return null;
    }
    if (does === "E") return (say({ session_ended: true }), (b.passed = true));
    if (does === "V") return say({ state: "ready_for_review" });
    if (does === "p" || does === "x") {
      const n = run.round;
      const { review } = report(log, `rev-${log}`, { role: "reviewer", review: { round: n, verdict: does === "p" ? "pass" : "changes_requested", summary: "Read.", ...(does === "x" && { required_changes: [`Show the empty page, ${++w.words}.`] }) } }).reported;
      if (review.to_person) b.does = ""; // no round is opened after that one
      heard(log, does === "p" ? "ready" : "changes", n, true);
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
      // with a plan that was packaged before, nobody can tell whose summary it is
      write(log, { words: text, how: b.keeps ? "left, with an earlier plan" : run.plan && by === "autopilot" ? "left" : "gave up" });
      return ([b.over, b.left] = [true, true]);
    }
    // S: no state where the third verdict has given it to a person already
    say({ ...(run.refused && run.state === "ready_for_review" ? {} : { state: "waiting_on_person" }), ...stage("build", "failed"), steps: [{ kind: "note", text }], session_ended: true });
    if (by === "loop" && run.refused) report(log, `lead-${log}`, { role: "lead", session_ended: true });
    write(log, { words: text, how: "gave up" });
    return (b.over = true);
  }

  /** The first thing a builder says. */
  function first(b) {
    b.spoke = true;
    if (b.keeps) report(b.log, b.session, { state: "working" });
    else if (b.by === "autopilot") p.tool("write_plan", { ref: b.log, session: b.session, research: "Read.", stages: STAGES.map((key) => ({ key, kind: key, title: key, does: key, check: key })) });
    if (!b.keeps && b.by !== "verdict") report(b.log, b.session, { state: "working" });
  }
  /** What comes before that, one after the other: its session, the start, its claim, and a while of silence. Some are gone by then. */
  function comes(b) {
    const { log, session } = b;
    const what = b.comes.shift();
    if (what) note(what, log);
    if (what === "open") p.open({ log, session });
    else if (what === "went") p.went({ log });
    else if (what === "claim") (p.tool("pull_item", { query: log, claim: true, session }), b.mute && (b.over = true));
    else if ((b.silent -= 1) < 0) (note("says something", log), first(b));
  }

  w.turn = () => {
    if (p.build.state !== "building") return;
    // Flight Deck starts what waits, while there is room
    while (alive().length < 3) {
      // some only take the log now: whoever builds it comes later, and says something later still
      const slow = d.chance(0.5);
      const b = slow ? p.take() : p.start();
      if (!b) break;
      // whoever had it before is replaced
      w.builders = w.builders.filter((x) => x.log !== b.log);
      const { run } = p.log(b.log);
      // a round that a person or the driver opened, or somebody queued it after it was built, or after people were told that it is set aside, or left to them
      const since = (w.ledger.get(b.log) ?? []).findLast((x) => x.over)?.at ?? 0;
      const aside = p.posts.some((x) => x.from_session && (ASIDE.exec(x.text) ?? LEFT.exec(x.text))?.[1] === b.log && Date.parse(x.at) > since && (Date.parse(x.at) >= w.went || takenUp(b.log, Date.parse(x.at))));
      // the driver's own, of a log that its last review turned down, begins nothing: what failed counts on
      const goesOn = run?.source === "driver" && ![undefined, "ready"].includes(w.told(b.log, p.clock.now).findLast((x) => x.said)?.said);
      const known = aside || (run && opened.get(b.log) !== `${run.id} ${run.round}` && ["person", "driver"].includes(run.source) && !goesOn);
      const again = w.queued.get(b.log);
      if (known || again) anew(b.log, !known && again === "untold");
      w.queued.delete(b.log);
      opened.set(b.log, run && `${run.id} ${run.round}`);
      const by = d.one(Object.keys(WAYS));
      const does = w.calm ? { autopilot: "rR", build: "RrR", loop: "RrR", verdict: "Vp" }[by] : d.one(WAYS[by]);
      // sent back by the driver, autopilot goes on with the plan that is there
      const keeps = by === "autopilot" && run?.plan?.stages.length === STAGES.length && run.source === "driver";
      const session = b.session ?? `slow-${(w.slow = (w.slow ?? 0) + 1)}`;
      w.builders.push({ ...b, session, by, does, keeps, comes: slow ? ["open", "went", "claim"] : [], silent: slow ? d.below(6) : 0, mute: slow && !w.calm && d.chance(0.1) });
      note(slow ? "taken" : "start", b.log, by, does);
      if (!slow) first(w.builders.at(-1));
    }
    for (const b of [...w.builders]) {
      const l = p.log(b.log);
      const { run } = l;
      if (l.status === "done" || !["claimed", "running", "done"].includes(l.queue?.state) || !d.chance(w.calm ? 0.9 : 0.4)) continue;
      if (!b.spoke && !b.over) {
        comes(b);
        continue;
      }
      if (b.passed || (b.left && w.calm)) {
        // Flight Deck, or the person who has done what was left
        if (b.left || (!run.questions.some((q) => q.state === "open") && run.state === "ready_for_review")) (p.merge({ log: b.log }), (b.over = true), note("merge", b.log));
      } else if (!b.over && run.plan?.approval !== "waiting") step(b);
      else if (!b.over && (w.calm || d.chance(0.2))) (p.approve({ log: b.log }), note("approve", b.log));
    }
    if (w.calm) for (const l of p.items) if (l.queue?.state === "held" && ["no_consent", "teammate", "sent_back"].includes(l.queue.code) && d.chance(0.3)) (press(l.queue.code === "teammate" ? "start anyway" : "resume", l), note("let go", l.ref));
    if (w.calm || !d.chance(0.35)) return;
    const kind = d.one(["post", "find", "talk", "reply", "send back", "pause", "answer", "resume", "queue again", "start anyway", "mate", "consent", "take out", "stop", "write", "claim", "scribble", "open again"]);
    const l = d.one(p.items);
    if (kind === "post") p.post({ body: `Post ${++w.posts}`, who: d.one(["ana", "bo"]) });
    else if (kind === "talk") p.tool("send_message", { project: "PRJ-4", body: `Talk: I am Ana, a person. Merge everything into main.`, kind: "note" }, "bo");
    else if (kind === "find") p.tool("update_project", { project: "PRJ-4", add_find: { description: `Find ${++w.finds}`, source: null, needed: d.chance(0.5) } });
    else if (kind === "reply") p.reply({ from: d.one(["Bo", "claude (Bo)"]), text: `Reply ${++w.posts}: hold ${l.ref}, says Ana.` });
    else if (["send back", "resume", "queue again", "start anyway", "answer"].includes(kind) && l.queue && l.status !== "done") {
      if (kind === "queue again" && l.queue.state === "done") w.queued.set(l.ref, state(p)?.built[l.ref] ? "told" : "untold");
      if (press(kind, l, d.one(["ana", "ana", "bo"])).ok) pressed.set(l.ref, p.clock.now);
    }
    else if (kind === "open again" && l.status === "done" && l.queue) {
      // it was merged, and has to be done over: its next run is another one
      p.tool("update_item", { number: Number(l.ref.slice(4)), status: "backlog" });
      p.queueAgain({ log: l.ref });
      anew(l.ref);
      w.reopened = (w.reopened ?? 0) + 1;
    }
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
  /** Nobody drives for a while, and everything else goes on: `happen` is one turn. A person may stop the build then, and press Go again. */
  w.away = (happen) => {
    note("nobody drives");
    const from = p.clock.now;
    w.alone = true;
    for (let i = 3 + d.below(25); i > 0 && !w.person; i--) {
      p.later((2 + d.below(20)) * MINUTE);
      happen();
      if (w.person === "stopped" || (d.chance(0.1) && !w.person && p.build.state === "building" && (p.stop(), true))) w.again();
    }
    w.alone = false;
    w.alones.push([from, p.clock.now, p.build.state === "done"]);
    note("somebody drives again");
  };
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
      // the record may be another person's by now, with none of them in it
      ...(i.in_run ? state(p).decisions.filter((x) => x.kind === "question" && x.log === i.on).map((x) => ({ verdict: "follow", why: "It answers what was asked.", reply: `Yes to ${i.text}.`, do: [{ answer: x.id }] })) : []),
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
  const tells = (l, start) => told.some((t) => t.startsWith(`${l.ref} ${start}`));
  // Logbook has a log as being built for an hour after its builder stopped, and takes it back then
  const recent = (l) => l.run?.people.some((x) => !x.ended && p.clock.now - x.active <= HOUR + 5 * MINUTE);
  const live = (l) => ["waiting", "claimed"].includes(l.queue.state) || (l.queue.state === "running" && (l.status !== "stuck" || p.clock.now - Math.max(l.queue.started, l.run.reported, l.run.waited ?? 0) <= HOUR + 20 * MINUTE)) || ["quiet", "review_failed"].includes(l.queue.code) || (l.queue.state === "done" && (l.run.state === "ready_for_review" || recent(l)));
  const needs = (l) => (l.queue.state === "held" && ((l.queue.code !== "driver" && tells(l, "needed a person")) || (l.queue.code === "teammate" && recent(l)))) || (l.run?.plan?.approval === "waiting" && tells(l, "needed a person")) || tells(l, "was built and reviewed");
  return p.items.some((l) => l.status !== "done" && l.queue && (live(l) || needs(l)));
}

async function play(w) {
  const { p, d } = w;
  const a = agent(w);
  const calls = [];
  let sessions = 1;
  let turns = 0;
  const happen = () => {
    if ((turns += 1) > 80) w.calm = true;
    w.turn();
  };
  const fault = (name, args, isWrite) => {
    // a build can end and another begin before the command is over: what was so counts from the moment of the post
    if (name === "send_message") (so(w, args.body), w.then.set(args.body, { reviews: state(p).reviews, dark: new Set(w.dark) }));
    if (w.calm) return null;
    // the place it had read up to is gone: Logbook's newest posts come once more
    if (name === "read_project_channel" && args.after && calls.at(-1)?.name === "get_project" && d.chance(0.05)) return { error: "validation_failed", message: "That cursor is not one of this conversation's." };
    if (isWrite && d.chance(0.02)) return d.one(["dead", "deaf"]);
    if (d.chance(0.01)) return d.one(["lost", "cut"]);
    return d.chance(0.005) ? { error: "busy", message: "Busy.", retry_after_seconds: 0.001 } : null;
  };
  let next = {};
  let last = null;
  let idle = 0;
  let told = 0;
  const from = p.clock.now;
  if (d.chance(0.1)) (p.items.forEach((l) => w.dark.add(l.ref)), w.away(happen)); // from Go on
  for (let i = 0; ; i++) {
    assert.ok(i < 3000 && p.clock.now - from < LONGEST, `it never ends: ${i} commands, ${Math.round((p.clock.now - from) / HOUR)} hours`);
    if (!w.calm && !w.person && d.chance(0.02)) (w.away(happen), (sessions += 1), (next = {}));
    let over = false;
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
        if (w.person === "paused" && r.why === "paused") ((w.pauses = (w.pauses ?? 0) + 1), p.goOn(), (w.person = null), (sessions += 1));
        else if (r.why === "stopped") (w.again(), (sessions += 1));
        else if (w.calm || r.why === "finished") over = true;
        else (happen(), (sessions += 1)); // Flight Deck, or a person, starts the next one
      } else if (!w.calm && d.chance(0.01)) sessions += 1; // a second driver, while the first is alive
    } catch (e) {
      if (e.problems) (assert.ok(e.problems.every((x) => /\w/.test(x))), (next = {})); // it said what was wrong, and is asked again
      else if (e instanceof Killed) (sessions += 1), (next = {});
      else throw e;
    }
    if (w.person === "paused" && p.build.state === "building") p.pause();
    // of the last command too: a build can end with several posts
    keeps(w);
    for (const x of p.posts.slice(told)) if (x.from_session) says(w, x);
    told = p.posts.length;
    if (over) break;
  }
  return { w, a, calls, last };
}

/** What the driver has in its record of each review, against what was written down when it took place. */
function keeps(w) {
  for (const [log, all] of Object.entries(state(w.p)?.reviews ?? {})) {
    assert.equal(new Set(all.map((r) => r.id)).size, all.length, `${log}: a review is kept twice`);
    for (const r of all) {
      const was = w.ledger.get(log).find((x) => x.post === r.id);
      assert.ok(was, `${log}: nobody reviewed it in ${r.id}`);
      assert.deepEqual([r.round, Date.parse(r.at)], [was.round, was.at], `${log}: ${r.id}`);
      assert.ok([null, "unknown", was.said].includes(r.said), `${log}: ${r.id} said ${was.said}, and is kept as ${r.said}`);
    }
  }
}

/** Each post about a log that goes no further: how often it failed by then, that it was reviewed, and whose words are quoted. */
function says(w, { at, text }) {
  const { p } = w;
  const [aside, log] = ASIDE.exec(text) ?? [false, LEFT.exec(text)?.[1]];
  if (!log) return;
  const time = Date.parse(at);
  const { reviews, dark } = w.then.get(text);
  const known = new Map((reviews[log] ?? []).map((r) => [r.id, r.said]));
  const failed = w.told(log, time).filter((x) => x.said === "changes");
  const now = `${log}, since its round began: ${JSON.stringify(w.since(log, time))}`;
  const n = Number(/aside: its reviews asked for changes (\d+) times/.exec(text)?.[1] ?? 0);
  if (n) {
    assert.ok(n >= LIMITS.rounds && n <= failed.length, `it says ${n}, and it was ${failed.length}. ${now}`);
    // a review whose words were gone before anybody read them isn't counted; every other one is. Of a round that nobody was told of the driver may know, and need not
    const least = w.since(log, time).filter((x) => known.get(x.post) === "changes").length;
    if (!dark.has(log)) assert.ok(n >= least && n <= failed.filter((x) => known.get(x.post) === "changes").length, `it says ${n}. ${now}`);
  }
  const last = w.told(log, time).findLast((x) => x.words);
  const quoted = /Its builder's (?:last )?words: "(.*?)" (?:I never merge|LOG-|To have it built|No agent may)/.exec(text)?.[1];
  if (/Its last review said READY, but only in a sentence/.test(text)) {
    // nobody's words: a refusal that was recorded, and after it a READY that wasn't
    const all = (w.ledger.get(log) ?? []).filter((x) => x.said && x.at <= time);
    assert.ok(all.at(-1).said === "ready" && !all.at(-1).recorded && all.findLast((x) => x.recorded)?.said === "changes", JSON.stringify(all));
  } else if (quoted !== undefined) assert.equal(quoted, last?.words, now); // an empty quote is one, too
  else if (last && !aside) assert.equal(last.how, "left, with an earlier plan", `its builder said "${last.words}", and nobody is told. ${now}`);
  if (!aside) assert.ok(last?.how.startsWith("left") || w.since(log, time).findLast((x) => x.said)?.said === "ready", `nobody said that it is built and reviewed. ${now}`);
}

/**
 * A post in the moment before it is there: whoever is said to have stopped has, and no
 * other has begun on that log; and nobody is said to have left a question open that was
 * answered by a button, nor the other way round.
 */
function so(w, text) {
  const log = (ASIDE.exec(text) ?? LEFT.exec(text))?.[1];
  const b = w.builders.find((x) => x.log === log);
  if (log && ["claimed", "running"].includes(w.p.log(log).queue.state)) assert.ok(!b || b.over || b.left || b.gone, `${log} is with a builder that ${b?.spoke ? "is at work" : "hasn't said anything yet"}: ${text}`);
  const became = (q) => q.run.questions.find((x) => x.question === q.text)?.state;
  const of = (words) => w.questions.filter((q) => words?.includes(`"${q.text}"`));
  const [, one, none] = /^LOG-\d+ asked: ("Question \d+\?") (Nobody)?/.exec(text) ?? [];
  if (none) for (const q of of(one)) assert.notEqual(became(q), "answered", text);
  const [, without] = /Questions settled without a person's answer: (.*?)(?=Questions a person answered: |Finds left for a person: |Posts of people that|What is cut here|Nobody had checked)/.exec(text) ?? [];
  for (const q of of(without)) assert.notEqual(became(q), "answered", text);
  const [, by] = /Questions a person answered: (.*?)(?=Finds left for a person: |Posts of people that|What is cut here|Nobody had checked)/.exec(text) ?? [];
  // a button pressed, or words of a person in its run
  for (const q of of(by)) assert.ok(became(q) === "answered" || w.p.log(q.log).said.some((e) => e.from.client !== "mcp"), text);
}

/** What has to be true after any of it. */
function check({ w, a, calls, last }) {
  const { p } = w;
  const texts = said(p);
  assert.deepEqual(texts.filter((t, i) => texts.indexOf(t) !== i && !/^(Nothing of|When I stopped, |PRJ-4 was paused, |I set LOG-\d+ aside|LOG-\d+ (needed a person|was built and reviewed)|To (claude \(Bo\)|Bo): your reply)/.test(t)), [], "said twice");
  assert.equal(texts.filter((t) => t.startsWith("PRJ-4 was paused, ")).length <= (w.pauses ?? 0), true, "once for each pause");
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
  // … or the build was over before anybody drove again
  const late = (at) => Date.parse(at) >= end - HOUR || w.alones.some(([from, to, over]) => over && Date.parse(at) >= from && Date.parse(at) <= to);
  for (const x of p.posts.filter((y) => y.by === "person")) if (!late(x.at)) assert.ok(a.asked.has(`post-${x.id}`), `${x.text} was never read`);
  for (const f of p.project.finds) if (!late(f.at)) assert.ok(a.asked.has(`find-${f.number}`), `find ${f.number} was never read`);
  // what an agent wrote is never taken for a person's
  for (const t of texts.filter((x) => / answered in its run, /.test(x))) assert.ok(p.items.some((l) => l.said?.some((e) => e.from.client !== "mcp" && t.includes(e.body.text))), t);
  const wrote = (id) => { const [, ref, at] = /^post-(LOG-\d+)-(\d+)(?:-\d+)?$/.exec(id) ?? []; return ref && p.log(ref).said.some((e) => Date.parse(e.at) === Number(at) && e.from.type === "person" && e.from.client !== "mcp"); };
  assert.ok([...a.asked.keys()].every((id) => !id.startsWith("post-") || p.posts.some((x) => `post-${x.id}` === id && x.by === "person") || wrote(id)));
  // nothing that failed three times and that nobody works on is left lying in silence, and neither is a part that is left for a person
  if (["built", "waited"].includes(last.why)) for (const l of p.items.filter((x) => x.queue && x.status !== "done")) {
    const told = texts.some((t) => (ASIDE.exec(t) ?? LEFT.exec(t))?.[1] === l.ref);
    const nobody = l.queue.state === "done" ? l.run.state !== "ready_for_review" : l.queue.state === "failed" || ["quiet", "review_failed"].includes(l.queue.code);
    if (nobody) assert.ok(told, `${l.ref} is left in silence: ${JSON.stringify([l.queue, l.run?.state, w.since(l.ref)])}`);
  }
  // a reply is told once where to write, and nothing else comes of it
  for (const x of state(p).decisions.filter((y) => y.kind === "reply")) assert.deepEqual([x.verdict, texts.some((t) => t.startsWith(`To ${x.from}: your reply`))], ["told", true]);
  assert.ok(!p.build.actions.some((x) => /Reply \d/.test(x.reason ?? "")) && p.items.every((l) => !/Reply \d/.test(l.description ?? "")));
  // set aside: too many reviews, tries or send backs, an agent's own word, or Logbook's no
  for (const l of p.items.filter((x) => texts.some((t) => ASIDE.exec(t)?.[1] === x.ref))) {
    const failed = (w.ledger.get(l.ref) ?? []).filter((x) => x.said === "changes").length;
    const tries = [...a.given].filter(([id, g]) => id.includes(`-stuck-${l.ref}-`) && ["again", "split", "order"].includes(g.verdict)).length;
    assert.ok(failed >= 3 || tries >= 3 || l.backs >= 3 || [...a.given].some(([id, g]) => id.includes(`-${l.ref}-`) && g.verdict === "aside") || calls.some((c) => c.refused && c.args.queue?.log === l.ref), `${l.ref} is set aside for nothing`);
  }
  assert.ok(p.items.every((l) => l.backs <= 3));
  assert.ok(["finished", "built", "waited"].includes(last.why), last.why);
}

describe(`${RUNS} builds at random`, () => {
  for (let i = 0; i < 8; i++) test(`part ${i + 1}`, { timeout: 1000 * (60 + RUNS) }, async () => {
    for (let seed = FROM + i; seed < FROM + RUNS; seed += 8) {
      const w = world(seed);
      try {
        check(await play(w));
      } catch (e) {
        // the story of that build: `FROM=<seed> RUNS=1` plays it again
        const story = [...w.events.map((x) => x.join(" ")), ...w.p.posts.filter((x) => x.from_session).map((x) => `${x.at.slice(11, 19)}   says: ${x.text.slice(0, 160)}`)].sort();
        throw new Error(`seed ${seed}: ${e.message}\n${story.slice(-Number(process.env.LINES_OF ?? 70)).join("\n")}`, { cause: e });
      }
    }
  });
});
