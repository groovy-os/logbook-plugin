// What Logbook tells a driver, and what the driver makes of it. recorded.json is one
// build played on a real Logbook, with what every tool answered.
//   - Every field of those answers is in READS: used, or not used and why.
//   - Every other tool there is is in NOT_READ, with why.
//   - The same build played on the project in memory (fake-project.mjs) gives the same
//     answers, so what the other tests show holds for a real one.
//   - So does every change of state a driver goes through, one call at a time
//     (changes.mjs, recorded-changes.json).
// After a change on Logbook's side, record it again and the tables say what is new.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STORIES, record } from "./changes.mjs";
import { fakeProject } from "./fake-project.mjs";
import { READS as MAY_READ, WRITES as MAY_WRITE } from "./play.mjs";

const { tools, done, logs, steps } = JSON.parse(readFileSync(new URL("./recorded.json", import.meta.url), "utf8"));
const TOOLS = tools.split(" ");

// ---------------------------------------------------------------------------
// Every field, every tool

/** [the fields the driver goes by, [[others, why not], …]]. A path stands for all that is under it. */
const READS = {
  whoami: ["name email project.slug", [["orgRole project.name", "what this person may do is Logbook's to refuse"]]],
  get_project: [
    `ref title status done_statement finds.number finds.description finds.source finds.needed finds.found_by specs.name specs.version plan.accepted.at
     build.id build.state build.owner build.stands.code build.stands.since build.logs build.wont_build build.actions.action build.actions.ref build.actions.at`,
    [
      ["goal launch_on people repos created_by created_at updated_at finds.at", "whether something belongs is shown from the done statement alone, and nothing else here changes what comes next"],
      ["specs.size specs.summary specs.for_agents specs.saved_by specs.saved_at", "only its own record is read, and that answer says who saved it"],
      ["plan.version plan.state plan.epics plan.logs plan.size plan.written_by plan.written_at plan.copy_of plan.sent_back plan.accepted.by plan.accepted.complete", "a build has the logs it was started with, whatever becomes of the plan since"],
      ["added_after_start", "a log that was added is in the build's own list"],
      ["build.stands.logs", "each log's own place in the queue says the same"],
      ["build.at_once build.repos build.plan_version build.usage_limit build.paused build.ended_at", "how many run at a time, on what and until when, a person and Flight Deck decide"],
      ["build.actions.after build.actions.reason build.actions.by", "only how often and when a log was sent back counts there"],
    ],
  ],
  "get_project with spec": ["spec.text spec.saved_by", [["ref spec.name spec.version spec.latest_version spec.size spec.summary spec.for_agents spec.saved_at", "it asked for that one version by its name"]]],
  read_project_channel: ["cursor more older posts.id posts.by posts.from posts.from_session posts.at posts.log posts.milestone posts.text", [["ref note", "the hint for an agent that reads it by hand"], ["posts.kind posts.audience", "a person's post is direction whatever its kind, and an agent's is information"]]],
  pull_item: [
    "ref title description blocked_by others_on_run.participants.your_other_agent others_on_run.participants.joined_at others_on_run.participants.ended_at others_on_run.participants.last_active_at others_on_run.participants.reported.role others_on_run.participants.reported.last_steps.at others_on_run.participants.reported.last_steps.kind others_on_run.participants.reported.last_steps.text others_on_run.not_shown",
    [
      ["status priority work_project assignees created_by updated blocks links tasks recent_activity readiness", "the build's list has what counts of it"],
      ["plan", "a report says the same, and which stages are done"],
      ["notes", "notes are for whoever builds the log, who reads them there"],
      ["others_on_run.about others_on_run.participants.agent others_on_run.participants.person others_on_run.participants.reported.branch others_on_run.participants.reported.client", "whether anybody is at work counts, not who"],
    ],
  ],
  report_run: [
    "state round summary reported_at run.id run.round.source run.round.asks.at run.round.asks.text run.round.asks.reviews.summary run.round.asks.reviews.required_changes questions.open plan.version plan.approval plan.written_at plan.stage_states",
    [
      ["steps.by_kind.review", "how many reviews there were says nothing of how they ended; each is read by itself, from Logbook's line and its step"],
      ["ref logs pr criteria risks touches run.status run.main_log run.round.number run.round.note steps.total steps.stored steps.not_stored steps.cap steps.by_kind.note waiting_on_person", "the build's list has what counts of it"],
      ["run.round.asks.from run.round.asks.by run.round.asks.send_back run.round.asks.reviews.from run.round.asks.reviews.agent run.round.asks.reviews.verdict run.round.asks.reviews.advice run.round.asks.reviews.reported_at run.round.asks.reviews.changed_at", "what is asked for counts, not by whom"],
      ["questions.note questions.answered questions.withdrawn questions.closed", "only an open question keeps a log waiting"],
      ["plan.log plan.stages plan.waits_for plan.note plan.decision", "a plan that waits for a person holds its log up, and which stages are done or failed says how a builder ended; the rest is its builder's"],
      ["run_messages", "handed over once, to whoever drove then; read_run_channel has them every time"],
      ["others_on_run", "pull_item has them"],
      ["reported", "what the report itself wrote"],
    ],
  ],
  read_run_channel: ["run_id since events.kind events.body.question.id events.at events.from.type events.from.client events.from.agent events.from.name events.body.text events.body.note events.body.question.text", [["ref status sessions events.seq events.direction events.to_session events.from.role events.from.session_id events.body.option events.body.send_back", "what people wrote counts, not how it was handed over"]]],
  list_backlog: ["total returned items.ref items.title items.size items.status", [["offset items.assignees items.assignee_emails items.created_by items.priority items.summary items.updated items.work_project", "a line for each log, to judge by"]]],
  update_project: ["spec.version", [["changed action log find title goal done_statement launch_on status people repos created_by created_at updated_at ref spec.name spec.new_version spec.size spec.summary spec.for_agents spec.saved_by spec.saved_at current_version", "the next look has it as it is by then"]]],
  create_item: ["ref", [["existing item work_project", "the same log comes back when it is asked for again"]]],
};
/** What a refusal has, whichever tool it is. */
const REFUSAL = ["error", "message"];
/** Every other tool: [names, why the driver doesn't ask it]. */
const NOT_READ = [
  ["list_changes briefing recap backlog_stats team_summary list_runs linked_logs get_item pull_items get_document", "nothing in them about this build that the project, its conversation and the logs' runs don't have"],
  ["get_my_work check_inbox get_schedule list_jots list_team list_boards list_projects list_labels docs", "about a person or the board, not about this project"],
  ["read_project_plan read_plan critique_plan", "the plan was accepted before the build began, and the build has its logs"],
  ["get_harness get_harness_entry get_harness_usage list_harness_proposals history_for_files", "for whoever builds or reviews a log; their skills load them"],
  ["list_webhooks", "the board's own settings"],
  ["update_item create_item send_message", "write only: what comes of them is read in the project"],
  ["message_run", "it would steer a builder; what is decided goes into the project's conversation, which every agent on its logs is handed"],
  ["create_items update_items add_task complete_task update_task remove_task add_note delete_note attach_document link_items archive_done_items create_label jot schedule_time unschedule ack_message", "writes that a driver has no business with"],
  ["create_project write_project_plan write_plan create_board link_repo report_setup", "planning and setting up are a person's, before a build"],
  ["create_harness_entry update_harness_entry retire_harness_entry unretire_harness_entry create_harness_stage update_harness_stage retire_harness_stage propose_harness_change decide_harness_proposal report_harness_usage", "a driver never touches the rules"],
  ["create_webhook delete_webhook rotate_webhook_secret test_webhook", "a person's"],
  ["escalate_items cancel_run requeue_run", "they start or stop builders; Flight Deck does that"],
];
/** What each change of state left to be read on a real Logbook. */
const real = JSON.parse(readFileSync(new URL("./recorded-changes.json", import.meta.url), "utf8"));
const words = (text) => text.split(/\s+/).filter(Boolean);
const under = (path, list) => list.some((x) => path === x || path.startsWith(`${x}.`));
const pathsOf = (v, at = "", out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => pathsOf(x, at, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) pathsOf(x, at ? `${at}.${k}` : k, out);
  else if (at) out.add(at);
  return out;
};
const nameOf = (s) => (s.tool === "get_project" && s.args.spec ? "get_project with spec" : s.tool);

