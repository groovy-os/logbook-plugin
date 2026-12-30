// The rules of a project's research without a repository: the reading limit, what
// counts as a secret, which statements are read twice, and what fits a note.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { COMMON, HISTORY, LIMITS, READER_CHARS, TIERS, checkReport, fileKind, layOut, looksSecret, notesOf, placeOf, readResearch, sampleOf, specText, summaryOf } from "../research-rules.mjs";
import { NOTES_MAX } from "../draft-rules.mjs";

const own = (files) => ({ repo: "acme/plots", commit: "c".repeat(40), files: new Map(files.map((f) => [f, { oid: f.padEnd(40, "0") }])), modules: [], dirty: new Set(), loose: [], search: () => [] });
const lay = (n) => {
  const ids = Array.from({ length: n }, (_, i) => `p${i + 1}`);
  const repo = own(ids.map((id) => `${id}/a.ts`));
  return layOut({ words: ["plot"], titles: ["garden"], nodes: [], parts: ids.map((id) => ({ id, title: id, repo: null, paths: [`${id}/`] })) }, { map: null, source: () => repo});
};

describe("the reading limit", () => {
  for (const [parts, tier, readers, each] of [
    [0, "small", 0, 15], [1, "small", 1, 15], [3, "small", 3, 15], [5, "small", 5, 10],
    [6, "middle", 6, 12], [10, "middle", 10, 9],
    [11, "large", 11, 12], [14, "large", 14, 10], [40, "large", 14, 10],
  ]) {
    test(`${parts} parts: ${tier}, ${readers} readers and one for the history, ${each} files each`, () => {
      const plan = lay(parts);
      const sent = plan.parts.filter((p) => !p.gap);
      const { total } = TIERS.find((t) => t.name === tier);
      assert.deepEqual([plan.tier, sent.length - 1, plan.each, plan.found], [tier, readers, each, parts]);
      assert.equal(sent[0].id, HISTORY);
      assert.ok(plan.each * sent.length <= total, "all of them together stay within the total");
      assert.equal(plan.parts.filter((p) => /^over the limit/.test(p.gap)).length, parts - readers);
    });
  }
});

test("what stands next to the picked parts gets at most four readers: the areas with the most edges, and the others together", () => {
  const areas = ["a", "b", "c", "d", "e", "f"];
  const map = new Map([{ id: "hub", title: "Hub", paths: ["hub.ts"] }, ...areas.flatMap((x, i) => Array.from({ length: 6 - i }, (_, n) => ({ id: `${x}${n}`, title: `${x}${n}`, feature: x, paths: [`${x}/${n}.ts`], uses: [{ to: "hub", how: "calls" }] })))].map((n) => [n.id, n]));
  const repo = own([...map.values()].flatMap((n) => n.paths));
  const near = (some) => layOut({ words: ["plot"], titles: ["garden"], nodes: ["hub"], parts: [] }, { map: new Map([...map].filter(([id]) => id === "hub" || some.includes(id[0]))), source: () => repo}).parts.filter((p) => p.kind === "near");
  assert.deepEqual(near(areas).map((p) => [p.id, p.files]), [["near-a", 6], ["near-b", 5], ["near-c", 4], ["near-others", 6]]);
  assert.deepEqual(near(["a", "b", "c", "d"]).map((p) => p.id), ["near-a", "near-b", "near-c", "near-d"]);
  assert.deepEqual(near(["f"])[0].edges, ["f0 calls hub"]);
});

test("a word that is everywhere points at no file outside the parts", () => {
  const repo = own(Array.from({ length: COMMON + 1 }, (_, i) => `x/${i}.ts`));
  const all = [...repo.files.keys()];
  const plan = (n) => layOut({ words: ["plot"], titles: ["garden"], nodes: [], parts: [] }, { map: null, source: () => ({ ...repo, search: () => all.slice(0, n) }) });
  assert.deepEqual([plan(COMMON).outside[0].hit, plan(COMMON + 1).outside[0].hit], [[["x", COMMON]], []]);
});

