#!/usr/bin/env node
// The security findings folder on the person's machine: where it is, a new
// run's folder, and merging a finished run into the kept list. No dependencies.
//
//   node security-store.mjs dir --server <origin> --board <slug>
//       print the board's findings folder; writes nothing
//   node security-store.mjs new-run --server <origin> --board <slug> --source <source> [--id <run id>] [--json]
//       make a new run's folder (0700) and print its path; --id names it (an
//       importer's run is named after its report), else the time and 4 hex. An
//       --id findings.json already lists is refused (exit 1; with --json,
//       stdout says so and gives that run's report_sha256)
//   node security-store.mjs merge <run folder> [--json]
//       check the run's files and merge it into findings.json beside runs/
//   node security-store.mjs decide --server <origin> --board <slug> --repo <owner/name>
//       --fingerprint <fp> --decision open|filed|accepted|not-a-problem
//       [--log <ref>] [--reason <text>] --by <name> [--at <time>] [--json]
//       record a person's decision on one finding in triage.json
//
// Every command takes --home <dir> (default $HOME): the folder that holds
// .logbook/. The findings folder is <home>/.logbook/security/<server host>/<board>/.
// Every check is made on real paths: a symlinked .logbook is followed.
//
// Exit codes: 0 done (a run merged before is "already merged", a decision
// already recorded is "unchanged": nothing written), 1 refused (an invalid or
// newer-format file, a reused run id, a folder inside a git working tree, a
// run folder in the wrong place, a decision the format does not allow or on a
// finding findings.json does not hold; nothing written or changed), 3 could
// not run (a missing or unknown argument, the lock held too long, a write
// that failed). Warnings (a kind this version does
// not know) go to stderr and do not stop a merge. The format is in
// ../references/security-findings.md; every rule is in security-rules.mjs.
//
// Two files, two writers: merge never reads or writes triage.json (the
// person's), and decide only ever writes triage.json. Both take the same lock.

import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KEPT_FILE,
  RUN_FILES,
  RUN_ID_RE,
  SOURCE_RE,
  checkCoverage,
  checkKept,
  checkNotes,
  checkRun,
  checkRunFindings,
  checkDecision,
  checkTriage,
  emptyKept,
  emptyTriage,
  applyDecision,
  serializeTriage,
  TRIAGE_FILE,
  mergeRun,
  newRunId,
  placeRun,
  serializeKept,
  storePath,
} from "./security-rules.mjs";

const USAGE = `usage:
  node security-store.mjs dir --server <origin> --board <slug> [--home <dir>]
  node security-store.mjs new-run --server <origin> --board <slug> --source <source> [--id <run id>] [--json] [--home <dir>]
  node security-store.mjs merge <run folder> [--json] [--home <dir>]
  node security-store.mjs decide --server <origin> --board <slug> --repo <owner/name> --fingerprint <fp>
      --decision open|filed|accepted|not-a-problem [--log <ref>] [--reason <text>] --by <name> [--at <time>] [--json] [--home <dir>]`;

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

/**
 * A destination's real path: the real path of its deepest existing folder,
 * with the rest appended. A symlink anywhere above it is followed, so the
 * checks look at where the files would really go.
 */
function realDest(path) {
  let d = resolve(path);
  const rest = [];
  while (!existsSync(d)) {
    const up = dirname(d);
    if (up === d) break;
    rest.unshift(basename(d));
    d = up;
  }
  return join(realpathSync(d), ...rest);
}

