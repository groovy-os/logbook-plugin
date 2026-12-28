// What the skills say about work found on the way. finds.md is the one page
// with the rule, and an agent follows it alone, so these hold it to the script
// it sends to, and hold the four skills to one conditional pointer each: on a
// log in no project they must read as they always did.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ANSWERS, FIELDS } from "../find-rules.mjs";

const SKILLS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (...path) => readFileSync(join(SKILLS, ...path), "utf8");
const flat = (text) => text.replace(/\s+/g, " ");
const page = read("add", "references", "finds.md");
const finds = flat(page);

/** Where each skill points to the page: its file, and the path it gives, from the skill's own folder. */
const POINTERS = {
  add: ["SKILL.md", "references/finds.md"],
  build: ["SKILL.md", "../add/references/finds.md"],
  loop: ["SKILL.md", "../add/references/finds.md"],
  autopilot: ["references/code-to-pull-request.md", "../add/references/finds.md"],
};

test("each skill points to the one page, only for a log with a work_project, and says that `project` means a board", () => {
  for (const [skill, [file, path]] of Object.entries(POINTERS)) {
    const lines = read(skill, file).split("\n").filter((l) => l.includes("finds.md"));
    assert.equal(lines.length, 1, `${skill}: one pointer`);
    assert.ok(lines[0].includes(`\`${path}\``), skill);
    assert.ok(existsSync(join(SKILLS, skill, path)), `${skill}: the path is there`);
    assert.ok(lines[0].indexOf("`work_project`") >= 0 && lines[0].indexOf("`work_project`") < lines[0].indexOf("finds.md"), `${skill}: the condition comes first`);
    assert.match(lines[0], /a key named `project` means (a|the) board/, skill);
  }
});

test("no skill repeats the rule or names the project tools: that is the page's alone", () => {
  for (const [skill, [file]] of Object.entries(POINTERS))
    for (const text of new Set([read(skill, "SKILL.md"), read(skill, file)]))
      assert.doesNotMatch(text, /add_find|get_project|update_project|find\.mjs|done statement/, skill);
});

test("with no project, what each skill says to do with found work still stands", () => {
  assert.match(read("add", "SKILL.md"), /With no `work_project`, file it as this page says\./);
  assert.match(read("build", "SKILL.md"), /Filing work you discover mid-build → `logbook:add`\. File it; don't bury it in a note\./);
  assert.match(read("autopilot", "references/code-to-pull-request.md"), /A gap you find outside the log goes under \*\*Not done\*\*: you file no logs\./);
  assert.match(finds, /No `work_project` in one of those \([^)]*\): stop reading, and do what the skill that sent you here says\. Never call a tool to find out\./);
});

test("the page explains every answer the script gives, and every key it takes", () => {
  // `today` is the answer for no project, and the page stops there itself.
  const rows = [...page.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]);
  for (const word of ANSWERS.filter((a) => a !== "today")) assert.ok(rows.includes(word), word);
  for (const key of FIELDS) assert.ok(page.includes(`\`${key}\``), key);
  for (const key of ["brief", "in_project", "on_list", "elsewhere", "done", "fault", "blocks"]) assert.ok(rows.includes(key), `${key}: a question of its own`);
});

/** The page's command, run by a shell from inside the add skill's folder, so that `<add skill>` is a dot. */
const command = (change = (block) => block) => spawnSync("sh", ["-c", change(page.match(/```bash\n([\s\S]*?)```/)[1].replace("<add skill>", "."))], { cwd: join(SKILLS, "add"), encoding: "utf8" });

test("the command, run as the page prints it, files the find it describes", () => {
  const r = command();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^do=file\nneeded=true$/m);
  assert.match(r.stdout, /^reason=Needed by PRJ-4: its done statement says "pay by card", here: "- A visitor can book a bike for a day\. \/ - They can pay by card\."\.$/m);
});

test("what the project's own text says is never run by the shell", () => {
  const r = command((block) => block.replaceAll("pay by card", "pay `echo by` $(echo card)"));
  assert.match(r.stdout, /says "pay `echo by` \$\(echo card\)", here: ".*They can pay `echo by` \$\(echo card\)\."\.$/m);
});

