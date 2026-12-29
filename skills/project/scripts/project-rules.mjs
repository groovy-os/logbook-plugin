// What a project's driver does next, as functions without disk, network or clock.
// Everything that facts can settle is settled here: the order, whose turn a log is,
// when it has failed too often, what can be undone, what is told and how often. An
// agent judges what is left (a find, a question, a stuck log, a person's post), and
// `judged` turns its answer into the few things a driver may do.
//
// project-driver.mjs reads Logbook, asks here, and carries it out. The driver's own
// record is one spec on the project (stateText, readState): what Logbook holds
// itself is read from Logbook each time and never kept a second time. How each review
// ended it holds nowhere for good, so that is noted there (readReviews).

import { passage } from "../../add/scripts/find-rules.mjs";
import { cleanBody, cleanLine, digest } from "../../_shared/scripts/text.mjs";

/** The driver's record on the project: for people to read, and for a next driver to go on from. */
export const STATE_SPEC = "driver-state.md";
/** What its posts are signed with, beside whose agent it is. */
export const SIGNED = "project driver";

const MINUTE = 60_000;
export const TIMES = Object.freeze({
  look: 3 * MINUTE, // between two looks while it waits
  call: 570_000, // one command, just under what a shell allows
  atWork: 60 * MINUTE, // how long somebody counts as at work after they were last heard, as Logbook counts it
  reread: 15 * MINUTE, // how old a log's run may be before it is read again
  answer: 15 * MINUTE, // how long a question is left for a person first
  still: 30 * MINUTE, // how long nothing moves before people are told what it needs
  awake: 6 * MINUTE, // how long it has to have looked without a break before it believes that nothing moves: on a Mac that slept, the others wake too
  limit: 12 * 60 * MINUTE, // how long nothing changes before the driver hands over
});
export const LIMITS = Object.freeze({ rounds: 3, stuck: 4, backs: 3, told: 3, reviews: 20, behind: 20, parts: 5, filed: 20, tries: 3, delays: 8, reason: 300, why: 500, post: 2000, title: 200, brief: 20_000, line: 500, rows: 60, before: 30 });

const list = (v) => (Array.isArray(v) ? v : []);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const ms = (iso) => Date.parse(iso ?? "") || 0;
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** Text that goes on with another sentence. */
const full = (text) => (/[.!?…:]["')\]]*$/.test(text) ? text : `${text}.`);
const refOf = (v) => /^LOG-[1-9]\d*$/.exec(String(v ?? "").trim().toUpperCase())?.[0] ?? null;
export const isAre = (refs, one, more) => `${refs.join(", ")} ${refs.length === 1 ? one : more}`;

// ---------------------------------------------------------------------------
// Whose turn a log is

/**
 * What a place in the queue means to the driver, by its state and, for a held one,
 * the code of its reason:
 *   running  an agent has it         queued  it takes its turn
 *   itself   it goes on by itself    blocked  it waits for other logs
 *   review   built and reviewed; it waits to be merged
 *   stuck    nobody works on it and nobody will, unless it is sent back
 *   person   only a person can let it go on, and may not know that
 *   kept     a person holds it, or asked the driver to
 *   out      a person took it out
 * A code that isn't here is a person's: the driver never guesses at one.
 */
export const PLACES = Object.freeze({
  claimed: "running", running: "running", waiting: "queued", done: "review", failed: "stuck", paused: "kept", removed: "out", none: "itself",
  "held quiet": "stuck", "held blocked": "blocked", "held teammate": "itself", "held session_may_exist": "itself", "held driver": "kept",
  "held no_consent": "person", "held no_harness": "person", "held plugin_missing": "person", "held not_github": "person", "held branch_not_pushed": "person",
  "held cannot_start_here": "person", "held longest_run": "person", "held locked": "person", "held readiness": "person", "held sent_back": "person",
  "held log_done": "person", "held log_archived": "out",
});
/** Why a finished place in the queue won't be merged (`wont_build`), in the same words. */
export const WONT = Object.freeze({ not_ready: "stuck", reopened: "stuck", pull_request_closed: "stuck", failed: "stuck", taken_out: "out" });

/** Its builder has stopped for a person, and nobody is at work on it: Logbook calls it running for another hour, but nobody runs it. */
const stopped = (l, run) => Boolean(run?.close) && run.state === "waiting_on_person" && !run.plan && (!run.working || l.status === "stuck") && (run.packaged || !run.open.length);
/** Built and reviewed, and what is left is a person's: its builder packed it up and still waits for one, or its last review said READY and no stage failed. */
const isLeft = (st, l, run) => stopped(l, run) && (run.packaged || (reviewsOf(st, l.ref).at(-1)?.said === "ready" && !run.failed));
/** The third verdict that asked for changes opens no round: the log keeps its place as built, and its run says ready. */
const refusedLast = (st, l, run) => {
  const last = st.reviews[l.ref]?.at(-1);
  return Boolean(last?.verdict) && last.said === "changes" && last.round >= LIMITS.rounds && (!run || run.round === last.round);
};

/**
 * { is, code, message } for one log of the build; `is` is a word of PLACES, "done",
 * "aside", or "left" (built and reviewed, and a person has a part of it to do). What
 * its run says, once that was read, goes before its place in the queue.
 */
export function standing(w, st, l) {
  if (l.status === "done") return { is: "done" };
  const run = w.runs[l.ref];
  const at = { code: l.reason?.code ?? null, message: cleanLine(l.reason?.message) };
  let is = PLACES[l.queue === "held" ? `held ${at.code}` : (l.queue ?? "none")] ?? "person";
  const wont = list(w.build.wont_build).find((x) => x.ref === l.ref);
  if (wont && is !== "running" && is !== "queued") [is, at.code, at.message] = [WONT[wont.code] ?? "person", wont.code, cleanLine(wont.message)];
  // held for a teammate who isn't at work on it (any more): Logbook never lets go of that by itself
  if (at.code === "teammate" && run?.close && !run.working) is = "person";
  if (is === "review" && refusedLast(st, l, run)) [is, at.code, at.message] = ["stuck", "review_failed", "its last review asked for changes again"];
  if (["running", "stuck"].includes(is) && stopped(l, run)) [is, at.code, at.message] = ["stuck", "gave_up", run.words || "its builder stopped, and waits for a person"];
  const held = heldBy(st, w, l);
  if (held && (is === "stuck" || (is === "running" && !run))) is = held.kind;
  else if (is === "stuck" && isLeft(st, l, run)) is = "left";
  return { is, ...at };
}

const ofBuild = (st, w, kind, ref) => st.decisions.filter((d) => d.build === w.build.id && d.kind === kind && d.log === ref);
/** The decision that set this log aside, or left it to a person, while it holds: until somebody takes the log up again. */
const heldBy = (st, w, l) => st.decisions.findLast((d) => d.build === w.build.id && ["aside", "left"].includes(d.kind) && d.log === l.ref && !d.lifted && !(d.marked && l.status !== "stuck")) ?? null;
/** What set it aside, in whichever build, and still stands. */
const setAside = (st, ref) => st.decisions.filter((d) => d.kind === "aside" && d.log === ref && d.done && !d.lifted);
const isBuilt = (l) => l.status === "done" || l.queue === "done";
/** Built when it was last read (`checked`), and not any more. */
const movedOn = (st, l) => st.checked.includes(l.ref) && !isBuilt(l);
/** Keeps which logs were read since they were built: true when that changed. */
export function readAsBuilt(st, l) {
  if (st.checked.includes(l.ref) === isBuilt(l)) return false;
  st.checked = isBuilt(l) ? [...st.checked, l.ref] : st.checked.filter((x) => x !== l.ref);
  return true;
}
/** What has changed since in what the record says: true when anything had to be put right. */
export function broughtUp(w, st, at) {
  let changed = false;
  for (const l of w.build.logs) {
    const { is, code } = standing(w, st, l);
    // somebody has taken it up again
    for (const d of st.decisions.filter((x) => ["aside", "left"].includes(x.kind) && x.done && !x.lifted && x.build === w.build.id && x.log === l.ref && is !== x.kind)) {
      [d.lifted, changed] = [at, true];
      delete st.refused[l.ref];
      if (is !== "done") startedOver(st, l.ref, at);
    }
    // what a person had to do is done; a log that is with a teammate may be a person's again once it was read
    for (const d of ofBuild(st, w, "need", l.ref).filter((x) => !x.over && !x.what.startsWith("plan-") && is !== "itself" && !(is === "person" && x.what === (code ?? l.queue ?? "none")))) [d.over, changed] = [true, true];
    // it was built, and somebody has it built again: what was read of its run before is over
    if (movedOn(st, l)) {
      delete w.runs[l.ref];
      // set aside in the build before, and taken up before this one could say so again
      for (const d of setAside(st, l.ref).filter((x) => x.build !== w.build.id)) [d.lifted, changed] = [at, startedOver(st, l.ref, at)];
    }
  }
  return changed;
}

/** Go was pressed again: what failed before is tried again, but for a log that this build takes as built although its last review asked for changes. */
export function newBuild(w, st, at) {
  // the first build it hears of is no second one: what was told of it by then is its own
  if (st.build) for (const { ref } of w.build.logs.filter((l) => l.queue !== "done" || !refusedLast(st, l))) {
    delete st.refused[ref];
    startedOver(st, ref, at);
    for (const d of setAside(st, ref)) d.lifted = at;
  }
  st.checked = [];
  st.build = w.build.id;
}

/**
 * How closely each log has to be read before anything is decided about it:
 *   light  what its run says of itself: one short answer
 *   close  who is on it and what was written there, too
 * Nothing for a log that waits its turn, and none twice for one that is built: once,
 * for a question that is still open there, and once more when it is to be built again,
 * for who asked for that.
 */
function toRead(w, st, now) {
  const how = (l) => {
    const { is, code } = standing(w, st, l);
    const run = w.runs[l.ref];
    if (is === "done") return st.checked.includes(l.ref) ? null : "close";
    if (["stuck", "aside", "left"].includes(is) || l.waiting_on_person || code === "teammate") return "close";
    if (movedOn(st, l)) return "light";
    if (!["running", "review"].includes(is)) return null;
    if (st.reviews[l.ref]?.some((r) => r.said === null) || run?.state === "waiting_on_person") return "close";
    return is === "running" ? "light" : st.checked.includes(l.ref) ? null : "light";
  };
  const fresh = (ref, close) => now - w.runs[ref]?.read < TIMES.reread && (w.runs[ref].close || !close);
  return w.build.logs.map((l) => ({ ref: l.ref, how: how(l) })).filter(({ ref, how: h }) => h && !fresh(ref, h === "close"));
}

/** Every log that waits, over however many others, for one of `refs`. */
export function dependents(logs, refs) {
  const found = new Set(refs);
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of logs) if (!found.has(l.ref) && l.status !== "done" && list(l.blocked_by).some((b) => found.has(b))) grew = Boolean(found.add(l.ref));
  }
  return [...found].filter((r) => !refs.includes(r));
}

