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
//   node security-run.mjs triage <run folder> [--also <run id>]...
//
// Every command but server, status and triage changes the run: it refuses a
// link anywhere in the run folder and a run folder inside a git working tree,
// makes every folder 0700 and every file 0600, and works under the store's
// lock on work/. Every refusal says what is wrong and, on a line of its own,
// `next=` the step that gets the run moving again.
//
// Exit codes: 0 done (a step already done is done: nothing changes), 1 refused
// (nothing changed; see next=), 3 could not run (a missing or bad argument).

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, chmodSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEPT_FILE, RUN_ID_RE, SEVERITIES, TRIAGE_FILE, checkCoverage, checkKept, checkNotes, checkRun, checkRunFindings, checkTriage, parseFingerprint } from "../../_shared/scripts/security-rules.mjs";
import { takeLock, writeWhole } from "../../_shared/scripts/security-store.mjs";
import { DEFAULT_ORIGIN, originOf, validKey } from "../../harness/scripts/harness-rules.mjs";
import { readMcpConfig } from "../../harness/scripts/harness-io.mjs";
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
  let d = realpathSync(dir);
  for (;;) {
    try {
      lstatSync(join(d, ".git"));
      throw new Refusal(`${dir} is inside the git working tree ${d}. Findings never go into a repo; nothing written.`, "use the run folder security-store.mjs new-run made");
    } catch (e) {
      if (e instanceof Refusal) throw e;
    }
    const up = dirname(d);
    if (up === d) return;
    d = up;
  }
}

function runFolder(arg) {
  if (!arg) throw new CannotRun(`a run folder is required\n${USAGE}`);
  const dir = resolve(arg);
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) throw new CannotRun(`no run folder at ${dir}: make one with security-store.mjs new-run`);
  refuseGitTree(dir);
  return dir;
}

/**
 * Walk the run folder: a link anywhere is refused (the run folder holds plain
 * files only); with `tighten`, every folder becomes 0700 and every file 0600,
 * whoever wrote it.
 */
function walk(dir, { tighten }) {
  // Another command may remove a file of its own (its lock, a temporary
  // ledger) while this walk runs: a file gone in between is skipped.
  const gone = (e) => e && e.code === "ENOENT";
  const visit = (d) => {
    try {
      if (tighten) chmodSync(d, 0o700);
    } catch (e) {
      if (gone(e)) return;
      throw e;
    }
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      let st;
      try {
        st = lstatSync(p);
      } catch (e) {
        if (gone(e)) continue;
        throw e;
      }
      if (st.isSymbolicLink()) throw new Refusal(`${p} is a link; the run folder holds plain files only. Nothing changed.`, "remove that link, then run the command again");
      if (st.isDirectory()) visit(p);
      else if (tighten)
        try {
          chmodSync(p, 0o600);
        } catch (e) {
          if (!gone(e)) throw e;
        }
    }
  };
  visit(dir);
}

const work = (dir) => join(dir, "work");
const slotDir = (dir, slot) => join(dir, "work", "slots", slot);
const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

/** Whether the store holds this run: its id in the board's findings.json. */
function isStored(dir) {
  const text = readIf(join(dirname(dirname(dir)), KEPT_FILE));
  if (text === null) return false;
  const k = checkKept(text);
  return !k.errors.length && k.kept.runs.some((r) => r.id === basename(dir));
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
 * ledger, then old slots removed and readers' inputs written. A command
 * stopped anywhere is finished by running it again.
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
  // join's five files: after the ledger, so a join cut short is finished by joining again.
  if (effects.outputs) for (const f of OUTPUTS) writeWhole(join(dir, f), effects.outputs[f]);
}

/**
 * A command that changes the run: the walk, the lock, the run's state, then
 * `step(ledger)` → { ledger, effects }. NEW, BROKEN and STORED runs are
 * refused here (start handles NEW itself).
 */
function mutate(dir, step, { allowNew = false, stored } = {}) {
  walk(dir, { tighten: true });
  if (!existsSync(work(dir))) {
    if (!allowNew) throw new Refusal("this run has not started: there is no work/ledger.json", "start");
    mkdirSync(work(dir), { mode: 0o700 });
  }
  const unlock = takeLock(work(dir));
  try {
    for (const f of readdirSync(work(dir))) if (/^\.ledger\.json\..*\.tmp$/.test(f)) rmSync(join(work(dir), f), { force: true });
    const st = readLedger(dir);
    if (st.state === "BROKEN") throw new Refusal(`work/${LEDGER} cannot be trusted:\n  ${st.errors.join("\n  ")}`, BROKEN_NEXT);
    if (st.state === "NEW" && !allowNew) throw new Refusal("this run has not started: there is no work/ledger.json", "start");
    if (st.state === "OK" && isStored(dir)) {
      if (stored) return stored(st.ledger);
      throw new Refusal(`run ${basename(dir)} is in the store already; it does not change any more`, STORED_NEXT);
    }
    const r = step(st.state === "NEW" ? null : st.ledger);
    apply(dir, r);
    return r;
  } finally {
    unlock();
  }
}

