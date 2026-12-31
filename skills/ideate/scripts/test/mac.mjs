// A person's Mac for the project session's tests: a home, a key and a checkout of
// their own, and the script run there as a session runs it.

import assert from "node:assert/strict";
import { execFileSync, fork, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KEYS } from "./fake-logbook.mjs";
import { projectDraft, projectFiles } from "./fixtures.mjs";

export const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SCRIPT = join(SKILL, "scripts", "project-plan.mjs");
export const DRAFT = join(SKILL, "scripts", "draft.mjs");
export const DONE = "Anyone can rent a free plot and pay for it, without phoning.";

/** The checkout every Mac here has a copy of. */
let checkout = null;
function checkedOut() {
  if (checkout) return checkout;
  checkout = mkdtempSync(join(tmpdir(), "ideate-checkout-"));
  process.on("exit", () => rmSync(checkout, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: checkout });
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/plots.git"], { cwd: checkout });
  return checkout;
}

/** Processes that take one command after another (warm.mjs), as many as are busy at once. */
const idle = [];
async function warm(job) {
  const p = idle.pop() ?? fork(join(dirname(fileURLToPath(import.meta.url)), "warm.mjs"), { stdio: ["ignore", "inherit", "inherit", "ipc"], execArgv: [] });
  for (const x of [p, p.channel]) x.ref();
  try {
    return await new Promise((resolve, reject) => {
      p.once("message", resolve);
      p.once("exit", (code) => reject(new Error(`the process for the commands ended with ${code}`)));
      p.send(job);
    });
  } finally {
    p.removeAllListeners("message").removeAllListeners("exit");
    for (const x of [p, p.channel]) x?.unref();
    if (p.connected) idle.push(p);
  }
}

let foundGit;
/** On a Mac /usr/bin/git only looks for git, and takes longer than git does: a generated test asks it hundreds of times. */
export const realGit = () => (foundGit ??= process.platform === "darwin" ? execFileSync("/usr/bin/xcrun", ["-f", "git"], { encoding: "utf8" }).trim() : "/usr/bin/git");

/**
 * A Mac with a person's own Logbook entry and a checkout of an invented repo.
 * `quick`: its commands run in a process that is there already (warm.mjs).
 */
export function mac(t, url, who = "ana", { quick = false } = {}) {
  const HOME = mkdtempSync(join(tmpdir(), "ideate-project-"));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const repo = join(HOME, "work");
  cpSync(checkedOut(), repo, { recursive: true });
  const entry = (to, key = who) => ({ logbook: { type: "http", url: to, ...(key && { headers: { Authorization: `Bearer ${KEYS[key]}` } }) } });
  const connect = (config) => writeFileSync(join(HOME, ".claude.json"), JSON.stringify(config));
  if (who) connect({ mcpServers: entry(url) });
  const answer = ({ code, out, err }) => ({ code, out, err, is: (k) => new RegExp(`^${k}=(.*)$`, "m").exec(out)?.[1], all: (k) => [...out.matchAll(new RegExp(`^${k}=(.*)$`, "gm"))].map((m) => m[1]) });
  const node = async (script, args, input = "") => {
    const env = { ...self.base, ...self.env };
    if (quick) return answer(await warm({ script, args, cwd: self.cwd, env, input: typeof input === "string" ? input : JSON.stringify(input) }));
    return new Promise((resolve) => {
      const p = (self.child = spawn(process.execPath, [script, ...args], { cwd: self.cwd, env }));
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => resolve(answer({ code, out, err })));
      p.stdin.on("error", () => {});
      Promise.resolve(input).then((x) => p.stdin.end(typeof x === "string" ? x : JSON.stringify(x)));
    });
  };
  const path = join(HOME, ".logbook", "ideate", "plots", "plots-prj-4", "draft.json");
  const self = {
    HOME, repo, cwd: repo, path, env: {}, base: { TZ: "UTC", PATH: quick ? `${dirname(realGit())}:/usr/bin:/bin` : "/usr/bin:/bin", HOME, CLAUDE_CONFIG_DIR: HOME }, node, entry, connect,
    run: (cmd, args = [], input) => node(SCRIPT, [cmd, ...(["open", "list"].includes(cmd) ? [] : ["--draft", path]), ...args], input),
    open: (...args) => self.run("open", ["PRJ-4", ...args]),
    draft: () => JSON.parse(readFileSync(path, "utf8")),
    briefs: (briefs) => {
      for (const [key, text] of Object.entries(briefs)) (mkdirSync(join(dirname(path), "briefs"), { recursive: true }), writeFileSync(join(dirname(path), "briefs", `${key}.md`), `${text}\n`));
    },
    files: () => Object.fromEntries(readdirSync(join(dirname(path), "briefs")).sort().map((f) => [f, readFileSync(join(dirname(path), "briefs", f), "utf8")])),
    aside: () => readdirSync(dirname(path)).filter((f) => f.startsWith("before-")).map((f) => join(dirname(path), f)),
  };
  return self;
}

/** Everything a session settles, as it sends it. */
export const whole = () => {
  const { status, pitch, touches, questions, readiness, assumptions, ui_label, plan } = projectDraft();
  return { status, pitch, touches, questions, readiness, assumptions, ui_label, plan };
};
/** A Mac whose session has a whole plan and its briefs, saved. */
export async function planned(t, book, who = "ana", how = {}) {
  const m = mac(t, book.url, who, how);
  assert.equal((await m.open()).code, 0);
  m.briefs(projectFiles().briefs);
  writeFileSync(join(dirname(m.path), "project-spec.md"), projectFiles().spec);
  const r = await m.run("save", [], whole());
  assert.equal(r.code, 0, r.out + r.err);
  return m;
}
export const writes = (book) => book.calls.filter((c) => ["update_project", "write_project_plan"].includes(c.name));
export const plan = (book) => book.versions.map((v) => [v.version, v.state]);

/** What the command said is new, all of its lists together. */
export const news = (r) => [...r.out.matchAll(/^new=\d+\n([^]*?)(?=^[a-z_]+=)/gm)].map((m) => m[1]).join("");
