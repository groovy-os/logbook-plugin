// What a project's driver does next, as functions without disk, network or clock.
// Everything that facts can settle is settled here: the order, whose turn a log is,
// when it has failed too often, what can be undone, what is told and how often. An
// agent judges what is left (a find, a question, a stuck log, a person's post), and
// `judged` turns its answer into the few things a driver may do.
//
// project-driver.mjs reads Logbook, asks here, and carries it out. The driver's own
// record is one spec on the project (stateText, readState): what Logbook holds
// itself is read from Logbook each time and never kept a second time. How each review
// ended it holds nowhere for good, so that is noted there ("Reviews", below).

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
export const LIMITS = Object.freeze({ rounds: 3, backs: 3, told: 3, shown: 10, reviews: 20, behind: 20, parts: 5, filed: 20, tries: 3, delays: 8, reason: 300, why: 500, post: 2000, title: 200, brief: 20_000, line: 500, rows: 60, before: 30 });

const list = (v) => (Array.isArray(v) ? v : []);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const ms = (iso) => Date.parse(iso ?? "") || 0;
const iso = (time) => new Date(time).toISOString();
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** Text that is part of a longer sentence. */
const bare = (text) => text.replace(/\.$/, "");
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
  "held quiet": "stuck", "held review_failed": "stuck", "held blocked": "blocked", "held teammate": "itself", "held session_may_exist": "itself", "held driver": "kept",
  "held no_consent": "person", "held no_harness": "person", "held plugin_missing": "person", "held not_github": "person", "held branch_not_pushed": "person",
  "held cannot_start_here": "person", "held longest_run": "person", "held locked": "person", "held readiness": "person", "held sent_back": "person",
  "held log_done": "person", "held log_archived": "out",
});
/** Why a finished place in the queue won't be merged (`wont_build`), in the same words. */
export const WONT = Object.freeze({ not_ready: "stuck", reopened: "stuck", pull_request_closed: "stuck", failed: "stuck", taken_out: "out" });

/**
 * What a log's run says is its last builder's until the next one reports: starting
 * one changes nothing there. So whatever was said before the log was last started
 * says nothing about whoever has it now. When that was, Logbook tells no agent in so
 * many words; what it does tell is when a builder came (`came`), when an agent sent
 * the log back (`sent`), and when somebody opened a round (`opened`). One that came
 * and hasn't said yet how it stands may only just have begun, too (`fresh`): that
 * holds until it has been silent for a while, or has ended its session.
 */
export const unheard = ({ spoke, came, sent, opened, fresh }) => spoke < Math.max(came, sent, opened) || fresh;
/**
 * What was said in such a run at `at` is of the builder before. For as long as the new one
 * is at work, or an hour from its start (`run.unheard`), it can still come to that, and
 * nothing is decided or told about it; after that nobody is coming.
 */
const notYet = (run, at, now) => Boolean(run?.unheard) && ms(at) <= run.unheard && (run.working || now - run.unheard < TIMES.atWork);
/**
 * Its last review left it to a person: it asked for changes and opened no round. Logbook
 * calls such a run ready for review, and the log running for as long as anybody who leads
 * it is there: the driver, too.
 */
const leftByReview = (st, l, run) => {
  const last = reviewsOf(st, l.ref).at(-1);
  return run?.state === "ready_for_review" && Boolean(last?.recorded) && last.said === "changes" && last.round === run.round;
};
/**
 * Its builder has stopped for a person, and nobody is at work on it: Logbook calls it running
 * for another hour, but nobody runs it. One that marked the log stuck has stopped as well;
 * after its last review that mark can be the driver's own, from before.
 */
const stopped = (st, l, run) => Boolean(run?.close) && l.queue !== "claimed" && !run.plan && (run.packaged || !run.open.length)
  && (run.state === "waiting_on_person" ? !run.working || l.status === "stuck" : leftByReview(st, l, run) && !run.working);
/**
 * Built and reviewed, and what is left is a person's: its builder packed it up in this
 * round and still waits for one, or the round's last review said READY and no stage
 * failed. A review from before its newest builder came says nothing of what that one built.
 */
const isLeft = (st, l, run) => {
  const last = reviewsOf(st, l.ref).at(-1);
  return stopped(st, l, run) && (run.packaged || (last?.said === "ready" && !(run.came > ms(last.at)) && !run.failed));
};
/** Its last review said READY, but only in a sentence, as an older plugin tells it: Logbook holds the log for one before it, which was recorded. */
const readyInWords = (st, l, run) => {
  const last = reviewsOf(st, l.ref).at(-1);
  return l.queue === "held" && run?.state === "ready_for_review" && last?.said === "ready" && !(run.came > ms(last.at));
};
const placeOf = (l) => PLACES[l.queue === "held" ? `held ${l.reason?.code ?? null}` : (l.queue ?? "none")] ?? "person";

/**
 * { is, code, message } for one log of the build; `is` is a word of PLACES, "done",
 * "aside", or "left" (built and reviewed, and a person has a part of it to do). What
 * its run says, once that was read, goes before its place in the queue.
 */
export function standing(w, st, l) {
  if (l.status === "done") return { is: "done" };
  const run = w.runs[l.ref];
  const at = { code: l.reason?.code ?? null, message: cleanLine(l.reason?.message) };
  let is = placeOf(l);
  const wont = list(w.build.wont_build).find((x) => x.ref === l.ref);
  if (wont && is !== "running" && is !== "queued") [is, at.code, at.message] = [WONT[wont.code] ?? "person", wont.code, cleanLine(wont.message)];
  // held for a teammate who isn't at work on it (any more): Logbook never lets go of that by itself, and still says that they are
  if (at.code === "teammate" && run?.close && !run.working) [is, at.message] = ["person", WAYS.anyway[1]];
  if (["running", "stuck"].includes(is) && stopped(st, l, run)) [is, at.code, at.message] = ["stuck", "gave_up", run.words || (leftByReview(st, l, run) ? "its last review asked for changes again" : "its builder stopped, and waits for a person")];
  const held = heldBy(st, w, l);
  if (held && (is === "stuck" || (is === "running" && !run))) is = held.kind;
  else if (is === "stuck" && (isLeft(st, l, run) || readyInWords(st, l, run))) is = "left";
  return { is, ...at };
}

