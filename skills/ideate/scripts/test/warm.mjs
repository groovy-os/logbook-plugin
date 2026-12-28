// A process that runs the script for one command after another. Starting Node,
// loading fetch and ending again cost four times what a command does, and the
// generated tests run hundreds. Each command has the script anew, with its own
// arguments, folder, home and input. Every other test starts the script as a
// session does.

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const read = fs.readFileSync;
let input = "";
let out = "";
let err = "";
fs.readFileSync = (file, ...rest) => (file === 0 ? input : read(file, ...rest));
syncBuiltinESMExports();
process.stdout.write = (x) => ((out += x), true);
process.stderr.write = (x) => ((err += x), true);

let n = 0;
process.on("message", async (job) => {
  [input, out, err] = [job.input, "", ""];
  for (const k of Object.keys(process.env)) if (!(k in job.env)) delete process.env[k];
  Object.assign(process.env, job.env);
  process.chdir(job.cwd);
  process.argv.splice(1, Infinity, job.script, ...job.args);
  await import(`${job.script}?${(n += 1)}`);
  process.send({ code: process.exitCode, out, err });
});
process.on("disconnect", () => process.exit());
