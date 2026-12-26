// trial-merge.mjs end to end, in throwaway repositories, and its rules on
// their own. Each world is a bare "origin", a peer clone that pushes the other
// side's branches and pull request refs, and a work clone the script runs in.
// gh is a stub on PATH that answers from a table, so nothing reaches GitHub.
// Git reads no config of the machine's: a global file of the test's own, and
// no system file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAVEAT,
  LIST_MAX,
  cannotRun,
  classify,
  describe,
  gitIsNewEnough,
  gitVersion,
  parseArgs,
  parseLsRemote,
  parseMergeTree,
  parsePr,
  parseSymref,
  COMMON_FILES,
  isCommonFile,
  namesAny,
  numberOnlyRefusal,
} from "../trial-merge-rules.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "trial-merge.mjs");
const REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

// ---------------------------------------------------------------------------
// The rules

test("arguments: one of --pr or --branch, names git cannot take as options refused", () => {
  assert.deepEqual(parseArgs(["--pr", "318", "--expect-file", "a.ts", "--expect-file=lib/x/"]), { pr: "318", branch: null, base: null, remote: "origin", expectBranch: null, expectFiles: ["a.ts", "lib/x/"], json: false });
  assert.deepEqual(parseArgs(["--pr", "https://github.com/acme/app/pull/318"]).expectFiles, []);
  assert.deepEqual(parseArgs(["--branch=log-15", "--base", "develop", "--json"]), { pr: null, branch: "log-15", base: "develop", remote: "origin", expectBranch: null, expectFiles: [], json: true });
  // A number alone could be another repository's pull request: it needs the warning's files.
  // A number with no --expect-file is not bad arguments: the script refuses it in one can't-run line (below).
  assert.deepEqual(parseArgs(["--pr", "318"]).expectFiles, []);
  assert.equal(parseArgs(["--pr", "318"]).usage, undefined);
  assert.match(parseArgs(["--branch", "x", "--expect-file", "a.ts"]).usage, /--expect-file goes with --pr/);
  assert.match(parseArgs([]).usage, /one of --pr or --branch/);
  assert.match(parseArgs(["--pr", "1", "--branch", "x"]).usage, /one of --pr or --branch/);
  assert.match(parseArgs(["--pr", "abc"]).usage, /number or a GitHub pull request URL/);
  assert.match(parseArgs(["--branch", "--upload-pack=evil"]).usage, /needs a value|not a name/);
  assert.match(parseArgs(["--branch=-x"]).usage, /not a name git takes/);
  assert.match(parseArgs(["--branch", "a b"]).usage, /not a name git takes/);
  assert.match(parseArgs(["--base", "main", "--base", "dev", "--pr", "2"]).usage, /given twice/);
  assert.match(parseArgs(["--pr"]).usage, /needs a value/);
  assert.match(parseArgs(["--what", "1"]).usage, /unknown argument/);
  assert.equal(parseArgs(["--pr", "7", "--expect-file", "f", "--expect-branch", "log-15"]).expectBranch, "log-15");
  assert.match(parseArgs(["--branch", "x", "--expect-branch", "y"]).usage, /--expect-branch goes with --pr/);
  assert.match(parseArgs(["--pr", "7", "--expect-file", "f", "--expect-branch", "-x"]).usage, /not a name git takes/);
});

test("a pull request by number or by URL; the URL says its repository", () => {
  assert.deepEqual(parsePr("318"), { number: 318, repo: null });
  assert.deepEqual(parsePr("#318"), { number: 318, repo: null });
  assert.deepEqual(parsePr("https://github.com/Acme/App/pull/318"), { number: 318, repo: "acme/app" });
  assert.deepEqual(parsePr("https://github.com/acme/app/pull/318/files"), null);
  assert.deepEqual(parsePr("https://github.com/acme/app/pull/318#issuecomment-1"), { number: 318, repo: "acme/app" });
  assert.equal(parsePr("0"), null);
  assert.equal(parsePr("https://gitlab.com/acme/app/pull/3"), null);
});