const ofBuild = (st, w, kind, ref) => st.decisions.filter((d) => d.build === w.build.id && d.kind === kind && d.log === ref);
/** The decision that set this log aside, or left it to a person, while it holds: until somebody takes the log up again. */
const heldBy = (st, w, l) => st.decisions.findLast((d) => d.build === w.build.id && ["aside", "left"].includes(d.kind) && d.log === l.ref && !d.lifted && !(d.marked && l.status !== "stuck")) ?? null;
/** What set it aside, in whichever build, and still stands. */
const setAside = (st, ref) => st.decisions.filter((d) => d.kind === "aside" && d.log === ref && d.done && !d.lifted);
const isBuilt = (l) => l.status === "done" || l.queue === "done";
/** Keeps which logs were read since they were built: true when that changed. */
export function readAsBuilt(st, l) {
  if (st.checked.includes(l.ref) === isBuilt(l)) return false;
  st.checked = isBuilt(l) ? [...st.checked, l.ref] : st.checked.filter((x) => x !== l.ref);
  return true;
}
/** What has changed since in what the record says: true when anything had to be put right. Asked before anything new is heard. */
export function broughtUp(w, st, at) {
  const knew = knownUntil(st);
  let changed = false;
  for (const l of w.build.logs) {
    const { is, code } = standing(w, st, l);
    // somebody has taken it up again: it stands otherwise, or a builder has come since and is gone already. How it stands in a stopped build says nothing, but for a merge
    const other = (kind) => (w.build.state === "stopped" ? is === "done" : is !== kind);
    for (const d of st.decisions.filter((x) => ["aside", "left"].includes(x.kind) && x.done && !x.lifted && x.build === w.build.id && x.log === l.ref && (other(x.kind) || w.runs[l.ref]?.came > ms(x.at)))) changed = takenUp(w, st, d, at);
    // what a person had to do is done; a log that is with a teammate may be a person's again once it was read
    for (const d of ofBuild(st, w, "need", l.ref).filter((x) => !x.over && !/^(plan|open)-/.test(x.what) && is !== "itself" && !(is === "person" && x.what === (code ?? l.queue ?? "none")))) [d.over, changed] = [true, true];
    const since = st.built[l.ref];
    // what a new build makes of a log that was built before is newBuild's to say
    if (isBuilt(l) === Boolean(since) || st.build !== w.build.id) continue;
    changed = true;
    if (!since) {
      st.built[l.ref] = at;
      continue;
    }
    // it was built at an earlier look, and somebody has it built again: what was read of its run before is over
    delete st.built[l.ref];
    if (l.ref in st.unsure) continue;
    // an agent's send back opens a round of its own, or goes on with the one a review opened
    if (sendBacks(w, l.ref, ms(since)).length) delete w.runs[l.ref];
    else handedOn(w, st, l, ms(at), knew);
  }
  return changed;
}

/** When an agent last gave this log back to the queue, by what Logbook lists. */
export const lastBack = (w, ref) => Math.max(0, ...list(w.build.actions).filter((a) => a.action === "send_back" && a.ref === ref).map((a) => ms(a.at)));
const heldOrBack = (w, ref, after = 0) => list(w.build.actions).filter((a) => a.ref === ref && ["hold", "send_back"].includes(a.action) && ms(a.at) > after).sort((a, b) => ms(a.at) - ms(b.at));
/** The send backs among them, since `after`. Letting go of a driver's hold is listed as one, and is none: it is the one that comes next after that hold. */
const sendBacks = (w, ref, after) => heldOrBack(w, ref, after).filter((a, i, all) => a.action === "send_back" && all[i - 1]?.action !== "hold");

/**
 * Somebody goes on with a log that was set aside, or left to a person: from when its
 * new builder came, or an agent sent it back, or from now while nobody can have it yet.
 * Where none of that is known, from when it was decided.
 */
export function takenUp(w, st, d, at) {
  const { came } = w.runs[d.log] ?? {};
  const l = w.build.logs.find((x) => x.ref === d.log);
  d.lifted = at;
  delete st.refused[d.log];
  const since = ms(d.at);
  roundFrom(st, d.log, came > since ? came - 1 : lastBack(w, d.log) > since ? lastBack(w, d.log) : ["waiting", "claimed"].includes(l?.queue) ? ms(at) : since);
  return true;
}

/** Up to when the record knows what became of the build it is about. Asked before anything new is heard. */
export const knownUntil = (st) => Math.max(0, ms(st.read.at), ms(st.driver.over?.at), ...st.decisions.map((d) => ms(d.at)));

/**
 * Go was pressed, for the first time or again: what failed before is tried anew, but
 * for a log that this build doesn't start, because its last review asked for changes. One
 * that it took as built was turned down since, or it would be held as well.
 *
 * Logbook doesn't tell when a build began, and a driver can come long after that. But
 * a stop takes every log from its builder, and a build gives each to a new one. So a
 * log that nobody can have had yet begins now; for any other it is looked up when its
 * newest builder came (roundInBuild), and until then, and where nobody came since
 * `knew`, nothing that was told so far counts.
 */
export function newBuild(w, st, now, knew) {
  const { unsure } = st;
  st.unsure = {};
  for (const l of w.build.logs.filter((x) => x.status !== "done")) {
    const last = reviewsOf(st, l.ref).at(-1);
    const [held, refused] = [l.reason?.code === "review_failed", l.queue === "done" && last?.recorded && last.said === "changes" ? ms(last.at) : null];
    if (!held && refused === null) handedOn(w, st, l, now, knew);
    else {
      // what failed counts on, but from its newest builder where one came that no driver has looked up yet. One that this
      // build took as built was turned down since, before anybody looked: that review counts, and none before it
      if (refused > knew) triedAnew(st, l.ref, refused - 1);
      delete w.runs[l.ref];
      st.unsure[l.ref] = unsure[l.ref] ?? knew;
    }
  }
  [st.built, st.checked] = [{}, []];
  st.build = w.build.id;
}
/** A log goes to a new builder, by somebody's hand or by a new build. Whether that builder is there already is looked up where it can be. */
function handedOn(w, st, l, now, knew) {
  delete w.runs[l.ref];
  triedAnew(st, l.ref, Math.max(now, ms(st.read.at)));
  if (["running", "review", "stuck"].includes(placeOf(l))) st.unsure[l.ref] = knew;
}
function triedAnew(st, ref, at) {
  delete st.refused[ref];
  for (const d of setAside(st, ref)) d.lifted = iso(at);
  st.began[ref] = iso(at);
}
/** The round of a log that its new builder may have had before the driver heard of it: `came`, when the newest of its builders did. True when that is found out by now; a log that is being started waits for whoever comes: until then the newest is the one before. */
export function roundInBuild(st, l, came) {
  if (!(l.ref in st.unsure) || l.queue === "claimed" || (came <= st.unsure[l.ref] && placeOf(l) === "running")) return false;
  if (came > st.unsure[l.ref]) triedAnew(st, l.ref, came - 1);
  return delete st.unsure[l.ref];
}

/** The same for a log that was seen as built (`built`: since when) and is built once more by now, without anybody having looked in between: one of its owner's builders came after that. An agent who sent it back did not begin a new count. */
export function builtAgain(w, st, l, came, at) {
  if (!(l.ref in st.built) || came <= ms(st.built[l.ref])) return false;
  if (!sendBacks(w, l.ref, ms(st.built[l.ref])).length) triedAnew(st, l.ref, came - 1);
  st.built[l.ref] = at;
  return true;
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
    // it was marked stuck before it was started again: whether its new builder is at work, or has marked it itself, only its run says
    if (l.status === "stuck" && ["running", "review"].includes(is) && st.decisions.some((d) => list(d.marked).includes(l.ref))) return "close";
    if (l.ref in st.unsure) return "close";
    if (["stuck", "aside", "left"].includes(is) || l.waiting_on_person || code === "teammate") return "close";
    if (st.checked.includes(l.ref) && !isBuilt(l)) return "light";
    if (!["running", "review"].includes(is)) return null;
    if (reviewsOf(st, l.ref).some((r) => r.said === null) || run?.state === "waiting_on_person" || leftByReview(st, l, run)) return "close";
    return is === "running" ? "light" : st.checked.includes(l.ref) ? null : "light";
  };
  // at once when it was built since: whether somebody has it built again is told only by its not being built any more
  const fresh = (l, close) => (st.checked.includes(l.ref) || !isBuilt(l)) && now - w.runs[l.ref]?.read < TIMES.reread && (w.runs[l.ref].close || !close);
  return w.build.logs.map((l) => ({ l, how: how(l) })).filter((x) => x.how && !fresh(x.l, x.how === "close")).map((x) => ({ ref: x.l.ref, how: x.how }));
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
// Reviews: the one place that reads them
//
// Logbook tells of each review in a line of its own, in the project's conversation.
// `reviewIn` makes one fact of such a post, `takeIn` keeps it once, and `readReviews`
// adds how it ended where only a step on the log's run says so. Every rule asks
// `reviewsOf`, and nothing else reads a line, a step or the record's list.

