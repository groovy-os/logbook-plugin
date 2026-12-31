// Every change of state a driver goes through, one call at a time, and what it can read
// after each. Played twice: on a real Logbook, which gave recorded-changes.json, and on
// the project in memory; project-tools.test.mjs holds the second to the first.
//
// Between two things a builder does there is time, and a driver looks in between. So
// nothing is lumped together here: what the app does to start a builder is three calls,
// and what the builder says first comes minutes later, or never.
//
//   steps   [name, what happens]. `on`: { tool(name, args, who), act(name, args) } of
//           either Logbook; `act` is a person, the app, or time that passes
//   seen    what a driver can read then. A time stands there as the number of the change
//           in which it was written, so a real one and an invented one can be compared

const HOUR = 70;
const tool = (name, args, who) => (on) => on.tool(name, args, who);
const act = (name, args = {}) => (on) => on.act(name, args);
const says = (session, more, who, log = "LOG-1") => tool("report_run", { ref: log, session, ...more }, who);
const back = (key, log = "LOG-1") => tool("update_project", { project: "PRJ-4", queue: { action: "send_back", log, reason: "Show the empty page.", key } });
const queue = (action, key) => tool("update_project", { project: "PRJ-4", queue: { action, log: "LOG-1", reason: "Asked for in the project.", key } });
const verdict = (round, to) => says("rev", { role: "reviewer", review: { round, verdict: to, summary: "Read.", ...(to !== "pass" && { required_changes: ["Show the empty page."] }) } });
/** The same as whoever dispatched the reviewer records it, with the commit that was read. */
const found = (round, to) => ({ review: { round, verdict: to, summary: "From the reviewer of PR #34: read.", ...(to !== "pass" && { required_changes: ["Show the empty page."] }), commit: "0123456789abcdef0123456789abcdef01234567" } });
const note = (text, key) => ({ steps: [{ kind: "note", text, key }] });
/** What the app does to start the next builder, and that builder's own claim. */
const starts = (session, log = "LOG-1") => [
  [`the app takes ${log} (${session})`, act("take")],
  [`it opens a session on it (${session})`, act("open", { log, session })],
  [`it says that it started (${session})`, act("went", { log })],
  [`the builder claims it (${session})`, tool("pull_item", { query: log, claim: true, session })],
];
const begins = (session, log) => [...starts(session, log), [`its first report (${session})`, says(session, { state: "working" }, undefined, log)]];
const givesUp = (session, words) => [`it gives up (${session})`, says(session, { state: "waiting_on_person", ...note(words, `LOG-1:note:${session}`), session_ended: true })];
const asks = (session, id) => [`it asks (${id})`, says(session, { questions: [{ id, question: "Which currency?", options: ["Euro", "Own"], recommended: "Euro" }] })];
/** A log looked up by the key it was filed with: its ref, or what is said when there is none. */
const findsBy = (key) => async (on) => {
  const v = await on.tool("pull_item", { external_id: key, session: "drv" });
  return { says: v.ref ?? v };
};
const later = [`more than an hour passes`, act("later", { minutes: HOUR })];
const ready = (session) => [`it is ready (${session})`, says(session, { state: "ready_for_review", session_ended: true })];