/** The git working tree holding `dir` (looked up from its real path), or null. */
function gitTree(dir) {
  let d = realDest(dir);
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
 * Place a run folder, the same way for new-run (before it exists) and merge:
 * its real path must be <real security folder>/<host>/<board>/runs/<id>. A
 * symlink to elsewhere below .logbook/security is refused with that reason,
 * so the two commands always agree about where a run is.
 * Returns { security, real, place }, every path real.
 */
function placeReal(home, runPath) {
  const security = realDest(join(home, ".logbook", "security"));
  const real = realDest(runPath);
  const place = placeRun(real.split(sep), security.split(sep));
  if (!place.error) return { security, real, place };
  const lexical = join(home, ".logbook", "security");
  if (runPath.startsWith(lexical + sep)) {
    let d = lexical;
    for (const part of runPath.slice(lexical.length).split(sep).filter(Boolean)) {
      d = join(d, part);
      let link = false;
      try {
        link = lstatSync(d).isSymbolicLink();
      } catch {
        break; // not made yet: nothing below it can be a link
      }
      if (link)
        throw new Refused(
          `${basename(d)} is a symlink (${d}) below ~/.logbook/security; the folders below it must be real folders, ` +
            `so new-run and merge agree on where a run is. Nothing written.`,
        );
    }
  }
  throw new Refused(`${place.error} (home is ${home}); got ${real}`);
}

/** Tighten each folder from `top` down to `dir` (inside it, both real paths) to 0700. */
function tightenChain(top, dir) {
  let d = top;
  chmodSync(d, DIR_MODE);
  for (const part of dir.slice(top.length).split(sep).filter(Boolean)) {
    d = join(d, part);
    chmodSync(d, DIR_MODE);
  }
}

/** Tighten a run folder the scanner wrote: folders 0700, files 0600. */
function tighten(dir) {
  chmodSync(dir, DIR_MODE);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) tighten(p);
    else if (e.isFile()) chmodSync(p, FILE_MODE);
  }
}

/**
 * Write a whole file: every byte to a temporary file beside it (0600), synced,
 * then renamed over it. A write that stops short throws, and nothing is
 * renamed. `write` is fs.writeSync; a test hands in a short one.
 */
export function writeWhole(path, text, { write = writeSync } = {}) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const buf = Buffer.from(text, "utf8");
  let fd = null;
  try {
    fd = openSync(tmp, "wx", FILE_MODE);
    let off = 0;
    while (off < buf.length) {
      const n = write(fd, buf, off, buf.length - off);
      if (!(n > 0)) throw Object.assign(new Error(`short write, ${off} of ${buf.length} bytes`), { code: "ESHORT" });
      off += n;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmp, FILE_MODE);
    renameSync(tmp, path);
  } catch (e) {
    if (fd !== null) closeSync(fd);
    rmSync(tmp, { force: true });
    throw new CannotRun(`cannot write ${path}: ${e.code === "ESHORT" ? e.message : (e.code ?? e.message)}`);
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const readOr = (path, fallback) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
};

/**
 * One merge at a time per folder: a lock file holding a token. A lock older
 * than two minutes is taken over by renaming it aside (only one process can
 * rename it), and put back if it turns out to be a fresh lock. Returns the
 * unlock function, which removes the lock only while it holds this token.
 */
export function takeLock(dir) {
  const path = join(dir, LOCK);
  const token = `${process.pid}.${randomBytes(8).toString("hex")}\n`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      writeFileSync(path, token, { flag: "wx", mode: FILE_MODE });
      return () => {
        if (readOr(path, null) === token) rmSync(path, { force: true });
      };
    } catch (e) {
      if (e.code !== "EEXIST") throw new CannotRun(`cannot lock ${dir}: ${e.code ?? e.message}`);
    }
    let held;
    let stale;
    try {
      held = readFileSync(path, "utf8");
      stale = Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS;
    } catch {
      continue; // gone between the two calls: try again
    }
    if (stale) {
      const aside = join(dir, `${LOCK}.${randomBytes(4).toString("hex")}.stale`);
      try {
        renameSync(path, aside);
      } catch {
        continue; // another merge took it over first
      }
      if (readOr(aside, null) !== held) {
        // It was replaced by a fresh lock in between: put that one back.
        try {
          linkSync(aside, path);
        } catch {
          // a third merge holds the lock now
        }
      }
      rmSync(aside, { force: true });
      continue;
    }
    if (Date.now() > until) throw new CannotRun(`another merge into ${dir} is running (${LOCK}); try again`);
    sleep(100);
  }
}

const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