/** A verdict that was recorded as one: it ends the line, after a name that anybody can choose. */
const RECORDED = /^LOG-\d+ was reviewed by .+, round (\d+): (changes requested|passed)\.$/;
/** A step said that a review took place. How it ended isn't in the line. */
const REPORTED = /^LOG-\d+ was reviewed, round (\d+)\. /;
/** That step, as logbook:review and logbook:loop word it. Its verdict stands in front: what comes after "First:" is a finding, which can quote anything. */
const STEP = /^Review round (\d+) of PR #\d+: (CHANGES REQUESTED|READY FOR HUMAN REVIEW), \d+ blocking findings?\b/;
/** And the step after a review that asked for changes, as logbook:loop words it: it can still be there when the review's own isn't. */
const FIXED = /^Fix round (\d+) pushed to PR #\d+\b/;
/** How far a step and Logbook's line about it can lie apart: the line is written as soon as the step is stored, but an agent can say itself when its step was. */
const SAME = 10 * MINUTE;

/**
 * The review that a post tells of, or null: { id, at, round, said, recorded }, `id` the
 * post's. `said`: "ready", "changes", null while its words haven't been read, and
 * "unknown" where they aren't there any more, or are in no form that is known here. It
 * is never taken for READY then.
 */
export function reviewIn(p) {
  if (p.by !== "logbook" || p.milestone !== "reviewed" || !refOf(p.log)) return null;
  const text = cleanLine(p.text);
  const [, round, verdict] = RECORDED.exec(text) ?? REPORTED.exec(text) ?? [];
  return { id: p.id, at: p.at, round: Number(round) || null, said: verdict ? (verdict === "passed" ? "ready" : "changes") : null, ...(verdict && { recorded: true }) };
}
/** What a step of kind "review" says: { round, said }, or null when it isn't in the skills' words. */
export function stepSays(text) {
  const [, round, verdict] = STEP.exec(cleanLine(text)) ?? [];
  return round ? { round: Number(round), said: verdict === "CHANGES REQUESTED" ? "changes" : "ready" } : null;
}
/**
 * The words of the reviews whose words weren't known yet, from the steps of the log's
 * run, as { kind, at, text }. Each step is of one review, the nearest of its round: the
 * same number comes again when a log is built again. A fix is of the last one before it.
 */
export function readReviews(st, ref, steps) {
  const all = list(st.reviews[ref]);
  const far = (s, r) => Math.abs(ms(s.at) - ms(r.at));
  for (const s of steps.filter((x) => x.kind === "review")) {
    const { round, said } = stepSays(s.text) ?? {};
    const [of] = all.filter((r) => said && !r.recorded && far(s, r) <= SAME && round === (r.round ?? round)).sort((a, b) => far(s, a) - far(s, b));
    if (of?.said === null) of.said = said;
  }
  for (const s of steps.filter((x) => x.kind === "note")) {
    const round = Number(FIXED.exec(cleanLine(s.text))?.[1]);
    const of = all.findLast((r) => r.round === round && ms(r.at) <= ms(s.at));
    if (of && !["ready", "changes"].includes(of.said)) of.said = "changes";
  }
  for (const r of all) r.said ??= "unknown";
}

/** A log's round begins at `at`: what was told of it up to then counts no more. It never goes back. True when that is news. */
export function roundFrom(st, ref, at) {
  if (at <= ms(st.began[ref])) return false;
  st.began[ref] = iso(at);
  return true;
}
/**
 * What every rule asks: the reviews of this log since its round began, the oldest
 * first. A round that a review opened itself goes on from the one before, and so does
 * the driver's own send back of a log that isn't built. One begins when a person has it
 * built again, by a button or by what they wrote, when a new build does, and whenever
 * somebody takes up a log that was built, set aside or left to a person.
 */
export function reviewsOf(st, ref) {
  const all = list(st.reviews[ref]).filter((r) => ms(r.at) > ms(st.began[ref]));
  // a verdict that was changed is told again, for the same round: the later one is the review's
  return all.filter((r, i) => !(r.recorded && all.slice(i + 1).some((x) => x.recorded && x.round === r.round)));
}
/** The one count of failed rounds there is: how many of these asked for changes, however they were reported. What wasn't read isn't guessed at. */
export const failedReviews = (st, ref) => reviewsOf(st, ref).filter((r) => r.said === "changes").length;

/** Why no agent may try a log once more, in words for people, or null: its reviews, or Logbook won't take it back. */
export function failedOut(w, st, ref) {
  const n = failedReviews(st, ref);
  if (n >= LIMITS.rounds) return `its reviews asked for changes ${n} times`;
  return st.refused[ref] ?? (sentBack(st, w, ref) >= LIMITS.backs ? `agents sent it back ${LIMITS.backs} times in this build, as often as Logbook lets them` : null);
}
/**
 * How often agents have sent it back in this build; Logbook takes three. It shows only the
 * last ten things done to the whole queue, so the driver's own are counted from its record
 * too, and one that may have let go of a hold that isn't shown any more isn't counted:
 * where that is one too few, Logbook refuses the next, and says so.
 */
function sentBack(st, w, ref) {
  const unsure = w.build.actions?.length >= LIMITS.shown && heldOrBack(w, ref)[0]?.action === "send_back" ? 1 : 0;
  return Math.max(st.decisions.filter((d) => d.build === w.build.id && list(d.sent).includes(ref)).length, sendBacks(w, ref).length - unsure);
}

// ---------------------------------------------------------------------------
// What people can do

/**
 * What a post asks of people, each with the button or the call it means: the only
 * sentences that name one. A post is read for as long as the conversation is, so each
 * holds then, too: when the driver has ended, the log is being built again, its
 * question is answered, or it is merged. project-endings.test.mjs holds each to what a
 * real Logbook answered in every state in which it is said or can be read.
 */