describe("everything Logbook answers", () => {
  const answers = Map.groupBy(steps.filter((s) => s.answer && typeof s.answer === "object" && !["message_run", "write_plan"].includes(s.tool)), nameOf);
  for (const [name, all] of answers) test(`${name}: each field is used, or says why not`, () => {
    const [used, others] = READS[name] ?? ["", []];
    const known = [...words(used), ...others.flatMap(([paths]) => words(paths)), ...REFUSAL];
    const paths = [...new Set(all.flatMap((s) => [...pathsOf(s.answer)]))];
    // that story has no run with more sessions than are shown; one of recorded-changes.json has
    if (name === "pull_item" && real["more sessions than a run takes"].some(([, , seen]) => seen["LOG-1"]?.more > 0)) paths.push("others_on_run.not_shown");
    assert.deepEqual(paths.filter((p) => !under(p, known)), [], "fields nobody has thought of");
    assert.deepEqual(words(used).filter((u) => !paths.some((p) => under(p, [u]))), [], "used, and never seen in an answer");
    for (const [, why] of others) assert.match(why, / \w+ /);
  });
  test("each tool is asked, or says why not", () => {
    const not = NOT_READ.flatMap(([names]) => words(names));
    assert.deepEqual(TOOLS.filter((t) => !(t in READS) && !not.includes(t)), []);
    assert.deepEqual([...not, ...Object.keys(READS)].filter((t) => !TOOLS.includes(t.split(" ")[0])), [], "no such tool");
    assert.deepEqual(not.filter((t) => t in READS && t !== "create_item"), []);
  });
  test("the scripts ask no other tool, and the tests let them ask no other", () => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
    const asked = [...`${read("../project-driver.mjs")}${read("../project.mjs")}${read("../../../_shared/scripts/logbook-call.mjs")}`.matchAll(/(?:ask|call)\((?:this\.conn, |conn, )?"(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(asked)].sort(), [...new Set([...MAY_READ, ...MAY_WRITE, "whoami"])].sort());
  });
});

// ---------------------------------------------------------------------------
// The project in memory answers as a real one

const byRef = (a, b) => a.ref.localeCompare(b.ref);
/** What of an answer a driver goes by; every tool has its own line here. */
const HEARD = {
  whoami: (v) => [v.name, v.email, v.project.slug],
  get_project: (v) => (v.spec ? [v.spec.version, v.spec.latest_version, v.spec.text, v.spec.saved_by] : {
    status: v.status, done: v.done_statement, finds: v.finds.map((f) => [f.number, f.description, f.source, f.needed, f.found_by]), specs: v.specs.map((s) => [s.name, s.version]),
    build: v.build && { state: v.build.state, owner: v.build.owner, stands: v.build.stands.code, wont: (v.build.wont_build ?? []).map((w) => [w.ref, w.code]), logs: v.build.logs.sort(byRef).map((l) => [l.ref, l.status, l.queue, l.reason?.code ?? null, l.waiting_on_person ?? false, l.blocked_by ?? []]) },
  }),
  update_project: (v) => ({ changed: v.changed, version: v.spec?.version, current: v.current_version, action: v.action }),
  report_run: (v) => ({ state: v.state, round: v.round ?? 1, source: v.run.round?.source, asks: [v.run.round?.asks?.text, v.run.round?.asks?.reviews?.map((r) => [r.summary, r.required_changes])], summary: v.summary, plan: v.plan && [v.plan.version, v.plan.approval, v.plan.stage_states?.map((x) => [x.key, x.state ?? null])], waits: v.waiting_on_person ?? false, open: v.questions?.open.map((q) => [q.id, q.question]) ?? [], reviews: v.steps.by_kind.review ?? 0 }),
  pull_item: (v) => ({ title: v.title, status: v.status, description: v.description, blocked_by: v.blocked_by ?? [], people: (v.others_on_run?.participants ?? []).map((p) => [p.agent, p.reported.role ?? null, Boolean(p.ended_at), p.reported.last_steps.map((s) => [s.kind, s.text])]).sort() }),
  read_project_channel: (v) => ({ more: v.more ?? null, cursor: typeof v.cursor, posts: v.posts.map((p) => [p.by, p.from, p.from_session ?? null, p.kind, p.milestone ?? null, p.log ?? null, p.audience ?? null, p.text.replace(/#\d+/, "#1")]) }),
  list_backlog: (v) => ({ total: v.total, items: v.items.sort(byRef).map((r) => [r.ref, r.title, r.size, r.status]) }),
  create_item: (v) => [v.existing, v.ref],
  read_run_channel: (v) => [v.status, ...v.events.map((e) => [e.kind, e.from.type, e.from.client, e.from.name, Boolean(e.from.agent), e.body.text, e.body.note ?? null, e.body.question?.id ?? null, e.body.question?.text ?? null])],
  message_run: (v) => [v.ref, v.text],
  write_plan: (v) => [v.plan.version, v.plan.approval],
};
const heard = (tool, v) => (typeof v === "string" ? v.replace(/^(Posted in PRJ-4's conversation)\. (?!People see).*/, "$1 for others too") : v.error ? { error: v.error } : HEARD[tool](structuredClone(v)));

test("one build, played on a real Logbook and in memory: the same answers", () => {
  const p = fakeProject({ logs, done });
  let cursor;
  for (const [i, { do: what, answer, ...a }] of steps.entries()) {
    p.later(what === "later" ? a.minutes * 60_000 : 1000);
    if (what !== "call") {
      const r = what === "later" ? null : p[what](a);
      // a start goes up to the builder's first report there
      if (what === "start") p.tool("report_run", { ref: r.log, session: r.session, state: "working" });
      continue;
    }
    const args = structuredClone(a.args);
    if (args.after === "CURSOR") args.after = cursor;
    const mine = p.tool(a.tool, args, a.who);
    if (mine.cursor) cursor = mine.cursor;
    assert.deepEqual(heard(a.tool, mine), heard(a.tool, answer), `step ${i}: ${a.tool} ${JSON.stringify(a.args)}`);
  }
});

// ---------------------------------------------------------------------------
// Every change of state, one call at a time

describe("each change of state leaves the same to be read on a real Logbook and in memory", () => {
  test("both know the same stories", () => assert.deepEqual(Object.keys(real), STORIES.map((s) => s.name)));
  for (const story of STORIES) test(story.name, async () => {
    const p = fakeProject({ logs: Array.from({ length: story.logs }, (_, i) => ({ title: `Part ${i + 1}` })) });
    const on = {
      tool: async (name, args, who) => p.tool(name, args, who),
      act: async (name, a) => (name === "later" ? p.later(a.minutes * 60_000) : name === "answer" ? p.answer({ ...a, choice: "Euro" }) : p[name](a)),
    };
    const steps = story.steps.map(([name, does]) => [name, (o) => (p.later(1000), does(o))]);
    const mine = await record({ ...story, steps }, on, () => p.clock.now + 1000);
    let all = {};
    for (const [i, [name, answer, news]] of real[story.name].entries()) {
      // the recording has only what became different
      all = Object.fromEntries([...new Set([...Object.keys(all), ...Object.keys(news)])].map((k) => [k, k in news && (Array.isArray(news[k]) || !news[k]) ? news[k] : k in news ? { ...all[k], ...news[k] } : all[k]]));
      assert.deepEqual([i, ...JSON.parse(JSON.stringify(mine[i]))], [i, name, answer, all]);
    }
    assert.equal(mine.length, real[story.name].length);
  });
});
