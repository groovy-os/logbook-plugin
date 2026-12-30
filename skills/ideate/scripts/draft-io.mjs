// What the draft's command lines (draft.mjs, project-plan.mjs, research.mjs)
// share: the home folder, this repo's short name, what is given on stdin, and a
// write no reader ever sees half of.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isatty } from "node:tty";

export class CannotRun extends Error {}

export const home = () => process.env.HOME || homedir();

// This repo's short name: the remote's repo name (stable across worktrees and
// clones with odd directory names), else the top-level directory's name.
export function repoName() {
  const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let top;
  try {
    top = git(["rev-parse", "--show-toplevel"]);
  } catch {
    throw new CannotRun("not inside a git repository");
  }
  try {
    const url = git(["remote", "get-url", "origin"]);
    const name = url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop();
    if (name) return name;
  } catch {
    // no origin: fall back to the directory name
  }
  return basename(top);
}

/** This repo as `owner/name`, from its origin; null without one that says so. */
export function repoFullName() {
  try {
    const url = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/*$/.exec(url)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** For how long nothing on stdin is waited for. */
export const STDIN_WAIT = 5000;
/** What was given on stdin; null when nothing came. A shell can leave stdin open with nothing on it: waiting for it would never end. */
export function stdinText() {
  if (isatty(0)) return Promise.resolve("");
  return new Promise((resolve, reject) => {
    let given = "";
    const wait = setTimeout(() => {
      process.stdin.destroy();
      resolve(null);
    }, STDIN_WAIT);
    const done = (end) => (x) => (clearTimeout(wait), end(x));
    process.stdin.setEncoding("utf8").on("data", (x) => (clearTimeout(wait), (given += x))).on("end", done(() => resolve(given))).on("error", done(reject));
  });
}

/**
 * Atomic: write a temp file beside the target, then rename over it, so a
 * reader watching the file never sees half of it.
 */
export function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } catch (e) {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    throw new CannotRun(`cannot write ${path}: ${e.code ?? e.message}`);
  }
}