function warn(lines) {
  for (const l of lines) process.stderr.write(`security-store: warning: ${l}\n`);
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
  const opts = parseArgs(args, { bool: ["json"], value: ["server", "board", "source", "home", "id"] });
  if (opts._.length) throw new CannotRun(`unexpected argument ${JSON.stringify(opts._[0])}\n${USAGE}`);
  if (!SOURCE_RE.test(opts.source || "")) throw new CannotRun(`--source must be lower-case letters, digits, \`.\` or \`-\`\n${USAGE}`);
  // An importer names its run after the report, so importing it again lands in the same run.
  if (opts.id !== undefined && !RUN_ID_RE.test(opts.id)) throw new CannotRun(`--id must be letters, digits, \`.\`, \`_\` or \`-\`, at most 100\n${USAGE}`);
  const { home, store } = storeDir(opts);
  const id = opts.id ?? newRunId(new Date().toISOString(), opts.source, randomBytes(2).toString("hex"));
  const run = join(store, "runs", id);
  // Placed and checked where the folders would really go, before any is made,
  // by the same rule merge applies.
  const { security } = placeReal(home, run);
  refuseGitTree(run);
  if (opts.id === undefined) mkdirSync(run, { recursive: true, mode: DIR_MODE });
  else {
    // A merged run's id is its own for good: refused here, under merge's lock,
    // so its folder is never handed out again. A folder not yet merged (an
    // import cut short) is handed back.
    mkdirSync(store, { recursive: true, mode: DIR_MODE });
    const unlock = takeLock(store);
    try {
      const keptText = readIf(join(store, KEPT_FILE));
      if (keptText !== null) {
        const k = checkKept(keptText);
        if (k.errors.length) throw new Refused(`${join(store, KEPT_FILE)} cannot be read; nothing made:\n  ${k.errors.join("\n  ")}`);
        const listed = k.kept.runs.find((r) => r.id === id);
        if (listed) {
          if (opts.json) process.stdout.write(JSON.stringify({ merged: true, id, report_sha256: listed.report_sha256 ?? null }) + "\n");
          throw new Refused(`run ${id} is already merged into ${join(store, KEPT_FILE)}; a merged run's id is never reused. Nothing made.`);
        }
      }
      mkdirSync(run, { recursive: true, mode: DIR_MODE });
    } finally {
      unlock();
    }
  }
  tightenChain(security, realpathSync(run));
  process.stdout.write(opts.json ? JSON.stringify({ merged: false, id, run }) + "\n" : `${run}\n`);
  return 0;
}

