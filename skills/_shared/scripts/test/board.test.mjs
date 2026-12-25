// board.sh: which board a repo's work goes to. Real git repos in a temp
// directory; the environment is built from scratch so a LOGBOOK_BOARD in the
// shell running the tests never leaks in.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, chmodSync, symlinkSync } from "node:fs";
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
  const text =
    typeof contents === "string"
      ? contents
      : (JSON.stringify(contents, null, 2) + "\n").replace('"VERSION_1_0"', "1.0").replace('"VERSION_1E0"', "1e0");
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
    for (const s of ["HTTPS://WWW.LOGBK.DEV:443/api/mcp", "https://www.logbk.dev/api/mcp/logbook", "https://logbk.dev:00443"]) {
      const r = run({ cwd: root, args: ["--server", s] });
      assert.equal(r.server_check, "match", s);
      assert.equal(r.source, "file", s);
    }
  });

  test("a different server: the file's board is not used, and the reason is given", () => {
    const r = run({ cwd: repo("mismatch", good()), args: ["--server", "http://localhost:3000/api/mcp"] });
    assert.deepEqual([r.board, r.source, r.reason, r.server_check], ["", "default", "server-mismatch", "mismatch"]);
    assert.equal(r.file_board, "logbook");
    assert.equal(r.file_server, "https://logbk.dev");
    assert.equal(r.connected_server, "http://localhost:3000");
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

  test("a file with no server is not used", () => {
    for (const args of [["--server", LOGBK], []]) {
      const r = run({ cwd: repo("noserver", { version: 1, board: "logbook" }), args });
      assert.deepEqual([r.board, r.source, r.reason], ["", "default", "no-server"]);
    }
  });

  test("effective ports: 443 and 80 when omitted, leading zeros ignored", () => {
    const cases = [
      ["http://localhost", "http://localhost:80/api/mcp", "match"],
      ["https://logbk.dev", "https://www.logbk.dev:0443", "match"],
      ["https://logbk.dev", "https://logbk.dev:80", "mismatch"],
      ["https://logbk.dev", "http://logbk.dev", "mismatch"],
    ];
    for (const [file, conn, want] of cases) {
      const r = run({ cwd: repo("ports", good("logbook", file)), args: ["--server", conn] });
      assert.equal(r.server_check, want, `${file} vs ${conn}`);
    }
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
      ["version 1.0", { ...good(), version: "VERSION_1_0" }, { source: "default", reason: "unsupported-version" }],
      ["version 1e0", { ...good(), version: "VERSION_1E0" }, { source: "default", reason: "unsupported-version" }],
      ["version true", { ...good(), version: true }, { source: "default", reason: "unsupported-version" }],
      ["an uppercase board", good("Personal-2"), { board: "personal-2", source: "file" }],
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

// Parity with Flight Deck's reader (LogbookRepoFile.parse): the same file
// gives the same answer whichever reader runs.
describe("structure edges, every reader", () => {
  const S = `"board": "logbook", "server": "${LOGBK}"`;
  const cases = [
    ["a duplicate version key", `{"version": 2, "version": 1, ${S}}`, { reason: "invalid-file" }],
    ["a duplicate, escaped", `{"version": 1, "vers\\u0069on": 1, ${S}}`, { reason: "invalid-file" }],
    ["a trailing comma at the top", `{"version": 1, ${S},}`, { reason: "invalid-file" }],
    ["a trailing comma inside", `{"version": 1, ${S}, "m": [1, 2, ]}`, { reason: "invalid-file" }],
    ["1e0 with a nested version 1", `{"version": 1e0, "m": {"version": 1}, ${S}}`, { reason: "unsupported-version" }],
    ["an escaped 1e0 with a nested version 1", `{"vers\\u0069on": 1e0, "m": {"version": 1}, ${S}}`, { reason: "unsupported-version" }],
    ["a nested version only", `{"m": {"version": 1}, ${S}}`, { reason: "unsupported-version" }],
    ["an escaped version key, value 1", `{"vers\\u0069on": 1, ${S}}`, { board: "logbook", source: "file" }],
    ["strings holding braces, commas and quotes", `{"version": 1, "note": "a,} \\" {\\"version\\": 2,]", ${S}}`, { board: "logbook", source: "file" }],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, text, want] of cases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: repo("edge", text + "\n"), args: ["--server", LOGBK], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }
});

// Contract amendment 3 (the #68 round-2 comparison of the two readers): each
// probe is a whole file and what both readers must make of it.
describe("amendment 3 probes, every reader", () => {
  const V = `"version": 1`;
  const B = `"board": "logbook"`;
  const S = `"server": "${LOGBK}"`;
  const IP6 = "http://[::1]:3000";
  const ok = { source: "file", board: "logbook" };
  const file = (server, board = "logbook") => JSON.stringify({ version: 1, board, server });
  const cases = [
    // keys: decoded, top level only, at most one of each
    ["a nested version 2 beside a top version 1", `{"meta": {"version": 2}, ${V}, ${B}, ${S}}`, ok],
    ["nested board and server keys", `{${V}, "m": {"board": "x", "server": "ftp://x"}, ${B}, ${S}}`, ok],
    ["an escaped top-level version key", `{"\\u0076ersion": 1, ${B}, ${S}}`, ok],
    ["escaped board and server keys", `{${V}, "bo\\u0061rd": "logbook", "s\\u0065rver": "${LOGBK}"}`, ok],
    ["a duplicate board key", `{${V}, ${B}, "board": "other", ${S}}`, { reason: "invalid-file" }],
    ["a duplicate server key", `{${V}, ${B}, ${S}, "server": "${LOGBK}"}`, { reason: "invalid-file" }],
    ["a duplicate board key, escaped", `{${V}, ${B}, "bo\\u0061rd": "logbook", ${S}}`, { reason: "invalid-file" }],
    // board: ASCII, never trimmed
    ["a board with a leading space", file(LOGBK, " logbook"), { reason: "bad-board" }],
    ["a board with a trailing space", file(LOGBK, "logbook "), { reason: "bad-board" }],
    ["a board with a trailing newline", file(LOGBK, "logbook\n"), { reason: "bad-board" }],
    ["a board with a newline inside", file(LOGBK, "log\nbook"), { reason: "bad-board" }],
    ["a board with a Kelvin sign", file(LOGBK, "Kelvin"), { reason: "bad-board" }],
    ["an uppercase ASCII board", file(LOGBK, "LogBook"), ok],
    // server host: DNS name or bracketed IPv6; port; path ignored
    ["a bracketed IPv6 server", file(IP6), ok, IP6],
    ["a bracketed IPv6 server with a path", file(IP6 + "/mcp"), ok, IP6 + "/"],
    ["an IPv6 server, another port", file(IP6), { reason: "server-mismatch" }, "http://[::1]:3001"],
    ["a port with leading zeros", file("https://www.logbk.dev:0443/mcp"), ok],
    ["a path with , = !", file(LOGBK + "/a,b=c!"), ok],
    ["a path with a space (amendment 4: printable ASCII)", file(LOGBK + "/a b"), { reason: "bad-server" }],
    ["a path with non-ASCII (amendment 4: printable ASCII)", file(LOGBK + "/\u00e9"), { reason: "bad-server" }],
    ["a host with _", file("https://log_bk.dev"), { reason: "bad-server" }],
    ["a percent-encoded host", file("https://log%62k.dev"), { reason: "bad-server" }],
    ["an empty port", file("https://www.logbk.dev:/mcp"), { reason: "bad-server" }],
    ["an IPv6 server with an empty port", file("http://[::1]:"), { reason: "bad-server" }],
    ["empty brackets", file("http://[]:3000"), { reason: "bad-server" }],
    ["an IPv6 zone", file("http://[fe80::1%25en0]:3000"), { reason: "bad-server" }],
    ["text after the brackets", file("http://[::1]x:3000"), { reason: "bad-server" }],
    ["a query", file(LOGBK + "/mcp?x=1"), { reason: "bad-server" }],
    ["a fragment", file(LOGBK + "/mcp#x"), { reason: "bad-server" }],
    ["a control character in the path", file(LOGBK + "/a\u0007b"), { reason: "bad-server" }],
    ["a newline in the path", file(LOGBK + "/a\nb"), { reason: "bad-server" }],
    ["a URL over 2048 characters", file(LOGBK + "/" + "a".repeat(2048)), { reason: "bad-server" }],
    ["a user part", file("https://me@www.logbk.dev"), { reason: "bad-server" }],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, text, want, connected = LOGBK] of cases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: repo("a3", text + "\n"), args: ["--server", connected], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }

  test("LOGBOOK_BOARD is never trimmed and must be ASCII", () => {
    for (const bad of [" acme", "acme ", "acme\n", "Kcme", "ac me"]) {
      const r = run({ cwd: dir("a3env"), env: { LOGBOOK_BOARD: bad } });
      assert.notEqual(r.source, "env", JSON.stringify(bad));
      assert.equal(r.board, "", JSON.stringify(bad));
      assert.ok(r.warnings.some((w) => w.includes("LOGBOOK_BOARD")), JSON.stringify(bad));
    }
    const r = run({ cwd: dir("a3env"), env: { LOGBOOK_BOARD: "ACME" } });
    assert.equal(r.source, "env");
    assert.equal(r.board, "acme");
  });

  test("a connected IPv6 server reads the same as the file's", () => {
    const r = run({ cwd: repo("a3c", file(IP6) + "\n"), args: ["--server", "HTTP://[::1]:3000/mcp"] });
    assert.equal(r.connected_server, IP6);
    assert.equal(r.server_check, "match");
  });
});

// Contract amendment 4 (the plugin #6 review), and the NUL capture defect.
describe("amendment 4 probes, every reader", () => {
  const ok = { source: "file", board: "logbook" };
  const file = (server, board = "logbook") => JSON.stringify({ version: 1, board, server });
  const body = file(LOGBK);
  const pad = (total) => body + " ".repeat(total - body.length - 1) + "\n";
  const cases = [
    // a decoded NUL is kept (as a control character) and refused, never dropped
    ["a NUL at the end of the board", file(LOGBK, "logbook\u0000"), { reason: "bad-board" }],
    ["a NUL inside the board", file(LOGBK, "log\u0000book"), { reason: "bad-board" }],
    ["a NUL at the end of the server", file(LOGBK + "\u0000"), { reason: "bad-server" }],
    ["a NUL inside the server", file(LOGBK + "/a\u0000b"), { reason: "bad-server" }],
    // an escaped NUL nobody reads changes nothing, with every reader (plutil
    // on newer macOS refuses a file for one: board.sh rewrites it first)
    ["an escaped NUL in an unrelated string", JSON.stringify({ version: 1, board: "logbook", server: LOGBK, note: "a\u0000b" }), ok],
    ["an escaped NUL in an unrelated key", JSON.stringify({ version: 1, board: "logbook", server: LOGBK, "a\u0000b": 1 }), ok],
    ["an escaped NUL in a nested string", JSON.stringify({ version: 1, board: "logbook", server: LOGBK, more: { list: ["\u0000"] } }), ok],
    // an escaped backslash before u0000 is text, not a NUL: left as written
    ["the text \\u0000 in an unrelated string, beside an escaped NUL", JSON.stringify({ version: 1, board: "logbook", server: LOGBK, note: "a\\u0000b\u0000" }), ok],
    ["the text \\u0000 in the board, beside an escaped NUL elsewhere", JSON.stringify({ version: 1, board: "log\\u0000", server: LOGBK, note: "\u0000" }), { reason: "bad-board" }],
    ["an escaped NUL in the version's key", JSON.stringify({ "versio\u0000n": 1, board: "logbook", server: LOGBK }), { reason: "unsupported-version" }],
    // the server is printable ASCII, 0x21-0x7e
    ["a C1 control in the server", file(LOGBK + "/a\u0085b"), { reason: "bad-server" }],
    ["a right-to-left override in the server", file(LOGBK + "/a‮b"), { reason: "bad-server" }],
    ["a tab in the server", file(LOGBK + "/a\tb"), { reason: "bad-server" }],
    ["DEL in the server", file(LOGBK + "/a\u007Fb"), { reason: "bad-server" }],
    ["a server of exactly 2048 bytes", file(LOGBK + "/" + "a".repeat(2047 - LOGBK.length)), ok],
    ["a server of 2049 bytes", file(LOGBK + "/" + "a".repeat(2048 - LOGBK.length)), { reason: "bad-server" }],
    // exactly one object
    ["two objects", body + body, { reason: "invalid-file" }],
    ["two objects on two lines", body + "\n" + body, { reason: "invalid-file" }],
    ["text after the object", body + " x", { reason: "invalid-file" }],
    ["an empty object, then another", "{} {}", { reason: "invalid-file" }],
    ["whitespace after the object", body + "\n\n \t \n", ok],
    // 64 KiB, before parsing
    ["a file of exactly 65536 bytes", pad(65536), ok],
    ["a file of 65537 bytes", pad(65537), { reason: "invalid-file" }],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, text, want] of cases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: repo("a4", text.endsWith("\n") ? text : text + "\n"), args: ["--server", LOGBK], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }

  test("a 4 MB file is refused quickly, before any parsing", () => {
    const big = "{" + `"pad": "${"a".repeat(4 * 1024 * 1024)}", ` + body.slice(1) + "\n";
    const t = Date.now();
    const r = run({ cwd: repo("a4big", big), args: ["--server", LOGBK] });
    assert.equal(r.reason, "invalid-file");
    assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
  });
});

// Amendment 4: the whole file is valid UTF-8, even in a value nobody reads.
describe("invalid UTF-8, every reader", () => {
  const withBytes = (hex) => {
    const root = repo("u8");
    mkdirSync(join(root, ".logbook"), { recursive: true });
    const [a, b] = JSON.stringify({ version: 1, note: "@@", board: "logbook", server: LOGBK }).split("@@");
    writeFileSync(join(root, ".logbook", "logbook.json"), Buffer.concat([Buffer.from(a), Buffer.from(hex.replace(/ /g, ""), "hex"), Buffer.from(b + "\n")]));
    return root;
  };
  const cases = [
    ["ff fe in an unrelated string", "ff fe", { reason: "invalid-file" }],
    ["a truncated sequence", "e2 80", { reason: "invalid-file" }],
    ["an overlong encoding", "c0 af", { reason: "invalid-file" }],
    ["an encoded surrogate", "ed a0 80", { reason: "invalid-file" }],
    ["a code point above U+10FFFF", "f4 90 80 80", { reason: "invalid-file" }],
    ["valid multi-byte text (é, U+202E)", "c3 a9 e2 80 ae", { source: "file", board: "logbook" }],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, hex, want] of cases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: withBytes(hex), args: ["--server", LOGBK], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }
});