/** The build's logs by standing: { running: [...], … }, and `behind`: blocked for as long as a log nobody will build is. */
export function sorted(w, st) {
  const by = { done: [], running: [], queued: [], itself: [], blocked: [], behind: [], review: [], left: [], stuck: [], person: [], kept: [], out: [], aside: [] };
  for (const l of w.build.logs) by[standing(w, st, l).is].push(l.ref);
  const behind = dependents(w.build.logs, [...by.aside, ...by.kept, ...by.out]);
  by.behind = by.blocked.filter((r) => behind.includes(r));
  by.blocked = by.blocked.filter((r) => !behind.includes(r));
  return by;
}

// ---------------------------------------------------------------------------
// How often a log has failed

/** A review as Logbook tells it in a line of its own: a verdict that was recorded as one, or a step that says a review took place, and not how it ended. */
const VERDICT = /^(LOG-\d+) was reviewed by .+, round (\d+): (changes requested|passed)\.$/;
const REVIEW = /^(LOG-\d+) was reviewed(?:, round (\d+))?\. Reported by .+\.$/;
/** How it ended, in the words logbook:review ends on and logbook:build, logbook:loop and logbook:autopilot report it with. */
const SAYS = [[/\bREADY FOR HUMAN REVIEW\b/, "ready"], [/\bCHANGES REQUESTED\b/, "changes"]];
export const saidIn = (text) => SAYS.find(([words]) => words.test(text))?.[1] ?? null;
/** How far a step and Logbook's line about it can lie apart. */
const SAME = 10 * MINUTE;

/**
 * Per log, what is known of its reviews, oldest first, in the record: { at, round,
 * said, verdict }. `said`: "ready", "changes", null while its words haven't been read,
 * "unknown" where they aren't there any more, and "over" for the moment somebody had
 * the log built again.
 */
const reviewsOf = (st, ref) => list(st.reviews[ref]).filter((r) => r.said !== "over");
/** From here on its reviews are counted anew: a person or the driver had it built again. */
export function startedOver(st, ref, at) {
  const all = (st.reviews[ref] ??= []);
  if (!all.length) return delete st.reviews[ref];
  if (!all.some((r) => r.said === "over" && r.at === at)) all.push({ at, said: "over" });
  all.sort((a, b) => ms(a.at) - ms(b.at));
  return true;
}
/** What the steps of its run say about reviews whose words weren't known yet: `steps` as { at, text }. */
export function readReviews(st, ref, steps) {
  for (const r of list(st.reviews[ref]).filter((x) => x.said === null)) {
    const near = steps.filter((s) => saidIn(s.text) && Math.abs(ms(s.at) - ms(r.at)) <= SAME && (r.round === null || Number(/\bround (\d+)\b/i.exec(s.text)?.[1] ?? r.round) === r.round));
    r.said = near.sort((a, b) => Math.abs(ms(a.at) - ms(r.at)) - Math.abs(ms(b.at) - ms(r.at))).map((s) => saidIn(s.text))[0] ?? "unknown";
  }
}

/**
 * The one count of failed rounds there is: the reviews that asked for changes since
 * the log's round began, whether they were recorded as verdicts or reported as steps,
 * and never one that said READY. A round that a review opened itself goes on from the
 * one before; one that a person or the driver opened starts anew, and so does a log
 * that somebody took up after it was set aside or left to a person. Only what was
 * read counts: a review whose words are gone, before a driver was there to read them,
 * isn't guessed at.
 */
export function failedReviews(st, ref) {
  const all = list(st.reviews[ref]);
  return all.slice(all.findLastIndex((r) => r.said === "over") + 1).filter((r) => r.said === "changes").length;
}

