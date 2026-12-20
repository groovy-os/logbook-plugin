// The map check's rules, as pure functions: no git, no disk, no clock.
//
// `checkMap` takes the repo's file list and the raw text of every map file and
// returns { errors, drift, info, coverage }. The command line in map-check.mjs
// only gathers that input. Keeping the two apart lets the same rules be
// reimplemented elsewhere (Flight Deck) against the cases in test/.

export const MAP_ROOT = ".logbook/map";

export const BAND_MIN = 3;
export const BAND_MAX = 7;
export const TOP_LEVEL_PER_BAND_MAX = 12;
export const TOP_LEVEL_MAX = 60; // top-level nodes of every kind but library and service
export const TOP_LEVEL_LIBRARY_SERVICE_MAX = 20; // top-level library and service nodes, together
export const CHILDREN_MAX = 12;
export const SUMMARY_MAX = 80;
// many-high-risks: more than this share of a map's risks are high, once it has at least HIGH_RISK_MIN_COUNT
export const HIGH_RISK_SHARE_MAX = 0.25;
export const HIGH_RISK_MIN_COUNT = 12;

export const KINDS = ["surface", "route", "module", "job", "table", "store", "data", "library", "service"];
export const HOWS = ["calls", "reads", "writes", "reads-writes", "renders", "emits", "imports"];
export const LEVELS = ["info", "watch", "high"];
// What a risk is about. Optional: a risk without one is unsorted, and a kind
// outside this list is info (viewers treat that risk as unsorted too).
export const RISK_KINDS = ["security", "data", "failure", "performance", "upkeep"];
// Kinds with their own overall limit; every other kind (an unknown one too)
// counts toward TOP_LEVEL_MAX.
export const LIBRARY_SERVICE_KINDS = ["library", "service"];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// `owner/name`, as a code host names a repo.
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const isRepo = (v) => typeof v === "string" && REPO_RE.test(v) && !v.split("/").some((p) => p === "." || p === "..");

// ---------------------------------------------------------------------------
// Globs
//
// `*` matches any run of characters within one path segment (including none).
// `**` as a whole segment matches any number of segments, including none.
// A pattern ending in `/` matches everything under that directory: at least
// one more segment. Every other character is literal. Matching is
// case-sensitive and works on `/`-separated repo-relative paths.

// Why a pattern is malformed, or null when it is fine.
export function globProblem(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0) return "empty pattern";
  if (pattern.startsWith("/")) return "must be relative to the repo root (no leading /)";
  const body = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  for (const seg of body.split("/")) {
    if (seg === "") return "empty path segment (//)";
    if (seg === "." || seg === "..") return `"${seg}" segments are not allowed`;
  }
  return null;
}

// Does `seg` match the single-segment pattern `pat` (where `*` is a wildcard)?
function matchSegment(pat, seg) {
  // Classic two-pointer wildcard match with backtracking to the last `*`.
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < seg.length) {
    if (p < pat.length && pat[p] !== "*" && pat[p] === seg[s]) {
      p++;
      s++;
    } else if (p < pat.length && pat[p] === "*") {
      star = p++;
      mark = s;
    } else if (star !== -1) {
      p = star + 1;
      s = ++mark;
    } else {
      return false;
    }
  }
  while (p < pat.length && pat[p] === "*") p++;
  return p === pat.length;
}

const ANY = Symbol("any segments"); // `**`: zero or more
const SOME = Symbol("some segments"); // trailing `/`: one or more

function compile(pattern) {
  const dir = pattern.endsWith("/");
  const segs = (dir ? pattern.slice(0, -1) : pattern).split("/").map((s) => (s === "**" ? ANY : s));
  if (dir) segs.push(SOME);
  return segs;
}

export function matchGlob(pattern, path) {
  const pat = compile(pattern);
  const segs = path.split("/");
  const memo = new Map();
  const go = (i, j) => {
    const key = i * (segs.length + 1) + j;
    if (memo.has(key)) return memo.get(key);
    let ok;
    if (i === pat.length) {
      ok = j === segs.length;
    } else if (pat[i] === ANY || pat[i] === SOME) {
      ok = false;
      for (let k = pat[i] === ANY ? j : j + 1; k <= segs.length && !ok; k++) ok = go(i + 1, k);
    } else {
      ok = j < segs.length && matchSegment(pat[i], segs[j]) && go(i + 1, j + 1);
    }
    memo.set(key, ok);
    return ok;
  };
  return go(0, 0);
}