test("what looks like a secret, in the forms people have, and what doesn't", () => {
  // Put together here, so that no scanner takes this file for a leak.
  const j = (...x) => x.join("");
  for (const s of [
    j("sk_", "live_51HxYzAbCdEfGhIjKlMn"), j("AK", "IAIOSFODNN7EXAMPLE"), j("gh", "p_16C7e42F292c6912E7710c838347Ae178B4a"), j("xox", "b-123456789012-abcdefGHIJKL"), j("eyJ", "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"),
    j("-----BEGIN ", "PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END ", "PRIVATE KEY-----"),
    j("postgres://plots:", "hunter22@db.acme.test/plots"), j("redis://:", "p4ssw0rd@cache:6379"), j("https://ana:", "tok3nvalue@git.acme.test/x"),
    j("Authorization: Bearer ", "abcDEF1234567890ghijkl"), j("whsec_", "5f2d8c1b9a7e4d3c2b1a0f9e"), j("lgbk_", "x7Kp2QmZ9rT4vW8yB3nC6dF1"), j("SG.", "aB3dE5fG7hI9jK1lM3nO5p.", "qR7sT9uV1wX3yZ5aB7cD9eF1gH3iJ5kL7mN9oP1qR3s"),
    j("PAYMENTS_SECRET=", "s3cr3tvalue"), j('password: "', 'Winter2026!"'), j("db_password = ", "tr0ub4dor&3"), j("DATABASE_PASSWORD=", "correcthorse"), j("SMTP_PASS=", "correcthorse"), j("DB_PASS=", "hunter2"), j('pass: "', 'hunter22x"'), j("pass = '", "Winter2026!'"), j('smtpPass: "', 'hunter22x"'), j("SMTP_PASS: ", "hunter22"), j('"db_pass": "', 'hunter22x"'), j("api_key: ", "8f14e45fceea167a5a36dedd4bea2543"),
    j("AccountKey=", "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1"), j("hooks.slack.com/services/", "T00000000/B00000000/XXXXXXXXXXXXXXXX"), j("Zx9", "Kq2LmN8vB4tR7wY1pS6dF3gH5jC0aE"),
    j("GATE_ID = ", '"7Tq2', 'LmN8vB4tR7wYz3Hd"'), j("7Tq2", "LmN8vB4tR7wY"),
  ]) {
    assert.ok(looksSecret(s), s.slice(0, 12));
    assert.ok(looksSecret(`the key is ${s} and it is used here`), s.slice(0, 12));
  }
  for (const s of [
    "const token = req.headers.authorization", "password: hashOf(input.password)", "PAYMENTS_SECRET is read in lib/pay.ts", "process.env.STRIPE_SECRET_KEY", "api_key: string", "tokens: 100000",
    'DATABASE_URL="postgres://$USER:$PASSWORD@localhost/plots"', "https://acme.test:8080/a@b", "8e7d6dfd8fb1dbeb663f96fad6cfdefc08b28050", "3f2a9c1e-7b4d-4e8f-a1b2-c3d4e5f60718", "a".repeat(60), "lib/plots/ThisIsAVeryLongFileNameForAComponentOfThePage2026Page.tsx",
    "skills-that-are-written-with-hyphens-and-20-numbers", "the bearer of the plot", "SECRET_ASSIGNMENT = /x/g", "token: null, passwordResetAt: null",
    "BYPASS_CACHE=enabled1", "COMPASS_MODE=north2026", "PASSES=4183of4183", "the tests pass: 4183 of 4183", "last pass: 2026-12-29T10:00", "first pass: lib/plots2.ts", 'pass: "skipped it"', "smtpPass: string", "SMTP_PASS=$SECRET_PASS1", "const pass = check(plot1)", "compass: north2026x",
    "renderPlots2026Table", "useOAuth2ForGarden1", "sha256OfEveryPlot",
  ]) assert.ok(!looksSecret(s), s);
});

test("which files no reader opens: those that hold secrets, and those nobody wrote", () => {
  const of = (kind) => (f) => fileKind(f) === kind;
  for (const f of [".env", "app/.env.local", ".env.production", "keys/apns.p8", "id_rsa", "deploy.pem", ".npmrc", "config/credentials.json"]) assert.ok(of("closed")(f), f);
  for (const f of ["package-lock.json", "logo.PNG", "a/node_modules/b/c.js", "yarn.lock", "x.min.js"]) assert.ok(of("skipped")(f), f);
  for (const f of [".env.example", "lib/env.ts", "lib/key.ts", "docs/lock.md", "a b/ü.ts", ".github/workflows/test.yml"]) assert.ok(of("read")(f), f);
});

test("a place is a file and a line, or a few", () => {
  assert.deepEqual(placeOf("./lib/a b.ts:3-9"), { path: "lib/a b.ts", from: 3, to: 9 });
  assert.deepEqual(placeOf("a:1:2"), { path: "a:1", from: 2, to: 2 });
  for (const x of ["lib/a.ts", "lib/a.ts:0", "lib/a.ts#L3", ":3", "", null]) assert.equal(placeOf(x), null, String(x));
  const lines = Array.from({ length: 90 }, (_, i) => `line number ${i + 1}`);
  const look = { lines: () => lines, files: { get: () => ({ oid: "0".repeat(40) }) }, search: () => [] };
  const at = (at) => checkReport({ read: ["a.ts"], facts: [{ text: "x", at, says: "line number 7" }] }, { id: "a", kind: "paths" }, look, 5);
  assert.match(at("a.ts:1-80").errors[0], /80 lines are no place/);
  assert.deepEqual(at("a.ts:5-9").report.facts[0].at, "a.ts:5-9");
});

