// What a project's driver does next, as functions without disk, network or clock.
// Everything that facts can settle is settled here: the order, whose turn a log is,
// when it has failed too often, what can be undone, what is told and how often. An
// agent judges what is left (a find, a question, a stuck log, a person's post), and
// `judged` turns its answer into the few things a driver may do.
//
// project-driver.mjs reads Logbook, asks here, and carries it out. The driver's own
// record is one spec on the project (stateText, readState): what Logbook holds
// itself is read from Logbook each time and never kept a second time.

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
export const LIMITS = Object.freeze({ rounds: 3, stuck: 4, parts: 5, filed: 20, tries: 3, delays: 8, reason: 300, why: 500, post: 2000, title: 200, brief: 20_000, line: 500, rows: 60, before: 30 });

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

/** { is, code, message } for one log of the build; `is` is a word of PLACES, "done", or "aside". */
export function standing(w, st, l) {
  if (l.status === "done") return { is: "done" };
  const at = { code: l.reason?.code ?? null, message: cleanLine(l.reason?.message) };
  let is = PLACES[l.queue === "held" ? `held ${at.code}` : (l.queue ?? "none")] ?? "person";
  const wont = list(w.build.wont_build).find((x) => x.ref === l.ref);
  if (wont && is !== "running" && is !== "queued") [is, at.code, at.message] = [WONT[wont.code] ?? "person", wont.code, cleanLine(wont.message)];
  if (is === "review" && st.failed[l.ref]) [is, at.code] = ["stuck", "review_failed"];
  if (is === "stuck" && asideOf(st, w, l)) is = "aside";
  return { is, ...at };
}

const ofBuild = (st, w, kind, ref) => st.decisions.filter((d) => d.build === w.build.id && d.kind === kind && d.log === ref);
/** The decision that set this log aside, while it holds: until somebody takes the log up again. */
const asideOf = (st, w, l) => ofBuild(st, w, "aside", l.ref).findLast((d) => !d.lifted && !(d.marked && l.status !== "stuck")) ?? null;
/** Go was pressed again: what failed before is tried again, but for a log that this build too has as built already. */
export function newBuild(w, st) {
  for (const ref of Object.keys(st.failed)) if (w.build.logs.find((l) => l.ref === ref)?.queue !== "done") delete st.failed[ref];
  st.build = w.build.id;
}
/** The logs set aside before that somebody has taken up again since. */
export const takenUp = (w, st) => (w.build ? st.decisions.filter((d) => d.kind === "aside" && d.done && !d.lifted && d.build === w.build.id && w.build.logs.some((l) => l.ref === d.log && standing(w, st, l).is !== "aside")) : []);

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
  const by = { done: [], running: [], queued: [], itself: [], blocked: [], behind: [], review: [], stuck: [], person: [], kept: [], out: [], aside: [] };
  for (const l of w.build.logs) by[standing(w, st, l).is].push(l.ref);
  const behind = dependents(w.build.logs, [...by.aside, ...by.kept, ...by.out]);
  by.behind = by.blocked.filter((r) => behind.includes(r));
  by.blocked = by.blocked.filter((r) => !behind.includes(r));
  return by;
}

/**
 * Whether a stuck log has failed for the last time an agent may try. Only what
 * Logbook counts is used: the round its run is in, the reviews reported in it, and
 * its own refusal to take the log back once more (kept in `failed`).
 *
 * A round that was opened and never begun (`not_ready`) has not failed. A run whose
 * reviews were only reported as steps stays in round 1, and its builder stops after
 * three by itself, waiting for a person.
 */