export const WAYS = Object.freeze({
  write: ["the driver, within the hour", "To have it built again, write in this conversation what should be done differently."],
  person: ["resume or queue again, within the hour", "No agent may send it back any more. A person can have it built again in the Autopilot queue: there it can be resumed or added once more, at the latest an hour after its builder stopped."],
  resumeToo: ["resume", "If it doesn't go on by itself after that, resume it in the Autopilot queue."],
  anyway: ["start anyway", "Logbook held it for a teammate, and nobody was at work on it any more. As long as it is held, \"Start it anyway\" in the Autopilot queue has it built."],
  held: ["resume", "To let a log go on that is held back, resume it in the Autopilot queue, or write in this conversation that it can."],
  approve: ["approve", "nothing is built before that is approved"],
  answer: ["answer", "As long as it is open, it can be answered in the log's own run."],
});
/** Who can start a driver of this build, and how: anybody else's ends at once. */
export const again = (w) => `${w.build.owner} starts me again with /logbook:project ${w.ref}.`;
/** Whether only a person can have a log built again: Logbook takes no send back of it by an agent any more. */
const personsNow = (w, st, ref) => Boolean(st.refused[ref]) || sentBack(st, w, ref) >= LIMITS.backs;
/** How a log that no agent goes on with is taken up again. */
export const wayOn = (w, st, ref) => (personsNow(w, st, ref) ? WAYS.person[1] : `${WAYS.write[1]} If I have ended by then, ${again(w)}`);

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
/** What a person wrote in a log's own run, once it is put before an agent as a post of theirs is. */
const postOf = (ref, x) => `post-${ref}-${ms(x.at)}${x.seq ? `-${x.seq}` : ""}`; // two people can write in the same moment
const has = (st, id) => st.decisions.some((d) => d.id === id);
/** A find is judged once; again only when people changed what "done" means, and it was left out before. */
const findId = (w, st, f) => {
  const first = `find-${f.number}`;
  const was = st.decisions.findLast((d) => d.kind === "find" && d.number === f.number);
  return !was || was.verdict !== "out" || was.statement === digest(w.done_statement).slice(0, 8) ? first : `${first}-${digest(w.done_statement).slice(0, 8)}`;
};

/** When something last changed that the driver didn't do itself, as Logbook tells it; a start by a person and the decisions count too, one driver taking over from another doesn't. */
const lastChange = (w, st) => Math.max(ms(w.build.stands?.since), ms(st.read.at), ms(st.driver.from), ...st.decisions.filter((d) => d.build === w.build.id && !["need", "still", "end", "left", "asked", "unread"].includes(d.kind)).map((d) => ms(d.at)));

// Questions
//
// Whoever builds the log decides: a builder asks, goes on by its own rule, and says in
// its pull request what it built. The driver decides one only where no builder is there
// any more, for the next one. A person's answer goes before either, whenever it comes.

/** Questions seen open on a log's run, kept with what became of them: true when one is new. */
export function takeQuestions(st, ref, run) {
  // one that an earlier run left open stands in the log's conversation still: it is told by when it was asked
  const same = (d, q) => d.kind === "question" && d.log === ref && d.question.id === q.id && Math.abs(ms(d.question.asked_at) - ms(q.asked_at)) < MINUTE;
  const fresh = run.open.filter((q) => !has(st, questionId(ref, run.id, q.id)) && !st.decisions.some((d) => same(d, q)));
  for (const { id, question, asked_at, ...q } of fresh) st.decisions.push(undecided({ id: questionId(ref, run.id, id), log: ref, run: run.id, title: run.title, question: { id, question, asked_at, ...(q.recommended && { recommended: q.recommended }) } }));
  return fresh.length > 0;
}
/** A question that is anybody's yet. */
export const undecided = ({ id, log, run, title, question }) => ({ id, kind: "question", log, run, title, at: question.asked_at, question });
const asks = (d) => `${d.log} asked: "${cut(cleanLine(d.question.question), LIMITS.line)}"`;

/** The questions of this build that a person can have answered since they were last looked at: every look asks, until the log is merged. */
export const unanswered = (w, st) => st.decisions.filter((d) => d.kind === "question" && !d.answer && !d.over && w.build.logs.some((l) => l.ref === d.log));
/** Whether something in a log's conversation is about the question that has this id there. */
const isOf = (e, kind, id) => e.kind === kind && e.body?.question?.id === id;
/**
 * What the log's conversation says about one question. That holds every run the log has
 * had, and an agent's own id for a question is its own only within one: what came before
 * it was asked is of another, and so is all from where the same id is asked once more.
 */
function since(d, events) {
  const asked = ms(d.question.asked_at);
  const all = list(events).filter((e) => ms(e.at) > asked);
  const again = all.findIndex((e) => isOf(e, "question", d.question.id) && ms(e.at) > asked + MINUTE); // its own stands there a moment after `asked_at`
  return again < 0 ? all : all.slice(0, again);
}
/**
 * What the log's conversation says of a question by now, as { run_id, events }: true when
 * that is news. A button pressed is its answer. What else people wrote there since may be
 * one, and is kept as their words; when the question was settled by then, it is put before
 * an agent as well, as any post of theirs is. In another run nobody can answer it any more.
 */
export function heardOf(st, d, said) {
  if (!said?.run_id || d.answer || d.over) return false;
  const events = since(d, said.events);
  const e = events.findLast((x) => isOf(x, "answer", d.question.id));
  if (e) return answered(d, { by: cleanLine(e.from?.name) || "Somebody", at: e.at, how: cut([e.body.text, e.body.note].map(cleanLine).filter(Boolean).join(". "), LIMITS.line) }, st.build);
  if (said.run_id !== d.run) return (d.over = true);
  const after = events.filter((x) => x.kind !== "answer" && ms(x.at) > ms(d.at)); // a button is of its own question
  const wrote = peopleIn(after).at(-1);
  if (!wrote || wrote.at === d.wrote?.at) return false;
  // what was there before has been read, by its builder or by whoever judged it; what stands beside a button, as why a log is sent back, reaches its next builder by itself
  const news = peopleIn(after.filter((x) => x.kind === "message")).filter((x) => !d.wrote || ms(x.at) > ms(d.wrote.at));
  if (d.verdict) for (const x of news) if (!has(st, postOf(d.log, x))) st.decisions.push({ id: postOf(d.log, x), kind: "post", from: x.from, at: x.at, text: x.text, on: d.log, in_run: true });
  d.wrote = { by: wrote.from, at: wrote.at, how: cut(cleanLine(wrote.text), LIMITS.line) };
  return true;
}
/** A person's answer goes before whatever was settled without one. `late`: it was settled by then, and whether it is built like that nobody has checked. */
export function answered(d, answer, build) {
  Object.assign(d, { build, answer: { ...answer, ...(d.verdict && { late: true }) } });
  if (!d.verdict) Object.assign(d, { verdict: "answered", done: true });
  return true;
}

/** A plan of the log's run, by its version, which begins at 1 again in the next run. */
const planOf = (run) => `plan-${digest(run?.id ?? "").slice(0, 6)}-${run?.plan}`;

/**
 * Whether what a decision says is so, asked once more just before anything of it is
 * done or posted: somebody may have been faster, and whoever carries it out may not be
 * who decided it. What a decision did itself doesn't speak against it.
 */
