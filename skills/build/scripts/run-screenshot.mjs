#!/usr/bin/env node
// Attaches one screenshot to a log's run. No dependencies.
//
//   node run-screenshot.mjs <run id> <image file> [--name <filename>]
//        [--caption <text>] [--criterion <text>] [--dir <project folder>]
//
//   <run id>      `run.id` from the claim's reply (pull_item / pull_items with
//                 claim: true), or from a report_run reply
//   <image file>  a PNG, JPEG, WebP or GIF under 4.5 MB
//   --name        the filename to store it under (default: the file's own
//                 name, made safe). The same name and bytes again store
//                 nothing new, so a retry is safe.
//   --caption     what the picture shows, at most 280 characters
//   --criterion   the acceptance criterion it is evidence for, at most 500
//   --dir         the folder whose Claude Code config holds the `logbook` MCP
//                 server (default: $CLAUDE_PROJECT_DIR, else the current
//                 directory). Give the folder the session was started in when
//                 no key is found: a session started in a worktree, or moved
//                 to one, needs it.
//
// Prints key=value lines and exits 0 when the screenshot is stored:
//
//   id=<the stored screenshot's id>
//   filename=<its name>
//   size=<bytes>
//   stored=new|already
//
// Otherwise one line on stderr, `run-screenshot: not uploaded: <why>` (the
// server's own message when it refused), and exit 1; exit 2 for bad
// arguments. Nothing was stored in either case. A caller reports the line and
// carries on: a screenshot that does not upload never fails a build.
//
// The key is the person's own, found exactly as the harness loader finds it
// (harness-io.mjs and resolveServer in harness-rules.mjs): LOGBOOK_API_KEY,
// else the bearer header of the `logbook` MCP server in their own Claude Code
// config ($CLAUDE_CONFIG_DIR/.claude.json or ~/.claude.json: local scope, then
// user scope; where neither gives a key, the entry filed under the folder the
// session was started in). It goes only to that entry's server (the hosted Logbook when
// there is only LOGBOOK_API_KEY). No file in a repo is read for a key or a
// server: not .mcp.json, not .logbook/logbook.json. The key is never written
// to stdout, stderr or a file; no message here carries it, a server's message
// is scrubbed of it, and an error's own text (which could quote a header) is
// never passed on. A request carrying the key follows a redirect only to the
// same host.

import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { MAX_REDIRECTS, resolveServer, sameLogbookHost } from "../../harness/scripts/harness-rules.mjs";
import { readMcpConfig, sessionServer, topServer } from "../../harness/scripts/harness-io.mjs";
import { UPLOAD_TIMEOUT_MS, USAGE, outcome, parseArgs, prepare, sizeRefusal, skipReason, uploadUrl } from "./run-screenshot-rules.mjs";

const refuse = (reason) => {
  process.stderr.write(`run-screenshot: not uploaded: ${String(reason).replace(/\.$/, "")}.\n`);
  return 1;
};

/**
 * POST the bytes with the key. A 307 or 308 (the two that keep the method and
 * the body) is followed only to the same host. Returns { status, body } or
 * { failure: { kind: "timeout" | "network" | "redirect" } }.
 */
async function send(url, key, contentType, bytes) {
  const signal = AbortSignal.timeout(UPLOAD_TIMEOUT_MS);
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": contentType, Accept: "application/json" };
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, { method: "POST", headers, body: bytes, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get("location");
        await res.body?.cancel();
        const keeps = res.status === 307 || res.status === 308;
        if (!keeps || !to || hop >= MAX_REDIRECTS || !sameLogbookHost(at, to)) return { failure: { kind: "redirect" } };
        at = new URL(to, at).href;
        continue;
      }
      return { status: res.status, body: await res.text() };
    }
  } catch (err) {
    // Only the error's name: a message could quote the request's headers.
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { failure: { kind: timeout ? "timeout" : "network" } };
  }
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.usage) {
    process.stderr.write(`run-screenshot: ${args.usage}\n${USAGE}\n`);
    return 2;
  }

  // The file first: a file that cannot go is refused before a key is looked for.
  let bytes;
  try {
    const stat = statSync(args.file);
    if (!stat.isFile()) return refuse("that path is not a file");
    const early = sizeRefusal(stat.size);
    if (early) return refuse(early);
    bytes = readFileSync(args.file);
  } catch {
    return refuse("the file could not be read");
  }
  const ready = prepare({ bytes, basename: basename(args.file), name: args.name, caption: args.caption, criterion: args.criterion });
  if (ready.refusal) return refuse(ready.refusal);

  // Where, with which key. Reading the config is a file read: no command
  // runs, so nothing can print the key.
  const dir = args.dir || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const mcp = readMcpConfig(dir);
  let server = resolveServer({ envKey: process.env.LOGBOOK_API_KEY || "", mcp });
  if (server.skip) server = sessionServer(mcp) || topServer(mcp) || server;
  if (server.skip) return refuse(skipReason(server.skip));

  const result = outcome(await send(uploadUrl(server.origin, args.runId, ready), server.key, ready.contentType, bytes), server.key);
  if (!result.ok) return refuse(result.reason);
  process.stdout.write(`${result.lines.join("\n")}\n`);
  return 0;
}

main(process.argv.slice(2))
  .catch((err) => refuse(`it failed (${(err && err.name) || "error"})`))
  // Let the streams drain first, then stop: an idle keep-alive socket must not
  // hold the caller up.
  .then((code) => process.stdout.write("", () => process.stderr.write("", () => process.exit(code))));