/** What the run looks like now, for status and for every command's answer. */
function describe(dir, l) {
  const p = phase(l);
  const outputsPresent = OUTPUTS.every((f) => existsSync(join(dir, f)));
  const inputsMissing = (l.batches || []).filter((b) => b.state === "pending" && !existsSync(join(slotDir(dir, b.slot), "findings.jsonl"))).map((b) => b.id);
  const map = l.kind === "audit" ? compareScope(l.scope, mapNow(l.root)) : null;
  const f = fullnessOf(l, map);
  let next = nextStep(l);
  if (p === "JOINED") next = outputsPresent ? `merge (the store's): security-store.mjs merge ${dir}` : "join (the run's files are missing)";
  else if (inputsMissing.length) next = `batches (the input file of ${inputsMissing.join(", ")} is missing)`;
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
    out.warning = map.readable ? "the map changed since the run started: this run will not be full (carry on, or start a new run)" : "the map cannot be read at the run's root: this run will not be full";
  return out;
}

const print = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");

// ---------------------------------------------------------------------------
// Commands

function startCmd(args) {
  const opts = parseArgs(args, ["root", "repo", "commit", "depth", "narrow", "kinds", "closer"], ["lane"]);
  if (opts._.length !== 1) throw new CannotRun(`start needs one run folder\n${USAGE}`);
  const dir = runFolder(opts._[0]);
  if (!RUN_ID_RE.test(basename(dir))) throw new CannotRun(`${dir} is not a run folder security-store.mjs new-run made`);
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
      const base = { run: basename(dir), repo: ask.repo, commit: ask.commit, startedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") };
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
  walk(dir, { tighten: false });
  const st = readLedger(dir);
  if (st.state === "NEW") return print({ run: basename(dir), phase: "NEW", next: "start" }), 0;
  if (st.state === "BROKEN") return print({ run: basename(dir), phase: "BROKEN", errors: st.errors, next: BROKEN_NEXT }), 0;
  const out = describe(dir, st.ledger);
  if (isStored(dir)) Object.assign(out, { phase: "STORED", next: STORED_NEXT });
  print(out);
  return 0;
}

function acceptCmd(args) {
  const opts = parseArgs(args, ["lane", "batch"]);
  if (opts._.length !== 1) throw new CannotRun(`accept needs one run folder\n${USAGE}`);
  const w = workerArg(opts, "accept");
  const dir = runFolder(opts._[0]);
  const r = mutate(dir, (l) => {
    if (w.lane !== undefined) {
      const lane = l.lanes.find((x) => x.id === w.lane);
      const at = lane ? slotDir(dir, lane.slot) : null;
      return acceptLane(l, w.lane, at ? { findings: readIf(join(at, "findings.jsonl")), coverage: readIf(join(at, "coverage.json")), notes: readIf(join(at, "notes.jsonl")) } : {});
    }
    const b = (l.batches || []).find((x) => x.id === w.batch);
    return acceptBatch(l, w.batch, b ? readIf(join(slotDir(dir, b.slot), "verdicts.jsonl")) : null);
  });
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
      const j = markJoined(l, new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), map);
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
        return { ledger: l };
      },
    },
  );
  print({ ...result.counts, next: result.stored ? STORED_NEXT : `merge (the store's): security-store.mjs merge ${dir}` });
  return 0;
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
  const s = serverFor({ envKey: process.env.LOGBOOK_API_KEY || "", mcp: readMcpConfig(dir) });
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
  if (!existsSync(keptPath)) throw new Refusal(`run ${basename(dir)} is not in the store yet (no ${keptPath})`, `merge (the store's): security-store.mjs merge ${dir}`);
  const k = checkKept(readFileSync(keptPath, "utf8"));
  if (k.errors.length) throw new Refusal(`${keptPath} cannot be read:\n  ${k.errors.join("\n  ")}`, "tell the person; the store's file needs their attention");
  if (!k.kept.runs.some((r) => r.id === basename(dir))) throw new Refusal(`run ${basename(dir)} is not in the store yet`, `status, then merge (the store's): security-store.mjs merge ${dir}`);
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
  for (const id of missing) process.stderr.write(`security-run: closer-look run ${id} is not in the store (cut short before join and merge); run status on it and follow its next=\n`);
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
