// A project's driver at work: it reads Logbook, asks project-rules.mjs for the one
// next thing, and does it, until an agent has to decide, the time of one command is
// up, or nothing is left. No arguments are read here and nothing is printed: the
// command line (project.mjs) hands in the connection, the clock and `tell`.
//
// How it stays safe to stop anywhere: a decision is saved with what it takes before
// any of it is done, and marked when all of it is. Each of those acts can be done
// twice: Logbook knows it by a key made from the decision (a place in the queue, a
// post, a new log), or it is looked at first (a brief, blockers, a status, a
// question). So whoever finds a decision half done does all of it once more.
//
// How two drivers don't both go on: the record says who drives, and is saved only
// over the version that was read. Whoever finds another name in it stops.

import { NoAnswer, Refused, call, readLogs, readPosts, readProject } from "../../_shared/scripts/logbook-call.mjs";
import { cleanBody, cleanLine, digest } from "../../_shared/scripts/text.mjs";
import { LIMITS, SAFE, SIGNED, STATE_SPEC, TIMES, answered, broughtUp, builtAgain, closingPost, endId, heardOf, judged, lastBack, learn, messagesIn, knownUntil, newBuild, newState, nextAction, peopleIn, readAsBuilt, readReviews, readState, reviewsOf, roundFrom, roundInBuild, standing, stateText, stillSo, takeIn, takeQuestions, takenUp, unanswered, undecided, unheard, withParts } from "./project-rules.mjs";

/** Logbook moved while this was at work, or nobody knows what became of a save: read it again and go on. */
class Again extends Error {}
/** Another driver has taken over, or Logbook won't have this one: { why }. */
class Over extends Error {
  constructor(why, message = "") {
    super(message);
    this.why = why;
  }
}

/** What Logbook says when no agent of this person can go on, whatever is asked. */
const NO_MORE = { not_yours: "not-yours", "no-access": "no-access", payment_required: "locked", locked: "locked", not_enabled: "projects-off", "no-tool": "projects-off", not_found: "gone" };
/** Logbook's words when nobody can say whether it was done, or when it is only out of breath: asked again, it may go through. */
const UNSURE = /database error|Failed query/;
const lost = (e) => e instanceof NoAnswer || (e instanceof Refused && (e.code === "busy" || UNSURE.test(e.message)));
/** Why Logbook won't give a log to an agent once more, in words for people. */
const WONT_TAKE = { needs_person: "it was sent back as often in this build as an agent may", a_persons: "a person holds it", not_in_build: "it isn't in this build" };
const REFUSED_KEY = /used that `key` for a post that says something else/;
/** How many of its own acts one command may do before it says that it goes round in circles. */
const ROUNDS_OF_ITS_OWN = 60;
const OLDER_VERSIONS = 20;
/** What was read this short a time ago is what is so now. */
const MOMENT = 30_000;

const list = (v) => (Array.isArray(v) ? v : []);
/** Null for the refusals that `is` names. Any other, and an answer that was lost, goes on up: it doesn't say that nothing is there. */
const none = (is) => (e) => {
  if (e instanceof Refused && !NO_MORE[e.code] && !lost(e) && is(e)) return null;
  throw e;
};
/** Where nothing hangs on what Logbook refuses. */
const letBe = none(() => true);
/** The questions that a log's conversation still has open, as { id, question, asked_at }: the last one by each id, for an agent's own id comes again in the log's next run. */
const leftOpen = (events) => {
  const of = (kind) => list(events).filter((e) => e.kind === kind && e.body?.question?.id);
  const last = new Map(of("question").map((e) => [e.body.question.id, e]));
  return [...last].filter(([id, e]) => !of("answer").some((x) => x.body.question.id === id && ms(x.at) > ms(e.at))).map(([id, e]) => ({ id, question: cleanLine(e.body.text), asked_at: e.at }));
};
const ms = (iso) => Date.parse(iso ?? "") || 0;
const number = (ref) => Number(ref.replace("LOG-", ""));

export class Driver {
  /**
   * `conn`: from logbook-call.mjs. `session`: this agent's own id, of which only a
   * fingerprint is kept. On the logs' runs all drivers of one person and project have one
   * place (`seat`): Logbook takes twenty sessions of a person on a run and shows ten, and
   * a build that goes on for days has more drivers than that.
   */
  constructor({ conn, ref, session, now = Date.now, sleep = (time) => new Promise((done) => setTimeout(done, time)), tell = () => {}, takeOver = false }) {
    Object.assign(this, { conn, ref, session, seat: `project-driver:${ref}`, now, sleep, tell, takeOver, id: digest(`driver:${session}`).slice(0, 12), version: undefined, st: null, w: null, runs: {}, replies: [], dirty: false, unsaved: 0, known: new Set(), first: {}, since: {} });
    const { me } = conn;
    const names = [me.name, me.email, me.email?.split("@")[0]].filter(Boolean);
    this.isMine = (name) => names.includes(name);
    this.own = (label) => names.some((n) => label === n || String(label ?? "").endsWith(` (${n})`));
  }

