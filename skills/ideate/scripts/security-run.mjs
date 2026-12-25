#!/usr/bin/env node
// The security audit's run folder: one ledger, work/ledger.json, which only this
// script writes, and the commands that move a run from its start to the files
// the findings store merges. Workers write only into their own slot folder
// (work/slots/<id>.<n>/); `accept` reads a slot once and copies its claims into
// the ledger. The steps themselves are in security-ledger.mjs; this file is the
// disk around them. No dependencies.
//
//   node security-run.mjs server
//       the Logbook server whose folder the findings go under: the address in
//       the person's logbook MCP entry (serverFor); prints server=, from= and
//       maybe note=; never a key
//   node security-run.mjs start <run folder> --root <repo root> --repo <owner/name> --commit <sha>
//       --depth quick|standard [--narrow "<what this run reads>" [--kinds <kind>,...]]
//       --lane <id>=<entry point>,... ...
//   node security-run.mjs start <run folder> --closer <fingerprint> --repo <owner/name> --commit <sha>
//   node security-run.mjs status <run folder>
//   node security-run.mjs accept <run folder> --lane <id> | --batch <id>
//   node security-run.mjs reopen <run folder> --lane <id> [--split <id>=<entry point>,...]... | --batch <id>
//   node security-run.mjs give-up <run folder> --lane <id> | --batch <id> --reason "<one line>"
//   node security-run.mjs batches <run folder> [--batch <id>=<finding id>,...]...
//   node security-run.mjs join <run folder> [--end "<one line>"]
//   node security-run.mjs store <run folder>
//       the run's files written again from the ledger where they differ, then
//       the findings store's merge on the folder, under the run's lock
//   node security-run.mjs triage <run folder> [--also <run id>]...
//
// Every command first proves its folder is a run folder: its real path is
// where the findings store puts runs (<home>/.logbook/security/<server
// host>/<board>/runs/<run id>), outside any git working tree; anything else
// is refused with nothing read or changed. Every command but server, status
// and triage changes the run: it refuses a link anywhere in the run folder,
// works under the store's lock on work/, and only once nothing is left to
// refuse makes every folder 0700 and every file 0600 and writes. Every
// refusal says what is wrong and, on a line of its own, `next=` the step that
// gets the run moving again.
//
// Exit codes: 0 done (a step already done is done: nothing changes), 1 refused
// (nothing changed; see next=), 3 could not run (a missing or bad argument).

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { KEPT_FILE, RUN_ID_RE, SEVERITIES, TRIAGE_FILE, checkCoverage, checkKept, checkNotes, checkRun, checkRunFindings, checkTriage, parseFingerprint, placeRun } from "../../_shared/scripts/security-rules.mjs";
import { takeLock, writeWhole } from "../../_shared/scripts/security-store.mjs";
import { DEFAULT_ORIGIN, originOf, validKey } from "../../harness/scripts/harness-rules.mjs";
import { readMcpConfig, sessionServer, topServer } from "../../harness/scripts/harness-io.mjs";
import { scopeFromMap } from "./security-scope.mjs";
import {
  Refusal,
  acceptBatch,
  acceptLane,
  checkLedger,
  compareScope,
  drawBatches,
  endRun,
  fullnessOf,
  giveUpBatch,
  giveUpLane,
  markJoined,
  mergedOf,
  namedList,
  nextStep,
  outputsOf,
  phase,
  reopenBatch,
  reopenLane,
  scopeOf,
  serializeLedger,
  startAudit,
  startCloser,
  startKey,
} from "./security-ledger.mjs";

export { FULL_SIGNS, isFull, naReason, SOURCE, DOOR_KINDS, REPO_KINDS } from "./security-ledger.mjs";

const USAGE = `usage:
  node security-run.mjs server
  node security-run.mjs start <run folder> --root <repo root> --repo <owner/name> --commit <sha> --depth quick|standard [--narrow "<what this run reads>" [--kinds <kind>,...]] --lane <id>=<entry point>,... ...
  node security-run.mjs start <run folder> --closer <fingerprint> --repo <owner/name> --commit <sha>
  node security-run.mjs status <run folder>
  node security-run.mjs accept <run folder> --lane <id> | --batch <id>
  node security-run.mjs reopen <run folder> --lane <id> [--split <id>=<entry point>,...]... | --batch <id>
  node security-run.mjs give-up <run folder> --lane <id> | --batch <id> --reason "<one line>"
  node security-run.mjs batches <run folder> [--batch <id>=<finding id>,...]...
  node security-run.mjs join <run folder> [--end "<one line>"]
  node security-run.mjs store <run folder>
  node security-run.mjs triage <run folder> [--also <run id>]...`;

