// Which state of the project and of the code a session's research works from: what
// is kept of it beside the draft, the repositories as git has them on this Mac, and
// how the two stand to each other. Every command of research.mjs begins here, and
// project-plan.mjs asks here before one research takes another one's place. git only
// reads, and nothing is written but what is kept beside the draft.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CannotRun, repoFullName, writeAtomic } from "./draft-io.mjs";
import { projectNow } from "./project-news.mjs";
import { RESEARCH_SPEC } from "./project-rules.mjs";
import { belongs, count, fileKind, inFolders, outFor, readResearch, short, withoutKeys } from "./research-rules.mjs";

// ---------------------------------------------------------------------------
// git, which only reads here

const git = (dir, args, encoding = "utf8") =>
  execFileSync("git", ["-C", dir, ...args], { encoding, maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } });
export const tryGit = (dir, args) => {
  try {
    return git(dir, args).trim();
  } catch {
    return null;
  }
};
/** A repository, as layOut takes it, with nothing in it. */
const EMPTY = { files: new Map(), modules: [], dirty: new Set(), loose: [], lines: () => null, named: () => [], search: () => [], holds: () => false, has: () => false };

/**
 * What git knows of a listed path that has no file at the commit: what its files are
 * called now, how many were taken out, that only the main branch has it, or that the history here has none of them.
 */
function went(dir, commit, files, path, main) {
  /** What left `x`, the last first: Map(old path -> new one, or null for a file that was taken out). */
  const left = (x) => {
    const spec = x.includes("*") ? `:(top,glob)${x.replaceAll("[", "\\[")}` : `:(top,literal)${x.replace(/\/$/, "")}`;
    const out = new Map();
    for (const sha of (tryGit(dir, ["log", "-10", "-m", "--format=%H", "--no-renames", "--diff-filter=D", commit, "--", spec]) ?? "").split("\n").filter(Boolean)) {
      const cells = git(dir, ["show", "-m", "--format=", "--name-status", "-z", "-M", "--diff-filter=RD", sha]).split("\0").filter(Boolean);
      while (cells.length) {
        const [how, old] = cells.splice(0, 2);
        const to = how === "D" ? null : cells.shift();
        if (belongs(x, old) && !out.has(old)) out.set(old, to);
      }
    }
    return out;
  };
  // Moved more than once: each file is followed to where it is now.
  const follow = (to, more = 5) => (to === null || files.has(to) ? to : more ? follow(left(to).get(to) ?? null, more - 1) : null);
  const all = [...left(path).values()].map((to) => follow(to));
  if (!all.length) {
    if (tryGit(dir, ["ls-tree", commit, "--", path])) return "it is a link: list the place it points to";
    if (main && tryGit(dir, ["ls-tree", main, "--", path])) return "the code here doesn't have it, and the main branch as it was last fetched does";
    return `git has no such file, now or before${tryGit(dir, ["rev-parse", "--is-shallow-repository"]) === "true" ? ", in the part of the history that is here" : ""}`;
  }
  const moved = all.filter(Boolean);
  const out = all.length - moved.length;
  return [moved.length && `now ${moved.length > 3 ? inFolders(moved) : moved.join(", ")}`, out && (all.length === 1 ? "taken out" : `${count(out, "file")} taken out`)].filter(Boolean).join(", and ");
}