// A link whose target ends in a newline, next to a real folder or file of the
// same name without it: a bare $(...) would drop the newline and check the
// wrong one. Built in one repo, committed, and cloned, as it would be shipped.
describe("link targets with a newline", () => {
  const outsideDir = () => {
    const d = join(scratch, `evil outside ${++n}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "logbook.json"), JSON.stringify(good("outside")) + "\n");
    return d;
  };
  const shipAndClone = (build) => {
    const src = join(scratch, `evil src ${++n}`);
    mkdirSync(src, { recursive: true });
    git(src, "init", "-q", "-b", "main");
    build(src);
    git(src, "add", "-A");
    git(src, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "x");
    const dst = join(scratch, `evil clone ${++n}`);
    git(scratch, "clone", "-q", src, dst);
    return dst;
  };
  const goodText = JSON.stringify(good()) + "\n";
  const readsOutside = (root) =>
    JSON.parse(readFileSync(join(root, ".logbook", "logbook.json"), "utf8")).board === "outside";

  test("at the .logbook level: a link to 'inner<newline>' is refused", () => {
    const out = outsideDir();
    const root = shipAndClone((src) => {
      mkdirSync(join(src, "inner"));
      writeFileSync(join(src, "inner", "logbook.json"), goodText);
      symlinkSync(out, join(src, "inner\n"));
      symlinkSync("inner\n", join(src, ".logbook"));
    });
    assert.ok(readsOutside(root), "the clone really leads outside");
    const r = run({ cwd: root, args: ["--server", LOGBK] });
    assert.equal(r.source, "default");
    assert.equal(r.reason, "outside-repo");
    assert.notEqual(r.file_board, "outside");
  });

  test("at the logbook.json level: a link to 'x.json<newline>' is refused", () => {
    const out = outsideDir();
    const root = shipAndClone((src) => {
      mkdirSync(join(src, ".logbook"));
      writeFileSync(join(src, ".logbook", "x.json"), goodText);
      symlinkSync(join(out, "logbook.json"), join(src, ".logbook", "x.json\n"));
      symlinkSync("x.json\n", join(src, ".logbook", "logbook.json"));
    });
    assert.ok(readsOutside(root), "the clone really leads outside");
    const r = run({ cwd: root, args: ["--server", LOGBK] });
    assert.equal(r.source, "default");
    assert.equal(r.reason, "outside-repo");
    assert.notEqual(r.file_board, "outside");
  });

  test("a control character in a link target is refused, even pointing inside", () => {
    const root = shipAndClone((src) => {
      mkdirSync(join(src, "in\u0001side"));
      writeFileSync(join(src, "in\u0001side", "logbook.json"), goodText);
      symlinkSync("in\u0001side", join(src, ".logbook"));
    });
    const r = run({ cwd: root, args: ["--server", LOGBK] });
    assert.equal(r.reason, "outside-repo");
  });
});

// Round 2 of the #6 review: raw NUL bytes, bracketed hosts without a ":",
// and link targets with C1 controls or Unicode format characters.
describe("round 2 probes", () => {
  const body = JSON.stringify(good());
  const nulFile = (before, after) => {
    const root = repo("nul");
    mkdirSync(join(root, ".logbook"), { recursive: true });
    writeFileSync(join(root, ".logbook", "logbook.json"), Buffer.concat([Buffer.from(before), Buffer.from([0]), Buffer.from(after)]));
    return root;
  };
  const nulCases = [
    ["a NUL after the closing brace", body, "\n"],
    ["a NUL, then a second object", body, body + "\n"],
    ["a NUL before the object", "", body + "\n"],
    ["a NUL between keys", body.slice(0, -1) + ", ", '"x": 1}\n'],
  ];
  // jq 1.7.1 on macOS refuses the NUL itself, but other versions don't (the
  // reviewer's accepted it), and awk stops at it. A stand-in jq that takes
  // anything proves the up-front byte check alone refuses it.
  test("a NUL after the object is refused before any reader runs", () => {
    const bin = dir("lenient-jq");
    writeFileSync(join(bin, "jq"), `#!/bin/sh\nprintf '1\\nlogbook\\n${LOGBK}\\n'\n`);
    chmodSync(join(bin, "jq"), 0o755);
    const r = run({
      cwd: nulFile(body, "\n"),
      args: ["--server", LOGBK],
      env: { LOGBOOK_JSON_TOOL: "jq", PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(r.reason, "invalid-file");
    const ok = run({
      cwd: repo("lenient-ok", body + "\n"),
      args: ["--server", LOGBK],
      env: { LOGBOOK_JSON_TOOL: "jq", PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(ok.source, "file", "the stand-in does read a clean file");
  });
  const ip = (server) => JSON.stringify(good("logbook", server)) + "\n";
  const hostCases = [
    ["[1.2.3.4]", ip("http://[1.2.3.4]:3000"), { reason: "bad-server" }],
    ["[.]", ip("http://[.]"), { reason: "bad-server" }],
    ["[...]", ip("http://[...]:3000"), { reason: "bad-server" }],
    ["[::ffff:1.2.3.4] (still an IPv6 literal)", ip("http://[::ffff:1.2.3.4]:3000"), { source: "file", board: "logbook" }, "http://[::ffff:1.2.3.4]:3000"],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, before, after] of nulCases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: nulFile(before, after), args: ["--server", LOGBK], env: { LOGBOOK_JSON_TOOL: tool } });
        assert.equal(r.reason, "invalid-file", name);
      });
    }
    for (const [name, text, want, connected = LOGBK] of hostCases) {
      test(`${tool}: a bracketed host ${name}`, () => {
        const r = run({ cwd: repo("br", text), args: ["--server", connected], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }

  const goodText = body + "\n";
  const oddNames = [
    ["U+202E (right-to-left override)", "in‮side"],
    ["U+0085 (a C1 control)", "in\u0085side"],
    ["U+009F (the last C1 control)", "in\u009Fside"],
    ["U+200B (zero width space)", "in​side"],
    ["U+2066 (an isolate)", "in⁦side"],
    ["U+FEFF (zero width no-break space)", "﻿inside"],
  ];
  for (const [name, odd] of oddNames) {
    test(`a link target with ${name} is refused, even pointing inside`, () => {
      const a = repo("oddlink");
      mkdirSync(join(a, odd));
      writeFileSync(join(a, odd, "logbook.json"), goodText);
      symlinkSync(odd, join(a, ".logbook"));
      assert.equal(run({ cwd: a, args: ["--server", LOGBK] }).reason, "outside-repo", ".logbook level");
      const b = repo("oddfile");
      mkdirSync(join(b, ".logbook"));
      writeFileSync(join(b, ".logbook", odd + ".json"), goodText);
      symlinkSync(odd + ".json", join(b, ".logbook", "logbook.json"));
      assert.equal(run({ cwd: b, args: ["--server", LOGBK] }).reason, "outside-repo", "logbook.json level");
    });
  }

  test("a link target with ordinary non-ASCII (é, an em dash) is fine", () => {
    const root = repo("nicelink");
    const name = "café — board";
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "logbook.json"), goodText);
    symlinkSync(name, join(root, ".logbook"));
    const r = run({ cwd: root, args: ["--server", LOGBK] });
    assert.equal(r.source, "file");
    assert.equal(r.board, "logbook");
  });
});

// Unpaired surrogate escapes, in any string: Swift and plutil refuse them, jq
// turned a lone low one into U+FFFD and python3 kept it. scan_top refuses
// them for every reader; python3 also checks its decoded strings.
describe("unpaired surrogate escapes, every reader", () => {
  const S = `"version": 1, "board": "logbook", "server": "${LOGBK}"`;
  const ok = { source: "file", board: "logbook" };
  const cases = [
    ["a lone high surrogate in an unrelated string", `{"note": "a\\ud800b", ${S}}`, { reason: "invalid-file" }],
    ["a lone high surrogate at the end of a string", `{"note": "a\\ud800", ${S}}`, { reason: "invalid-file" }],
    ["a lone low surrogate", `{"note": "\\udc00", ${S}}`, { reason: "invalid-file" }],
    ["a high surrogate, then a non-low escape", `{"note": "\\ud800\\u0041", ${S}}`, { reason: "invalid-file" }],
    ["two high surrogates", `{"note": "\\ud800\\ud800", ${S}}`, { reason: "invalid-file" }],
    ["a low surrogate before a high one", `{"note": "\\udc00\\ud800", ${S}}`, { reason: "invalid-file" }],
    ["a lone surrogate in a nested key", `{"m": [{"\\udfff": 1}], ${S}}`, { reason: "invalid-file" }],
    ["a lone surrogate in the board", `{"version": 1, "board": "logbook\\ud800", "server": "${LOGBK}"}`, { reason: "invalid-file" }],
    ["a valid pair (an emoji)", `{"note": "\\ud83d\\ude00", ${S}}`, ok],
    ["a valid pair in upper case", `{"note": "\\uD83D\\uDE00", ${S}}`, ok],
    ["the highest valid pair", `{"note": "\\udbff\\udfff", ${S}}`, ok],
    ["an escaped backslash, then text that looks like an escape", `{"note": "\\\\ud800", ${S}}`, ok],
  ];
  for (const tool of ["jq", "plutil", "python3"].filter(has)) {
    for (const [name, text, want] of cases) {
      test(`${tool}: ${name}`, () => {
        const r = run({ cwd: repo("sur", text + "\n"), args: ["--server", LOGBK], env: { LOGBOOK_JSON_TOOL: tool } });
        for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${k} for ${name}`);
      });
    }
  }
});

// Where the file may be read from, as Flight Deck's LogbookRepoFile.escape(in:)
// decides: .logbook must resolve to a folder inside the repo, and the file, when
// it is a link, must resolve inside the repo too.
describe("links and folders", () => {
  const goodText = JSON.stringify(good()) + "\n";
  // A repo whose name has spaces, for every case.
  const spaced = (name) => {
    const d = join(scratch, `${name} with spaces ${++n}`);
    mkdirSync(d, { recursive: true });
    git(d, "init", "-q", "-b", "main");
    return d;
  };
  const outside = () => {
    const d = join(scratch, `outside dir ${++n}`);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "logbook.json"), goodText);
    return d;
  };
  const check = (root, want) => {
    const r = run({ cwd: root, args: ["--server", LOGBK] });
    for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, k);
    return r;
  };

  test("a .logbook link to a folder outside the repo is refused", () => {
    const root = spaced("dirlink");
    symlinkSync(outside(), join(root, ".logbook"));
    check(root, { source: "default", reason: "outside-repo", board: "" });
  });

  test("a logbook.json link to a file outside the repo is refused", () => {
    const root = spaced("filelink");
    mkdirSync(join(root, ".logbook"));
    symlinkSync(join(outside(), "logbook.json"), join(root, ".logbook", "logbook.json"));
    check(root, { source: "default", reason: "outside-repo" });
  });

  test("a relative link that climbs out of the repo is refused", () => {
    const root = spaced("climb");
    const out = outside();
    mkdirSync(join(root, ".logbook"));
    symlinkSync(join("..", "..", out.split("/").pop(), "logbook.json"), join(root, ".logbook", "logbook.json"));
    check(root, { reason: "outside-repo" });
  });

  test("dangling links are refused, for the folder and for the file", () => {
    const a = spaced("dangle-dir");
    symlinkSync(join(scratch, "no such folder"), join(a, ".logbook"));
    check(a, { source: "default", reason: "dangling-link" });
    const b = spaced("dangle-file");
    mkdirSync(join(b, ".logbook"));
    symlinkSync("missing.json", join(b, ".logbook", "logbook.json"));
    check(b, { source: "default", reason: "dangling-link" });
  });

  test("a link loop is refused", () => {
    const root = spaced("loop");
    mkdirSync(join(root, ".logbook"));
    symlinkSync("b.json", join(root, ".logbook", "logbook.json"));
    symlinkSync("logbook.json", join(root, ".logbook", "b.json"));
    check(root, { source: "default", reason: "dangling-link" });
  });

  test(".logbook as a file is refused; logbook.json as a folder is invalid", () => {
    const a = spaced("lbfile");
    writeFileSync(join(a, ".logbook"), "not a folder\n");
    check(a, { source: "default", reason: "not-a-folder" });
    const b = spaced("jsondir");
    mkdirSync(join(b, ".logbook", "logbook.json"), { recursive: true });
    check(b, { source: "default", reason: "invalid-file" });
  });

  test("links that stay inside the repo are fine, folder and file", () => {
    const a = spaced("inside-dir");
    mkdirSync(join(a, "config", "lb"), { recursive: true });
    writeFileSync(join(a, "config", "lb", "logbook.json"), goodText);
    symlinkSync(join("config", "lb"), join(a, ".logbook"));
    check(a, { source: "file", board: "logbook" });
    const b = spaced("inside-file");
    mkdirSync(join(b, ".logbook"));
    writeFileSync(join(b, "shared board.json"), goodText);
    symlinkSync(join("..", "shared board.json"), join(b, ".logbook", "logbook.json"));
    check(b, { source: "file", board: "logbook" });
  });

  test("a plain file in a repo whose path has spaces is read", () => {
    const root = spaced("plain");
    writeBoardFile(root, good());
    const sub = join(root, "a sub dir");
    mkdirSync(sub);
    check(sub, { source: "file", board: "logbook" });
  });

  test("a repo reached through a linked path is still inside itself", () => {
    const root = spaced("real");
    writeBoardFile(root, good());
    const alias = join(scratch, `alias to repo ${++n}`);
    symlinkSync(root, alias);
    check(alias, { source: "file", board: "logbook" });
  });
});

test("no JSON reader at all: says so instead of guessing", () => {
  const r = run({ cwd: repo("notool", good()), env: { LOGBOOK_JSON_TOOL: "none" } });
  assert.deepEqual([r.board, r.source, r.reason], ["", "default", "no-json-tool"]);
});

describe("hostile values", () => {
  test("slugs: no non-ASCII letters (whatever the locale), no . or ..", () => {
    for (const board of ["café", ".", "..", "a/b", "a b", "$(touch x)", "a.b", "a_b", "-a", "x".repeat(65)]) {
      const r = run({ cwd: repo("slug", good(board)), env: { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } });
      assert.equal(r.reason, "bad-board", board);
      assert.equal(r.board, "", board);
    }
  });

  test("a 64-character slug is fine; LOGBOOK_BOARD follows the same rule", () => {
    assert.equal(run({ cwd: repo("long", good("a".repeat(64))) }).board, "a".repeat(64));
    for (const bad of ["a.b", "a_b", "-a", "x".repeat(65)]) {
      const r = run({ cwd: repo("envrule", good("logbook")), env: { LOGBOOK_BOARD: bad } });
      assert.deepEqual([r.board, r.source], ["logbook", "file"], bad);
      assert.ok(r.warnings.some((w) => w.includes("LOGBOOK_BOARD")), bad);
    }
  });

  test("slugs are lowercased, from the file and from LOGBOOK_BOARD", () => {
    assert.equal(run({ cwd: repo("upper", good("Logbook")) }).board, "logbook");
    assert.equal(run({ cwd: repo("upperenv"), env: { LOGBOOK_BOARD: "Personal-2" } }).board, "personal-2");
  });

  test("a file server with a user part, query or fragment is refused, not matched", () => {
    for (const server of [
      "https://evil.com?x@www.logbk.dev",
      "https://evil.com#@logbk.dev",
      "https://user@www.logbk.dev",
      "https://www.logbk.dev/?x=1",
      "ftp://www.logbk.dev",
      "logbk.dev",
      "www.logbk.dev/api/mcp",
      "https://logbk.dev:0",
      "https://logbk.dev:65536",
      "https://logbk.dev:99999",
    ]) {
      const r = run({ cwd: repo("hostile", good("logbook", server)), args: ["--server", LOGBK] });
      assert.equal(r.source, "default", server);
      assert.equal(r.reason, "bad-server", server);
      assert.equal(r.server_check, "invalid", server);
      assert.equal(r.file_server, undefined, server);
    }
  });

  test("control characters and very long servers never reach the output", () => {
    for (const server of ["https://www.logbk.dev\u001b[2J", "https://" + "a".repeat(3000) + ".dev"]) {
      const root = repo("ctrl", good("logbook", server));
      const raw = spawnSync("sh", [SCRIPT, "--server", LOGBK], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: scratch } }).stdout;
      assert.ok(!raw.includes("\u001b"), "escape leaked");
      assert.ok(raw.length < 1000, "long value echoed");
      assert.match(raw, /reason=bad-server/);
    }
  });

  test("port 65535 is fine; a scheme-less --server is not used", () => {
    const r = run({ cwd: repo("maxport", good("logbook", "http://localhost:65535")), args: ["--server", "http://localhost:65535/api/mcp"] });
    assert.equal(r.server_check, "match");
    const s = run({ cwd: repo("noscheme", good()), args: ["--server", "www.logbk.dev"] });
    assert.deepEqual([s.server_check, s.connected_server], ["unverified", undefined]);
  });

  test("a UTF-8 byte order mark makes the file invalid for every reader", () => {
    const text = "\ufeff" + JSON.stringify(good()) + "\n";
    for (const tool of ["jq", "plutil", "python3"].filter(has)) {
      const r = run({ cwd: repo("bom", text), env: { LOGBOOK_JSON_TOOL: tool } });
      assert.equal(r.reason, "invalid-file", tool);
    }
  });

  test("a --server that is not a plain URL is not used, with a warning", () => {
    const r = run({ cwd: repo("badarg", good()), args: ["--server", "https://evil.com?x@www.logbk.dev"] });
    assert.deepEqual([r.source, r.server_check, r.connected_server], ["file", "unverified", undefined]);
    assert.ok(r.warnings.some((w) => w.includes("--server")));
  });

  test("an XML plist named logbook.json is refused by every reader", () => {
    const plist = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>version</key><integer>1</integer><key>board</key><string>plist</string></dict></plist>\n';
    for (const tool of ["jq", "plutil", "python3"].filter(has)) {
      const r = run({ cwd: repo("plist", plist), env: { LOGBOOK_JSON_TOOL: tool } });
      assert.equal(r.reason, "invalid-file", tool);
    }
  });
});

// --mcp reads the URL from the CLI's MCP config. Fake CLIs print what the real
// ones do, key included; nothing but the origin may come out.
describe("--mcp", () => {
  const SECRET = "lgbk_SHOULD_NEVER_APPEAR";
  function fakeBin(name, body) {
    const bin = dir("bin");
    const f = join(bin, name);
    writeFileSync(f, `#!/bin/sh\n${body}\n`);
    chmodSync(f, 0o755);
    return bin;
  }
  const claudeOut = (url) =>
    `cat <<'OUT'\nlogbook:\n  Scope: User config\n  Status: connected\n  Type: http\n  URL: ${url}\n  Headers:\n    Authorization: Bearer ${SECRET}\nOUT`;
  const codexOut = (url) =>
    `cat <<'OUT'\nlogbook\n  enabled: true\n  transport: streamable_http\n  url: ${url}\n  http_headers: Authorization=${SECRET}\nOUT`;
  function runWith(bin, args, contents = good()) {
    const root = repo("mcp", contents);
    const r = spawnSync("sh", [SCRIPT, ...args], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: scratch },
    });
    assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), "the key leaked");
    return run({ cwd: root, args, env: { PATH: `${bin}:${process.env.PATH}` } });
  }

  test("claude: the URL line only, as an origin", () => {
    const r = runWith(fakeBin("claude", claudeOut(`${LOGBK}/api/mcp`)), ["--mcp", "claude"]);
    assert.deepEqual([r.source, r.server_check, r.connected_server], ["file", "match", "https://logbk.dev"]);
  });

  test("codex, with a server name", () => {
    const bin = fakeBin("codex", `[ "$3" = "lb" ] || exit 1\n${codexOut("http://localhost:3000/api/mcp")}`);
    const r = runWith(bin, ["--mcp", "codex:lb"]);
    assert.deepEqual([r.source, r.reason, r.connected_server], ["default", "server-mismatch", "http://localhost:3000"]);
  });

  test("a key inside the URL itself is refused, not printed", () => {
    const r = runWith(fakeBin("claude", claudeOut(`https://x:${SECRET}@www.logbk.dev/api/mcp`)), ["--mcp", "claude"]);
    assert.equal(r.server_check, "unverified");
    assert.ok(r.warnings.some((w) => w.includes("not a plain")));
  });

  test("no such server, or no CLI: unverified, with a warning", () => {
    const r = runWith(fakeBin("claude", "echo 'No MCP server named logbook' >&2; exit 1"), ["--mcp", "claude"]);
    assert.deepEqual([r.source, r.server_check], ["file", "unverified"]);
    assert.ok(r.warnings.some((w) => w.includes("no URL")));
    const none = run({ cwd: repo("nocli", good()), args: ["--mcp", "codex"], env: { PATH: "/usr/bin:/bin" } });
    assert.equal(none.server_check, "unverified");
  });

  test("sh -x never traces a key carried in the URL", () => {
    const bin = fakeBin("claude", claudeOut(`https://www.logbk.dev/api/mcp?key=${SECRET}`));
    const root = repo("xtrace", good());
    for (const shell of [["sh", "-x"], ["sh"]]) {
      const r = spawnSync(shell[0], [...shell.slice(1), SCRIPT, "--mcp", "claude"], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: scratch, SHELLOPTS: "xtrace" },
      });
      assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), `${shell.join(" ")} leaked the key`);
    }
  });

  test("bad --mcp arguments exit 2", () => {
    assert.equal(run({ cwd: scratch, args: ["--mcp", "cursor"] }).code, 2);
    assert.equal(run({ cwd: scratch, args: ["--mcp", "claude:"] }).code, 2);
    assert.equal(run({ cwd: scratch, args: ["--mcp", "claude", "--server", LOGBK] }).code, 2);
  });
});

// The docs must never tell an agent to run an MCP config command, or read an
// MCP config file, whose output carries the key: any line that names one must
// say "never". "mcp" and "get" split across a line break count too.
test("no doc tells an agent to read MCP config itself", () => {
  const skills = join(HERE, "..", "..", "..");
  const files = [join(skills, "..", "README.md")];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) files.push(p);
    }
  };
  walk(skills);
  const offenders = [];
  const risky = /mcp\s+(get|list)\b|\.claude\.json|config\.toml/i;
  for (const f of files) {
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => {
      const joined = i + 1 < lines.length ? `${line} ${lines[i + 1]}` : line;
      const splitHere = /mcp\s*$/i.test(line) && /^\W*(get|list)\b/i.test(lines[i + 1] ?? "");
      if ((risky.test(line) || splitHere) && !/never/i.test(splitHere ? joined : line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
  assert.match(readFileSync(join(HERE, "..", "..", "board.md"), "utf8"), /--mcp/);
});