/** Why no agent may try a log once more, in words for people, or null: Logbook won't take it back, its reviews, or going round in circles. */
export function failedOut(w, st, ref) {
  if (st.refused[ref]) return st.refused[ref];
  const n = failedReviews(st, ref);
  if (n >= LIMITS.rounds) return `its reviews asked for changes ${n} times`;
  const tried = triesOf(st, w, ref).length;
  return tried >= LIMITS.stuck ? `it was tried again ${tried} times without getting further` : null;
}
/** What was tried with a stuck log in this build since somebody last took it up. */
const triesOf = (st, w, ref) => {
  const since = Math.max(0, ...st.decisions.filter((d) => ["aside", "left"].includes(d.kind) && d.log === ref && d.lifted).map((d) => ms(d.lifted)));
  return ofBuild(st, w, "stuck", ref).filter((d) => ["again", "split", "order"].includes(d.verdict) && ms(d.at) >= since);
};
/** How often agents have sent it back in this build; Logbook takes three. It shows only the last ten things done to the whole queue, so the driver's own are counted from its record too. */
const sentBack = (st, w, ref) => Math.max(st.decisions.filter((d) => d.build === w.build.id && list(d.sent).includes(ref)).length, list(w.build.actions).filter((a) => a.action === "send_back" && a.ref === ref).length);

// ---------------------------------------------------------------------------
// What people can do

/**
 * What a post asks of people, each with the button or the call it means: the only
 * sentences that name one. project-endings.test.mjs holds each to what a real Logbook
 * answered in every state in which it is said (recorded-ways.json).
 *   agent  the driver's own send back, once a person has asked for it
 */
export const WAYS = Object.freeze({
  write: ["the driver, within the hour", "To have it built again, write in this conversation what should be done differently."],
  resume: ["resume", "No agent may send it back any more. To have it built again, resume it in the Autopilot queue."],
  queue: ["queue again", "No agent may send it back any more. To have it built again, add it to the Autopilot queue once more."],
  resumeLater: ["resume an hour later", "No agent may send it back any more. To have it built again, resume it in the Autopilot queue an hour after its builder stopped: until then Logbook has it as running."],
  resumeToo: ["resume", "If it doesn't go on by itself then, resume it in the Autopilot queue."],
  merge: ["merge", "Once that is done it can be merged. I never merge."],
  approve: ["approve", "needs to be approved before it builds anything"],
  answer: ["answer", "for an answer, in the log's own run"],
});
/** How a log that no agent goes on with is taken up again, in the state it is in. */
export function wayOn(w, st, l) {
  if (!st.refused[l.ref] && sentBack(st, w, l.ref) < LIMITS.backs) return WAYS.write[1];
  if (["running", "claimed"].includes(l.queue)) return WAYS.resumeLater[1];
  return l.queue === "held" ? WAYS.resume[1] : WAYS.queue[1];
}

// ---------------------------------------------------------------------------
// What next

/** What the choice a question asks about touches, and whether it can be undone afterwards. Unsure is no. */
export const TOUCHES = Object.freeze({
  code: [true, "how the code is made inside"],
  look: [true, "what a page says or looks like"],
  default: [true, "a default or a setting that can be changed later"],
  data: [false, "it deletes or rewrites data that is kept"],
  money: [false, "it costs or moves money"],
  message: [false, "it writes to people outside the team"],
  public: [false, "it publishes or releases something"],
  access: [false, "it changes who may see or do something"],
  promise: [false, "people or systems outside the project would rely on it"],
  unsure: [false, "it isn't certain that it can be undone"],
});

const idOf = (w, ...parts) => [digest(w.build.id).slice(0, 6), ...parts].join("-");
export const questionId = (ref, run, id) => `question-${ref}-${digest(`${run} ${id}`).slice(0, 8)}`;
/** What an answer names: when people have written since it was asked for, it was given without knowing that, and is asked for again. */
const aboutOf = (id, said) => (said.length ? `${id}.${said.length}` : id);
const has = (st, id) => st.decisions.some((d) => d.id === id);
/** A find is judged once; again only when people changed what "done" means, and it was left out before. */
const findId = (w, st, f) => {
  const first = `find-${f.number}`;
  const was = st.decisions.findLast((d) => d.kind === "find" && d.number === f.number);
  return !was || was.verdict !== "out" || was.statement === digest(w.done_statement).slice(0, 8) ? first : `${first}-${digest(w.done_statement).slice(0, 8)}`;
};

/** When something last changed that the driver didn't do itself, as Logbook tells it; a start by a person and the decisions count too, one driver taking over from another doesn't. */
const lastChange = (w, st) => Math.max(ms(w.build.stands?.since), ms(st.read.at), ms(st.driver.from), ...st.decisions.filter((d) => d.build === w.build.id && !["need", "still", "end", "left"].includes(d.kind)).map((d) => ms(d.at)));

/** Questions seen open on a log's run, kept until they are decided: true when one is new. */
export function takeQuestions(st, ref, run) {
  const fresh = run.open.filter((q) => !has(st, questionId(ref, run.id, q.id)));
  for (const q of fresh) st.decisions.push({ id: questionId(ref, run.id, q.id), kind: "question", log: ref, run: run.id, title: run.title, at: q.asked_at, question: q });
  return fresh.length > 0;
}

/**
 * The one next thing, first match first. `w`: what Logbook holds (project-driver.mjs
 * `look`); `runs`, by ref, the logs that were read more closely; `replies`, what came
 * back to the driver alone; `watched`, for how long it has been looked at without a
 * break; `asked`, the id of what an agent is answering, which was found worth asking
 * before.
 *   { do: "end", why, tell }        nothing is left for this driver
 *   { do: "drop" | "carry", d }     a decision that was made and not finished
 *   { do: "judge", item }           an agent decides
 *   { do: "make", d }               it follows from the facts: made and carried out
 *   { do: "read", logs }            those logs' runs are needed first: [{ ref, how }]
 *   { do: "forget", d }             a question that was settled without the driver
 *   { do: "wait", by }              something is on its way
 */