const MAINS = ["HEAD", "main", "master"].map((x) => `refs/remotes/origin/${x}`);
/** A checkout: its top folder, the commit that is checked out, and the main branch as it was last fetched; null where git can't open it. */
function checkoutOf(dir) {
  const [top, head = null] = (tryGit(dir, ["rev-parse", "--show-toplevel", "HEAD"]) ?? tryGit(dir, ["rev-parse", "--show-toplevel"]) ?? "").split("\n");
  const refs = new Map((tryGit(dir, ["for-each-ref", "--format=%(refname) %(objectname)", ...MAINS]) ?? "").split("\n").map((l) => l.split(" ")));
  return top ? { top, head, main: MAINS.map((x) => refs.get(x)).find(Boolean) ?? null } : null;
}
/** A repository at one commit; `inPlace` where that is what is checked out, so that what isn't committed can be told. */
function at({ top: dir, main }, repo, commit, inPlace) {
  const files = new Map();
  const modules = [];
  for (const row of git(dir, ["ls-tree", "-r", "-z", "--full-tree", commit]).split("\0").filter(Boolean)) {
    const [, mode, , oid, path] = /^(\d+) (\w+) ([0-9a-f]+)\t([^]*)$/.exec(row);
    if (mode === "160000") modules.push(path);
    else if (mode !== "120000") files.set(path, { oid }); // a link holds no text of its own
  }
  const changed = inPlace ? git(dir, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]).split("\0").filter(Boolean).map((x) => [x.slice(0, 2), x.slice(3)]) : [];
  const holds = (sha) => tryGit(dir, ["merge-base", "--is-ancestor", sha, commit]) !== null;
  const has = (sha) => tryGit(dir, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
  const found = new Map(); // a word is searched for once
  const search = (word) => (found.has(word) || found.set(word, filesWith(dir, commit, word)), found.get(word));
  const named = (name) => [...files.keys()].filter((f) => f.endsWith(`/${name}`));
  return { dir, repo, commit, main, files, modules, lines: (path) => linesOf(dir, files, path), named, search, holds, has, went: (path) => went(dir, commit, files, path, main), dirty: new Set(changed.filter(([s]) => s !== "??").map(([, f]) => f)), loose: changed.filter(([s]) => s === "??").map(([, f]) => f) };
}

