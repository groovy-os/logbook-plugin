// logbook:build names the files it expects to change on its claim, when the
// claim tool's schema has `expects` (LOG-604's server half), tells its person
// of the overlaps the reply lists, and tests a shared-file warning that names
// a pull request or a branch with _shared/scripts/trial-merge.mjs before it
// passes the warning on. logbook:loop and logbook:dispatch hand a builder the
// files when they know them; the hooks never send them. These read the
// SKILL.md files: the skills are prose, and this keeps the prose honest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAVEAT, cannotRun } from "../../../_shared/scripts/trial-merge-rules.mjs";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (...p) => readFileSync(join(SKILLS, ...p), "utf8");
const build = read("build", "SKILL.md");
const flat = (text) => text.replace(/\s+/g, " ");

const section = (heading) => {
  const at = build.indexOf(`\n## ${heading}\n`);
  assert.ok(at >= 0, `build has a "${heading}" section`);
  const end = build.indexOf("\n## ", at + 1);
  return flat(build.slice(at, end < 0 ? undefined : end));
};
const EXPECTS = "Expected files at the claim";
const TRIAL = "Testing a shared-file warning";

test("expects only when the claim tool's schema has it; without it nothing is sent or said", () => {
  const text = section(EXPECTS);
  assert.match(text, /^ ## Expected files at the claim \*\*Only when the tool you claim with has `expects` in its schema\*\* \(`pull_item`, or `pull_items` for logs claimed in one call\), read from the schema as your session lists it, never tested by calling\./);
  assert.match(text, /When it has none, send no `expects` and no `repo`, and say nothing anywhere about expected files or overlaps: claim and build exactly as this skill says\./);
  // Outside its two sections, build names expects or overlaps only where it names the same gate.
  const outside = build
    .split("\n## ")
    .filter((s) => !s.startsWith(`${EXPECTS}\n`) && !s.startsWith(`${TRIAL}\n`))
    .join("\n## ");
  for (const line of outside.split("\n").filter((l) => /expects|overlaps/.test(l))) {
    assert.match(line, /the claim tool's schema has `expects`/, line.slice(0, 80));
  }
});

test("the paths: the brief's, checked against the repository, relative, capped, paths only", () => {
  const text = section(EXPECTS);
  assert.match(text, /The files and folders your log's brief names \(its \*\*Affected modules & files\*\*, and any path its other sections cite\), and the files your orchestrator's dispatch says the log will change; in a fused cluster, every log's\./);
  assert.match(text, /Check each against the repository at the base branch before you send it: keep a file the base branch has \(`git cat-file -e origin\/<base>:<path>` succeeds\), a folder it has/);
  assert.match(text, /Drop a path the repository does not have and the brief does not call new; never guess another in its place\./);
  assert.match(text, /never a leading `\/`, `\\` or `~`, a `\.\.` segment or a drive letter \(one such path and the server refuses the whole claim\)\. At most 500 paths, of at most 300 characters each\. Paths only, never what is in a file\./);
  assert.match(text, /When the schema also has `repo`, send it with them: the `owner\/name` of the repository you build in/);
  // The brief must be read before the claim, unless the dispatch named the files.
  assert.match(text, /When your dispatch named the files, check them and send them on the claim\. Otherwise read the log first with `pull_item\(ref, board\)` without `claim`/);
});

test("expects go only on a call whose reply is read, never from a hook: build, the shared file", () => {
  assert.match(section(EXPECTS), /\*\*Only on the claim, never from a hook or a script\.\*\* Logbook sends your run no warning for what a reply's `overlaps` names, so `expects` goes only on a call whose reply you read: a report nobody reads would silence those warnings for everyone on your run\./);
  const shared = flat(read("_shared", "run-session.md"));
  assert.match(shared, /They never send `expects`, the files you are about to change: those go only on your own claim, whose reply you read\./);
});

test("overlaps: told to the person before any code, then the build carries on; absence is never no overlap", () => {
  const text = section(EXPECTS);
  assert.match(text, /`\[\]`: no other open run has changed, or expects to change, those files\. Say nothing more\./);
  assert.match(text, /No `overlaps` key: the check did not run \(it failed, or the log has no run\)\. Never read that as no overlap, and say nothing about overlaps\./);
  assert.match(text, /\*\*Before you change any code, tell your person\*\*, one line per log: the log and its title, who works on it, its pull request or branch, and the files, those it has changed apart from those it only expects\./);
  assert.match(text, /`common_only: true`/);
  assert.match(text, /\*\*Then carry on\*\*, unless your person tells you otherwise: an overlap is information, never a reason to stop\./);
  assert.match(text, /A dispatched builder tells its person through its orchestrator: the lines go in its report back\./);
  assert.match(text, /→ report_run: one step `note` \(key `<ref>:note:overlaps`\)/);
  // Step 1 points there, under the same gate.
  assert.match(flat(build), /1\. \*\*Pull & claim\.\*\*.*\*\*Expected files\.\*\* Only when the claim tool's schema has `expects`: name on the claim the files you expect to change, checked against the repository, and tell your person of any `overlaps` its reply lists before you change code \("Expected files at the claim"\)\./);
});

test("a shared-file warning naming a pull request or a branch is trial-merged before it is passed on", () => {
  const text = section(TRIAL);
  assert.match(text, /\*\*Only for a warning that names a pull request or a branch\.\*\*/);
  assert.match(text, /When it names the other run's pull request \(`LOG-15's pull request is #318`, or `other_pr` in its payload\) or its branch \(`other_branch`\), find out before you pass it on\./);
  // The script it names is the one beside the skill, from the skill's directory.
  const cmds = [...build.matchAll(/node "<skill dir>\/(\.\.\/_shared\/scripts\/trial-merge\.mjs)" (--pr|--branch) /g)];
  assert.deepEqual(cmds.map((m) => m[2]), ["--pr", "--branch"]);
  assert.match(build, /trial-merge\.mjs" --pr <the pull request's URL> --expect-branch <its branch>\n/);
  // A warning can name another repository's pull request: the URL first, a bare number only with its assumption said.
  assert.match(text, /Pass the pull request's URL \(`other_pr`\) whenever the payload has it, and its branch \(`other_branch`\) as `--expect-branch` whenever the warning gives one: a warning can name a pull request in another repository on the board, and a number alone is looked up in this one\./);
  assert.match(text, /Use a bare number only when the warning gives nothing else\. The answer then ends with the repository it assumed \("This assumes pull request #318 is in acme\/app"\): pass that line on with it\./);
  assert.ok(existsSync(resolve(SKILLS, "build", cmds[0][1])));
  assert.match(text, /changes nothing: no file, no index, no branch/);
  assert.match(text, /\*\*merges cleanly\*\*; - \*\*conflicts in these files because of this work\*\*; - \*\*no conflict because of this work\*\*, with the files the other side already conflicts in with its base\. Those are listed apart/);
  assert.match(text, /\*\*Tell your person the warning and the answer together, in a line or two\*\*/);
  // The caveat in the skill is the one the script prints.
  assert.match(text, /With a clean merge, add that a clean merge does not prove the two work together: nothing has built or tested them as one\./);
  assert.equal(CAVEAT, "A clean merge does not prove the two work together: nothing has built or tested them as one.");
  assert.match(flat(build), /A warning about shared files that names a pull request or a branch is tested before you pass it on \("Testing a shared-file warning"\)\./);
});

test("when the trial merge can't run, one line and the warning as it came", () => {
  const text = section(TRIAL);
  assert.match(text, /\*\*When it can't run\*\* \(no `gh` for a pull request, git older than 2\.38, a pull request in another repository or on another branch than the warning names, a branch it cannot find, a shallow clone\), it prints one line, `trial-merge: can't run: <why>`, and exits 1\. Say that line, and pass the warning on exactly as it came\./);
  assert.ok(cannotRun("x").startsWith("trial-merge: can't run: "), "the line the skill names is the script's");
  assert.match(text, /resolving a conflict it finds, or updating anyone's branch for it, is not yours to do here/);
});

test("loop and dispatch hand a builder the files it expects to change, and relay its overlaps", () => {
  const loop = flat(read("loop", "SKILL.md"));
  assert.match(loop, /\*\*The files it expects to change\.\*\* Put the unit's footprint from Step 1\.6 \(the files checked against the tree\) in the builder's dispatch/);
  assert.match(loop, /When the claim tool's schema has `expects`, the builder names them on its claim without reading the log twice, and tells you of any `overlaps` its reply lists/);
  assert.match(loop, /When the schema has no `expects`, the footprint is still a fair start for the builder, and nobody mentions overlaps\./);
  const dispatch = flat(read("dispatch", "SKILL.md"));
  assert.match(dispatch, /When you already know which files a builder's log will change \(you read its brief, or a triage listed them\), name them in its dispatch: when the claim tool's schema has `expects`, it sends them on its claim/);
});