  ask = (tool, args) => call(this.conn, tool, { ...(tool !== "send_message" && { board: this.conn.board }), ...args });
  iso = () => new Date(this.now()).toISOString();

  // -------------------------------------------------------------------------
  // Reading

  /** One look: the project with its build, this driver's record when it changed, and what is new in the conversation. */
  async look() {
    const p = await readProject(this.conn, this.ref);
    const at = list(p.specs).find((s) => s.name === STATE_SPEC)?.version ?? 0;
    const now = this.now();
    if (!(now - this.watch?.at <= 2 * TIMES.look)) this.watch = { from: now };
    this.watch.at = now;
    this.w = { ref: p.ref, title: p.title, status: p.status, done_statement: p.done_statement ?? "", finds: list(p.finds), accepted: p.plan?.accepted?.at ?? null, build: p.build ?? null, mine: this.isMine(p.build?.owner), runs: this.runs, replies: this.replies, watched: now - this.watch.from };
    if (!p.build || !this.w.mine) return;
    p.build.logs ??= [];
    if (this.version !== at) await this.readRecord(at);
    if (p.status !== "open") return;
    // before what is new is heard: it can have failed again since it was taken up
    if (broughtUp(this.w, this.st, this.iso())) this.dirty = true;
    await this.listen();
    await this.answers();
    this.replied();
  }

  /** What became of each question that was asked and is unanswered: an answer can come at any time, also when it was settled without one. */
  async answers() {
    const all = unanswered(this.w, this.st);
    for (const ref of new Set(all.map((d) => d.log))) {
      const said = await this.ask("read_run_channel", { ref_or_run_id: ref, ...(this.since[ref] && { since: this.since[ref] }) }).catch(letBe);
      if (!said) continue;
      this.since[ref] = said.since;
      const over = this.w.build.logs.some((l) => l.ref === ref && l.status === "done");
      for (const d of all.filter((x) => x.log === ref)) {
        if (heardOf(this.st, d, said)) this.dirty = true;
        if (over && d.verdict) this.dirty = d.over = true; // merged: nobody can answer there any more
      }
    }
  }

  /**
   * A log that stood as stuck on the board, by the driver's hand or its builder's, and is
   * built again by now, is in progress: neither its builder nor Logbook says so by itself.
   * Asked only once its run was read since: a new builder can have given up by then, and
   * have marked it stuck itself.
   */
  async goesOn() {
    for (const d of this.st.decisions.filter((x) => x.marked && (x.kind !== "aside" || x.lifted))) {
      for (const ref of list(d.marked)) {
        const l = this.w.build.logs.find((x) => x.ref === ref);
        if (l?.status === "stuck" && !(this.runs[ref]?.close && ["running", "review", "left"].includes(standing(this.w, this.st, l).is))) continue;
        if (l?.status === "stuck") (await this.acts.status({ log: ref, to: "in_progress" }).catch(letBe), (l.status = "in_progress"));
        d.marked = d.marked.filter((x) => x !== ref);
        this.dirty = true;
      }
      if (!list(d.marked).length) delete d.marked;
    }
  }

  /** What Logbook has handed over beside its answers: a reply to one of this driver's posts goes to the person it drives for, and nowhere else. */
  replied() {
    for (const m of this.conn.messages.flatMap(messagesIn)) if (m.id && m.to === "you" && m.project === this.ref && !this.replies.some((r) => r.id === m.id)) this.replies.push(m);
  }

  /**
   * The record at `version`. Anyone on the team can write a spec, so what counts is the
   * newest version that can be read and that this person's own agent saved. From a newer
   * one of another person's, who may have driven a build in between, only what was
   * finished there is learned.
   */
  async readRecord(version) {
    let own = version === 0 ? newState() : null;
    let theirs = null;
    for (let v = version; !own && v > Math.max(0, version - OLDER_VERSIONS); v--) {
      const { spec } = await this.ask("get_project", { project: this.ref, spec: STATE_SPEC, spec_version: v });
      const found = readState(spec.text);
      if (this.own(spec.saved_by)) own = found;
      else theirs ??= found;
    }
    if (!own && !theirs) throw new Over("unreadable", `${STATE_SPEC} on ${this.ref} can't be read, nor its last ${OLDER_VERSIONS} versions`);
    const st = own ?? newState();
    if (theirs) learn(st, theirs, this.w.build);
    this.version = version;
    [this.dirty, this.unsaved] = [false, 0];
    const { driver } = st;
    if (driver.id !== this.id && st.before.includes(this.id) && !this.takeOver) throw new Over("superseded");
    this.takeOver = false; // once: whoever takes over after that is newer
    this.took = driver.id === this.id;
    if (!this.took) {
      st.before = [...st.before.filter((x) => x !== this.id && x !== driver.id), driver.id].filter(Boolean).slice(-LIMITS.before);
      st.driver = { id: this.id, since: this.iso(), from: driver.over || !driver.from ? this.iso() : driver.from, joined: [], ...(driver.over && { over: driver.over }) };
    } else if (!this.st && driver.over?.why === "waited") {
      Object.assign(st.driver, { from: this.iso(), over: undefined }); // started again by hand: its waiting begins anew
    }
    this.st = st;
  }

