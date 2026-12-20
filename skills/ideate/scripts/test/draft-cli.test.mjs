// The draft command lines: check, save (atomic), path, list. Real files in a
// temp directory; HOME is pointed there so nothing touches the real one.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readyDraft, openingDraft, liveSource, auditDraft } from "./fixtures.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, "..", "draft-check.mjs");
const DRAFT = join(HERE, "..", "draft.mjs");

let scratch;
let home;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "ideate-draft-test-"));
  home = join(scratch, "home");
  mkdirSync(home);
});
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(script, args, { input, env = {}, cwd = scratch } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const text = (v) => JSON.stringify(v, null, 2) + "\n";
// Where drafts live: <HOME>/.logbook/ideate/<repo>/<slug>/draft.json.
const draftAt = (repoName, slug = "pdf-invoices") => join(home, ".logbook", "ideate", repoName, slug, "draft.json");

function repo(name, remote) {
  const dir = join(scratch, name);
  mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (remote) execFileSync("git", ["remote", "add", "origin", remote], { cwd: dir });
  return dir;
}

describe("draft-check", () => {
  test("a valid draft exits 0; an invalid one 1; a missing file 3", () => {
    const ok = join(scratch, "ok.json");
    writeFileSync(ok, text(readyDraft()));
    assert.equal(run(CHECK, [ok]).code, 0);
    const bad = join(scratch, "bad.json");
    writeFileSync(bad, text({ ...readyDraft(), status: "done" }));
    const r = run(CHECK, [bad]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /status/);
    assert.equal(run(CHECK, [join(scratch, "nope.json")]).code, 3);
    assert.equal(run(CHECK, []).code, 3);
  });

  test("--json prints the findings", () => {
    const ok = join(scratch, "ok2.json");
    writeFileSync(ok, text(readyDraft()));
    const r = run(CHECK, [ok, "--json"]);
    assert.deepEqual(JSON.parse(r.stdout), { file: ok, exitCode: 0, errors: [], warnings: [] });
  });
});

describe("draft save", () => {
  test("validates, then writes atomically in the JSON.stringify(value, null, 2) layout", () => {
    const path = draftAt("save");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(readyDraft()) });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(path, "utf8"), text(readyDraft()));
    // no temp file left behind
    assert.deepEqual(readdirSync(dirname(path)), ["draft.json"]);
  });

  test("an invalid draft is refused and the file on disk is unchanged", () => {
    const path = draftAt("save2");
    assert.equal(run(DRAFT, ["save", path], { input: JSON.stringify(readyDraft()) }).code, 0);
    const before = readFileSync(path, "utf8");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify({ ...readyDraft(), depth: "medium" }) });
    assert.equal(r.code, 1);
    assert.match(r.stderr + r.stdout, /depth/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.deepEqual(readdirSync(dirname(path)), ["draft.json"]);
  });

  test("warnings do not stop a save", () => {
    const path = draftAt("save3");
    const d = readyDraft();
    d.plan.logs[0].size = "XL";
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(d) });
    assert.equal(r.code, 0);
    assert.match(r.stderr, /xl-log/);
    assert.ok(existsSync(path));
  });

  test("a slug that is not the name of the folder it is saved in is a warning", () => {
    const path = draftAt("save5", "another-slug");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(readyDraft()) });
    assert.equal(r.code, 0);
    assert.match(r.stderr, /slug-not-folder/);
    const ok = draftAt("save5");
    assert.equal(run(DRAFT, ["save", ok], { input: JSON.stringify(readyDraft()) }).stderr, "");
  });

  test("the first-second draft saves under a Lab folder name, with no warnings", () => {
    const path = draftAt("lab", "session-20261129-143210");
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(openingDraft()) });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(readFileSync(path, "utf8"), text(openingDraft()));
  });

  test("save refuses any path but <drafts root>/<repo>/<slug>/draft.json, and writes nothing", () => {
    const dir = repo("save-refusals");
    const input = JSON.stringify(readyDraft());
    const refused = [
      [join(scratch, "x", "Not A Slug", "evil.txt"), join(scratch, "x")], // the reviewer's case
      ["Not A Slug/evil.txt", join(dir, "Not A Slug")], // relative: would land in the repo
      ["pdf-invoices/draft.json", join(dir, "pdf-invoices")],
      [join(".logbook", "ideate", "r", "pdf-invoices", "draft.json"), join(dir, ".logbook")],
      [join(dir, "pdf-invoices", "draft.json"), join(dir, "pdf-invoices")], // inside a repo, absolute
      [join(scratch, "lab", "pdf-invoices", "draft.json"), join(scratch, "lab", "pdf-invoices")], // outside the root
      [`${home}/.logbook/ideate/r/../../../escaped/pdf-invoices/draft.json`, join(home, "escaped")],
      [draftAt("r", "Not A Slug").replace("draft.json", "evil.txt"), dirname(draftAt("r", "Not A Slug"))],
      [draftAt("r").replace("draft.json", "evil.txt"), draftAt("r").replace("draft.json", "evil.txt")],
      [join(home, ".logbook", "ideate", "pdf-invoices", "draft.json"), join(home, ".logbook", "ideate", "pdf-invoices")], // no repo folder
      [join(home, ".logbook", "ideate", "r", "sub", "pdf-invoices", "draft.json"), join(home, ".logbook", "ideate", "r", "sub")],
      [draftAt(".."), join(home, ".logbook", "pdf-invoices")],
    ];
    for (const [path, mustNotExist] of refused) {
      const r = run(DRAFT, ["save", path], { input, cwd: dir });
      assert.equal(r.code, 3, `${path}: ${r.stderr}`);
      assert.match(r.stderr, /draft path|repo name/, path);
      assert.ok(!existsSync(mustNotExist), `${mustNotExist} was created for ${path}`);
    }
    // a dot-prefixed repo folder is a folder like any other
    const dotted = draftAt(".work");
    assert.equal(run(DRAFT, ["save", dotted], { input, cwd: dir }).code, 0);
    assert.ok(existsSync(dotted));
  });

  test("a replacement called off on resume saves as keep once the confirmation is removed", () => {
    const path = draftAt("resume-keep");
    const d = { ...readyDraft(), source: "LOG-46", source_seen: liveSource() };
    d.plan.source = "close";
    d.plan.replace_confirmed = true;
    d.filed = { epic: "LOG-50", logs: [{ key: d.plan.logs[0].key, ref: "LOG-51" }] };
    assert.equal(run(DRAFT, ["save", path], { input: JSON.stringify(d) }).code, 0);
    // "No, keep LOG-46" with the confirmation left behind: refused, file unchanged
    const before = readFileSync(path, "utf8");
    d.plan.source = "keep";
    const r = run(DRAFT, ["save", path], { input: JSON.stringify(d) });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /replace_confirmed/);
    assert.equal(readFileSync(path, "utf8"), before);
    // as the skill says: remove it, and the save goes through
    delete d.plan.replace_confirmed;
    assert.equal(run(DRAFT, ["save", path], { input: JSON.stringify(d) }).code, 0);
  });

  test("save checks the path before it reads stdin", () => {
    // Not JSON on stdin and a bad path: a refusal of the path (exit 3) shows the
    // path was checked first; reading stdin first would fail on the JSON (exit 1).
    const r = run(DRAFT, ["save", join(scratch, "x", "Not A Slug", "evil.txt")], { input: "{ nope" });
    assert.equal(r.code, 3, r.stderr);
    assert.match(r.stderr, /draft path/);
    assert.doesNotMatch(r.stderr, /not JSON/);
  });

  test("not JSON on stdin: exit 1, nothing written", () => {
    const path = draftAt("save4");
    assert.equal(run(DRAFT, ["save", path], { input: "{ nope" }).code, 1);
    assert.ok(!existsSync(path));
  });
});