export function nextAction(w, st, now) {
  const over = overBy(w);
  const end = { do: "end", why: over, tell: over === "finished" };
  if (over && over !== "finished") return end;

  // 1. what was begun; in a build that is over only what is said about a question
  const begun = st.decisions.filter((d) => d.acts && !d.done && (!over || (d.kind === "question" && d.build === w.build.id)));
  const stale = begun.find((d) => d.build !== w.build.id);
  if (stale) return { do: "drop", d: stale };
  const due = begun.find((d) => !(d.not_before > now));
  if (due) return { do: "carry", d: due };

  // 2. what people wrote, 3. what was found
  if (!over) {
    const post = st.decisions.find((d) => d.kind === "post" && !d.verdict);
    if (post) return { do: "judge", item: post };
    const reply = list(w.replies).find((r) => !st.decisions.some((d) => d.kind === "reply" && d.build === w.build.id && d.from === r.from));
    if (reply) return make(w, now, { id: `reply-${reply.id}`, kind: "reply", from: reply.from, text: reply.text, verdict: "told", why: "Logbook doesn't say whether a person wrote it", acts: [note(`To ${reply.from}: your reply to one of my posts came to me alone, and Logbook doesn't say with it whether a person wrote it. So I haven't acted on it.`)] });
    const find = w.finds.find((f) => !has(st, findId(w, st, f)));
    if (find) return { do: "judge", item: { kind: "find", id: findId(w, st, find), number: find.number, find } };
  }

  const { logs } = w.build;
  const reading = toRead(w, st, now);
  if (reading.length) return { do: "read", logs: reading };
  /** Before anything is done about a log because nobody works on it: somebody may have begun since that was read. */
  const lookAgain = (ref) => (now - w.runs[ref].read >= TIMES.look ? { do: "read", logs: [{ ref, how: "close" }] } : null);

  // 4. questions, whatever their log's place is by now
  for (const d of st.decisions.filter((x) => x.kind === "question" && !x.verdict)) {
    const l = logs.find((x) => x.ref === d.log);
    const closed = !l || l.status === "done"; // nobody can press an answer there any more
    if (!closed && now - ms(d.at) < TIMES.answer) continue;
    const run = w.runs[d.log];
    if (!run?.close || (!closed && run.read < ms(d.at) + TIMES.answer) || now - run.read >= TIMES.reread) return { do: "read", logs: [{ ref: d.log, how: "close" }] };
    if (run.id !== "none" && (run.id !== d.run || !run.open.some((q) => q.id === d.question.id))) return { do: "forget", d }; // answered or taken back
    const said = run.people.filter((x) => ms(x.at) > ms(d.at));
    const built = closed ? "merged" : standing(w, st, l).is === "review" ? "ready" : null;
    return { do: "judge", item: { ...d, about: aboutOf(d.id, said), question: { ...run.open.find((q) => q.id === d.question.id), ...d.question }, built, said } };
  }
  if (over) return end;
  for (const l of logs.filter((x) => x.waiting_on_person)) {
    // decided, and its builder is gone without finishing: the question is what keeps the log from anybody
    const run = w.runs[l.ref];
    const id = idOf(w, "settle", l.ref, digest(run.open.map((q) => q.id)).slice(0, 8));
    if (!run.open.length || run.working || run.packaged || has(st, id)) continue;
    const said = run.open.map((q) => st.decisions.find((d) => d.id === questionId(l.ref, run.id, q.id)));
    if (said.some((d) => !d?.verdict)) continue;
    if (lookAgain(l.ref)) return lookAgain(l.ref);
    const text = said.map((d) => `"${d.question}" ${{ assumed: "Build it as its builder recommended when it asked", answered: "A person has answered" }[d.verdict] ?? "Leave that part out"}${d.how ? `: ${full(d.how)}` : "."}`).join("\n");
    return make(w, now, { id, kind: "settle", log: l.ref, verdict: "settled", why: "its builder is gone", acts: [{ do: "brief", log: l.ref, text }, { do: "withdraw", log: l.ref, questions: run.open.map((q) => q.id) }] });
  }

  // 5. logs that nobody works on
  const sending = (ref) => begun.some((d) => d.log === ref || d.acts.some((a) => a.do === "queue" && a.log === ref));
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    if (!["stuck", "aside", "left"].includes(is) || sending(l.ref)) continue;
    const run = w.runs[l.ref];
    const held = heldBy(st, w, l);
    if (is === "left" && !held) return lookAgain(l.ref) ?? leave(w, st, now, l, run);
    const n = ofBuild(st, w, "stuck", l.ref).length + 1;
    const item = { kind: "stuck", log: l.ref, title: run.title, code, message, run };
    if (is !== "stuck") {
      // people wrote in its own run after that: it may be what it waited for
      const said = run.people.filter((x) => ms(x.at) > ms(held.at));
      if (said.length <= (ofBuild(st, w, "stuck", l.ref).findLast((d) => d.held === held.id)?.heard ?? 0)) continue;
      const id = idOf(w, "stuck", l.ref, n);
      return { do: "judge", item: { ...item, id, about: aboutOf(id, said), held: held.id, was: held, heard: said.length, said } };
    }
    const id = idOf(w, "stuck", l.ref, n);
    if (code === "quiet" && w.watched < TIMES.awake && w.asked !== id) continue;
    if (run.working && !["review_failed", "gave_up"].includes(code)) continue; // Logbook would refuse; it is looked at again
    if (l.waiting_on_person && code !== "gave_up") continue;
    if (lookAgain(l.ref)) return lookAgain(l.ref);
    const last = ofBuild(st, w, "stuck", l.ref).at(-1);
    // an agent's own reason goes before what the script would say
    const agents = last?.verdict === "aside" && !(ms(ofBuild(st, w, "aside", l.ref).at(-1)?.at) >= ms(last.at)) ? last.why : null;
    const why = agents ?? failedOut(w, st, l.ref);
    if (why) return aside(w, st, now, l, why, agents ? "" : run.words);
    const settled = ofBuild(st, w, "settle", l.ref).at(-1);
    if (settled && !(ms(last?.at) > ms(settled.at))) return make(w, now, { id, kind: "stuck", log: l.ref, verdict: "again", why: "its question is settled", acts: [{ do: "queue", action: "send_back", log: l.ref, reason: "Its question is settled; the log's brief says how. Go on from what is there." }] });
    return { do: "judge", item: { ...item, id, about: aboutOf(id, run.people) } };
  }

  // 6. what only a person can do, told once each time it comes to that
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    const told = (what) => ofBuild(st, w, "need", l.ref).filter((d) => d.what === what);
    const tell = (what, why, text) => make(w, now, { id: idOf(w, "need", l.ref, what, told(what).length + 1), kind: "need", what, log: l.ref, verdict: "told", why, acts: [note(`${l.ref} waits for a person: ${text}`, l.ref)] });
    const place = code ?? l.queue ?? "none";
    if (is === "person" && !told(place).some((d) => !d.over) && told(place).length < LIMITS.told) return tell(place, message || `it is ${l.queue}`, `${message ? full(message) : `Logbook has it as ${l.queue}${code ? ` (${code})` : ""}.`}${/\b(resume|start it anyway)\b/i.test(message) ? "" : ` ${WAYS.resumeToo[1]}`}`);
    const plan = l.waiting_on_person && w.runs[l.ref]?.plan;
    if (plan && !told(`plan-${plan}`).length) return tell(`plan-${plan}`, "its plan waits for approval", `its builder's plan (version ${plan}) ${WAYS.approve[1]}.`);
  }

  // 7. what is on its way, or nothing more
  const by = sorted(w, st);
  if (st.decisions.some((d) => d.kind === "question" && !d.verdict)) return { do: "wait", by };
  if (!["running", "queued", "itself", "blocked", "review", "left", "stuck", "person"].some((k) => by[k].length) && !begun.length) return { do: "end", why: "built", tell: true };
  const busy = by.running.some((ref) => !logs.find((l) => l.ref === ref).waiting_on_person) || by.stuck.length > 0 || begun.length > 0;
  const quiet = w.watched < TIMES.awake ? 0 : now - lastChange(w, st);
  if (!busy && quiet >= TIMES.limit) return { do: "end", why: "waited", tell: true };
  if (!busy && quiet >= TIMES.still) {
    const waits = waitsFor(w, st, by);
    const id = idOf(w, "still", digest(waits.join(" ")).slice(0, 8));
    if (waits.length && !has(st, id)) return make(w, now, { id, kind: "still", verdict: "told", why: waits.join(" "), acts: [note(`Nothing of ${w.ref} is being built, and this is what it waits for. ${waits.join(" ")} I go on by myself once one of these has happened.`)] });
  }
  return { do: "wait", by };
}

/** Why there is nothing to drive, or null. */
function overBy(w) {
  if (!w.build) return "not-started";
  if (w.status !== "open") return "closed";
  if (!w.mine) return "not-yours";
  if (w.build.state !== "building") return { paused: "paused", done: "finished" }[w.build.state] ?? "stopped";
  return { projects_off: "projects-off", locked: "locked" }[w.build.stands?.code] ?? null;
}

