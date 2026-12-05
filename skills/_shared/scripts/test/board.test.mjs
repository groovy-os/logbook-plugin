// board.sh: which board a repo's work goes to. Real git repos in a temp
// directory; the environment is built from scratch so a LOGBOOK_BOARD in the
// shell running the tests never leaks in.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "board.sh");
const LOGBK = "https://www.logbk.dev";

let scratch;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), "logbook-board-test-"));
});
after(() => rmSync(scratch, { recursive: true, force: true }));

let n = 0;
function dir(name) {
  const d = join(scratch, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
}

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdio: "pipe",
    encoding: "utf8",
  });

function repo(name, contents) {
  const d = dir(name);
  git(d, "init", "-q", "-b", "main");
  if (contents !== undefined) writeBoardFile(d, contents);
  return d;
}

function writeBoardFile(root, contents) {
  mkdirSync(join(root, ".logbook"), { recursive: true });
  const text = typeof contents === "string" ? contents : JSON.stringify(contents, null, 2) + "\n";
  writeFileSync(join(root, ".logbook", "logbook.json"), text);
}

// Runs board.sh and parses its key=value lines. `warning` collects into a list.
function run({ cwd, args = [], env = {} } = {}) {
  const r = spawnSync("sh", [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: scratch, ...env },
  });
  const out = { code: r.status, warnings: [], stderr: r.stderr };
  for (const line of r.stdout.split("\n").filter(Boolean)) {
    const i = line.indexOf("=");
    const [k, v] = [line.slice(0, i), line.slice(i + 1)];
    if (k === "warning") out.warnings.push(v);
    else out[k] = v;
  }
  return out;
}

const good = (board = "logbook", server = LOGBK) => ({ version: 1, board, server });

describe("precedence", () => {
  test("outside a git repo, with nothing set: the connection's default", () => {
    const r = run({ cwd: dir("plain") });
    assert.equal(r.code, 0);
    assert.equal(r.board, "");
    assert.equal(r.source, "default");
    assert.equal(r.reason, "not-a-repo");
  });

  test("a repo without the file: the connection's default", () => {
    const r = run({ cwd: repo("nofile") });
    assert.deepEqual([r.board, r.source, r.reason], ["", "default", "no-file"]);
    assert.equal(r.file, undefined);
  });

  test("the file's board, read from the repo root even in a subdirectory", () => {
    const root = repo("withfile", good());
    const sub = join(root, "a", "b");
    mkdirSync(sub, { recursive: true });
    const r = run({ cwd: sub, args: ["--server", `${LOGBK}/api/mcp`] });
    assert.deepEqual([r.board, r.source, r.server_check], ["logbook", "file", "match"]);
    assert.ok(r.file.endsWith(join(".logbook", "logbook.json")));
    assert.equal(r.reason, undefined);
  });

  test("--dir points at the repo instead of the working directory", () => {
    const root = repo("bydir", good("acme"));
    const r = run({ cwd: dir("elsewhere"), args: ["--dir", root] });
    assert.deepEqual([r.board, r.source], ["acme", "file"]);
  });

  test("LOGBOOK_BOARD with no file", () => {
    const r = run({ cwd: repo("envonly"), env: { LOGBOOK_BOARD: "flight" } });
    assert.deepEqual([r.board, r.source, r.reason], ["flight", "env", undefined]);
  });

  test("LOGBOOK_BOARD outranks the file, and says so when they differ", () => {
    const r = run({ cwd: repo("envwins", good("logbook")), env: { LOGBOOK_BOARD: "flight" } });
    assert.deepEqual([r.board, r.source, r.file_board], ["flight", "env", "logbook"]);
    assert.ok(r.warnings.some((w) => w.includes("overrides")), r.warnings.join("; "));
  });

  test("LOGBOOK_BOARD equal to the file's board: no override warning", () => {
    const r = run({ cwd: repo("envsame", good("logbook")), env: { LOGBOOK_BOARD: "logbook" } });
    assert.equal(r.source, "env");
    assert.ok(!r.warnings.some((w) => w.includes("overrides")));
  });

  test("an empty LOGBOOK_BOARD counts as unset", () => {
    const r = run({ cwd: repo("envempty", good("logbook")), env: { LOGBOOK_BOARD: "" } });
    assert.deepEqual([r.board, r.source], ["logbook", "file"]);
  });

  test("a LOGBOOK_BOARD that is not a slug is ignored with a warning; the file applies", () => {
    const r = run({ cwd: repo("envbad", good("logbook")), env: { LOGBOOK_BOARD: "a b; rm -rf" } });
    assert.deepEqual([r.board, r.source], ["logbook", "file"]);
    assert.ok(r.warnings.some((w) => w.includes("LOGBOOK_BOARD")));
  });

  test('"personal" is a board like any other', () => {
    const r = run({ cwd: repo("personal", good("personal")) });
    assert.deepEqual([r.board, r.source], ["personal", "file"]);
  });

  test("a worktree reads its own checkout's file, not the main checkout's", () => {
    const main = repo("wt-main", good("main-board"));
    git(main, "add", ".logbook/logbook.json");
    git(main, "commit", "-q", "-m", "board");
    const wt = join(scratch, `wt-tree-${++n}`);
    git(main, "worktree", "add", "-q", "-b", "other", wt);
    writeBoardFile(wt, good("worktree-board"));
    assert.equal(run({ cwd: wt }).board, "worktree-board");
    assert.equal(run({ cwd: main }).board, "main-board");
  });

  test("bad arguments exit 2", () => {
    assert.equal(run({ cwd: scratch, args: ["--nope"] }).code, 2);
    assert.equal(run({ cwd: scratch, args: ["--server"] }).code, 2);
  });
});

