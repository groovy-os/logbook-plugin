#!/usr/bin/env node
// Trial-merges this branch with another pull request or branch, and changes
// nothing. No dependencies.
//
//   node trial-merge.mjs (--pr <URL> | --pr <number> --expect-file <path>...
//        | --branch <name>) [--expect-branch <name>] [--base <branch>]
//        [--remote <name>] [--json]
//
//   --pr       the other pull request, by its GitHub URL, or by number. A
//              number is looked up in this repository, and a warning can name
//              another repository's, so a number needs --expect-file and the
//              answer's first line says which repository it assumed. Needs gh.
//   --expect-file
//              with --pr, once per path: a file the warning says the other
//              run changed. A pull request named by number that changed none
//              of them (since it left its base) is refused. README.md,
//              CLAUDE.md, AGENTS.md and CHANGELOG.md, in any folder, count for
//              nothing: nearly every change edits them, so a number given only
//              those (or no file at all) is refused before anything is asked.
//   --expect-branch
//              with --pr: the head branch the other log links. A pull
//              request gh finds on another branch is refused.
//   --branch   the other branch, as the remote has it (else as this clone has
//              it, and the answer says so).
//   --base     the branch this work merges into (default: this branch's pull
//              request's base, as gh says, else the remote's default branch)
//   --remote   the remote to read from (default: origin)
//   --json     one JSON object instead of the lines
//
// Run it from the worktree whose branch is to be tried. It tries HEAD, the
// committed work: what is not committed is not in it, and the answer says so.
//
// Exit 0 with the answer, one of:
//
//   Trial merge with pull request #318 (log-15-inbox): merges cleanly.
//   Trial merge with pull request #318 (log-15-inbox): conflicts in 2 files because of this work: a.ts, b.ts.
//   Trial merge with pull request #318 (log-15-inbox): no conflict because of this work.
//
// and, under the last two, the files the other side already conflicts in
// with the base, listed apart. A pull request named by number only is named
// with the repository it was looked up in, in that first line ("Trial merge
// with pull request #318 in acme/app (log-15-inbox; named by number only): …").
// Exit 1 with one line on stderr when it cannot run,
// `trial-merge: can't run: <why>` (no git, git older than 2.38, no gh for a
// pull request, a pull request in another repository, on another branch than
// --expect-branch or, named by number, changing none of the --expect-file
// paths or given none but the common files, gh and the remote naming
// different commits for it, a branch that is
// not there, a shallow clone); exit 2 for bad arguments.
//
// What it changes: nothing in the work tree, the index or any ref. It reads
// the remote (`git ls-remote`), fetches the two commits it needs with no
// refspec to store them under (`--refmap=`, `--no-write-fetch-head`), so no
// branch, remote-tracking ref or FETCH_HEAD moves, and merges in memory with
// `git merge-tree --write-tree`. Only objects are written (the fetched ones
// and the trial trees), which nothing refers to. Every git call runs with
// GIT_OPTIONAL_LOCKS=0, so not even `git status` rewrites the index, and with
// automatic gc and maintenance off.

import { spawnSync } from "node:child_process";
import {
  USAGE,
  cannotRun,
  classify,
  commonAside,
  describe,
  fileList,
  gitIsNewEnough,
  gitVersion,
  isCommonFile,
  namesAny,
  numberOnlyRefusal,
  otherLabel,
  parseArgs,
  parseLsRemote,
  parseMergeTree,
  parsePr,
  parseRepo,
  parseSymref,
  pathsZ,
} from "./trial-merge-rules.mjs";

class CannotRun extends Error {}
const stop = (why) => {
  throw new CannotRun(why);
};

const ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
const QUIET = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "fetch.writeCommitGraph=false"];

