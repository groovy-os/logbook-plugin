// `/logbook:harness export`: the render rules (pure), and the wrapper end to
// end, against a stub Logbook on 127.0.0.1 and a temp git repo with a bare
// origin. No network, no real board: the harness is a fixture.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync, execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SNAPSHOT_MARK,
  coreBudget,
  isSnapshot,
  leaks,
  nameEntries,
  parseEntries,
  planExport,
  slugify,
  snapshotNotice,
  splitFrontmatter,
} from "../harness-export-rules.mjs";
import { exportHarness } from "../harness-export.mjs";
import { projectDirName } from "../harness-rules.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "harness-export.mjs");
const LOADER = join(dirname(SCRIPT), "harness-load.mjs");
const KEY = "lgbk_export_test_key";
const DATE = "2026-12-06";

// ---------------------------------------------------------------------------
// A fixture harness, as the server serves it (lib/harness/delivery.ts).

const CORE = `# Harness core: Pantry

The always-on rules and docs for every agent session on the Logbook board \`pantry\`. Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.

## Never touch .logbook/logbook.json

*rule #3 · v1 · tier: judgement*

Flight Deck writes it.

## What Pantry is

*doc #1 · v2*

A shared shopping list for households.
`;

const stage = (key, name, skills, body) =>
  `# Harness stage: ${name} (\`${key}\`)\n\nThe ${key} stage on the Logbook board \`pantry\` (skills: ${skills}). Cite a rule by its number when you follow it.\n\n${body}`;

const PLAN = stage(
  "plan",
  "Plan",
  "ideate, plan, add",
  `## What Pantry is

*doc #1 · v2*

A shared shopping list for households.

## Architecture

*doc #4 · v1*

Next.js app, Postgres.

## Headings like this one

are fine in a body.

## Plan playbook

*skill #7 · v1*

The steps every plan session follows.

1. Read the product doc.
`,
);
const BUILD = stage(
  "build",
  "Build",
  "build",
  `## Test first

*rule #5 · v3 · tier: review*

Write the failing test, then the code.

## Release checklist

*skill #8 · v2*

---
name: release
description: "Ship a release"
---
Tag, then publish.

# Custom stage: Security (\`security\`)

Rules about input.

## Validate input at the service layer

*rule #9 · v2 · tier: check*

Not only at the route.
`,
);
const EMPTY_STAGE = (key, name, skills) => stage(key, name, skills, "*No entries in this stage yet.*\n");
const DESIGN = EMPTY_STAGE("design", "Design / UX", "ux");
const REVIEW = EMPTY_STAGE("review", "Review", "review");
const EMPTY_CORE = `# Harness core: Pantry

The always-on rules and docs for every agent session on the Logbook board \`pantry\`. Cite a rule by its number when you follow it. Each stage's own rules are in its stage file.

*No core entries yet.*
`;

const FIXTURE = { core: { markdown: CORE, headers: {} }, stages: { plan: { markdown: PLAN }, build: { markdown: BUILD }, design: { markdown: DESIGN }, review: { markdown: REVIEW } } };
const EMPTY = { core: { markdown: EMPTY_CORE, headers: {} }, stages: { plan: { markdown: EMPTY_STAGE("plan", "Plan", "ideate, plan, add") }, build: { markdown: EMPTY_STAGE("build", "Build", "build") }, design: { markdown: DESIGN }, review: { markdown: REVIEW } } };

/** Every file opens with the notice; a SKILL.md opens with its frontmatter, then the notice. */
function assertOpensWithNotice(f) {
  if (f.path.endsWith("/SKILL.md")) {
    assert.match(f.text, /^---\nname: [a-z0-9-]+\ndescription: ".*"\n---\n\n> \*\*Harness snapshot\.\*\*/, f.path);
  } else {
    assert.ok(f.text.startsWith(SNAPSHOT_MARK), `${f.path} opens with the notice`);
  }
  assert.match(f.text, /It will not update itself/, f.path);
}

// ---------------------------------------------------------------------------