/** Another repository, where it lies on this Mac: at the main branch as it was last fetched, or at `fixed`. `checkout`: where, when that was named. */
function abroad(repo, checkout, top, fixed) {
  const beside = (x) => join(dirname(x), repo.split("/")[1]);
  const isFolder = (x) => existsSync(x) && statSync(x).isDirectory();
  let dir = checkout ? resolve(top, checkout) : beside(top);
  if (!checkout && !isFolder(dir)) dir = beside(tryGit(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) ?? top); // from a worktree
  const gap = (why) => ({ ...EMPTY, repo, commit: null, gap: `${repo} ${why}` });
  if (!isFolder(dir)) return gap("has no checkout here that was named or lies beside this one");
  const found = checkoutOf(dir);
  if (!found) return gap("can't be read: git can't open the folder that was found for it");
  const origin = /[/:]([^/:]+\/[^/:]+?)(?:\.git)?\/*$/.exec(tryGit(dir, ["remote", "get-url", "origin"]) ?? "")?.[1];
  if (origin?.toLowerCase() !== repo.toLowerCase()) return gap(`isn't what lies in the folder found for it: that is ${origin ?? "a repository without an origin"}`);
  const commit = fixed ?? found.main ?? found.head;
  if (!commit) return gap("has no commits");
  try {
    return at(found, repo, commit, !fixed && commit === found.head);
  } catch {
    return gap("can't be read: git failed on it");
  }
}

/**
 * This repository and the others: at what is checked out or was fetched last, or each at
 * its commit in `fixed` (as `at` in the state). `where(name)`: the checkout the list names.
 */
function openRepos(d, where, fixed = {}) {
  const found = checkoutOf(".");
  if (!found) throw new CannotRun("not inside a git repository: run it in the checkout the project is built in");
  const repo = repoFullName();
  if (d.repo && repo && d.repo.toLowerCase() !== repo.toLowerCase()) throw new CannotRun(`this is ${repo}, and the draft plans in ${d.repo}: run it there`);
  const commit = fixed[""] ?? found.head;
  const own = commit ? at(found, repo, commit, !fixed[""]) : { ...EMPTY, dir: found.top, repo, commit: null };
  const others = new Map();
  return (name) => {
    if (name === null || name === repo) return own;
    if (!others.has(name)) others.set(name, abroad(name, where(name), found.top, fixed[name]));
    return others.get(name);
  };
}
/** Where a list says the others lie. */
const placesIn = (given) => (name) => given?.parts.find((p) => p.repo === name && p.checkout)?.checkout ?? null;
/** The repositories as they were laid out last, for a reader who was sent then: `source` as layOut takes it. */
export const asLaid = (d, state) => openRepos(d, placesIn(state.given), state.at);

/** The map at the commit, as Map(id -> node), or why there is none to use. */
function readMap(own) {
  const all = [...own.files.keys()].filter((f) => /^\.logbook\/map\/nodes\/[^/]+\.json$/.test(f));
  if (!all.length) return { map: null, mapGap: own.loose.some((f) => ".logbook/map/".startsWith(f) || f.startsWith(".logbook/map")) ? "The map is not committed yet, so it was not used" : null };
  try {
    return { map: new Map(all.map((f) => JSON.parse(own.lines(f).join("\n"))).map((n) => [n.id, n])), mapGap: null };
  } catch {
    return { map: null, mapGap: "The map at this commit can't be read (a file in .logbook/map/nodes is not JSON), so it was not used" };
  }
}

const blobs = new Map();
/** A file's lines; null when it isn't there or isn't for reading. */
function linesOf(dir, files, path) {
  const oid = files.get(path)?.oid;
  if (!oid || fileKind(path) !== "read") return null;
  if (!blobs.has(oid)) {
    const raw = git(dir, ["cat-file", "blob", oid], "buffer");
    blobs.set(oid, raw.subarray(0, 8000).includes(0) ? null : withoutKeys(raw.toString("utf8").replace(/\n$/, "").split("\n")));
  }
  return blobs.get(oid);
}

/** The files that hold a word, whatever its capitals. */
function filesWith(dir, commit, word) {
  try {
    return git(dir, ["grep", "-l", "-i", "-I", "-F", "-z", "--full-name", "-e", word, commit, "--", ":/"]).split("\0").filter(Boolean).map((x) => x.slice(commit.length + 1)).filter((f) => fileKind(f) === "read");
  } catch (e) {
    if (e.status === 1) return [];
    throw e;
  }
}

// ---------------------------------------------------------------------------
// What is kept beside the draft

export const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);
export const parsed = (file, text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new CannotRun(`${file} is damaged, it holds no JSON any more. Delete that file and run status: what it held is asked for again`);
  }
};
/** The research as it stands, for the draft in `folder`: this Mac's, else what the spec holds; null when there is none. */
export function load(folder) {
  const dir = join(folder, "research");
  const file = (name) => join(dir, name);
  const kept = read(file("plan.json"));
  const plan = kept ? parsed(file("plan.json"), kept) : readResearch(read(join(folder, RESEARCH_SPEC)));
  const parts = (end) => Object.fromEntries((existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(end) && !f.startsWith(".")).map((f) => [f.slice(0, -end.length), parsed(file(f), read(file(f)))]));
  return plan && { ...plan, reports: { ...plan.reports, ...parts(".report.json") }, started: parts(".started.json") };
}
// One file for each part, so readers who hand in at the same moment never meet.
export const keep = (dir, name, v) => writeAtomic(join(dir, name), `${JSON.stringify(v, null, 2)}\n`);
export const keepPlan = (dir, { reports, started, ...plan }) => keep(dir, "plan.json", plan);

/** Whether `text` holds all that was asked, read, judged and said in the research kept in `folder`, so that nothing is lost with it. */
export function allIn(text, folder) {
  const [has, is] = [readResearch(text), load(folder)];
  const said = (x) => JSON.stringify([x.given, x.checked, x.skipped, x.goOn], (k, v) => (k === "checkout" ? undefined : v));
  return !is || (has !== null && said(has) === said(is) && Object.entries(is.reports).every(([id, r]) => has.reports[id]?.on === r.on) && !is.parts.some((p) => outFor(is, p)));
}

// ---------------------------------------------------------------------------
// The door

