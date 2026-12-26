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
/** How long a can't-run line gets: room for a tool's own message, or a refusal and the files it names. */
export const MESSAGE_MAX = 300;

export const USAGE =
  "usage: node trial-merge.mjs (--pr <URL> | --pr <number> --expect-file <path>... | --branch <name>) [--expect-branch <name>] [--base <branch>] [--remote <name>] [--json]";
/** At most this many --expect-file paths, each at most this long (a warning names ten). */
export const EXPECT_FILES_MAX = 50;
export const EXPECT_FILE_LEN = 300;

const OPTIONS = { "--pr": "pr", "--branch": "branch", "--base": "base", "--remote": "remote", "--expect-branch": "expectBranch" };

// ---------------------------------------------------------------------------
// The arguments

/**
 * The options, each once but --expect-file. Returns { pr, branch, base,
 * remote, expectBranch, expectFiles, json } (pr and branch: exactly one of
 * them; base and expectBranch null when not given; remote "origin" unless
 * named; expectFiles [] when none), or { usage: <what is wrong> }.
 *
 * With --pr only: expectBranch is the head branch the warning names for the
 * pull request, and expectFiles the files the warning says that run changed.
 * A warning can name another repository's pull request by number, and a
 * number is looked up in this one, so a number needs the files: a pull
 * request that changed none of them is refused (trial-merge.mjs), and so is a
 * number given no files, or only COMMON_FILES (`numberOnlyRefusal`). A URL
 * names its pull request exactly and needs neither.
 */