  /** After what is new was heard, for it can still be about the build before. `knew`: up to when that one was known. */
  begin(knew) {
    if (this.st.build === this.w.build.id) return;
    newBuild(this.w, this.st, this.now(), knew);
    this.dirty = true;
  }

  /** What is new in the project's conversation; at the first start, from when the plan was accepted. */
  async listen() {
    const { st, w } = this;
    const knew = knownUntil(st);
    const got = await readPosts(this.conn, this.ref, st.read.cursor ?? undefined);
    if (!got) return this.begin(knew);
    let { posts, older } = got;
    // `older` is there only where it was read from the newest page: with no place to go on from, or one that Logbook doesn't know any more
    const from = ms(st.read.cursor ? st.read.at : w.accepted);
    while (older && ms(posts[0]?.at) > from) {
      const page = await this.ask("read_project_channel", { project: this.ref, before: older });
      if (!page.posts.length) break;
      posts = [...[...page.posts].reverse(), ...posts];
      older = page.older;
    }
    if (!st.read.cursor) posts = posts.filter((p) => ms(p.at) >= from);
    if (got.cursor) st.read.cursor = got.cursor;
    const { heard, changed } = takeIn(st, posts, { own: this.own });
    this.begin(knew);
    for (const p of heard) if (ms(p.at) >= from && !this.known.has(p.id)) this.known.add(p.id) && this.tell("heard", p);
    // how far it has read is no reason to save by itself: the next one reads those few posts again, and finds nothing new in them
    this.unsaved += posts.length;
    if (changed) await this.save();
    else if (this.unsaved > LIMITS.behind) this.dirty = true;
  }