export function stillSo(w, st, d) {
  const l = w.build.logs.find((x) => x.ref === d.log);
  const run = w.runs[d.log];
  const at = l && standing(w, st, l);
  const sent = () => list(w.build.actions).some((a) => a.action === "send_back" && a.ref === d.log && list(d.acts).some((x) => x.do === "queue" && x.reason === a.reason));
  // its builder stopped by then, and what says so now is only that the run, or all who are on it, can't be read
  const unknown = Boolean(run?.unread || run?.hidden) && at?.is === "running" && !run.there;
  const so = {
    aside: () => unknown || ["stuck", "aside"].includes(at?.is),
    left: () => unknown || at?.is === "left",
    stuck: () => unknown || ["stuck", "aside", "left"].includes(at?.is) || sent(),
    need: () => (d.what.startsWith("open-") ? Boolean(l?.waiting_on_person) : d.what.startsWith("plan-") ? Boolean(l?.waiting_on_person) && (unknown || planOf(run) === d.what) : at?.is === "person" && (at.code ?? l.queue ?? "none") === d.what),
    asked: () => Boolean(run?.open.some((q) => questionId(d.log, run.id, q.id) === d.about && !(ms(q.asked_at) <= run.unheard))),
    // once the log has another run, its builder's question by that id is another one
    question: () => (d.verdict === "answered" || !d.answer) && (d.verdict === "builder" || (at?.is !== "done" && !run?.working && [d.run, "none"].includes(run?.id))),
    settle: () => run?.id === d.run && !run.working,
    still: () => d.why === waitsFor(w, st, sorted(w, st)).join("; "),
  }[d.kind];
  return !so || so();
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
  const end = { do: "end", why: over, tell: ["finished", "paused"].includes(over) };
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
    if (reply) return make(w, now, { id: `reply-${reply.id}`, kind: "reply", from: reply.from, text: reply.text, verdict: "told", why: "Logbook doesn't say whether a person wrote it", acts: [note(`To ${reply.from}: your reply to one of my posts reached me without a word on whether a person wrote it, so I did nothing about it.`)] });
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
    if (run.id !== "none" && (run.id !== d.run || !run.open.some((q) => q.id === d.question.id))) return { do: "forget", d }; // taken back
    if (!closed && notYet(run, d.question.asked_at, now)) continue; // whoever has just begun reads the brief as it is, and has said nothing yet
    const { is } = closed ? {} : standing(w, st, l);
    const told = has(st, `asked-${d.id}`);
    // whoever built it has decided, and what is left for a person is told in its own words
    if (closed || ["review", "left"].includes(is)) return make(w, now, { ...d, verdict: "builder", why: "Its builder decided, by its own rule.", ...(run.summary && { how: cut(run.summary, LIMITS.reason) }), acts: told || d.wrote || is !== "review" ? [] : [status(`${asks(d)} Nobody had answered when it was built. Its pull request says what its builder made of that. ${WAYS.answer[1]}`, d.log)] });
    if (run.working) {
      if (told || d.wrote) continue;
      const goes = run.unread ? "Its builder decides by its own rule, and the log's pull request says how." : run.state === "waiting_on_person" ? "Its builder had stopped for that." : "Its builder went on by its own rule: what can be changed later is built as it recommends, and the rest is left out. The log's pull request says which.";
      return make(w, now, { id: `asked-${d.id}`, kind: "asked", log: d.log, about: d.id, verdict: "told", why: "whoever builds it decides", acts: [status(`${asks(d)} Nobody had answered after a quarter of an hour. ${goes} ${WAYS.answer[1]}`, d.log)] });
    }
    const said = run.people.filter((x) => ms(x.at) > ms(d.at));
    return { do: "judge", item: { ...d, about: aboutOf(d.id, said), question: { ...run.open.find((q) => q.id === d.question.id), ...d.question }, said } };
  }
  if (over) return end;
  for (const l of logs.filter((x) => x.waiting_on_person)) {
    // settled, and its builder is gone without finishing: the open question is what keeps the log from anybody
    const run = w.runs[l.ref];
    const id = idOf(w, "settle", l.ref, digest([run.id, ...run.open.map((q) => q.id)]).slice(0, 8));
    if (!run.open.length || run.working || run.packaged || run.open.some((q) => notYet(run, q.asked_at, now)) || has(st, id) || st.decisions.some((d) => d.kind === "question" && d.log === l.ref && !d.verdict)) continue;
    if (lookAgain(l.ref)) return lookAgain(l.ref);
    return make(w, now, { id, kind: "settle", log: l.ref, run: run.id, verdict: "settled", why: "its builder is gone", acts: [{ do: "withdraw", log: l.ref, questions: run.open.map((q) => q.id) }] });
  }

  // 5. logs that nobody works on
  const sending = (ref) => begun.some((d) => d.log === ref || d.acts.some((a) => a.do === "queue" && a.log === ref));
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    if (!["stuck", "aside", "left"].includes(is) || sending(l.ref)) continue;
    const run = w.runs[l.ref];
    const held = heldBy(st, w, l);
    const n = ofBuild(st, w, "stuck", l.ref).length + 1;
    const id = idOf(w, "stuck", l.ref, n);
    const last = ofBuild(st, w, "stuck", l.ref).at(-1);
    const item = { kind: "stuck", log: l.ref, title: run.title, code, message, run, unread: reviewsOf(st, l.ref).filter((r) => r.said === "unknown").length, before: ofBuild(st, w, "stuck", l.ref) };
    // an agent's own reason goes before what the script would say
    const agents = last?.verdict === "aside" && !(run.came > ms(last.at)) && !(ms(ofBuild(st, w, "aside", l.ref).at(-1)?.at) >= ms(last.at)) ? last.why : null;
    // whoever stopped still has its place: a new builder that hasn't come yet would look the same, so it is looked at twice
    if (["running", "claimed"].includes(l.queue) && !held && !agents && run.read - run.since < TIMES.look && w.asked !== id && !st.tried[id]) {
      if (lookAgain(l.ref)) return lookAgain(l.ref);
      continue;
    }
    if (is === "left" && !held) return lookAgain(l.ref) ?? leave(w, st, now, l, run);
    if (is !== "stuck") {
      // people wrote in its own run after that: it may be what it waited for. What was taken for a post of theirs is judged as one
      const said = run.people.filter((x) => ms(x.at) > ms(held.at) && !has(st, postOf(l.ref, x)));
      if (said.length <= (ofBuild(st, w, "stuck", l.ref).findLast((d) => d.held === held.id)?.heard ?? 0) || personsNow(w, st, l.ref)) continue;
      return { do: "judge", item: { ...item, id, about: aboutOf(id, said), held: held.id, was: held, heard: said.length, said } };
    }
    if (code === "quiet" && w.watched < TIMES.awake && w.asked !== id) continue;
    if (run.working && code !== "gave_up") continue; // Logbook would refuse; it is looked at again
    if (l.waiting_on_person && code !== "gave_up") continue;
    if (lookAgain(l.ref)) return lookAgain(l.ref);
    const why = agents ?? failedOut(w, st, l.ref);
    if (why) return aside(w, st, now, l, why, agents ? "" : run.words);
    const settled = st.decisions.findLast((d) => d.build === w.build.id && d.log === l.ref && (d.kind === "settle" || (d.kind === "question" && ["assumed", "left-out"].includes(d.verdict))));
    if (settled && !(ms(last?.at) > ms(settled.at))) return make(w, now, { id, kind: "stuck", log: l.ref, verdict: "again", why: "its question is settled", acts: [{ do: "queue", action: "send_back", log: l.ref, reason: "Its question is settled; the log's brief says how. Go on from what is there." }] });
    return { do: "judge", item: { ...item, id, about: aboutOf(id, run.people) } };
  }

  // 6. what only a person can do, told once each time it comes to that
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    const told = (what) => ofBuild(st, w, "need", l.ref).filter((d) => d.what === what);
    const tell = (what, why, text) => make(w, now, { id: idOf(w, "need", l.ref, what, told(what).length + 1), kind: "need", what, log: l.ref, verdict: "told", why, acts: [note(`${l.ref} needed a person. ${text}`, l.ref)] });
    const place = code ?? l.queue ?? "none";
    if (is === "person" && !told(place).some((d) => !d.over) && told(place).length < LIMITS.told) return tell(place, message || `it is ${l.queue}`, code === "teammate" ? message : `${message ? `Logbook's words: "${message}"` : `Logbook had it as ${l.queue}${code ? ` (${code})` : ""}.`}${/\b(resume|start it anyway)\b/i.test(message) ? "" : ` ${WAYS.resumeToo[1]}`}`);
    const run = w.runs[l.ref];
    const plan = l.waiting_on_person && !notYet(run, run?.written, now) && run?.plan;
    if (plan && !told(planOf(run)).length) return tell(planOf(run), "its plan waits for approval", `Its builder wrote a plan (version ${plan}), and ${WAYS.approve[1]}.`);
    // settled, and Logbook wouldn't let the driver take it back: it keeps the log until somebody answers
    const kept = l.waiting_on_person && st.decisions.find((d) => d.kind === "question" && d.log === l.ref && d.kept && !d.answer && !d.over && !told(`open-${d.id}`).length);
    if (kept) return tell(`open-${kept.id}`, "its question can't be taken back", `${asks(kept)} Its builder had gone, and Logbook didn't let me take the question back: "${cut(kept.kept, LIMITS.reason)}" Nobody could build the log before it was answered. ${WAYS.answer[1]}`);
    if (run?.unread && !has(st, idOf(w, "unread", l.ref))) return make(w, now, { id: idOf(w, "unread", l.ref), kind: "unread", log: l.ref, verdict: "told", why: run.unread, acts: [status(`Logbook didn't let me read how ${l.ref}'s run stood: "${cut(run.unread, LIMITS.reason)}" I went by the queue and by who was at work on it instead, so a builder that gave up there can have gone unnoticed for an hour.`, l.ref)] });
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
    const why = waits.join("; ");
    const id = idOf(w, "still", digest(why).slice(0, 8));
    if (waits.length && !has(st, id)) return make(w, now, { id, kind: "still", verdict: "told", why, acts: [note(`Nothing of ${w.ref} had moved for half an hour. What it needed then: ${full(why)}`)] });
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

/** What has to happen, and who can do it, when nobody is building: the ends of a sentence that says "needed". */
export function waitsFor(w, st, by) {
  const of = (ref) => w.build.logs.find((l) => l.ref === ref);
  const [plans, asked] = [true, false].map((is) => by.running.filter((ref) => of(ref).waiting_on_person && Boolean(w.runs[ref]?.plan) === is));
  const said = [
    by.review.length && `${by.review.join(", ")} to be merged into the project's branch, which a person does`,
    ...by.left.map((ref) => `the part of ${ref} left for a person: "${ofBuild(st, w, "left", ref).at(-1)?.why}"`),
    by.queued.length && `a Mac for ${by.queued.join(", ")}, with Flight Deck open and room for another agent`,
    ...plans.map((ref) => `the plan of ${ref} to be approved`),
    asked.length && `an answer to ${asked.join(", ")}, in the log's own run`,
    ...by.person.map((ref) => `a person for ${ref}: ${standing(w, st, of(ref)).message || `Logbook had it as ${of(ref).queue}`}`),
    by.itself.length && `somebody else to finish ${by.itself.join(", ")}`,
  ].filter(Boolean);
  const outside = by.blocked.map((ref) => `${list(of(ref).blocked_by).join(", ")} for ${ref}`);
  return (said.length ? said : outside).map((x) => cleanLine(x).replace(/[.;]+$/, ""));
}

/** How a note ends: people can reply to one, and a reply goes to one person, without a word on who wrote it. */
export const WHERE = "While I drive this build I act on posts in this conversation, and never on a reply to one.";
const note = (text, log) => ({ do: "post", kind: "note", text: `${cut(text, LIMITS.post - WHERE.length - 1)} ${WHERE}`, ...(log && { log }) });
const status = (text, log) => ({ do: "post", kind: "status", text, ...(log && { log }) });
const make = (w, now, d) => ({ do: "make", d: { build: w.build.id, at: new Date(now).toISOString(), ...d } });

function aside(w, st, now, l, why, words) {
  const waiting = dependents(w.build.logs, [l.ref]);
  const n = ofBuild(st, w, "aside", l.ref).length + 1;
  const say = `I set ${l.ref} aside: ${full(why)}${words && !why.includes(words) ? ` Its builder's last words: "${cut(words, LIMITS.reason)}"` : ""}${waiting.length ? ` ${waiting.join(", ")} can't be built before it is.` : ""} ${wayOn(w, st, l.ref)}`;
  return make(w, now, { id: idOf(w, "aside", l.ref, n), kind: "aside", log: l.ref, verdict: "aside", why, waiting, acts: [{ do: "status", log: l.ref, to: "stuck" }, note(say, l.ref)] });
}

/** Built and reviewed, and a person has something to do: said in its builder's words. It isn't stuck, and what waits for it waits for its merge as for any other. */
function leave(w, st, now, l, run) {
  const n = ofBuild(st, w, "left", l.ref).length + 1;
  const held = readyInWords(st, l, run) && "Its last review said READY, but only in a sentence, so Logbook held it for an earlier one that had asked for changes: look whether that was fixed.";
  const why = held || run.words || "its builder didn't say which";
  return make(w, now, { id: idOf(w, "left", l.ref, n), kind: "left", log: l.ref, verdict: "left", why, acts: [note(`${l.ref} was built and reviewed, with one part left for a person. ${held || (run.words ? `Its builder's words: "${cut(why, LIMITS.why)}"` : "Its builder didn't say which.")} I never merge: a person does, once that is done. ${wayOn(w, st, l.ref)}`, l.ref)] });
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
    '{"verdict":"follow","why":"…","reply":"…","do":[{"hold":"LOG-4"},{"release":"LOG-4"},{"first":"LOG-4"},{"move":"LOG-4","after":"LOG-2"},{"wait":"LOG-4","for":["LOG-2"]},{"brief":"LOG-4","add":"…"},{"answer":"question-…","how":"…"},{"file":{"title":"…","size":"S","description":"…","done_words":"…"}}]}',
    '{"verdict":"answer","why":"…","reply":"…"}',
    '{"verdict":"nothing","why":"…"}',
  ],
  find: [
    '{"verdict":"in","why":"…","done_words":"words copied from the done statement","log":{"title":"…","size":"S","description":"a full brief","blocked_by":["LOG-2"]}}',
    '{"verdict":"covered","by":"LOG-4","why":"…"}',
    '{"verdict":"out","why":"…"}',
  ],
  question: [
    `{"touches":["${Object.keys(TOUCHES).join('" | "')}"],"why":"…","how":"what is to be left out, when it can't be undone"}`,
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
  release: (r, a, { w, st }) => {
    const log = r.log(a.release, "release");
    if (log && w.build.logs.find((l) => l.ref === log).reason?.code !== "driver" && personsNow(w, st, log)) r.bad(`Logbook takes no send back of ${log} by an agent any more. Say in your reply what a person can do: ${WAYS.person[1]}`);
    return [{ do: "queue", action: "send_back", log }];
  },
  first: (r, a) => [{ do: "queue", action: "move", log: r.waiting(a.first, "first"), after: null }],
  move: (r, a) => [{ do: "queue", action: "move", log: r.waiting(a.move, "move"), after: r.log(a.after, "after") }],
  wait: (r, a, { w }) => blockers(r, w, r.log(a.wait, "wait"), r.logs(a.for, "for")),
  brief: (r, a) => [{ do: "brief", log: r.log(a.brief, "brief"), text: r.text(a.add, "add", LIMITS.brief, { body: true }) }],
  answer(r, a, { w, st, item }) {
    const d = unanswered(w, st).find((x) => x.id === a.answer) ?? r.bad(`"answer" (${cleanLine(String(a.answer ?? "")) || "empty"}) is the id of a question nobody has answered: ${unanswered(w, st).map((x) => x.id).join(", ") || "there is none"}.`);
    const how = r.text(a.how, "how", LIMITS.line);
    if (!d || !how) return [];
    const open = w.build.logs.find((l) => l.ref === d.log).status !== "done";
    return [{ do: "answer", question: d.id, by: item.from, at: item.at, how }, ...(open ? [{ do: "brief", log: d.log, text: `${asks(d)} ${item.from} answered: ${how}` }] : [])];
  },
  file: (r, a) => [{ do: "file", ...r.brief(a.file, "file"), reason: `A person asked for it; the done statement says ${r.shown(a.file?.done_words, "file.done_words")}` }],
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
      return kinds.length === 1 ? ASKED[kinds[0]](r, a, { w, st, item }) : (r.bad(`"do" takes one of ${Object.keys(ASKED).join(", ")} in each entry. Anything else a person decides: answer instead.`), []);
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
      return { ...base, verdict: "in", acts: [{ do: "file", ...log, reason: cut(`Find ${number} of ${w.ref}: the done statement says ${says}`, LIMITS.why) }, status(cut(`I took find ${number} for part of the project and added ${part(1)}: ${r.why} The done statement says ${says}`, LIMITS.post))] };
    }
    if (given.verdict === "covered") {
      const by = r.log(given.by, "by");
      return { ...base, verdict: "covered", by, acts: [status(`I added nothing for find ${number}, which ${by} was to cover: ${r.why}`, by)] };
    }
    if (given.verdict !== "out") r.bad('"verdict" is in, covered or out.');
    return { ...base, verdict: "out", acts: [status(`I added nothing for find ${number} and left it for a person: ${r.why}`)] };
  },
  /** Nobody is there to build it, so the next one is told: what to build goes into the log's brief, and the question is taken back, before anybody reads of it. */
  question(item, given, w, st, r) {
    const { log, run, title, question: { id, question, asked_at } } = item;
    const settled = (more, told, text) => ({ log, run, title, question: { id, question, asked_at }, ...more, acts: [{ do: "brief", log, text: `${asks(item)} ${told}` }, { do: "withdraw", log, questions: [id] }, note(`${asks(item)} ${text} ${r.why}`, log)] });
    if (given.answered === true) {
      const how = r.text(given.how, "how", LIMITS.line);
      if (!item.said?.length) r.bad("No person has written in the log's run since the question was asked, so it isn't answered. What an agent wrote is not an answer.");
      const by = [...new Set(list(item.said).map((x) => x.from))].join(" and ");
      return settled({ verdict: "answered", answer: { by, how, at: item.said?.at(-1)?.at } }, `${by} answered: ${full(how ?? "")}`, `${by} answered in its run, and its next builder was told so: ${full(how ?? "")}`);
    }
    const touches = [given.touches].flat().map((t) => cleanLine(String(t ?? "")).toLowerCase()).filter(Boolean);
    const strange = touches.filter((t) => !Object.hasOwn(TOUCHES, t));
    if (!touches.length || strange.length) r.bad(`"touches" takes one or more of ${Object.keys(TOUCHES).join(", ")}${strange.length ? `, not "${strange[0]}"` : ""}.`);
    const never = touches.filter((t) => TOUCHES[t]?.[0] === false);
    const nobody = "Nobody answered, and nobody was at work on it any more.";
    if (!never.length) {
      // what it recommends is said only where Logbook hands it over: nobody guesses at it here
      const how = cut(cleanLine(item.question.recommended), LIMITS.line);
      const words = how ? `: ${full(how)}` : ".";
      return settled({ verdict: "assumed", touches, ...(how && { how }) }, `Nobody has answered. Build it as its builder recommended when it asked${words}`, `${nobody} It can be changed later, so its next builder was told to build what the last one recommended${words}`);
    }
    const how = r.text(given.how, "how", LIMITS.line);
    return settled({ verdict: "left-out", touches, how }, `Nobody has answered. Leave that part out: ${full(how ?? "")}`, `${nobody} It can't simply be undone (${never.map((t) => TOUCHES[t][1]).join("; ")}), so its next builder was told to leave it out: ${full(how ?? "")}`);
  },
  stuck(item, given, w, st, r) {
    const { log } = item;
    const back = (reason) => ({ do: "queue", action: "send_back", log, reason });
    if (given.verdict === "again") {
      const reason = r.text(given.reason, "reason", LIMITS.reason);
      return { log, verdict: "again", acts: [{ do: "brief", log, text: reason }, back(reason), status(`${log} should be built again, with this for its next builder: ${reason}`, log)] };
    }
    if (item.held) {
      if (given.verdict !== "stay") r.bad('"verdict" is again or stay.');
      return { log, verdict: "stay", acts: [status(`What ${[...new Set(list(item.said).map((x) => x.from))].join(" and ")} wrote in ${log}'s run changed nothing about it: ${r.why}`, log)] };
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
          status(cut(`${log} was too much for one log, so I split it: ${made} first, then the rest of ${log}. ${r.why}`, LIMITS.post), log),
        ],
      };
    }
    if (given.verdict === "order") {
      const on = r.logs(given.wait_for, "wait_for");
      return { log, verdict: "order", acts: [...blockers(r, w, log, on), back(cut(`It waits for ${on.join(", ")} first. ${r.why}`, LIMITS.reason)), status(`I made ${log} wait for ${on.join(", ")}: ${r.why}`, log)] };
    }
    if (given.verdict !== "aside") r.bad('"verdict" is again, split, order or aside.');
    return { log, verdict: "aside", acts: [] }; // the script sets it aside next, and says so
  },
};

/** An agent's answer to `item` as a decision to carry out; Unusable when it can't be one. */
export function judged(item, given, w, st, now) {
  if (!isObject(given)) throw new Unusable(["The answer is one JSON object."]);
  const r = reader(w, st, given);
  const { find: _f, question: _q, run: _r, said: _s, about: _a, was: _w, title: _t, code: _c, message: _m, unread: _u, before: _b, ...known } = item;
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
  .map((e) => ({ from: cleanLine(e.from.name) || "Somebody", at: e.at, ...(e.seq && { seq: e.seq }), text: [e.body.question?.text && `"${cleanLine(e.body.question.text)}"`, cleanBody(e.body.text), cleanBody(e.body.note)].filter(Boolean).join(" ") }));

/**
 * Posts taken into the record: { heard, changed }. `heard`, what agents wrote, is
 * shown once as information. A person's post is kept until it is answered. What
 * makes it a person's is Logbook's own mark (`by`), never what a text says. `changed`:
 * there was something in them that must be kept. A post can come twice (a place in the
 * conversation that Logbook doesn't know any more is read from its newest page): what
 * is kept has the post's id, so the second time changes nothing.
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
    const review = reviewIn(p);
    if (review && !list(st.reviews[p.log]).some((r) => r.id === p.id)) {
      st.reviews[p.log] = [...list(st.reviews[p.log]), review].sort((a, b) => ms(a.at) - ms(b.at)).slice(-LIMITS.reviews);
      changed = true;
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

export const newState = () => ({ build: null, driver: { id: null, since: null, from: null, joined: [] }, before: [], read: { cursor: null, at: null }, refused: {}, reviews: {}, began: {}, unsure: {}, built: {}, checked: [], tried: {}, decisions: [] });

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
  ["Questions settled without a person's answer", (d) => d.kind === "question" && d.verdict && !d.answer, (d) => settledWords(d)],
  ["Questions a person answered", (d) => d.kind === "question" && d.answer, (d) => answerWords(d)],
  ["Finds", (d) => d.kind === "find" && d.verdict, (d) => `${d.number}: ${d.what} ${{ in: `Added as ${list(d.made).join(", ")}`, covered: `Covered by ${d.by}`, out: "Left for a person" }[d.verdict]}: ${d.why}`],
  ["What people wrote", (d) => d.kind === "post", (d) => `${d.from}: ${cut(cleanLine(d.text), 200)} ${d.verdict ? `(${{ follow: "done", answer: "answered", nothing: "noted" }[d.verdict]}: ${d.why})` : "(not answered yet)"}`],
  ["Replies that came to the driver alone", (d) => d.kind === "reply", (d) => `${d.from}: ${cut(cleanLine(d.text), 200)}`],
  ["Other decisions", (d) => d.kind === "stuck" || d.kind === "need", (d) => `${d.log}: ${{ again: "sent back", split: `split into ${list(d.made).join(", ")}`, order: "waits for others first", told: "waits for a person", aside: "to be set aside", stay: "stays as it is" }[d.verdict]}: ${d.why}`],
];
/** A question and what came of it, for people: who settled it, and how. */
const settledWords = (d) => `${d.log}, "${cut(cleanLine(d.question.question), 200)}": ${({
  builder: () => `its builder decided. ${d.how ? `Its summary was: "${cut(d.how, 200)}"` : "See its pull request"}`,
  assumed: () => `its next builder was told to build what was recommended${d.how ? `: ${bare(cut(d.how, 200))}` : ""}`,
  "left-out": () => `its next builder was told to leave it out: ${bare(cut(d.how, 200))}`,
}[d.verdict] ?? (() => "see its run"))()}${d.wrote ? `. ${d.wrote.by} wrote in its run after that: "${cut(d.wrote.how, 200)}"` : ""}`;
const answerWords = (d) => `${d.log}, "${cut(cleanLine(d.question.question), 200)}": ${d.answer.by}, "${cut(d.answer.how, 200)}"${d.answer.late ? ", after it was settled without that, so look whether it is built like this" : ""}`;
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
    if (!isObject(v.driver) || !Array.isArray(v.decisions) || !isObject(v.read) || !isObject(v.refused) || !isObject(v.reviews) || !isObject(v.began) || !isObject(v.unsure) || !isObject(v.built) || !Array.isArray(v.checked) || !isObject(v.tried)) return null;
    if (!v.decisions.every((d) => isObject(d) && typeof d.id === "string" && typeof d.kind === "string" && (d.kind !== "question" || isObject(d.question)))) return null;
    return { ...base, ...v, driver: { ...base.driver, ...v.driver, joined: list(v.driver.joined) }, before: list(v.before) };
  } catch {
    return null;
  }
}