/** The run's five files, as the store reads them. */
const OUTPUTS = ["run.json", "findings.jsonl", "coverage.json", "notes.jsonl", "summary.md"];
const LEDGER = "ledger.json";
const STORED_NEXT = "triage (the run is in the store; for a different answer, a closer look or a new run)";
const BROKEN_NEXT = "a new run: security-store.mjs new-run, then start, then replace audit.run in the draft";

class CannotRun extends Error {}

// ---------------------------------------------------------------------------
// Arguments

function parseArgs(args, single, repeated = []) {
  const out = { _: [] };
  for (const r of repeated) out[r] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (!single.includes(name) && !repeated.includes(name)) throw new CannotRun(`unexpected argument ${JSON.stringify(a)}\n${USAGE}`);
    let value;
    if (eq > 0) value = a.slice(eq + 1);
    else if (i + 1 < args.length) value = args[++i];
    else throw new CannotRun(`--${name} needs a value\n${USAGE}`);
    if (repeated.includes(name)) out[name].push(value);
    else if (name in out) throw new CannotRun(`--${name} is given twice\n${USAGE}`);
    else out[name] = value;
  }
  return out;
}

/** --lane L or --batch B, exactly one. */
function workerArg(opts, cmd) {
  if ((opts.lane === undefined) === (opts.batch === undefined)) throw new CannotRun(`${cmd} takes --lane <id> or --batch <id>\n${USAGE}`);
  return opts.lane !== undefined ? { lane: opts.lane } : { batch: opts.batch };
}

// ---------------------------------------------------------------------------
// The run folder on disk

/** The git working tree holding `dir`, if any: findings never go into a repo. */
function refuseGitTree(dir) {
  let d = dir;
  for (;;) {
    try {
      lstatSync(join(d, ".git"));
      throw new Refusal(`${dir} is inside the git working tree ${d}. Findings never go into a repo; nothing was read or changed.`, "use the run folder security-store.mjs new-run made");
    } catch (e) {
      if (e instanceof Refusal) throw e;
    }
    const up = dirname(d);
    if (up === d) return;
    d = up;
  }
}

/** The home folder, as the findings store reads it: $HOME, as a real path. */
function homeNow() {
  const h = process.env.HOME || homedir();
  return existsSync(h) ? realpathSync(h) : resolve(h);
}

const NOT_A_RUN_NEXT = "use the run folder security-store.mjs new-run made (audit.run in the draft); for a new run, run security-store.mjs new-run";

/**
 * The run folder a command was given, proven before anything is read, walked
 * or changed: its real path must be where the findings store puts runs,
 * <home>/.logbook/security/<server host>/<board>/runs/<run id> (the store's own
 * placing rule, placeRun), and it must not be inside a git working tree.
 * Anything else is refused with nothing touched. Returns the real path.
 */
function runFolder(arg) {
  if (!arg) throw new CannotRun(`a run folder is required\n${USAGE}`);
  const given = resolve(arg);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new CannotRun(`no run folder at ${given}: make one with security-store.mjs new-run`);
  const real = realpathSync(given);
  const home = homeNow();
  const security = join(home, ".logbook", "security");
  const place = existsSync(security) ? placeRun(real.split(sep), realpathSync(security).split(sep)) : { error: `there is no ${security}, so no run folder yet` };
  if (place.error) throw new Refusal(`${given} is not a run folder: ${place.error} (home is ${home}). Nothing was read or changed.`, NOT_A_RUN_NEXT);
  refuseGitTree(real);
  return real;
}

/**
 * Refuse a link anywhere in the run folder (it holds plain files only). This
 * pass reads and changes nothing; modes are tightened only after it passes
 * and the command has nothing left to refuse (tightenAll).
 */
function refuseLinks(dir) {
  // Another command may remove a file of its own (its lock, a temporary
  // ledger) while this runs: a file gone in between is skipped.
  const visit = (d) => {
    let names;
    try {
      names = readdirSync(d);
    } catch (e) {
      if (e.code === "ENOENT") return;
      throw e;
    }
    for (const name of names) {
      const p = join(d, name);
      let st;
      try {
        st = lstatSync(p);
      } catch (e) {
        if (e.code === "ENOENT") continue;
        throw e;
      }
      if (st.isSymbolicLink()) throw new Refusal(`${p} is a link; the run folder holds plain files only. Nothing was changed.`, "remove that link, then run the command again");
      if (st.isDirectory()) visit(p);
    }
  };
  visit(dir);
}

/** Every folder in the run folder 0700 and every file 0600, whoever wrote it. */
function tightenAll(dir) {
  const visit = (d) => {
    try {
      chmodSync(d, 0o700);
    } catch (e) {
      if (e.code === "ENOENT") return;
      throw e;
    }
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.isFile())
        try {
          chmodSync(p, 0o600);
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
    }
  };
  visit(dir);
}

