#!/usr/bin/env node
// Checks an ideate draft file. No dependencies.
//
//   node draft-check.mjs <draft.json> [--json]
//
// Exit codes: 0 valid (warnings allowed), 1 errors, 3 could not run.
// Every rule lives in draft-rules.mjs; this file only reads the file.

import { readFileSync } from "node:fs";
import { checkDraft, exitCodeFor, report } from "./draft-rules.mjs";

const USAGE = "usage: node draft-check.mjs <draft.json> [--json]";

function main(argv) {
  const json = argv.includes("--json");
  const files = argv.filter((a) => a !== "--json");
  if (files.length !== 1 || files[0].startsWith("-")) {
    process.stderr.write(`draft-check: expected one draft file\n${USAGE}\n`);
    return 3;
  }
  let text;
  try {
    text = readFileSync(files[0], "utf8");
  } catch (e) {
    process.stderr.write(`draft-check: cannot read ${files[0]}: ${e.code ?? e.message}\n`);
    return 3;
  }
  const result = checkDraft(text);
  const code = exitCodeFor(result);
  if (json) {
    process.stdout.write(JSON.stringify({ file: files[0], exitCode: code, ...result }, null, 2) + "\n");
  } else {
    process.stdout.write(report(result));
  }
  return code;
}

process.exitCode = main(process.argv.slice(2));