export function failedOut(st, l, code, run) {
  if (st.failed[l.ref]) return true;
  if (code !== "not_ready" && (run?.round ?? 1) >= LIMITS.rounds) return true;
  return run?.round === 1 && run.reviews >= LIMITS.rounds && run.state === "waiting_on_person" && !run.open.length;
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
const lastChange = (w, st) => Math.max(ms(w.build.stands?.since), ms(st.read.at), ms(st.driver.from), ...st.decisions.filter((d) => d.build === w.build.id && !["need", "still", "end"].includes(d.kind)).map((d) => ms(d.at)));

/**
 * The one next thing, first match first. `w`: what Logbook holds (project-driver.mjs
 * `look`); `runs`, by ref, the logs that were read more closely; `watched`, for how
 * long it has been looked at without a break; `asked`, the id of what an agent is
 * answering, which was found worth asking before.
 *   { do: "end", why, tell }        nothing is left for this driver
 *   { do: "drop" | "carry", d }     a decision that was made and not finished
 *   { do: "judge", item }           an agent decides
 *   { do: "make", d }               it follows from the facts: made and carried out
 *   { do: "read", ref }             that log's run is needed first
 *   { do: "wait", by }              something is on its way
 */
export function nextAction(w, st, now) {
  const over = overBy(w);
  if (over) return { do: "end", why: over, tell: over === "finished" };

  // 1. what was begun
  const begun = st.decisions.filter((d) => d.acts && !d.done);
  const stale = begun.find((d) => d.build !== w.build.id);
  if (stale) return { do: "drop", d: stale };
  const due = begun.find((d) => !(d.not_before > now));
  if (due) return { do: "carry", d: due };

  // 2. what people wrote, 3. what was found
  const post = st.decisions.find((d) => d.kind === "post" && !d.verdict);
  if (post) return { do: "judge", item: post };
  const find = w.finds.find((f) => !has(st, findId(w, st, f)));
  if (find) return { do: "judge", item: { kind: "find", id: findId(w, st, find), number: find.number, find } };

  const { logs } = w.build;
  const fresh = (ref) => w.runs[ref] && now - w.runs[ref].read < TIMES.reread;

  // 4. questions
  for (const l of logs.filter((x) => x.waiting_on_person)) {
    if (!fresh(l.ref)) return { do: "read", ref: l.ref };
    const run = w.runs[l.ref];
    for (const q of run.open) {
      const id = questionId(l.ref, run.id, q.id);
      if (!has(st, id) && now - ms(q.asked_at) >= TIMES.answer) {
        const said = run.people.filter((x) => ms(x.at) > ms(q.asked_at));
        return { do: "judge", item: { kind: "question", id, about: aboutOf(id, said), log: l.ref, title: run.title, question: q, said } };
      }
    }
    // decided, and its builder is gone: the question is what keeps the log from anybody
    const settled = run.open.filter((q) => has(st, questionId(l.ref, run.id, q.id)));
    const id = idOf(w, "settle", l.ref, digest(run.open.map((q) => q.id)).slice(0, 8));
    if (run.open.length && settled.length === run.open.length && !run.working && !has(st, id)) {
      const said = settled.map((q) => st.decisions.find((d) => d.id === questionId(l.ref, run.id, q.id)));
      const text = said.map((d) => `"${d.question}" ${{ assumed: "Build it the way the question recommends", answered: "A person has answered" }[d.verdict] ?? "Leave that part out"}${d.how ? `: ${d.how}` : "."}`).join("\n");
      return make(w, now, { id, kind: "settle", log: l.ref, verdict: "settled", why: "its builder is gone", acts: [{ do: "brief", log: l.ref, text }, { do: "withdraw", log: l.ref, questions: run.open.map((q) => q.id) }] });
    }
  }

  // 5. logs that are stuck
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    if (is !== "stuck" || l.waiting_on_person || begun.some((d) => d.log === l.ref)) continue;
    const before = ofBuild(st, w, "stuck", l.ref);
    const id = idOf(w, "stuck", l.ref, before.length + 1);
    if (code === "quiet" && w.watched < TIMES.awake && w.asked !== id) continue;
    if (!fresh(l.ref)) return { do: "read", ref: l.ref };
    const run = w.runs[l.ref];
    if (run.working && code !== "review_failed") continue; // Logbook would refuse; it is looked at again
    const last = before.at(-1);
    if (failedOut(st, l, code, run) || before.length >= LIMITS.stuck || (last?.verdict === "aside" && !(ms(ofBuild(st, w, "aside", l.ref).at(-1)?.at) > ms(last.at)))) return aside(w, st, now, l, code, run);
    const settled = ofBuild(st, w, "settle", l.ref).at(-1);
    if (settled && !(ms(last?.at) > ms(settled.at))) return make(w, now, { id, kind: "stuck", log: l.ref, verdict: "again", why: "its question is settled", acts: [{ do: "queue", action: "send_back", log: l.ref, reason: "Its question is settled; the log's brief says how. Go on from what is there." }] });
    return { do: "judge", item: { kind: "stuck", id, about: aboutOf(id, run.people), log: l.ref, title: run.title, code, message, run } };
  }

  // 6. what only a person can do, told once
  for (const l of logs) {
    const { is, code, message } = standing(w, st, l);
    const id = idOf(w, "need", l.ref, code ?? l.queue);
    if (is === "person" && !has(st, id)) return make(w, now, { id, kind: "need", log: l.ref, verdict: "told", why: message || `it is ${l.queue}`, acts: [note(`${l.ref} waits for a person: ${message || `Logbook has it as ${l.queue}${code ? ` (${code})` : ""}`}`, l.ref)] });
    const plan = l.waiting_on_person && w.runs[l.ref]?.plan;
    const waits = idOf(w, "need", l.ref, "plan", plan || 0);
    if (plan && !has(st, waits)) return make(w, now, { id: waits, kind: "need", log: l.ref, verdict: "told", why: "its plan waits for approval", acts: [note(`${l.ref} waits for a person: its builder's plan (version ${plan}) needs to be approved before it builds anything.`, l.ref)] });
  }

  // 7. what is on its way, or nothing more
  const by = sorted(w, st);
  if (!["running", "queued", "itself", "blocked", "review", "stuck", "person"].some((k) => by[k].length)) return { do: "end", why: "built", tell: true };
  const busy = by.running.some((ref) => !logs.find((l) => l.ref === ref).waiting_on_person) || by.stuck.length > 0;
  const quiet = w.watched < TIMES.awake ? 0 : now - lastChange(w, st);
  if (!busy && quiet >= TIMES.limit) return { do: "end", why: "waited", tell: true };
  if (!busy && quiet >= TIMES.still) {
    const waits = waitsFor(w, by);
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
export function waitsFor(w, by) {
  const asked = by.running.filter((ref) => w.build.logs.find((l) => l.ref === ref).waiting_on_person);
  const said = [
    by.review.length && `${isAre(by.review, "is", "are")} reviewed and ${by.review.length === 1 ? "waits" : "wait"} to be merged into the project's branch. I never merge.`,
    by.queued.length && `${isAre(by.queued, "waits", "wait")} for a Mac: Flight Deck has to be open on it, with room for another agent.`,
    asked.length && `${isAre(asked, "waits", "wait")} for an answer, in the log's own run.`,
    by.person.length && `${isAre(by.person, "waits", "wait")} for a person: ${by.person.map((ref) => cleanLine(w.build.logs.find((l) => l.ref === ref).reason?.message)).filter(Boolean).join(" ")}`.trim(),
    by.itself.length && `${isAre(by.itself, "is", "are")} with somebody else, or already finishing.`,
  ].filter(Boolean);
  const outside = by.blocked.map((ref) => `${ref} waits for ${list(w.build.logs.find((l) => l.ref === ref).blocked_by).join(", ")}.`);
  return (said.length ? said : outside).map(cleanLine);
}

const note = (text, log) => ({ do: "post", kind: "note", text, ...(log && { log }) });
const status = (text, log) => ({ do: "post", kind: "status", text, ...(log && { log }) });
const make = (w, now, d) => ({ do: "make", d: { build: w.build.id, at: new Date(now).toISOString(), ...d } });

function aside(w, st, now, l, code, run) {
  const waiting = dependents(w.build.logs, [l.ref]);
  const why = st.failed[l.ref] || (run.reviews >= LIMITS.rounds && run.round === 1 ? `its reviews asked for changes ${LIMITS.rounds} times` : (run.round ?? 1) >= LIMITS.rounds ? `it failed ${run.round} rounds` : "it was tried again and again without getting further");
  const n = ofBuild(st, w, "aside", l.ref).length + 1;
  const say = `${l.ref} is set aside: ${why}. ${waiting.length ? `${isAre(waiting, "waits", "wait")} for it and ${waiting.length === 1 ? "stays" : "stay"} back too. ` : ""}The rest goes on. To take it up again, send it back in Logbook with what should be done differently, or take it out.`;
  return make(w, now, { id: idOf(w, "aside", l.ref, n), kind: "aside", log: l.ref, verdict: "aside", why, waiting, acts: [{ do: "stuck", log: l.ref }, note(say, l.ref)] });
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
    `{"touches":["${Object.keys(TOUCHES).join('" | "')}"],"why":"…","how":"what is built, or what is left out"}`,
    '{"answered":true,"why":"…","how":"what the person wants, in their words"}   (only when a person wrote it in the log\'s run since)',
  ],
  stuck: [
    '{"verdict":"again","why":"…","reason":"what to do differently"}',
    '{"verdict":"split","why":"…","parts":[{"title":"…","size":"S","description":"a full brief"}],"keeps":"what stays in this log"}',
    '{"verdict":"order","why":"…","wait_for":["LOG-2"]}',
    '{"verdict":"aside","why":"…"}',
  ],
});