const work = (dir) => join(dir, "work");
const slotDir = (dir, slot) => join(dir, "work", "slots", slot);
const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
/**
 * Now, to the millisecond: a run's started_at and ended_at. The store orders runs
 * by ended_at, so a time cut to the whole second would tie a closer look with the
 * audit it re-read when both end in one second, and leave their order to the ids.
 */
const now = () => new Date().toISOString();

/**
 * Whether the store holds this run: its id in the board's findings.json. A
 * findings.json that cannot be read is not taken as "not stored": the command
 * cannot run until the person has looked at it.
 */
function isStored(dir) {
  const path = join(dirname(dirname(dir)), KEPT_FILE);
  let text;
  try {
    text = readIf(path);
  } catch (e) {
    throw new CannotRun(`${path} cannot be read (${e.code ?? e.message}), so whether this run is stored is not known; tell the person, nothing was changed`);
  }
  if (text === null) return false;
  const k = checkKept(text);
  if (k.errors.length) throw new CannotRun(`${path} cannot be read, so whether this run is stored is not known; tell the person, nothing was changed:\n  ${k.errors.join("\n  ")}`);
  return k.kept.runs.some((r) => r.id === basename(dir));
}

/** The store's lock is taken over once it is this old (security-store.mjs). */
const LOCK_STALE_S = 120;

/**
 * Take the run's lock (the store's lock, on work/). When another command
 * holds it for longer than the store waits, say how long until a lock left
 * by a command that was stopped is taken over.
 */
function lockRun(dir) {
  try {
    return takeLock(work(dir));
  } catch (e) {
    let age = null;
    try {
      age = Math.round((Date.now() - statSync(join(work(dir), ".merge.lock")).mtimeMs) / 1000);
    } catch {
      throw e;
    }
    const wait = Math.max(1, LOCK_STALE_S - age);
    throw new CannotRun(
      `another command holds this run's lock (work/.merge.lock, taken ${age} s ago). If none is running (one was stopped part-way), the lock is taken over once it is ${LOCK_STALE_S / 60} minutes old: wait ${wait} s, then run the command again. Nothing was changed.`,
    );
  }
}

/** The ledger as it stands: { state: NEW | BROKEN | OK, ledger?, errors? }. */
function readLedger(dir) {
  const text = readIf(join(work(dir), LEDGER));
  if (text === null) return { state: "NEW" };
  let v;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { state: "BROKEN", errors: [`work/${LEDGER}: invalid JSON (${e.message})`] };
  }
  const errors = checkLedger(v).errors;
  if (!errors.length && v.run !== basename(dir)) errors.push(`work/${LEDGER} is run ${v.run}'s, not this folder's`);
  return errors.length ? { state: "BROKEN", errors } : { state: "OK", ledger: v };
}

/** The map's entry points now, at the run's root, or null when it cannot be read. */
function mapNow(root) {
  try {
    return scopeFromMap(join(root, ".logbook", "map")).entry_points;
  } catch {
    return null;
  }
}

/**
 * Write a step's result: folders made, then the outputs deleted, then the
 * ledger, then old slots removed and readers' inputs written, then the
 * outputs. A command stopped anywhere is finished by running it again.
 */
function apply(dir, { ledger, effects, unchanged }) {
  if (!unchanged) {
    for (const s of effects.mkSlots) mkdirSync(slotDir(dir, s), { recursive: true, mode: 0o700 });
    if (effects.clearOutputs) for (const f of OUTPUTS) rmSync(join(dir, f), { force: true });
    writeWhole(join(work(dir), LEDGER), serializeLedger(ledger));
    for (const s of effects.rmSlots) rmSync(slotDir(dir, s), { recursive: true, force: true });
  }
  for (const x of effects.inputs) {
    mkdirSync(slotDir(dir, x.slot), { recursive: true, mode: 0o700 });
    writeWhole(join(slotDir(dir, x.slot), x.name), x.text);
  }
  // The run's files: after the ledger, so a join cut short is finished by joining again.
  if (effects.outputs) for (const [f, text] of Object.entries(effects.outputs)) writeWhole(join(dir, f), text);
}

/** The run's files that are missing or differ from what the ledger makes. */
function outputsDiffer(dir, files) {
  return OUTPUTS.filter((f) => readIf(join(dir, f)) !== files[f]);
}

/**
 * A command that changes the run. The order, before anything is changed:
 * the folder is proven a run folder (runFolder, by the caller), no link
 * anywhere in it, then the lock, then the run's state (stored, broken, not
 * started), then the step itself. Only when the step has nothing left to
 * refuse are modes tightened and its result written; `inside(r)` then runs
 * while the lock is still held. A refusal therefore changes nothing.
 */
