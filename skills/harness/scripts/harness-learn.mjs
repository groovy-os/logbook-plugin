#!/usr/bin/env node
// What the board's harness should learn from this work, as candidates for
// `propose_harness_change`. It proposes nothing itself. See
// ../../_shared/harness-learning.md.
//
//   node harness-learn.mjs repeats --pr <number>   a kind of failure review
//       sent back twice, on this pull request or across the repo's last 30
//   node harness-learn.mjs conflict < <json>       a rule that contradicts
//       another, or the code: {"rule": {"number", "quote"},
//       "against": {"where", "quote"}, "body": "<new words>" | absent}
//
// Prints JSON: a list for `repeats`, one object (or null) for `conflict`. With
// no harness loaded: `[]` or `null`. It never fails its caller: when something
// can't be read it prints one `harness-learn: not checked: <why>` line and
// exits 0. The rules are in harness-rules.mjs; this gathers the inputs (`gh`,
// and the harness through harness-load.mjs, which reads LOGBOOK_BOARD).

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { conflictProposal, repeatedFailures, reviewFindings } from "./harness-rules.mjs";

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

async function repeats(argv) {
  const at = argv.indexOf("--pr");
  const pr = Number(at >= 0 ? argv[at + 1] : NaN);
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error("repeats needs --pr <number>");
  const [rules, mine, recent] = await Promise.all([
    harness(),
    gh("pr", "view", String(pr), "--json", "number,comments"),
    gh("pr", "list", "--state", "all", "--limit", String(RECENT), "--json", "number,comments"),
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
  if (command !== "repeats" && command !== "conflict") throw new Error("say repeats or conflict");
  const out = command === "repeats" ? await repeats(argv) : await conflict();
  console.log(JSON.stringify(out, null, out === null || (Array.isArray(out) && !out.length) ? 0 : 2));
} catch (e) {
  const why = String((e && (e.stderr || e.message)) || e).trim().split("\n")[0].slice(0, 300);
  console.log(`harness-learn: not checked: ${why}`);
}