test("the warning's files match a pull request's changes by path, by folder, and by a path the warning cut short", () => {
  assert.equal(namesAny(["f.txt"], ["a", "f.txt"]), true);
  assert.equal(namesAny(["lib/x/"], ["lib/x/a.ts"]), true);
  assert.equal(namesAny(["lib/very/long/pa…"], ["lib/very/long/path.ts"]), true);
  assert.equal(namesAny(["f.txt"], ["g.txt", "f.txt.bak"]), false);
  assert.equal(namesAny(["lib/x"], ["lib/xy.ts"]), false);
  assert.equal(namesAny([], ["f.txt"]), false);
});

test("the files nearly every change edits, in any folder and any case, are no evidence on either side", () => {
  assert.deepEqual(COMMON_FILES, ["README.md", "CLAUDE.md", "AGENTS.md", "CHANGELOG.md"]);
  for (const f of ["README.md", "docs/README.md", "pkg/a/CLAUDE.md", "AGENTS.md", "CHANGELOG.md", "readme.md", "Changelog.md"]) assert.equal(isCommonFile(f), true, f);
  for (const f of ["README.txt", "lib/readme.ts", "docs/", "MY-README.md"]) assert.equal(isCommonFile(f), false, f);
  // The warning names README.md and a real file; this pull request changed README.md only: no match.
  assert.equal(namesAny(["lib/db/schema.ts", "README.md"], ["README.md"]), false);
  assert.equal(namesAny(["docs/README.md"], ["docs/README.md"]), false);
  // A folder, or a path cut short, matched only through a common file: no match.
  assert.equal(namesAny(["docs/"], ["docs/README.md"]), false);
  assert.equal(namesAny(["docs/READ…"], ["docs/README.md"]), false);
  // README.md and a real file both match: the real file is the evidence.
  assert.equal(namesAny(["lib/db/schema.ts", "README.md"], ["README.md", "lib/db/schema.ts"]), true);
});

