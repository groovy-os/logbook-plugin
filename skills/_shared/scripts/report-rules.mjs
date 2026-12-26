// What a session tells Logbook on its own, as pure functions: no disk, no
// network, no clock, no environment. session-hook.mjs `touched`, `reported`
// and `flush` (flight-hook.mjs) are the hooks; flight-io.mjs sends.
//
// Logbook can warn two agents about a collision only if it knows which files
// each is changing and which branch each will merge into. An agent reports
// that itself, late. These hooks report it as it happens:
//
//   - before an Edit, Write, MultiEdit or NotebookEdit, the file's path inside
//     its git repository is remembered. Only the path: never what is written.
//     A path outside the project's own repository (a linked worktree of it
//     counts; another repository, or a link into one, does not), inside
//     `.git`, or with a part that starts `.env` is never remembered, so it is
//     never sent;
//   - each path is kept with the log its agent was working on when it was
//     changed: the agent's latest claim (logs claimed one after another with
//     no edit between are worked together, as a fused unit is). A report_run
//     on another log does not move it; claiming a log again does;
//   - files changed any other way (a shell command, a script, a commit) are
//     found with git, but only in the worktree the session reported for the
//     log (report_run's `worktree`), never in the folder it was opened in.
//     That folder is remembered with the log. The first flush after it is
//     reported notes what was already changed there (`baseline`: the commit
//     checked out, and each changed path with its modification time and
//     size); later flushes send, as that log's touches, the paths committed
//     on the branch since (first parent, no merges: a merge of the base
//     branch brings nobody's work in) and those changed now that were not
//     changed then, or have changed again since. A commit that another
//     branch, local or remote, also holds is not the agent's: a rebase or a
//     reset onto a base branch that moved brings such commits in, and they are
//     left out (the branch's own copy on a remote still counts). A folder that is a
//     repository's main checkout rather than a linked worktree is never
//     looked in: other people's uncommitted work lives there. With no
//     worktree reported, only the edit tools' paths are sent, as before. An
//     edit tool's file in another repository counts when that repository's
//     worktree is the one reported for the agent's log. git runs only in the
//     flush, which nobody waits for, at most once a minute for each folder
//     and at a stop; a folder git gives no answer for (not there yet, say) is
//     remembered as nothing and asked again at the next flush;
//   - the paths go with report_run as `touches`, at most once a minute and
//     when the agent stops, each log getting only its own, added to the list
//     the run already holds, so the agent's own `touches` are kept;
//   - a pull request's base branch, from `gh pr create` or `gh pr view`, goes
//     with report_run as `base_branch`;
//   - a log claimed, a pull request opened and a pull request merged each post
//     one status to the board channel (send_message, kind "status"), which
//     people on the board read and no agent is ever handed. A merge is never
//     read from what `gh pr merge` prints (outside a terminal it prints nothing
//     on success, and its refusal says "merged" too): after one, GitHub is
//     asked the pull request's state (`gh pr view --json state`), or a
//     `gh pr view` that shows MERGED is taken as it is.
//
// Nothing is sent for a session that has claimed no log (a Flight Deck start
// ref is not a claim), and nothing at all until Logbook says it takes these
// (flight-hook.mjs `flush` reads its tool list): `base_branch`, `kind:
// "status"`, and `quiet` on both report_run and send_message. A call nobody
// is waiting for must hand nothing over: without `quiet`, each reply would
// carry the person's waiting messages (marked delivered, never shown) and the
// run's messages for the agent (marked seen, never read).
//
// Each question to gh and each post is tried by one flush at a time (a `try`
// held for TRY_LEASE_MS) and, when it fails, again later, at most TRIES_MAX
// times; one that worked (`tried` ok) is never tried again.
//
// A subagent's hooks carry its parent's session id. So that one builder's
// files are not reported on another builder's log, each path and each claim
// is kept with a digest of the subagent's id (`agent`), and a log is sent the
// paths of the agents that claimed it. "" is the session itself. A report goes
// under the session's own id, so it is sent only on a log the session itself
// is on (it claimed it, or joined its run as lead, as an orchestrator does):
// otherwise the report would make it a new participant that seems to build.