/** What has to happen, and who can do it, when nobody is building. */
export function waitsFor(w, st, by) {
  const [plans, asked] = [true, false].map((is) => by.running.filter((ref) => w.build.logs.find((l) => l.ref === ref).waiting_on_person && Boolean(w.runs[ref]?.plan) === is));
  const said = [
    by.review.length && `${isAre(by.review, "is", "are")} reviewed and ${by.review.length === 1 ? "waits" : "wait"} to be merged into the project's branch. I never merge.`,
    by.left.length && `${isAre(by.left, "is", "are")} built and reviewed, with a part left for a person: ${leftWords(w, st, by.left)}`,
    by.queued.length && `${isAre(by.queued, "waits", "wait")} for a Mac: Flight Deck has to be open on it, with room for another agent.`,
    ...plans.map((ref) => `The plan of ${ref} ${WAYS.approve[1]}.`),
    asked.length && `${isAre(asked, "waits", "wait")} ${WAYS.answer[1]}.`,
    by.person.length && `${isAre(by.person, "waits", "wait")} for a person: ${by.person.map((ref) => cleanLine(w.build.logs.find((l) => l.ref === ref).reason?.message)).filter(Boolean).join(" ")}`.trim(),
    by.itself.length && `${isAre(by.itself, "is", "are")} with somebody else, or already finishing.`,
  ].filter(Boolean);
  const outside = by.blocked.map((ref) => `${ref} waits for ${list(w.build.logs.find((l) => l.ref === ref).blocked_by).join(", ")}.`);
  return (said.length ? said : outside).map(cleanLine);
}
const leftWords = (w, st, refs) => refs.map((ref) => ofBuild(st, w, "left", ref).at(-1)).filter(Boolean).map((d) => `${d.log}: ${full(d.why)}`).join(" ");

/** How a note ends: people can reply to one, and a reply goes to one person, without a word on who wrote it. */
export const WHERE = "To tell me something, write a post of its own in this conversation: a reply to this one isn't taken as direction.";
const note = (text, log) => ({ do: "post", kind: "note", text: `${cut(text, LIMITS.post - WHERE.length - 1)} ${WHERE}`, ...(log && { log }) });
const status = (text, log) => ({ do: "post", kind: "status", text, ...(log && { log }) });
const make = (w, now, d) => ({ do: "make", d: { build: w.build.id, at: new Date(now).toISOString(), ...d } });

function aside(w, st, now, l, why, words) {
  const waiting = dependents(w.build.logs, [l.ref]);
  const n = ofBuild(st, w, "aside", l.ref).length + 1;
  const say = `${l.ref} is set aside: ${full(why)}${words && !why.includes(words) ? ` Its builder's last words: "${cut(words, LIMITS.reason)}"` : ""} ${waiting.length ? `${isAre(waiting, "waits", "wait")} for it and ${waiting.length === 1 ? "stays" : "stay"} back too. ` : ""}The rest goes on. ${wayOn(w, st, l)}`;
  return make(w, now, { id: idOf(w, "aside", l.ref, n), kind: "aside", log: l.ref, verdict: "aside", why, waiting, acts: [{ do: "stuck", log: l.ref }, note(say, l.ref)] });
}

/** Built and reviewed, and a person has something to do: said in its builder's words. It isn't stuck, and what waits for it waits for its merge as for any other. */
function leave(w, st, now, l, run) {
  const n = ofBuild(st, w, "left", l.ref).length + 1;
  const why = run.words || "its builder didn't say what; its run and its pull request have it";
  return make(w, now, { id: idOf(w, "left", l.ref, n), kind: "left", log: l.ref, verdict: "left", why, acts: [note(`${l.ref} is built and reviewed, and one part of it is left for a person. Its builder's words: "${cut(why, LIMITS.why)}" ${WAYS.merge[1]} ${wayOn(w, st, l)}`, l.ref)] });
}

// ---------------------------------------------------------------------------
// What an agent judged

/** The answer can't be used: each problem is a sentence for the agent. */
export class Unusable extends Error {
  constructor(problems) {
    super(problems.join(" "));
    this.problems = problems;
  }
}

/** The answers each kind takes, one line each, as they are shown to the agent. */
export const SHAPES = Object.freeze({
  post: [
    '{"verdict":"follow","why":"…","reply":"…","do":[{"hold":"LOG-4"},{"release":"LOG-4"},{"first":"LOG-4"},{"move":"LOG-4","after":"LOG-2"},{"wait":"LOG-4","for":["LOG-2"]},{"brief":"LOG-4","add":"…"},{"file":{"title":"…","size":"S","description":"…","done_words":"…"}}]}',
    '{"verdict":"answer","why":"…","reply":"…"}',
    '{"verdict":"nothing","why":"…"}',
  ],
  find: [
    '{"verdict":"in","why":"…","done_words":"words copied from the done statement","log":{"title":"…","size":"S","description":"a full brief","blocked_by":["LOG-2"]}}',
    '{"verdict":"covered","by":"LOG-4","why":"…"}',
    '{"verdict":"out","why":"…"}',
  ],
  question: [
    `{"touches":["${Object.keys(TOUCHES).join('" | "')}"],"why":"…","how":"what is left out, when it can't be undone"}`,
    '{"answered":true,"why":"…","how":"what the person wants, in their words"}   (only when a person wrote it in the log\'s run since)',
  ],
  stuck: [
    '{"verdict":"again","why":"…","reason":"what to do differently"}',
    '{"verdict":"split","why":"…","parts":[{"title":"…","size":"S","description":"a full brief"}],"keeps":"what stays in this log"}',
    '{"verdict":"order","why":"…","wait_for":["LOG-2"]}',
    '{"verdict":"aside","why":"what a person has to do, and why no agent can"}',
  ],
  // a log that was set aside, or left to a person, and people wrote in its run since
  held: [
    '{"verdict":"again","why":"…","reason":"what to do now, in their words"}',
    '{"verdict":"stay","why":"why what they wrote changes nothing"}',
  ],
});

const SIZES = ["S", "M", "L", "XL"];

/** Reads an answer field by field, collecting what is wrong with it. */
function reader(w, st, given) {
  const problems = [];
  const titles = [];
  const bad = (text) => (problems.push(text), null);
  const open = new Map(w.build.logs.filter((l) => l.status !== "done").map((l) => [l.ref, l]));
  const self = {
    problems, bad,
    text(value, name, max, { needed = true, body = false } = {}) {
      const t = body ? cleanBody(value) : cleanLine(value);
      if (!t) return needed ? bad(`"${name}" is missing.`) : "";
      return t.length > max ? bad(`"${name}" is ${t.length} characters; at most ${max}.`) : t;
    },
    log(value, name) {
      const ref = refOf(value);
      return ref && open.has(ref) ? ref : bad(`"${name}" (${cleanLine(String(value ?? "")) || "empty"}) is no open log of ${w.ref}.`);
    },
    /** A log whose place in the queue can still be changed: nobody builds it, and it isn't built. */
    waiting(value, name) {
      const ref = self.log(value, name);
      const queue = ref && open.get(ref).queue;
      if (ref && ["aside", "left"].includes(standing(w, st, open.get(ref)).is)) return bad(`Nobody builds ${ref} now, so there is nothing to hold or move. To have it built again, "release" it.`);
      if (["running", "claimed"].includes(queue)) return bad(`${ref} is being built, so it can't be held or moved now. Say so in your reply, or give it a "brief".`);
      return queue === "done" ? bad(`${ref} is built already, so there is nothing to hold or move.`) : ref;
    },
    logs: (value, name) => list(value).map((v) => self.log(v, name)).filter(Boolean),
    /** A log to be filed: { title, size, description, blocked_by }. */
    brief(v, name) {
      if (!isObject(v)) return bad(`"${name}" is missing: { title, size, description }.`);
      const size = String(v.size ?? "").trim().toUpperCase();
      if (!SIZES.includes(size)) bad(`"${name}.size" is one of ${SIZES.join(", ")}.`);
      const title = self.text(v.title, `${name}.title`, LIMITS.title);
      if (title && titles.includes(title)) bad(`Two of the logs are called "${title}", and Logbook would make one of them. Give each its own title.`);
      titles.push(title);
      return { title, size, description: self.text(v.description, `${name}.description`, LIMITS.brief, { body: true }), blocked_by: self.logs(v.blocked_by, `${name}.blocked_by`) };
    },
    /** The done statement around words copied from it: what shows that something is part of the project. */
    shown(words, name) {
      const says = passage(words, w.done_statement);
      return says ?? bad(`"${name}" is not in the done statement word for word, so nothing shows that the project needs it. If it can't be shown, it is not in.`);
    },
    room(n) {
      const made = st.decisions.filter((d) => d.build === w.build.id).reduce((sum, d) => sum + list(d.made).length, 0);
      if (made + n > LIMITS.filed) bad(`This build has ${made} logs that an agent added, and ${LIMITS.filed} is the most. Leave it to a person.`);
    },
  };
  self.why = full(self.text(given.why, "why", LIMITS.why) ?? "");
  return self;
}

