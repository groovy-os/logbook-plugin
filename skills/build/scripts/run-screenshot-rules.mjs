// The rules for attaching a screenshot to a log's run, as pure functions: no
// network, no disk, no clock.
//
// The server's route (logbook LOG-287):
//
//   POST {origin}/api/runs/local/{run id}/screenshots?name=<filename>[&caption=…][&criterion=…]
//   Authorization: Bearer <the person's Logbook key>
//   Content-Type: image/png | image/jpeg | image/webp | image/gif
//   <the image's raw bytes>
//
//   201 {id, filename, contentType, size, caption, criterion}
//   200 the same, when this name and these bytes were uploaded before
//   4xx {error, message}: 401 unauthorized, 402 locked, 404 not_found,
//       409 run_closed, 409 screenshot_limit, 413 too_large,
//       422 validation_failed
//
// run-screenshot.mjs reads the file, finds the key and sends; every decision
// is here. Whatever is checked here is checked before anything is sent, so a
// file the server would refuse never leaves the machine.

/**
 * The most bytes sent. The route allows 10 MB, but the bytes pass through a
 * Vercel function body, and the platform refuses anything over about 4.5 MB
 * with its own non-JSON 413 before the route runs.
 */
export const MAX_BYTES = 4_500_000;
/** The server's filename shape. */
export const NAME_RE = /^[\w.-]{1,120}$/;
export const CAPTION_MAX = 280;
export const CRITERION_MAX = 500;
/** How long one upload may take. */
export const UPLOAD_TIMEOUT_MS = 30_000;
/** How much of a server's message is passed on. */
export const MESSAGE_MAX = 300;

export const USAGE =
  "usage: node run-screenshot.mjs <run id> <image file> [--name <filename>] [--caption <text>] [--criterion <text>] [--dir <project folder>]";

const EXTENSION = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };
// A run id goes into the URL's path: nothing that could change the path.
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const OPTIONS = { "--name": "name", "--caption": "caption", "--criterion": "criterion", "--dir": "dir" };

// ---------------------------------------------------------------------------
// The arguments

/**
 * `<run id> <file>` and the options, in any order. Returns
 * { runId, file, name, caption, criterion, dir } (the options null when not
 * given), or { usage: <what is wrong> }.
 */
export function parseArgs(argv) {
  const out = { runId: null, file: null, name: null, caption: null, criterion: null, dir: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (Object.hasOwn(OPTIONS, flag)) {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (typeof value !== "string") return { usage: `${flag} needs a value` };
      out[OPTIONS[flag]] = value;
    } else if (a.startsWith("--")) {
      return { usage: `unknown option ${flag}` };
    } else rest.push(a);
  }
  if (rest.length !== 2) return { usage: "give the run id and one image file" };
  [out.runId, out.file] = rest;
  if (!RUN_ID_RE.test(out.runId)) return { usage: "the run id is `run.id` from the claim's reply (letters, digits, - and _)" };
  return out;
}

// ---------------------------------------------------------------------------
// The file

