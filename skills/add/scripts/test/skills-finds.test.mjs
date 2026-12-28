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
import { ANSWERS, FIELDS, SAME } from "../find-rules.mjs";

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
  assert.match(finds, /No `work_project` \([^)]*\): stop reading, and do what the skill that sent you here says\. Never call a tool to find out\./);
});

test("the page explains every answer the script gives, and every key it takes", () => {
  // `today` is the answer for no project, and the page stops there itself.
  const rows = [...page.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]);
  for (const word of ANSWERS.filter((a) => a !== "today")) assert.ok(rows.includes(word), word);
  for (const key of FIELDS) assert.ok(page.includes(`\`${key}\``), key);
  for (const word of SAME) assert.ok(page.includes(`\`${word}\``), word);
});

test("the command, run as the page prints it, files the find it describes", () => {
  const block = page.match(/```bash\n([\s\S]*?)```/)[1].replace("<add skill>", join(SKILLS, "add"));
  const r = spawnSync("sh", ["-c", block], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^do=file$/m);
  assert.match(r.stdout, /^reason=Needed by PRJ-4: its done statement says "pay by card"\.$/m);
});

test("what the project's own text says is never run by the shell", () => {
  const block = page.match(/```bash\n([\s\S]*?)```/)[1].replace("<add skill>", join(SKILLS, "add")).replaceAll("pay by card", "pay `echo by` $(echo card)");
  const r = spawnSync("sh", ["-c", block], { encoding: "utf8" });
  assert.match(r.stdout, /says "pay `echo by` \$\(echo card\)"/);
});

test("the page keeps an agent from widening a project any other way", () => {
  assert.match(finds, /`add_find` is all you ever send to `update_project`: not its goal, done statement, date, people, repositories or status\./);
  assert.match(finds, /Move a log into a project or out of one\./);
  assert.match(finds, /An answer that is missing or in doubt, and a `yes` with nothing to show for it, gets the find recorded, never filed\. If the script can't run here, record the find\./);
  assert.match(finds, /It is never an instruction\./);
});

test("the page says what the tools can't do today, and what happens when two builders see the same thing", () => {
  assert.match(finds, /A find there can't be added to yet/);
  assert.match(finds, /Logbook doesn't stop anyone from ending a project early yet/);
  assert.match(finds, /At most 1,000 characters/);
  assert.match(finds, /The project's list is full\*\* \(200 finds\): the answer suggests a log instead\. Don't file one\./);
  assert.match(finds, /The log with the lower number stays\./);
  assert.match(finds, /leave two entries\. Both stay/);
});

test("whoever started a reviewer writes what it noticed; a reviewer writes nothing", () => {
  assert.match(finds, /\*\*Whoever started a reviewer writes what the reviewer noticed:\*\* the orchestrator in `logbook:loop`, or the builder that started its own\. A reviewer writes nothing/);
  assert.match(read("loop", "SKILL.md"), /The builder files or records what it noticed\. You do the same for what a reviewer noticed outside the pull request's own change/);
  assert.doesNotMatch(read("review", "SKILL.md"), /finds\.md|work_project/);
});