/** Whether `ref` waiting for `on` would close a circle. */
const circles = (w, ref, on) => ref === on || dependents(w.build.logs, [ref]).includes(on);

/** What a person may ask for in the project's conversation, each as the acts it takes. Anything else is answered. */
const ASKED = {
  hold: (r, a) => [{ do: "queue", action: "hold", log: r.waiting(a.hold, "hold") }],
  release: (r, a) => [{ do: "queue", action: "send_back", log: r.log(a.release, "release") }],
  first: (r, a) => [{ do: "queue", action: "move", log: r.waiting(a.first, "first"), after: null }],
  move: (r, a) => [{ do: "queue", action: "move", log: r.waiting(a.move, "move"), after: r.log(a.after, "after") }],
  wait: (r, a, w) => blockers(r, w, r.log(a.wait, "wait"), r.logs(a.for, "for")),
  brief: (r, a) => [{ do: "brief", log: r.log(a.brief, "brief"), text: r.text(a.add, "add", LIMITS.brief, { body: true }) }],
  file: (r, a, w) => [{ do: "file", ...r.brief(a.file, "file"), reason: `A person asked for it; the done statement says ${r.shown(a.file?.done_words, "file.done_words")}` }],
};
function blockers(r, w, log, on) {
  if (!on.length) r.bad("Name at least one open log it waits for.");
  for (const x of on) if (circles(w, log, x)) r.bad(`${x} waits for ${log} already, so ${log} can't wait for it.`);
  return [{ do: "blockers", log, add: on }];
}

/**
 * The place of a new log's ref in a text of the script's own: it isn't known before the
 * log is made. No text from outside can hold one, since what is unprinted is taken out.
 */
const part = (n) => `\u0001${n}\u0001`;
export const withParts = (text, refs) => text.replace(/\u0001(\d)\u0001/g, (_, n) => refs[n - 1] ?? "a new log");

const JUDGE = {
  post(item, given, w, st, r) {
    const verdict = ["follow", "answer", "nothing"].includes(given.verdict) ? given.verdict : r.bad('"verdict" is follow, answer or nothing.');
    const reply = r.text(given.reply, "reply", 1200, { needed: verdict !== "nothing" });
    const acts = verdict !== "follow" ? [] : list(given.do).flatMap((a) => {
      const kinds = Object.keys(ASKED).filter((k) => isObject(a) && k in a);
      return kinds.length === 1 ? ASKED[kinds[0]](r, a, w) : (r.bad(`"do" takes one of ${Object.keys(ASKED).join(", ")} in each entry. Anything else a person decides: answer instead.`), []);
    });
    if (verdict === "follow" && !acts.length && !r.problems.length) r.bad('"do" is empty: with nothing to do, the verdict is answer or nothing.');
    r.room(acts.filter((a) => a.do === "file").length);
    for (const a of acts) if (a.do === "queue") a.reason = cut(`Asked for in the project by ${item.from}: ${r.why}`, LIMITS.reason);
    // a log's brief is there before its builder is
    const first = acts.filter((a) => a.do !== "queue");
    return { verdict, reply, acts: [...first, ...acts.filter((a) => a.do === "queue"), ...(reply ? [note(`To ${item.from}: ${reply}`, item.on)] : [])] };
  },
  find(item, given, w, st, r) {
    const { number } = item;
    const base = { number, statement: digest(w.done_statement).slice(0, 8), what: cut(cleanLine(item.find.description), LIMITS.line) };
    if (given.verdict === "in") {
      const says = r.shown(given.done_words, "done_words");
      const log = r.brief(given.log, "log");
      r.room(1);
      return { ...base, verdict: "in", acts: [{ do: "file", ...log, reason: cut(`Find ${number} of ${w.ref}: the done statement says ${says}`, LIMITS.why) }, status(cut(`Find ${number} is part of the project, so ${part(1)} was added: ${r.why} The done statement says ${says}`, LIMITS.post))] };
    }
    if (given.verdict === "covered") {
      const by = r.log(given.by, "by");
      return { ...base, verdict: "covered", by, acts: [status(`Find ${number} is covered by ${by}: ${r.why}`, by)] };
    }
    if (given.verdict !== "out") r.bad('"verdict" is in, covered or out.');
    return { ...base, verdict: "out", acts: [status(`Find ${number} is left for a person, and nothing was added for it: ${r.why}`)] };
  },
  question(item, given, w, st, r) {
    if (given.answered === true) {
      const how = r.text(given.how, "how", LIMITS.line);
      const asked = cut(cleanLine(item.question.question), LIMITS.line);
      if (!item.said?.length) r.bad("No person has written in the log's run since the question was asked, so it isn't answered. What an agent wrote is not an answer.");
      const by = [...new Set(list(item.said).map((x) => x.from))].join(" and ");
      return { log: item.log, question: asked, how, by, verdict: "answered", acts: [status(cut(`${item.log} asked: "${asked}" ${by} answered in its run, so this is what is built: ${full(how ?? "")} ${r.why}`, LIMITS.post), item.log)] };
    }
    const touches = [given.touches].flat().map((t) => cleanLine(String(t ?? "")).toLowerCase()).filter(Boolean);
    const strange = touches.filter((t) => !Object.hasOwn(TOUCHES, t));
    if (!touches.length || strange.length) r.bad(`"touches" takes one or more of ${Object.keys(TOUCHES).join(", ")}${strange.length ? `, not "${strange[0]}"` : ""}.`);
    const never = touches.filter((t) => TOUCHES[t]?.[0] === false);
    const asked = cut(cleanLine(item.question.question), LIMITS.line);
    if (!never.length) {
      // what it recommends is said only where Logbook hands it over: nobody guesses at it here
      const how = cut(cleanLine(item.question.recommended), LIMITS.line);
      return { log: item.log, question: asked, touches, ...(how && { how }), verdict: "assumed", acts: [status(cut(`${item.log} asked: "${asked}" Nobody has answered, and it can be changed later, so it is built as its builder recommends${how ? `: ${full(how)}` : "."} ${r.why}`, LIMITS.post), item.log)] };
    }
    const how = r.text(given.how, "how", LIMITS.line);
    const why = `it can't simply be undone (${never.map((t) => TOUCHES[t][1]).join("; ")})`;
    const out = item.built ? `${item.log} is ${item.built === "merged" ? "merged" : "built"} already, so look at this${item.built === "merged" ? "" : " before it is merged"}. What should be left out until somebody answers: ${full(how ?? "")}` : `So it is left out: ${full(how ?? "")}`;
    return { log: item.log, question: asked, touches, how, verdict: "left-out", acts: [status(cut(`${item.log} asked: "${asked}" Nobody has answered, and ${why}. ${out} ${r.why}`, LIMITS.post), item.log)] };
  },
  stuck(item, given, w, st, r) {
    const { log } = item;
    const back = (reason) => ({ do: "queue", action: "send_back", log, reason });
    // Logbook takes it back once it has let go of the builder that stopped
    const soon = ["running", "claimed"].includes(w.build.logs.find((l) => l.ref === log)?.queue) ? ", an hour after its last builder was heard" : "";
    if (given.verdict === "again") {
      const reason = r.text(given.reason, "reason", LIMITS.reason);
      return { log, verdict: "again", acts: [{ do: "brief", log, text: reason }, back(reason), status(`${log} is sent back to be built again${soon}: ${reason}`, log)] };
    }
    if (item.held) {
      if (given.verdict !== "stay") r.bad('"verdict" is again or stay.');
      return { log, verdict: "stay", acts: [status(`What ${[...new Set(list(item.said).map((x) => x.from))].join(" and ")} wrote in ${log}'s run changes nothing about it: ${r.why}`, log)] };
    }
    if (given.verdict === "split") {
      const parts = list(given.parts).map((p, i) => r.brief(p, `parts[${i}]`)).filter(Boolean);
      const keeps = r.text(given.keeps, "keeps", 2000, { body: true });
      if (!parts.length || parts.length > LIMITS.parts) r.bad(`"parts" takes 1 to ${LIMITS.parts} logs.`);
      if (st.decisions.some((d) => d.verdict === "split" && list(d.made).includes(log))) r.bad(`${log} is itself a part of a log that was split. Send it back, or set it aside.`);
      for (const p of parts) if (list(p.blocked_by).some((b) => circles(w, log, b))) r.bad(`A part can't wait for ${log} or for what waits for it.`);
      r.room(parts.length);
      const made = parts.map((_, i) => part(i + 1)).join(", ");
      return {
        log, verdict: "split",
        acts: [
          ...parts.map((p) => ({ do: "file", ...p, reason: cut(`Part of ${log}, which was too much for one log: ${r.why}`, LIMITS.why) })),
          { do: "blockers", log, add: parts.map((_, i) => part(i + 1)) },
          { do: "brief", log, text: `This log was split. ${made} ${parts.length === 1 ? "is" : "are"} built first. What stays here:\n${keeps}` },
          back(cut(`It was split; its brief says what stays here. ${r.why}`, LIMITS.reason)),
          status(cut(`${log} was too much for one log and is split: ${made} first, then the rest of ${log}. ${r.why}`, LIMITS.post), log),
        ],
      };
    }
    if (given.verdict === "order") {
      const on = r.logs(given.wait_for, "wait_for");
      return { log, verdict: "order", acts: [...blockers(r, w, log, on), back(cut(`It waits for ${on.join(", ")} first. ${r.why}`, LIMITS.reason)), status(`${log} now waits for ${on.join(", ")}: ${r.why}`, log)] };
    }
    if (given.verdict !== "aside") r.bad('"verdict" is again, split, order or aside.');
    return { log, verdict: "aside", acts: [] }; // the script sets it aside next, and says so
  },
};