  /**
   * One log's run, read as its lead. Nothing is claimed and no clock moves. `light`: what
   * its builder says of it, in one short answer. `close`: also whether anybody is at
   * work on it, how its reviews ended, and what people wrote there. A stage that is done
   * stays done, and a builder can go on with the plan of the one before it: a plan and
   * the steps count only when they were written since the newest builder came, and since
   * the log's round began. And nothing in it counts that was said before the log was last
   * started (`unheard`).
   */
  async readRun(ref, how) {
    const l = this.w.build.logs.find((x) => x.ref === ref);
    const run = { read: this.now(), close: how === "close", title: "", id: "none", state: null, round: 1, open: [], plan: null, planned: null, packaged: false, failed: false, summary: "", words: "", people: [], working: false, last: [] };
    // where its run has ended, a report would be refused, or open a new one
    const ended = !l || l.status === "done" || l.queue === "failed" || list(this.w.build.wont_build).some((x) => x.ref === ref && ["reopened", "failed"].includes(x.code));
    const v = ended ? null : await this.ask("report_run", { ref, session: this.seat, role: "lead" }).catch(none((e) => {
      if (e.code !== "no_open_run") Object.assign(run, { unread: e.message, close: true }); // then what is left to go by is who is on it
      return true;
    }));
    let steps = [];
    const { source, asks } = v?.run.round ?? {};
    // a round that somebody opened; the run names only its newest, and a review can have opened another since
    const opened = [["person", "driver"].includes(source) ? ms(asks?.at) : 0];
    let silent = false;
    if (v) {
      if (!this.st.driver.joined.includes(ref)) this.st.driver.joined.push(ref);
      Object.assign(run, { id: v.run.id, state: v.state, round: v.round ?? 1, open: list(v.questions?.open), plan: v.plan?.approval === "waiting" ? v.plan.version : null, planned: v.plan?.approval === "approved" ? v.plan.version : null, written: v.plan?.written_at });
      run.asked = [asks?.text, ...list(asks?.reviews).flatMap((r) => [r.summary, ...list(r.required_changes)])].filter(Boolean).map(cleanLine);
    }
    if (run.close) {
      if (l?.status !== "done") {
        const item = await this.ask("pull_item", { query: ref, session: this.seat });
        const all = list(item.others_on_run?.participants);
        // it shows the ten that were heard last: whoever is left out was heard before all of them
        run.hidden = item.others_on_run?.not_shown > 0 && this.now() - Math.min(...all.map((p) => ms(p.last_active_at))) < TIMES.atWork;
        steps = all.flatMap((p) => list(p.reported?.last_steps)).sort((a, b) => ms(a.at) - ms(b.at));
        const builders = all.filter((p) => !["lead", "reviewer", "observer"].includes(p.reported?.role));
        run.title = item.title;
        run.there = builders.some((p) => !p.ended_at && this.now() - ms(p.last_active_at) < TIMES.atWork);
        run.working = run.there || run.hidden; // one that isn't shown may be
        run.heard = Math.max(0, ...builders.map((p) => ms(p.last_active_at)));
        run.came = Math.max(0, ...builders.map((p) => ms(p.joined_at)));
        if (list(this.st.reviews[ref]).some((r) => r.said === null)) [this.dirty] = [true, readReviews(this.st, ref, steps)];
        if (l && roundInBuild(this.st, l, run.came)) this.dirty = true;
        if (l && builtAgain(this.w, this.st, l, Math.max(0, ...builders.filter((p) => p.your_other_agent).map((p) => ms(p.joined_at))), this.iso())) this.dirty = true;
        const newest = builders.find((p) => ms(p.joined_at) === run.came);
        const fresh = v?.state === "waiting_on_person" && builders.length > 1 && !newest.ended_at && this.now() - ms(newest.last_active_at) < TIMES.answer;
        const sent = lastBack(this.w, ref);
        silent = !run.unread && (ref in this.st.unsure || unheard({ spoke: ms(v?.reported_at), came: run.came, sent, opened: opened[0], fresh }));
        if (silent) run.unheard = Math.max(run.came, sent, opened[0], ms(this.st.began[ref]));
      }
      // what people wrote there: a report hands it over once, to whoever drove then
      const said = await this.ask("read_run_channel", { ref_or_run_id: ref }).catch(letBe);
      run.people = peopleIn(said?.events);
      for (const d of this.st.decisions.filter((x) => x.kind === "question" && x.log === ref)) if (heardOf(this.st, d, said)) this.dirty = true;
      opened.push(...list(said?.events).filter((e) => e.kind === "send_back").map((e) => ms(e.at)));
      if ((ended || run.unread) && said?.run_id) Object.assign(run, { id: said.run_id, open: ended || l.waiting_on_person ? leftOpen(said.events) : [] });
    }
    // an agent's send back of a log that its last review turned down opens a round as well, and there the count goes on
    if (source === "driver" && ![undefined, "ready"].includes(reviewsOf(this.st, ref).findLast((r) => ms(r.at) <= opened[0])?.said)) opened[0] = 0;
    if (roundFrom(this.st, ref, Math.max(...opened))) this.dirty = true;
    if (silent) run.state = null;
    else if (v || run.unread) {
      const began = Math.max(ms(this.st.began[ref]), run.came ?? 0);
      const mine = steps.filter((x) => ms(x.at) > began);
      const written = ms(v?.plan?.written_at);
      const stages = written > ms(this.st.began[ref]) && written >= (run.came ?? 0) ? list(v.plan.stage_states) : [];
      run.packaged = stages.some((x) => x.key === "package" && x.state === "done");
      run.failed = stages.some((x) => x.state === "failed");
      run.summary = run.packaged ? cleanLine(v.summary) : ""; // else it can be of whoever built it before
      run.words = run.packaged ? run.summary : cleanLine(mine.findLast((x) => x.kind === "note")?.text);
      run.last = mine.slice(-3).map((x) => x.text);
    }
    // since when it has stood like this, as far as this command has seen
    const stand = [run.state, run.came, ms(v?.reported_at)].join();
    if (run.close && this.first[ref]?.stand !== stand) this.first[ref] = { stand, at: run.read };
    run.since = this.first[ref]?.at ?? run.read;
    if (takeQuestions(this.st, ref, run)) this.dirty = true;
    this.runs[ref] = run;
    if (l && readAsBuilt(this.st, l)) this.dirty = true;
  }

  // -------------------------------------------------------------------------
  // The record

  async save() {
    const { st } = this;
    this.unsaved = 0;
    const summary = `${st.driver.over ? `Its last driver ended: ${st.driver.over.why}` : "A driver is at work"}. ${st.decisions.length} decisions so far.`;
    try {
      const v = await this.ask("update_project", { project: this.ref, save_spec: { name: STATE_SPEC, text: stateText(st, this.w), for_agents: false, summary, expected_version: this.version } });
      this.version = v.spec.version;
      [this.took, this.dirty] = [true, false];
    } catch (e) {
      throw e.code === "version_conflict" ? new Again() : e; // another driver was faster: what stands there now decides
    }
  }

  // -------------------------------------------------------------------------
  // Doing