/** How often, at most, touches are sent. */
export const SEND_EVERY_MS = 60_000;
/** report_run takes at most 500 touches of 300 characters. */
export const TOUCHES_MAX = 500;
const PATH_MAX = 300;
/** report_run's base_branch: at most 255 characters. */
const BRANCH_MAX = 255;
/** report_run's worktree: at most 300 characters. */
const WORKTREE_MAX = 300;
/** The most changed paths a baseline keeps; past it, only what is committed after is sent. */
export const BASELINE_MAX = 2_000;
/** How long Logbook's answer about what it takes is trusted. */
export const CAPS_FOR_MS = 6 * 60 * 60_000;
/** How long one flush holds a try before another may take it: a flush lives at most a minute. */
export const TRY_LEASE_MS = 2 * 60_000;
/** How many times a question to gh or a post is tried before it is given up. */
export const TRIES_MAX = 3;
/** A status for something that happened longer ago than this is not posted: it would be news to nobody. */
export const MILESTONE_FRESH_MS = 60 * 60_000;
/** After that question failed: not asked again for this long. */
export const CAPS_RETRY_MS = 10 * 60_000;

const REF_RE = /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,7}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AGENT_RE = /^[0-9a-f]{12}$/;
const PR_RE = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/([0-9]{1,9})$/;
/** A branch name git would take, near enough, and nothing that could be read as an option. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]{1,255}(?<![./])$/;

const isRef = (v) => typeof v === "string" && REF_RE.test(v);
const slug = (v) => (typeof v === "string" && SLUG_RE.test(v) ? v : null);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
export const isBranch = (v) => typeof v === "string" && v.length <= BRANCH_MAX && BRANCH_RE.test(v);
/** A worktree as report_run takes it: an absolute path, no control characters. */
export const isWorktree = (v) => typeof v === "string" && v.length <= WORKTREE_MAX && (v.startsWith("/") || /^[A-Za-z]:[\\/]/.test(v)) && !/[\u0000-\u001f\u007f]/.test(v);
const COMMIT_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
export const prNumber = (url) => (typeof url === "string" && PR_RE.exec(url)?.[1]) || null;

