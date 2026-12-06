// `/logbook:harness init`: the starter pack, filled from the repo with honest
// blanks, the same from any of the board's repos, and asking before it adds to
// a harness that already exists. Pure-function cases plus the command line on
// throwaway folders. Nothing here talks to a Logbook server.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fillTemplate,
  findBlanks,
  placeholdersOf,
  parseRuleTemplate,
  readmeFacts,
  repoFacts,
  buildPack,
  planInit,
  entryProblem,
  renderInitReport,
  DEFAULT_STAGES,
} from "../harness-init-rules.mjs";
import { CORE_MAX, DEFAULT_STAGE_KEYS, coreHeader, renderEntry } from "../harness-import-rules.mjs";
import { scanRepo, loadTemplates } from "../harness-scan.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "harness-scan.mjs");
const DATE = "2026-12-06";
const TEMPLATES = loadTemplates();

let scratch;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "harness-init-test-"));
});
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  // The person's own git config (signing, hooks, default branch) stays out of the test repos.
  GIT_CONFIG_GLOBAL: "/dev/null",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

let counter = 0;
// A committed git repo with these files and an origin URL naming `repo`.
function newRepo(repo, files) {
  const dir = join(scratch, `r${++counter}-${repo.replace("/", "-")}`);
  mkdirSync(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "remote", "add", "origin", `https://github.com/${repo}.git`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  return dir;
}

const WEB = {
  "README.md": `# Pantry

[![ci](https://example.com/badge.svg)](https://example.com)

Pantry tracks what is in a shared kitchen, so a household stops buying the same thing twice.

## Architecture

The web app talks to the API; the API owns the database.

## Design

Calm, dense screens. Every list sorts by expiry.
`,
  "package.json": JSON.stringify({
    name: "pantry-web",
    description: "Pantry web app",
    scripts: { lint: "eslint .", typecheck: "tsc --noEmit", test: "vitest run", dev: "next dev" },
    dependencies: { next: "15.0.0", react: "19.0.0", "@radix-ui/react-dialog": "1.0.0" },
    devDependencies: { typescript: "5.6.0", tailwindcss: "4.0.0", vitest: "2.0.0" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: 9\n",
  "CLAUDE.md": "# Pantry\n\n## Rules\n\n- Never commit secrets.\n",
};

const API = {
  "README.md": "# Pantry API\n\nThe HTTP API and jobs behind Pantry.\n",
  "pyproject.toml": `[project]\nname = "pantry-api"\ndescription = "Pantry API"\ndependencies = ["fastapi>=0.110", "sqlalchemy>=2"]\n\n[tool.ruff]\nline-length = 100\n\n[tool.pytest.ini_options]\naddopts = "-q"\n`,
};

describe("templates", () => {
  test("every placeholder has a prompt, except the ones init always fills", () => {
    const always = new Set(["repos", "stage_name", "stage_lower"]);
    const all = [TEMPLATES.product, TEMPLATES.architecture, TEMPLATES.design, TEMPLATES.skill, ...Object.values(TEMPLATES.rules)];
    for (const t of all)
      for (const p of placeholdersOf(t)) assert.ok(p.prompt || always.has(p.key), `{{${p.key}}} needs a prompt`);
  });

  test("each default stage has a few starter rules, and the core one", () => {
    for (const { key } of DEFAULT_STAGES) {
      const n = parseRuleTemplate(TEMPLATES.rules[key]).length;
      assert.ok(n >= 1 && n <= 3, `${key}: ${n} rules`);
    }
    assert.equal(parseRuleTemplate(TEMPLATES.rules.core).length, 1);
  });

  test("fillTemplate fills, blanks with the prompt, and refuses a key with neither", () => {
    assert.equal(fillTemplate("A {{x: What is x?}} B", { x: "ex" }), "A ex B");
    assert.equal(fillTemplate("A {{x: What is x?}} B", {}), "A [[blank: What is x?]] B");
    assert.equal(fillTemplate("A {{x: What is x?}} B", { x: "  " }), "A [[blank: What is x?]] B");
    assert.throws(() => fillTemplate("{{y}}", {}), /no value and no prompt/);
  });
});

describe("facts", () => {
  test("README title and first prose paragraph, badges skipped", () => {
    assert.deepEqual(readmeFacts(WEB["README.md"]), {
      title: "Pantry",
      summary: "Pantry tracks what is in a shared kitchen, so a household stops buying the same thing twice.",
    });
  });

  test("a repo's stack, checks and notes", () => {
    const f = repoFacts(scanRepo(newRepo("acme/pantry-web", WEB)));
    assert.equal(f.repo, "acme/pantry-web");
    assert.equal(f.name, "Pantry");
    assert.deepEqual(f.languages, ["TypeScript"]);
    assert.deepEqual(f.frameworks, ["Next.js", "React", "Vitest"]);
    assert.deepEqual(f.design, ["Tailwind CSS", "Radix UI"]);
    assert.deepEqual(f.commands, ["pnpm run lint", "pnpm run typecheck", "pnpm run test"]);
    assert.match(f.notes.architecture.text, /API owns the database/);
    assert.equal(f.notes.architecture.from, "README.md § Architecture");
    assert.match(f.notes.design.text, /Calm, dense screens/);
    assert.deepEqual(f.agentFiles, [{ path: "CLAUDE.md", chars: WEB["CLAUDE.md"].length }]);
  });

  test("product notes come from an About or Overview heading, not one that merely starts like it", () => {
    const facts = (readme) => repoFacts({ repo: "acme/x", files: [{ path: "README.md", text: readme }], present: [] });
    const loose = facts("# X\n\nX does a thing.\n\n## Overviews\n\nDashboards of every kind.\n\n## Productivity tips\n\nUse the keyboard.\n\n## Aboutness\n\nPhilosophy.\n");
    assert.equal(loose.notes.product, undefined);
    for (const heading of ["Overview", "About this project", "Why", "Features", "Product"]) {
      const f = facts(`# X\n\nX does a thing.\n\n## ${heading}\n\nWho it is for.\n`);
      assert.equal(f.notes.product && f.notes.product.from, `README.md § ${heading}`, heading);
    }
  });

  test("the report lists agent files sorted by repo, whatever order the repos ran in", () => {
    const one = (repo, path) => repoFacts({ repo, files: [{ path, text: "## Rules\n\n- Always lint.\n", agent: true }], present: [] });
    const facts = [one("acme/web", "CLAUDE.md"), one("acme/api", "AGENTS.md")];
    const plan = planInit({ pack: buildPack({ facts, templates: TEMPLATES, date: DATE }), harness: null });
    const line = (fs) => renderInitReport(plan, fs).split("\n").find((l) => l.startsWith("Found "));
    assert.equal(line(facts), "Found `AGENTS.md` in acme/api, `CLAUDE.md` in acme/web. Run `/logbook:harness import` to bring its rules into the harness too.");
    assert.equal(line([...facts].reverse()), line(facts));
  });

  test("a CLAUDE.md that links to AGENTS.md is read once", () => {
    const dir = newRepo("acme/linked", { "AGENTS.md": "## Rules\n\n- Always lint.\n" });
    symlinkSync("AGENTS.md", join(dir, "CLAUDE.md"));
    const scan = scanRepo(dir);
    assert.deepEqual(scan.files.filter((f) => f.agent).map((f) => f.path), ["AGENTS.md"]);
    assert.deepEqual(scan.aliases, [{ path: "CLAUDE.md", of: "AGENTS.md" }]);
  });
});

describe("buildPack", () => {
  const pack = (scans, linked = []) => buildPack({ facts: scans.map(repoFacts), linked, templates: TEMPLATES, date: DATE });

  test("creates the three docs, rules for every default stage, the core rule and skill stubs", () => {
    const p = pack([scanRepo(newRepo("acme/pantry-web", WEB))]);
    const titles = p.map((e) => e.title);
    for (const doc of ["product.md", "architecture.md", "design.md"])
      assert.equal(p.find((e) => e.title === doc).kind, "doc");
    for (const { key } of DEFAULT_STAGES) {
      assert.ok(p.some((e) => e.kind === "rule" && e.stages.includes(key)), `a rule for ${key}`);
      assert.ok(p.some((e) => e.kind === "skill" && e.stages.includes(key)), `a skill stub for ${key}`);
    }
    assert.equal(p.filter((e) => e.core).length, 1);
    assert.equal(new Set(titles).size, titles.length);
    assert.ok(p.length <= 20, `lean: ${p.length} entries`);
    assert.match(p.find((e) => e.title === "Design / UX playbook").body, /every design session/);
  });

  test("fills from the repo, and marks every unfilled part as a blank with a prompt", () => {
    const p = pack([scanRepo(newRepo("acme/pantry-web", WEB))]);
    const body = (t) => p.find((e) => e.title === t).body;
    assert.match(body("product.md"), /\*\*Pantry\*\*: Pantry tracks what is in a shared kitchen/);
    assert.match(body("architecture.md"), /`pnpm run lint`, `pnpm run typecheck`, `pnpm run test`/);
    assert.match(body("architecture.md"), /The web app talks to the API[\s\S]*_From README\.md § Architecture\._/);
    assert.match(body("design.md"), /Tailwind CSS, Radix UI/);
    assert.match(body("Run the checks before pushing"), /`pnpm run test`/);
    // What the repo can't say stays a blank.
    assert.ok(findBlanks(body("product.md")).includes("Who uses it, and what job do they need it to do?"));
  });

  test("an empty repo: every field is a blank with a prompt, and nothing is filler", () => {
    const p = pack([scanRepo(newRepo("acme/empty", {}))]);
    for (const e of p) {
      assert.doesNotMatch(e.body, /\{\{|\}\}/, `${e.title}: no placeholder left`);
      assert.doesNotMatch(e.body, /\b(TODO|TBD|FIXME|lorem|ipsum|XXX)\b/i, `${e.title}: no filler`);
      for (const prompt of e.blanks) assert.match(prompt, /\S.*[?.]$/, `${e.title}: "${prompt}" is a prompt`);
      assert.deepEqual(e.blanks, findBlanks(e.body));
    }
    const product = p.find((e) => e.title === "product.md");
    assert.ok(findBlanks(product.body).includes("What is the product called?"));
    assert.ok(findBlanks(product.body).includes("In one sentence, what does it do, and for whom?"));
    const arch = p.find((e) => e.title === "architecture.md");
    assert.match(arch.body, /`acme\/empty` — \[\[blank: What does acme\/empty do, in one line\?\]\]/);
    assert.ok(findBlanks(arch.body).some((b) => /commands must pass/.test(b)));
  });

  test("the same pack whichever of the board's repos it runs from", () => {
    const web = scanRepo(newRepo("acme/pantry-web", WEB));
    const api = scanRepo(newRepo("acme/pantry-api", API));
    assert.deepEqual(pack([web, api]), pack([api, web]));
    const arch = pack([web, api]).find((e) => e.title === "architecture.md").body;
    assert.match(arch, /- `acme\/pantry-api`: `ruff check \.`, `pytest`\n- `acme\/pantry-web`: `pnpm run lint`/);
    assert.match(arch, /`acme\/pantry-api` — The HTTP API and jobs behind Pantry\. \(Python, FastAPI, SQLAlchemy\)/);
    // A board spanning repos has no single name: that stays a blank.
    assert.ok(findBlanks(pack([web, api]).find((e) => e.title === "product.md").body).includes("What is the product called?"));
  });

  test("a linked repo whose checkout wasn't read is named with a blank", () => {
    const web = scanRepo(newRepo("acme/pantry-web", WEB));
    const arch = pack([web], ["acme/pantry-ios"]).find((e) => e.title === "architecture.md").body;
    assert.match(arch, /`acme\/pantry-ios` — \[\[blank: What does acme\/pantry-ios do, in one line\? Its checkout was not read\.\]\]/);
  });

  test("every entry is one the server accepts, and the core stays in budget", () => {
    const p = pack([scanRepo(newRepo("acme/pantry-web", WEB))]);
    for (const e of p) {
      assert.equal(entryProblem(e), null, e.title);
      for (const k of e.stages) assert.ok(DEFAULT_STAGE_KEYS.includes(k));
    }
    assert.ok(p.filter((e) => e.core).reduce((n, e) => n + e.body.length, 0) < CORE_MAX);
  });
});

describe("planInit", () => {
  const p = buildPack({ facts: [], linked: ["acme/x"], templates: TEMPLATES, date: DATE });
  const entry = (n, title, extra = {}) => ({ number: n, kind: "rule", title, stages: ["build"], core: false, status: "active", chars: 10, ...extra });

  test("a board with no harness gets the whole pack", () => {
    for (const harness of [null, { stages: [], entries: [] }]) {
      const plan = planInit({ pack: p, harness });
      assert.equal(plan.decision, "write");
      assert.equal(plan.creates.length, p.length);
    }
  });

  test("a core near its cap: the starter core rule goes to every stage instead", () => {
    const full = { entries: [entry(1, "Big", { core: true, stages: [], chars: CORE_MAX - 50 })] };
    const plan = planInit({ pack: p, harness: full, confirmed: true });
    const rule = plan.creates.find((e) => e.title === "Decide against the guiding docs");
    assert.equal(rule.core, false);
    assert.deepEqual(rule.stages, DEFAULT_STAGE_KEYS);
    assert.equal(entryProblem(rule), null);
    assert.equal(plan.core.added, 0);
    assert.deepEqual(plan.core.moved_to_stages, ["Decide against the guiding docs"]);
    assert.match(renderInitReport(plan, []), /filed under every stage instead of the core/);
    // Counted as the server renders core.md: header plus the rule's block.
    const board = { name: "Pantry", slug: "pantry" };
    const empty = planInit({ pack: p, harness: { entries: [] }, board });
    assert.equal(empty.core.used, coreHeader(board).length);
    const block = renderEntry({ kind: "rule", number: 999999, version: 1, tier: "judgement", title: rule.title, body: rule.body });
    assert.equal(empty.core.added, block.length + 1);
    // With room, it stays in the core.
    assert.equal(planInit({ pack: p, harness: null }).creates.find((e) => e.title === "Decide against the guiding docs").core, true);
  });

  test("only retired entries is still no harness", () => {
    const plan = planInit({ pack: p, harness: { entries: [entry(1, "Old", { status: "retired" })] } });
    assert.equal(plan.decision, "write");
  });

  test("a board that already has a harness is asked first, and nothing is written", () => {
    const harness = { entries: [entry(1, "Run the checks before pushing"), entry(2, "Something else")] };
    const plan = planInit({ pack: p, harness });
    assert.equal(plan.decision, "ask");
    assert.deepEqual(plan.creates, []);
    assert.equal(plan.existing, 2);
    assert.deepEqual(plan.skipped, ["Run the checks before pushing"]);
    assert.equal(plan.proposed.length, p.length - 1);
    assert.match(renderInitReport(plan, []), /Nothing has been written/);

    const yes = planInit({ pack: p, harness, confirmed: true });
    assert.equal(yes.decision, "write");
    assert.equal(yes.creates.length, p.length - 1);
    assert.ok(!yes.creates.some((e) => e.title === "Run the checks before pushing"));
  });
});

// The get_harness answer of a board that never used its harness.
function emptyHarness() {
  const file = join(scratch, "empty-harness.json");
  writeFileSync(file, JSON.stringify({ stages: [], entries: [] }));
  return file;
}

describe("harness-scan init", () => {
  const run = (args, cwd = scratch) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: GIT_ENV });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };

  test("the same pack from either repo, and the repo is left untouched", () => {
    const web = newRepo("acme/pantry-web", WEB);
    const api = newRepo("acme/pantry-api", API);
    const a = run(["init", web, "--with", api, "--harness", emptyHarness(), "--date", DATE, "--json"]);
    const b = run(["init", "--with", web, "--harness", emptyHarness(), "--date", DATE, "--json"], api);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    const pa = JSON.parse(a.stdout);
    const pb = JSON.parse(b.stdout);
    assert.deepEqual(pa.creates, pb.creates);
    assert.deepEqual(pa.repos, ["acme/pantry-api", "acme/pantry-web"]);
    for (const dir of [web, api]) assert.equal(git(dir, "status", "--porcelain", "--untracked-files=all"), "");
  });

  test("an existing harness: asks, and lists nothing to create", () => {
    const web = newRepo("acme/pantry-web", WEB);
    const harnessFile = join(scratch, "existing.json");
    writeFileSync(harnessFile, JSON.stringify({ stages: [], entries: [{ number: 1, kind: "doc", title: "product.md", stages: ["plan"], core: false, status: "active", chars: 5 }] }));
    const r = run(["init", web, "--harness", harnessFile, "--date", DATE, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.equal(plan.decision, "ask");
    assert.deepEqual(plan.creates, []);
    assert.deepEqual(plan.skipped, ["product.md"]);

    const yes = JSON.parse(run(["init", web, "--harness", harnessFile, "--confirmed", "--date", DATE, "--json"]).stdout);
    assert.equal(yes.decision, "write");
    assert.ok(!yes.creates.some((e) => e.title === "product.md"));
  });

  test("the markdown report lists the entries and points at import", () => {
    const web = newRepo("acme/pantry-web", WEB);
    const r = run(["init", web, "--harness", emptyHarness(), "--date", DATE]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /This board has no harness yet\./);
    assert.match(r.stdout, /\| product\.md \| doc \| plan, design \|/);
    assert.match(r.stdout, /Run `\/logbook:harness import`/);
  });

  test("refuses to run without the board's harness, so it can never skip asking", () => {
    const web = newRepo("acme/pantry-web", WEB);
    const r = run(["init", web, "--date", DATE, "--json"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /init needs --harness <file>: save get_harness's answer first/);
    assert.equal(r.stdout, "");
  });

  test("bad arguments cannot run", () => {
    assert.equal(run(["init", join(scratch, "no-such-dir"), "--harness", emptyHarness()]).code, 3);
    assert.equal(run(["init", "--date", "06/12/2026"]).code, 3);
    assert.equal(run(["init", "--bogus"]).code, 3);
  });
});