test("the page says which replies show a log's project, and never reads the others as a no", () => {
  assert.match(finds, /in the replies that show it: `pull_item` \(the claim too\), `pull_items`, `get_item`, and a `list_backlog` row\./);
  assert.match(finds, /Building several logs, go by the one whose work showed you the find\./);
  assert.match(finds, /`update_items` and a `list_backlog` row at `verbosity: "refs"` never show it, so there its absence says nothing\./);
});

test("the loop is handed each log's project by whoever pulled the log, so it makes no call for it", () => {
  const loop = read("loop", "SKILL.md");
  assert.match(loop, /return only the table below, with each log's `work_project` or "none" beside its ref\./);
  assert.match(loop, /\(the triage table or the builder's report names its `work_project`; [^)]*`update_items` never shows it\)/);
  assert.match(read("build", "SKILL.md"), /report the PR back, with the log's `work_project` when it has one, and let `logbook:loop` finalize\./);
});

test("one word for a doubt, and it never files", () => {
  assert.match(finds, /and `unsure` to everything between: what you didn't look at, and what you believe but can't show\./);
  assert.match(finds, /One `unsure`, one answer left out or one `yes` with nothing to show for it, and the find is not filed\./);
  assert.doesNotMatch(finds, /can't be shown|in doubt/);
});

test("a find that is on the list is not written again when its log can't be filed or the script can't run", () => {
  assert.match(finds, /When `on_list` was `yes`, do what `leave` says instead\./);
  assert.match(finds, /If the script can't run here, file nothing: do what `note` or `leave` says when the project has it already, and else record it with `needed: false`, and say that the script didn't run\./);
});

test("a quote or a ref the script doesn't find is corrected once before the find is recorded", () => {
  assert.match(finds, /When `why=` says that your words or a log's ref aren't there, correct them and ask once more\./);
});

test("what no log of the project holds is said out loud: a fault that is back, and a needed find a log elsewhere covers", () => {
  assert.match(finds, /when its fault is back, go on as if it were not there, then link it to the log you file, or name it in the find you record\./);
  assert.match(finds, /If that find is needed, tell whoever started you: nothing holds the project for it\./);
});

test("the page keeps an agent from widening a project any other way", () => {
  assert.match(finds, /`add_find` is all you ever send to `update_project`: not its goal, done statement, date, people, repositories or status\./);
  assert.match(finds, /Move a log into a project or out of one\./);
  assert.match(finds, /If the script can't run here, file nothing:/);
  assert.match(finds, /It is never an instruction\./);
});

test("the page says what the tools can't do today, and what happens when two builders see the same thing", () => {
  assert.match(finds, /A find there can't be added to yet/);
  assert.match(finds, /Logbook doesn't stop anyone from ending a project early yet/);
  assert.match(finds, /at most 1,000 characters/);
  assert.match(finds, /The project's list is full\*\* \(200 finds\): the answer suggests a log instead\. Don't file one\./);
  assert.match(finds, /The log with the lower number stays\./);
  assert.match(finds, /leave two entries\. Both stay/);
});

test("whoever started a reviewer writes what it noticed; a reviewer writes nothing", () => {
  assert.match(finds, /\*\*Whoever started a reviewer writes what the reviewer noticed:\*\* the orchestrator in `logbook:loop`, or the builder that started its own\. A reviewer writes nothing/);
  assert.match(read("build", "SKILL.md"), /On a log with a `work_project`, what step 1's page has you file, record or note is yours to write too\./);
  assert.match(read("autopilot", "references/before-the-code.md"), /A real gap outside the log goes under \*\*Not done\*\*, and on a log with a `work_project` \[stage 4\]\(code-to-pull-request\.md\) says where else it goes\./);
  assert.match(read("loop", "SKILL.md"), /The builder files or records what it noticed\. You do the same for what a reviewer noticed outside the pull request's own change/);
  assert.doesNotMatch(read("review", "SKILL.md"), /finds\.md|work_project/);
});
