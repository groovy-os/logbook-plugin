// Which state of the project and of the code a session works from, for every
// command of research.mjs and project-plan.mjs. The cases are not picked: they are
// a table, and the tests are made from it.
//
//   the code    how each of two repositories stands to the commit the research on the
//               project was read at: the same, newer, older or gone, each with and
//               without a change in a file that was read; not on this Mac
//   the project unchanged, or its goal, its done statement and its repositories
//               changed in the app since
//   the list    none given, the same one again, another one
//
// Ana's first Mac made the research and saved it. On her second one each command is
// run in each of these, and then a session that does what `next=` says goes on to its
// end, once with "update it" and once with "go on with what is here". The garden
// society, its code and its gate are invented.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeLogbook } from "./fake-logbook.mjs";
import { DONE, SKILL, mac, planned, realGit } from "./mac.mjs";
import { RESEARCH_SPEC, digest } from "../project-rules.mjs";
import { readResearch } from "../research-rules.mjs";

const RESEARCH = join(SKILL, "scripts", "research.mjs");

// ---------------------------------------------------------------------------
// The table

/** How a repository stands to the commit the research was read at. `lacks`: it doesn't hold it. `touch`: a file that was read is another one there. */
const CODE = {
  same: {},
  newer: {},
  "newer, a read file changed": { touch: true },
  older: { lacks: true },
  "older, a read file changed": { lacks: true, touch: true },
  "older, and fetched": { lacks: true, touch: true, fetched: true },
  gone: { lacks: true, gone: true },
  "gone, a read file changed": { lacks: true, gone: true, touch: true },
  absent: { absent: true },
};
const CODES = [
  ...Object.keys(CODE).filter((x) => x !== "absent").map((x) => [x, "same"]),
  ...Object.keys(CODE).filter((x) => x !== "same").map((x) => ["same", x]),
  ["older", "older, a read file changed"], ["older, a read file changed", "absent"], ["gone", "newer, a read file changed"], ["newer, a read file changed", "gone, a read file changed"],
];
const PROJECT = ["unchanged", "changed"];
const LISTS = ["none", "same", "another"];
const ROWS = CODES.flatMap(([own, gate]) => PROJECT.flatMap((project) => LISTS.map((list) => ({ own, gate, project, list }))));

const NEW = { goal: "Rent a shed online as well.", done_statement: "A shed can be rented like a plot.", repos: ["acme/plots", "acme/gate", "acme/shed"] };
const WORDS = { "update it": "Update it.", "go on": "Go on with what is here." };

// ---------------------------------------------------------------------------
// The two repositories, in each of those states

const lines = (at) => `${Array.from({ length: 12 }, (_, i) => (i === 4 ? at : `// line ${i + 1}`)).join("\n")}\n`;
const HISTORY = {
  "acme/plots": { read: "lib/pay.ts", files: { "CLAUDE.md": "# Rules\nEvery change of a table has its own migration.\n", "lib/plots.ts": lines("export const rent = (plot, person) => save(plot, person);"), "lib/mail.ts": lines("export const sendMail = (to, text) => post(to, text);") } },
  "acme/gate": { read: "src/lock.ts", files: { "CLAUDE.md": "# Rules\nA lock comes with a test.\n", "src/open.ts": lines("export const openGate = (plot) => 1;") } },
};
const version = (n) => lines(`export const now = (plot) => version(${n});`);