function mutate(dir, step, { allowNew = false, stored, inside } = {}) {
  refuseLinks(dir);
  const w = work(dir);
  if (!existsSync(w)) {
    if (isStored(dir)) throw new Refusal(`run ${basename(dir)} is in the store already; it cannot start again`, STORED_NEXT);
    if (!allowNew) throw new Refusal("this run has not started: there is no work/ledger.json", "start");
    mkdirSync(w, { recursive: true, mode: 0o700 });
  }
  let done = false;
  let unlock;
  try {
    unlock = lockRun(dir);
    const st = readLedger(dir);
    let r;
    if (isStored(dir)) {
      if (!(st.state === "OK" && stored)) throw new Refusal(`run ${basename(dir)} is in the store already; it does not change any more`, STORED_NEXT);
      r = stored(st.ledger);
    } else {
      if (st.state === "BROKEN") throw new Refusal(`work/${LEDGER} cannot be trusted:\n  ${st.errors.join("\n  ")}`, BROKEN_NEXT);
      if (st.state === "NEW" && !allowNew) throw new Refusal("this run has not started: there is no work/ledger.json", "start");
      r = step(st.state === "NEW" ? null : st.ledger);
    }
    // Nothing is left to refuse: only now is anything changed.
    tightenAll(dir);
    for (const f of readdirSync(w)) if (/^\.ledger\.json\..*\.tmp$/.test(f)) rmSync(join(w, f), { force: true });
    apply(dir, r);
    const result = inside ? inside(r) : r;
    done = true;
    return result;
  } finally {
    if (unlock) unlock();
    // A start refused in a folder it had to make work/ for leaves no work/ behind
    // (unless another command has written into it meanwhile).
    if (!done && allowNew)
      try {
        if (readdirSync(w).length === 0) rmdirSync(w);
      } catch {
        // already gone, or not empty: leave it
      }
  }
}

/** What the run looks like now, for status and for every command's answer. */
function describe(dir, l) {
  const p = phase(l);
  const inputsMissing = (l.batches || []).filter((b) => b.state === "pending" && !existsSync(join(slotDir(dir, b.slot), "findings.jsonl"))).map((b) => b.id);
  // Once joined, the run is judged by the map as it was at the join.
  const map = l.kind !== "audit" ? null : l.joined ? l.joined.map : compareScope(l.scope, mapNow(l.root));
  const f = fullnessOf(l, map);
  let next = nextStep(l);
  if (p === "JOINED") {
    const differ = outputsDiffer(dir, outputsOf(l).files);
    next = differ.length ? `store (the run's files differ from its ledger: ${differ.join(", ")}; store writes them again from the ledger before the store merges them)` : "store";
  } else if (inputsMissing.length) next = `batches (the input file of ${inputsMissing.join(", ")} is missing)`;
  const worker = (w) => ({ id: w.id, state: w.state, attempts: w.attempts, slot: slotDir(dir, w.slot), ...(w.reason ? { reason: w.reason } : {}) });
  const out = {
    run: l.run,
    phase: p,
    kind: l.kind,
    depth: l.depth,
    narrow: l.narrow,
    lanes: l.lanes.map((x) => ({ ...worker(x), entry_points: x.entry_points, kinds: x.kinds })),
    batches: l.batches === null ? null : l.batches.map((b) => ({ ...worker(b), findings: b.findings.map((x) => x.id) })),
    across_lanes: p === "FINDING" ? null : mergedOf(l).across,
    map,
    full_if_joined_now: f.full,
    missing_signs: f.missing,
    next,
  };
  if (map && !(map.readable && !map.added.length && !map.removed.length && !map.changed.length))
    out.warning = l.joined
      ? "the map had changed when the run was joined: this run is not full"
      : map.readable
        ? "the map changed since the run started: this run will not be full (carry on, or start a new run)" : "the map cannot be read at the run's root: this run will not be full";
  return out;
}

const print = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");

// ---------------------------------------------------------------------------
// Commands