function parseObject(text) {
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Which paths

/** The absolute path an edit tool is about to write, or null. */
export function editedPath(input) {
  if (!isObject(input) || input.hook_event_name !== "PreToolUse" || !isObject(input.tool_input)) return null;
  if (!["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name)) return null;
  const path = input.tool_input.file_path ?? input.tool_input.notebook_path;
  return typeof path === "string" && path ? path : null;
}

/**
 * A path relative to its repository, as it may be kept and sent, or null:
 * empty, out of the repository (`..`), absolute, inside `.git`, a part that
 * starts `.env` (`.env`, `.env.local`, `.envrc`), a character a path should
 * not have, or longer than report_run takes. `rel` uses / or \ between parts.
 */
export function keptPath(rel) {
  if (typeof rel !== "string" || !rel || rel.length > PATH_MAX) return null;
  if (/[\u0000-\u001f\u007f]/.test(rel)) return null;
  const parts = rel.split(/[\\/]/);
  if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return null;
  if (parts.some((p) => p === ".." || p === "" || p === ".")) return null;
  if (parts.some((p) => p === ".git" || /^\.env/i.test(p))) return null;
  return parts.join("/");
}

// ---------------------------------------------------------------------------
// What is remembered

const logKey = (board, ref) => `${board ?? ""}/${ref}`;
const agentOf = (e) => (typeof e.agent === "string" && AGENT_RE.test(e.agent) ? e.agent : "");

/**
 * The reporting part of a session's file:
 *   touches   [{ path, agent, logs }], oldest first: `logs` the Set of
 *             logKeys the agent was working on when it changed the path (its
 *             latest claim), or null when it had claimed none; each path once
 *             for each agent and claim
 *   current   Map agent → the Set of logKeys its next change goes with
 *   took      Map logKey → Set of agents that claimed or joined it
 *   led       logKeys whose run the session itself joined as lead
 *   prs       [{ url, number, ref, board, agent, base }]: the pull requests
 *             seen for the session's logs, each once; `base` the last seen
 *   milestones [{ key, what, ref, board, url, at }] to post, each once
 *   sent      Map logKey → { n, base }: touches and base already sent
 *   unsent    Map logKey → reports Logbook refused or didn't answer since the
 *             last it took, or the last claim of the log
 *   tries     Map try key → { ok, fails, open: [{ by, at }] }: what was tried
 *             (a base asked of gh, a merge checked, a status posted)
 *   checks    [{ id, url, ref, board }]: merges to confirm with gh, each its
 *             own attempt, not yet answered or given up
 *   worktrees Map logKey → { path, agent }: the folder last reported as the
 *             log's worktree
 *   baselines Map baselineKey → { head, dirty: Map path → stamp, over,
 *             unlinked }: what was already changed there when it was first
 *             looked in; `unlinked` when it was no linked worktree, so it is
 *             never looked in again
 * A touch found with git names its log (`ref`, `board`) and is that log's,
 * whatever the agent claimed since.
 */
export function readReports(text) {
  const touches = [];
  const seen = new Set();
  // Each agent's work: the logs its latest claims took, and whether it changed a file since.
  const work = new Map();
  let claims = 0;
  const unsent = new Map();
  const took = new Map();
  const led = new Set();
  const prs = new Map();
  const milestones = new Map();
  const sent = new Map();
  const tries = new Map();
  const checks = new Map();
  const worktrees = new Map();
  const baselines = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const e = line.trim() ? parseObject(line) : null;
    if (!e || e.v !== 1) continue;
    const board = slug(e.board);
    if (e.kind === "touch" && isRef(e.ref)) {
      // Found with git, for a log named: not a change the agent's claims are worked out from.
      const path = keptPath(e.path);
      const key = logKey(board, e.ref);
      const agent = agentOf(e);
      if (path && !seen.has(`${agent}\n${path}\nlog:${key}`)) {
        seen.add(`${agent}\n${path}\nlog:${key}`);
        touches.push({ path, agent, logs: new Set([key]) });
      }
    } else if (e.kind === "worktree" && isRef(e.ref) && isWorktree(e.path)) {
      worktrees.set(logKey(board, e.ref), { path: e.path, agent: agentOf(e) });
    } else if (e.kind === "baseline" && isRef(e.ref) && isWorktree(e.wt) && (e.head === null || COMMIT_RE.test(e.head ?? "")) && Array.isArray(e.dirty)) {
      const key = baselineKey(board, e.ref, e.wt);
      if (baselines.has(key)) continue;
      const dirty = new Map();
      for (const d of e.dirty.slice(0, BASELINE_MAX)) if (Array.isArray(d) && keptPath(d[0]) && typeof d[1] === "string") dirty.set(keptPath(d[0]), d[1]);
      baselines.set(key, { head: e.head ?? null, dirty, over: e.over === true, unlinked: e.unlinked === true });
    } else if (e.kind === "touch") {
      const path = keptPath(e.path);
      const agent = agentOf(e);
      const w = work.get(agent) ?? null;
      if (w) w.changed = true;
      if (path && !seen.has(`${agent}\n${path}\n${w?.id ?? ""}`)) {
        seen.add(`${agent}\n${path}\n${w?.id ?? ""}`);
        touches.push({ path, agent, logs: w?.logs ?? null });
      }
    } else if (e.kind === "took" && isRef(e.ref)) {
      const key = logKey(board, e.ref);
      const agent = agentOf(e);
      if (!took.has(key)) took.set(key, new Set());
      took.get(key).add(agent);
      // A claim moves the agent's work to the log; a report on it (a join) only when it had none.
      const w = work.get(agent);
      if (e.claim === true || !w) {
        if (!w || w.changed) work.set(agent, { id: ++claims, logs: new Set([key]), changed: false });
        else w.logs.add(key);
      }
      if (e.claim === true) unsent.delete(key);
    } else if (e.kind === "led" && isRef(e.ref) && !agentOf(e)) {
      led.add(logKey(board, e.ref));
    } else if (e.kind === "pr-seen" && isRef(e.ref) && prNumber(e.url)) {
      const p = prs.get(e.url) ?? { url: e.url, number: prNumber(e.url), ref: e.ref, board, agent: agentOf(e), base: null };
      if (isBranch(e.base)) p.base = e.base;
      prs.set(e.url, p);
    } else if (e.kind === "milestone" && isRef(e.ref) && ["claimed", "pr", "merged"].includes(e.what)) {
      const url = prNumber(e.url) ? e.url : null;
      const key = milestoneKey(e.what, board, e.ref, url);
      if (!milestones.has(key)) milestones.set(key, { key, what: e.what, ref: e.ref, board, url, at: Date.parse(e.at) || 0 });
    } else if (e.kind === "sent" && isRef(e.ref)) {
      sent.set(logKey(board, e.ref), { n: Number.isInteger(e.n) ? e.n : 0, base: isBranch(e.base) ? e.base : null });
      unsent.delete(logKey(board, e.ref));
    } else if (e.kind === "unsent" && isRef(e.ref)) {
      unsent.set(logKey(board, e.ref), (unsent.get(logKey(board, e.ref)) ?? 0) + 1);
    } else if ((e.kind === "try" || e.kind === "tried") && typeof e.key === "string" && typeof e.by === "string") {
      const t = tries.get(e.key) ?? { ok: false, fails: 0, open: [] };
      if (e.kind === "try") t.open.push({ by: e.by, at: Date.parse(e.at) || 0 });
      else {
        t.open = t.open.filter((o) => o.by !== e.by);
        if (e.ok === true) t.ok = true;
        else t.fails += 1;
      }
      tries.set(e.key, t);
    } else if (e.kind === "merge-check" && isRef(e.ref) && prNumber(e.url) && typeof e.id === "string" && e.id) {
      if (!checks.has(e.id)) checks.set(e.id, { id: e.id, url: e.url, ref: e.ref, board });
    }
  }
  const current = new Map([...work].map(([agent, w]) => [agent, w.logs]));
  const state = { touches, current, took, led, prs: [...prs.values()], milestones: [...milestones.values()], sent, unsent, tries, checks: [], worktrees, baselines };
  state.checks = [...checks.values()].filter((c) => !["done", "spent"].includes(tryState(state, checkKey(c))) && !milestones.has(milestoneKey("merged", c.board, c.ref, c.url)));
  return state;
}

/**
 * The folder the session itself (not a subagent) reported as its worktree
 * with report_run, for the open logs it works on now: the place the
 * between-turns read says it asks from, exactly as it was reported. Null when
 * it reported none, or two different ones: picking one would be a guess.
 */
export function ownWorktree(state, logs) {
  const open = new Set(logs.filter((l) => !l.closed).map((l) => logKey(l.board ?? null, l.ref)));
  const paths = new Set();
  for (const key of state.current?.get("") ?? []) {
    const wt = open.has(key) ? state.worktrees?.get(key) : null;
    if (wt && wt.agent === "") paths.add(wt.path);
  }
  return paths.size === 1 ? [...paths][0] : null;
}

export const milestoneKey = (what, board, ref, url) => `${what}|${board ?? ""}|${ref}|${prNumber(url) ?? ""}`;
/** A baseline is the log's in one folder: a worktree reported anew gets one of its own. */
export const baselineKey = (board, ref, wt) => `${board ?? ""}/${ref}\n${wt}`;

/** The try keys: a status posted, a base asked of gh, one merge checked with gh. */
export const postKey = (m) => `post|${m.key}`;
export const baseKey = (p) => `base|${p.url}`;
export const checkKey = (c) => `merge|${c.id}`;

/**
 * Where a try stands at `now`: "done" (it worked), "busy" (a flush holds it),
 * "spent" (it failed TRIES_MAX times) or "free" (to try now). A try whose
 * flush died without saying is free again after TRY_LEASE_MS, and counts as
 * a failure.
 */
export function tryState(state, key, now = Date.now()) {
  const t = state.tries.get(key);
  if (!t) return "free";
  if (t.ok) return "done";
  const dead = t.open.filter((o) => now - o.at >= TRY_LEASE_MS).length;
  if (t.fails + dead >= TRIES_MAX) return "spent";
  return t.open.some((o) => now - o.at < TRY_LEASE_MS) ? "busy" : "free";
}

/** Whether the flush that wrote `by` holds the try: the first live one of it. */
export const holds = (state, key, by, now = Date.now()) => state.tries.get(key)?.open.find((o) => now - o.at < TRY_LEASE_MS)?.by === by;

// ---------------------------------------------------------------------------
// What a finished tool call says

/** The words of a shell command, close enough: quotes off, split on blanks and operators. */
function words(command) {
  const out = [];
  const re = /'([^']*)'|"((?:\\.|[^"\\])*)"|([^\s;&|()<>]+)|([;&|()]+)/g;
  for (const m of String(command ?? "").matchAll(re)) out.push(m[4] !== undefined ? { op: m[4] } : m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Each `gh pr <verb> …` in a command, as { verb, args }. */
export function ghPr(command) {
  const all = words(command);
  const found = [];
  for (let i = 0; i < all.length; i++) {
    if (typeof all[i] !== "string" || !/(^|\/)gh$/.test(all[i]) || all[i + 1] !== "pr" || typeof all[i + 2] !== "string") continue;
    const args = [];
    for (let j = i + 3; j < all.length && typeof all[j] === "string"; j++) args.push(all[j]);
    found.push({ verb: all[i + 2], args });
  }
  return found;
}

/** A flag's value: `--base x`, `--base=x`, `-B x`. */
function flag(args, long, short) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === long || (short && args[i] === short)) return args[i + 1] ?? null;
    if (args[i].startsWith(`${long}=`)) return args[i].slice(long.length + 1);
  }
  return null;
}