export function parseArgs(argv) {
  const out = { pr: null, branch: null, base: null, remote: null, expectBranch: null, expectFiles: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      out.json = true;
      continue;
    }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (flag === "--expect-file") {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (value === undefined || value.trim() === "") return { usage: "--expect-file needs a value" };
      if (value.length > EXPECT_FILE_LEN || /[\0\n]/.test(value)) return { usage: "--expect-file takes one path of at most 300 characters" };
      if (out.expectFiles.length >= EXPECT_FILES_MAX) return { usage: `at most ${EXPECT_FILES_MAX} --expect-file paths` };
      out.expectFiles.push(value.trim());
      continue;
    }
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
  if (out.expectFiles.length && out.pr === null) return { usage: "--expect-file goes with --pr" };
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

/**
 * The files nearly every change edits, in any folder, by name (any case). Two
 * repositories share them more than any other path, so a pull request that
 * changed one says nothing about whether it is the warning's.
 */
export const COMMON_FILES = ["README.md", "CLAUDE.md", "AGENTS.md", "CHANGELOG.md"];
const COMMON = new Set(COMMON_FILES.map((f) => f.toLowerCase()));

/** Whether a path is one of COMMON_FILES, in any folder. */
export function isCommonFile(path) {
  const name = String(path ?? "").trim().replace(/\/+$/, "").split("/").pop();
  return COMMON.has(name.toLowerCase());
}

/**
 * Whether a pull request's changed files include any path a warning names: the
 * same path, a path inside a folder it names (`lib/x/`, or `lib/x`), or, for a
 * path the warning cut short with "…", a path that starts with what is left.
 * COMMON_FILES count for nothing, on either side: a match on README.md alone
 * is no match.
 */
export function namesAny(expected, changed) {
  const theirs = changed.filter((c) => !isCommonFile(c));
  return expected.some((raw) => {
    const e = String(raw).trim();
    if (!e) return false;
    if (isCommonFile(e)) return false;
    if (e.endsWith("…")) {
      const head = e.slice(0, -1);
      return head !== "" && theirs.some((c) => c.startsWith(head));
    }
    const dir = e.endsWith("/") ? e : `${e}/`;
    return theirs.some((c) => c === e || c.startsWith(dir));
  });
}

/**
 * Why a pull request named by number only cannot be told from another
 * repository's of that number, before anything is asked; null when the files
 * can tell. None given: every file the warning names is "(only expected)", so
 * that run has changed none of them yet and there is nothing to try. Only
 * COMMON_FILES: any pull request here may have changed them.
 */
export function numberOnlyRefusal(number, expectFiles) {
  if (expectFiles.length === 0) {
    return `pull request #${number} was named by number only, with no --expect-file: when every file the warning names is (only expected), that run has changed none of them yet, so there is nothing to trial-merge`;
  }
  if (expectFiles.every(isCommonFile)) {
    return `pull request #${number} was named by number only, and the warning names only files nearly every change edits (${fileList(expectFiles)}): they cannot tell this repository's #${number} from another's, so give its URL`;
  }
  return null;
}

/** What a refusal adds when it left COMMON_FILES out as evidence: "" when it left none out. */
export function commonAside(expectFiles) {
  const common = expectFiles.filter(isCommonFile);
  if (!common.length) return "";
  return `; ${fileList(common)} not counted, as nearly every change edits ${common.length === 1 ? "it" : "them"}`;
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

export const fileList = (list) => {
  const shown = list.slice(0, LIST_MAX).join(", ");
  return list.length > LIST_MAX ? `${shown} and ${list.length - LIST_MAX} more` : shown;
};
const count = (n) => `${n} file${n === 1 ? "" : "s"}`;

/**
 * "pull request #318 (log-15-inbox)", or "branch log-15-inbox". A pull request
 * named by number only says the repository it was looked up in, so no line
 * relayed on its own drops the assumption: "pull request #318 in acme/app
 * (log-15-inbox; named by number only)".
 */
export function otherLabel({ pr, branch }, assumedRepo = null) {
  if (!pr) return `branch ${branch}`;
  if (assumedRepo) return `pull request #${pr} in ${assumedRepo} (${branch ? `${branch}; ` : ""}named by number only)`;
  return `pull request #${pr}${branch ? ` (${branch})` : ""}`;
}

export const CAVEAT = "A clean merge does not prove the two work together: nothing has built or tested them as one.";

/**
 * The lines for the person, first the answer, then what it leaves out. `other`
 * is { pr, branch }; `baseName` the base branch's name; `dirty` whether this
 * folder has changes not committed (a trial merge takes commits only);
 * `localBranch` the remote's name when this clone's own branch was tried
 * (null otherwise), `remoteUnreachable` true when that is because the remote
 * could not be reached rather than because it has no such branch;
 * `assumedRepo` the repository a pull request named by number only was looked
 * up in (null when it was named by URL, or is a branch), named in the first
 * line.
 *
 * "already conflicts with <baseName>" is measured against the merge base this
 * branch carries (where it last took in <baseName>), not <baseName>'s tip: a
 * conflict the base brought in later is not seen, and when the other pull
 * request targets another base the line still names this branch's.
 */
export function describe({ result, work, base }, other, { baseName, dirty, localBranch = null, remoteUnreachable = false, assumedRepo = null }) {
  const who = otherLabel(other, assumedRepo);
  const lines = [];
  const already = (lead) => `${lead} already conflicts with ${baseName} in ${count(base.length)}, not because of this work: ${fileList(base)}.`;
  if (result === "clean") {
    lines.push(`Trial merge with ${who}: merges cleanly.`, CAVEAT);
  } else if (result === "conflicts") {
    lines.push(`Trial merge with ${who}: conflicts in ${count(work.length)} because of this work: ${fileList(work)}.`);
    if (base.length) lines.push(already("Apart from these, it"));
  } else {
    lines.push(`Trial merge with ${who}: no conflict because of this work.`, already("It"), CAVEAT);
  }
  if (dirty) lines.push("Only committed work was tried: the changes not yet committed here are not in it.");
  if (localBranch && other.branch && !other.pr) {
    lines.push(
      remoteUnreachable
        ? `${localBranch} could not be reached: this clone's own branch ${other.branch} was tried, which may not be what ${localBranch} has.`
        : `${localBranch} has no branch ${other.branch}: this clone's own branch of that name was tried.`,
    );
  }
  return lines;
}

/** The one line when it cannot run. */
export const cannotRun = (why) => `trial-merge: can't run: ${String(why).replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, MESSAGE_MAX)}.`;
