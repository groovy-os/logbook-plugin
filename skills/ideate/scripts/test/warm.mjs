// A process that runs the script for one command after another. Starting Node,
// loading fetch and ending again cost four times what a command does, and the
// generated tests run hundreds. Each command has the script anew, with its own
// arguments, folder, home and input. Every other test starts the script as a
// session does.

import { Readable } from "node:stream";

let input = "";
let out = "";
let err = "";
Object.defineProperty(process, "stdin", { get: () => input });
process.stdout.write = (x, done) => ((out += x), done?.(), true);
process.stderr.write = (x) => ((err += x), true);

let n = 0;
process.on("message", async (job) => {
  [input, out, err] = [Readable.from(Buffer.from(job.input), { objectMode: false }), "", ""];
  for (const k of Object.keys(process.env)) if (!(k in job.env)) delete process.env[k];
  Object.assign(process.env, job.env);
  process.chdir(job.cwd);
  process.argv.splice(1, Infinity, job.script, ...job.args);
  await import(`${job.script}?${(n += 1)}`);
  process.send({ code: process.exitCode, out, err });
});
process.on("disconnect", () => process.exit());