/** What a shell command printed, stdout and stderr. */
const printed = (input) => (isObject(input.tool_response) ? ["stdout", "stderr"].map((k) => (typeof input.tool_response[k] === "string" ? input.tool_response[k] : "")).join("\n") : "");

/** What `gh pr view` printed, as { url, base, merged, title }: from --json, or from its plain (non-terminal) form. */
export function prViewed(out) {
  const json = parseObject(String(out ?? "").trim());
  if (json) {
    return {
      url: prNumber(json.url) ? json.url : null,
      base: isBranch(json.baseRefName) ? json.baseRefName : null,
      merged: json.state === "MERGED" || (typeof json.mergedAt === "string" && json.mergedAt !== ""),
      title: typeof json.title === "string" ? json.title : "",
    };
  }
  const field = (name) => new RegExp(`^${name}:\\t(.*)$`, "m").exec(String(out ?? ""))?.[1]?.trim() ?? null;
  const url = field("url");
  return { url: prNumber(url) ? url : null, base: null, merged: field("state") === "MERGED", title: field("title") ?? "" };
}

const refIn = (text, logs) => logs.filter((l) => new RegExp(`\\b${l.ref}\\b`, "i").test(text));

/**
 * The events a finished tool call adds, for a session whose open logs are
 * `logs` ([{ ref, board }]), as seen by `agent` ("" for the session itself):
 *   claims       → took (and a "claimed" milestone for a claim, not a join)
 *   gh pr create → pr-seen (with --base), and a "pr" milestone
 *   gh pr view   → pr-seen with its base; a "merged" milestone once merged
 *   gh pr merge  → a "merged" milestone
 *   report_run with a pr → pr-seen, and a "pr" milestone
 * `claims` is session-rules.mjs claimsIn's answer for the same input.
 */