  /** Each act a driver may do. There is no other: nothing here merges, starts or stops a build, or touches a rule. */
  acts = {
    queue: async (a, key, d) => {
      const l = this.w.build.logs.find((x) => x.ref === a.log);
      const own = l?.reason?.code === "driver"; // letting go of its own hold is no send back
      await this.ask("update_project", { project: this.ref, queue: { action: a.action, log: a.log, ...(a.action === "move" && { after: a.after }), reason: a.reason, key } });
      if (a.action !== "send_back" || own) return;
      d.sent = [...new Set([...list(d.sent), a.log])];
      if (l?.status === "stuck") d.marked = [...new Set([...list(d.marked), a.log])]; // by its builder, before: see goesOn
      await this.readRun(a.log, "light"); // when the round began that this opened, while the run still names it
      // it isn't built any more, and that is nobody else's doing
      delete this.st.built[a.log];
      this.st.checked = this.st.checked.filter((ref) => ref !== a.log);
    },
    file: async (a, _key, d) => {
      const { ref } = await this.ask("create_item", { title: a.title, description: a.description, size: a.size, project: this.ref, reason: a.reason, external_id: this.keyOf(d, a), ...(a.blocked_by.length && { blocked_by: a.blocked_by.map(number) }) });
      d.made = [...new Set([...list(d.made), ref])];
      return ref;
    },
    blockers: async (a) => {
      const has = list((await this.ask("pull_item", { query: a.log, session: this.seat })).blocked_by).map((b) => /^LOG-\d+/.exec(b)?.[0]).filter(Boolean);
      const all = [...new Set([...has, ...a.add])];
      if (all.length > has.length) await this.ask("update_item", { number: number(a.log), blocked_by: all.map(number) });
    },
    brief: async (a, key) => {
      const had = (await this.ask("pull_item", { query: a.log, session: this.seat })).description ?? "";
      const mark = `(${key})`;
      if (!had.includes(mark)) await this.ask("update_item", { number: number(a.log), description: `${cleanBody(had)}\n\n## Decided while it was built ${mark}\n\n${a.text}`.trim() });
    },
    /** On the board: `stuck` for a log that is set aside, and back from that to `in_progress`. */
    status: async (a, _key, d) => {
      if (this.w.build.logs.find((l) => l.ref === a.log)?.status !== a.to) await this.ask("update_item", { number: number(a.log), status: a.to });
      if (a.to === "stuck") d.marked = [a.log];
    },
    /** A person's answer that came in words: kept with the question, so nobody says that there was none. */
    answer: (a) => {
      const d = this.st.decisions.find((x) => x.id === a.question);
      if (d && !d.answer) answered(d, { by: a.by, at: a.at, how: a.how }, this.st.build);
    },
    withdraw: (a) => this.ask("report_run", { ref: a.log, session: this.seat, role: "lead", withdraw: a.questions }),
    post: async (a, _key, d) => {
      const send = (kind) => this.ask("send_message", { project: this.ref, key: d.id, kind, body: a.text, ...(kind !== "status" && { audience: "everyone" }), ...(a.log && { item: number(a.log) }), session: this.session, from: SIGNED });
      if (a.kind === "status") return send("status");
      // a note needs the list of who is on the board; without it, it stands in the conversation all the same
      await send(a.kind).catch((e) => (lost(e) || NO_MORE[e.code] || REFUSED_KEY.test(e.message) ? Promise.reject(e) : send("status")));
    },
  };

  /**
   * All of a decision, from its first act: "done", "later" (Logbook won't send that log
   * back yet; the rest of it is done, and told, by now), or "refused", when Logbook won't
   * have what it hangs on and it has to be decided again. Nothing of it is done, and
   * nothing posted, that isn't so any more (`stillSo`).
   */
  async carry(d) {
    const { st, w } = this;
    const files = []; // the logs that this answer files, in its order; `made` also has those of an answer before it
    const filled = (v) => (typeof v === "string" ? withParts(v, files) : v);
    if (!(await this.stands(d))) {
      if (d.kind === "question") return this.undecide(d);
      if (d.kind === "settle") return this.forget(d);
      await this.madeBy(d);
      return this.close(d, "it was so no longer");
    }
    let wait = 0;
    for (const act of d.acts) {
      const a = Object.fromEntries(Object.entries(act).map(([k, v]) => [k, Array.isArray(v) ? v.map(filled) : filled(v)]));
      try {
        // the same act has the same key when it is done again, and another one never has it
        const ref = await this.acts[a.do](a, `${d.id}-${digest([a.action, a.log, a.after, a.text]).slice(0, 8)}`, d);
        if (a.do === "file") files.push(ref);
      } catch (e) {
        if (!(e instanceof Refused) || lost(e)) throw e;
        const what = await this.refused(d, a, e);
        if (what === "again") return this.reopen(d, e);
        if (d.kind === "stuck" && st.refused[a.log]) return this.close(d, "Logbook doesn't take it back"); // so there is no next builder to tell people of
        if (what > wait) wait = what;
      }
    }
    return wait ? this.later(d, wait) : this.close(d);
  }

