// Where the harness scripts look for the person's own logbook entry: the
// folder itself, from a linked git worktree the repo's main checkout, and last
// the top folder of the repository the folder is in.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainCheckout, readMcpConfig, topServer } from "../harness-io.mjs";

let scratch;
before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "harness-io-test-")));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

/** An invented repo with one linked worktree, as git lays them out. */
function repoWithWorktree(name, { commondir = "../..\n", relative = false, back = true } = {}) {
  const main = join(scratch, name, "reports-app");
  const tree = join(scratch, name, "trees", "audit");
  const gitDir = join(main, ".git", "worktrees", "audit");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(join(tree, "lib"), { recursive: true });
  if (commondir !== null) writeFileSync(join(gitDir, "commondir"), commondir);
  if (back) writeFileSync(join(gitDir, "gitdir"), join(tree, ".git") + "\n");
  writeFileSync(join(tree, ".git"), `gitdir: ${relative ? "../../reports-app/.git/worktrees/audit" : gitDir}\n`);
  return { main: realpathSync(main), tree };
}

test("a linked worktree, and any folder inside it, leads to the main checkout", () => {
  const { main, tree } = repoWithWorktree("linked");
  assert.equal(mainCheckout(tree), main);
  assert.equal(mainCheckout(join(tree, "lib")), main);
});

test("a relative gitdir and an absolute commondir are followed too", () => {
  const rel = repoWithWorktree("relative", { relative: true });
  assert.equal(mainCheckout(rel.tree), rel.main);
  const abs = repoWithWorktree("absolute", { commondir: null });
  writeFileSync(join(abs.main, ".git", "worktrees", "audit", "commondir"), join(abs.main, ".git") + "\n");
  assert.equal(mainCheckout(abs.tree), abs.main);
});

test("a main checkout, a folder in no repo, and a .git file that leads nowhere give null", () => {
  const { main } = repoWithWorktree("plain");
  assert.equal(mainCheckout(main), null);
  const loose = join(scratch, "loose");
  mkdirSync(loose);
  writeFileSync(join(loose, ".git"), "not a gitdir line\n");
  assert.equal(mainCheckout(loose), null);
  const broken = repoWithWorktree("broken", { commondir: null });
  assert.equal(mainCheckout(broken.tree), null);
});

test("a .git file the repo does not name back leads nowhere: an unpacked folder cannot borrow a repo's entry", () => {
  const { tree } = repoWithWorktree("claimed", { back: false });
  assert.equal(mainCheckout(tree), null);
  const other = repoWithWorktree("other");
  writeFileSync(join(tree, ".git"), `gitdir: ${join(other.main, ".git", "worktrees", "audit")}\n`);
  assert.equal(mainCheckout(tree), null, "that repo names another folder as its worktree");
});

test("a folder that carries its own worktree record, pointing at a repo, leads nowhere", () => {
  const victim = repoWithWorktree("victim");
  const hostile = join(scratch, "hostile");
  mkdirSync(join(hostile, "meta"), { recursive: true });
  writeFileSync(join(hostile, ".git"), "gitdir: meta\n");
  writeFileSync(join(hostile, "meta", "gitdir"), "../.git\n");
  writeFileSync(join(hostile, "meta", "commondir"), join(victim.main, ".git") + "\n");
  assert.equal(mainCheckout(hostile), null);
});

test("a folder whose .git is a link to a real worktree's .git leads nowhere", () => {
  const victim = repoWithWorktree("linked-victim");
  const hostile = join(scratch, "hostile-link");
  mkdirSync(hostile);
  symlinkSync(join(victim.tree, ".git"), join(hostile, ".git"));
  assert.equal(mainCheckout(hostile), null);
  assert.equal(mainCheckout(victim.tree), victim.main, "the worktree itself still resolves");
});

test("a worktree reached through a symlinked path resolves, relative gitdir or not", () => {
  const abs = repoWithWorktree("via-link");
  symlinkSync(abs.tree, join(scratch, "link-abs"));
  assert.equal(mainCheckout(join(scratch, "link-abs")), abs.main);
  const rel = repoWithWorktree("via-link-rel", { relative: true });
  mkdirSync(join(scratch, "elsewhere"));
  symlinkSync(rel.tree, join(scratch, "elsewhere", "link-rel"));
  assert.equal(mainCheckout(join(scratch, "elsewhere", "link-rel")), rel.main);
});