export function reportsIn({ input, claims = [], logs = [], state, agent = "" }) {
  if (!isObject(input) || input.hook_event_name !== "PostToolUse" || !isObject(input.tool_input)) return [];
  const tag = agent ? { agent } : {};
  const events = [];
  // A lead builds nothing, and a reviewer or an observer only watches; the
  // session's own lead join is kept, so its subagents' reports may go there.
  for (const c of claims) if (c.kind === "claim" && isRef(c.ref) && c.role === "lead" && !agent) events.push({ kind: "led", ref: c.ref, ...(c.board ? { board: c.board } : {}) });
  claims = claims.filter((c) => c.kind === "claim" && isRef(c.ref) && c.role !== "lead");
  for (const c of claims) {
    // A claim (or a contributor's join) is work on the log; a report's join is not news of that.
    events.push({ kind: "took", ref: c.ref, ...(c.board ? { board: c.board } : {}), ...(!c.role || c.role === "contributor" ? { claim: true } : {}), ...tag });
    if (!c.role) events.push({ kind: "milestone", what: "claimed", ref: c.ref, ...(c.board ? { board: c.board } : {}) });
  }
  // The session's logs, with the ones just claimed: which of them this agent has.
  const all = [...logs];
  for (const c of claims) if (!all.some((l) => l.ref === c.ref && l.board === (c.board ?? null))) all.push({ ref: c.ref, board: c.board ?? null });
  const mine = all.filter((l) => (state.took.get(logKey(l.board, l.ref)) ?? new Set([""])).has(agent) || claims.some((c) => c.ref === l.ref));
  const known = (url) => state.prs.find((p) => p.url === url) ?? null;
  const pr = (url, log, base) => {
    events.push({ kind: "pr-seen", url, ref: log.ref, ...(log.board ? { board: log.board } : {}), ...(base ? { base } : {}), ...tag });
  };

  if (input.tool_name === "Bash") {
    const command = typeof input.tool_input.command === "string" ? input.tool_input.command : "";
    const out = printed(input);
    for (const { verb, args } of ghPr(command)) {
      if (verb === "create") {
        const url = /https:\/\/\S+\/pull\/[0-9]+/.exec(out)?.[0] ?? null;
        if (!prNumber(url)) continue;
        // The log its title, branch or words name, else the one this agent claimed last.
        const pool = mine.length ? mine : all;
        const log = (refIn(command, pool).length ? refIn(command, pool) : pool).at(-1);
        if (!log) continue;
        const base = flag(args, "--base", "-B");
        pr(url, log, isBranch(base) ? base : null);
        events.push({ kind: "milestone", what: "pr", ref: log.ref, ...(log.board ? { board: log.board } : {}), url });
      } else if (verb === "view") {
        const seen = prViewed(out);
        if (!seen.url) continue;
        const was = known(seen.url);
        const log = was ? { ref: was.ref, board: was.board } : refIn(seen.title, mine.length ? mine : all).at(-1);
        if (!log) continue;
        if (!was || (seen.base && seen.base !== was.base)) pr(seen.url, log, seen.base);
        if (seen.merged) events.push({ kind: "milestone", what: "merged", ref: log.ref, ...(log.board ? { board: log.board } : {}), url: seen.url });
      } else if (verb === "merge") {
        // What it printed says nothing either way: GitHub is asked (flush).
        if (args.includes("--auto") || args.includes("--disable-auto")) continue;
        const named = args.find((a) => !a.startsWith("-"));
        // A URL names one pull request; a number, the session's of that number.
        const byNumber = named && /^[0-9]{1,9}$/.test(named) ? state.prs.filter((p) => p.number === named) : [];
        // No pull request named: the current branch's, the last this agent opened.
        const was = !named
          ? state.prs.filter((p) => mine.some((l) => l.ref === p.ref && (l.board ?? null) === (p.board ?? null))).at(-1)
          : prNumber(named)
            ? state.prs.find((p) => p.url === named.replace(/\/+$/, ""))
            : byNumber.length === 1
              ? byNumber[0]
              : null;
        if (was) events.push({ kind: "merge-check", url: was.url, ref: was.ref, ...(was.board ? { board: was.board } : {}) });
      }
    }
    return events;
  }

  const m = /^mcp__(.*logbook.*)__([a-z_]+)$/i.exec(typeof input.tool_name === "string" ? input.tool_name : "");
  // The folder an agent building the log says it works in: where its other changes are looked for.
  // Only from a report Logbook answered (`claims` has its logs), by one who builds (not a lead).
  if (m && m[2] === "report_run" && isWorktree(input.tool_input.worktree)) {
    for (const c of claims) {
      const was = state.worktrees?.get(logKey(c.board ?? null, c.ref));
      if (was?.path === input.tool_input.worktree && was.agent === agent) continue;
      events.push({ kind: "worktree", ref: c.ref, ...(c.board ? { board: c.board } : {}), path: input.tool_input.worktree, ...tag });
    }
  }

  // report_run with a pull request, the tool itself.
  if (m && m[2] === "report_run" && prNumber(input.tool_input.pr) && !["reviewer", "observer"].includes(input.tool_input.role)) {
    const ref = typeof input.tool_input.ref === "string" ? input.tool_input.ref.trim().toUpperCase() : null;
    const log = all.find((l) => l.ref === ref || l.ref.endsWith(`-${ref}`));
    if (log && !known(input.tool_input.pr)) {
      pr(input.tool_input.pr, log, null);
      events.push({ kind: "milestone", what: "pr", ref: log.ref, ...(log.board ? { board: log.board } : {}), url: input.tool_input.pr });
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// What to send

/**
 * The report_run calls due now, for the session's open logs ([{ ref, board }]):
 * [{ ref, board, touches, base, n }], `touches` null when only the base goes. A log is sent the paths of the agents
 * that claimed it (the session's own when none is known) and the base of its
 * latest pull request, when either changed since it was last sent: new paths
 * once a minute has passed since the last send, or at `stop` (the agent is
 * stopping); a new base at once. A log whose pull request merged is sent
 * nothing more.
 */
export function reportsDue({ logs, state, timers = {}, now, stop = false }) {
  const waited = stop || now - (timers.sentAt ?? 0) >= SEND_EVERY_MS;
  const due = [];
  for (const l of logs) {
    if (mergedLog(state, l.ref, l.board ?? null)) continue;
    const key = logKey(l.board, l.ref);
    if (!onRun(state, key)) continue;
    // Logbook refused or didn't answer this log's report TRIES_MAX times since it last took one: left alone until it is claimed again.
    if ((state.unsent.get(key) ?? 0) >= TRIES_MAX) continue;
    // Only this log's own paths: changed while an agent was working on it. A
    // change made while its agent had claimed nothing goes with no log.
    const own = state.touches.filter((t) => t.logs?.has(key));
    const all = [...new Set(own.map((t) => t.path))];
    const paths = all.slice(-TOUCHES_MAX);
    const base = state.prs.filter((p) => p.ref === l.ref && (p.board ?? null) === (l.board ?? null) && p.base).at(-1)?.base ?? null;
    const was = state.sent.get(key) ?? { n: 0, base: null };
    // A new base is sent at once: it changes rarely, and it is what others merge against.
    // Counted before the cap: a log past TOUCHES_MAX paths still sends its newest.
    const fresh = waited && all.length > was.n;
    if (fresh || (base && base !== was.base)) due.push({ ref: l.ref, board: l.board ?? null, touches: fresh ? paths : null, base, n: fresh ? all.length : was.n });
  }
  return due;
}

/** The most folders one flush looks in; the rest are looked in at the next, longest waiting first. */
export const SCAN_PATHS_MAX = 8;

/** The timer that says when a worktree's folder was last looked in. */
export const scanKey = (path) => `scannedAt:${path}`;

/**
 * The worktrees to look in now, for the session's open logs: [{ ref, board,
 * path, agent, baseline }], `baseline` null when it was never looked in (that
 * is due at once). Looked in again once a minute has passed since the last
 * time, or at `stop`, and only once Logbook takes touches (`timers.capsTouches`).
 */
export function scansDue({ logs, state, timers = {}, now, stop = false }) {
  const due = [];
  // Each folder keeps its own time, so one looked in doesn't keep another waiting.
  const waited = (path) => stop || now - (timers[scanKey(path)] ?? 0) >= SEND_EVERY_MS;
  for (const l of logs) {
    const key = logKey(l.board, l.ref);
    const wt = state.worktrees?.get(key);
    if (!wt || mergedLog(state, l.ref, l.board ?? null) || !onRun(state, key)) continue;
    const baseline = state.baselines.get(baselineKey(l.board ?? null, l.ref, wt.path)) ?? null;
    // Found to be no linked worktree (a main checkout): never looked in again.
    if (baseline?.unlinked) continue;
    if (!baseline || (timers.capsTouches && waited(wt.path))) due.push({ ref: l.ref, board: l.board ?? null, path: wt.path, agent: wt.agent, baseline });
  }
  return due;
}

/**
 * The paths changed in a worktree since its baseline, as they may be sent:
 * `committed` (paths of the commits since the baseline's), and of `dirty`
 * ([[path, stamp]], what git says is changed now) those that were not changed
 * then or whose stamp moved since. A baseline that was too big to keep whole
 * lets only the committed ones through.
 */
export function changedSince(baseline, { committed = [], dirty = [] }, sent = new Set()) {
  const out = new Set();
  for (const p of committed) if (keptPath(p)) out.add(keptPath(p));
  for (const [p, stamp] of dirty) {
    const path = keptPath(p);
    if (!path || baseline.over) continue;
    if (baseline.dirty.get(path) !== stamp) out.add(path);
  }
  // What was sent already is left out first: the cap is never filled by it.
  return [...out].filter((p) => !sent.has(p)).slice(0, TOUCHES_MAX);
}

/** The milestones not yet posted, for the session's open logs. */
export function milestonesDue({ logs, state, now = Date.now() }) {
  return state.milestones.filter(
    (m) => now - m.at <= MILESTONE_FRESH_MS && tryState(state, postKey(m), now) === "free" && logs.some((l) => l.ref === m.ref && (l.board ?? null) === (m.board ?? null)),
  );
}

/** Whether the session itself is on the log's run: it claimed it, led it, or (claimed before these hooks kept who) nothing says otherwise. */
const onRun = (state, key) => (!state.took.has(key) && !state.led.has(key)) || state.led.has(key) || state.took.get(key).has("");

/** Whether a pull request of the log merged: its work is in, so its touches are no longer sent. */
export const mergedLog = (state, ref, board) => state.milestones.some((m) => m.what === "merged" && m.ref === ref && (m.board ?? null) === (board ?? null));

/**
 * Whether a flush would have anything to do now: Logbook's tools to read, a
 * report or a status due, or a base to ask gh for. What a Logbook was found
 * not to take is not counted.
 */
export function flushDue({ logs, state, timers = {}, now, stop = false }) {
  if (!logs.length) return false;
  if (capsDue(timers, now)) return true;
  if (scansDue({ logs, state, timers, now, stop }).length) return true;
  if (timers.capsTouches && (reportsDue({ logs, state, timers, now, stop }).length || basesToAsk(state, now).length)) return true;
  return Boolean(timers.capsStatuses && (milestonesDue({ logs, state, now }).length || checksDue(state, now).length));
}

/** The pull requests whose base nobody has said yet, free to ask gh about. */
export const basesToAsk = (state, now = Date.now()) => state.prs.filter((p) => !p.base && tryState(state, baseKey(p), now) === "free");

/** The merges free to confirm with gh now. */
export const checksDue = (state, now = Date.now()) => state.checks.filter((c) => tryState(state, checkKey(c), now) === "free");

/** The status a milestone posts: one line people on the board read. */
export function statusText(m, base = null) {
  const n = prNumber(m.url);
  if (m.what === "claimed") return `Claimed ${m.ref}.`;
  if (m.what === "pr") return `Opened pull request #${n} for ${m.ref}${base ? ` into ${base}` : ""}: ${m.url}`;
  return `Merged pull request #${n} for ${m.ref}: ${m.url}`;
}

/**
 * Whether Logbook's tools/list answer takes what these hooks send: { touches, statuses }.
 *
 * QUIET. Every call `flush` makes passes `quiet: true`, and a tool is called
 * only once it lists `quiet: {type: "boolean"}`: report_run (with
 * base_branch) for touches and bases, send_message (with kind "status") for
 * statuses, each on its own. On a quiet call Logbook is to hand over nothing
 * and move no mark: no message envelope and nothing stamped delivered; no run
 * messages and the seen mark left where it is; the participant's ended mark,
 * last-active time and joined-since mark left as they are, and no seat joined,
 * created or taken over; the run's reported_at not moved and no criterion
 * frozen; a log with no open run answered no_open_run with nothing written,
 * closed runs included; every refusal {error, message} in a JSON content[0].
 * The PR's "Server change needed" is the whole contract.
 */
export function capsIn(result) {
  const tools = Array.isArray(result?.tools) ? result.tools : [];
  const props = (name) => tools.find((t) => isObject(t) && t.name === name)?.inputSchema?.properties ?? {};
  const kind = props("send_message").kind;
  const kinds = Array.isArray(kind?.enum) ? kind.enum : [];
  // `quiet` on both: a call the hook makes hands the person nothing (see QUIET).
  const quiet = (name) => isObject(props(name).quiet) && props(name).quiet.type === "boolean";
  return { touches: isObject(props("report_run").base_branch) && quiet("report_run"), statuses: kinds.includes("status") && quiet("send_message") };
}

/** Whether to ask Logbook again what it takes. */
export const capsDue = (timers, now) => now - (timers.capsAt ?? 0) >= (timers.capsFailed ? CAPS_RETRY_MS : CAPS_FOR_MS);

/** The touches a report_run answer says the run holds, or null when it doesn't say. */
export function touchesIn(result) {
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    const v = typeof block?.text === "string" ? parseObject(block.text) : null;
    if (v && Array.isArray(v.touches)) return v.touches.filter((t) => typeof t === "string");
  }
  return null;
}

/** What the run holds with the hook's paths added: each once, the newest kept when over the limit. */
export function withTouches(stored, paths) {
  const named = new Set(paths);
  const merged = [...stored.filter((t) => !named.has(t)), ...paths];
  return merged.slice(-TOUCHES_MAX);
}