/** The repository of that state, for what is counted in it. */
const source = () => own(["lib/a.ts"]);
/** A state with one part of `n` statements. */
const state = (n, over = {}) => {
  const facts = Array.from({ length: n }, (_, i) => ({ id: `${(i * 7919 + 13).toString(16).padStart(8, "0")}`, text: `Statement ${i + 1} ${"about the plots ".repeat(12)}`, at: `lib/a.ts:${i + 1}`, ...(i === n - 1 && { must: true }) }));
  const part = { id: "a", title: "Plots", kind: "paths", repo: null, paths: ["lib/"], digest: "d", gap: "", files: 1, closed: [], modules: [], dirty: [], loose: [] };
  return { given: { words: ["plot"], titles: ["garden"], nodes: [], parts: [] }, words: [], repo: "acme/plots", commit: "c".repeat(40), tier: "small", each: 15, found: 1, parts: [part], reports: { a: { digest: "d", commit: "c".repeat(40), read: [], facts, open: [], not_opened: [], over: [], part: { paths: ["lib/"], files: 1, closed: [], modules: [] } } }, started: {}, checked: {}, skipped: {}, lost: [], outside: [{ repo: null, gap: "", hit: [], other: [] }], summary: "Short.", ...over };
};

test("the sample: one in eight, at least one and at most three, the same whatever the order they came in", () => {
  for (const [n, picked] of [[1, 1], [8, 1], [9, 2], [17, 3], [30, 3]]) assert.equal(sampleOf(state(n), source).length, picked, String(n));
  const s = state(20);
  const ids = sampleOf(s, source).map((x) => x.fact.id);
  s.reports.a.facts.reverse();
  assert.deepEqual(sampleOf(s, source).map((x) => x.fact.id), ids);
});

test("a note holds as many whole statements as fit, what must hold first, and says where the others are", () => {
  const [{ notes }] = notesOf(state(30));
  assert.ok(notes.length <= NOTES_MAX && notes.length > NOTES_MAX - 300);
  assert.match(notes, /^Must hold: Statement 30 /);
  const told = notes.match(/Statement \d+ /g).length;
  assert.ok(notes.endsWith(` The other ${30 - told} are in codebase-research.md.`));
  assert.ok(!notesOf(state(2))[0].notes.includes("The other"));
});

test("the summary people get fits, however many parts there are and however long their names", () => {
  const s = state(1);
  const files = Array.from({ length: 12_000 }, (_, i) => `lib/${i}.ts`);
  s.reports.a.read = files.slice(0, 11_000).map((path) => ({ path, spans: [[1, 2]] }));
  s.parts.push(...Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, title: "A very long name of a part of the code ".repeat(3), kind: "paths", repo: null, paths: ["lib/"], digest: "e", gap: "over the limit" })));
  const told = summaryOf(s, () => own(files), "x".repeat(LIMITS.summary));
  assert.match(told, /x Of the 12,000 files this could touch, 11,000 were opened \(11,000 only in part\), and 1 of 41 parts were looked into\. Not looked into: "A very long name of a part of…" and 39 more\.$/);
  assert.ok(told.length <= 500, String(told.length));
});

test("the record: whatever a statement holds, it comes back as it was, and anything else is no record", () => {
  const s = state(1);
  s.reports.a.facts[0].text = 'It says "a\\nb" `x` \u2028 {"codebase_research":1, and ## Not covered';
  s.given.parts = [{ id: "a", title: "Plots", repo: null, checkout: "/Users/ana/plots", paths: ["lib/"] }];
  const text = specText(s, source, { title: "Rent", ref: "PRJ-4", gaps: [], at: "2026-12-29T00:00:00Z" });
  assert.deepEqual(readResearch(text).reports.a, s.reports.a);
  assert.ok(!text.includes("/Users/ana"));
  for (const x of [null, "", "# x", '{"codebase_research":1,', '{"codebase_research":1,"parts":[]}', text.replace('"given":', '"taken":')]) assert.equal(readResearch(x), null);
});

test("the most a reader reads is a number each, in one place", () => {
  assert.deepEqual([READER_CHARS, ...TIERS.map((t) => [t.name, t.upTo, t.readers, t.files, t.total])], [150_000, ["small", 5, 5, 15, 60], ["middle", 10, 10, 12, 100], ["large", Infinity, 14, 12, 150]]);
});