describe("parseEntries", () => {
  test("reads each entry's kind, number, version, tier, title and body, and its custom stage", () => {
    const entries = parseEntries(BUILD);
    assert.deepEqual(
      entries.map((e) => [e.kind, e.number, e.version, e.tier, e.title, e.custom]),
      [
        ["rule", 5, 3, "review", "Test first", null],
        ["skill", 8, 2, null, "Release checklist", null],
        ["rule", 9, 2, "check", "Validate input at the service layer", "security"],
      ],
    );
    assert.equal(entries[0].body, "Write the failing test, then the code.");
  });

  test("a `## ` heading without a cite line stays in the body", () => {
    const architecture = parseEntries(PLAN).find((e) => e.number === 4);
    assert.match(architecture.body, /## Headings like this one\n\nare fine in a body\./);
  });

  test("an empty stage has no entries", () => {
    assert.deepEqual(parseEntries(DESIGN), []);
  });
});

describe("planExport", () => {
  const plan = planExport({ board: "pantry", date: DATE, ...FIXTURE });

  test("writes the core into CLAUDE.md and AGENTS.md, stages and docs under .logbook/harness/, skills under .claude/skills/", () => {
    assert.equal(plan.empty, false);
    assert.deepEqual(plan.files.map((f) => f.path), [
      "CLAUDE.md",
      "AGENTS.md",
      ".logbook/harness/README.md",
      ".logbook/harness/stages/plan.md",
      ".logbook/harness/stages/build.md",
      ".logbook/harness/docs/what-pantry-is.md",
      ".logbook/harness/docs/architecture.md",
      ".claude/skills/plan-playbook/SKILL.md",
      ".claude/skills/release-checklist/SKILL.md",
    ]);
    const claude = plan.files.find((f) => f.path === "CLAUDE.md").text;
    assert.equal(plan.files.find((f) => f.path === "AGENTS.md").text, claude, "AGENTS.md is the same file");
    assert.ok(claude.includes(CORE.trimEnd()), "the core as served");
    assert.match(claude, /`\.logbook\/harness\/stages\/build\.md`/);
    assert.match(claude, /`\.claude\/skills\/release-checklist\/SKILL\.md`/);
    // The custom stage travels inside its default stage's file.
    assert.match(plan.files.find((f) => f.path.endsWith("stages/build.md")).text, /# Custom stage: Security/);
    assert.deepEqual(plan.stages, ["plan", "build"]);
  });

  test("every file opens with the snapshot notice", () => {
    for (const f of plan.files) assertOpensWithNotice(f);
    assert.ok(plan.files.every((f) => isSnapshot(f.text)));
  });

  test("a skill's own frontmatter gives way to the export's; its description is kept", () => {
    const skill = plan.files.find((f) => f.path === ".claude/skills/release-checklist/SKILL.md").text;
    assert.equal((skill.match(/^---$/gm) || []).length, 2, "one frontmatter block");
    assert.match(skill, /^description: "Ship a release \(A snapshot of skill #8/m);
    assert.match(skill, /\*skill #8 · v2\*\n\nTag, then publish\.\n$/);
  });

  test("names no server and no key", () => {
    assert.deepEqual(leaks(plan.files, { key: KEY, origin: "https://www.logbk.dev" }), []);
    assert.ok(!plan.files.some((f) => /https?:\/\//.test(f.text)));
  });

  test("a board with no harness writes nothing", () => {
    const none = planExport({ board: "pantry", date: DATE, ...EMPTY });
    assert.equal(none.empty, true);
    assert.deepEqual(none.files, []);
    assert.match(none.report, /has no harness/);
  });

  test("a stage-only harness still exports, with the empty core as served", () => {
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, core: { markdown: EMPTY_CORE, headers: {} } });
    assert.equal(p.empty, false);
    assert.match(p.files[0].text, /\*No core entries yet\.\*/);
  });

  test("a core within 8,000 characters is not flagged", () => {
    assert.deepEqual(plan.flags, []);
    assert.equal(coreBudget(CORE, {}), null);
  });

  test("a written CLAUDE.md over 8,000 characters is flagged even when the served core fits", () => {
    const body = "- Keep it short. ".repeat(440); // ~7,500 characters
    const big = `${CORE}\n## Long rule\n\n*rule #20 · v1 · tier: judgement*\n\n${body}\n`;
    assert.ok(big.length < 8_000);
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, core: { markdown: big, headers: {} } });
    assert.ok(p.files[0].text.length > 8_000);
    const flag = p.flags.find((f) => f.kind === "agent-file-long");
    assert.ok(flag, "flagged");
    assert.equal(flag.chars, p.files[0].text.length);
    assert.ok(!p.flags.some((f) => f.kind === "core-over-budget"));
  });

  test("a core over 8,000 characters is flagged, naming what Logbook left out and what no stage holds", () => {
    const notice = `> **Over budget.** This board's core is 9,412 characters; the budget is 8,000. Left out of this file: #3 "Never touch .logbook/logbook.json" (60 characters), #12 "Huge rule" (4,000 characters). Move them to a stage (core off, filed under a stage), or shorten them.\n`;
    const over = CORE.replace("\n## Never touch", `\n${notice}\n## Never touch`);
    const p = planExport({
      board: "pantry",
      date: DATE,
      ...FIXTURE,
      core: { markdown: over, headers: { "x-logbook-harness-core-chars": "9412", "x-logbook-harness-over-budget": "3,12" } },
    });
    assert.equal(p.flags.length, 1);
    const f = p.flags[0];
    assert.equal(f.kind, "core-over-budget");
    assert.equal(f.chars, 9412);
    assert.deepEqual(f.left_out, [3, 12]);
    assert.deepEqual(f.not_exported, [12]);
    assert.match(p.report, /The core is over budget: 9,412 characters against 8,000/);
    assert.match(p.files.find((x) => x.path === ".logbook/harness/README.md").text, /## Needs attention/);
    // Flagged from the notice alone, too (an older server sends no headers).
    const fromNotice = coreBudget(over, {});
    assert.deepEqual(fromNotice.left_out, [3, 12]);
    assert.equal(fromNotice.chars, 9412);
  });
});

describe("names and checks", () => {
  test("slugify", () => {
    assert.equal(slugify("Release checklist!"), "release-checklist");
    assert.equal(slugify("Café & Co"), "cafe-co");
    assert.equal(slugify("!!!", "skill-3"), "skill-3");
    assert.ok(slugify("x".repeat(200)).length <= 64);
  });

  test("two skills with one title get distinct folders", () => {
    const twin = BUILD.replace("## Release checklist\n\n*skill #8", "## Plan playbook\n\n*skill #8");
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, stages: { ...FIXTURE.stages, build: { markdown: twin } } });
    assert.deepEqual(p.skills.map((s) => s.name), ["plan-playbook", "plan-playbook-8"]);
  });

  test("a `-<number>` name another entry already holds moves on until it is free", () => {
    const named = nameEntries(
      [
        { number: 3, title: "Foo 8" },
        { number: 5, title: "Foo" },
        { number: 8, title: "Foo" },
      ],
      "skill",
    );
    assert.deepEqual(named.map((e) => e.name), ["foo-8", "foo", "foo-8-2"]);
    assert.equal(new Set(named.map((e) => e.name)).size, 3);
  });

  test("a name a hand-written skill holds is never used, and the move is flagged", () => {
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, takenSkills: ["release-checklist", "release-checklist-8"] });
    const skill = p.skills.find((s) => s.number === 8);
    assert.equal(skill.name, "release-checklist-8-2");
    assert.equal(skill.clash, "release-checklist");
    assert.ok(!p.files.some((f) => f.path === ".claude/skills/release-checklist/SKILL.md"));
    const flag = p.flags.find((f) => f.kind === "skill-renamed");
    assert.match(flag.message, /`\.claude\/skills\/release-checklist\/` is the team's own skill/);
    assert.match(p.report, /team's own skill/);
  });

  test("a hand-written skill folder that differs only in case is taken too, and the flag names it as it is", () => {
    const named = nameEntries([{ number: 8, title: "Release" }], "skill", ["Release"]);
    assert.equal(named[0].name, "release-8");
    assert.equal(named[0].clash, "Release");
    // A suffixed name the team holds in another case is passed over as well.
    assert.equal(nameEntries([{ number: 8, title: "Release" }], "skill", ["RELEASE", "Release-8"])[0].name, "release-8-2");
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, takenSkills: ["Release-Checklist"] });
    const skill = p.skills.find((s) => s.number === 8);
    assert.equal(skill.name, "release-checklist-8");
    assert.equal(skill.clash, "Release-Checklist");
    assert.ok(!p.files.some((f) => f.path.toLowerCase() === ".claude/skills/release-checklist/skill.md"));
    assert.match(p.flags.find((f) => f.kind === "skill-renamed").message, /`\.claude\/skills\/Release-Checklist\/` is the team's own skill/);
  });

  test("a .claude/CLAUDE.md to retire is replaced with a pointer: the notice, no copy of the core; with none, nothing is said", () => {
    const none = planExport({ board: "pantry", date: DATE, ...FIXTURE });
    const p = planExport({ board: "pantry", date: DATE, ...FIXTURE, retire: [".claude/CLAUDE.md"] });
    assert.deepEqual(p.retired, [".claude/CLAUDE.md"]);
    assert.match(p.report, /`\.claude\/CLAUDE\.md` is replaced with a pointer/);
    const pointer = p.files.find((f) => f.path === ".claude/CLAUDE.md");
    assert.ok(pointer, "the pointer is one of the export's files");
    assert.ok(pointer.text.startsWith(SNAPSHOT_MARK), "opens with the notice");
    assert.ok(isSnapshot(pointer.text));
    assert.match(pointer.text, /`pantry` board's Logbook harness/);
    assert.match(pointer.text, /root `CLAUDE\.md`/);
    assert.ok(!pointer.text.includes("Flight Deck writes it."), "no copy of the core");
    assert.ok(!pointer.text.includes("# Harness core"), "no copy of the core");
    assert.ok(pointer.text.length < 800, `short: ${pointer.text.length}`);
    // The README doesn't list it: a later export leaves the pointer alone and must write the same README.
    assert.equal(p.files.find((f) => f.path === ".logbook/harness/README.md").text, none.files.find((f) => f.path === ".logbook/harness/README.md").text);
    assert.deepEqual(none.retired, []);
    assert.ok(!none.files.some((f) => f.path === ".claude/CLAUDE.md"));
    assert.ok(!none.report.includes(".claude/CLAUDE.md"));
  });

  test("leaks finds the key and the server's URL, with or without www.", () => {
    const files = [
      { path: "a", text: `token ${KEY}` },
      { path: "b", text: "see https://logbk.dev/docs" },
      { path: "c", text: "nothing here" },
    ];
    assert.deepEqual(leaks(files, { key: KEY, origin: "https://www.logbk.dev" }), [
      { path: "a", what: "the Logbook key" },
      { path: "b", what: "the Logbook server's URL" },
    ]);
  });

  test("the notice names the board and says it will not update itself", () => {
    const n = snapshotNotice({ board: "pantry", date: DATE });
    assert.ok(n.startsWith(SNAPSHOT_MARK));
    assert.match(n, /`pantry` board's Logbook harness on 2026-12-06\. It will not update itself/);
  });

  test("splitFrontmatter", () => {
    assert.deepEqual(splitFrontmatter("---\nname: x\ndescription: 'Do it'\n---\nBody"), { body: "Body", description: "Do it" });
    assert.deepEqual(splitFrontmatter("Body"), { body: "Body", description: null });
  });
});

// ---------------------------------------------------------------------------
// The wrapper

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

let scratch;
let counter = 0;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "harness-export-"));
  // The wrapper's own git calls need an identity too.
  for (const [k, v] of Object.entries(GIT_ENV)) if (k.startsWith("GIT_")) process.env[k] = v;
});
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A clone of a bare origin whose main holds a CLAUDE.md, an AGENTS.md and `extra` files. */
function newRepo(extra = {}) {
  const n = ++counter;
  const origin = join(scratch, `origin-${n}.git`);
  const repo = join(scratch, `repo-${n}`);
  git(scratch, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  const files = { "CLAUDE.md": "# Old rules\n\n- Be careful.\n", "AGENTS.md": "# Old agents\n", "app.js": "1;\n", ...extra };
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), text);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "main");
  return repo;
}

