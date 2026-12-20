#!/usr/bin/env node
// The security findings folder on the person's machine: where it is, a new
// run's folder, and merging a finished run into the kept list. No dependencies.
//
//   node security-store.mjs dir --server <origin> --board <slug>
//       print the board's findings folder; writes nothing
//   node security-store.mjs new-run --server <origin> --board <slug> --source <source>
//       make a new run's folder (0700) and print its path
//   node security-store.mjs merge <run folder> [--json]
//       check the run's files and merge it into findings.json beside runs/
//
// Every command takes --home <dir> (default $HOME): the folder that holds
// .logbook/. The findings folder is <home>/.logbook/security/<server host>/<board>/.
//
// Exit codes: 0 done (a run merged before is "already merged", nothing
// written), 1 refused (an invalid or newer-format file, a folder inside a git
// working tree, a run folder in the wrong place; nothing written), 3 could not
// run. The format is in ../references/security-findings.md; every rule is in
// security-rules.mjs.
//
// It never reads or writes triage.json: that file is the person's.

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  KEPT_FILE,
  RUN_FILES,
  SOURCE_RE,
  checkCoverage,
  checkKept,
  checkNotes,
  checkRun,
  checkRunFindings,
  emptyKept,
  mergeRun,
  newRunId,
  placeRun,
  serializeKept,
  storePath,
} from "./security-rules.mjs";

const USAGE = `usage:
  node security-store.mjs dir --server <origin> --board <slug> [--home <dir>]
  node security-store.mjs new-run --server <origin> --board <slug> --source <source> [--home <dir>]
  node security-store.mjs merge <run folder> [--json] [--home <dir>]`;

class CannotRun extends Error {}
class Refused extends Error {}

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const LOCK = ".merge.lock";
const LOCK_STALE_MS = 120_000;
const LOCK_WAIT_MS = 10_000;

function parseArgs(args, flags) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    const name = a.startsWith("--") ? (eq > 0 ? a.slice(2, eq) : a.slice(2)) : null;
    if (name === null) out._.push(a);
    else if (flags.bool.includes(name)) out[name] = true;
    else if (flags.value.includes(name)) {
      if (eq > 0) out[name] = a.slice(eq + 1);
      else if (i + 1 < args.length) out[name] = args[++i];
      else throw new CannotRun(`--${name} needs a value\n${USAGE}`);
    } else throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
  }
  return out;
}

function homeOf(opts) {
  const h = opts.home || process.env.HOME || homedir();
  if (!isAbsolute(h)) throw new CannotRun(`the home folder must be an absolute path: ${h}`);
  return existsSync(h) ? realpathSync(h) : resolve(h);
}

