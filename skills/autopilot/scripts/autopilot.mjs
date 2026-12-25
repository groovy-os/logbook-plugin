#!/usr/bin/env node
// What logbook:autopilot asks while it works. No dependencies, no network,
// nothing written: it reads its arguments and the clock.
//
//   next    where the run goes on, from what the newest reply said:
//             next=   one of the words SKILL.md explains, and why=
//             code=   yes when code may change now
//             store=  yes when a version of the plan may be stored now
//             rules=  the harness stage to have loaded
//             steps=  the file that says how
//             page=   the skill's own page, for a session that lost it
//           No plan on the log:  --no-plan --gate yes|no  (the reply has plan_gate)
//           A plan:              --approval <a> --count <plan.stages>
//                                --stages <key=state,key=state,key…> --written-at <time>
//           When it applies:     --person-asked-at <time> (with --decided-at <time> on an
//                                approved plan), --note-changes-scope, --review-open,
//                                --round-unread, --no-plan-tools
//   size    what a log of this size needs; the larger, when given two
//   review  what follows a verdict, and the state to report
//   wait    sleeps one interval, then do=report, or do=last-report at the limit;
//           --until <time> goes on with a wait that was cut off
//
// Exit codes: 0 answered, 3 the arguments can't be read (nothing on stdout).
// The rules are in autopilot-rules.mjs.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterReview, nextStep, parseStages, sizeNeeds, STEPS_FILE, waitFor, waitUntil } from "./autopilot-rules.mjs";

const USAGE = `usage:
  node autopilot.mjs next --no-plan --gate <yes|no> [--no-plan-tools]
  node autopilot.mjs next --approval <approval> --count <number> --stages <key=state,…> --written-at <time>
                          [--person-asked-at <time> --decided-at <time>] [--note-changes-scope]
                          [--review-open] [--round-unread] [--no-plan-tools]
  node autopilot.mjs size <S|M|L|XL> [<S|M|L|XL>]
  node autopilot.mjs review --verdict <ready|changes> --reviews <number> --checks <ok|red> [--left-only]
  node autopilot.mjs wait --since <time|now> [--until <time>]`;

const SKILL_DIR = fileURLToPath(new URL("..", import.meta.url));

class Unreadable extends Error {}

/** The flags named, those of `bare` without a value; anything else is refused, so a misspelt flag never changes the answer. */
function flags(args, valued, bare = []) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (bare.includes(name)) out[name] = true;
    else if (!valued.includes(name)) throw new Unreadable(`"${name}" is not an argument here`);
    else if (i + 1 < args.length && !args[i + 1].startsWith("--")) out[name] = args[++i];
    else throw new Unreadable(`${name} needs a value`);
  }
  return out;
}

const print = (lines) => process.stdout.write(Object.entries(lines).map(([k, v]) => `${k}=${v}\n`).join(""));
const yes = (v) => (v ? "yes" : "no");

function next(args) {
  const PLAN = ["--approval", "--count", "--stages", "--written-at"];
  const f = flags(args, [...PLAN, "--gate", "--person-asked-at", "--decided-at"], ["--no-plan", "--no-plan-tools", "--note-changes-scope", "--review-open", "--round-unread"]);
  const given = PLAN.filter((name) => f[name] !== undefined);
  if (f["--no-plan"] ? given.length : given.length < PLAN.length) throw new Unreadable(`say --no-plan, or give all of ${PLAN.join(", ")}`);
  if (f["--no-plan"] && !["yes", "no"].includes(f["--gate"])) throw new Unreadable("--gate says whether the reply carries plan_gate: yes or no");
  if (f["--approval"] === "approved" && f["--person-asked-at"] !== undefined && f["--decided-at"] === undefined) throw new Unreadable("--decided-at is needed too: what a person asked before they approved the plan is part of what they approved");
  const plan = f["--no-plan"] ? null : { approval: f["--approval"], count: Number(f["--count"]), stages: parseStages(f["--stages"]), writtenAt: f["--written-at"], decidedAt: f["--decided-at"] };
  const a = nextStep({
    plan,
    planTools: !f["--no-plan-tools"],
    gate: f["--gate"] === "yes",
    personAskedAt: f["--person-asked-at"],
    noteChangesScope: Boolean(f["--note-changes-scope"]),
    reviewOpen: Boolean(f["--review-open"]),
    roundUnread: Boolean(f["--round-unread"]),
  });
  print({
    next: a.next,
    why: a.why,
    code: yes(a.code),
    store: yes(a.store),
    rules: a.rules,
    steps: join(SKILL_DIR, a.steps),
    page: `${join(SKILL_DIR, STEPS_FILE.page)} (read it again now if this session was resumed or compacted since you last did)`,
  });
}

function size(args) {
  const needs = sizeNeeds(...args);
  if (!needs) throw new Unreadable("no size it knows: work it out from the brief, and take the larger when unsure");
  print(needs.refused ? { size: needs.size, refused: "yes" } : { size: needs.size, plan: needs.plan, critique: yes(needs.critique) });
}

function review(args) {
  const f = flags(args, ["--verdict", "--reviews", "--checks"], ["--left-only"]);
  if (f["--reviews"] === undefined) throw new Unreadable("--reviews is how many verdicts there are so far, this one included");
  if (!["ok", "red"].includes(f["--checks"])) throw new Unreadable("--checks is red when a check is red because of this change, else ok: read them first");
  const answer = afterReview({ verdict: f["--verdict"], reviews: Number(f["--reviews"]), leftOnly: Boolean(f["--left-only"]), checksRed: f["--checks"] === "red" });
  if (!answer) throw new Unreadable("--verdict is ready or changes; with neither there was no review, so start a new reviewer");
  print(answer);
}

async function wait(args) {
  const f = flags(args, ["--since", "--until"]);
  const now = Date.now();
  const since = f["--since"] === "now" ? now : Date.parse(f["--since"] ?? "");
  const end = f["--until"] === undefined ? undefined : Date.parse(f["--until"]);
  if (Number.isNaN(since)) throw new Unreadable("--since needs a time, such as the reply's plan.written_at, or now");
  if (Number.isNaN(end)) throw new Unreadable("--until needs the time an earlier wait printed");
  const { until, then } = waitFor({ since, now, until: end });
  print({ since: new Date(since).toISOString(), until: new Date(until).toISOString() });
  await waitUntil(until);
  print({ do: then });
}

const COMMANDS = { next, size, review, wait };

const [command, ...rest] = process.argv.slice(2);
try {
  if (!Object.hasOwn(COMMANDS, command ?? "")) throw new Unreadable(command ? `"${command}" is not a command` : "no command");
  await COMMANDS[command](rest);
} catch (e) {
  process.stderr.write(e instanceof Unreadable ? `autopilot: ${e.message}\n${USAGE}\n` : `autopilot: ${e.message}\n`);
  process.exitCode = 3;
}