const SIZES = ["S", "M", "L", "XL"];

/** Reads an answer field by field, collecting what is wrong with it. */
function reader(w, given) {
  const problems = [];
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
      if (["running", "claimed"].includes(queue)) return bad(`${ref} is being built, so it can't be held or moved now. Say so in your reply, or give it a "brief".`);
      return queue === "done" ? bad(`${ref} is built already, so there is nothing to hold or move.`) : ref;
    },
    logs: (value, name) => list(value).map((v) => self.log(v, name)).filter(Boolean),
    /** A log to be filed: { title, size, description, blocked_by }. */
    brief(v, name) {
      if (!isObject(v)) return bad(`"${name}" is missing: { title, size, description }.`);
      const size = String(v.size ?? "").trim().toUpperCase();
      if (!SIZES.includes(size)) bad(`"${name}.size" is one of ${SIZES.join(", ")}.`);
      return { title: self.text(v.title, `${name}.title`, LIMITS.title), size, description: self.text(v.description, `${name}.description`, LIMITS.brief, { body: true }), blocked_by: self.logs(v.blocked_by, `${name}.blocked_by`) };
    },
    /** The done statement around words copied from it: what shows that something is part of the project. */
    shown(words, name) {
      const says = passage(words, w.done_statement);
      return says ?? bad(`"${name}" is not in the done statement word for word, so nothing shows that the project needs it. If it can't be shown, it is not in.`);
    },
    room(st, n) {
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

const JUDGE = {
  post(item, given, w, st, r) {
    const verdict = ["follow", "answer", "nothing"].includes(given.verdict) ? given.verdict : r.bad('"verdict" is follow, answer or nothing.');
    const reply = r.text(given.reply, "reply", 1200, { needed: verdict !== "nothing" });
    const acts = verdict !== "follow" ? [] : list(given.do).flatMap((a) => {
      const kinds = Object.keys(ASKED).filter((k) => isObject(a) && k in a);
      return kinds.length === 1 ? ASKED[kinds[0]](r, a, w) : (r.bad(`"do" takes one of ${Object.keys(ASKED).join(", ")} in each entry. Anything else a person decides: answer instead.`), []);
    });
    if (verdict === "follow" && !acts.length && !r.problems.length) r.bad('"do" is empty: with nothing to do, the verdict is answer or nothing.');
    r.room(st, acts.filter((a) => a.do === "file").length);
    for (const a of acts) if (a.do === "queue") a.reason = cut(`Asked for in the project by ${item.from}: ${r.why}`, LIMITS.reason);
    return { verdict, reply, acts: [...acts, ...(reply ? [note(`To ${item.from}: ${reply}`, item.on)] : [])] };
  },
  find(item, given, w, st, r) {
    const { number } = item;
    const base = { number, statement: digest(w.done_statement).slice(0, 8), what: cut(cleanLine(item.find.description), LIMITS.line) };
    if (given.verdict === "in") {
      const says = r.shown(given.done_words, "done_words");
      const log = r.brief(given.log, "log");
      r.room(st, 1);
      return { ...base, verdict: "in", acts: [{ do: "file", ...log, reason: cut(`Find ${number} of ${w.ref}: the done statement says ${says}`, LIMITS.why) }, status(cut(`Find ${number} is part of the project, so {1} was added: ${r.why} The done statement says ${says}`, LIMITS.post))] };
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
    const how = r.text(given.how, "how", LIMITS.line);
    const asked = cut(cleanLine(item.question.question), LIMITS.line);
    const verdict = never.length ? "left-out" : "assumed";
    const say = never.length
      ? `${item.log} asked: "${asked}" Nobody has answered, and it can't simply be undone (${never.map((t) => TOUCHES[t][1]).join("; ")}). So it is left out: ${full(how ?? "")}`
      : `${item.log} asked: "${asked}" Nobody has answered, and it can be changed later, so it is built the way the question recommends: ${full(how ?? "")}`;
    return { log: item.log, question: asked, touches, how, verdict, acts: [status(cut(`${say} ${r.why}`, LIMITS.post), item.log)] };
  },
  stuck(item, given, w, st, r) {
    const { log } = item;
    const back = (reason) => ({ do: "queue", action: "send_back", log, reason });
    if (given.verdict === "again") {
      const reason = r.text(given.reason, "reason", LIMITS.reason);
      return { log, verdict: "again", acts: [{ do: "brief", log, text: reason }, back(reason), status(`${log} goes back to be built again: ${reason}`, log)] };
    }
    if (given.verdict === "split") {
      const parts = list(given.parts).map((p, i) => r.brief(p, `parts[${i}]`)).filter(Boolean);
      const keeps = r.text(given.keeps, "keeps", 2000, { body: true });
      if (!parts.length || parts.length > LIMITS.parts) r.bad(`"parts" takes 1 to ${LIMITS.parts} logs.`);
      if (st.decisions.some((d) => d.verdict === "split" && list(d.made).includes(log))) r.bad(`${log} is itself a part of a log that was split. Send it back, or set it aside.`);
      for (const p of parts) if (list(p.blocked_by).some((b) => circles(w, log, b))) r.bad(`A part can't wait for ${log} or for what waits for it.`);
      r.room(st, parts.length);
      const made = parts.map((_, i) => `{${i + 1}}`).join(", ");
      return {
        log, verdict: "split",
        acts: [
          ...parts.map((p) => ({ do: "file", ...p, reason: cut(`Part of ${log}, which was too much for one log: ${r.why}`, LIMITS.why) })),
          { do: "blockers", log, add: parts.map((_, i) => `{${i + 1}}`) },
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
  const r = reader(w, given);
  const { find: _f, question: _q, run: _r, said: _s, about: _a, ...known } = item;
  const made = JUDGE[item.kind](item, given, w, st, r);
  if (r.problems.length) throw new Unusable([...new Set(r.problems)]);
  return { ...known, build: w.build.id, at: new Date(now).toISOString(), why: r.why, ...made };
}

/** What is decided when an agent's answers were refused too often: the choice that changes nothing. */
export const SAFE = Object.freeze({
  post: { verdict: "answer", why: "Logbook refused what was tried", reply: "I tried to do what you asked, and Logbook refused it each time. It needs you, in the app." },
  find: { verdict: "out", why: "Logbook refused the log each time, so it is left for a person." },
  question: { touches: ["unsure"], why: "It could not be settled here.", how: "left out until a person answers" },
  stuck: { verdict: "aside", why: "Logbook refused each way on." },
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

/** A review Logbook recorded in its own line: only a post it marks as its own is read this way. */
const REVIEWED = /^(LOG-\d+) was reviewed by .+, round (\d+): (changes requested|passed)\.$/;

/**
 * Posts taken into the record: { heard, changed }. `heard`, what agents wrote, is
 * shown once as information. A person's post is kept until it is answered. What
 * makes it a person's is Logbook's own mark (`by`), never what a text says.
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
    const [, log, round, verdict] = (p.by === "logbook" && p.milestone === "reviewed" && REVIEWED.exec(cleanLine(p.text))) || [];
    if (log && verdict === "passed") delete st.failed[log];
    else if (log && Number(round) >= LIMITS.rounds) st.failed[log] = `the review of round ${round} asked for changes again`;
    if (p.by !== "agent" && !(ms(p.at) <= ms(st.read.at))) st.read.at = p.at;
  }
  return { heard, changed };
}

// ---------------------------------------------------------------------------
// The driver's record

const MARK = '{"project_driver":1,';

export const newState = () => ({ build: null, driver: { id: null, since: null, from: null, joined: [] }, before: [], read: { cursor: null, at: null }, failed: {}, tried: {}, decisions: [] });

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
  ["Set aside", (d) => d.kind === "aside" && !d.lifted, (d) => `${d.log}: ${d.why}${list(d.waiting).length ? `. ${isAre(d.waiting, "waits", "wait")} for it` : ""}`],
  ["Built on an assumption", (d) => d.verdict === "assumed", (d) => `${d.log}: "${d.question}" ${d.how} (${d.why})`],
  ["Answered by a person", (d) => d.verdict === "answered", (d) => `${d.log}: "${d.question}" ${d.by}: ${d.how}`],
  ["Left out", (d) => d.verdict === "left-out", (d) => `${d.log}: "${d.question}" ${d.how} (${d.why})`],
  ["Finds", (d) => d.kind === "find" && d.verdict, (d) => `${d.number}: ${d.what} ${{ in: `Added as ${list(d.made).join(", ")}`, covered: `Covered by ${d.by}`, out: "Left for a person" }[d.verdict]}: ${d.why}`],
  ["What people wrote", (d) => d.kind === "post", (d) => `${d.from}: ${cut(cleanLine(d.text), 200)} ${d.verdict ? `(${{ follow: "done", answer: "answered", nothing: "noted" }[d.verdict]}: ${d.why})` : "(not answered yet)"}`],
  ["Other decisions", (d) => d.kind === "stuck" || d.kind === "need", (d) => `${d.log}: ${{ again: "sent back", split: `split into ${list(d.made).join(", ")}`, order: "waits for others first", told: "waits for a person", aside: "to be set aside" }[d.verdict]}: ${d.why}`],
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
    if (!isObject(v.driver) || !Array.isArray(v.decisions) || !isObject(v.read) || !isObject(v.failed) || !isObject(v.tried)) return null;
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
  const said = [
    `${by.done.length} of the ${all} logs in this build of ${w.ref} ${by.done.length === 1 ? "is" : "are"} built and merged.`,
    by.aside.length && `Set aside: ${by.aside.map((ref) => `${ref} (${ofBuild(st, w, "aside", ref).at(-1).why})`).join("; ")}.`,
    by.behind.length && `${isAre(by.behind, "was", "were")} not built, because ${by.behind.length === 1 ? "it waits" : "they wait"} for one of these.`,
    by.kept.length && `Held back: ${by.kept.join(", ")}.`,
    by.out.length && `Taken out: ${by.out.join(", ")}.`,
    some("assumed").length && `Built on an assumption: ${some("assumed").map((d) => `${d.log}, ${d.how}`).join("; ")}.`,
    some("left-out").length && `Left out until somebody answers: ${some("left-out").map((d) => `${d.log}, ${d.how}`).join("; ")}.`,
    some("out").length && `Finds left for a person: ${some("out").map((d) => d.number).join(", ")}.`,
    why === "waited" ? `Nothing has changed for ${TIMES.limit / 3_600_000} hours, so I stop here. ${waitsFor(w, by).join(" ")} Start me again after that.` : "Nobody has checked the whole against the done statement yet.",
    why === "built" && "I stop here: start me again once something of this is taken up.",
  ].filter(Boolean).join(" ");
  return cut(cleanLine(said), LIMITS.post);
}
export const endId = (w, st, why) => idOf(w, "end", why, digest([sorted(w, st), why === "waited" ? lastChange(w, st) : 0]).slice(0, 8));
export const closingPost = (w, st, why) => note(closing(w, st, why));