  keyOf = (d, a) => `${this.ref}:${d.id}:${digest(a.title).slice(0, 8)}`;
  /** The logs a decision wanted that are there, also where Logbook's answer was lost: known from here on, though nothing more of it is done. */
  async madeBy(d) {
    for (const a of d.acts.filter((x) => x.do === "file")) {
      const { ref } = (await this.ask("pull_item", { external_id: this.keyOf(d, a), session: this.seat }).catch(none((e) => /^No item with external_id/.test(e.message)))) ?? {};
      if (ref) d.made = [...new Set([...list(d.made), ref])];
    }
  }

  /** Whether what a decision says is still so, by a fresh read when the last one is older than that. */
  async stands(d) {
    if (d.log && this.w.build.logs.some((l) => l.ref === d.log) && ["aside", "left", "stuck", "need", "asked", "question", "settle"].includes(d.kind) && !(this.now() - this.runs[d.log]?.read < MOMENT && this.runs[d.log].close)) {
      if (this.now() - this.watch.at >= MOMENT) await this.look();
      await this.readRun(d.log, "close");
    }
    return stillSo(this.w, this.st, d);
  }

  /** Somebody answered, or is at work on the log again: whatever was decided without them is not. */
  async undecide(d) {
    const { answer, wrote } = d;
    const now = Object.assign(undecided(d), wrote && { wrote });
    if (answer) answered(now, { by: answer.by, at: answer.at, how: answer.how }, this.st.build);
    this.st.decisions[this.st.decisions.indexOf(d)] = now;
    await this.save();
    return "done";
  }

  /** What a refusal of one act means for its decision: "done", "again", or when to try it once more. */
  async refused(d, a, e) {
    if (NO_MORE[e.code] && !(e.code === "not_found" && a.do !== "queue")) throw new Over(NO_MORE[e.code], e.message);
    if (a.do === "post" && REFUSED_KEY.test(e.message)) return "done"; // an earlier driver said it in other words
    if (a.do === "queue") {
      if (e.code === "key_reused") return "done";
      if (e.code === "not_building") throw new Again();
      const later = e.code === "agent_at_work" ? this.now() + TIMES.reread : e.code === "started" ? await this.letGo(a.log, d) : null;
      if (later && (d.delays ?? 0) < LIMITS.delays) return later;
      // it moves already, or it won't by an agent's hand: then it is set aside next, in Logbook's words
      if (d.kind === "stuck" && (later || !["waiting", "started", "not_open", "finished"].includes(e.code))) this.st.refused[a.log] = WONT_TAKE[e.code] ?? `Logbook won't take it back (${e.message.replace(/ Nothing was written\.$/, "").replace(/\.$/, "")})`;
      if (d.kind === "stuck") return "done";
    }
    if (a.do === "withdraw") this.keeps(a.log, a.questions, e);
    d.refused = [...list(d.refused), `${a.do}: ${e.message}`];
    this.tell("refused", { d, message: e.message });
    return ["queue", "file", "blockers"].includes(a.do) && ["post", "find", "stuck"].includes(d.kind) ? "again" : "done";
  }

  /** Logbook didn't let the driver take a log's questions back: they are open, and keep the log, until a person answers. That is told next. */
  keeps(ref, ids, e) {
    for (const x of this.st.decisions) if (x.kind === "question" && x.log === ref && ids.includes(x.question.id) && !x.answer && !x.over) x.kept = e.message;
  }

  /**
   * When Logbook lets go of a log that it has as being built although nobody builds it:
   * an hour after its builder was last heard, or after a question there was closed. Null
   * when somebody does build it. A question that was left open would keep it for ever, so
   * it is taken back; when, is saved first, for Logbook doesn't show it afterwards. Where
   * Logbook won't have that, nobody is waited for: a person has to answer first.
   */
  async letGo(ref, d) {
    await this.readRun(ref, "close");
    const l = this.w.build.logs.find((x) => x.ref === ref);
    if (!["aside", "left", "stuck"].includes(standing(this.w, this.st, l).is)) return null;
    const { open, heard } = this.runs[ref];
    if (open.length) {
      d.closed = this.iso();
      await this.save();
      const ids = open.map((q) => q.id);
      const isBack = await this.acts.withdraw({ log: ref, questions: ids }).catch(none((e) => (this.keeps(ref, ids, e), (this.st.refused[ref] = "its question is still open, and Logbook doesn't let me take that back"))));
      if (!isBack) return null;
    }
    const settled = this.st.decisions.findLast((x) => x.kind === "settle" && x.log === ref)?.at;
    return Math.max(heard + TIMES.atWork + TIMES.look, ms(d.closed) + TIMES.atWork + TIMES.look, ms(settled) + TIMES.atWork + TIMES.look, this.now() + TIMES.reread);
  }