// ---------------------------------------------------------------------------
// Which files are the map

// Pick the map's own files out of a repo file list. Nodes and flows are the
// `.json` files directly inside nodes/ and flows/.
export function selectMapFiles(files) {
  const manifest = `${MAP_ROOT}/map.json`;
  const direct = (dir) =>
    files
      .filter((f) => f.startsWith(`${MAP_ROOT}/${dir}/`) && f.endsWith(".json"))
      .filter((f) => !f.slice(MAP_ROOT.length + dir.length + 2).includes("/"))
      .sort(compare);
  return {
    manifest: files.includes(manifest) ? manifest : null,
    nodes: direct("nodes"),
    flows: direct("flows"),
  };
}

// ---------------------------------------------------------------------------
// The check

// Plain code-unit comparison, so the order does not depend on locale.
function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isString = (v) => typeof v === "string";
const codePoints = (s) => [...s].length;

/**
 * @param {object} input
 * @param {string[]} input.files   every file in the tree being checked, repo-relative
 * @param {string|null} input.manifest   text of map.json, or null when it is absent
 * @param {{name: string, text: string}[]} input.nodes   nodes/<name>.json files
 * @param {{name: string, text: string}[]} input.flows   flows/<name>.json files
 */
export function checkMap(input) {
  const errors = [];
  const drift = [];
  const info = [];
  const err = (code, file, message, extra = {}) => errors.push({ code, file, ...extra, message });

  // No map at all: say so once instead of listing every file as unclaimed.
  if (input.manifest === null && input.nodes.length === 0 && input.flows.length === 0) {
    err("missing-manifest", "map.json", `no map: ${MAP_ROOT}/map.json does not exist`);
    return { errors, drift, info, coverage: null };
  }

  // ---- manifest -----------------------------------------------------------
  let bandIds = null; // null: unknown (manifest missing or broken), skip band checks
  let featureIds = null; // null: unknown, skip feature checks; no `features` key is an empty list
  let areas = false; // the manifest has a valid `features` list, so every top-level node needs an area
  let ignore = [];
  if (input.manifest === null) {
    err("missing-manifest", "map.json", `no ${MAP_ROOT}/map.json`);
  } else {
    const m = parse(input.manifest, "map.json", err);
    if (m !== undefined) {
      const v = new Validator("map.json", err);
      if (v.object(m, "")) {
        if (v.has(m, "version")) {
          if (m.version !== 1) err("unsupported-version", "map.json", `version ${JSON.stringify(m.version)} is not supported (expected 1)`, { key: "version" });
        }
        if (v.has(m, "title")) v.nonEmptyString(m.title, "title");
        if ("repo" in m) v.repo(m.repo, "repo");
        if (v.has(m, "bands") && v.array(m.bands, "bands")) {
          bandIds = new Set();
          m.bands.forEach((b, i) => {
            const k = `bands[${i}]`;
            if (!v.object(b, k)) return;
            if (v.has(b, "id", k) && v.id(b.id, `${k}.id`)) {
              if (bandIds.has(b.id)) err("duplicate-id", "map.json", `band id "${b.id}" is used twice`, { key: `${k}.id`, id: b.id });
              bandIds.add(b.id);
            }
            if (v.has(b, "title", k)) v.nonEmptyString(b.title, `${k}.title`);
          });
          if (m.bands.length < BAND_MIN || m.bands.length > BAND_MAX) {
            err("size-limit", "map.json", `${m.bands.length} bands; a map has ${BAND_MIN} to ${BAND_MAX}`, { key: "bands" });
          }
        }
        if (!("features" in m)) {
          featureIds = new Set();
        } else if (v.array(m.features, "features")) {
          featureIds = new Set();
          areas = true;
          m.features.forEach((f, i) => {
            const k = `features[${i}]`;
            if (!v.object(f, k)) return;
            if (v.has(f, "id", k) && v.id(f.id, `${k}.id`)) {
              if (featureIds.has(f.id)) err("duplicate-id", "map.json", `feature id "${f.id}" is used twice`, { key: `${k}.id`, id: f.id });
              featureIds.add(f.id);
            }
            if (v.has(f, "title", k)) v.nonEmptyString(f.title, `${k}.title`);
          });
        }
        if (v.has(m, "ignore") && v.array(m.ignore, "ignore")) {
          m.ignore.forEach((g, i) => {
            if (v.glob(g, `ignore[${i}]`)) ignore.push(g);
          });
        }
      }
    }
  }

  // ---- nodes --------------------------------------------------------------
  // knownIds: every id a reference may name without error. A node file that
  // failed to parse still contributes its file name, so one broken file is
  // one error rather than one per reference to it.
  const knownIds = new Set();
  const riskLevels = []; // every valid risk level in the map, for many-high-risks
  const nodes = new Map(); // id -> { id, file, kind, band, parent, feature, paths, uses }
  const nodeFiles = [...input.nodes].sort((a, b) => compare(a.name, b.name));

  // When two files claim one id, the file named after it keeps it and the
  // other is the duplicate. Find those owners first.
  const owners = new Set();
  for (const { name, text } of nodeFiles) {
    try {
      const n = JSON.parse(text);
      if (isObject(n) && n.id === name.replace(/\.json$/, "")) owners.add(name);
    } catch {
      // reported below
    }
  }
  nodeFiles.sort((a, b) => Number(owners.has(b.name)) - Number(owners.has(a.name)) || compare(a.name, b.name));

  for (const { name, text } of nodeFiles) {
    const file = `nodes/${name}`;
    const stem = name.replace(/\.json$/, "");
    const n = parse(text, file, err);
    if (n === undefined) {
      knownIds.add(stem);
      continue;
    }
    const v = new Validator(file, err);
    if (!v.object(n, "")) {
      knownIds.add(stem);
      continue;
    }
    let id = stem;
    if (v.has(n, "id") && v.id(n.id, "id")) {
      id = n.id;
      if (id !== stem) err("id-mismatch", file, `id "${id}" does not match the file name "${name}"`, { key: "id", id });
    }
    if (nodes.has(id)) {
      err("duplicate-id", file, `node id "${id}" is already used by ${nodes.get(id).file}`, { key: "id", id });
      continue;
    }
    knownIds.add(id);

    if (v.has(n, "title")) v.nonEmptyString(n.title, "title");
    let kind = null;
    if (v.has(n, "kind") && v.nonEmptyString(n.kind, "kind")) kind = n.kind;
    if (kind !== null && !KINDS.includes(kind)) {
      info.push({ code: "unknown-kind", file, node: id, kind: n.kind, message: `kind "${n.kind}" is not one of ${KINDS.join(", ")}; viewers draw it as a module` });
    }
    let band = null;
    if (v.has(n, "band") && v.nonEmptyString(n.band, "band")) band = n.band;
    let parent = null;
    if (v.has(n, "parent") && n.parent !== null && v.nonEmptyString(n.parent, "parent")) parent = n.parent;
    let feature = null;
    if ("feature" in n && v.id(n.feature, "feature")) feature = n.feature;
    if ("contract" in n) v.boolean(n.contract, "contract");
    if ("shared" in n) v.boolean(n.shared, "shared");
    const hasRepo = "repo" in n;
    if (hasRepo) {
      v.repo(n.repo, "repo");
      if (kind !== null && kind !== "service") {
        err("misplaced-key", file, `repo is only for service nodes (this one is a ${kind}): it names the other repo a service is`, { key: "repo" });
      }
    }
    if (v.has(n, "order") && !(typeof n.order === "number" && Number.isFinite(n.order))) {
      err("invalid-value", file, "order must be a number", { key: "order" });
    }
    if (v.has(n, "summary") && v.nonEmptyString(n.summary, "summary") && codePoints(n.summary) > SUMMARY_MAX) {
      err("invalid-value", file, `summary is ${codePoints(n.summary)} characters; at most ${SUMMARY_MAX}`, { key: "summary" });
    }
    if (v.has(n, "description")) v.string(n.description, "description");
    const paths = [];
    if (v.has(n, "paths") && v.array(n.paths, "paths")) {
      n.paths.forEach((g, i) => {
        if (v.glob(g, `paths[${i}]`)) paths.push(g);
      });
    }
    const uses = [];
    const seenEdges = new Map(); // edge signature -> first index
    if (v.has(n, "uses") && v.array(n.uses, "uses")) {
      n.uses.forEach((u, i) => {
        const k = `uses[${i}]`;
        if (!v.object(u, k)) return;
        const toOk = v.has(u, "to", k) && v.nonEmptyString(u.to, `${k}.to`);
        if (v.has(u, "how", k)) v.oneOf(u.how, HOWS, `${k}.how`);
        const howOk = "how" in u && isString(u.how);
        if ("at" in u) v.id(u.at, `${k}.at`);
        if ("contract" in u) v.boolean(u.contract, `${k}.contract`);
        if ("note" in u) v.string(u.note, `${k}.note`);
        if (toOk && howOk) {
          // Same to, how and at (or none) twice is one edge written twice.
          const sig = JSON.stringify([u.to, u.how, "at" in u ? u.at : null]);
          if (seenEdges.has(sig)) {
            err("duplicate-edge", file, `uses[${seenEdges.get(sig)}] already goes to "${u.to}" (${u.how}${"at" in u ? `, at ${u.at}` : ""})`, { key: k, id: u.to });
          } else seenEdges.set(sig, i);
        }
        if (toOk) uses.push({ to: u.to, key: `${k}.to`, atKey: "at" in u ? `${k}.at` : null });
      });
    }
    if (v.has(n, "risks") && v.array(n.risks, "risks")) {
      const riskIds = new Set();
      n.risks.forEach((r, i) => {
        const k = `risks[${i}]`;
        if (!v.object(r, k)) return;
        if (!("id" in r)) {
          info.push({ code: "risk-no-id", file, node: id, key: k, message: `risk ${i + 1} has no id, so nothing can refer to it` });
        } else if (v.id(r.id, `${k}.id`)) {
          if (riskIds.has(r.id)) err("duplicate-id", file, `risk id "${r.id}" is used twice in this node`, { key: `${k}.id`, id: r.id });
          riskIds.add(r.id);
        }
        if (v.has(r, "level", k) && v.oneOf(r.level, LEVELS, `${k}.level`)) riskLevels.push(r.level);
        if ("kind" in r && !(isString(r.kind) && RISK_KINDS.includes(r.kind))) {
          info.push({ code: "unknown-risk-kind", file, node: id, key: `${k}.kind`, kind: r.kind, message: `risk ${i + 1}'s kind ${JSON.stringify(r.kind)} is not one of ${RISK_KINDS.join(", ")}; viewers treat it as unsorted` });
        }
        if (v.has(r, "note", k)) v.nonEmptyString(r.note, `${k}.note`);
      });
    }
    nodes.set(id, { id, file, kind, band, parent, feature, hasFeature: "feature" in n, hasRepo, paths, uses });
  }

  // ---- node references, nesting, limits -----------------------------------
  for (const n of nodes.values()) {
    if (bandIds !== null && n.band !== null && !bandIds.has(n.band)) {
      err("unknown-band", n.file, `band "${n.band}" is not in map.json`, { key: "band", band: n.band });
    }
    if (featureIds !== null && n.feature !== null && !featureIds.has(n.feature)) {
      err("unknown-feature", n.file, `feature "${n.feature}" is not in map.json's features`, { key: "feature", feature: n.feature });
    }
    if (n.parent !== null) {
      const p = nodes.get(n.parent);
      if (n.parent !== n.id && p !== undefined && p.parent === null && n.band !== null && p.band !== null && n.band !== p.band) {
        err("band-mismatch", n.file, `band "${n.band}" differs from parent "${n.parent}"'s band "${p.band}"; a child sits in its parent's band`, { key: "band", band: n.band, parent: n.parent });
      }
      if (n.parent === n.id) {
        err("nesting-depth", n.file, "a node cannot be its own parent", { key: "parent", id: n.parent });
      } else if (!knownIds.has(n.parent)) {
        err("unknown-node", n.file, `parent "${n.parent}" is not a node`, { key: "parent", id: n.parent });
      } else if (nodes.has(n.parent) && nodes.get(n.parent).parent !== null) {
        err("nesting-depth", n.file, `parent "${n.parent}" is itself a child; one level of nesting only`, { key: "parent", id: n.parent });
      }
    }
    for (const u of n.uses) {
      if (!knownIds.has(u.to)) {
        err("unknown-node", n.file, `uses "${u.to}", which is not a node`, { key: u.key, id: u.to });
        continue;
      }
      const target = nodes.get(u.to);
      const repoService = (x) => x.kind === "service" && x.hasRepo;
      if (u.atKey !== null && target !== undefined && target.kind !== null && !repoService(target) && !(n.kind !== null && repoService(n))) {
        err("misplaced-key", n.file, `at is only for an edge to or from a service node with a repo; neither "${n.id}" nor "${u.to}" is one`, { key: u.atKey, id: u.to });
      }
    }
  }
  const topLevelAll = [...nodes.values()].filter((n) => n.parent === null);
  const highCount = riskLevels.filter((l) => l === "high").length;
  if (riskLevels.length >= HIGH_RISK_MIN_COUNT && highCount > riskLevels.length * HIGH_RISK_SHARE_MAX) {
    info.push({ code: "many-high-risks", message: `${highCount} of ${riskLevels.length} risks are high; when everything is high, nothing is — keep high for data loss or exposure, lost money, an outage, or a silent failure people rely on` });
  }
  if (areas) {
    for (const n of topLevelAll) {
      if (!n.hasFeature) info.push({ code: "no-area", file: n.file, node: n.id, message: `top-level node "${n.id}" has no feature, so it belongs to no area` });
    }
  }

  const topLevel = topLevelAll;
  const perBand = new Map();
  for (const n of topLevel) if (n.band !== null) perBand.set(n.band, (perBand.get(n.band) ?? 0) + 1);
  for (const [band, count] of [...perBand].sort((a, b) => compare(a[0], b[0]))) {
    if (count > TOP_LEVEL_PER_BAND_MAX) {
      err("size-limit", "map.json", `band "${band}" has ${count} top-level nodes; at most ${TOP_LEVEL_PER_BAND_MAX}`, { band });
    }
  }
  const libraryService = topLevel.filter((n) => LIBRARY_SERVICE_KINDS.includes(n.kind)).length;
  const counted = topLevel.length - libraryService;
  if (counted > TOP_LEVEL_MAX) {
    err("size-limit", "map.json", `${counted} top-level nodes other than library and service; at most ${TOP_LEVEL_MAX}`);
  }
  if (libraryService > TOP_LEVEL_LIBRARY_SERVICE_MAX) {
    err("size-limit", "map.json", `${libraryService} top-level library and service nodes; at most ${TOP_LEVEL_LIBRARY_SERVICE_MAX}`);
  }
  const children = new Map();
  for (const n of nodes.values()) if (n.parent !== null && n.parent !== n.id) children.set(n.parent, (children.get(n.parent) ?? 0) + 1);
  for (const [parent, count] of [...children].sort((a, b) => compare(a[0], b[0]))) {
    if (count > CHILDREN_MAX && nodes.has(parent)) {
      err("size-limit", nodes.get(parent).file, `"${parent}" has ${count} children; at most ${CHILDREN_MAX}`, { parent });
    }
  }

  // ---- flows --------------------------------------------------------------
  const edges = new Set();
  for (const n of nodes.values()) for (const u of n.uses) edges.add(`${n.id}\n${u.to}`);
  const hasEdge = (a, b) => edges.has(`${a}\n${b}`) || edges.has(`${b}\n${a}`);

  const flowIds = new Map();
  for (const { name, text } of [...input.flows].sort((a, b) => compare(a.name, b.name))) {
    const file = `flows/${name}`;
    const stem = name.replace(/\.json$/, "");
    const f = parse(text, file, err);
    if (f === undefined) continue;
    const v = new Validator(file, err);
    if (!v.object(f, "")) continue;
    let id = stem;
    if (v.has(f, "id") && v.id(f.id, "id")) {
      id = f.id;
      if (id !== stem) err("id-mismatch", file, `id "${id}" does not match the file name "${name}"`, { key: "id", id });
    }
    if (flowIds.has(id)) err("duplicate-id", file, `flow id "${id}" is already used by ${flowIds.get(id)}`, { key: "id", id });
    else flowIds.set(id, file);
    if (v.has(f, "title")) v.nonEmptyString(f.title, "title");
    if (v.has(f, "actor")) v.nonEmptyString(f.actor, "actor");
    if (!v.has(f, "steps") || !v.array(f.steps, "steps")) continue;
    if (f.steps.length === 0) {
      err("invalid-value", file, "a flow needs at least one step", { key: "steps" });
      continue;
    }
    const visited = new Set(); // nodes the flow has started from or reached so far
    f.steps.forEach((s, i) => {
      const k = `steps[${i}]`;
      if (!v.object(s, k)) return;
      let meanwhile = false;
      if ("meanwhile" in s && v.boolean(s.meanwhile, `${k}.meanwhile`)) meanwhile = s.meanwhile;
      let from;
      let to;
      if (v.has(s, "from", k)) {
        if (s.from === null) from = null;
        else if (v.nonEmptyString(s.from, `${k}.from`)) from = s.from;
      }
      if (v.has(s, "to", k) && v.nonEmptyString(s.to, `${k}.to`)) to = s.to;
      if (v.has(s, "label", k)) v.nonEmptyString(s.label, `${k}.label`);
      if ("carries" in s) v.string(s.carries, `${k}.carries`);

      let ends = true;
      for (const [end, value] of [["from", from], ["to", to]]) {
        if (value === undefined) ends = false;
        else if (value !== null && !knownIds.has(value)) {
          err("unknown-node", file, `step ${i + 1} ${end} "${value}", which is not a node`, { key: `${k}.${end}`, id: value });
          ends = false;
        }
      }
      // An end that names a broken (unparsed) node is not drift: its edges are unknown.
      if (ends && from !== null && nodes.has(from) && nodes.has(to) && !hasEdge(from, to)) {
        drift.push({ code: "unmatched-step", file, flow: id, step: i, from, to, message: `step ${i + 1} ${from} → ${to} follows no edge in uses` });
      }
      // A step continues when it starts where the flow already is: the last
      // step's end, or a node it passed earlier (a call returning to its
      // caller). Anything else starts somewhere new and should say so.
      if (ends && i > 0 && !meanwhile && (from === null || !visited.has(from))) {
        const where = from === null ? "the actor again" : `"${from}"`;
        info.push({ code: "flow-jump", file, flow: id, step: i, from, message: `step ${i + 1} starts at ${where}, where the flow has not been; mark it meanwhile if that is deliberate` });
      }
      if (ends) {
        if (from !== null) visited.add(from);
        visited.add(to);
      }
    });
  }

  // ---- coverage -----------------------------------------------------------
  const files = [...new Set(input.files)].sort(compare);
  const inMap = (f) => f.startsWith(`${MAP_ROOT}/`);
  const claimers = new Map(); // file -> node ids
  const used = new Set(); // "id\npattern" that matched something
  const sortedNodes = [...nodes.values()].sort((a, b) => compare(a.id, b.id));

  let total = 0;
  for (const f of files) {
    const matchedBy = [];
    for (const n of sortedNodes) {
      let hit = false;
      for (const g of n.paths) {
        if (matchGlob(g, f)) {
          used.add(`${n.id}\n${g}`);
          hit = true;
        }
      }
      if (hit) matchedBy.push(n.id);
    }
    if (inMap(f) || ignore.some((g) => matchGlob(g, f))) continue;
    total++;
    if (matchedBy.length === 0) {
      drift.push({ code: "unclaimed", path: f, message: `${f} is claimed by no node and not ignored` });
    } else {
      claimers.set(f, matchedBy);
    }
  }
  for (const n of sortedNodes) {
    for (const g of n.paths) {
      if (!used.has(`${n.id}\n${g}`)) {
        drift.push({ code: "dead", file: n.file, node: n.id, pattern: g, message: `"${g}" matches no file` });
      }
    }
  }
  for (const [f, ids] of claimers) {
    // A parent and its own child claiming the same file is ordinary nesting.
    const parents = new Set(ids.map((id) => nodes.get(id).parent).filter((p) => p !== null));
    const distinct = ids.filter((id) => !parents.has(id));
    if (distinct.length > 1) {
      info.push({ code: "multi-claim", path: f, nodes: distinct, message: `${f} is claimed by ${distinct.join(", ")}` });
    }
  }
  const claimed = claimers.size;
  const percent = total === 0 ? 100 : Math.round((claimed / total) * 1000) / 10;

  return {
    errors: sortFindings(errors),
    drift: sortFindings(drift),
    info: sortFindings(info),
    coverage: { claimed, total, percent },
    areas: areas ? { topLevel: topLevelAll.length, missing: topLevelAll.filter((n) => !n.hasFeature).length } : null,
  };
}