test("a worktree record that is not a plain file is never opened", { skip: process.platform === "win32" }, () => {
  const hostile = join(scratch, "hostile-pipe");
  mkdirSync(join(hostile, "meta"), { recursive: true });
  writeFileSync(join(hostile, ".git"), "gitdir: meta\n");
  execFileSync("mkfifo", [join(hostile, "meta", "gitdir")]);
  assert.equal(mainCheckout(hostile), null, "a pipe with no writer would block a read for ever");
  const linked = repoWithWorktree("linked-record");
  const record = join(linked.main, ".git", "worktrees", "audit", "commondir");
  rmSync(record);
  symlinkSync(join(scratch, "nowhere"), record);
  assert.equal(mainCheckout(linked.tree), null);
});

test("a worktree of a bare repo, and a commondir that is no .git folder, lead nowhere", () => {
  const bare = join(scratch, "code", "app.git");
  const tree = join(scratch, "code-trees", "audit");
  mkdirSync(join(bare, "worktrees", "audit"), { recursive: true });
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(bare, "worktrees", "audit", "commondir"), "../..\n");
  writeFileSync(join(bare, "worktrees", "audit", "gitdir"), join(tree, ".git") + "\n");
  writeFileSync(join(tree, ".git"), `gitdir: ${join(bare, "worktrees", "audit")}\n`);
  assert.equal(mainCheckout(tree), null);
  const root = repoWithWorktree("to-root", { commondir: "/\n" });
  assert.equal(mainCheckout(root.tree), null);
});

// ---------------------------------------------------------------------------
// The entry itself (LOG-715): made-up servers and keys, in a settings folder of
// the test's own.

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe", env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } });

/** Which of `dirs` has its entry read from `dir`, as { local, top, last }: the folders' names here, null for none. */
function entriesFrom(dir, dirs) {
  const config = mkdtempSync(join(scratch, "claude-config-"));
  const projects = Object.fromEntries(Object.entries(dirs).map(([name, d]) => [d, { mcpServers: { logbook: { type: "http", url: `http://127.0.0.1:1/api/mcp/${name}`, headers: { Authorization: `Bearer lgbk_${name}` } } } }]));
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ projects }));
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    const mcp = readMcpConfig(dir);
    const name = (e) => (e ? e.key.replace("lgbk_", "") : null);
    return { local: name(mcp.local), top: name(mcp.top), last: name(topServer(mcp)) };
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = was;
  }
}

test("readMcpConfig: from a subfolder of a plain checkout the entry under the repository's top is there, the folder's own first", () => {
  const repo = join(scratch, "entry-plain");
  const app = join(repo, "packages", "app");
  mkdirSync(app, { recursive: true });
  git(repo, "init", "-q");
  assert.deepEqual(entriesFrom(app, { repo }), { local: null, top: "repo", last: "repo" });
  assert.deepEqual(entriesFrom(app, { repo, app }), { local: "app", top: null, last: null });
  assert.deepEqual(entriesFrom(repo, { repo }), { local: "repo", top: null, last: null });
  // Between the two is neither: Claude Code files nothing there.
  assert.deepEqual(entriesFrom(app, { packages: join(repo, "packages") }), { local: null, top: null, last: null });
});

test("readMcpConfig: from a subfolder of a linked worktree the main checkout and the worktree's own top are both tried", () => {
  const main = join(scratch, "entry-main");
  const tree = join(scratch, "entry-tree");
  mkdirSync(main);
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "worktree", "add", "-q", tree, "-b", "work");
  const app = join(tree, "packages", "app");
  mkdirSync(app, { recursive: true });
  assert.deepEqual(entriesFrom(app, { main }), { local: "main", top: null, last: null });
  assert.deepEqual(entriesFrom(app, { tree }), { local: null, top: "tree", last: "tree" });
  assert.deepEqual(entriesFrom(app, { main, tree }), { local: "main", top: null, last: null }, "where Claude Code files it, and where it was found before");
  assert.deepEqual(entriesFrom(app, { main, tree, app }), { local: "app", top: null, last: null });
});