/**
 * What a command works from, settled before it does anything:
 * - `project`: as Logbook last answered it (projectNow);
 * - `before`: the research as it is kept; `given`: the list it goes by, the new one where
 *   `list` gives one, (map) -> { given, errors }; `map` and `mapGap`, as they are at this commit;
 * - `source`: the repositories as layOut takes them;
 * - `unsettled`: each whose code here doesn't hold the commit it was last looked up at (`was`):
 *   { repo, name, dir, here, was, stands }, with "lacks" (it is older, or another branch) or
 *   "nowhere" (not fetched, or gone with a squash or a rebase). Until the person has said how
 *   to go on, nothing about the research is listed, sent out, read or written: whatever was
 *   read stands for another code. A repository that isn't on this Mac stays as it was.
 * What is kept goes stale with a commit (looked up again by every command), with a newer
 * research on the project and with a change of the project there: both are known since
 * project-plan.mjs last asked Logbook, which it does for every command of its own.
 */
export function enter(d, folder, list = null) {
  const before = load(folder);
  let given = before?.given ?? null;
  const source = openRepos(d, (name) => placesIn(given)(name));
  const read = readMap(source(null));
  if (list) {
    const { errors, given: anew } = list(read.map);
    if (errors.length) return { errors };
    given = anew;
  }
  const project = projectNow(d);
  const names = [...(given?.parts ?? []).map((p) => p.repo), ...project.repos].filter(Boolean);
  const unsettled = Object.entries(before?.at ?? {}).flatMap(([repo, was]) => {
    const at = source(repo === "" ? null : (names.find((x) => x.toLowerCase() === repo.toLowerCase()) ?? repo));
    if (at.gap || at.commit === was || at.holds(was)) return [];
    return [{ repo, name: repo || at.repo || "this repository", dir: at.dir, here: at.commit, was, stands: at.has(was) ? "lacks" : "nowhere" }];
  });
  return { project, before, given, ...read, source, unsettled };
}

/** For the person: how the code here stands to what was read, a line for each repository, and what to do. `again`: the command that goes on; `first`: what comes before all of it. */
export function tellUnsettled(unsettled, again, first) {
  const why = { lacks: "The code here doesn't hold that commit: it is older, or another branch", nowhere: "That commit is nowhere in the checkout here: it isn't fetched yet, or it is gone with a squash or a rebase" };
  const notes = unsettled.map((r) => `${r.name}: the research was last looked up at ${short(r.was)}, and this is ${short(r.here)}. ${why[r.stands]}. So what was read can't be told of the code here`);
  const fetch = unsettled.filter((r) => r.repo || r.stands === "nowhere").map((r) => `git -C "${r.dir}" fetch${tryGit(r.dir, ["rev-parse", "--is-shallow-repository"]) === "true" ? " --unshallow" : ""}`);
  const next = `${fetch.length ? `${fetch.join(" and ")}, which moves nothing of theirs, and research.mjs status again. Is it still so? ` : ""}Tell the person, and ask which it is to be. The code here is brought up to date, to a commit that holds what was read: their checkout is switched or moved only with their yes, and then research.mjs status. Or it goes on with the code that is here: ${again} --go-on "<their words>", and the research says so at its top. Until then nothing of it is listed, sent out, read or written; what they say about the plan is saved as always`;
  return { notes, next: first || next };
}

/** Whether the research here may take the place of `theirs` on the project: it was looked up at commits that hold theirs, or the person said to go on without that very one. */
export function mayReplace(d, folder, mine, theirs) {
  const [is, was] = [readResearch(mine), readResearch(theirs)];
  if (!was) return true; // nobody can go on from that one
  if (!is) return false;
  try {
    const source = openRepos(d, placesIn(load(folder).given), is.at);
    return Object.entries(was.at).every(([repo, commit]) => is.at[repo] === commit || source(repo || null).holds(commit) || is.goOn.some((g) => g.repo === repo && g.lacks === commit));
  } catch {
    return false;
  }
}