// ---------------------------------------------------------------------------
// The stitched check: this repo's map against other repos' maps
//
// `primary` is checkMap's input for this repo (its file list is not needed).
// `others` are the loaded maps of other repos, each { label, manifest, nodes }
// with the same text shapes; `label` is how the caller names it (the path
// given to --with). Returns { errors, drift, info } to fold into checkMap's
// result with mergeFindings.

export function checkStitch(primary, others, primaryLabel = "this repo") {
  const errors = [];
  const drift = [];
  const info = [];
  const parseOr = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const repoOf = (text) => {
    const m = text === null ? undefined : parseOr(text);
    return isObject(m) && isRepo(m.repo) ? m.repo : null;
  };

  // Which repo each loaded map is. One map per repo, the primary included.
  const primaryRepo = repoOf(primary.manifest);
  const byRepo = new Map(); // repo -> [{ label, ids }]
  if (primaryRepo !== null) byRepo.set(primaryRepo, [{ label: primaryLabel, ids: null }]);
  for (const o of [...others].sort((a, b) => compare(a.label, b.label))) {
    const repo = repoOf(o.manifest);
    if (repo === null) {
      errors.push({ code: "unnamed-map", map: o.label, message: `the map at ${o.label} names no repo, so it cannot be stitched: add "repo": "<owner>/<name>" to ${o.label}/${MAP_ROOT}/map.json, after "title"` });
      continue;
    }
    // Every id a node of that map has, or would have by its file name; and
    // whether that map names this repo as a client, and where its edges go.
    const ids = new Set();
    let namesUs = false;
    const fromUs = new Set(); // node ids reached by edges from its service node(s) for this repo
    for (const { name, text } of o.nodes) {
      ids.add(name.replace(/\.json$/, ""));
      const n = parseOr(text);
      if (!isObject(n)) continue;
      if (isString(n.id)) ids.add(n.id);
      if (primaryRepo !== null && n.kind === "service" && n.repo === primaryRepo) {
        namesUs = true;
        if (Array.isArray(n.uses)) for (const u of n.uses) if (isObject(u) && isString(u.to)) fromUs.add(u.to);
      }
    }
    if (!byRepo.has(repo)) byRepo.set(repo, []);
    byRepo.get(repo).push({ label: o.label, ids, namesUs, fromUs });
  }
  const loaded = new Map(); // repo -> { ids, namesUs, fromUs }, for repos loaded exactly once (and not the primary)
  for (const [repo, maps] of [...byRepo].sort((a, b) => compare(a[0], b[0]))) {
    if (maps.length > 1) {
      const labels = maps.map((x) => x.label);
      errors.push({ code: "duplicate-repo", repo, maps: labels, message: `${labels.join(" and ")} are all maps of ${repo}` });
    } else if (maps[0].ids !== null) {
      loaded.set(repo, maps[0]);
    }
  }

  // This repo's service nodes that name another repo, and the edges into them.
  const parsed = [...primary.nodes]
    .sort((a, b) => compare(a.name, b.name))
    .map(({ name, text }) => ({ file: `nodes/${name}`, n: parseOr(text) }))
    .filter(({ n }) => isObject(n) && isString(n.id));
  const services = new Map(); // id -> { repo, file }
  for (const { file, n } of parsed) {
    if (n.kind === "service" && isRepo(n.repo) && !services.has(n.id)) services.set(n.id, { repo: n.repo, file });
  }
  for (const [id, s] of [...services].sort((a, b) => compare(a[0], b[0]))) {
    if (!byRepo.has(s.repo)) {
      info.push({ code: "repo-not-loaded", file: s.file, node: id, repo: s.repo, message: `"${id}" is ${s.repo}, whose map was not loaded (add --with <path to its checkout>)` });
    }
  }
  for (const { file, n } of parsed) {
    if (!Array.isArray(n.uses)) continue;
    n.uses.forEach((u, i) => {
      if (!isObject(u) || !isString(u.at)) return;
      // `at` names a node in the map of the repo-service at one end: the
      // edge's target, or else (an outside client's own edge) the node itself.
      const service = services.has(u.to) ? u.to : services.has(n.id) ? n.id : null;
      if (service === null) return;
      const { repo } = services.get(service);
      const other = loaded.get(repo);
      if (other === undefined) return;
      const key = `uses[${i}].at`;
      if (!other.ids.has(u.at)) {
        drift.push({ code: "unknown-remote-node", file, key, node: service, id: u.at, repo, message: `at "${u.at}" is not a node in ${repo}'s map` });
      } else if (service === u.to && other.namesUs && !other.fromUs.has(u.at)) {
        // The same call, seen from the other side, is an edge from its
        // service node for this repo to the node the call lands on.
        info.push({ code: "one-sided-link", file, key, node: service, id: u.at, repo, message: `${repo}'s map names this repo as a client but has no edge from it to "${u.at}"; the same call should appear on both sides` });
      }
    });
  }
  return { errors: sortFindings(errors), drift: sortFindings(drift), info: sortFindings(info) };
}