export const STORIES = [
  { name: "from Go to the end", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), asks("b1", "cur"), ["it carries on", says("b1", { state: "working", ...note("The page is there.", "LOG-1:note:page") })],
    ["a person answers", act("answer", { log: "LOG-1", id: "cur" })], ["it carries on once more", says("b1", { state: "working" })],
    ["a review is reported as a step", says("b1", { steps: [{ kind: "review", key: "LOG-1:review:pr34:round1", text: "Review round 1 of PR #34: READY FOR HUMAN REVIEW, 0 blocking findings." }] })],
    ready("b1"), ["the log is merged", act("merge", { log: "LOG-1" })], ["a person writes afterwards", act("post", { body: "Make the list longer.", who: "bo" })],
  ] },
  { name: "it gives up, and is started again", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), givesUp("b1", "Say what the list shows."), ["it is marked stuck", tool("update_item", { number: 1, status: "stuck" })],
    ["sent back at once", back("k1")], later, ["sent back", back("k2")], ...begins("b2"), ["it is in progress again", tool("update_item", { number: 1, status: "in_progress" })], givesUp("b2", "Say it again."), later,
    ["a person resumes it", act("resume", { log: "LOG-1" })], ["the app takes it", act("take")], ["sent back just then", back("k3")], ["it says that it started, with no session of its own", act("went", { log: "LOG-1" })],
    ["the builder claims it", tool("pull_item", { query: "LOG-1", claim: true, session: "b3" })], ["its first report is a step, and no state", says("b3", note("Reads the brief.", "LOG-1:note:b3"))], ["and then its state", says("b3", { state: "working" })],
    ["a part of it is filed", tool("create_item", { title: "A part of it", description: "The empty page.", size: "S", project: "PRJ-4", reason: "Too much for one log.", external_id: "PRJ-4:stuck-1:part" })],
    ["that part is looked up by its key", findsBy("PRJ-4:stuck-1:part")], ["one that was never filed is looked up", findsBy("PRJ-4:stuck-2:part")],
  ] },
  { name: "three send backs, and a fourth", logs: 1, steps: [
    ["Go", act("go")], ...[1, 2, 3].flatMap((n) => [...begins(`b${n}`), later, [`sent back, ${n}`, back(`k${n}`)]]), ...begins("b4"), later, ["sent back, 4", back("k4")],
    ["a person resumes it", act("resume", { log: "LOG-1" })], ...begins("b5"), later, ["sent back, 5", back("k5")],
  ] },
  { name: "verdicts, up to the cap", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), ready("b1"), ["round 1 asks for changes", verdict(1, "changes_requested")], ["sent back, 1", back("k1")],
    ...begins("b2"), ready("b2"), ["round 2 asks for changes", verdict(2, "changes_requested")], ["sent back at once", back("k2")], later, ["sent back, 2", back("k2b")],
    ...begins("b3"), ready("b3"), ["round 3 asks for changes", verdict(3, "changes_requested")],
    ["a person sends it back", act("sendBack", { log: "LOG-1", round: 3, note: "Once more." })], ...begins("b4"), ready("b4"), ["round 4 passes", verdict(4, "pass")],
    ["sent back by an agent, although it is ready", back("k3")], ...starts("b5"), ready("b5"), ["a person queues it again", act("queueAgain", { log: "LOG-1" })], ...begins("b6"),
  ] },
  { name: "verdicts on a log that nobody has called ready", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), ...[1, 2, 3].map((n) => [`round ${n} asks for changes`, says("b1", found(n, "changes_requested"))]), ["the third is sent again", says("b1", found(3, "changes_requested"))],
    ["sent back at once", back("k1")], ["its session ends", says("b1", { session_ended: true })], ["sent back, and the driver itself is on the run", back("k2")], later, ["sent back", back("k3")],
    ...begins("b2"), ["round 4 asks for changes", says("b2", found(4, "changes_requested"))], givesUp("b2", "Stuck."), ["a person sends it back", act("sendBack", { log: "LOG-1", round: 5, note: "Once more." })],
    ...begins("b3"), ["a verdict on the round before", says("b3", found(5, "pass"))], ["round 6 asks for changes", says("b3", found(6, "changes_requested"))], givesUp("b3", "Stuck."), ["pause", act("pause")], ["stop", act("stop")], ["Go again", act("go")],
    ["a person resumes it", act("resume", { log: "LOG-1" })], ...starts("b4"), ["its first report is a step, and no state", says("b4", note("Reads the brief.", "LOG-1:note:b4"))], ["and then its state", says("b4", { state: "working" })],
    ["round 7 passes", says("b4", found(7, "pass"))], ["its session ends", says("b4", { session_ended: true })],
  ] },
  { name: "it asks, and is gone", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), asks("b1", "cur"), ["its session ends", says("b1", { session_ended: true })], later,
    ["the driver takes the question back", says("drv", { role: "lead", withdraw: ["cur"] })], ["sent back at once", back("k1")], later, ["sent back", back("k2")], ...begins("b2"), asks("b2", "size"), ["the builder takes its question back", says("b2", { withdraw: ["size"] })],
  ] },
  { name: "pause, stop, and Go again", logs: 3, steps: [
    ["Go", act("go")], ...begins("b1", "LOG-1"), ...begins("b2", "LOG-2"), ["LOG-2 is ready", says("b2", { state: "ready_for_review", session_ended: true }, undefined, "LOG-2")], givesUp("b1", "Say what the list shows."),
    ["pause", act("pause")], ["go on", act("goOn")], ["pause once more", act("pause")], ["stop", act("stop")], ["Go again", act("go")],
    ["the app takes LOG-1 again", act("take")], ["it says that it started, with no session of its own", act("went", { log: "LOG-1" })], ["the builder claims it", tool("pull_item", { query: "LOG-1", claim: true, session: "b3" })], ["its first report", says("b3", { state: "working" })],
  ] },
  { name: "a person and an app have their hands in it", logs: 1, steps: [
    ["Go", act("go")], ["the app takes it", act("take")], ["the app can't start it", act("hold", { log: "LOG-1", reason: "plugin_missing", message: "The Logbook plugin is not installed where it would run. Install it, then resume it." })],
    ["a person resumes it", act("resume", { log: "LOG-1" })], ...begins("b1"), givesUp("b1", "Say what the list shows."), ["a person takes it out", act("remove", { log: "LOG-1" })], ["a person queues it again", act("queueAgain", { log: "LOG-1" })], ...begins("b2"),
    ready("b2"), ["a person sends it back", act("sendBack", { log: "LOG-1", round: 1, note: "Show the empty page." })], ...begins("b3"),
    ready("b3"), ["and once more it is queued again", act("queueAgain", { log: "LOG-1" })], ...starts("b4"), ["its first report is a step, and no state", says("b4", note("Reads the brief.", "LOG-1:note:b4"))], ["and then its state", says("b4", { state: "working" })],
  ] },
  { name: "a plan waits, is approved, and its builder gives up", logs: 1, steps: [
    ["plans wait for a person", act("plansWait", { on: true })], ["Go", act("go")], ...starts("b1"),
    ["it writes its plan", tool("write_plan", { ref: "LOG-1", session: "b1", research: "The list has a page of its own.", stages: ["plan", "build", "review", "package"].map((key) => ({ key, kind: key, title: key, does: `Does ${key}.`, check: `${key} is done.` })) })],
    ["it says that it waits", says("b1", { state: "waiting_on_person" })], ["a person approves", act("approve", { log: "LOG-1" })], ["it goes on", says("b1", { state: "working", stages: [{ key: "plan", state: "done" }, { key: "build", state: "started" }] })],
    ["its build failed, and it gives up", says("b1", { state: "waiting_on_person", stages: [{ key: "build", state: "failed" }], ...note("Say what the list shows.", "LOG-1:note:b1"), session_ended: true })], later, ["sent back", back("k1")], ...begins("b2"),
    ["it builds", says("b2", { stages: [{ key: "build", state: "done" }] })],
  ] },
  { name: "a teammate is at work, and then is gone", logs: 1, steps: [
    ["a teammate's builder claims it", tool("pull_item", { query: "LOG-1", claim: true, session: "bo-1" }, "bo")], ["and reports", says("bo-1", { state: "working" }, "bo")], ["Go", act("go")],
    ["their session ends", says("bo-1", { session_ended: true }, "bo")], later, ["sent back", back("k1")], ["a person starts it anyway", act("startAnyway", { log: "LOG-1" })], ...begins("b1"),
  ] },
  { name: "a question's id comes again in the log's next run", logs: 2, steps: [
    ["Go", act("go")], ...begins("b1"), ...begins("b2", "LOG-2"), asks("b1", "cur"), ["it is merged with that open", act("merge", { log: "LOG-1" })], ["a person opens it again", tool("update_item", { number: 1, status: "backlog" })],
    ["and queues it", act("queueAgain", { log: "LOG-1" })], ...starts("b3"), ["it asks by the same id, before it says how it stands", asks("b3", "cur")[1]], ["a person writes in its run", act("write", { log: "LOG-1", text: "Take pounds.", who: "bo" })], ["a person answers", act("answer", { log: "LOG-1", id: "cur" })],
  ] },
  { name: "the driver holds it and lets it go, again and again", logs: 1, steps: [
    ["Go", act("go")], ...[1, 2, 3, 4].flatMap((n) => [[`held, ${n}`, queue("hold", `h${n}`)], [`let go, ${n}`, back(`r${n}`)]]), ...begins("b1"), later, ["sent back", back("k1")],
    ["held once more", queue("hold", "h5")], ["a person resumes it", act("resume", { log: "LOG-1" })], ...begins("b2"), later, ["sent back, 2", back("k2")],
  ] },
  { name: "more sessions than a run takes", logs: 1, steps: [
    ["Go", act("go")], ...begins("b1"), ["eighteen more of her sessions", async (on) => { for (let i = 1; i <= 18; i++) await says(`s${i}`, { role: "lead" })(on); }], ["one too many", says("s19", { role: "lead" })],
    ["a builder claims it that has no seat", tool("pull_item", { query: "LOG-1", claim: true, session: "b2" })], givesUp("b1", "Say what the list shows."), ["one that has a seat reports", says("s1", { role: "lead" })],
  ] },
];