describe("draft path and list", () => {
  test("path: under ~/.logbook/ideate/<repo name>/<slug>/, the repo name from the remote", () => {
    const dir = repo("checkout-with-odd-name", "https://github.com/acme/pantry.git");
    const r = run(DRAFT, ["path", "pdf-invoices"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), join(home, ".logbook", "ideate", "pantry", "pdf-invoices", "draft.json"));
  });

  test("path: the directory name when there is no remote", () => {
    const dir = repo("no-remote");
    assert.equal(run(DRAFT, ["path", "x"], { cwd: dir }).stdout.trim(), join(home, ".logbook", "ideate", "no-remote", "x", "draft.json"));
  });

  test("path: a dot-prefixed checkout with no remote uses its name as it is", () => {
    const dir = repo(".work");
    const r = run(DRAFT, ["path", "x"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), join(home, ".logbook", "ideate", ".work", "x", "draft.json"));
    // and the path it gives is one save takes
    assert.equal(run(DRAFT, ["save", r.stdout.trim()], { input: JSON.stringify(readyDraft()), cwd: dir }).code, 0);
  });

  test("path --draft: a viewer's path is used as given and its folder is the slug; --json says so", () => {
    const dir = repo("viewer");
    const given = draftAt("viewer", "node-documents");
    const r = run(DRAFT, ["path", "--draft", given, "--json"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { path: given, slug: "node-documents", given: true });
    assert.equal(run(DRAFT, ["path", `--draft=${given}`], { cwd: dir }).stdout.trim(), given);
    // no git needed: a viewer may ask before anything else
    assert.equal(run(DRAFT, ["path", "--draft", given]).stdout.trim(), given);
  });

  test("path: LOGBOOK_DRAFT works like --draft, and --draft wins over it", () => {
    const dir = repo("env-viewer");
    const fromEnv = draftAt("env-viewer", "from-env");
    const fromFlag = draftAt("env-viewer", "from-flag");
    const env = { LOGBOOK_DRAFT: fromEnv };
    assert.deepEqual(JSON.parse(run(DRAFT, ["path", "--json"], { cwd: dir, env }).stdout), { path: fromEnv, slug: "from-env", given: true });
    assert.equal(run(DRAFT, ["path", "from-env"], { cwd: dir, env }).stdout.trim(), fromEnv);
    assert.equal(run(DRAFT, ["path", "--draft", fromFlag], { cwd: dir, env }).stdout.trim(), fromFlag);
    // a slug that is not the folder's name is refused
    assert.equal(run(DRAFT, ["path", "other"], { cwd: dir, env }).code, 3);
  });

  test("path --draft refuses a relative path, a path outside the drafts root, a folder that is not a slug, or no path at all", () => {
    const dir = repo("viewer-bad");
    assert.equal(run(DRAFT, ["path", "--draft", "lab/x/draft.json"], { cwd: dir }).code, 3);
    assert.equal(run(DRAFT, ["path", "--draft", join(scratch, "lab", "x", "draft.json")], { cwd: dir }).code, 3);
    assert.equal(run(DRAFT, ["path", "--draft", draftAt("viewer-bad", "Lab Folder")], { cwd: dir }).code, 3);
    assert.equal(run(DRAFT, ["path"], { cwd: dir, env: { LOGBOOK_DRAFT: join(scratch, "lab", "x", "draft.json") } }).code, 3);
    assert.equal(run(DRAFT, ["path", "--draft"], { cwd: dir }).code, 3);
    assert.equal(run(DRAFT, ["path"], { cwd: dir }).code, 3);
  });

  test("path refuses a slug that is not kebab-case", () => {
    const dir = repo("slug-check");
    assert.equal(run(DRAFT, ["path", "../x"], { cwd: dir }).code, 3);
  });

  test("list: this repo's saved drafts, newest first", () => {
    const dir = repo("lister", "git@github.com:acme/lister.git");
    const base = join(home, ".logbook", "ideate", "lister");
    for (const [slug, status, at] of [["one", "asking", "2026-11-01T00:00:00.000Z"], ["two", "filed", "2026-11-02T00:00:00.000Z"]]) {
      mkdirSync(join(base, slug), { recursive: true });
      const d = { ...readyDraft(), slug, status, updated_at: at, filed: status === "filed" ? { epic: "LOG-1", logs: readyDraft().plan.logs.map((l, i) => ({ key: l.key, ref: `LOG-${i + 2}` })) } : null };
      writeFileSync(join(base, slug, "draft.json"), text(d));
    }
    const r = run(DRAFT, ["list", "--json"], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).map((x) => `${x.slug} ${x.status}`), ["two filed", "one asking"]);
    const t = run(DRAFT, ["list"], { cwd: dir });
    assert.match(t.stdout, /two\s+filed/);
    mkdirSync(join(base, "session-1"), { recursive: true });
    writeFileSync(join(base, "session-1", "draft.json"), text({ ...openingDraft("session-1"), updated_at: "2026-11-03T00:00:00.000Z" }));
    assert.match(run(DRAFT, ["list"], { cwd: dir }).stdout, /session-1\s+understanding.*\(no title yet\)/);
  });

  test("list with no drafts says so and exits 0", () => {
    const dir = repo("empty-lister");
    const r = run(DRAFT, ["list"], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /no saved drafts/i);
  });
});

