#!/usr/bin/env node
// What the board's harness should learn from this work, as candidates for
// `propose_harness_change`. It proposes nothing itself. See
// ../../_shared/harness-learning.md.
//
//   node harness-learn.mjs repeats --pr <number>   a kind of failure review
//       sent back twice, on this pull request or across the repo's last 30
//   node harness-learn.mjs kinds                   the kinds already in use there
//   node harness-learn.mjs conflict < <json>       a rule that contradicts
//       another, or the code: {"rule": {"number", "quote"},
//       "against": {"where", "quote"}, "body": "<new words>" | absent}
//
// `repeats` and `kinds` read the repo of the folder they run in; `--repo
// <owner/name>` names another. Prints JSON: a list for `repeats`, one object
// (or null) for `conflict`; `kinds` prints one a line. With no harness loaded:
// `[]`, `null` or `none yet`. It never fails its caller: when something
// can't be read it prints one `harness-learn: not checked: <why>` line and
// exits 0. The rules are in harness-rules.mjs; this gathers the inputs (`gh`,
// and the harness through harness-load.mjs, which reads LOGBOOK_BOARD).

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { conflictProposal, entryVersions, kindsInUse, repeatedFailures, reviewFindings } from "./harness-rules.mjs";

const exec = promisify(execFile);
const RECENT = 30;
// Tests stand in their own loader here.
const LOADER = process.env.HARNESS_LEARN_LOADER || join(dirname(fileURLToPath(import.meta.url)), "harness-load.mjs");

/** The files a reviewer works by: the core and the review stage. */
async function harness() {
  const files = await Promise.all(["core", "review"].map((t) => exec(process.execPath, [LOADER, t], { timeout: 15_000 })));
  return files.map((f) => f.stdout).join("\n");
}

async function gh(...args) {
  const { stdout } = await exec("gh", args, { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

const option = (argv, name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] || "" : null);

function repoArgs(argv) {
  const repo = option(argv, "--repo");
  if (repo === null) return [];
  if (!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_.][\w.-]*$/.test(repo)) throw new Error("--repo needs <owner/name>");
  return ["--repo", repo];
}

const recentPrs = (repo) => gh("pr", "list", ...repo, "--state", "all", "--limit", String(RECENT), "--json", "number,comments");

async function kinds(argv) {
  const [rules, prs] = await Promise.all([harness(), recentPrs(repoArgs(argv))]);
  return entryVersions(rules).size ? kindsInUse(reviewFindings(prs)) : [];
}

async function repeats(argv) {
  const pr = Number(option(argv, "--pr") || NaN);
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error("repeats needs --pr <number>");
  const repo = repoArgs(argv);
  const [rules, mine, recent] = await Promise.all([
    harness(),
    gh("pr", "view", String(pr), ...repo, "--json", "number,comments"),
    recentPrs(repo),
  ]);
  const others = recent.filter((p) => p.number !== pr).sort((a, b) => a.number - b.number);
  // Older pull requests first, so the newest send-backs are the ones kept as evidence.
  const prs = [...others.filter((p) => p.number < pr), mine, ...others.filter((p) => p.number > pr)];
  return repeatedFailures({ findings: reviewFindings(prs), harness: rules, pr });
}

async function conflict() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  return conflictProposal({ ...input, harness: await harness() });
}

const [command, ...argv] = process.argv.slice(2);
try {
  if (!["repeats", "kinds", "conflict"].includes(command)) throw new Error("say repeats, kinds or conflict");
  const out = await { repeats, kinds, conflict }[command](argv);
  if (command === "kinds") console.log(out.join("\n") || "none yet");
  else console.log(JSON.stringify(out, null, out === null || (Array.isArray(out) && !out.length) ? 0 : 2));
} catch (e) {
  const why = String((e && (e.stderr || e.message)) || e).trim().split("\n")[0].slice(0, 300);
  console.log(`harness-learn: not checked: ${why}`);
}