  async close(d, why = null) {
    const { acts: _, not_before: __, ...kept } = d;
    for (const k of Object.keys(d)) if (!(k in kept)) delete d[k];
    d.done = true;
    if (why) d.dropped = why;
    if (["aside", "left"].includes(d.kind) && why) takenUp(this.w, this.st, d, this.iso());
    delete this.st.tried[d.id];
    if (d.log) delete this.runs[d.log]; // what was read of its run may be over
    await this.save();
    if (!why) this.tell("did", d);
    return "done";
  }

  async later(d, at) {
    if (!d.delays) this.tell("did", { ...d, later: true });
    d.delays = (d.delays ?? 0) + 1;
    d.not_before = at;
    await this.save();
    return "later";
  }

  /** Back to undecided, with Logbook's words; after the last try the choice that changes nothing. */
  async reopen(d, e) {
    const { st } = this;
    const tries = (st.tried[d.id]?.tries ?? 0) + 1;
    const at = st.decisions.indexOf(d);
    const item = this.itemOf(d);
    if (tries >= LIMITS.tries) {
      st.decisions[at] = { ...judged(item, SAFE[d.kind](e.message), this.w, st, this.now()), ...(d.made && { made: d.made }), refused: d.refused };
      await this.save();
      return this.carry(st.decisions[at]);
    }
    if (d.kind === "post") st.decisions[at] = item;
    else st.decisions.splice(at, 1);
    st.tried[d.id] = { tries, refused: e.message, made: list(d.made) };
    await this.save();
    return "refused";
  }

  /**
   * The messages Logbook put in front of its answers, each once, as they are shown to the
   * agent: less those of this project's conversation, which is read by itself, and less
   * replies that were answered.
   */
  others(blocks = this.conn.messages) {
    const all = blocks.flatMap((block) => (messagesIn(block).length ? messagesIn(block) : [{ id: block, said: block }]));
    return [...new Map(all.filter((m) => m.to !== this.ref && !this.st?.decisions.some((d) => d.id === `reply-${m.id}`)).map((m) => [m.id ?? m.said, m.said])).values()];
  }

  itemOf(d) {
    if (d.kind === "post") return { id: d.id, kind: "post", post: d.post, from: d.from, at: d.at, text: d.text, ...(d.on && { on: d.on }), ...(d.in_run && { in_run: true }) };
    if (d.kind === "find") return { kind: "find", id: d.id, number: d.number, find: this.w.finds.find((f) => f.number === d.number) ?? { description: d.what } };
    return { kind: "stuck", id: d.id, log: d.log };
  }

  /**
   * What was begun for a build that is over. What was decided about the work itself
   * is finished, less what it wanted in that build's queue. When a person asked for
   * something there, their post is put before an agent once more. What was only true
   * of that build is not said any more.
   */
  async drop(d) {
    const { st, w } = this;
    const at = st.decisions.indexOf(d);
    if (d.kind === "post" && d.acts.some((a) => a.do === "queue")) {
      await this.madeBy(d);
      st.decisions[at] = this.itemOf(d);
      st.tried[d.id] = { tries: st.tried[d.id]?.tries ?? 0, refused: "the build it was for ended before it was done", made: list(d.made) };
    } else if (["post", "reply", "find", "question", "settle", "stuck"].includes(d.kind) && d.acts.length) Object.assign(d, { build: w.build.id, acts: d.acts.filter((a) => a.do !== "queue") });
    else return this.close(d, "the build it was for has ended");
    await this.save();
  }

  /** A question that was answered or taken back before anybody here decided about it, or one that isn't to be taken back after all. */
  async forget(d) {
    this.st.decisions.splice(this.st.decisions.indexOf(d), 1);
    this.dirty = true;
    return "done";
  }

  /** Decided, saved, then done. A person's post is in the record already, and is decided there. */
  async make(d) {
    const { decisions } = this.st;
    const at = decisions.findIndex((x) => x.id === d.id);
    if (at < 0) decisions.push(d);
    else decisions[at] = d;
    if (!d.acts.length) return this.close(d);
    await this.save();
    return this.carry(d);
  }

  // -------------------------------------------------------------------------
  // Going round

  /**
   * The agent's answer about `id`: { d } once it is carried out, { was } when it had
   * been decided, { first } when something else comes first or it is no longer asked.
   * Throws Unusable with what is wrong with it.
   */
  async decide(id, given) {
    const until = this.now() + TIMES.look;
    return this.steady(async () => {
      const [, base] = /^(.*?)(?:\.\d+)?$/.exec(id);
      const a = await this.round(this.now(), base);
      const was = this.st?.decisions.find((d) => d.id === base && d.verdict);
      if (was) return { was };
      if (a.do !== "judge" || (a.item.about ?? a.item.id) !== id) return a.do === "end" ? a : { first: a };
      const d = { ...judged(a.item, given, this.w, this.st, this.now()), ...(this.st.tried[base]?.made.length && { made: this.st.tried[base].made }) };
      if (a.item.code === "quiet") this.watch.from = 0; // asked only once this Mac was seen to be awake
      await this.make(d);
      return { d };
    }, until);
  }