function run(cmd, args, timeout = 60_000) {
  const r = spawnSync(cmd, args, { env: ENV, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { missing: r.error.code === "ENOENT", status: null, stdout: "", stderr: "" };
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const git = (...args) => run("git", [...QUIET, ...args]);
const gh = (...args) => run("gh", args, 30_000);
const firstLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";

function checkGit() {
  const v = git("--version");
  if (v.missing || v.status !== 0) stop("git is not installed here");
  const version = gitVersion(v.stdout);
  if (!gitIsNewEnough(version)) stop(`git ${version ? version.join(".") : "(unknown version)"} is older than 2.38, which a trial merge needs (git merge-tree --write-tree)`);
  if (git("rev-parse", "--is-inside-work-tree").stdout.trim() !== "true") stop("this folder is not inside a git repository");
  const head = git("rev-parse", "--verify", "--quiet", "HEAD^{commit}").stdout.trim();
  if (!head) stop("this branch has no commit yet");
  return head;
}

/** The commit a remote ref names, fetched without storing it under any ref; null when the remote has no such ref. */
function fetchRef(remote, ref) {
  const ls = git("ls-remote", "--end-of-options", remote, ref);
  if (ls.status !== 0) return { unreachable: true };
  const sha = parseLsRemote(ls.stdout);
  if (!sha) return null;
  if (git("cat-file", "-e", `${sha}^{commit}`).status !== 0) {
    const f = git("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--refmap=", "--end-of-options", remote, ref);
    if (f.status !== 0) return { unreachable: true };
    if (git("cat-file", "-e", `${sha}^{commit}`).status !== 0) stop(`${ref} moved on ${remote} while it was fetched; try again`);
  }
  return { sha };
}

function localCommit(ref) {
  return git("rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`).stdout.trim() || null;
}

function otherPr(args) {
  const want = parsePr(args.pr);
  // A number the files cannot tell from another repository's: refused before gh or the remote is asked.
  const refusal = want.repo ? null : numberOnlyRefusal(want.number, args.expectFiles);
  if (refusal) stop(refusal);
  if (gh("--version").missing) stop("gh is not installed here, and it is what finds the pull request");
  const view = gh("pr", "view", String(want.repo ? args.pr : want.number), "--json", "number,url,headRefName,headRefOid,baseRefName");
  if (view.status !== 0) stop(`gh could not read pull request ${args.pr}: ${firstLine(view.stderr) || "no answer"}`);
  let pr;
  try {
    pr = JSON.parse(view.stdout);
  } catch {
    stop("gh gave an answer that is not JSON");
  }
  const prRepo = parsePr(pr.url ?? "")?.repo ?? null;
  const here = parseRepo(gh("repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner").stdout);
  if (!here) stop("gh could not tell which GitHub repository this folder is");
  if ((want.repo && want.repo !== here) || (prRepo && prRepo !== here)) stop(`pull request ${args.pr} is in another repository (${want.repo ?? prRepo}), not in ${here}`);
  if (args.expectBranch && pr.headRefName !== args.expectBranch) {
    stop(`pull request #${pr.number} in ${here} is on branch ${pr.headRefName ?? "(none)"}, not on ${args.expectBranch} as the warning says: the warning's pull request may be in another repository`);
  }
  const oid = /^[0-9a-f]{40,64}$/.test(pr.headRefOid ?? "") ? pr.headRefOid : null;
  if (!oid) stop(`gh did not say which commit pull request #${pr.number} is at`);
  const got = fetchRef(args.remote, `refs/pull/${pr.number}/head`);
  if (!got || got.unreachable) stop(`could not read pull request #${pr.number} from ${args.remote}`);
  // gh asks its default repository, the fetch asks the remote: in a fork they can differ.
  if (got.sha !== oid) stop(`gh says pull request #${pr.number} is at ${oid.slice(0, 7)}, but ${args.remote} has ${got.sha.slice(0, 7)}: gh's repository may not be ${args.remote}'s, or the pull request just moved; try again`);
  if (!want.repo) {
    // Named by number only: it is this repository's #N, which may not be the warning's. Its own
    // changes (since it left its base) must include a file the warning names, the common files aside.
    const prBase = typeof pr.baseRefName === "string" && pr.baseRefName ? pr.baseRefName : null;
    const tip = prBase ? baseCommit(args, prBase) : null;
    const from = tip ? git("merge-base", got.sha, tip).stdout.trim() : "";
    if (!from) stop(shallow() ? SHALLOW : `could not tell what pull request #${pr.number} changed`);
    const changed = pathsZ(git("diff", "--name-only", "--no-renames", "-z", from, got.sha).stdout);
    if (!namesAny(args.expectFiles, changed)) {
      const named = args.expectFiles.filter((f) => !isCommonFile(f));
      stop(`pull request #${pr.number} in ${here} changed none of the files the warning names (${fileList(named)}${commonAside(args.expectFiles)}): the warning's pull request may be in another repository`);
    }
  }
  return { sha: got.sha, label: { pr: pr.number, branch: pr.headRefName ?? null }, assumedRepo: want.repo ? null : here };
}

function otherBranch(args) {
  if (git("check-ref-format", "--branch", args.branch).status !== 0) stop(`${args.branch} is not a branch name`);
  const got = fetchRef(args.remote, `refs/heads/${args.branch}`);
  const sha = got?.sha ?? localCommit(`refs/heads/${args.branch}`);
  if (!sha) stop(`there is no branch ${args.branch} on ${args.remote}${got?.unreachable ? " (it could not be reached)" : ""} or in this clone`);
  // The remote lacks it, or could not be reached: this clone's own branch is tried, and the answer says which.
  return { sha, label: { pr: null, branch: args.branch }, localBranch: got?.sha ? null : args.remote, remoteUnreachable: !got?.sha && !!got?.unreachable };
}

function baseName(args) {
  if (args.base) return args.base;
  if (!gh("--version").missing) {
    const mine = gh("pr", "view", "--json", "baseRefName", "-q", ".baseRefName");
    const name = mine.status === 0 ? mine.stdout.trim() : "";
    if (name) return name;
  }
  const symref = git("ls-remote", "--symref", "--end-of-options", args.remote, "HEAD");
  const name = symref.status === 0 ? parseSymref(symref.stdout) : null;
  if (name) return name;
  const local = git("symbolic-ref", "--quiet", "--short", `refs/remotes/${args.remote}/HEAD`).stdout.trim();
  const prefix = `${args.remote}/`;
  return local ? (local.startsWith(prefix) ? local.slice(prefix.length) : local) : "main";
}

function baseCommit(args, name) {
  if (git("check-ref-format", "--branch", name).status !== 0) stop(`${name} is not a branch name`);
  const got = fetchRef(args.remote, `refs/heads/${name}`);
  const sha = got?.sha ?? localCommit(`refs/remotes/${args.remote}/${name}`) ?? localCommit(`refs/heads/${name}`);
  if (!sha) stop(`there is no base branch ${name} on ${args.remote} or in this clone`);
  return sha;
}

const shallow = () => git("rev-parse", "--is-shallow-repository").stdout.trim() === "true";
const SHALLOW = "this clone is shallow, so git cannot find where the two branches meet: fetch its whole history first (git fetch --unshallow)";

function mergeTree(ours, theirs) {
  const r = git("merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs);
  const parsed = parseMergeTree(r.stdout, r.status);
  if (parsed.error) stop(shallow() ? SHALLOW : parsed.error);
  return parsed.files;
}

function trial(args) {
  const head = checkGit();
  const other = args.pr !== null ? otherPr(args) : otherBranch(args);
  const name = baseName(args);
  const tip = baseCommit(args, name);
  const carried = git("merge-base", head, tip).stdout.trim();
  if (!carried) stop(shallow() ? SHALLOW : `this branch shares no history with ${name}`);
  const conflicts = mergeTree(head, other.sha);
  const baseConflicts = conflicts.length ? mergeTree(carried, other.sha) : [];
  const changed = pathsZ(git("diff", "--name-only", "--no-renames", "-z", carried, head).stdout);
  const dirty = git("status", "--porcelain", "--untracked-files=no").stdout.trim() !== "";
  const answer = classify({ conflicts, baseConflicts, changed });
  return { answer, other, name, dirty };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.usage) {
    process.stderr.write(`trial-merge: ${args.usage}\n${USAGE}\n`);
    return 2;
  }
  let out;
  try {
    out = trial(args);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    if (args.json) process.stdout.write(`${JSON.stringify({ result: "cannot_run", why: cannotRun(e.message) })}\n`);
    process.stderr.write(`${cannotRun(e.message)}\n`);
    return 1;
  }
  const { answer, other, name, dirty } = out;
  if (args.json) {
    const json = { result: answer.result, other: { ...other.label, sha: other.sha, label: otherLabel(other.label, other.assumedRepo ?? null) }, base: name, work: answer.work, base_conflicts: answer.base, dirty, assumed_repo: other.assumedRepo ?? null, local_branch: !!other.localBranch, remote_unreachable: !!other.remoteUnreachable };
    process.stdout.write(`${JSON.stringify(json)}\n`);
  } else {
    process.stdout.write(`${describe(answer, other.label, { baseName: name, dirty, localBranch: other.localBranch ?? null, remoteUnreachable: !!other.remoteUnreachable, assumedRepo: other.assumedRepo ?? null }).join("\n")}\n`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