let made; // { dir, x: { repo: commit }, state, home }
const git = (dir, ...args) => execFileSync(realGit(), ["-c", "user.name=Ana", "-c", "user.email=ana@acme.test", "-c", "commit.gpgsign=false", "-c", "core.fsync=none", "-c", "gc.auto=0", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (dir, files) => {
  for (const [f, text] of Object.entries(files)) (mkdirSync(dirname(join(dir, f)), { recursive: true }), writeFileSync(join(dir, f), text));
};

/** A checkout and a remote for each state of one repository; returns the commit that was read. */
function states(dir, repo) {
  const { read, files } = HISTORY[repo];
  const all = join(dir, "all", repo);
  mkdirSync(all, { recursive: true });
  git(all, "init", "-q", "-b", "main");
  const commit = (more) => (put(all, more), git(all, "add", "-A"), git(all, "commit", "-q", "-m", "x"), git(all, "rev-parse", "HEAD"));
  const first = commit({ ...files, [read]: version(1) });
  const second = commit({ [read]: version(2) });
  const x = commit({ "web/a.ts": "// a page\n" });
  const newer = commit({ "web/b.ts": "// another page\n" });
  const touched = commit({ [read]: version(3) });
  git(all, "checkout", "-q", "-b", "squashed", first);
  const gone = commit({ [read]: version(2), "web/a.ts": "// a page\n" });
  git(all, "checkout", "-q", "-b", "rebased", first);
  const other = commit({ [read]: version(4), "web/a.ts": "// a page\n" });
  // [what is checked out, what the remote's main is, whether that was fetched]
  const at = { same: [x, x, true], newer: [newer, newer, true], "newer, a read file changed": [touched, touched, true], older: [second, x], "older, a read file changed": [first, x], "older, and fetched": [first, x, true], gone: [gone, gone, true], "gone, a read file changed": [other, other, true] };
  for (const [state, [here, main, fetched]] of Object.entries(at)) {
    const remote = join(dir, "remotes", state, `${repo}.git`);
    mkdirSync(remote, { recursive: true });
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(all, "push", "-q", remote, `${main}:refs/heads/main`);
    const to = join(dir, "checkouts", state, repo);
    mkdirSync(to, { recursive: true });
    git(to, "init", "-q", "-b", "main");
    git(to, "remote", "add", "origin", remote);
    git(to, "fetch", "-q", "--no-tags", all, `+${here}:refs/remotes/origin/main`);
    git(to, "reset", "-q", "--hard", "origin/main");
    // The other repository is read at its main branch as it was fetched last: there "fetched" is another branch.
    if (fetched && main !== here) git(to, "fetch", "-q", "--no-tags", all, `+${main}:refs/remotes/origin/${repo === "acme/plots" ? "main" : "elsewhere"}`);
  }
  return x;
}

const LIST = {
  words: ["plot"], titles: ["garden", "tenant", "pay", "refund"],
  parts: [{ id: "renting", title: "Renting a plot", paths: ["lib/plots.ts"] }, { id: "paying", paths: ["lib/pay.ts"] }, { id: "lock", repo: "acme/gate", paths: ["src/lock.ts"] }],
};
// Another word, one part more, and the files that were read under other names: a new part has no report that could say how old it is.
const ANOTHER = { ...LIST, words: ["plot", "person"], parts: [LIST.parts[0], { id: "money", paths: ["lib/pay.ts"] }, { id: "mail", paths: ["lib/mail.ts"] }, { id: "bolt", repo: "acme/gate", paths: ["src/lock.ts"] }] };
/** Of a repository that isn't on this Mac the page says to keep the parts as they are. */
const listFor = ({ list, gate }) => (list !== "another" ? LIST : gate === "absent" ? { ...ANOTHER, parts: [...ANOTHER.parts.slice(0, -1), LIST.parts.at(-1)] } : ANOTHER);

// ---------------------------------------------------------------------------
// A Mac, and a session that does what it is told

const folderOf = (dir) => digest(JSON.stringify(readdirSync(dir, { recursive: true }).filter((f) => statSync(join(dir, f)).isFile()).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")])));

/** One of Ana's Macs, with both repositories as they stand in this row. */
function macIn(t, book, own, gate) {
  const m = mac(t, book.url, "ana", { quick: true });
  rmSync(m.repo, { recursive: true });
  cpSync(join(made.dir, "checkouts", own, "acme/plots"), m.repo, { recursive: true });
  if (gate !== "absent") cpSync(join(made.dir, "checkouts", gate, "acme/gate"), join(m.HOME, "gate"), { recursive: true });
  const dir = dirname(m.path);
  const w = { m, dir, book, ran: [], briefs: [], at: (f) => join(dir, f), spec: () => readFileSync(join(dir, RESEARCH_SPEC), "utf8") };
  w.run = async (cmd, input = "", ...rest) => (w.ran.push(cmd), m.node(RESEARCH, [cmd, ...rest, "--draft", m.path], input));
  w.plan = async (cmd, input = {}, ...rest) => (w.ran.push(`project-plan ${cmd}`), cmd === "open" ? m.open(...rest) : m.run(cmd, rest, input));
  return w;
}
const versions = (book) => book.specs.get(RESEARCH_SPEC) ?? [];
const fine = (r) => (assert.equal(r.code, 0, r.out + r.err), r);
const next = (r) => r.is("next");
const isQuestion = (r) => /research\.mjs status --go-on/.test(next(r) ?? "");

/** One reader: it reads the brief, opens the files, and says of each what its fifth line says there. */
async function reader(w, id) {
  const { out } = fine(await w.run("brief", "", id));
  w.briefs.push(out);
  const [, dir, commit] = /git -C "([^"]+)" grep [^\n]* ([0-9a-f]{40}) --/.exec(out);
  const files = /^Its files \(\d+\):\n([^]*?)\n\n/m.exec(out)[1].split("\n").filter((f) => /\.ts$/.test(f));
  if (files.length) fine(await w.run("show", "", id, ...files));
  const facts = files.map((f) => [f, git(dir, "show", `${commit}:${f}`).split("\n")[4]]).map(([f, says]) => ({ text: `The fifth line of ${f} says: ${says}`, at: `${f}:5`, says }));
  const sources = /^\d\. ([a-z-]+): /gm;
  fine(await w.run("report", { facts, open: [], not_opened: files.length ? [] : [{ what: "the rest", why: "nothing of it matters" }], ...(/^history/.test(id) && { sources: Object.fromEntries([...out.matchAll(sources)].map((x) => [x[1], "read"])) }) }, id));
}
async function judge(w) {
  const ids = [...fine(await w.run("sample")).out.matchAll(/^([0-9a-f]{8}) {2}\[/gm)].map((x) => x[1]);
  fine(await w.run("verdict", Object.fromEntries(ids.map((id) => [id, "holds"]))));
}

/**
 * A session from here to its end, doing what `next=` says and nothing else; the person
 * answers `answer` when they are asked. Returns how often they were, and how often the
 * research was written.
 */
async function play(w, answer, list = LIST) {
  let [asked, wrote] = [0, 0];
  for (let i = 0; i < 14; i++) {
    const r = fine(await w.run("status"));
    const to = next(r);
    if (w.said && !isQuestion(r)) assert.doesNotMatch(r.out, /tell the person/i, "they have said how to go on");
    if (/^nothing here/.test(to)) return { asked, wrote, last: r };
    if (isQuestion(r)) {
      asked += 1;
      if (answer === "update it" && asked === 1) {
        if (existsSync(join(w.m.HOME, "gate"))) git(join(w.m.HOME, "gate"), "fetch", "-q");
        (git(w.m.repo, "fetch", "-q"), git(w.m.repo, "reset", "-q", "--hard", "origin/main"));
      } else ((w.said = true), fine(await w.run("status", "", "--go-on", WORDS["go on"])));
    } else if (/^list/.test(to)) fine(await w.run("list", list));
    else if (/^a reader for each of: /.test(to)) for (const id of /^a reader for each of: ([^;]+)/.exec(to)[1].split(", ")) await reader(w, id);
    else if (to === "sample") await judge(w);
    else if (to === "write") ((wrote += 1), fine(await w.run("write", { summary: "Renting works." })));
    else if (/isn't on the project yet/.test(to)) fine(await w.plan("save"));
    else assert.fail(`nobody knows what to do next: ${r.out}`);
  }
  assert.fail("it goes round and round");
}

/** The first Mac's work, once: the research on the project, read at the commit `x`. */
async function firstMac(t) {
  const dir = mkdtempSync(join(tmpdir(), "ideate-states-"));
  made = { dir, x: Object.fromEntries(Object.keys(HISTORY).map((repo) => [repo, states(dir, repo)])) };
  const book = await fakeLogbook(t, { done: DONE });
  book.project.repos = ["acme/plots", "acme/gate"];
  const m = await planned(t, book, "ana", { quick: true });
  const w = macIn(t, book, "same", "same");
  cpSync(join(m.HOME, ".logbook"), join(w.m.HOME, ".logbook"), { recursive: true });
  fine(await w.run("list", LIST));
  await play(w, "go on");
  assert.equal(versions(book).length, 1);
  cpSync(join(w.m.HOME, ".logbook"), join(dir, "first"), { recursive: true });
  Object.assign(made, { state: book.state(), text: versions(book)[0].text });
}

/** The same Logbook for one row, with what was changed in the app since. */
async function logbookFor(t, project) {
  const book = await fakeLogbook(t, { from: made.state });
  if (project === "changed") book.person.edit(NEW);
  return book;
}
/** The first Mac again, on that Logbook. */
function firstAgain(t, book) {
  const w = macIn(t, book, "same", "same");
  cpSync(join(made.dir, "first"), join(w.m.HOME, ".logbook"), { recursive: true });
  const d = w.m.draft();
  writeFileSync(w.m.path, JSON.stringify({ ...d, project: { ...d.project, server: new URL(book.url).origin } }));
  return w;
}

// ---------------------------------------------------------------------------
// What has to be so

const section = (text, name) => new RegExp(`^## ${name}\\n([^]*?)(?=\\n## |$(?![^]))`, "m").exec(text)[1];
/** What the research tells: all but its own record, where the person's words are kept when they no longer count. */
const told = (text) => text.slice(0, text.indexOf("\n## This research's own record"));
const short = (sha) => sha.slice(0, 10);
const head = (dir, ref = "HEAD") => git(dir, "rev-parse", ref);
const RESEARCH_COMMANDS = [["list", LIST], ["brief", "", "paying"], ["show", "", "paying", "lib/pay.ts"], ["report", { facts: [{ text: "Paying is one", at: "lib/pay.ts:5", says: "export const now" }], open: [], not_opened: [] }, "paying"], ["sample"], ["verdict", {}], ["write", { summary: "Renting works." }]];
const COMMANDS = ["status", ...RESEARCH_COMMANDS.map(([cmd]) => cmd), ...["open", "list", "set", "look", "save", "check", "put-forward"].map((cmd) => `project-plan ${cmd}`)].sort();

/** Every command on a Mac whose code lacks what was read: nothing about the research moves, and the session is saved all the same. */
async function heldBack(w, row, lacking) {
  const was = folderOf(w.dir);
  const r = fine(await w.run("status"));
  const notes = r.all("note");
  for (const repo of ["acme/plots", "acme/gate"]) assert.equal(notes.filter((n) => n.startsWith(`${repo}: `) && n.includes(short(made.x[repo]))).length, lacking.includes(repo) ? 1 : 0, `${repo}: ${r.out}`);
  assert.ok(r.out.split("\n")[0].startsWith("note="), "it is said first");
  assert.ok(isQuestion(r), next(r));
  assert.match(next(r), /only with their yes/);
  assert.deepEqual(r.all("part"), []);
  for (const [cmd, ...rest] of RESEARCH_COMMANDS) {
    const x = await w.run(cmd, ...rest);
    assert.deepEqual([x.code, x.all("problem").at(-1).includes("--go-on")], [1, true], `${cmd}: ${x.out}${x.err}`);
  }
  assert.equal(folderOf(w.dir), was, "nothing was kept");
}
/** The session's own commands, whatever the code is. */
async function sessionGoesOn(w, n) {
  const had = versions(w.book).length;
  const say = `Said here, ${n}.`;
  const r = fine(await w.plan("save", { "+said": [say] }));
  assert.match(r.is("saved"), /^PRJ-4 on plots/);
  assert.ok(w.book.specs.get("planning-session.md").at(-1).text.includes(say));
  assert.equal(versions(w.book).length, had);
  fine(await w.plan("look"));
  assert.match(fine(await w.plan("list")).out, /^PRJ-4=/m);
  fine(await w.plan("set", { launch_on: "2027-03-01" }));
  const checked = await w.plan("check");
  assert.match(checked.out, /^saved=PRJ-4 on plots$/m, checked.out + checked.err);
}

/** The research as the project has it in the end. */
function endsWell(w, row, { asked, wrote, answer, lacking, briefs }) {
  const { own, gate, project, list } = row;
  const wentOn = lacking.filter((repo) => answer === "go on" || CODE[repo === "acme/plots" ? own : gate].gone);
  const touched = [[own, "acme/plots"], [gate, "acme/gate"]].filter(([state, repo]) => CODE[state].touch && (!CODE[state].lacks || wentOn.includes(repo)));
  const due = list === "another" || project === "changed" || touched.length > 0;
  assert.equal(wrote, due ? 1 : 0, "written when something was asked or has changed, and only then");
  assert.equal(versions(w.book).length, due ? 2 : 1);
  assert.equal(asked, lacking.length ? (answer === "update it" && wentOn.length ? 2 : 1) : 0, "asked once");
  assert.deepEqual(w.m.aside(), [], "nothing would have been lost, so there is no copy");
  const facts = project === "changed" ? NEW : made.state.project;
  for (const b of briefs) assert.ok(b.includes(`: ${facts.goal}\nDone when: ${facts.done_statement}`), b.slice(0, 700));
  if (!due) return;
  const text = versions(w.book).at(-1).text;
  const [top, gaps] = [text.slice(0, text.indexOf("\n## ")), section(text, "Not covered")];
  const { at } = readResearch(text);
  for (const [repo, dir] of [["acme/plots", w.m.repo], ["acme/gate", join(w.m.HOME, "gate")]]) {
    const said = [top, gaps].map((x) => x.split("\n").filter((l) => l.includes(repo) && l.includes(short(made.x[repo])) && l.includes(WORDS["go on"])).length);
    assert.deepEqual(said, wentOn.includes(repo) ? [1, 1] : [0, 0], `${repo} at the top, and under Not covered\n${top}\n${gaps}`);
    const here = existsSync(dir) ? head(dir, repo === "acme/plots" ? "HEAD" : "origin/main") : made.x[repo];
    assert.equal(at[repo === "acme/plots" ? "" : repo], here, repo);
    assert.ok(top.includes(short(here)), "the top names every repository's commit");
    // What it says of the file is what stands in it there, and the other version is nowhere.
    const file = HISTORY[repo].read;
    const says = existsSync(dir) ? git(dir, "show", `${here}:${file}`).split("\n")[4] : version(2).split("\n")[4];
    assert.ok(text.includes(`The fifth line of ${file} says: ${says}`), `${file}\n${text}`);
    assert.equal(new Set(text.match(new RegExp(`The fifth line of ${file} says: export const now = \\(plot\\) => version\\(\\d\\)`, "g"))).size, 1);
  }
  assert.equal(gaps.includes("acme/shed"), project === "changed");
  assert.equal(gaps.split("\n").filter((l) => l.startsWith("- acme/gate can't be looked at here")).length, gate === "absent" ? 1 : 0, gaps);
}

/** Every command once all is said and saved: nothing is due, so nothing is taken, and nothing moves. */
async function nothingLeft(w, given, project) {
  const [was, text] = [versions(w.book).length, w.spec()];
  const { id } = given.parts.find((p) => p.paths[0] === "lib/pay.ts");
  const no = async (says, cmd, ...rest) => {
    const r = await w.run(cmd, ...rest);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.is("problem"), says);
  };
  assert.ok(fine(await w.run("show", "", id, "lib/pay.ts:5")).out.includes(git(w.m.repo, "show", "HEAD:lib/pay.ts").split("\n")[4]), "the code that is here");
  await no(/facts: there are none/, "report", {}, id);
  assert.equal(fine(await w.run("sample")).is("to_judge").split(" ")[0], "0");
  fine(await w.run("verdict", {}));
  await no(/^summary: /, "write", {});
  assert.match(next(fine(await w.run("list", given))), /^nothing here/);
  // Nobody is sent for it a second time, unless it was read for the goal as it was before.
  if (project === "changed" && !w.briefs.some((b) => b.includes(`YOUR PART: ${id} `))) assert.ok(fine(await w.run("brief", "", id)).out.includes(`: ${NEW.goal}\nDone when: ${NEW.done_statement}`));
  else await no(/was read already, and all of it still stands/, "brief", "", id);
  assert.deepEqual([versions(w.book).length, w.spec()], [was, text]);
}

// One row is hundreds of git calls: on a person's Mac one after the other, on the build machine side by side.
describe("which state a session works from", { concurrency: process.env.CI ? 4 : 1 }, () => {
  before(async () => {
    await firstMac({ after });
  });
  after(() => rmSync(made.dir, { recursive: true, force: true }));

  for (const [n, row] of ROWS.entries()) {
    const { own, gate, project, list } = row;
    const lacking = [CODE[own].lacks && "acme/plots", CODE[gate].lacks && "acme/gate"].filter(Boolean);
    test(`the code: ${own}; the other repository: ${gate}; the project: ${project}; a list: ${list}`, async (t) => {
      const given = listFor(row);
      const answers = lacking.length ? Object.keys(WORDS) : ["go on"];
      for (const answer of answers) {
        const book = await logbookFor(t, project);
        const w = macIn(t, book, own, gate);
        fine(await w.plan("open"));
        assert.equal(w.spec(), made.text);
        // The session is saved while the code is unsettled. In every other run nothing is saved before the readers
        // were out: a save is one of the ways to learn what was changed on the project, and none may be needed.
        if (lacking.length && answer === answers[0]) {
          await heldBack(w, row, lacking);
          await sessionGoesOn(w, n);
        }
        // Settled first, and then the list is given.
        const asked = lacking.length && list !== "none" ? await settleThen(w, answer) : 0;
        if (list !== "none") fine(await w.run("list", given));
        const end = await play(w, asked ? "go on" : answer, given);
        endsWell(w, row, { ...end, asked: end.asked + asked, answer, lacking, briefs: w.briefs });
        if (!lacking.length) await sessionGoesOn(w, n);
        await nothingLeft(w, given, project);
        if (answer === answers[0]) {
          const put = await w.plan("put-forward"); // no matter of the code either
          assert.match(put.out, /^saved=PRJ-4 on plots$/m, put.out + put.err);
          assert.deepEqual([...new Set(w.ran)].sort(), COMMANDS, "every command was run");
        }
        if (answer === "update it") continue; // the code is now what the first Mac has

        // The first Mac, which has the commit all of it was read at: it goes on from there, and what was read from older code is read again.
        const back = firstAgain(t, book);
        const had = versions(book).at(-1).text;
        fine(await back.plan("open"));
        assert.equal(back.spec(), had);
        const last = await play(back, "go on", given);
        assert.deepEqual(back.m.aside(), []);
        if ([own, gate].some((x) => /newer|gone/.test(x))) continue; // that code isn't on the first Mac
        assert.equal(last.asked, 0);
        assert.ok(!told(versions(book).at(-1).text).includes(WORDS["go on"]), "that it was read from older code is over");
        assert.match(versions(book).at(-1).text, /The fifth line of lib\/pay\.ts says: export const now = \(plot\) => version\(2\)/);
      }
    });
  }

  /** The question answered, before anything else is done. */
  async function settleThen(w, answer) {
    let asked = 0;
    for (let r = await w.run("status"); isQuestion(r); r = await w.run("status")) {
      asked += 1;
      assert.ok(asked < 3, r.out);
      if (answer === "update it" && asked === 1) {
        if (existsSync(join(w.m.HOME, "gate"))) git(join(w.m.HOME, "gate"), "fetch", "-q");
        (git(w.m.repo, "fetch", "-q"), git(w.m.repo, "reset", "-q", "--hard", "origin/main"));
      } else ((w.said = true), fine(await w.run("status", "", "--go-on", WORDS["go on"])));
    }
    return asked;
  }
});

test("one place knows which state of a project counts: nothing else reads the facts that were saved or shown last", () => {
  const scripts = join(SKILL, "scripts");
  const reads = readdirSync(scripts).filter((f) => f.endsWith(".mjs") && f !== "project-news.mjs").flatMap((f) => readFileSync(join(scripts, f), "utf8").split("\n").filter((l) => /\b(?:project|shown)\??\.facts\b|\bfacts\b[^=]*\}\s*=\s*[^=]*\b(?:project|shown)\b(?!\.sent\b)/.test(l)).map((l) => `${f}: ${l.trim()}`));
  // Two that take them whole and read nothing in them: the draft's digest, and whether a saved session has any.
  assert.deepEqual(reads.map((x) => x.slice(0, 40)), ["project-rules.mjs: return digest([asWrit", "project-rules.mjs: if (!isObject(v.draft"]);
});