describe("draft next: where a resumed session goes on", () => {
  const save = (d, slug) => {
    const path = draftAt("reports-app", slug);
    const r = run(DRAFT, ["save", path], { input: text({ ...d, slug }) });
    assert.equal(r.code, 0, r.stderr);
    return path;
  };

  test("an audit resumed after its finders finished goes to the merge, not back to the start", () => {
    const path = save(auditDraft("finders"), "audit-finders-done");
    const r = run(DRAFT, ["next", path]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^next=merge$/m);
    const j = JSON.parse(run(DRAFT, ["next", path, "--json"]).stdout);
    assert.equal(j.next, "merge");
    assert.equal(j.mode, "security");
    assert.match(j.run, /\/\.logbook\/security\/.*\/runs\//);
  });

  test("with a finder still out, only that lane runs again", () => {
    const path = save(auditDraft("finders", { lanesDone: false }), "audit-finder-out");
    const j = JSON.parse(run(DRAFT, ["next", path, "--json"]).stdout);
    assert.deepEqual([j.next, j.lanes], ["finders", ["session-routes"]]);
    assert.match(run(DRAFT, ["next", path]).stdout, /^lanes=session-routes$/m);
  });

  test("a triage resumed after a closer look names the closer-look runs, for triage --also", () => {
    const d = auditDraft("stored");
    d.status = "asking";
    d.audit.closer_runs = ["20261219T110000Z-logbook-audit-9c1d", "20261219T113000Z-logbook-audit-0e7a"];
    const path = save(d, "audit-closer");
    const out = run(DRAFT, ["next", path]).stdout;
    assert.match(out, /^next=triage$/m);
    assert.match(out, /^closer_runs=20261219T110000Z-logbook-audit-9c1d,20261219T113000Z-logbook-audit-0e7a$/m);
  });

  test("a feature draft follows its status, as before", () => {
    const path = save({ ...readyDraft(), status: "asking" }, "feature-asking");
    assert.match(run(DRAFT, ["next", path]).stdout, /^next=questions$/m);
  });

  test("an invalid draft exits 1; a path outside the drafts root, or none, exits 3", () => {
    const path = draftAt("reports-app", "broken-draft");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text({ ...readyDraft(), slug: "broken-draft", status: "done" }));
    assert.equal(run(DRAFT, ["next", path]).code, 1);
    const outside = join(scratch, "draft.json");
    writeFileSync(outside, text(readyDraft()));
    assert.equal(run(DRAFT, ["next", outside]).code, 3);
    assert.equal(run(DRAFT, ["next"]).code, 3);
    assert.equal(run(DRAFT, ["next", draftAt("reports-app", "never-saved")]).code, 3);
  });
});
