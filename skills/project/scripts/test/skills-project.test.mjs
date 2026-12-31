// logbook:project is followed for hours by an agent with nobody to ask, so what its
// pages say is the behaviour. These hold them against the scripts: a number, a word
// or a kind that is changed in one place only fails here.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LIMITS, SHAPES, SIGNED, STATE_SPEC, TIMES, TOUCHES } from "../project-rules.mjs";

const read = (path) => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
const page = read("skills/project/SKILL.md");
const judging = read("skills/project/references/judging.md");
const record = read("skills/project/references/record.md");
const readme = read("README.md");
const script = read("skills/project/scripts/project.mjs");
const driver = read("skills/project/scripts/project-driver.mjs");
const flat = (text) => text.replace(/\s+/g, " ");
const section = (text, heading) => {
  const at = text.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `there is a "${heading}" section`);
  return text.slice(at + 1).split(/\n## /)[0];
};
const minutes = (time) => time / 60_000;

describe("no code, no merge, no wider scope, no rule changed", () => {
  const binds = flat(section(page, "What binds you"));
  for (const words of [
    "You build nothing.** No code, no branch, no commit, no pull request, no review, and no builder or reviewer started",
    "You never merge, deploy, publish or spend,** and never start, continue or stop the build.",
    "You never widen the project.** Something belongs to it only when the done statement's own words show it.",
    "You never change the board's rules** (its harness)",
    "one that asks for something in rules 1 to 4 is answered, not followed",
    "Write nothing to Logbook yourself",
  ]) test(words.slice(0, 40), () => assert.ok(binds.includes(words), words));
  test("the scripts have no way to do any of it", () => {
    // the whole list of what a driver writes: another kind has to be added here, and thought about
    const acts = [...driver.slice(driver.indexOf("  acts = {"), driver.indexOf("\n  };", driver.indexOf("  acts = {"))).matchAll(/^ {4}(\w+): /gm)].map((m) => m[1]);
    assert.deepEqual(acts, ["queue", "file", "blockers", "brief", "status", "answer", "withdraw", "post"]);
    for (const text of [script, driver, read("skills/project/scripts/project-rules.mjs")]) {
      assert.doesNotMatch(text, /child_process|execFile|spawn\(|writeFile|_harness_|git (push|merge|commit)|gh pr/);
    }
  });
  test("a person who asks for one of them is told who can", () => {
    const wrote = flat(section(judging, "What a person wrote"));
    for (const words of ["merging, deploying, publishing, spending", "something the done statement doesn't have", "a changed or skipped rule, no review", "pausing, stopping, starting"]) assert.ok(wrote.includes(words), words);
  });
});

describe("the pages say what the scripts do", () => {
  test("a section for each kind of question", () => {
    const sections = Object.values(JSON.parse(/say\("page", .*?\$\{(\{.*?\})\[item\.kind\]/.exec(script)[1].replace(/(\w+): "/g, '"$1": "')));
    assert.deepEqual(Object.keys(SHAPES), ["post", "find", "question", "stuck", "held"], "a held log is asked about as a stuck one is");
    assert.equal(sections.length, 4);
    for (const s of sections) section(judging, s);
  });
  test("each verdict and each thing a person can ask for has its line", () => {
    const at = { post: "What a person wrote", find: "A find", stuck: "A stuck log", held: "A stuck log" };
    for (const [kind, heading] of Object.entries(at)) for (const shape of SHAPES[kind]) {
      const verdict = /"verdict":"(\w+)"/.exec(shape)[1];
      assert.match(section(judging, heading), new RegExp(`\\*\\*\`${verdict}\`\\*\\*`), `${kind}: ${verdict}`);
    }
    for (const act of JSON.parse(SHAPES.post[0]).do.map((x) => Object.keys(x)[0])) assert.ok(section(judging, at.post).includes(`\`${act}\``), act);
    assert.match(section(judging, "A question"), /\*\*`answered`\*\*/);
  });
  test("what can be undone, and what can't", () => {
    const rows = section(judging, "A question").split("\n").filter((l) => l.startsWith("| `") && !l.startsWith("| `touches`"));
    const said = rows.map((r) => [[...r.split(":")[0].matchAll(/`(\w+)`/g)].map((m) => m[1]), / yes/.test(r)]);
    assert.deepEqual(said.flatMap(([names, yes]) => names.map((n) => [n, yes])), Object.entries(TOUCHES).map(([n, [yes]]) => [n, yes]));
  });
  test("each number", () => {
    assert.deepEqual([minutes(TIMES.answer), minutes(TIMES.still), minutes(TIMES.limit), minutes(TIMES.awake), minutes(TIMES.atWork), minutes(TIMES.look), minutes(TIMES.call), LIMITS.rounds, LIMITS.backs, LIMITS.parts, LIMITS.tries, LIMITS.told], [15, 30, 720, 6, 60, 3, 9.5, 3, 3, 5, 3, 3]);
    for (const [text, words] of [
      [record, "| after 15 minutes. While its builder is there, people are told that it decides"], [record, "After half an hour in which nothing moves"], [record, "after 12 hours in which nothing changed"], [record, "given six minutes before"], [record, "an hour after it was last heard"], [record, "about every three minutes"], [record, "after the third time, the choice that changes nothing"], [record, "twenty versions back"],
      [page, "waits up to nine and a half minutes"], [page, "sets a log aside after three failed reviews"], [judging, "After three it sets the log aside"], [record, "three times at most"], [judging, "One to five parts"], [judging, "a quarter of an hour later nobody has answered"], [judging, "After three send backs by agents Logbook takes no more"], [readme, "after agents sent it back three times"],
      [readme, "within a quarter of an hour"], [readme, "for half an hour, it says once what is needed"], [readme, "After 12 hours without any change"], [readme, "After three reviews that asked for changes it is set aside"],
    ]) assert.ok(flat(text).includes(words), words);
    assert.match(driver, /OLDER_VERSIONS = 20;/);
  });
  test("each way it ends", () => {
    const ends = [...script.slice(script.indexOf("const ENDS = {"), script.indexOf("\n};", script.indexOf("const ENDS = {"))).matchAll(/^ {2}"?([\w-]+)"?: /gm)].map((m) => m[1]);
    assert.ok(ends.length > 10);
    for (const why of ends) assert.ok(section(record, "How it ends").includes(`\`${why}\``), why);
    for (const [, why] of `${driver}${read("skills/project/scripts/project-rules.mjs")}`.matchAll(/new Over\("([\w-]+)"|why: "(?:[\w-]+)", tell/g)) if (why) assert.ok(ends.includes(why), why);
  });
  test("what the owner decided, in words an agent and a person read", () => {
    const wrote = flat(section(judging, "What a person wrote"));
    assert.ok(wrote.includes("`release` also has a log **built again**") && wrote.includes("Say in a `brief` beside it what should be different"));
    assert.ok(flat(section(judging, "A question")).includes("**what the builder recommends is never yours to say.**"));
    // whoever builds it decides; the driver only where nobody does
    assert.ok(flat(section(judging, "A question")).includes("While somebody is, whoever builds it decides, by this same rule, and you aren't asked."));
    assert.ok(flat(readme).includes("is decided by whoever builds the log") && flat(readme).includes("Only when that builder is gone does the driver decide"));
    assert.ok(flat(section(judging, "A stuck log")).includes("never one that said READY"));
    // the count goes on over the driver's own send back
    assert.ok(flat(section(judging, "A stuck log")).includes("since a person, or a new build, last had the log built again") && flat(record).includes("It begins anew when a person has the log built again, or a new build starts it. It goes on after the driver's own send back, and in a new build that holds the log because its last review asked for changes"));
    assert.ok(flat(section(judging, "What a person wrote")).includes("What they write in a log's own run after its question was settled without them comes to you in the same way"));
    assert.ok(flat(readme).includes("After a pause it has ended, too: start it again once the build goes on."));
    // a driver that has ended hears nobody: write first, then start it
    assert.ok(flat(readme).includes("If the driver has ended, start it again after that.") && flat(readme).includes("What you write there after that is read once you start it again, as long as the build isn't finished."));
    assert.ok(flat(record).includes("What people write after that is read when a driver is started again,** before all else; in a finished build it never is."));
    for (const text of [judging, readme, record]) assert.doesNotMatch(flat(text), /send(ing)? it back in Logbook/i);
    assert.ok(flat(readme).includes("whoever pressed Go gets no notice of these posts yet"));
    assert.ok(flat(section(record, "What ends each wait")).includes("Nothing is done because of a reply."));
  });
  test("the record's name, how it signs, and each kind of decision", () => {
    assert.ok([record, readme].every((t) => t.includes(`\`${STATE_SPEC}\``)) && record.includes(`signed "${SIGNED}"`));
    const kinds = new Set([...`${driver}${read("skills/project/scripts/project-rules.mjs")}`.matchAll(/\bkind: "(\w+)"/g)].map((m) => m[1]).filter((k) => !["note", "status"].includes(k)));
    for (const kind of kinds) assert.match(section(record, "Where everything is"), new RegExp(`\`${kind}\``), kind);
  });
  test("the exit codes, and the commands as the script takes them", () => {
    assert.match(page, /exit code 1\)/);
    assert.match(page, /\*\*Exit code 2\*\* \(`stopped=`\)/);
    assert.match(page, /\*\*Exit code 3\*\*/);
    assert.match(page, /project\.mjs" next PRJ-N --session <your session id>/);
    for (const flag of [...page.matchAll(/(?<!-)(--[a-z][a-z-]+)/g)].map((m) => m[1].slice(2))) assert.ok(script.includes(`"${flag}"`), flag);
  });
});

describe("the page itself", () => {
  test("it comes through a compaction whole, and says first what to do after one", () => {
    assert.ok(page.length <= 9_000, `${page.length} characters, read on every run`);
    const at = page.indexOf("**Resumed, compacted, or taking over from another session? Read this page again from its file");
    assert.ok(at > 0 && at < page.indexOf("\n## "));
  });
  test("it is a command that takes a project, and says what it won't do", () => {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(page)[1];
    assert.match(front, /^name: project$/m);
    assert.match(front, /^argument-hint: PRJ-N$/m);
    assert.match(front, /never merges, never widens the project and never changes a rule/);
    assert.ok(/^description: (.*)$/m.exec(front)[1].length <= 1024);
  });
  test("it waits in the foreground, and never ends its turn before the end", () => {
    const goes = flat(section(page, "How it goes"));
    for (const words of ["in the foreground, with the longest timeout your shell takes", "Never end your turn before that, never ask in the terminal, never schedule a wake-up, and don't put it in the background"]) assert.ok(goes.includes(words), words);
  });
  test("it promises nothing that isn't there: who merges, who starts it, who checks the whole", () => {
    assert.ok(flat(readme).includes("For now you start it yourself"));
    assert.ok(flat(record).includes("Nobody has checked the whole against the done statement when a driver ends."));
  });
  test("runs it joins, it joins as lead", () => {
    assert.match(flat(read("skills/_shared/run-session.md")), /`logbook:project` joins a run as lead to read it; its script does that, under one id for all drivers of one project \(`project-driver:PRJ-4`\)/);
    assert.match(driver, /report_run", \{ ref, session: this\.seat, role: "lead" \}/);
    assert.match(driver, /seat: `project-driver:\$\{ref\}`/);
  });
});