function merge(args) {
  const opts = parseArgs(args, { bool: ["json"], value: ["home"] });
  if (opts._.length !== 1) throw new CannotRun(`merge needs one run folder\n${USAGE}`);
  const home = homeOf(opts);
  const given = resolve(opts._[0]);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new CannotRun(`no run folder at ${given}`);
  // Both sides as real paths, so a symlinked .logbook places like a plain one.
  const { security, real: runDir, place } = placeReal(home, given);
  const store = dirname(dirname(runDir));
  refuseGitTree(runDir);

  // Check every file of the run before anything is written or changed.
  const errors = [];
  const warnings = [];
  const runText = readIf(join(runDir, RUN_FILES.run));
  const findingsText = readIf(join(runDir, RUN_FILES.findings));
  if (runText === null) errors.push(`${RUN_FILES.run}: missing`);
  if (findingsText === null) errors.push(`${RUN_FILES.findings}: missing (an empty file is a run that found nothing)`);
  const run = runText === null ? null : checkRun(runText, { folder: place.runId });
  const found = findingsText === null ? null : checkRunFindings(findingsText);
  if (run) errors.push(...run.errors);
  // A newer run.json speaks for every file in the folder: say only that.
  if (!run || !run.errors.some((e) => e.includes("newer version"))) {
    if (found) {
      errors.push(...found.errors);
      warnings.push(...found.warnings);
    }
    const cov = readIf(join(runDir, RUN_FILES.coverage));
    if (cov !== null) {
      const c = checkCoverage(cov);
      errors.push(...c.errors);
      warnings.push(...c.warnings);
    }
    const notes = readIf(join(runDir, RUN_FILES.notes));
    if (notes !== null) errors.push(...checkNotes(notes).errors);
  }
  if (errors.length) throw new Refused(`run ${place.runId} not merged:\n  ${errors.join("\n  ")}`);
  warn(warnings);

  const unlock = takeLock(store);
  try {
    const keptPath = join(store, KEPT_FILE);
    const keptText = readIf(keptPath);
    let kept = emptyKept();
    if (keptText !== null) {
      const k = checkKept(keptText);
      if (k.errors.length) throw new Refused(`${keptPath} cannot be merged into; nothing written:\n  ${k.errors.join("\n  ")}`);
      warn(k.warnings);
      kept = k.kept;
    }
    const r = mergeRun(kept, run.run, found.findings);
    if (r.error) throw new Refused(`${r.error}; nothing written`);
    // Only now, with nothing left to refuse, are modes changed.
    tightenChain(security, runDir);
    tighten(runDir);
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

/**
 * Record one decision in triage.json: checked, on a finding findings.json
 * holds, under the merge lock, written whole. The steps are the write rule in
 * ../references/security-findings.md, which a writer in another language follows.
 */
function decide(args) {
  const opts = parseArgs(args, { bool: ["json"], value: ["server", "board", "home", "repo", "fingerprint", "decision", "log", "reason", "by", "at"] });
  if (opts._.length) throw new CannotRun(`unexpected argument ${JSON.stringify(opts._[0])}\n${USAGE}`);
  for (const k of ["repo", "fingerprint", "decision", "by"]) if (opts[k] === undefined) throw new CannotRun(`--${k} is required\n${USAGE}`);
  const { store } = storeDir(opts);
  const decision = { repo: opts.repo, fingerprint: opts.fingerprint, decision: opts.decision };
  if (opts.log !== undefined) decision.log = opts.log;
  if (opts.reason !== undefined) decision.reason = opts.reason;
  decision.by = opts.by;
  decision.at = opts.at ?? new Date().toISOString();
  const bad = checkDecision(decision);
  if (bad.length) throw new Refused(`decision not recorded:\n  ${bad.join("\n  ")}`);
  refuseGitTree(store);
  const keptPath = join(store, KEPT_FILE);
  if (!existsSync(keptPath)) throw new Refused(`no findings.json in ${store}: nothing has been merged on this board, so there is no finding to decide on. Nothing written.`);

  const unlock = takeLock(store);
  try {
    const k = checkKept(readFileSync(keptPath, "utf8"));
    if (k.errors.length) throw new Refused(`${keptPath} cannot be read; nothing written:\n  ${k.errors.join("\n  ")}`);
    if (!k.kept.findings.some((e) => e.repo === decision.repo && e.fingerprint === decision.fingerprint))
      throw new Refused(`${decision.repo} ${decision.fingerprint} is not in ${keptPath}; a decision is on a finding the kept list holds. Nothing written.`);
    const triagePath = join(store, TRIAGE_FILE);
    const triageText = readIf(triagePath);
    let triage = emptyTriage();
    if (triageText !== null) {
      const t = checkTriage(triageText);
      if (t.errors.length) throw new Refused(`${triagePath} cannot be written to; left as it is:\n  ${t.errors.join("\n  ")}`);
      triage = t.triage;
    }
    const r = applyDecision(triage, decision);
    if (r.changed) writeWhole(triagePath, serializeTriage(r.triage));
    const result = { file: triagePath, repo: decision.repo, fingerprint: decision.fingerprint, decision: decision.decision, changed: r.changed };
    if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else if (!r.changed) process.stdout.write(`${decision.decision} was already recorded for ${decision.fingerprint} in ${triagePath}; nothing changed\n`);
    else process.stdout.write(`recorded ${decision.decision} for ${decision.fingerprint} in ${triagePath}\n`);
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
    if (cmd === "decide") return decide(rest);
    throw new CannotRun(`unknown command\n${USAGE}`);
  } catch (e) {
    process.stderr.write(`security-store: ${e.message}\n`);
    return e instanceof Refused ? 1 : 3;
  }
}

// Run only as a command; the tests import writeWhole and takeLock.
const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === self) process.exitCode = main(process.argv.slice(2));