function startCmd(args) {
  const opts = parseArgs(args, ["root", "repo", "commit", "depth", "narrow", "kinds", "closer"], ["lane"]);
  if (opts._.length !== 1) throw new CannotRun(`start needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  let ask;
  if (opts.closer !== undefined) {
    for (const k of ["root", "depth", "narrow", "kinds"]) if (opts[k] !== undefined) throw new CannotRun(`a closer look takes --closer, --repo and --commit only\n${USAGE}`);
    if (opts.lane.length) throw new CannotRun(`a closer look has no lanes\n${USAGE}`);
    if (!parseFingerprint(opts.closer)) throw new CannotRun(`--closer takes a finding's fingerprint, <kind>:<path>#<symbol>`);
    ask = { kind: "closer", repo: opts.repo, commit: opts.commit, fingerprint: opts.closer };
  } else {
    if (!opts.root) throw new CannotRun(`--root is required: the repo the audit reads\n${USAGE}`);
    if (!existsSync(opts.root)) throw new CannotRun(`no repo at ${opts.root}`);
    if (opts.depth === "deep") throw new CannotRun("the deep depth (trying findings against a running app) is not available yet; run standard");
    const kinds = opts.kinds === undefined ? null : opts.kinds.split(",").map((k) => k.trim()).filter(Boolean);
    const lanes = opts.lane.map((v) => {
      const { id, items } = namedList(v, "--lane");
      return { id, entry_points: items };
    });
    ask = { kind: "audit", root: realpathSync(opts.root), repo: opts.repo, commit: opts.commit, depth: opts.depth, narrow: opts.narrow ?? null, kinds, lanes };
  }
  const r = mutate(
    dir,
    (l) => {
      if (l) {
        if (l.start_key === startKey(ask)) return { ledger: l, effects: { mkSlots: [], rmSlots: [], clearOutputs: false, inputs: [] }, unchanged: true };
        throw new Refusal("this run has started already, with other arguments", "status; to change a lane, reopen --lane <id> --split <id>=<entry point>,...; for another run, security-store.mjs new-run, then start");
      }
      const base = { run: basename(dir), repo: ask.repo, commit: ask.commit, startedAt: now() };
      if (ask.kind === "closer") {
        const kept = readIf(join(dirname(dirname(dir)), KEPT_FILE));
        const k = kept === null ? null : checkKept(kept);
        const entry = k && !k.errors.length ? k.kept.findings.find((e) => e.repo === ask.repo && e.fingerprint === ask.fingerprint) : null;
        if (!entry) throw new Refusal(`no finding ${ask.fingerprint} for ${ask.repo} in this board's store`, "triage, and pick a finding it lists");
        return startCloser({ ...base, fingerprint: ask.fingerprint, finding: entry.finding });
      }
      if (!existsSync(join(ask.root, ".logbook", "map", "nodes"))) throw new Refusal(`${ask.root} has no architecture map (.logbook/map/nodes); the audit takes its entry points from the map`, "/logbook:map init, then start");
      let scope;
      try {
        scope = scopeOf(scopeFromMap(join(ask.root, ".logbook", "map")).entry_points);
      } catch (e) {
        throw new Refusal(`the map cannot be read: ${e.message}`, "/logbook:map check, then start");
      }
      return startAudit({ ...base, root: ask.root, depth: ask.depth, narrow: ask.narrow, kinds: ask.kinds, lanes: ask.lanes, scope });
    },
    { allowNew: true },
  );
  print(describe(dir, r.ledger));
  return 0;
}

