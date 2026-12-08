// logbook:build reports into the log's run as it works, with `report_run`,
// and only when the session lists that tool (loaded, or deferred by name). For
// a UI log it also takes screenshots and uploads them to the run with
// build/scripts/run-screenshot.mjs. These read the SKILL.md files, like
// skills-noop.test.mjs: the skills are prose, and this keeps the prose honest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const build = readFileSync(join(SKILLS, "build", "SKILL.md"), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");

// One section of the skill, from its heading to the next heading of that level.
const section = (heading) => {
  const at = build.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `build has a "${heading}" section`);
  const end = build.indexOf("\n## ", at + 1);
  return flat(build.slice(at, end < 0 ? undefined : end));
};

// One numbered step of the checklist, up to the next step.
const step = (n) => {
  const at = build.search(new RegExp(`^${n}\\. \\*\\*`, "m"));
  assert.ok(at >= 0, `build has a step ${n}`);
  const rest = build.slice(at + 1);
  const end = rest.search(/^(\d+\. \*\*|## )/m);
  return flat(end < 0 ? rest : rest.slice(0, end));
};

const RUN = "Reporting into the run";
const SHOTS = "Screenshots for a UI log";

test("build reports into the run only when the session lists report_run, loaded or deferred", () => {
  const text = section(RUN);
  assert.match(text, /\*\*Only when this session lists `report_run`\.\*\*/);
  // A deferred tool is there: its schema is fetched, then it is used.
  assert.match(text, /loaded or deferred by name: a deferred tool's schema is not loaded until you fetch it \(with ToolSearch\), so fetch it first, then use it/);
  assert.match(text, /It is absent only when it is listed nowhere\./);
  // Without the tool: exactly as before, and not a word about runs.
  assert.match(text, /skip this section and every `→ report_run` line below, build exactly as this skill says, and mention runs nowhere/);
  // The schema-gated rule the other skills use: read, never probe.
  assert.match(text, /Read the tool list; never test by calling it\./);
});

test("build names report_run at each fixed point", () => {
  const at = {
    1: /→ report_run: step `claimed`/,
    2: /→ report_run: step `branch`/,
    3: /→ report_run: a step `task_done` for each task/,
    5: /→ report_run: a step `tests` for each run/,
    6: /→ report_run: a step `tests` for the pre-flight/,
    7: /→ report_run: once the pull request is open, one call with the step `pr_opened`, `pr`, the `summary`, every criterion, and `state: "ready_for_review"`/,
    9: /→ report_run: before `add_note`, send the note's \*\*Risks \/ follow-ups\*\* as `risks` and its \*\*Files\*\* as `touches`/,
  };
  for (const [n, re] of Object.entries(at)) assert.match(step(n), re, `step ${n}`);
});

test("the section says what a step is, and that every step carries a key", () => {
  const text = section(RUN);
  for (const kind of ["claimed", "branch", "task_done", "tests", "subagent", "screenshot", "pr_opened", "note"]) assert.ok(text.includes(`\`${kind}\``), kind);
  assert.match(text, /\*\*Every step carries a `key`\*\*/);
  assert.match(text, /`<ref>:<kind>:<short id>`/);
  // Keys that cannot collide: a task by its place, a test run by the time, a
  // subagent by the time and its job, a screenshot by its stored filename.
  for (const key of ["<ref>:task_done:<the task's place in the checklist>", "<ref>:tests:<time>", "<ref>:subagent:<time>-<job>", "<ref>:screenshot:<filename>"])
    assert.ok(text.includes(`\`${key}\``), key);
  // The time alone is not enough for subagents: several are launched in one message.
  assert.ok(!text.includes("`<ref>:subagent:<time>`"), "a subagent's key is never the time alone");
  assert.match(text, /Subagents launched in one message share a second, so a subagent's key also carries `<job>`/);
  assert.match(text, /Two launched in one message with the same job get a number after it/);
  // Where the time comes from.
  assert.match(text, /read from the clock with `date -u \+%Y%m%dT%H%M%SZ` \(`20261208T013308Z`\)/);
  assert.match(text, /A key names one event and is never used for another/);
  assert.match(text, /never a count, which starts again after a compaction or a second dispatch on the same run/);
  assert.match(text, /A `duplicate` on a step you had not sent before means its key was already used/);
  // Each subagent launched is a step, with what it was for; a tool call is not.
  assert.match(text, /each subagent you launch, with what it is for/);
  assert.match(text, /never one per edit, command or file read/);
});

test("the section carries the summary limit, the criterion states and the run states", () => {
  const text = section(RUN);
  assert.match(text, /at most 280 characters/);
  for (const state of ["met", "not_met", "disputed", "working", "waiting_on_person", "ready_for_review"]) assert.ok(text.includes(`\`${state}\``), state);
  assert.match(text, /a line of evidence/);
  // The limits a report can hit.
  assert.match(text, /`evidence` is at most 2,000 characters/);
  assert.match(text, /at most 50, of 500 characters each/);
  assert.match(text, /at most 500, of 300 characters each/);
});

test("build says waiting_on_person where it stops for a person", () => {
  const stop = /→ report_run: [^.]*`state: "waiting_on_person"` with a step `note`/;
  assert.match(step(1), stop, "step 1");
  assert.match(step(5), /→ report_run: when you set `status=stuck`, `state: "waiting_on_person"` with a step `note`/);
  assert.match(section("Handoff"), /→ report_run: blocked means `state: "waiting_on_person"`, with a step `note`/);
  // A thin item goes to logbook:add; it is not a stop for a person.
  assert.doesNotMatch(section(RUN), /a thin item/);
});

test("risks and touches go before the completion note, so the note can say what did not land", () => {
  const text = section(RUN);
  assert.match(text, /Send them before `add_note`, so the note can say if they did not land/);
  assert.match(text, /in a one-line note of its own if the completion note is already written/);
});

test("a fused cluster: one run each when claimed one at a time, one shared when claimed together", () => {
  assert.match(section(RUN), /logs claimed one `pull_item` at a time each have their own run, and logs claimed in one `pull_items` call share one\. Either way, send the steps on the first log's `ref` only/);
});

test("a claimed log with no run gets one from its first report", () => {
  assert.match(section(RUN), /no `run` key[^.]*: the first `report_run` on the log opens its run/);
});

test("a failed report_run never fails the build", () => {
  const text = section(RUN);
  assert.match(text, /\*\*A failed `report_run` never fails the build\.\*\*/);
  for (const code of ["no_open_run", "in_another_run", "validation_failed", "not_found", "conflict"]) assert.ok(text.includes(`\`${code}\``), code);
  assert.match(text, /carry on with the build/);
});

test("on another board, report_run goes with board or under Writes not made", () => {
  const text = section(RUN);
  assert.match(text, /pass `board` when `list_boards`' `accepts_board` lists `report_run`/);
  assert.match(text, /\*\*Writes not made\*\*/);
  const shared = flat(readFileSync(join(SKILLS, "_shared", "board.md"), "utf8"));
  assert.match(shared, /`report_run`[^.]*`accepts_board` lists it/);
});

test("report_run is one of the writes build owns", () => {
  assert.match(section("Writes you own"), /`report_run` \(when this session lists it\)/);
});

// ---------------------------------------------------------------------------
// Screenshots for a UI log

test("build takes screenshots only for a UI log with a run id", () => {
  const text = section(SHOTS);
  assert.match(text, /\*\*Only for a UI log, and only when you have its run id\.\*\*/);
  // What a UI log is: the board's label, or an attached spec that is not the N/A one.
  assert.match(text, /carries the board's front-end\/UI label, when the board has one, or whose `documents` list a `ux-spec\.md`/);
  assert.match(text, /A one-line `N\/A` spec says the log has no surface: it is not a UI log/);
  // Where the run id comes from.
  assert.match(text, /The run id is `run\.id`: from the claim's reply, or, when the claim carried no `run`, from a `report_run` reply/);
  // Otherwise: nothing, and not a word.
  assert.match(text, /skip this section and the \*\*Screenshots\*\* lines in step 6, and mention screenshots nowhere/);
  // The upload is not an MCP tool, so it does not hang on report_run.
  assert.match(text, /The upload does not need `report_run`/);
});

test("the screenshots are taken in step 6, before the push, and each stored one is a step", () => {
  const six = step(6);
  assert.match(six, /\*\*Screenshots\.\*\* Only for a UI log with a run id: once the pre-flight passes/);
  assert.match(six, /never holds the push/);
  assert.match(six, /→ report_run: a step `screenshot` for each picture stored/);
  assert.match(section(SHOTS), /→ report_run: a step `screenshot` for each picture stored/);
  // No other step takes them.
  for (const n of [1, 2, 3, 4, 5, 7, 8, 9]) assert.doesNotMatch(step(n), /screenshot/i, `step ${n}`);
});

test("which states, against which data", () => {
  const text = section(SHOTS);
  assert.match(text, /Each state the log's `ux-spec\.md` designs, from its States section/);
  assert.match(text, /\*\*Seed or sample data, never production\.\*\*/);
  assert.match(text, /a run holds 40/);
});

test("build uses what the session has to take them, and installs nothing", () => {
  const text = section(SHOTS);
  assert.match(text, /never install a browser or a driver for this/);
  assert.match(text, /A browser or preview tool the session lists that can save a picture to a file/);
  assert.match(text, /the repo's own run or preview command/);
  assert.match(text, /its end-to-end driver's own screenshot call/);
  assert.match(text, /take the ones you can and carry on with the build/);
  assert.match(text, /in a temporary folder outside the repo, and never commit them/);
});

test("every screenshot is under 4.5 MB", () => {
  const text = section(SHOTS);
  assert.match(text, /\*\*Under 4\.5 MB each\*\*, as a PNG, JPEG, WebP or GIF/);
  assert.match(text, /scale it down or save it as JPEG or WebP/);
});

test("the upload is the script's, and the script exists where the skill says", () => {
  const text = section(SHOTS);
  assert.match(text, /node "<skill dir>\/scripts\/run-screenshot\.mjs" <run id> <file> --caption "[^"]+" --criterion "[^"]+"/);
  assert.ok(existsSync(join(SKILLS, "build", "scripts", "run-screenshot.mjs")));
  assert.match(text, /`--caption` is at most 280 characters and `--criterion` \(optional\) at most 500/);
  assert.match(text, /prints `id=<the stored screenshot's id>`/);
});

test("an agent never handles the key", () => {
  const text = section(SHOTS);
  assert.match(text, /\*\*The key is the script's business, never yours\.\*\*/);
  assert.match(text, /`LOGBOOK_API_KEY`, else the `logbook` MCP server in their own Claude Code config/);
  assert.match(text, /sends it only to that server, and never prints it/);
  assert.match(text, /Never look for the key yourself: do not read a config file for it, run `claude mcp get` \(it prints the key\), put a key on a command line, or send the request by hand with `curl`/);
  assert.match(text, /add `--dir <the folder the session was started in>`/);
  // No key even then is a picture that did not upload, never a key hunt.
  assert.match(text, /If it still finds none, the session has no key it can use: that is a picture that did not upload \(below\), not something to go and fix/);
  assert.match(text, /After a line saying no key was found, try once more with `--dir`, then stop uploading too/);
});

test("a screenshot that does not upload never fails the build, and is reported", () => {
  const text = section(SHOTS);
  assert.match(text, /\*\*A screenshot that does not upload never fails the build\.\*\*/);
  assert.match(text, /`run-screenshot: not uploaded: <why>`/);
  for (const code of ["screenshot_limit", "run_closed", "locked", "not_found", "validation_failed"]) assert.ok(text.includes(`\`${code}\``), code);
  assert.match(text, /never set `status=stuck`, hold the pull request or stop for it/);
  // What could not be captured or uploaded reaches the run's risks, with why.
  assert.match(text, /Each state you could not capture, and each picture that did not upload, goes in the completion note's \*\*Risks \/ follow-ups\*\* with why/);
  assert.match(text, /When this session lists `report_run`, that line is what reaches the run's `risks` in step 9; when it does not, the note is where it is said/);
  assert.match(text, /one step `note` \(key `<ref>:note:screenshots-<time>`\) with the script's line or the reason, cut to fit a step's 300 characters/);
});

test("a picture taken again goes up under a new name, with its own step key", () => {
  const text = section(SHOTS);
  assert.match(text, /\*\*A picture taken again gets a new name\.\*\*/);
  // What the server does: only the same name AND the same bytes are already stored.
  assert.match(text, /already stored only when the name and the bytes are both the same/);
  assert.match(text, /The same name with different bytes is stored as a second picture under that name, and its step, sent under a key already used, is dropped as a duplicate/);
  assert.match(text, /`<ref>-<state>-<time>\.png` \(`LOG-42-empty-20261208T013308Z\.png`, the time from `date -u \+%Y%m%dT%H%M%SZ`\)/);
  assert.match(text, /its step's key carries that same name/);
  assert.match(text, /The older picture stays on the run, since nothing here can delete it, and still counts towards the 40: retake only the states your change touched/);
  // The key rule no longer claims a run holds a filename once.
  const run = section(RUN);
  assert.doesNotMatch(run, /which a run holds once/);
  assert.match(run, /every upload gets a filename of its own: the server does not keep names unique/);
});

test("an upload answered stored=already needs no new step", () => {
  const run = section(RUN);
  assert.match(run, /A `duplicate` on a step you had not sent before means its key was already used: send it again under a new key\. One exception: a `screenshot` step for an upload the script answered `stored=already`\./);
  assert.match(run, /The same name and bytes were on the run before, and so is their step \(an earlier dispatch sent it\): that picture needs no new step, so leave the `duplicate` as it is\./);
  // The script prints the line the skill names.
  const rules = readFileSync(join(SKILLS, "build", "scripts", "run-screenshot-rules.mjs"), "utf8");
  assert.ok(rules.includes('`stored=${status === 201 ? "new" : "already"}`'));
});

test("a run id without report_run: the Screenshots line is the one place a run is named", () => {
  assert.match(section(RUN), /mention runs nowhere \(not in the PR body, the completion note or your report; the one exception is the \*\*Screenshots\*\* line of a UI log that has a run id/);
  assert.match(section(SHOTS), /with a run id this line is written whether or not the session lists `report_run`/);
});

test("any agent may run the script by hand; screenshots are one of the writes build owns", () => {
  assert.match(section(SHOTS), /Any agent holding a run id may run the script by hand, for a log of any kind/);
  assert.match(section("Writes you own"), /the screenshots you upload to a UI log's run/);
});