/** What a driver can read of each log now; `when(time)` is the number of the change it belongs to. */
export async function seen(on, logs, when) {
  const { build } = await on.tool("get_project", { project: "PRJ-4" });
  const { posts } = await on.tool("read_project_channel", { project: "PRJ-4", limit: 50 });
  const out = { build: build ? [build.state, build.stands.code] : null, actions: (build?.actions ?? []).map((a) => [a.action, a.ref, when(a.at)]) };
  for (let n = 1; n <= logs; n++) {
    const ref = `LOG-${n}`;
    const l = build?.logs.find((x) => x.ref === ref);
    const wont = build?.wont_build?.find((x) => x.ref === ref)?.code ?? null;
    const v = await on.tool("report_run", { ref, session: "drv", role: "lead" });
    const item = await on.tool("pull_item", { query: ref, session: "drv" });
    const said = await on.tool("read_run_channel", { ref_or_run_id: ref });
    const q = v.questions ?? {};
    out[ref] = {
      place: l ? [l.status, `${l.queue}${l.queue === "held" ? ` ${l.reason?.code}` : ""}`, Boolean(l.waiting_on_person), wont] : null,
      run: v.error ?? [v.state, v.round ?? 1, v.run.round?.source ?? null, when(v.run.round?.asks?.at), when(v.reported_at), Boolean(v.waiting_on_person), (q.open ?? []).map((x) => x.id), (q.answered ?? []).map((x) => x.id ?? x), (q.withdrawn ?? []).map((x) => x.id ?? x), ...(v.plan ? [[v.plan.approval, when(v.plan.written_at), v.plan.stage_states.map((s) => s.state ?? null)]] : [])],
      more: item.others_on_run?.not_shown ?? 0,
      people: (item.others_on_run?.participants ?? []).map((p) => [p.reported.role ?? null, when(p.joined_at), when(p.last_active_at), when(p.ended_at), p.reported.last_steps.map((s) => [s.kind, s.text, when(s.at)])]).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1),
      said: said.error ?? [said.status, ...(said.events ?? []).map((e) => [e.kind, e.from.type, e.from.client, e.body.text ?? null, e.body.question?.id ?? null, when(e.at)])],
      lines: posts.filter((p) => p.by === "logbook" && p.log === ref).map((p) => [p.milestone, when(p.at)]).reverse(),
    };
  }
  return out;
}

/**
 * Plays one story: [[the change, what it answered, what a driver can read then]].
 * `clock()`: now. A real clock can't be moved, so there everything that is written is
 * moved back, by `on.shifted`.
 */
export async function record({ logs, steps }, on, clock) {
  const begun = [];
  const out = [];
  const when = (at) => (at ? begun.findLastIndex((t) => t <= Date.parse(at) + 1) : null);
  for (const [name, does] of steps) {
    begun.push(clock());
    const r = await does(on);
    for (let i = 0; i < begun.length; i++) begun[i] -= on.shifted ?? 0;
    on.shifted = 0;
    out.push([name, r?.says ?? r?.error ?? "ok", await seen(on, logs, when)]);
  }
  return out;
}
