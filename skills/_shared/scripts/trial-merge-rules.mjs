// The rules for a trial merge, as pure functions: no git, no disk, no clock.
//
// A collision warning says two runs share a file, which is not the same as
// "these two will conflict". trial-merge.mjs asks git what a merge of this
// branch with the other pull request or branch would do, without making it:
// `git merge-tree --write-tree` (git 2.38 and later) merges two commits in
// memory and writes only objects, never a file, the index or a ref.
//
// One trap is handled here. A branch cut from a newer base can "conflict"
// with an older pull request in a file it never touched, because that pull
// request already conflicts with the base. So the other side is also
// trial-merged with the base this branch carries (the merge base of HEAD and
// the base branch), and a conflict that is there too, in a file this work did
// not change, is listed apart: it is the other branch's conflict with its
// base, not one this work brings.
//
// trial-merge.mjs runs git and gh; every decision is here.

/** git first shipped `merge-tree --write-tree` in 2.38. */
export const MIN_GIT = [2, 38];
/** How many files a line names before "and N more". */
export const LIST_MAX = 10;
/** How much of a tool's own message is passed on. */
export const MESSAGE_MAX = 200;

export const USAGE =
  "usage: node trial-merge.mjs (--pr <number or URL> [--expect-branch <name>] | --branch <name>) [--base <branch>] [--remote <name>] [--json]";

const OPTIONS = { "--pr": "pr", "--branch": "branch", "--base": "base", "--remote": "remote", "--expect-branch": "expectBranch" };

// ---------------------------------------------------------------------------
// The arguments

/**
 * The options, each once. Returns { pr, branch, base, remote, expectBranch,
 * json } (pr and branch: exactly one of them; base and expectBranch null when
 * not given; remote "origin" unless named), or { usage: <what is wrong> }.
 * expectBranch, with --pr only, is the head branch the warning names for the
 * pull request (its `other_branch`): a pull request gh finds on another
 * branch is refused, since a warning can name another repository's.
 */
export function parseArgs(argv) {
  const out = { pr: null, branch: null, base: null, remote: null, expectBranch: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      out.json = true;
      continue;
    }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (!Object.hasOwn(OPTIONS, flag)) return { usage: `unknown argument: ${a.slice(0, 40)}` };
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "") return { usage: `${flag} needs a value` };
    const key = OPTIONS[flag];
    if (out[key] !== null) return { usage: `${flag} given twice` };
    out[key] = value;
  }
  if ((out.pr === null) === (out.branch === null)) return { usage: "give one of --pr or --branch" };
  if (out.pr !== null && !parsePr(out.pr)) return { usage: "--pr takes a number or a GitHub pull request URL" };
  if (out.expectBranch !== null && out.pr === null) return { usage: "--expect-branch goes with --pr" };
  for (const [k, flag] of [["branch", "--branch"], ["base", "--base"], ["remote", "--remote"], ["expectBranch", "--expect-branch"]]) {
    // Never a value git could take for an option of its own.
    if (out[k] !== null && (out[k].startsWith("-") || /[\s\0]/.test(out[k]))) return { usage: `${flag} is not a name git takes` };
  }
  out.remote ??= "origin";
  return out;
}