// Fold extra findings (from checkStitch) into a checkMap result.
export function mergeFindings(result, extra) {
  return {
    ...result,
    errors: sortFindings([...result.errors, ...extra.errors]),
    drift: sortFindings([...result.drift, ...extra.drift]),
    info: sortFindings([...result.info, ...extra.info]),
  };
}

export function exitCodeFor(result) {
  if (result.errors.length > 0) return 1;
  if (result.drift.length > 0) return 2;
  return 0;
}

// ---------------------------------------------------------------------------
// Helpers

function parse(text, file, err) {
  try {
    return JSON.parse(text);
  } catch (e) {
    err("invalid-json", file, `invalid JSON: ${e.message}`);
    return undefined;
  }
}

// Type checks that report into `err`. Each returns true when the value is fine.
class Validator {
  constructor(file, err) {
    this.file = file;
    this.err = err;
  }
  has(obj, key, prefix = "") {
    if (key in obj) return true;
    this.err("missing-key", this.file, `missing "${prefix ? `${prefix}.` : ""}${key}"`, { key: prefix ? `${prefix}.${key}` : key });
    return false;
  }
  bad(key, message) {
    this.err("invalid-value", this.file, key ? `${key}: ${message}` : message, key ? { key } : {});
    return false;
  }
  object(v, key) {
    return isObject(v) || this.bad(key, "must be an object");
  }
  array(v, key) {
    return Array.isArray(v) || this.bad(key, "must be an array");
  }
  string(v, key) {
    return isString(v) || this.bad(key, "must be a string");
  }
  nonEmptyString(v, key) {
    return (isString(v) && v.length > 0) || this.bad(key, "must be a non-empty string");
  }
  boolean(v, key) {
    return typeof v === "boolean" || this.bad(key, "must be true or false");
  }
  repo(v, key) {
    return isRepo(v) || this.bad(key, "must be a repo as owner/name");
  }
  id(v, key) {
    return (isString(v) && ID_RE.test(v)) || this.bad(key, "must be lowercase kebab-case (a-z, 0-9, single hyphens)");
  }
  oneOf(v, allowed, key) {
    return (isString(v) && allowed.includes(v)) || this.bad(key, `must be one of ${allowed.join(", ")}`);
  }
  glob(v, key) {
    if (!isString(v)) return this.bad(key, "must be a string");
    const problem = globProblem(v);
    return problem === null || this.bad(key, `bad pattern ${JSON.stringify(v)}: ${problem}`);
  }
}

function sortFindings(list) {
  const keyOf = (f) => [f.file ?? "", f.path ?? "", f.code, f.key ?? "", f.pattern ?? "", String(f.step ?? "").padStart(6, "0"), f.message].join("\u0000");
  return list
    .map((f) => [keyOf(f), f])
    .sort((a, b) => compare(a[0], b[0]))
    .map(([, f]) => f);
}