/**
 * The closing post: what was built, and what a person still has to look at. The driver
 * is gone when it is read, so it names only what works without one, in the order in
 * which it does. Where it gets too long the lists are cut, never what stands after them.
 */
export function closing(w, st, why) {
  const by = sorted(w, st);
  const questions = st.decisions.filter((d) => d.kind === "question" && d.build === w.build.id);
  const told = (d) => has(st, `asked-${d.id}`);
  const reason = (kind, ref) => `${ref} (${cut(bare(ofBuild(st, w, kind, ref).at(-1).why), LIMITS.reason)})`;
  const lists = [
    ["What was missing", why === "waited" ? waitsFor(w, st, by).map((x) => cut(x, LIMITS.why)) : []],
    ["Built and reviewed, with a part left for a person", why === "waited" ? [] : by.left.map((ref) => reason("left", ref))],
    ["Set aside", by.aside.map((ref) => reason("aside", ref))],
    ["Not built, for want of one of these", by.behind],
    ["Held back", by.kept],
    ["Taken out", by.out],
    ["Questions settled without a person's answer", questions.filter((d) => d.verdict && !d.answer).map(settledWords)],
    ["Questions a person answered", questions.filter((d) => d.answer && (d.answer.late || told(d))).map(answerWords)],
    ["Finds left for a person", st.decisions.filter((d) => d.kind === "find" && d.verdict === "out").map((d) => String(d.number))],
    ["Posts of people that nobody has answered", st.decisions.filter((d) => d.kind === "post" && !d.verdict).map((d) => `${d.from}, "${cut(cleanLine(d.text), 120)}"`)],
  ].map(([title, items]) => ({ title, items: [...items], more: 0 }));
  const person = by.aside.filter((ref) => personsNow(w, st, ref));
  const text = () => [
    `When I stopped, ${by.done.length} of the ${w.build.logs.length} logs in this build of ${w.ref} ${by.done.length === 1 ? "was" : "were"} built and merged.`,
    ...lists.filter((x) => x.items.length || x.more).map((x) => full(`${x.title}: ${[...x.items, ...(x.more ? [`${x.more} more`] : [])].join("; ")}`)),
    lists.some((x) => x.more) && `What is cut here stands in the project's document ${STATE_SPEC}.`,
    "Nobody had checked the whole against the done statement.",
    why === "waited" && `Nothing had changed for ${TIMES.limit / 3_600_000} hours. Once something of this is done, ${again(w)}`,
    why === "built" && "No agent could get any further.",
    why !== "finished" && by.aside.length > person.length && `To have a log built again, write in this conversation what should be done differently. After that, ${again(w)}`,
    why !== "finished" && by.kept.length > 0 && `${WAYS.held[1]} After that, ${again(w)}`,
    why !== "finished" && person.length > 0 && `${person.join(", ")}: ${WAYS.person[1]}`,
  ].filter(Boolean).join(" ");
  while (cleanLine(text()).length > LIMITS.post) {
    const long = lists.reduce((a, b) => (a.items.join("; ").length >= b.items.join("; ").length ? a : b));
    if (!long.items.length) break;
    long.items.pop();
    long.more += 1;
  }
  return cut(cleanLine(text()), LIMITS.post);
}
export const endId = (w, st, why) => idOf(w, "end", why, digest([sorted(w, st), why === "waited" ? lastChange(w, st) : why === "paused" ? ms(w.build.stands?.since) : 0]).slice(0, 8));
/** What is posted when a driver ends: the closing post, or, for a pause, that going on takes one more thing than the button. */
export const closingPost = (w, st, why) => (why === "paused" ? status(`${w.ref} was paused, so I stopped. Its builders go on when the build does, but nobody drives it from then on until ${again(w)}`) : { do: "post", kind: "note", text: closing(w, st, why) });
