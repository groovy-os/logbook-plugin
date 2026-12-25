#!/usr/bin/env node
// What the board's harness should learn from this work, as candidates for
// `propose_harness_change`. It proposes nothing itself. See
// ../../_shared/harness-learning.md.
//
//   node harness-learn.mjs repeats --pr <number>   a kind of failure review
//       sent back twice, on this pull request or across the repo's last 30
//   node harness-learn.mjs kinds [--pr <number>]   the kinds already in use there
//   node harness-learn.mjs conflict < <json>       a rule that contradicts
//       another, or the code: {"rule": {"number", "quote"},
//       "against": {"where", "quote"}, "body": "<new words>" | absent}
//
// `repeats` and `kinds` read the repo of the folder they run in; `--repo
// <owner/name>` names another. Prints JSON: a list for `repeats`, one object
// (or null) for `conflict`; `kinds` prints one a line. With no harness loaded:
// `[]`, `null` or `none yet`, and a line on stderr, since a skill runs this only
// after its stage printed rules: the loader finds the person's key from the
// folder it runs in, so run this from the same one. `repeats` adds a line on stderr when the latest
// round has findings whose tag it can't read. It never fails its caller: when something
// can't be read it prints one `harness-learn: not checked: <why>` line and
// exits 0. The rules are in harness-rules.mjs; this gathers the inputs (`gh`,
// and the harness through harness-load.mjs, which reads LOGBOOK_BOARD).

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { conflictProposal, entryVersions, kindsInUse, repeatedFailures, reviewFindings, untaggedFindings } from "./harness-rules.mjs";

const exec = promisify(execFile);
const RECENT = 30;
// Tests stand in their own loader here.
const LOADER = process.env.HARNESS_LEARN_LOADER || join(dirname(fileURLToPath(import.meta.url)), "harness-load.mjs");

/** The files a reviewer works by: the core and the review stage. */
async function harness() {
  const files = await Promise.all(["core", "review"].map((t) => exec(process.execPath, [LOADER, t], { timeout: 15_000 })));
  const text = files.map((f) => f.stdout).join("\n");
  if (!entryVersions(text).size)
    console.error("harness-learn: no harness loaded in this folder, so nothing was checked. Run it from the folder your stage loaded in.");
  return text;
}

async function gh(...args) {
  const { stdout } = await exec("gh", args, { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

/** `--pr <number>` and `--repo <owner/name>`; anything else is refused, so a typo never reads another repo. */
function options(argv) {
  let pr = null;
  let repo = [];
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1] || "";
    if (argv[i] === "--pr") {
      if (!/^[1-9]\d{0,8}$/.test(value)) throw new Error("--pr needs <number>");
      pr = Number(value);
    } else if (argv[i] === "--repo") {
      if (!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_.][\w.-]*$/.test(value)) throw new Error("--repo needs <owner/name>");
      repo = ["--repo", value];
    } else throw new Error(`unknown argument ${argv[i]}`);
  }
  return { pr, repo };
}

/** The repo's recent pull requests, oldest first (so the newest send-backs are the ones kept as evidence), and this one. */
async function pullRequests({ pr, repo }) {
  const [mine, recent] = await Promise.all([
    pr === null ? null : gh("pr", "view", String(pr), ...repo, "--json", "number,comments"),
    gh("pr", "list", ...repo, "--state", "all", "--limit", String(RECENT), "--json", "number,comments"),
  ]);
  const all = [...recent.filter((p) => p.number !== pr), ...(mine ? [mine] : [])].sort((a, b) => a.number - b.number);
  return { all, mine };
}

async function kinds(argv) {
  const [rules, prs] = await Promise.all([harness(), pullRequests(options(argv))]);
  return entryVersions(rules).size ? kindsInUse(reviewFindings(prs.all)) : [];
}

async function repeats(argv) {
  const opts = options(argv);
  if (opts.pr === null) throw new Error("repeats needs --pr <number>");
  const [rules, prs] = await Promise.all([harness(), pullRequests(opts)]);
  const missed = entryVersions(rules).size ? untaggedFindings(prs.mine) : null;
  if (missed)
    console.error(`harness-learn: ${missed.untagged} of ${missed.of} Must fix findings in round ${missed.round} have no tag it can read, so no repeat of them is found. A tag is [kind: <slug>] or [kind: <slug> · rule #9] at the end of a line.`);
  return repeatedFailures({ findings: reviewFindings(prs.all), harness: rules, pr: opts.pr });
}

async function conflict(argv) {
  if (argv.length) throw new Error("conflict takes its JSON on stdin");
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