test("a number the files cannot tell from another repository's is refused before anything is asked", () => {
  assert.match(numberOnlyRefusal(7, []), /^pull request #7 was named by number only, with no --expect-file: when every file the warning names is \(only expected\), that run has changed none of them yet, so there is nothing to trial-merge$/);
  assert.match(numberOnlyRefusal(7, ["README.md", "docs/CLAUDE.md"]), /^pull request #7 was named by number only, and the warning names only files nearly every change edits \(README\.md, docs\/CLAUDE\.md\): they cannot tell this repository's #7 from another's, so give its URL$/);
  assert.equal(numberOnlyRefusal(7, ["README.md", "lib/x.ts"]), null);
  // Each still fits the one line whole.
  for (const why of [numberOnlyRefusal(318, []), numberOnlyRefusal(318, ["README.md", "CLAUDE.md", "AGENTS.md", "CHANGELOG.md", "docs/README.md"])]) {
    assert.equal(cannotRun(why), `trial-merge: can't run: ${why}.`);
  }
});

test("git 2.38 or later trial-merges; older does not", () => {
  assert.deepEqual(gitVersion("git version 2.39.5 (Apple Git-154)"), [2, 39]);
  assert.equal(gitIsNewEnough([2, 38]), true);
  assert.equal(gitIsNewEnough([3, 0]), true);
  assert.equal(gitIsNewEnough([2, 37]), false);
  assert.equal(gitIsNewEnough(gitVersion("not git")), false);
});

test("what merge-tree, ls-remote and a symref say", () => {
  const tree = "a".repeat(40);
  assert.deepEqual(parseMergeTree(`${tree}\0`, 0), { files: [] });
  assert.deepEqual(parseMergeTree(`${tree}\0b.ts\0a.ts\0b.ts\0`, 1), { files: ["a.ts", "b.ts"] });
  assert.ok(parseMergeTree("", 128).error);
  assert.ok(parseMergeTree(`${tree}\0`, 1).error, "a conflict with no file named is not taken for clean");
  assert.equal(parseLsRemote(`${"c".repeat(40)}\trefs/pull/7/head\n`), "c".repeat(40));
  assert.equal(parseLsRemote(""), null);
  assert.equal(parseSymref(`ref: refs/heads/develop\tHEAD\n${"d".repeat(40)}\tHEAD\n`), "develop");
});

test("a conflict the other side already has with the base, in a file this work did not change, is listed apart", () => {
  assert.deepEqual(classify({ conflicts: [], baseConflicts: [], changed: ["x"] }), { result: "clean", work: [], base: [] });
  assert.deepEqual(classify({ conflicts: ["a", "f"], baseConflicts: ["f"], changed: ["a"] }), { result: "conflicts", work: ["a"], base: ["f"] });
  assert.deepEqual(classify({ conflicts: ["f"], baseConflicts: ["f"], changed: ["g"] }), { result: "base_only", work: [], base: ["f"] });
  // This work changed it too: it is this work's conflict as well, never hidden as the base's.
  assert.deepEqual(classify({ conflicts: ["f"], baseConflicts: ["f"], changed: ["f"] }), { result: "conflicts", work: ["f"], base: [] });
  // Not a conflict on the base: it comes with this branch, touched or not.
  assert.deepEqual(classify({ conflicts: ["h"], baseConflicts: [], changed: [] }), { result: "conflicts", work: ["h"], base: [] });
});

test("the lines: the answer first, the caveat on a clean merge, the base's conflicts apart, long lists cut", () => {
  const pr = { pr: 318, branch: "log-15-inbox" };
  assert.deepEqual(describe({ result: "clean", work: [], base: [] }, pr, { baseName: "main", dirty: false }), [
    "Trial merge with pull request #318 (log-15-inbox): merges cleanly.",
    CAVEAT,
  ]);
  assert.match(CAVEAT, /A clean merge does not prove the two work together/);
  assert.deepEqual(describe({ result: "conflicts", work: ["a.ts"], base: ["CLAUDE.md", "b.ts"] }, { pr: null, branch: "x" }, { baseName: "main", dirty: true }), [
    "Trial merge with branch x: conflicts in 1 file because of this work: a.ts.",
    "Apart from these, it already conflicts with main in 2 files, not because of this work: CLAUDE.md, b.ts.",
    "Only committed work was tried: the changes not yet committed here are not in it.",
  ]);
  assert.deepEqual(describe({ result: "base_only", work: [], base: ["f"] }, pr, { baseName: "develop", dirty: false }), [
    "Trial merge with pull request #318 (log-15-inbox): no conflict because of this work.",
    "It already conflicts with develop in 1 file, not because of this work: f.",
    CAVEAT,
  ]);
  const many = Array.from({ length: LIST_MAX + 3 }, (_, i) => `f${i}`);
  const [line] = describe({ result: "conflicts", work: many, base: [] }, pr, { baseName: "main", dirty: false });
  assert.match(line, new RegExp(`conflicts in ${LIST_MAX + 3} files because of this work: f0, .*f${LIST_MAX - 1} and 3 more\\.$`));
  assert.equal(cannotRun("gh is not installed here."), "trial-merge: can't run: gh is not installed here.");
  // A pull request named by number only: the first line says which repository it assumed, so a relayed first line keeps it.
  const assumed = describe({ result: "clean", work: [], base: [] }, pr, { baseName: "main", dirty: true, assumedRepo: "acme/app" });
  assert.equal(assumed[0], "Trial merge with pull request #318 in acme/app (log-15-inbox; named by number only): merges cleanly.");
  assert.equal(assumed.length, 3);
  assert.equal(describe({ result: "clean", work: [], base: [] }, { pr: 318, branch: null }, { baseName: "main", dirty: false, assumedRepo: "acme/app" })[0], "Trial merge with pull request #318 in acme/app (named by number only): merges cleanly.");
  const local = describe({ result: "clean", work: [], base: [] }, { pr: null, branch: "x" }, { baseName: "main", dirty: false, localBranch: "origin" });
  assert.equal(local.at(-1), "origin has no branch x: this clone's own branch of that name was tried.");
  // The remote could not be reached: never "has no branch", which it may well have.
  const unreachable = describe({ result: "clean", work: [], base: [] }, { pr: null, branch: "x" }, { baseName: "main", dirty: false, localBranch: "origin", remoteUnreachable: true });
  assert.equal(unreachable.at(-1), "origin could not be reached: this clone's own branch x was tried, which may not be what origin has.");
});

// ---------------------------------------------------------------------------
// End to end

/** One line on stderr, `trial-merge: can't run: …`, nothing on stdout, exit 1. */
const oneLine = (r, re) => {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.split("\n").filter(Boolean).length, 1, r.stderr);
  assert.match(r.stderr, /^trial-merge: can't run: /);
  assert.match(r.stderr, re);
};

function world(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trial-merge-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(root, "gitconfig"), "[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n");
  const env = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", PATH: `${bin}:${process.env.PATH}`, FAKE_GH: join(root, "gh.json") };
  const git = (cwd, ...args) => execFileSync(REAL_GIT, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", origin);
  const peer = join(root, "peer");
  git(root, "clone", "-q", origin, peer);
  const write = (dir, files) => {
    for (const [p, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), body);
    }
  };
  const commit = (dir, files, msg = "change") => {
    write(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", msg);
    return git(dir, "rev-parse", "HEAD");
  };
  commit(peer, { "f.txt": "one\ntwo\nthree\n", "g.txt": "g\n", "k.txt": "k1\nk2\nk3\n", "README.md": "hi\n" }, "base");
  git(peer, "push", "-q", "origin", "main");
  const work = join(root, "work");
  git(root, "clone", "-q", origin, work);
  // A gh stub: answers from gh.json, the longest key its arguments start with.
  writeFileSync(
    join(root, "gh.mjs"),
    `import { readFileSync } from "node:fs";
const table = JSON.parse(readFileSync(process.env.FAKE_GH, "utf8"));
const asked = process.argv.slice(2).join(" ");
const key = Object.keys(table).filter((k) => asked.startsWith(k)).sort((a, b) => b.length - a.length)[0];
const a = key === undefined ? { status: 1, stderr: "no such thing" } : table[key];
if (a.stdout) process.stdout.write(a.stdout);
if (a.stderr) process.stderr.write(a.stderr + "\\n");
process.exit(a.status ?? 0);
`,
  );
  const gh = (table) => {
    writeFileSync(join(root, "gh.json"), JSON.stringify({ "--version": { stdout: "gh version 2.0.0\n" }, "repo view": { stdout: "acme/app\n" }, ...table }));
    writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(root, "gh.mjs")}" "$@"\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  gh({}); // never the machine's own gh
  const pushPr = (n, branch) => git(peer, "push", "-q", "origin", `${branch}:refs/heads/${branch}`, `${branch}:refs/pull/${n}/head`);
  const trial = (args, more = {}) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: more.cwd ?? work, env: more.env ?? env, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { root, bin, env, git, origin, peer, work, commit, write, gh, pushPr, trial };
}

/** Every file under .git but its objects, by content, and the work tree's files: what a trial must not change. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(dir, p);
      if (rel === join(".git", "objects")) continue;
      if (e.isDirectory()) walk(p);
      else out[rel] = `${createHash("sha256").update(readFileSync(p)).digest("hex")} ${statSync(p).mtimeMs}`;
    }
  };
  walk(dir);
  return out;
}

test("clean: merges cleanly, says a clean merge proves nothing more, and changes no file, index or ref", (t) => {
  const w = world(t);
  w.git(w.peer, "checkout", "-q", "-b", "other");
  w.commit(w.peer, { "h.txt": "new\n" });
  w.git(w.peer, "push", "-q", "origin", "other");
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "g.txt": "mine\n" });
  const before = snapshot(w.work);
  const r = w.trial(["--branch", "other", "--base", "main"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Trial merge with branch other: merges cleanly.\n${CAVEAT}\n`);
  assert.deepEqual(snapshot(w.work), before, "no file in the work tree or under .git (objects aside) changed: no FETCH_HEAD, no ref, the index untouched");
  assert.equal(w.git(w.work, "branch", "--show-current"), "mine");
});

test("a new conflict, with a pull request: the files this work conflicts in, and nothing changed", (t) => {
  const w = world(t);
  w.git(w.peer, "checkout", "-q", "-b", "log-15");
  w.commit(w.peer, { "f.txt": "one\nPEER\nthree\n" });
  w.pushPr(7, "log-15");
  w.gh({ "pr view 7": { stdout: JSON.stringify({ number: 7, url: "https://github.com/acme/app/pull/7", headRefName: "log-15", baseRefName: "main", headRefOid: w.git(w.peer, "rev-parse", "log-15") }) }, "pr view --json baseRefName": { stdout: "main\n" } });
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "f.txt": "one\nMINE\nthree\n" });
  const before = snapshot(w.work);
  const r = w.trial(["--pr", "7", "--expect-file", "f.txt"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "Trial merge with pull request #7 in acme/app (log-15; named by number only): conflicts in 1 file because of this work: f.txt.\n");
  assert.deepEqual(snapshot(w.work), before);
  const j = JSON.parse(w.trial(["--pr", "#7", "--expect-file", "f.txt", "--json"]).stdout);
  assert.deepEqual({ ...j, other: { ...j.other, sha: undefined } }, { result: "conflicts", other: { pr: 7, branch: "log-15", sha: undefined, label: "pull request #7 in acme/app (log-15; named by number only)" }, base: "main", work: ["f.txt"], base_conflicts: [], dirty: false, assumed_repo: "acme/app", local_branch: false, remote_unreachable: false });
  assert.equal(j.other.sha, w.git(w.peer, "rev-parse", "log-15"));
});

/** A pull request cut from an older main that main has since conflicted with, in f.txt; this branch is cut from the newer main. */
function staleBase(t) {
  const w = world(t);
  w.git(w.peer, "checkout", "-q", "-b", "old");
  w.commit(w.peer, { "f.txt": "one\nOLD\nthree\n", "k.txt": "k1\nOLD\nk3\n" });
  w.pushPr(8, "old");
  w.git(w.peer, "checkout", "-q", "main");
  w.commit(w.peer, { "f.txt": "one\nNEWER MAIN\nthree\n" });
  w.git(w.peer, "push", "-q", "origin", "main");
  const pr8 = { stdout: JSON.stringify({ number: 8, url: "https://github.com/acme/app/pull/8", headRefName: "old", baseRefName: "main", headRefOid: w.git(w.peer, "rev-parse", "old") }) };
  w.gh({ "pr view 8": pr8, "pr view https://github.com/acme/app/pull/8": pr8, "pr view --json baseRefName": { stdout: "main\n" } });
  w.git(w.work, "pull", "-q", "--ff-only", "origin", "main");
  w.git(w.work, "checkout", "-q", "-b", "mine");
  return w;
}

test("a conflict the other pull request already has with its base is told apart from this work", (t) => {
  const w = staleBase(t);
  w.commit(w.work, { "g.txt": "mine\n" });
  const before = snapshot(w.work);
  const r = w.trial(["--pr", "https://github.com/acme/app/pull/8"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ["Trial merge with pull request #8 (old): no conflict because of this work.", "It already conflicts with main in 1 file, not because of this work: f.txt.", CAVEAT, ""].join("\n"));
  assert.deepEqual(snapshot(w.work), before);
});

test("both at once: this work's conflict first, the base's listed apart", (t) => {
  const w = staleBase(t);
  w.commit(w.work, { "k.txt": "k1\nMINE\nk3\n" });
  const r = w.trial(["--pr", "8", "--expect-file", "f.txt", "--expect-file", "k.txt", "--base", "main"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, ["Trial merge with pull request #8 in acme/app (old; named by number only): conflicts in 1 file because of this work: k.txt.", "Apart from these, it already conflicts with main in 1 file, not because of this work: f.txt.", ""].join("\n"));
});

test("a pull request by number with the warning's branch: tried when gh's branch is that one, refused in one line when not", (t) => {
  const w = staleBase(t);
  w.commit(w.work, { "g.txt": "mine\n" });
  const r = w.trial(["--pr", "8", "--expect-file", "k.txt", "--expect-branch", "old"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Trial merge with pull request #8 in acme\/app \(old; named by number only\): no conflict because of this work\./);
  // Another repository's #8 on the board: this repository's #8 is on another branch.
  oneLine(w.trial(["--pr", "8", "--expect-file", "k.txt", "--expect-branch", "log-15-inbox"]), /pull request #8 in acme\/app is on branch old, not on log-15-inbox as the warning says: the warning's pull request may be in another repository/);
});

test("a warning's #7 from another repository: this repository's own, unrelated #7 is refused in one line, never tried", (t) => {
  const w = world(t);
  // This repository's #7 changes h.txt only; the warning's #7 (elsewhere on the board) changed f.txt.
  w.git(w.peer, "checkout", "-q", "-b", "unrelated");
  w.commit(w.peer, { "h.txt": "new\n" });
  w.pushPr(7, "unrelated");
  w.gh({ "pr view 7": { stdout: JSON.stringify({ number: 7, url: "https://github.com/acme/app/pull/7", headRefName: "unrelated", baseRefName: "main", headRefOid: w.git(w.peer, "rev-parse", "unrelated") }) }, "pr view --json baseRefName": { stdout: "main\n" } });
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "f.txt": "one\nMINE\nthree\n" });
  const before = snapshot(w.work);
  oneLine(w.trial(["--pr", "7", "--expect-file", "f.txt", "--expect-file", "CLAUDE.md"]), /pull request #7 in acme\/app changed none of the files the warning names \(f\.txt; CLAUDE\.md not counted, as nearly every change edits it\): the warning's pull request may be in another repository/);
  assert.deepEqual(snapshot(w.work), before);
  // Named by its URL, it is that pull request whatever the files: tried.
  w.gh({ "pr view https://github.com/acme/app/pull/7": { stdout: JSON.stringify({ number: 7, url: "https://github.com/acme/app/pull/7", headRefName: "unrelated", baseRefName: "main", headRefOid: w.git(w.peer, "rev-parse", "unrelated") }) } });
  const byUrl = w.trial(["--pr", "https://github.com/acme/app/pull/7", "--base", "main"]);
  assert.equal(byUrl.status, 0, byUrl.stderr);
  assert.match(byUrl.stdout, /^Trial merge with pull request #7 \(unrelated\): merges cleanly\./);
});

/** This repository's #7, on branch `unrelated`, changing `files`; gh answers for it by number. */
function prSeven(t, files) {
  const w = world(t);
  w.git(w.peer, "checkout", "-q", "-b", "unrelated");
  w.commit(w.peer, files);
  w.pushPr(7, "unrelated");
  w.gh({ "pr view 7": { stdout: JSON.stringify({ number: 7, url: "https://github.com/acme/app/pull/7", headRefName: "unrelated", baseRefName: "main", headRefOid: w.git(w.peer, "rev-parse", "unrelated") }) }, "pr view --json baseRefName": { stdout: "main\n" } });
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "README.md": "mine\n" });
  return w;
}

test("a warning's #7 sharing only README.md with this repository's #7: refused in one line, never tried", (t) => {
  // This repository's #7 changes README.md only; the warning's #7 (elsewhere on the board) changed lib/db/schema.ts and README.md.
  const w = prSeven(t, { "README.md": "theirs\n" });
  const before = snapshot(w.work);
  oneLine(
    w.trial(["--pr", "7", "--expect-file", "lib/db/schema.ts", "--expect-file", "README.md"]),
    /^trial-merge: can't run: pull request #7 in acme\/app changed none of the files the warning names \(lib\/db\/schema\.ts; README\.md not counted, as nearly every change edits it\): the warning's pull request may be in another repository\.\n$/,
  );
  // The warning names README.md alone (in any folder): nothing can tell the two #7s apart, and gh is never asked.
  w.gh({});
  oneLine(w.trial(["--pr", "7", "--expect-file", "README.md", "--expect-file", "docs/CLAUDE.md"]), /pull request #7 was named by number only, and the warning names only files nearly every change edits \(README\.md, docs\/CLAUDE\.md\): they cannot tell this repository's #7 from another's, so give its URL/);
  assert.deepEqual(snapshot(w.work), before);
});

test("README.md and a real file both match: the real file makes it the warning's, and it is tried", (t) => {
  const w = prSeven(t, { "README.md": "theirs\n", "lib/db/schema.ts": "table\n" });
  const r = w.trial(["--pr", "7", "--expect-file", "lib/db/schema.ts", "--expect-file", "README.md"]);
  assert.equal(r.status, 0, r.stderr);
  // The assumption leads, so the first line relayed alone still carries it.
  assert.equal(r.stdout, "Trial merge with pull request #7 in acme/app (unrelated; named by number only): conflicts in 1 file because of this work: README.md.\n");
});

test("a number with no --expect-file (every file the warning names is only expected): one line, nothing to try", (t) => {
  const w = prSeven(t, { "h.txt": "new\n" });
  const before = snapshot(w.work);
  oneLine(w.trial(["--pr", "7"]), /pull request #7 was named by number only, with no --expect-file: when every file the warning names is \(only expected\), that run has changed none of them yet, so there is nothing to trial-merge/);
  const j = w.trial(["--pr", "7", "--json"]);
  assert.equal(j.status, 1);
  assert.equal(JSON.parse(j.stdout).result, "cannot_run");
  assert.deepEqual(snapshot(w.work), before);
});

test("a remote that cannot be reached: this clone's own branch is tried, and the answer never says the remote lacks it", (t) => {
  const w = world(t);
  w.git(w.work, "checkout", "-q", "-b", "here-only");
  w.commit(w.work, { "h.txt": "new\n" });
  w.git(w.work, "checkout", "-q", "main");
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "g.txt": "mine\n" });
  w.git(w.work, "remote", "add", "gone", join(w.root, "no-such-remote.git"));
  const before = snapshot(w.work);
  const r = w.trial(["--branch", "here-only", "--base", "main", "--remote", "gone"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Trial merge with branch here-only: merges cleanly.\n${CAVEAT}\ngone could not be reached: this clone's own branch here-only was tried, which may not be what gone has.\n`);
  assert.doesNotMatch(r.stdout, /has no branch/);
  const j = JSON.parse(w.trial(["--branch", "here-only", "--base", "main", "--remote", "gone", "--json"]).stdout);
  assert.equal(j.local_branch, true);
  assert.equal(j.remote_unreachable, true);
  assert.deepEqual(snapshot(w.work), before);
});

test("a branch the remote does not have: this clone's own is tried, and the answer says so", (t) => {
  const w = world(t);
  w.git(w.work, "checkout", "-q", "-b", "here-only");
  w.commit(w.work, { "h.txt": "new\n" });
  w.git(w.work, "checkout", "-q", "main");
  w.git(w.work, "checkout", "-q", "-b", "mine");
  w.commit(w.work, { "g.txt": "mine\n" });
  const r = w.trial(["--branch", "here-only", "--base", "main"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Trial merge with branch here-only: merges cleanly.\n${CAVEAT}\norigin has no branch here-only: this clone's own branch of that name was tried.\n`);
});

test("the commit gh names must be the one the remote has: a fork whose gh default is upstream is refused", (t) => {
  const w = staleBase(t);
  w.commit(w.work, { "g.txt": "mine\n" });
  const elsewhere = "e".repeat(40);
  w.gh({ "pr view 8": { stdout: JSON.stringify({ number: 8, url: "https://github.com/acme/app/pull/8", headRefName: "old", headRefOid: elsewhere }) }, "pr view --json baseRefName": { stdout: "main\n" } });
  oneLine(w.trial(["--pr", "8", "--expect-file", "k.txt"]), /gh says pull request #8 is at eeeeeee, but origin has [0-9a-f]{7}: gh's repository may not be origin's, or the pull request just moved/);
});

test("can't run: a shallow clone says it is shallow", (t) => {
  const w = staleBase(t);
  const shallow = join(w.root, "shallow");
  w.git(w.root, "clone", "-q", "--depth", "1", `file://${w.origin}`, shallow);
  w.git(shallow, "checkout", "-q", "-b", "mine");
  w.commit(shallow, { "g.txt": "mine\n" });
  oneLine(w.trial(["--pr", "8", "--expect-file", "k.txt", "--base", "main"], { cwd: shallow }), /this clone is shallow, so git cannot find where the two branches meet: fetch its whole history first \(git fetch --unshallow\)/);
});

test("only committed work is tried, and the answer says so; the uncommitted change stays as it was", (t) => {
  const w = world(t);
  w.git(w.peer, "checkout", "-q", "-b", "other");
  w.commit(w.peer, { "h.txt": "new\n" });
  w.git(w.peer, "push", "-q", "origin", "other");
  w.write(w.work, { "g.txt": "not committed\n" });
  const before = snapshot(w.work);
  // No --base, and gh finds no pull request for this branch: the remote's default branch.
  const r = w.trial(["--branch", "other"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /merges cleanly\.\n.*\nOnly committed work was tried: the changes not yet committed here are not in it\.\n$/);
  assert.deepEqual(snapshot(w.work), before);
  assert.equal(readFileSync(join(w.work, "g.txt"), "utf8"), "not committed\n");
});

// ---------------------------------------------------------------------------
// When it cannot run: one line, exit 1, nothing on stdout


test("can't run: git older than 2.38", (t) => {
  const w = world(t);
  const old = join(w.root, "oldgit");
  mkdirSync(old);
  writeFileSync(join(old, "git"), `#!/bin/sh\ncase " $* " in *" --version "*) echo "git version 2.30.1"; exit 0;; esac\nexec "${REAL_GIT}" "$@"\n`);
  chmodSync(join(old, "git"), 0o755);
  oneLine(w.trial(["--branch", "main"], { env: { ...w.env, PATH: `${old}:${w.env.PATH}` } }), /git 2\.30 is older than 2\.38/);
});

test("can't run: no gh for a pull request", (t) => {
  const w = world(t);
  const only = join(w.root, "onlygit");
  mkdirSync(only);
  symlinkSync(REAL_GIT, join(only, "git"));
  oneLine(w.trial(["--pr", "7", "--expect-file", "f.txt"], { env: { ...w.env, PATH: only } }), /gh is not installed here/);
});

test("can't run: a pull request in another repository", (t) => {
  const w = world(t);
  const url = "https://github.com/someone/else/pull/3";
  w.gh({ [`pr view ${url}`]: { stdout: JSON.stringify({ number: 3, url, headRefName: "x" }) } });
  oneLine(w.trial(["--pr", url]), /pull request https:\/\/github\.com\/someone\/else\/pull\/3 is in another repository \(someone\/else\), not in acme\/app/);
});

test("can't run: no such branch, not a repository, a pull request gh cannot find", (t) => {
  const w = world(t);
  oneLine(w.trial(["--branch", "nope"]), /there is no branch nope on origin or in this clone/);
  const plain = join(w.root, "plain");
  mkdirSync(plain);
  oneLine(w.trial(["--branch", "main"], { cwd: plain }), /not inside a git repository/);
  w.gh({});
  oneLine(w.trial(["--pr", "99", "--expect-file", "f.txt"]), /gh could not read pull request 99/);
});

test("bad arguments: exit 2 with the usage", (t) => {
  const w = world(t);
  const r = w.trial(["--pr", "x"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: node trial-merge\.mjs/);
});