function statusCmd(args) {
  const opts = parseArgs(args, []);
  if (opts._.length !== 1) throw new CannotRun(`status needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  refuseLinks(dir);
  const st = readLedger(dir);
  const stored = isStored(dir);
  if (stored && st.state !== "OK") return print({ run: basename(dir), phase: "STORED", next: STORED_NEXT, ...(st.errors ? { errors: st.errors } : {}) }), 0;
  if (st.state === "NEW") return print({ run: basename(dir), phase: "NEW", next: "start" }), 0;
  if (st.state === "BROKEN") return print({ run: basename(dir), phase: "BROKEN", errors: st.errors, next: BROKEN_NEXT }), 0;
  const out = describe(dir, st.ledger);
  if (stored) Object.assign(out, { phase: "STORED", next: STORED_NEXT });
  print(out);
  return 0;
}

/**
 * Whether a worker's slot, accepted already, would now give other claims than
 * those the ledger keeps: its files changed (or went) since `accept` read them.
 */
function slotChangedSince(l, w, files) {
  const copy = JSON.parse(JSON.stringify(l));
  try {
    if (w.lane !== undefined) {
      const lane = copy.lanes.find((x) => x.id === w.lane);
      Object.assign(lane, { state: "pending", claims: null });
      const again = acceptLane(copy, w.lane, files).ledger.lanes.find((x) => x.id === w.lane).claims;
      return JSON.stringify(again) !== JSON.stringify(l.lanes.find((x) => x.id === w.lane).claims);
    }
    const b = copy.batches.find((x) => x.id === w.batch);
    Object.assign(b, { state: "pending", verdicts: null, verdicts_ignored: [] });
    const again = acceptBatch(copy, w.batch, files).ledger.batches.find((x) => x.id === w.batch);
    const was = l.batches.find((x) => x.id === w.batch);
    return JSON.stringify([again.verdicts, again.verdicts_ignored]) !== JSON.stringify([was.verdicts, was.verdicts_ignored]);
  } catch (e) {
    if (e instanceof Refusal) return true;
    throw e;
  }
}

function acceptCmd(args) {
  const opts = parseArgs(args, ["lane", "batch"]);
  if (opts._.length !== 1) throw new CannotRun(`accept needs one run folder\n${USAGE}`);
  const w = workerArg(opts, "accept");
  const dir = runFolder(opts._[0]);
  let note = null;
  const r = mutate(dir, (l) => {
    if (w.lane !== undefined) {
      const lane = l.lanes.find((x) => x.id === w.lane);
      const at = lane ? slotDir(dir, lane.slot) : null;
      const files = at ? { findings: readIf(join(at, "findings.jsonl")), coverage: readIf(join(at, "coverage.json")), notes: readIf(join(at, "notes.jsonl")) } : {};
      if (lane && lane.state === "accepted" && slotChangedSince(l, w, files))
        note = `lane ${w.lane} was accepted already, and its slot has changed since. Nothing changed: the ledger keeps what was accepted. To read the new files, reopen --lane ${w.lane} and brief a finder again.`;
      return acceptLane(l, w.lane, files);
    }
    const b = (l.batches || []).find((x) => x.id === w.batch);
    const text = b ? readIf(join(slotDir(dir, b.slot), "verdicts.jsonl")) : null;
    if (b && b.state === "accepted" && slotChangedSince(l, w, text))
      note = `batch ${w.batch} was accepted already, and its verdicts file has changed since. Nothing changed: the ledger keeps what was accepted. To read it again, reopen --batch ${w.batch} and brief a second reader again.`;
    return acceptBatch(l, w.batch, text);
  });
  if (note) process.stderr.write(`security-run: ${note}\n`);
  print(describe(dir, r.ledger));
  return 0;
}

function reopenCmd(args) {
  const opts = parseArgs(args, ["lane", "batch"], ["split"]);
  if (opts._.length !== 1) throw new CannotRun(`reopen needs one run folder\n${USAGE}`);
  const w = workerArg(opts, "reopen");
  if (w.batch !== undefined && opts.split.length) throw new CannotRun("--split splits a lane, not a batch");
  const dir = runFolder(opts._[0]);
  const r = mutate(dir, (l) =>
    w.lane !== undefined
      ? reopenLane(
          l,
          w.lane,
          opts.split.map((v) => {
            const { id, items } = namedList(v, "--split");
            return { id, entry_points: items };
          }),
        )
      : reopenBatch(l, w.batch),
  );
  print(describe(dir, r.ledger));
  return 0;
}

function giveUpCmd(args) {
  const opts = parseArgs(args, ["lane", "batch", "reason"]);
  if (opts._.length !== 1) throw new CannotRun(`give-up needs one run folder\n${USAGE}`);
  const w = workerArg(opts, "give-up");
  if (opts.reason === undefined) throw new CannotRun(`give-up needs --reason "<one line>"\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const r = mutate(dir, (l) => (w.lane !== undefined ? giveUpLane(l, w.lane, opts.reason) : giveUpBatch(l, w.batch, opts.reason)));
  print(describe(dir, r.ledger));
  return 0;
}

function batchesCmd(args) {
  const opts = parseArgs(args, [], ["batch"]);
  if (opts._.length !== 1) throw new CannotRun(`batches needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  const named = opts.batch.map((v) => namedList(v, "--batch"));
  const r = mutate(dir, (l) => drawBatches(l, named));
  print(describe(dir, r.ledger));
  return 0;
}

/** The store's own checks on the five files (I7). */
function storeErrors(files, runId) {
  return [
    ...checkRun(files["run.json"], { folder: runId }).errors,
    ...checkRunFindings(files["findings.jsonl"]).errors,
    ...checkCoverage(files["coverage.json"]).errors,
    ...checkNotes(files["notes.jsonl"]).errors,
  ];
}

function joinCmd(args) {
  const opts = parseArgs(args, ["end"]);
  if (opts._.length !== 1) throw new CannotRun(`join needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  let result;
  mutate(
    dir,
    (l0) => {
      let l = l0;
      let clear = false;
      if (opts.end !== undefined) {
        const e = endRun(l, opts.end);
        if (!e.unchanged) {
          l = e.ledger;
          clear = e.effects.clearOutputs;
        }
      }
      const map = l.kind === "audit" ? compareScope(l.scope, mapNow(l.root)) : null;
      const j = markJoined(l, now(), map);
      const { files, counts } = outputsOf(j.ledger);
      const errors = storeErrors(files, basename(dir));
      if (errors.length) throw new Refusal(`the store would refuse this run; nothing written:\n  ${errors.join("\n  ")}`, "status");
      result = { files, counts };
      return { ledger: j.ledger, effects: { mkSlots: [], rmSlots: [], clearOutputs: clear, inputs: [], outputs: files }, unchanged: j.ledger === l0 };
    },
    {
      stored: (l) => {
        if (opts.end !== undefined) throw new Refusal(`run ${basename(dir)} is in the store already; it cannot be ended`, STORED_NEXT);
        const { files, counts } = outputsOf(l);
        const same = OUTPUTS.every((f) => readIf(join(dir, f)) === files[f]);
        if (!same) throw new Refusal(`run ${basename(dir)} is in the store already, and its files differ from its ledger`, STORED_NEXT);
        result = { files, counts, stored: true };
        return { ledger: l, effects: { mkSlots: [], rmSlots: [], clearOutputs: false, inputs: [] }, unchanged: true };
      },
    },
  );
  print({ ...result.counts, next: result.stored ? STORED_NEXT : "store" });
  return 0;
}

const STORE_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "_shared", "scripts", "security-store.mjs");

/**
 * Keep a joined run in the findings store. Under the run's lock: the five
 * files are worked out again from the ledger and any that differ or are
 * missing are written again, then the store's own merge runs on the folder,
 * its output and exit code passed through. Nothing edited after the join can
 * reach the store, and no other command can change the run meanwhile. On a
 * run already stored, the files are made the ledger's again and the store's
 * merge says nothing changed.
 */
function storeCmd(args) {
  const opts = parseArgs(args, []);
  if (opts._.length !== 1) throw new CannotRun(`store needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  let rewritten = [];
  const keep = (l) => {
    const { files } = outputsOf(l);
    rewritten = outputsDiffer(dir, files);
    return { ledger: l, effects: { mkSlots: [], rmSlots: [], clearOutputs: false, inputs: [], outputs: Object.fromEntries(rewritten.map((f) => [f, files[f]])) }, unchanged: true };
  };
  return mutate(
    dir,
    (l) => {
      if (phase(l) !== "JOINED") throw new Refusal(`store keeps a joined run; this run is in ${phase(l)}`, nextStep(l));
      return keep(l);
    },
    {
      stored: keep,
      inside: () => {
        if (rewritten.length) process.stderr.write(`security-run: ${rewritten.join(", ")} differed from the ledger (changed or missing since the join); written again from it before the merge\n`);
        const m = spawnSync(process.execPath, [STORE_SCRIPT, "merge", dir], { stdio: ["ignore", "inherit", "inherit"], env: process.env });
        if (m.status === 0) return 0;
        if (m.status === 1) process.stderr.write("next=tell the person: the findings store refused this run (above); nothing was stored\n");
        return m.status ?? 3;
      },
    },
  );
}

// ---------------------------------------------------------------------------
// The server, and triage

/**
 * The server whose folder the findings go under. Only its address is needed,
 * never the key: the person's own `logbook` MCP entry (local scope, then user
 * scope, as the harness loader reads it) gives the address whether or not its
 * key can be read; with no entry, LOGBOOK_API_KEY means the hosted Logbook, as
 * it does for the loader; with neither, the hosted Logbook is assumed.
 * Returns { origin, from, note? }. Never a key: originOf refuses an address
 * that carries one, and nothing else of the entry is printed.
 */
export function serverFor({ envKey = "", mcp = {} }) {
  const own = mcp.local || mcp.user || null;
  if (own) {
    const origin = originOf(own.url);
    if (origin) return { origin, from: "config" };
    return {
      origin: DEFAULT_ORIGIN,
      from: "default",
      note: "The logbook entry in your Claude Code config has no address that can be used (it is missing, names a variable, or carries credentials), so the hosted Logbook's folder is assumed. Say so once; if the person's Logbook is elsewhere, use its address instead.",
    };
  }
  if (validKey(envKey)) return { origin: DEFAULT_ORIGIN, from: "config" };
  return {
    origin: DEFAULT_ORIGIN,
    from: "default",
    note: "There is no logbook entry in your Claude Code config and no LOGBOOK_API_KEY, so the hosted Logbook's folder is assumed. Say so once; if the person's Logbook is elsewhere, use its address instead.",
  };
}

function server() {
  const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const mcp = readMcpConfig(dir);
  let s = serverFor({ envKey: process.env.LOGBOOK_API_KEY || "", mcp });
  // Rather than assume the hosted one: the entry of the folder this session was started in, then of this repository's top.
  const last = s.from === "default" ? sessionServer(mcp) || topServer(mcp) : null;
  if (last) s = { origin: last.origin, from: "config" };
  process.stdout.write(`server=${s.origin}\nfrom=${s.from}\n${s.note ? `note=${s.note}\n` : ""}`);
  return 0;
}

/**
 * The findings to triage: every kept entry whose runs hold this audit's run
 * or one of the --also runs (a closer look made in this session), read from
 * findings.json as it stands, whoever reported it last. Its state and severity
 * are the entry's (the newest verdict). Confirmed ones with no decision, or an
 * open one, are to decide, worst first; decided ones are listed apart; unclear
 * ones with what would settle them; suspected ones (a batch given up, never
 * challenged) as unchallenged; refuted ones are left out.
 */
export function triageList(kept, triage, runIds) {
  const decisions = new Map((triage?.decisions || []).map((d) => [`${d.repo}\n${d.fingerprint}`, d]));
  const mine = kept.findings.filter((e) => Array.isArray(e.runs) && e.runs.some((id) => runIds.includes(id)));
  const row = (e) => ({
    repo: e.repo,
    fingerprint: e.fingerprint,
    id: e.finding?.id ?? null,
    kind: e.kind,
    title: e.title,
    state: e.state,
    severity: e.severity ?? null,
    ...(e.state === "unclear" ? { would_settle: e.finding?.would_settle ?? null } : {}),
    ...(e.state === "suspected" ? { reason: e.finding?.reason ?? null } : {}),
  });
  const sev = (e) => SEVERITIES.indexOf(e.severity);
  const byWorst = (a, b) => sev(a) - sev(b) || (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0);
  const toDecide = [];
  const decided = [];
  for (const e of mine.filter((x) => x.state === "confirmed" || x.state === "proven").sort(byWorst)) {
    const d = decisions.get(`${e.repo}\n${e.fingerprint}`);
    if (d && d.decision !== "open") decided.push({ ...row(e), decision: d.decision, ...(d.log ? { log: d.log } : {}) });
    else toDecide.push(row(e));
  }
  const unclear = mine.filter((x) => x.state === "unclear").map(row);
  const unchallenged = mine.filter((x) => x.state === "suspected").map(row);
  return { to_decide: toDecide, decided, unclear, unchallenged };
}

function triageCmd(args) {
  const runIds = [];
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--also") {
      if (i + 1 >= args.length) throw new CannotRun(`--also needs a run id\n${USAGE}`);
      runIds.push(args[++i]);
    } else if (args[i].startsWith("--also=")) runIds.push(args[i].slice(7));
    else if (args[i].startsWith("--")) throw new CannotRun(`unexpected argument ${JSON.stringify(args[i])}\n${USAGE}`);
    else rest.push(args[i]);
  }
  for (const id of runIds) if (!RUN_ID_RE.test(id)) throw new CannotRun(`--also takes a run id, as new-run made it; got ${JSON.stringify(id)}`);
  if (rest.length !== 1) throw new CannotRun(`triage needs one run folder\n${USAGE}`);
  const dir = runFolder(rest[0]);
  const store = dirname(dirname(dir));
  runIds.unshift(basename(dir));
  const keptPath = join(store, KEPT_FILE);
  if (!existsSync(keptPath)) throw new Refusal(`run ${basename(dir)} is not in the store yet (no ${keptPath})`, "status, then store");
  const k = checkKept(readFileSync(keptPath, "utf8"));
  if (k.errors.length) throw new Refusal(`${keptPath} cannot be read:\n  ${k.errors.join("\n  ")}`, "tell the person; the store's file needs their attention");
  if (!k.kept.runs.some((r) => r.id === basename(dir))) throw new Refusal(`run ${basename(dir)} is not in the store yet`, "status, then store");
  const triagePath = join(store, TRIAGE_FILE);
  let triage = null;
  if (existsSync(triagePath)) {
    const t = checkTriage(readFileSync(triagePath, "utf8"));
    if (t.errors.length) throw new Refusal(`${triagePath} cannot be read:\n  ${t.errors.join("\n  ")}`, "tell the person; the store's file needs their attention");
    triage = t.triage;
  }
  // A closer-look run cut short (never joined and merged) is not in the
  // store: its finding is not lost silently, it is named.
  const stored = new Set(k.kept.runs.map((r) => r.id));
  const missing = runIds.slice(1).filter((id) => !stored.has(id));
  for (const id of missing) process.stderr.write(`security-run: closer-look run ${id} is not in the store (cut short before it was stored); run status on it and follow its next=\n`);
  print({ ...triageList(k.kept, triage, runIds), also_not_in_store: missing });
  return 0;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "server" && rest.length === 0) return server();
    if (cmd === "start") return startCmd(rest);
    if (cmd === "status") return statusCmd(rest);
    if (cmd === "accept") return acceptCmd(rest);
    if (cmd === "reopen") return reopenCmd(rest);
    if (cmd === "give-up") return giveUpCmd(rest);
    if (cmd === "batches") return batchesCmd(rest);
    if (cmd === "join") return joinCmd(rest);
    if (cmd === "store") return storeCmd(rest);
    if (cmd === "triage") return triageCmd(rest);
    throw new CannotRun(`unknown command\n${USAGE}`);
  } catch (e) {
    process.stderr.write(`security-run: ${e.message}\n`);
    if (e instanceof Refusal) {
      process.stderr.write(`next=${e.next}\n`);
      return 1;
    }
    return 3;
  }
}

const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === self) process.exitCode = main(process.argv.slice(2));
