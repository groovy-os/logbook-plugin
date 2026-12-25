#!/usr/bin/env node
// Two questions logbook:autopilot asks while it works. No dependencies, no
// network, nothing written: it reads its arguments and the clock.
//
//   node autopilot.mjs next --no-plan
//   node autopilot.mjs next --approval <a> --stages <key=state,key=state,key…>
//                           [--written-at <time>] [--sent-back-at <time>]
//        where the run goes on, from what a report_run reply said: `next=` (one
//        of the words SKILL.md explains) and `why=`.
//
//   node autopilot.mjs wait --since <when the waiting version was written>
//        sleeps one interval, then prints `do=report`, or `do=last-report` when
//        the wait's limit is reached. It asks Logbook nothing.
//
// Exit codes: 0 answered, 3 the arguments can't be read (nothing on stdout).
// The rules are in autopilot-rules.mjs.

import { nextStep, parseStages, waitFor, waitUntil } from "./autopilot-rules.mjs";

const USAGE = `usage:
  node autopilot.mjs next --no-plan
  node autopilot.mjs next --approval <approval> --stages <key=state,…> [--written-at <time>] [--sent-back-at <time>]
  node autopilot.mjs wait --since <time>`;

class Unreadable extends Error {}

/** `--name value` pairs and `--no-plan`; anything else is refused, so a misspelt flag never changes the answer. */
function flags(args, known) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (!known.includes(name)) throw new Unreadable(`"${name}" is not an argument here`);
    if (name === "--no-plan") out[name] = true;
    else if (i + 1 < args.length && !args[i + 1].startsWith("--")) out[name] = args[++i];
    else throw new Unreadable(`${name} needs a value`);
  }
  return out;
}

async function main([command, ...rest]) {
  if (command === "next") {
    const f = flags(rest, ["--no-plan", "--approval", "--stages", "--written-at", "--sent-back-at"]);
    const hasPlan = f["--approval"] !== undefined && f["--stages"] !== undefined;
    if (f["--no-plan"] ? Object.keys(f).length > 1 : !hasPlan) throw new Unreadable("say --no-plan, or give the plan's --approval and --stages");
    const plan = f["--no-plan"] ? null : { approval: f["--approval"], stages: parseStages(f["--stages"]), writtenAt: f["--written-at"] };
    const { next, why } = nextStep({ plan, sentBackAt: f["--sent-back-at"] });
    process.stdout.write(`next=${next}\nwhy=${why}\n`);
    return;
  }
  if (command === "wait") {
    const since = Date.parse(flags(rest, ["--since"])["--since"] ?? "");
    if (Number.isNaN(since)) throw new Unreadable("--since needs the time the waiting version was written, as the reply's plan.written_at gives it");
    const { until, then } = waitFor({ since, now: Date.now() });
    process.stdout.write(`until=${new Date(until).toISOString()}\n`);
    await waitUntil(until);
    process.stdout.write(`do=${then}\n`);
    return;
  }
  throw new Unreadable(command ? `"${command}" is not a command` : "no command");
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(e instanceof Unreadable ? `autopilot: ${e.message}\n${USAGE}\n` : `autopilot: ${e.message}\n`);
  process.exitCode = 3;
});