const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][\w.-]*)\/([\w.-]+?)\/pull\/(\d{1,9})\/?(?:[#?].*)?$/;

/** `318`, `#318` or a GitHub pull request URL: { number, repo } (repo "owner/name" lowercased, or null), else null. */
export function parsePr(value) {
  const s = String(value).trim();
  const n = s.match(/^#?(\d{1,9})$/);
  if (n) return Number(n[1]) > 0 ? { number: Number(n[1]), repo: null } : null;
  const u = s.match(PR_URL);
  return u ? { number: Number(u[3]), repo: `${u[1]}/${u[2]}`.toLowerCase() } : null;
}

/** "owner/name" lowercased from what `gh repo view` printed, or null. */
export function parseRepo(text) {
  const s = String(text ?? "").trim();
  return /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(s) ? s.toLowerCase() : null;
}

// ---------------------------------------------------------------------------
// What git says

/** `git version 2.39.5 (Apple Git-154)` → [2, 39], else null. */
export function gitVersion(text) {
  const m = String(text ?? "").match(/git version (\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Whether this git can trial-merge without a work tree. */
export function gitIsNewEnough(version) {
  if (!version) return false;
  const [major, minor] = version;
  return major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1]);
}

/**
 * `git merge-tree --write-tree --name-only --no-messages -z`: the tree, then
 * each conflicted path once, NUL-terminated. Exit 0 merges cleanly, 1 has
 * conflicts; anything else is git refusing (unrelated histories, a missing
 * commit). Returns { files: [paths, sorted] } ([] when clean) or { error }.
 */
export function parseMergeTree(stdout, status) {
  if (status !== 0 && status !== 1) return { error: "git could not trial-merge them" };
  const parts = String(stdout ?? "").split("\0");
  if (!/^[0-9a-f]{40,64}$/.test(parts[0] ?? "")) return { error: "git gave no merged tree" };
  const files = [...new Set(parts.slice(1).filter(Boolean))].sort();
  if (status === 1 && files.length === 0) return { error: "git reported a conflict it did not name" };
  return { files: status === 0 ? [] : files };
}

/** `ls-remote` output → the object id of its one ref, or null. */
export function parseLsRemote(stdout) {
  const line = String(stdout ?? "").split("\n").find((l) => /^[0-9a-f]{40,64}\t/.test(l));
  return line ? line.split("\t")[0] : null;
}

/** `ls-remote --symref <remote> HEAD` → the default branch's name, or null. */
export function parseSymref(stdout) {
  const m = String(stdout ?? "").match(/^ref: refs\/heads\/(\S+)\tHEAD$/m);
  return m ? m[1] : null;
}

/** NUL-separated paths (`-z`), sorted, each once. */
export const pathsZ = (stdout) => [...new Set(String(stdout ?? "").split("\0").filter(Boolean))].sort();

// ---------------------------------------------------------------------------
// The answer

/**
 * Sorts the conflicts of HEAD with the other side:
 *   conflicts      files the trial merge of HEAD and the other side conflicts in
 *   baseConflicts  files the other side conflicts in with the base HEAD carries
 *   changed        files this work changed since that base
 * A conflict in a file this work did not change, which the other side already
 * has with the base, is the other side's own (`base`). Every other conflict
 * comes with this work (`work`). Returns { result, work, base }: result is
 * "clean", "conflicts" (some in `work`) or "base_only" (all in `base`).
 */
export function classify({ conflicts, baseConflicts, changed }) {
  const onBase = new Set(baseConflicts);
  const ours = new Set(changed);
  const base = conflicts.filter((f) => onBase.has(f) && !ours.has(f));
  const work = conflicts.filter((f) => !base.includes(f));
  const result = conflicts.length === 0 ? "clean" : work.length ? "conflicts" : "base_only";
  return { result, work, base };
}

const files = (list) => {
  const shown = list.slice(0, LIST_MAX).join(", ");
  return list.length > LIST_MAX ? `${shown} and ${list.length - LIST_MAX} more` : shown;
};
const count = (n) => `${n} file${n === 1 ? "" : "s"}`;

/** "pull request #318 (log-15-inbox)", or "branch log-15-inbox". */
export function otherLabel({ pr, branch }) {
  if (pr) return `pull request #${pr}${branch ? ` (${branch})` : ""}`;
  return `branch ${branch}`;
}

export const CAVEAT = "A clean merge does not prove the two work together: nothing has built or tested them as one.";

/**
 * The lines for the person, first the answer, then what it leaves out. `other`
 * is { pr, branch }; `baseName` the base branch's name; `dirty` whether this
 * folder has changes not committed (a trial merge takes commits only);
 * `assumedRepo` the repository a pull request named by number only was looked
 * up in (null when it was named by URL, or is a branch).
 *
 * "already conflicts with <baseName>" is measured against the merge base this
 * branch carries (where it last took in <baseName>), not <baseName>'s tip: a
 * conflict the base brought in later is not seen, and when the other pull
 * request targets another base the line still names this branch's.
 */
export function describe({ result, work, base }, other, { baseName, dirty, assumedRepo = null }) {
  const who = otherLabel(other);
  const lines = [];
  const already = (lead) => `${lead} already conflicts with ${baseName} in ${count(base.length)}, not because of this work: ${files(base)}.`;
  if (result === "clean") {
    lines.push(`Trial merge with ${who}: merges cleanly.`, CAVEAT);
  } else if (result === "conflicts") {
    lines.push(`Trial merge with ${who}: conflicts in ${count(work.length)} because of this work: ${files(work)}.`);
    if (base.length) lines.push(already("Apart from these, it"));
  } else {
    lines.push(`Trial merge with ${who}: no conflict because of this work.`, already("It"), CAVEAT);
  }
  if (dirty) lines.push("Only committed work was tried: the changes not yet committed here are not in it.");
  if (assumedRepo && other.pr) lines.push(`This assumes pull request #${other.pr} is in ${assumedRepo}: it was named by number only.`);
  return lines;
}

/** The one line when it cannot run. */
export const cannotRun = (why) => `trial-merge: can't run: ${String(why).replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, MESSAGE_MAX)}.`;