/** The image type the bytes are, by their first bytes (the server's own check), or null. */
export function sniffType(bytes) {
  const starts = (...sig) => sig.every((b, i) => bytes[i] === b);
  const ascii = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/**
 * A filename the server takes, made from the file's own name: characters
 * outside letters, digits, ".", "-" and "_" become "-", and a name over 120
 * characters keeps its end (the extension). `screenshot.<ext>` when nothing
 * readable is left, so the answer always fits the server's shape.
 */
export function safeName(basename, contentType) {
  let name = String(basename || "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (name.length > 120) name = name.slice(-120).replace(/^[-.]+/, "");
  // Nothing readable before the extension (a name in another script, or one
  // whose kept end is all dashes and dots).
  const dot = name.lastIndexOf(".");
  if (!/[A-Za-z0-9]/.test(dot < 0 ? name : name.slice(0, dot))) name = `screenshot${EXTENSION[contentType] || ""}`;
  return name;
}

const megabytes = (n) => `${(n / 1_000_000).toFixed(1)} MB`;

/** Refuse by size alone, before the file is read. Returns a reason, or null. */
export function sizeRefusal(size) {
  if (size === 0) return "the file is empty";
  if (size > MAX_BYTES)
    return `the file is ${megabytes(size)}; a screenshot must be under ${megabytes(MAX_BYTES)}. Scale it down, or save it as JPEG or WebP`;
  return null;
}

/**
 * Everything checked before sending. Returns { name, contentType, caption,
 * criterion } ready to send (captions trimmed, null when blank), or
 * { refusal: <one line> }.
 */
export function prepare({ bytes, basename, name = null, caption = null, criterion = null }) {
  const size = sizeRefusal(bytes.length);
  if (size) return { refusal: size };
  const contentType = sniffType(bytes);
  if (!contentType) return { refusal: "the file is not a PNG, JPEG, WebP or GIF image" };
  if (name !== null && !NAME_RE.test(name))
    return { refusal: '--name must be a plain filename (letters, digits, ".", "-", "_"), at most 120 characters' };
  const text = (value, field, max) => {
    const t = (value ?? "").trim();
    return t.length > max ? { refusal: `--${field} is at most ${max} characters (this one is ${t.length})` } : { value: t || null };
  };
  const c = text(caption, "caption", CAPTION_MAX);
  if (c.refusal) return c;
  const k = text(criterion, "criterion", CRITERION_MAX);
  if (k.refusal) return k;
  const stored = name ?? safeName(basename, contentType);
  // Never send a name the server would refuse.
  if (!NAME_RE.test(stored)) return { refusal: "the file's name cannot be made into a plain filename; give one with --name" };
  return { name: stored, contentType, caption: c.value, criterion: k.value };
}

// ---------------------------------------------------------------------------
// The request

export function uploadUrl(origin, runId, { name, caption = null, criterion = null }) {
  const q = new URLSearchParams({ name });
  if (caption) q.set("caption", caption);
  if (criterion) q.set("criterion", criterion);
  return `${origin}/api/runs/local/${encodeURIComponent(runId)}/screenshots?${q}`;
}

// ---------------------------------------------------------------------------
// What to print

/** One line of someone else's text: no control characters, never the key, not long. */
export function scrub(text, key) {
  let t = String(text ?? "");
  if (key) t = t.split(key).join("[key]");
  t = t.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return t.length > MESSAGE_MAX ? `${t.slice(0, MESSAGE_MAX - 1)}…` : t;
}

const WHY_NO_SERVER = {
  // Says what to try, never to go and find a key: an agent must not.
  "no-key":
    "no Logbook key was found from this folder, the folder the session was started in or the worktree's main checkout. This session has no key the script can use (--dir <folder> names another folder to look under), so report this line and carry on",
  "no-server": "the `logbook` MCP server in your Claude Code config has no http(s) URL to send to",
};

/** Why nothing was sent, when resolveServer said { skip }. */
export const skipReason = (skip) => WHY_NO_SERVER[skip] || "no Logbook server was found for this session";

const WHY_FAILED = {
  timeout: `Logbook did not answer within ${UPLOAD_TIMEOUT_MS / 1000} seconds`,
  network: "Logbook could not be reached",
  redirect: "Logbook answered with a redirect to another host, which a request carrying your key never follows",
};

function parseJson(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * What the server's answer means. `response` is { status, body } or
 * { failure: { kind } }. Returns { ok: true, lines } (key=value lines for
 * stdout, `id` first) or { ok: false, reason } (one line, never the key).
 */
export function outcome(response, key) {
  if (response.failure) return { ok: false, reason: WHY_FAILED[response.failure.kind] || WHY_FAILED.network };
  const { status } = response;
  const body = parseJson(response.body);
  if ((status === 200 || status === 201) && body && typeof body.id === "string" && body.id) {
    const lines = [`id=${scrub(body.id, key)}`];
    if (typeof body.filename === "string") lines.push(`filename=${scrub(body.filename, key)}`);
    if (Number.isFinite(body.size)) lines.push(`size=${body.size}`);
    lines.push(`stored=${status === 201 ? "new" : "already"}`);
    return { ok: true, lines };
  }
  if (status >= 200 && status < 300) return { ok: false, reason: `the server answered HTTP ${status} without a screenshot id` };
  const code = body && typeof body.error === "string" ? ` ${scrub(body.error, key)}` : "";
  const message = body && typeof body.message === "string" ? scrub(body.message, key) : "";
  if (message) return { ok: false, reason: `the server refused it (${status}${code}): ${message}` };
  // No JSON message: the platform's own answer, or a server without the route.
  const hint =
    status === 413
      ? `: the body is too large for the server (keep a screenshot under ${megabytes(MAX_BYTES)})`
      : status === 404
        ? ": no such route or run (this server may not take screenshots yet)"
        : "";
  return { ok: false, reason: `the server refused it (HTTP ${status}${code})${hint}` };
}