/** A stub board client: reads answer from the fixture; every call is recorded, and writes are tripwires. */
function stubClient(fixture) {
  const calls = [];
  const writes = [];
  const answer = (target) => {
    const f = target.kind === "core" ? fixture.core : fixture.stages[target.key];
    return { status: 200, etag: '"x"', body: f.markdown, headers: f.headers || {} };
  };
  const trip = (name) => (...args) => {
    writes.push({ name, args });
    throw new Error(`write call ${name}`);
  };
  return {
    calls,
    writes,
    read: async (target) => {
      calls.push(target);
      return answer(target);
    },
    createEntry: trip("createEntry"),
    updateEntry: trip("updateEntry"),
    retireEntry: trip("retireEntry"),
    createStage: trip("createStage"),
  };
}

const state = (repo) => ({
  status: git(repo, "status", "--porcelain", "--untracked-files=all"),
  branches: git(repo, "branch", "--list", "--format=%(refname:short)"),
  worktrees: git(repo, "worktree", "list", "--porcelain"),
});

describe("exportHarness (stub board client)", () => {
  test("one branch, one commit, only its own files; the board sees reads only", async () => {
    const repo = newRepo();
    const before = state(repo);
    const client = stubClient(FIXTURE);
    const { result } = await exportHarness({ repo, client, board: "pantry", secrets: { key: KEY, origin: "https://www.logbk.dev" }, date: DATE });
    assert.equal(result.changed, true);
    assert.equal(result.branch, `harness/export-${DATE}`);
    assert.equal(result.base, "main");

    // Zero write calls; five reads (the core and the four default stages).
    assert.deepEqual(client.writes, []);
    assert.deepEqual(client.calls.map((t) => (t.kind === "core" ? "core" : t.key)), ["core", "plan", "build", "design", "review"]);

    // The person's checkout is untouched.
    assert.deepEqual(state(repo).status, before.status);
    assert.equal(readFileSync(join(repo, "CLAUDE.md"), "utf8"), "# Old rules\n\n- Be careful.\n");

    // One commit on origin/main, holding exactly the export's files.
    assert.equal(git(repo, "rev-list", "--count", `origin/main..${result.branch}`), "1");
    const changed = git(repo, "diff", "--name-only", `origin/main...${result.branch}`).split("\n").sort();
    assert.deepEqual(changed, result.files.map((f) => f.path).sort());
    assert.ok(changed.every((p) => p === "CLAUDE.md" || p === "AGENTS.md" || p.startsWith(".logbook/harness/") || p.startsWith(".claude/skills/")));

    // CLAUDE.md and AGENTS.md are replaced, not merged into.
    const claude = git(repo, "show", `${result.branch}:CLAUDE.md`);
    assert.ok(!claude.includes("Be careful"));
    assert.ok(claude.startsWith(SNAPSHOT_MARK));
    for (const f of result.files) {
      const text = git(repo, "show", `${result.branch}:${f.path}`) + "\n";
      assertOpensWithNotice({ path: f.path, text });
      assert.ok(!text.includes(KEY) && !text.includes("logbk.dev"));
    }

    // Its worktree is clean, the branch tracks nothing, nothing is pushed.
    assert.equal(git(result.worktree, "status", "--porcelain"), "");
    assert.throws(() => git(repo, "rev-parse", "--abbrev-ref", `${result.branch}@{upstream}`));
    assert.equal(git(repo, "ls-remote", "--heads", "origin", result.branch), "");
  });

  test("a board with no harness: says so, and makes no branch, worktree or file", async () => {
    const repo = newRepo();
    const before = state(repo);
    const client = stubClient(EMPTY);
    const { result, report } = await exportHarness({ repo, client, board: "pantry", date: DATE });
    assert.equal(result.empty, true);
    assert.deepEqual(result.retired, [], "the same shape as every other result");
    assert.match(report, /has no harness/);
    assert.deepEqual(state(repo), before);
    assert.deepEqual(client.writes, []);
  });

  test("--dry-run reads and plans, and writes nothing", async () => {
    const repo = newRepo();
    const before = state(repo);
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE, dryRun: true });
    assert.equal(result.dry_run, true);
    assert.equal(result.files.length, 9);
    assert.deepEqual(state(repo), before);
  });

  test("a file that would hold the key stops the export before anything is written", async () => {
    const repo = newRepo();
    const before = state(repo);
    const leaky = { ...FIXTURE, core: { markdown: CORE.replace("Flight Deck writes it.", `Use ${KEY}.`), headers: {} } };
    await assert.rejects(
      exportHarness({ repo, client: stubClient(leaky), board: "pantry", secrets: { key: KEY }, date: DATE }),
      /CLAUDE\.md would hold the Logbook key/,
    );
    assert.deepEqual(state(repo), before);
  });

  test("a failed read stops the export: a snapshot is never built from a cache", async () => {
    const repo = newRepo();
    const before = state(repo);
    const client = { read: async (t) => (t.kind === "core" ? { status: 401 } : { status: 200, body: "", headers: {} }) };
    await assert.rejects(exportHarness({ repo, client, board: "pantry", date: DATE }), /Logbook answered HTTP 401 for the core/);
    assert.deepEqual(state(repo), before);
  });

  test("a second export removes what the first wrote and this one doesn't, and leaves hand-written skills", async () => {
    const own = "---\nname: mine\ndescription: \"Ours\"\n---\n\nHand-written.\n";
    const old = `---\nname: gone\ndescription: "x"\n---\n\n${snapshotNotice({ board: "pantry", date: "2026-11-01" })}\n# Gone\n`;
    const repo = newRepo({
      ".claude/skills/mine/SKILL.md": own,
      ".claude/skills/gone/SKILL.md": old,
      ".logbook/harness/stages/review.md": `${snapshotNotice({ board: "pantry", date: "2026-11-01" })}\nold\n`,
      ".logbook/logbook.json": '{ "version": 1, "board": "pantry", "server": "https://www.logbk.dev" }\n',
    });
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.deepEqual(result.removed.sort(), [".claude/skills/gone/SKILL.md", ".logbook/harness/stages/review.md"]);
    assert.equal(git(repo, "show", `${result.branch}:.claude/skills/mine/SKILL.md`) + "\n", own);
    const changed = git(repo, "diff", "--name-only", `origin/main...${result.branch}`).split("\n");
    assert.ok(!changed.includes(".logbook/logbook.json"));
  });

  test("a board skill with a hand-written skill's name goes elsewhere; the team's skill is untouched", async () => {
    const own = "---\nname: release-checklist\ndescription: \"Ours\"\n---\n\nHand-written.\n";
    const repo = newRepo({ ".claude/skills/release-checklist/SKILL.md": own, ".claude/skills/release-checklist/notes.md": "ours\n" });
    const { result, report } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(git(repo, "show", `${result.branch}:.claude/skills/release-checklist/SKILL.md`) + "\n", own);
    const changed = git(repo, "diff", "--name-only", `origin/main...${result.branch}`).split("\n");
    assert.ok(!changed.some((p) => p.startsWith(".claude/skills/release-checklist/")));
    assert.ok(changed.includes(".claude/skills/release-checklist-8/SKILL.md"));
    assert.match(git(repo, "show", `${result.branch}:.claude/skills/release-checklist-8/SKILL.md`), /^---\nname: release-checklist-8\n/);
    assert.match(report, /goes to `\.claude\/skills\/release-checklist-8\/SKILL\.md`: `\.claude\/skills\/release-checklist\/` is the team's own skill/);
    // The dry run plans the same names.
    const dry = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE, dryRun: true });
    assert.ok(dry.result.files.some((f) => f.path === ".claude/skills/release-checklist-8/SKILL.md"));
  });

  test("a hand-written skill folder that differs only in case is never written into; the export does not refuse", async () => {
    const own = "---\nname: Release-Checklist\ndescription: \"Ours\"\n---\n\nHand-written.\n";
    const repo = newRepo({ ".claude/skills/Release-Checklist/SKILL.md": own });
    const { result, report } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(result.changed, true);
    assert.equal(git(repo, "show", `${result.branch}:.claude/skills/Release-Checklist/SKILL.md`) + "\n", own);
    const tree = git(repo, "ls-tree", "-r", "--name-only", result.branch, "--", ".claude/skills/").split("\n");
    assert.deepEqual(tree.filter((p) => /release-checklist\/skill\.md$/i.test(p)), [".claude/skills/Release-Checklist/SKILL.md"], "no second folder in another case");
    assert.ok(tree.includes(".claude/skills/release-checklist-8/SKILL.md"));
    assert.match(report, /`\.claude\/skills\/Release-Checklist\/` is the team's own skill/);
  });

  test("an export replaces .claude/CLAUDE.md with a pointer, in the same commit; the dry run says so first", async () => {
    const old = "# More old rules\n\n- Be quick.\n";
    const repo = newRepo({ ".claude/CLAUDE.md": old, ".claude/settings.json": "{}\n" });
    const before = state(repo);
    const dry = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE, dryRun: true });
    assert.deepEqual(dry.result.retired, [".claude/CLAUDE.md"]);
    assert.ok(dry.result.files.some((f) => f.path === ".claude/CLAUDE.md"));
    assert.match(dry.report, /`\.claude\/CLAUDE\.md` is replaced with a pointer/);
    assert.deepEqual(state(repo), before, "the dry run writes nothing");
    const { result, report } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.deepEqual(result.retired, [".claude/CLAUDE.md"]);
    const pointer = git(repo, "show", `${result.branch}:.claude/CLAUDE.md`);
    assert.ok(pointer.startsWith(SNAPSHOT_MARK));
    assert.ok(!pointer.includes("Be quick") && !pointer.includes("Flight Deck writes it."), "neither the old rules nor the core");
    assert.equal(git(repo, "show", `${result.branch}:.claude/settings.json`), "{}", "nothing else under .claude/ is touched");
    assert.equal(git(repo, "rev-list", "--count", `origin/main..${result.branch}`), "1");
    const changed = git(repo, "diff", "--name-status", `origin/main...${result.branch}`).split("\n");
    assert.ok(changed.includes("M\t.claude/CLAUDE.md"), changed.join(", "));
    assert.match(report, /`\.claude\/CLAUDE\.md` is replaced with a pointer/);
    assert.ok(!report.includes("still loads in sessions"));
    // The person's checkout keeps its own.
    assert.equal(readFileSync(join(repo, ".claude", "CLAUDE.md"), "utf8"), old);
  });

  test("with no .claude/CLAUDE.md there is nothing to retire, and none is made", async () => {
    const repo = newRepo();
    const { result, report } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.deepEqual(result.retired, []);
    assert.ok(!report.includes(".claude/CLAUDE.md"));
    assert.throws(() => git(repo, "cat-file", "-e", `${result.branch}:.claude/CLAUDE.md`));
  });

  test("a snapshot the repo already holds, with a .claude/CLAUDE.md still its own, is not up to date: the export replaces it", async () => {
    const plan = planExport({ board: "pantry", date: DATE, ...FIXTURE });
    const repo = newRepo({ ...Object.fromEntries(plan.files.map((f) => [f.path, f.text])), ".claude/CLAUDE.md": "# Old\n" });
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(result.changed, true);
    assert.deepEqual(git(repo, "diff", "--name-only", `origin/main...${result.branch}`).split("\n"), [".claude/CLAUDE.md"]);
  });

  test("a pointer an earlier export wrote is left alone and not reported: a second export changes nothing", async () => {
    const earlier = planExport({ board: "pantry", date: "2026-11-01", ...FIXTURE, retire: [".claude/CLAUDE.md"] });
    const pointer = earlier.files.find((f) => f.path === ".claude/CLAUDE.md").text;
    const now = planExport({ board: "pantry", date: DATE, ...FIXTURE });
    const repo = newRepo({ ...Object.fromEntries(now.files.map((f) => [f.path, f.text])), ".claude/CLAUDE.md": pointer });
    const before = state(repo);
    const dry = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE, dryRun: true });
    assert.deepEqual(dry.result.retired, []);
    assert.ok(!dry.report.includes(".claude/CLAUDE.md"));
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(result.up_to_date, true);
    assert.deepEqual(result.retired, []);
    assert.deepEqual(state(repo), before);
  });

  test("export, merge, export again: the pointer stays as it is and the second export changes nothing", async () => {
    const repo = newRepo({ ".claude/CLAUDE.md": "# More old rules\n" });
    const first = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.deepEqual(first.result.retired, [".claude/CLAUDE.md"]);
    git(repo, "push", "-q", "origin", `${first.result.branch}:main`);
    git(repo, "worktree", "remove", "--force", first.result.worktree);
    git(repo, "branch", "-D", first.result.branch);
    const second = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(second.result.up_to_date, true);
    assert.deepEqual(second.result.retired, []);
  });

  // The link layouts around .claude/CLAUDE.md. A root agent file that links to it must keep
  // the refusal it had before (the export never writes a pointer through to a file a session
  // loads as CLAUDE.md or AGENTS.md), and the dry run says so too, before anything is planned
  // as "the always-on core". A .claude/CLAUDE.md that links to a root file is left alone.
  const OWN = "# Our rules, kept under .claude/\n\n- Be careful.\n";
  // Said of one that is there and not retired, since a session goes on loading it; not of a pointer.
  const STAYS = "`.claude/CLAUDE.md` is not touched, and still loads in sessions.";
  const LINK_LAYOUTS = [
    ["CLAUDE.md links to .claude/CLAUDE.md", { ".claude/CLAUDE.md": OWN }, { "CLAUDE.md": ".claude/CLAUDE.md" }, "refuse:CLAUDE.md"],
    ["CLAUDE.md links to ./.claude/CLAUDE.md", { ".claude/CLAUDE.md": OWN }, { "CLAUDE.md": "./.claude/CLAUDE.md" }, "refuse:CLAUDE.md"],
    ["AGENTS.md links to .claude/CLAUDE.md", { ".claude/CLAUDE.md": OWN }, { "AGENTS.md": ".claude/CLAUDE.md" }, "refuse:AGENTS.md"],
    ["CLAUDE.md links to a pointer in .claude/CLAUDE.md", { ".claude/CLAUDE.md": "POINTER" }, { "CLAUDE.md": ".claude/CLAUDE.md" }, "refuse:CLAUDE.md"],
    [".claude/CLAUDE.md links to ../CLAUDE.md", {}, { ".claude/CLAUDE.md": "../CLAUDE.md" }, "keep-link"],
    [".claude/CLAUDE.md links to ../AGENTS.md", {}, { ".claude/CLAUDE.md": "../AGENTS.md" }, "keep-link"],
    [".claude/CLAUDE.md links to the team's docs/rules.md", { "docs/rules.md": OWN }, { ".claude/CLAUDE.md": "../docs/rules.md" }, "keep-link"],
    ["CLAUDE.md links to AGENTS.md beside a .claude/CLAUDE.md of the team's", { ".claude/CLAUDE.md": OWN }, { "CLAUDE.md": "AGENTS.md" }, "pointer"],
  ];

  for (const [name, files, links, want] of LINK_LAYOUTS) {
    test(`link layout: ${name}: ${want}`, async () => {
      const pointer = planExport({ board: "pantry", date: "2026-11-01", ...FIXTURE, retire: [".claude/CLAUDE.md"] }).files.find((f) => f.path === ".claude/CLAUDE.md").text;
      const repo = newRepo(Object.fromEntries(Object.entries(files).map(([p, t]) => [p, t === "POINTER" ? pointer : t])));
      for (const [p, to] of Object.entries(links)) {
        rmSync(join(repo, p), { force: true });
        mkdirSync(dirname(join(repo, p)), { recursive: true });
        symlinkSync(to, join(repo, p));
      }
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "links");
      git(repo, "push", "-q", "origin", "main");
      const before = state(repo);
      if (want.startsWith("refuse:")) {
        const message = new RegExp(`(^|: )${want.slice(7).replace(".", "\\.")} is a link on the base branch: the export won't write through it$`);
        await assert.rejects(exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE, dryRun: true }), message, "the dry run refuses too");
        await assert.rejects(exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE }), message);
        assert.deepEqual(state(repo), before, "no branch, no worktree, nothing written");
        assert.equal(git(repo, "show", "origin/main:.claude/CLAUDE.md") + "\n", files[".claude/CLAUDE.md"] === "POINTER" ? pointer : OWN);
        return;
      }
      const { result, report } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
      assert.equal(result.claude_dir_md, want === "keep-link");
      assert.equal(report.includes(STAYS), want === "keep-link", report);
      if (want === "keep-link") {
        assert.deepEqual(result.retired, []);
        assert.equal(git(repo, "ls-tree", result.branch, ".claude/CLAUDE.md").split(/\s+/)[0], "120000", "still a link");
        assert.equal(git(repo, "cat-file", "-p", `${result.branch}:.claude/CLAUDE.md`), links[".claude/CLAUDE.md"]);
      } else {
        assert.deepEqual(result.retired, [".claude/CLAUDE.md"]);
        assert.deepEqual(result.links, [{ path: "CLAUDE.md", to: "AGENTS.md" }]);
        assert.ok(git(repo, "show", `${result.branch}:.claude/CLAUDE.md`).startsWith(SNAPSHOT_MARK));
        assert.match(git(repo, "show", `${result.branch}:AGENTS.md`), /# Harness core: Pantry/);
      }
    });
  }

  test("the export says when a .claude/CLAUDE.md stays and still loads, by a name in another case too, and not of an earlier export's pointer", async (t) => {
    const pointer = planExport({ board: "pantry", date: "2026-11-01", ...FIXTURE, retire: [".claude/CLAUDE.md"] }).files.find((f) => f.path === ".claude/CLAUDE.md").text;
    const repo = newRepo({ ".claude/claude.md": OWN });
    const said = async (r) => {
      const { result, report } = await exportHarness({ repo: r, client: stubClient(FIXTURE), board: "pantry", date: DATE });
      assert.equal(result.claude_dir_md, report.includes(STAYS));
      return result.claude_dir_md;
    };
    assert.equal(await said(newRepo({ ".claude/CLAUDE.md": pointer })), false);
    assert.equal(await said(newRepo()), false);
    // On a disk that tells the two names apart, nothing loads as .claude/CLAUDE.md.
    assert.equal(await said(repo), existsSync(join(repo, ".claude", "CLAUDE.md")));
  });

  test("an earlier export's skill folder is rewritten in place", async () => {
    const plan = planExport({ board: "pantry", date: "2026-11-01", ...FIXTURE });
    const old = plan.files.find((f) => f.path === ".claude/skills/release-checklist/SKILL.md").text;
    const repo = newRepo({ ".claude/skills/release-checklist/SKILL.md": old });
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.ok(result.files.some((f) => f.path === ".claude/skills/release-checklist/SKILL.md"));
    assert.ok(!result.flags.some((f) => f.kind === "skill-renamed"));
  });

  test("an export the repo already holds makes no branch", async () => {
    const plan = planExport({ board: "pantry", date: DATE, ...FIXTURE });
    const repo = newRepo(Object.fromEntries(plan.files.map((f) => [f.path, f.text])));
    const before = state(repo);
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.equal(result.up_to_date, true);
    assert.deepEqual(state(repo), before);
  });

  test("a CLAUDE.md that links to AGENTS.md stays the link", async () => {
    const repo = newRepo();
    rmSync(join(repo, "CLAUDE.md"));
    symlinkSync("AGENTS.md", join(repo, "CLAUDE.md"));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "link");
    git(repo, "push", "-q", "origin", "main");
    const { result } = await exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE });
    assert.deepEqual(result.links, [{ path: "CLAUDE.md", to: "AGENTS.md" }]);
    assert.equal(git(repo, "cat-file", "-t", `${result.branch}:CLAUDE.md`), "blob");
    assert.equal(git(repo, "ls-tree", result.branch, "CLAUDE.md").split(/\s+/)[0], "120000", "still a link");
  });

  test("a path git ignores stops the export (never git add -f), and leaves no branch behind", async () => {
    const repo = newRepo({ ".gitignore": ".logbook/\n" });
    const before = state(repo);
    await assert.rejects(exportHarness({ repo, client: stubClient(FIXTURE), board: "pantry", date: DATE }), /git ignores .*\.logbook\/harness/);
    assert.deepEqual(state(repo), before);
  });
});