/** The git working tree holding `dir` (or its nearest existing parent), or null. */
function gitTree(dir) {
  let d = resolve(dir);
  for (;;) {
    try {
      lstatSync(join(d, ".git"));
      return d;
    } catch {
      // not here
    }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function refuseGitTree(dir) {
  const top = gitTree(dir);
  if (top)
    throw new Refused(
      `${dir} is inside the git working tree ${top}. Security findings never go into a repo; ` +
        `point --home (or $HOME) at a folder outside any repo. Nothing written.`,
    );
}

/**
 * Make `dir` and its missing parents under the home folder, each 0700. Folders
 * from .logbook/security down are tightened to 0700 when they exist; .logbook
 * itself is shared with the other skills and is left as it is.
 */
function makeDirs(home, dir) {
  const own = join(home, ".logbook", "security");
  const rel = dir.slice(home.length).split(sep).filter(Boolean);
  let d = home;
  for (const part of rel) {
    d = join(d, part);
    if (!existsSync(d)) mkdirSync(d, { mode: DIR_MODE });
    if (d === own || d.startsWith(own + sep)) chmodSync(d, DIR_MODE);
  }
}

/** Write a whole file: a temporary file beside it, 0600, synced, then renamed over it. */
function writeWhole(path, text) {
  const tmp = join(dirname(path), `.${path.split(sep).pop()}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  let fd = null;
  try {
    fd = openSync(tmp, "wx", FILE_MODE);
    writeSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmp, FILE_MODE);
    renameSync(tmp, path);
  } catch (e) {
    if (fd !== null) closeSync(fd);
    rmSync(tmp, { force: true });
    throw new CannotRun(`cannot write ${path}: ${e.code ?? e.message}`);
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** One merge at a time per folder: a lock file, taken over when it is older than two minutes. */
function lock(store) {
  const path = join(store, LOCK);
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(path, "wx", FILE_MODE));
      return () => rmSync(path, { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw new CannotRun(`cannot lock ${store}: ${e.code ?? e.message}`);
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) {
        rmSync(path, { force: true });
        continue;
      }
    } catch {
      continue;
    }
    if (Date.now() > until) throw new CannotRun(`another merge into ${store} is running (${LOCK}); try again`);
    sleep(100);
  }
}

const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

/** Tighten a run folder the scanner wrote: folders 0700, files 0600. */
function tighten(dir) {
  chmodSync(dir, DIR_MODE);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) tighten(p);
    else if (e.isFile()) chmodSync(p, FILE_MODE);
  }
}

function storeDir(opts) {
  if (!opts.server) throw new CannotRun(`--server is required\n${USAGE}`);
  if (!opts.board) throw new CannotRun(`--board is required\n${USAGE}`);
  let parts;
  try {
    parts = storePath(opts.server, opts.board);
  } catch (e) {
    throw new CannotRun(e.message.startsWith("not a board") ? e.message : `not a server origin: ${JSON.stringify(opts.server)}`);
  }
  const home = homeOf(opts);
  return { home, store: join(home, ...parts) };
}

function dir(args) {
  const opts = parseArgs(args, { bool: [], value: ["server", "board", "home"] });
  if (opts._.length) throw new CannotRun(`unexpected argument ${JSON.stringify(opts._[0])}\n${USAGE}`);
  process.stdout.write(`${storeDir(opts).store}\n`);
  return 0;
}

function newRun(args) {
  const opts = parseArgs(args, { bool: [], value: ["server", "board", "source", "home"] });
  if (opts._.length) throw new CannotRun(`unexpected argument ${JSON.stringify(opts._[0])}\n${USAGE}`);
  if (!SOURCE_RE.test(opts.source || "")) throw new CannotRun(`--source must be lower-case letters, digits, \`.\` or \`-\`\n${USAGE}`);
  const { home, store } = storeDir(opts);
  refuseGitTree(store);
  const id = newRunId(new Date().toISOString(), opts.source, randomBytes(2).toString("hex"));
  const run = join(store, "runs", id);
  makeDirs(home, join(store, "runs"));
  mkdirSync(run, { mode: DIR_MODE });
  chmodSync(run, DIR_MODE);
  process.stdout.write(`${run}\n`);
  return 0;
}

function merge(args) {
  const opts = parseArgs(args, { bool: ["json"], value: ["home"] });
  if (opts._.length !== 1) throw new CannotRun(`merge needs one run folder\n${USAGE}`);
  const home = homeOf(opts);
  const given = resolve(opts._[0]);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new CannotRun(`no run folder at ${given}`);
  const runDir = realpathSync(given);
  const place = placeRun(runDir.split(sep), home.split(sep));
  if (place.error) throw new Refused(`${place.error} (home is ${home}); got ${runDir}`);
  const store = dirname(dirname(runDir));
  refuseGitTree(store);

  // Check every file of the run before anything is written.
  const errors = [];
  const runText = readIf(join(runDir, RUN_FILES.run));
  const findingsText = readIf(join(runDir, RUN_FILES.findings));
  if (runText === null) errors.push(`${RUN_FILES.run}: missing`);
  if (findingsText === null) errors.push(`${RUN_FILES.findings}: missing (an empty file is a run that found nothing)`);
  const run = runText === null ? null : checkRun(runText, { folder: place.runId });
  const found = findingsText === null ? null : checkRunFindings(findingsText);
  if (run) errors.push(...run.errors);
  // A newer run.json speaks for every file in the folder: say only that.
  if (!run || !run.errors.some((e) => e.includes("newer version"))) {
    if (found) errors.push(...found.errors);
    const cov = readIf(join(runDir, RUN_FILES.coverage));
    if (cov !== null) errors.push(...checkCoverage(cov).errors);
    const notes = readIf(join(runDir, RUN_FILES.notes));
    if (notes !== null) errors.push(...checkNotes(notes).errors);
  }
  if (errors.length) throw new Refused(`run ${place.runId} not merged:\n  ${errors.join("\n  ")}`);

  makeDirs(home, join(store, "runs"));
  tighten(runDir);
  const unlock = lock(store);
  try {
    const keptPath = join(store, KEPT_FILE);
    const keptText = readIf(keptPath);
    let kept = emptyKept();
    if (keptText !== null) {
      const k = checkKept(keptText);
      if (k.errors.length) throw new Refused(`${keptPath} cannot be merged into; nothing written:\n  ${k.errors.join("\n  ")}`);
      kept = k.kept;
    }
    const r = mergeRun(kept, run.run, found.findings);
    if (r.error) throw new Refused(`${r.error}; nothing written`);
    const result = { run: run.run.id, file: keptPath, merged: r.changed, ...r.counts };
    if (r.changed) writeWhole(keptPath, serializeKept(r.kept));
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else if (!r.changed) process.stdout.write(`run ${result.run} already merged into ${keptPath}; nothing changed\n`);
    else
      process.stdout.write(
        `merged run ${result.run} into ${keptPath}: ${r.counts.added} new, ${r.counts.again} seen again, ${r.counts.not_seen} no longer seen\n`,
      );
    return 0;
  } finally {
    unlock();
  }
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "dir") return dir(rest);
    if (cmd === "new-run") return newRun(rest);
    if (cmd === "merge") return merge(rest);
    throw new CannotRun(`unknown command\n${USAGE}`);
  } catch (e) {
    process.stderr.write(`security-store: ${e.message}\n`);
    if (e instanceof Refused) return 1;
    if (e instanceof CannotRun) return 3;
    return 3;
  }
}

process.exitCode = main(process.argv.slice(2));