/** An agent's answer to `item` as a decision to carry out; Unusable when it can't be one. */
export function judged(item, given, w, st, now) {
  if (!isObject(given)) throw new Unusable(["The answer is one JSON object."]);
  const r = reader(w, st, given);
  const { find: _f, question: _q, run: _r, said: _s, about: _a, was: _w, built: _b, title: _t, code: _c, message: _m, ...known } = item;
  const made = JUDGE[item.kind](item, given, w, st, r);
  if (r.problems.length) throw new Unusable([...new Set(r.problems)]);
  return { ...known, build: w.build.id, at: new Date(now).toISOString(), why: r.why, ...made };
}

/** What is decided when an agent's answers were refused too often: the choice that changes nothing, with Logbook's words. */
export const SAFE = Object.freeze({
  post: (words) => ({ verdict: "answer", why: "Logbook refused what was tried", reply: `I tried to do what you asked, and Logbook refused it each time: ${cut(cleanLine(words), LIMITS.why)}` }),
  find: () => ({ verdict: "out", why: "Logbook refused the log each time, so it is left for a person." }),
  question: () => ({ touches: ["unsure"], why: "It could not be settled here.", how: "all of it" }),
  stuck: (words) => ({ verdict: "aside", why: `Logbook refused each way on: ${cut(cleanLine(words), LIMITS.reason)}` }),
});

// ---------------------------------------------------------------------------
// The conversation

/**
 * What people wrote in a log's own run, oldest first: { from, at, text }. There an
 * agent's words stand under its person's name too, as `type: "person"`: what marks
 * them is that they came in over a tool (`client: "mcp"`), whatever they say.
 */
export const peopleIn = (events) => list(events).filter((e) => e.from?.type === "person" && e.from.client !== "mcp" && !e.from.agent && cleanBody(e.body?.text))
  .map((e) => ({ from: cleanLine(e.from.name) || "Somebody", at: e.at, text: [e.body.question?.text && `"${cleanLine(e.body.question.text)}"`, cleanBody(e.body.text), cleanBody(e.body.note)].filter(Boolean).join(" ") }));

/**
 * Posts taken into the record: { heard, changed }. `heard`, what agents wrote, is
 * shown once as information. A person's post is kept until it is answered. What
 * makes it a person's is Logbook's own mark (`by`), never what a text says. `changed`:
 * there was something in them that must not be read a second time.
 */
export function takeIn(st, posts, { own }) {
  const heard = [];
  let changed = false;
  for (const p of posts) {
    if (p.by === "person" && !has(st, `post-${p.id}`)) {
      st.decisions.push({ id: `post-${p.id}`, kind: "post", post: p.id, from: cleanLine(p.from), at: p.at, text: cleanBody(p.text), ...(p.log && { on: p.log }) });
      changed = true;
    }
    if (p.by === "agent" && !(p.from_session === SIGNED && own(p.from))) heard.push(p);
    if (p.by === "logbook" && p.milestone === "reviewed") {
      const text = cleanLine(p.text);
      const [, log, round, verdict] = VERDICT.exec(text) ?? REVIEW.exec(text) ?? [];
      if (log) {
        const all = (st.reviews[log] ??= []);
        all.push({ at: p.at, round: Number(round) || null, said: verdict ? (verdict === "passed" ? "ready" : "changes") : null, ...(verdict && { verdict: true }) });
        if (all.length > LIMITS.reviews) all.splice(0, all.length - LIMITS.reviews);
        changed = true;
      }
    }
    if (p.by === "logbook" && p.milestone === "merged" && st.reviews[p.log]) changed = delete st.reviews[p.log];
    if (p.by !== "agent" && !(ms(p.at) <= ms(st.read.at))) st.read.at = p.at;
  }
  return { heard, changed: changed || heard.length > 0 };
}

/** A line Logbook puts over each message: who to whom, how long ago, about which log and project, on which board. */
const HEADER = /^ (?:warning · )?(.+?) → (you|the board|PRJ-\d+)(?: \(your own note\))? · \d+[smhd] ago(.*)$/;
/**
 * The messages in a block Logbook put before an answer: { id, from, to, project, text,
 * said }, `said` as it stood there. Whoever wrote a header's name can call themselves
 * what they like: nothing in it says who is a person.
 */