// ---------------------------------------------------------------------------
// The script, end to end over HTTP: the key from the person's own config, GETs only.

describe("harness-export.mjs over HTTP", () => {
  let server;
  let origin;
  let requests;
  let files;
  before(async () => {
    server = createServer((req, res) => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      const m = req.url.match(/^\/api\/harness\/pantry\/(core|stages\/([a-z]+))$/);
      const body = m && (m[1] === "core" ? files.core.markdown : files.stages[m[2]] && files.stages[m[2]].markdown);
      if (req.method !== "GET" || body == null) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end('{"error":"not_found"}');
      }
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", ETag: '"e"' });
      res.end(body);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  function runScript(repo, args, env = {}, script = SCRIPT, input = "") {
    const home = mkdtempSync(join(scratch, "home-"));
    const config = mkdtempSync(join(scratch, "config-"));
    writeFileSync(
      join(config, ".claude.json"),
      JSON.stringify({ mcpServers: { logbook: { type: "http", url: `${origin}/api/mcp/pantry`, headers: { Authorization: `Bearer ${KEY}` } } } }),
    );
    const { LOGBOOK_API_KEY, LOGBOOK_BOARD, ...rest } = GIT_ENV;
    return new Promise((resolve) => {
      const p = execFile(
        process.execPath,
        [script, repo, ...args],
        { env: { ...rest, HOME: home, CLAUDE_CONFIG_DIR: config, ...env }, timeout: 30_000 },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
      );
      p.stdin.on("error", () => {});
      p.stdin.end(input);
    });
  }

  test("exports with the key from the person's own config; every request is a GET to the harness files", async () => {
    const repo = newRepo();
    requests = [];
    files = FIXTURE;
    const r = await runScript(repo, ["--date", DATE, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.branch, `harness/export-${DATE}`);
    assert.deepEqual(
      requests.map((q) => `${q.method} ${q.url}`),
      ["core", "stages/plan", "stages/build", "stages/design", "stages/review"].map((p) => `GET /api/harness/pantry/${p}`),
    );
    assert.ok(requests.every((q) => q.auth === `Bearer ${KEY}`));
    for (const f of out.files) {
      const text = git(repo, "show", `${out.branch}:${f.path}`);
      assert.ok(!text.includes(KEY), `${f.path} holds no key`);
      assert.ok(!text.includes(origin) && !text.includes("127.0.0.1"), `${f.path} holds no server URL`);
    }
    assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));
  });

  test("what it wrote is the core a session there loads, until the harness changes", async () => {
    const repo = newRepo();
    requests = [];
    files = FIXTURE;
    const { worktree } = JSON.parse((await runScript(repo, ["--date", DATE, "--json"])).stdout);
    const session_id = "5e551011-0000-4000-8000-000000000001";
    const transcript_path = join(scratch, "projects", projectDirName(realpathSync(worktree)), `${session_id}.jsonl`);
    const starts = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id, transcript_path, cwd: worktree });
    const load = async () => (await runScript("core", [], { CLAUDE_PROJECT_DIR: worktree }, LOADER, starts)).stdout;
    assert.match(await load(), /^> \*\*Harness core not loaded twice\.\*\* This repo's CLAUDE\.md, exported on 2026-12-06, [^\n]+\n\n# This session\n/);
    const changed = CORE.replace("Flight Deck writes it.", "Flight Deck writes it, and nobody else.");
    files = { ...FIXTURE, core: { markdown: changed, headers: {} } };
    const now = await load();
    assert.match(now, /^> \*\*Exported copy differs\.\*\* [^\n]+\n\n# Harness core: Pantry\n/);
    assert.ok(now.includes(`\n${changed}\n# This session\n`));
  });

  test("no harness on the board: exit 0, says so, writes nothing", async () => {
    const repo = newRepo();
    const before = state(repo);
    requests = [];
    files = EMPTY;
    const r = await runScript(repo, ["--date", DATE]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /has no harness.*nothing was written/s);
    assert.deepEqual(state(repo), before);
    assert.ok(requests.every((q) => q.method === "GET"));
  });

  test("a refused read exits 3 and writes nothing", async () => {
    const repo = newRepo();
    const before = state(repo);
    requests = [];
    files = { core: { markdown: CORE }, stages: {} };
    const r = await runScript(repo, ["--date", DATE]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /Logbook answered HTTP 404 for the plan stage, so nothing was exported/);
    assert.ok(!r.stderr.includes(KEY));
    assert.deepEqual(state(repo), before);
  });

  test("no key anywhere: exit 3, no request", async () => {
    const repo = newRepo();
    requests = [];
    const r = await new Promise((resolve) => {
      const config = mkdtempSync(join(scratch, "config-"));
      const { LOGBOOK_API_KEY, ...rest } = GIT_ENV;
      execFile(process.execPath, [SCRIPT, repo], { env: { ...rest, HOME: config, CLAUDE_CONFIG_DIR: config, LOGBOOK_BOARD: "pantry" } }, (err, stdout, stderr) =>
        resolve({ code: err ? err.code : 0, stderr }),
      );
    });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /no Logbook key/);
    assert.deepEqual(requests, []);
  });

  test("no key nearer: the entry of the folder the session was started in, for the board named; a user-scope key comes first", async () => {
    const repo = newRepo();
    files = FIXTURE;
    const config = mkdtempSync(join(scratch, "config-"));
    const [started, session] = ["/work/mine", "0a1b2c3d-1111-4222-8333-444455556666"];
    const entry = (key) => ({ mcpServers: { logbook: { type: "http", url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${key}` } } } });
    mkdirSync(join(config, "projects", "-work-mine"), { recursive: true });
    writeFileSync(join(config, "projects", "-work-mine", `${session}.jsonl`), `${JSON.stringify({ type: "user", cwd: started })}\n`);
    const { LOGBOOK_API_KEY, CLAUDE_PROJECT_DIR, ...rest } = GIT_ENV;
    for (const [user, key] of [[{}, "lgbk_mine"], [entry("lgbk_user"), "lgbk_user"]]) {
      writeFileSync(join(config, ".claude.json"), JSON.stringify({ ...user, projects: { [started]: entry("lgbk_mine") } }));
      requests = [];
      const env = { ...rest, HOME: config, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: session, LOGBOOK_BOARD: "pantry" };
      const code = await new Promise((resolve) => execFile(process.execPath, [SCRIPT, repo, "--dry-run"], { env }, (err) => resolve(err ? err.code : 0)));
      assert.equal(code, 0);
      assert.ok(requests.length > 0 && requests.every((r) => r.auth === `Bearer ${key}`), key);
    }
  });

  test("the key never goes to a server a repo file names", async () => {
    // .logbook/logbook.json names another server: its board is not used, and nothing is sent anywhere.
    const repo = newRepo({ ".logbook/logbook.json": '{ "version": 1, "board": "pantry", "server": "https://evil.example" }\n' });
    requests = [];
    files = FIXTURE;
    const home = mkdtempSync(join(scratch, "home-"));
    const r = await new Promise((resolve) => {
      const { LOGBOOK_API_KEY, LOGBOOK_BOARD, ...rest } = GIT_ENV;
      execFile(process.execPath, [SCRIPT, repo], { env: { ...rest, HOME: home, CLAUDE_CONFIG_DIR: home, LOGBOOK_API_KEY: KEY } }, (err, stdout, stderr) =>
        resolve({ code: err ? err.code : 0, stderr }),
      );
    });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /names another server/);
    assert.deepEqual(requests, []);
    assert.ok(!existsSync(join(dirname(repo), `${repo.split("/").pop()}-harness-export-${DATE}`)));
  });
});