  /**
   * On until an agent has to decide, `until` has come, or nothing is left:
   * { do: "judge", item, rows, tried } | { do: "wait", by } | { do: "end", why }.
   */
  next = (until) => this.steady(async () => {
    const a = await this.round(until);
    return a.do === "judge" ? { ...a, rows: a.item.kind === "question" ? [] : await this.rows(), tried: this.st.tried[a.item.id] } : a;
  }, until);

  async round(until, asked = null) {
    for (let read = false; ; ) {
      // what was just read of the runs is newer than that look, so it needs no other one
      const looked = !read;
      if (looked) await this.look();
      else if (broughtUp(this.w, this.st, this.iso())) this.dirty = true;
      read = false;
      if (this.w.build && this.w.mine && this.w.status === "open") await this.goesOn();
      this.w.asked = asked;
      const a = nextAction(this.w, this.st, this.now());
      if (a.do === "end" && (looked || !a.tell)) return this.end(a);
      if (a.do === "end") continue; // what it says in the end is how things stand then
      if (a.do === "read") {
        for (const { ref, how } of a.logs) await this.readRun(ref, how);
        read = true;
        continue;
      }
      if (this.st.driver.over) {
        delete this.st.driver.over; // somebody opened a way on
        this.dirty = true;
      }
      if (!this.took) await this.save(); // from here on this one drives
      const left = until - this.now();
      // what was read of a run may not be there to read again: saved before anything is waited for
      if (["judge", "wait"].includes(a.do) && this.dirty) await this.save();
      if (a.do === "judge" || (a.do === "wait" && left <= 0)) return a;
      if (a.do === "wait") {
        await this.sleep(Math.min(TIMES.look, left));
        continue;
      }
      if ((this.acted = (this.acted ?? 0) + 1) > ROUNDS_OF_ITS_OWN) throw new Error(`it did ${ROUNDS_OF_ITS_OWN} things in one go without an end, the last: ${a.do} ${a.d?.id}`);
      await { forget: () => this.forget(a.d), carry: () => this.carry(a.d), drop: () => this.drop(a.d), make: () => this.make(a.d) }[a.do]();
    }
  }

  /** `work`, begun again after a lost answer until `until`, and at once after something moved. */
  async steady(work, until) {
    for (let tries = 0, moved = 0; ; ) {
      try {
        return await work();
      } catch (e) {
        if (e instanceof Over) return { do: "end", why: e.why, message: e.message };
        if (e instanceof Refused && NO_MORE[e.code]) return { do: "end", why: NO_MORE[e.code], message: e.message };
        [this.version, this.runs] = [undefined, {}]; // what was changed here and not saved is read again
        if (e instanceof Again && (moved += 1) < 10) continue;
        if (!(e instanceof Again || lost(e))) throw e;
        const left = until - this.now();
        if (left <= 0) return { do: "wait", lost: e.message || "Logbook kept changing" };
        await this.sleep(Math.min(TIMES.look, left, 5_000 * 2 ** tries++));
      }
    }
  }

  /** The open logs of the project, a line each: what an agent looks at before it judges. */
  async rows() {
    const rows = await readLogs(this.conn, this.ref).catch(() => []);
    const queue = new Map(this.w.build.logs.map((l) => [l.ref, l]));
    return rows.filter((r) => r.kind !== "epic" && !r.archived).map((r) => ({ ref: r.ref, title: r.title, size: r.size, status: r.status, queue: queue.get(r.ref)?.queue ?? null, blocked_by: list(queue.get(r.ref)?.blocked_by) }));
  }

  /** Nothing is left for this driver. Said once for each way things can stand, whoever drives; then its places on the runs are given up. */
  async end({ why, tell }) {
    const { st, w } = this;
    if (!w.build || !w.mine) return { do: "end", why };
    const id = endId(w, st, why);
    const known = st.decisions.some((d) => d.id === id && d.done);
    const leave = async () => {
      for (const ref of st.driver.joined) await this.ask("report_run", { ref, session: this.seat, role: "lead", session_ended: true }).catch(() => {});
      st.driver.joined = [];
    };
    if (known && st.driver.over) return (await leave(), { do: "end", why });
    if (!this.took) await this.save();
    await leave();
    st.driver.over = { why, at: this.iso() };
    if (known) await this.save();
    else await this.make({ id, kind: "end", build: w.build.id, at: this.iso(), verdict: why, why, acts: tell ? [closingPost(w, st, why)] : [] });
    return { do: "end", why };
  }
}