export function messagesIn(block) {
  return block.split(/\n\n+/).map((said) => {
    const [head, ...rest] = said.split("\n");
    const [, from, to, more] = HEADER.exec(head) ?? [];
    if (!from) return null;
    const id = /^ Confirm: `ack_message\("([\w-]+)"\)`/.exec(rest.at(-1) ?? "")?.[1] ?? null;
    return { id, from, to, project: /^PRJ-/.test(to) ? to : (/ · (PRJ-\d+) · /.exec(more)?.[1] ?? null), text: cleanBody((id ? rest.slice(0, -1) : rest).map((l) => l.slice(1)).join("\n")), said };
  }).filter(Boolean);
}

// ---------------------------------------------------------------------------
// The driver's record

const MARK = '{"project_driver":1,';

export const newState = () => ({ build: null, driver: { id: null, since: null, from: null, joined: [] }, before: [], read: { cursor: null, at: null }, refused: {}, reviews: {}, checked: [], tried: {}, decisions: [] });

/**
 * What was finished in a build that another person's agent drove, taken from its
 * record. Nothing else in there counts, for it could say anything: what it began is
 * looked at anew, and what people wrote is read from the conversation, where Logbook
 * says who did. Nobody else drives this person's builds, so a record that claims to be
 * of one of those is no record.
 */
export function learn(st, theirs, build) {
  if ([st.build, build.id].includes(theirs.build)) return;
  for (const { acts: _, ...d } of theirs.decisions) {
    const id = ["post", "find"].includes(d.kind) ? d.id : `theirs-${d.id}`;
    if (d.done && !has(st, id)) st.decisions.push({ ...d, id, build: "another person's" });
  }
}

const KIND_TITLES = [
  ["Set aside", (d) => d.kind === "aside" && !d.lifted, (d) => `${d.log}: ${full(d.why)}${list(d.waiting).length ? ` ${isAre(d.waiting, "waits", "wait")} for it.` : ""}`],
  ["Built and reviewed, with a part left for a person", (d) => d.kind === "left" && !d.lifted, (d) => `${d.log}: ${d.why}`],
  ["Built as its builder recommends, because nobody answered", (d) => d.verdict === "assumed", (d) => `${d.log}: "${d.question}"${d.how ? ` ${full(d.how)}` : ""} (${d.why})`],
  ["Answered by a person", (d) => d.verdict === "answered", (d) => `${d.log}: "${d.question}" ${d.by}: ${d.how}`],
  ["Left out until somebody answers", (d) => d.verdict === "left-out", (d) => `${d.log}: "${d.question}" ${d.how} (${d.why})`],
  ["Finds", (d) => d.kind === "find" && d.verdict, (d) => `${d.number}: ${d.what} ${{ in: `Added as ${list(d.made).join(", ")}`, covered: `Covered by ${d.by}`, out: "Left for a person" }[d.verdict]}: ${d.why}`],
  ["What people wrote", (d) => d.kind === "post", (d) => `${d.from}: ${cut(cleanLine(d.text), 200)} ${d.verdict ? `(${{ follow: "done", answer: "answered", nothing: "noted" }[d.verdict]}: ${d.why})` : "(not answered yet)"}`],
  ["Replies that came to the driver alone", (d) => d.kind === "reply", (d) => `${d.from}: ${cut(cleanLine(d.text), 200)}`],
  ["Other decisions", (d) => d.kind === "stuck" || d.kind === "need", (d) => `${d.log}: ${{ again: "sent back", split: `split into ${list(d.made).join(", ")}`, order: "waits for others first", told: "waits for a person", aside: "to be set aside", stay: "stays as it is" }[d.verdict]}: ${d.why}`],
];
const lines = (st) => KIND_TITLES.map(([title, is, say]) => [title, st.decisions.filter(is).map((d) => cleanLine(say(d)))]);

/** The record as people read it, and as the next driver does: its last line. */
export function stateText(st, { ref, title }) {
  const line = `${MARK}${JSON.stringify(st).slice(1)}`.replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `${[
    `# What drives ${ref}: ${cleanLine(title)}`,
    "Written by /logbook:project as it decides, so another session can go on from here and repeat nothing. Don't change it: write in the project's conversation instead.",
    st.driver.over ? `**Ended:** ${st.driver.over.why}, ${st.driver.over.at}` : `**Driving since:** ${st.driver.since}`,
    ...lines(st).filter(([, x]) => x.length).map(([t, x]) => `## ${t}\n${x.map((l) => `- ${l}`).join("\n")}`),
    "## The driver's own record\nRead by the next driver. Don't edit it.",
    line,
  ].join("\n\n")}\n`;
}

/** The record in a spec's text, or null when it has none that can be read. */
export function readState(text) {
  const line = String(text ?? "").split("\n").findLast((l) => l.startsWith(MARK));
  try {
    const { project_driver: _, ...v } = JSON.parse(line);
    const base = newState();
    if (!isObject(v.driver) || !Array.isArray(v.decisions) || !isObject(v.read) || !isObject(v.refused) || !isObject(v.reviews) || !Array.isArray(v.checked) || !isObject(v.tried)) return null;
    if (!v.decisions.every((d) => isObject(d) && typeof d.id === "string" && typeof d.kind === "string")) return null;
    return { ...base, ...v, driver: { ...base.driver, ...v.driver, joined: list(v.driver.joined) }, before: list(v.before) };
  } catch {
    return null;
  }
}

/** The closing post: what was built, and what a person still has to look at. */
export function closing(w, st, why) {
  const by = sorted(w, st);
  const all = w.build.logs.length;
  const mine = st.decisions.filter((d) => d.build === w.build.id || d.kind === "find");
  const some = (verdict) => mine.filter((d) => d.verdict === verdict);
  const quoted = (d) => `${d.log}, "${cut(d.question, 200)}"${d.how ? `: ${d.how.replace(/[.\s]+$/, "")}` : ""}`;
  const said = [
    `${by.done.length} of the ${all} logs in this build of ${w.ref} ${by.done.length === 1 ? "is" : "are"} built and merged.`,
    by.left.length && `Built and reviewed, with a part left for a person: ${leftWords(w, st, by.left)}`,
    by.aside.length && `Set aside: ${by.aside.map((ref) => `${ref} (${ofBuild(st, w, "aside", ref).at(-1).why.replace(/\.$/, "")})`).join("; ")}.`,
    by.behind.length && `${isAre(by.behind, "was", "were")} not built, because ${by.behind.length === 1 ? "it waits" : "they wait"} for one of these.`,
    by.kept.length && `Held back: ${by.kept.join(", ")}.`,
    by.out.length && `Taken out: ${by.out.join(", ")}.`,
    some("assumed").length && `Nobody answered, so built as the builder recommends: ${some("assumed").map(quoted).join("; ")}.`,
    some("left-out").length && `Left out until somebody answers: ${some("left-out").map(quoted).join("; ")}.`,
    some("out").length && `Finds left for a person: ${some("out").map((d) => d.number).join(", ")}.`,
    why === "waited" ? `Nothing has changed for ${TIMES.limit / 3_600_000} hours, so I stop here. ${waitsFor(w, st, by).join(" ")} Start me again after that.` : "Nobody has checked the whole against the done statement yet.",
    why === "built" && `I stop here, and read nothing until somebody starts me again. ${by.aside.length ? "To have one of these built again, start me and write in this conversation what should be done differently." : "Start me again once something of this is taken up."}`,
  ].filter(Boolean).join(" ");
  return cut(cleanLine(said), LIMITS.post - WHERE.length - 1);
}
export const endId = (w, st, why) => idOf(w, "end", why, digest([sorted(w, st), why === "waited" ? lastChange(w, st) : 0]).slice(0, 8));
export const closingPost = (w, st, why) => note(closing(w, st, why));
