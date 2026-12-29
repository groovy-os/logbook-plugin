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
import { LIMITS, SAFE, SIGNED, STATE_SPEC, TIMES, closingPost, endId, judged, learn, newBuild, newState, nextAction, peopleIn, readState, stateText, takeIn, takenUp } from "./project-rules.mjs";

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
/** How much of a note is kept, to know it by when it is handed back. */
const SAID = 60;

const list = (v) => (Array.isArray(v) ? v : []);
const ms = (iso) => Date.parse(iso ?? "") || 0;
const number = (ref) => Number(ref.replace("LOG-", ""));

export class Driver {
  /** `conn`: from logbook-call.mjs. `session`: this agent's own id, of which only a fingerprint is kept. */
  constructor({ conn, ref, session, now = Date.now, sleep = (time) => new Promise((done) => setTimeout(done, time)), tell = () => {}, takeOver = false }) {
    Object.assign(this, { conn, ref, session, now, sleep, tell, takeOver, id: digest(`driver:${session}`).slice(0, 12), version: undefined, st: null, w: null, runs: {}, dirty: false, known: new Set() });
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
    this.w = { ref: p.ref, title: p.title, status: p.status, done_statement: p.done_statement ?? "", finds: list(p.finds), accepted: p.plan?.accepted?.at ?? null, build: p.build ?? null, mine: this.isMine(p.build?.owner), runs: this.runs, watched: now - this.watch.from };
    if (!p.build || !this.w.mine) return;
    p.build.logs ??= [];
    if (this.version !== at) await this.readRecord(at);
    if (p.status !== "open") return;
    // before what is new is heard: it can have failed again since it was taken up
    for (const d of takenUp(this.w, this.st)) {
      d.lifted = true;
      delete this.st.failed[d.log];
      this.dirty = true;
    }
    await this.listen();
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
    this.dirty = false;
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

  /** After what is new was heard, for it can still be about the build before. */
  begin() {
    if (this.st.build === this.w.build.id) return;
    newBuild(this.w, this.st);
    this.dirty = true;
  }

  /** What is new in the project's conversation; at the first start, from when the plan was accepted. */
  async listen() {
    const { st, w } = this;
    const got = await readPosts(this.conn, this.ref, st.read.cursor ?? undefined);
    if (!got) return this.begin();
    let { posts, older } = got;
    if (!st.read.cursor) {
      while (older && ms(posts[0]?.at) > ms(w.accepted)) {
        const page = await this.ask("read_project_channel", { project: this.ref, before: older });
        if (!page.posts.length) break;
        posts = [...[...page.posts].reverse(), ...posts];
        older = page.older;
      }
      posts = posts.filter((p) => ms(p.at) >= ms(w.accepted));
    }
    if (got.cursor && got.cursor !== st.read.cursor) [st.read.cursor, this.dirty] = [got.cursor, true];
    const { heard, changed } = takeIn(st, posts, { own: this.own });
    this.begin();
    for (const p of heard) if (!this.known.has(p.id)) this.known.add(p.id) && this.tell("heard", p);
    if (changed) await this.save();
  }

  /** One log's run read closely, as its lead: whether anybody is at work on it, its round, its questions, what people wrote in it. Nothing is claimed and no clock moves. */
  async readRun(ref) {
    const item = await this.ask("pull_item", { query: ref, session: this.session });
    const at = list(item.others_on_run?.participants).filter((p) => !["lead", "reviewer", "observer"].includes(p.reported?.role));
    const here = at.filter((p) => !p.ended_at && this.now() - ms(p.last_active_at) < TIMES.atWork);
    const run = { read: this.now(), title: item.title, id: "none", state: null, round: 1, reviews: 0, open: [], plan: null, people: [], working: here.length > 0, last: at.flatMap((p) => list(p.reported?.last_steps)).sort((a, b) => ms(a.at) - ms(b.at)).slice(-3).map((s) => s.text) };
    // where its run has ended, a report would open a new one
    const ended = this.w.build.logs.some((l) => l.ref === ref && l.queue === "failed") || list(this.w.build.wont_build).some((x) => x.ref === ref && ["reopened", "failed"].includes(x.code));
    const v = ended ? null : await this.ask("report_run", { ref, session: this.session, role: "lead" }).catch((e) => {
      if (e instanceof Refused && !NO_MORE[e.code]) return null;
      throw e;
    });
    if (v) {
      if (!this.st.driver.joined.includes(ref)) this.st.driver.joined.push(ref);
      const { round } = v.run;
      Object.assign(run, { id: v.run.id, state: v.state, round: v.round ?? 1, reviews: v.steps?.by_kind?.review ?? 0, open: list(v.questions?.open), plan: v.plan?.approval === "waiting" ? v.plan.version : null });
      run.asked = [round?.asks?.text, ...list(round?.asks?.reviews).flatMap((r) => [r.summary, ...list(r.required_changes)])].filter(Boolean).map(cleanLine);
    }
    // what people wrote there: a report hands it over once, to whoever drove then
    run.people = peopleIn((await this.ask("read_run_channel", { ref_or_run_id: ref }).catch((e) => {
      if (e instanceof Refused && !NO_MORE[e.code] && !lost(e)) return {};
      throw e;
    })).events);
    this.runs[ref] = run;
  }

  // -------------------------------------------------------------------------
  // The record

  async save() {
    const { st } = this;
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
    queue: (a, key) => this.ask("update_project", { project: this.ref, queue: { action: a.action, log: a.log, ...(a.action === "move" && { after: a.after }), reason: a.reason, key } }),
    file: async (a, _key, d) => {
      const { ref } = await this.ask("create_item", { title: a.title, description: a.description, size: a.size, project: this.ref, reason: a.reason, external_id: `${this.ref}:${d.id}:${digest(a.title).slice(0, 8)}`, ...(a.blocked_by.length && { blocked_by: a.blocked_by.map(number) }) });
      d.made = [...new Set([...list(d.made), ref])];
    },
    blockers: async (a) => {
      const has = list((await this.ask("pull_item", { query: a.log, session: this.session })).blocked_by).map((b) => /^LOG-\d+/.exec(b)?.[0]).filter(Boolean);
      const all = [...new Set([...has, ...a.add])];
      if (all.length > has.length) await this.ask("update_item", { number: number(a.log), blocked_by: all.map(number) });
    },
    brief: async (a, key) => {
      const had = (await this.ask("pull_item", { query: a.log, session: this.session })).description ?? "";
      const mark = `(${key})`;
      if (!had.includes(mark)) await this.ask("update_item", { number: number(a.log), description: `${cleanBody(had)}\n\n## Decided while it was built ${mark}\n\n${a.text}`.trim() });
    },
    stuck: async (a, _key, d) => {
      if (this.w.build.logs.find((l) => l.ref === a.log)?.status !== "stuck") await this.ask("update_item", { number: number(a.log), status: "stuck" });
      d.marked = true;
    },
    withdraw: (a) => this.ask("report_run", { ref: a.log, session: this.session, role: "lead", withdraw: a.questions }),
    post: async (a, _key, d) => {
      const send = (kind) => this.ask("send_message", { project: this.ref, key: d.id, kind, body: a.text, ...(kind !== "status" && { audience: "everyone" }), ...(a.log && { item: number(a.log) }), session: this.session, from: SIGNED });
      if (a.kind === "status") return send("status");
      d.said = cleanLine(a.text).slice(0, SAID); // Logbook hands a note to this person's other agents, and can't tell this script from one
      // a note needs the list of who is on the board; without it, it stands in the conversation all the same
      await send(a.kind).catch((e) => (lost(e) || NO_MORE[e.code] || REFUSED_KEY.test(e.message) ? Promise.reject(e) : send("status")));
    },
  };

  /**
   * All of a decision, from its first act: "done", "later" (somebody is at work there
   * still), or "refused", when Logbook won't have what it hangs on and it has to be
   * decided again.
   */
  async carry(d) {
    const { st, w } = this;
    const filled = (v) => (typeof v === "string" ? v.replace(/\{(\d)\}/g, (_, n) => list(d.made)[n - 1] ?? "a new log") : v);
    // The log may have been taken up by somebody since this was decided.
    if (d.kind === "aside" && !w.build.logs.some((l) => l.ref === d.log && !["waiting", "claimed", "running"].includes(l.queue) && l.status !== "done")) {
      delete st.failed[d.log];
      return this.close(d, "somebody took it up again");
    }
    for (const act of d.acts) {
      const a = Object.fromEntries(Object.entries(act).map(([k, v]) => [k, Array.isArray(v) ? v.map(filled) : filled(v)]));
      try {
        // the same act has the same key when it is done again, and another one never has it
        await this.acts[a.do](a, `${d.id}-${digest([a.action, a.log, a.after, a.text]).slice(0, 8)}`, d);
      } catch (e) {
        if (!(e instanceof Refused) || lost(e)) throw e;
        const what = this.refused(d, a, e);
        if (what === "done") continue;
        if (what === "later") return this.later(d);
        if (what === "again") return this.reopen(d, e);
      }
    }
    return this.close(d);
  }

  /** What a refusal of one act means for its decision. */
  refused(d, a, e) {
    if (NO_MORE[e.code] && !(e.code === "not_found" && a.do !== "queue")) throw new Over(NO_MORE[e.code], e.message);
    if (a.do === "post" && REFUSED_KEY.test(e.message)) return "done"; // an earlier driver said it in other words
    if (a.do === "queue") {
      if (e.code === "key_reused") return "done";
      if (e.code === "not_building") throw new Again();
      if (e.code === "agent_at_work" && (d.delays ?? 0) < LIMITS.delays) return "later";
      // it moves already, or it won't by an agent's hand: then it is set aside next, in Logbook's words
      if (d.kind === "stuck" && !["waiting", "started", "not_open", "finished"].includes(e.code)) this.st.failed[a.log] = WONT_TAKE[e.code] ?? `Logbook won't take it back (${e.message.replace(/ Nothing was written\.$/, "").replace(/\.$/, "")})`;
      if (d.kind === "stuck") return "done";
    }
    d.refused = [...list(d.refused), `${a.do}: ${e.message}`];
    this.tell("refused", { d, message: e.message });
    return ["queue", "file", "blockers"].includes(a.do) && ["post", "find", "stuck"].includes(d.kind) ? "again" : "done";
  }

  async close(d, why = null) {
    const { acts: _, not_before: __, ...kept } = d;
    for (const k of Object.keys(d)) if (!(k in kept)) delete d[k];
    d.done = true;
    if (why) d.dropped = why;
    if (d.kind === "aside" && why) d.lifted = true;
    delete this.st.tried[d.id];
    if (d.log) delete this.runs[d.log]; // what was read of its run may be over
    await this.save();
    if (!why) this.tell("did", d);
    return "done";
  }

  async later(d) {
    d.delays = (d.delays ?? 0) + 1;
    d.not_before = this.now() + TIMES.reread;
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
      st.decisions[at] = { ...judged(item, SAFE[d.kind], this.w, st, this.now()), ...(d.made && { made: d.made }), refused: d.refused };
      await this.save();
      return this.carry(st.decisions[at]);
    }
    if (d.kind === "post") st.decisions[at] = item;
    else st.decisions.splice(at, 1);
    st.tried[d.id] = { tries, refused: e.message, made: list(d.made) };
    await this.save();
    return "refused";
  }