describe("server check", () => {
  test("no --server: the file's board is used, unverified, with a warning", () => {
    const r = run({ cwd: repo("unverified", good()) });
    assert.deepEqual([r.board, r.source, r.server_check], ["logbook", "file", "unverified"]);
    assert.ok(r.warnings.some((w) => w.includes("not checked")));
  });

  test("origins compare without case, path, default port or a leading www.", () => {
    const root = repo("origin", good("logbook", "https://logbk.dev"));
    for (const s of ["HTTPS://WWW.LOGBK.DEV:443/api/mcp", "https://www.logbk.dev/api/mcp/logbook", "www.logbk.dev"]) {
      const r = run({ cwd: root, args: ["--server", s] });
      assert.equal(r.server_check, "match", s);
      assert.equal(r.source, "file", s);
    }
  });

  test("a different server: the file's board is not used, and the reason is given", () => {
    const r = run({ cwd: repo("mismatch", good()), args: ["--server", "http://localhost:3000/api/mcp"] });
    assert.deepEqual([r.board, r.source, r.reason, r.server_check], ["", "default", "server-mismatch", "mismatch"]);
    assert.equal(r.file_board, "logbook");
    assert.equal(r.file_server, LOGBK);
  });

  test("a different port is a different server", () => {
    const r = run({ cwd: repo("port", good("logbook", "http://localhost:3000")), args: ["--server", "http://localhost:3001"] });
    assert.equal(r.reason, "server-mismatch");
  });

  test("LOGBOOK_BOARD still applies when the file's server does not match", () => {
    const r = run({
      cwd: repo("envmismatch", good()),
      args: ["--server", "http://localhost:3000"],
      env: { LOGBOOK_BOARD: "flight" },
    });
    assert.deepEqual([r.board, r.source, r.server_check], ["flight", "env", "mismatch"]);
  });

  test("a file with no server: used, unverified", () => {
    const r = run({ cwd: repo("noserver", { version: 1, board: "logbook" }), args: ["--server", LOGBK] });
    assert.deepEqual([r.board, r.source, r.server_check], ["logbook", "file", "unverified"]);
  });
});

// Each reader on its own, where the machine has it (plutil is macOS only).
const has = (tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;
for (const tool of ["jq", "plutil", "python3"]) {
  describe(`reading the file with ${tool}`, { skip: has(tool) ? false : `${tool} not installed` }, () => {
    const env = { LOGBOOK_JSON_TOOL: tool };
    const cases = [
      ["a good file", good("logbook"), { board: "logbook", source: "file", server_check: "match" }],
      ["not JSON", "{bad", { source: "default", reason: "invalid-file" }],
      ["not an object", "[1]", { source: "default", reason: "invalid-file" }],
      ["version 2", { ...good(), version: 2 }, { source: "default", reason: "unsupported-version" }],
      ["version as a string", { ...good(), version: "1" }, { source: "default", reason: "unsupported-version" }],
      ["no version", { board: "logbook", server: LOGBK }, { source: "default", reason: "unsupported-version" }],
      ["no board", { version: 1, server: LOGBK }, { source: "default", reason: "no-board" }],
      ["a numeric board", { ...good(), board: 5 }, { source: "default", reason: "no-board" }],
      ["a board that is not a slug", good("../x y"), { source: "default", reason: "bad-board" }],
      ["a server elsewhere", good("logbook", "https://example.com"), { source: "default", reason: "server-mismatch" }],
    ];
    for (const [name, contents, want] of cases) {
      test(name, () => {
        const r = run({ cwd: repo(`${tool}-case`, contents), args: ["--server", LOGBK], env });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
        if (want.source === "default") assert.equal(r.board, "");
      });
    }
  });
}

test("no JSON reader at all: says so instead of guessing", () => {
  const r = run({ cwd: repo("notool", good()), env: { LOGBOOK_JSON_TOOL: "none" } });
  assert.deepEqual([r.board, r.source, r.reason], ["", "default", "no-json-tool"]);
});