  /** Messages Logbook put in front of an answer, less this driver's own notes; "" when there are no others. */
  others(block) {
    const own = list(this.st?.decisions).map((d) => d.said).filter(Boolean);
    const parts = block.split(/\n(?:\s*\n)+/);
    const others = parts.filter((p) => !own.some((said) => cleanLine(p).includes(said)));
    return others.length < parts.length && !others.some((p) => / → .* ago/.test(p)) ? "" : others.join("\n\n");
  }

  itemOf(d) {
    if (d.kind === "post") return { id: d.id, kind: "post", post: d.post, from: d.from, at: d.at, text: d.text, ...(d.on && { on: d.on }) };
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
      // a log of it may be there, and only the answer was lost: asked for again it is the same one, and known from here on
      for (const a of d.acts.filter((x) => x.do === "file")) await this.acts.file(a, null, d).catch((e) => (!(e instanceof Refused) || lost(e) || NO_MORE[e.code] ? Promise.reject(e) : null));
      st.decisions[at] = this.itemOf(d);
      st.tried[d.id] = { tries: st.tried[d.id]?.tries ?? 0, refused: "the build it was for ended before it was done", made: list(d.made) };
    } else if (["post", "find", "question", "settle", "stuck"].includes(d.kind) && d.acts.length) Object.assign(d, { build: w.build.id, acts: d.acts.filter((a) => a.do !== "queue") });
    else return this.close(d, "the build it was for has ended");
    await this.save();
  }

  /** Decided, saved, then done. A person's post is in the record already, and is decided there. */
  async make(d) {
    const { decisions } = this.st;
    const at = decisions.findIndex((x) => x.id === d.id);
    if (at < 0) decisions.push(d);
    else decisions[at] = d;
    if (d.acts.length) await this.save();
    return d.acts.length ? this.carry(d) : this.close(d);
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
    for (;;) {
      await this.look();
      this.w.asked = asked;
      const a = nextAction(this.w, this.st, this.now());
      if (a.do === "end") return this.end(a);
      if (this.st.driver.over) {
        delete this.st.driver.over; // somebody opened a way on
        this.dirty = true;
      }
      if (!this.took) await this.save(); // from here on this one drives
      const left = until - this.now();
      if (a.do === "judge" || (a.do === "wait" && left <= 0)) {
        if (this.dirty) await this.save();
        return a;
      }
      if (a.do === "wait") {
        await this.sleep(Math.min(TIMES.look, left));
        continue;
      }
      if (a.do !== "read" && (this.acted = (this.acted ?? 0) + 1) > ROUNDS_OF_ITS_OWN) throw new Error(`it did ${ROUNDS_OF_ITS_OWN} things in one go without an end, the last: ${a.do} ${a.d?.id ?? a.ref}`);
      await { read: () => this.readRun(a.ref), carry: () => this.carry(a.d), drop: () => this.drop(a.d), make: () => this.make(a.d) }[a.do]();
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
        this.version = undefined; // what was changed here and not saved is read again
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
    if (known && st.driver.over) return { do: "end", why };
    if (!this.took) await this.save();
    for (const ref of st.driver.joined) await this.ask("report_run", { ref, session: this.session, role: "lead", session_ended: true }).catch(() => {});
    st.driver.joined = [];
    st.driver.over = { why, at: this.iso() };
    if (known) await this.save();
    else await this.make({ id, kind: "end", build: w.build.id, at: this.iso(), verdict: why, why, acts: tell ? [closingPost(w, st, why)] : [] });
    return { do: "end", why };
  }
}
