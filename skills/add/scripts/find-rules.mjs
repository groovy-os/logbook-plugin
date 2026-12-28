// Where work found on the way goes, when the log being built is in a project:
// into the project as a log, onto the project's own record, or nowhere new. An
// agent answers yes, no or unsure and shows its evidence; this decides. No
// network, no disk. references/finds.md is the page that asks the questions;
// find.mjs is the command line over this file.
//
// A project's scope is what people agreed to, so a log is added to it only when
// every answer is there, every yes is shown and no open log covers it. Anything
// else is recorded for the project's report, where a person decides.

/** Every key an agent may send. */
export const FIELDS = Object.freeze([
  "project", "status", "log", "brief", "in_project", "on_list", "elsewhere",
  "done", "done_statement", "done_words", "fault", "fault_log", "blocks", "blocks_log",
]);

/** Every word `do` can be. finds.md has a row for each. */
export const ANSWERS = Object.freeze(["today", "here", "note", "leave", "record", "file"]);

const ref = (prefix) => (v) => (typeof v === "string" && new RegExp(`^${prefix}-[1-9]\\d*$`, "i").test(v.trim()) ? v.trim().toUpperCase() : null);
export const projectRef = ref("PRJ");
export const logRef = ref("LOG");

const word = (v) => (v === true ? "yes" : v === false ? "no" : typeof v === "string" ? v.trim().toLowerCase() : null);
const line = (v) => (typeof v === "string" ? v.replace(/[\s\x85]+/g, " ").trim() : "");

/** A done statement with nothing written in it yet: empty, a title, a placeholder. */
const UNWRITTEN = /^(done( when)?|definition of done)?( ?(tbd|tba|tbc|todo|to do|to be (decided|defined|agreed|written)|n a|none|unknown))?$/;
/** A list's number or box, which may be left out of a quote. */
const MARK = /^[ \t>#]*([-*+•–]\s+)?(\d+[.)]|\[[ xX]?\])(?=\s)/gm;
/** Scripts that put no space between words: each letter counts as one. */
const UNSPACED = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}]";
const WORD = new RegExp(`${UNSPACED}\\p{M}*|((?!${UNSPACED})[\\p{L}\\p{N}\\p{M}])+`, "gu");

/** The words of a text and where they stand in it. Capitals and accents don't count, and what is between words is left out. */
const words = (text) =>
  [...text.matchAll(WORD)]
    .map((m) => ({ word: m[0].normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase(), from: m.index, to: m.index + m[0].length }))
    .filter(({ word }) => word);

/** How many words of the statement are shown before and after an agent's. */
const BEFORE = 60;
const AFTER = 20;

/**
 * The done statement around the words an agent copied from it, or null when it
 * doesn't have them. One piece of the text as it was written, with ` / ` for a
 * line break and `…` where it was cut.
 *
 * A script can't judge what words mean, or which heading they belong to. So it
 * reads nothing into the layout: whoever reads the reason sees what stands there.
 */
export function passage(quote, statement) {
  if (typeof quote !== "string" || typeof statement !== "string") return null;
  if (UNWRITTEN.test(words(statement).map(({ word }) => word).join(" "))) return null;
  for (const read of [(text) => text, (text) => text.replace(MARK, (mark) => " ".repeat(mark.length))]) {
    const said = words(read(quote));
    const has = words(read(statement));
    const places = [...has.keys()].filter((i) => said.length && said.every(({ word }, j) => has[i + j]?.word === word));
    if (!places.length) continue;
    const first = places[0] - BEFORE;
    const last = places[0] + said.length - 1 + AFTER;
    const piece = statement.slice(first > 0 ? has[first].from : 0, last < has.length - 1 ? has[last].to : undefined);
    const shown = piece.split(/[\r\n\v\f\x85\u2028\u2029]/).map((l) => l.trimEnd()).filter(Boolean).join(" / ");
    return `"${first > 0 ? "… " : ""}${shown}${last < has.length - 1 ? " …" : ""}"${places.length > 1 ? ` (the first of ${places.length} places)` : ""}`;
  }
  return null;
}

/**
 * What to do with a find: { do, why, needed, reason }. `needed` comes with
 * `record` and `file`, and is true when at least one yes is shown. `reason`,
 * one line for the log's brief, comes with `file`.
 *
 * What covers the find already is three questions, not one: a log of the
 * project, an entry on its list and a log elsewhere on the board can all be
 * there at once, and none of them may hide another.
 */
export function decide(given) {
  const project = projectRef(given.project);
  if (!project) return { do: "today", why: "the log is in no project: do what the skill that sent you says" };
  const log = logRef(given.log);

  if (word(given.brief) === "yes") return { do: "here", why: "your log's own brief covers it" };
  const faultLog = logRef(given.fault_log);
  if (word(given.fault) === "yes" && faultLog && faultLog === log) return { do: "here", why: "your own log's change brought it in" };
  if (word(given.in_project) === "yes") return { do: "note", why: "an open log of the project covers it" };

  // Why the goal needs it: each yes that is shown. Anything but a shown yes or a no is a doubt.
  const reasons = [];
  const doubts = [];
  const unsure = (key) => doubts.push(`"${key}" is unsure or not answered`);
  const need = (key, shown, reason, lacks) => {
    const said = word(given[key]);
    if (said === "no") return;
    if (said !== "yes") unsure(key);
    else if (shown) reasons.push(reason);
    else doubts.push(lacks);
  };
  const says = passage(given.done_words, given.done_statement);
  need("done", says, `its done statement says "${line(given.done_words)}", here: ${says}`, `"done_words" is not in the done statement, or nothing is written there yet`);
  need("fault", faultLog, `a change made for it brought the fault in (${faultLog})`, `"fault_log" names no log whose change brought the fault in`);
  const blocked = logRef(given.blocks_log);
  need("blocks", blocked && blocked !== log, `${blocked} can't be built without it`, `"blocks_log" names no other log that can't be built without it`);

  // What keeps a needed find from being filed.
  const listed = word(given.on_list) === "yes";
  const elsewhere = word(given.elsewhere) === "yes";
  if (word(given.brief) !== "no") unsure("brief");
  if (word(given.in_project) !== "no") unsure("in_project");
  if (!listed && word(given.on_list) !== "no") unsure("on_list");
  if (!elsewhere && word(given.elsewhere) !== "no") unsure("elsewhere");
  const open = word(given.status) === "open";

  const needed = reasons.length > 0;
  if (needed && !doubts.length && open && !elsewhere)
    return { do: "file", needed, why: "the goal needs it, and you have shown why", reason: `Needed by ${project}: ${reasons.join("; ")}.` };

  const why = [
    needed ? "the goal needs it, as you have shown" : doubts.length ? "nothing shows that the goal needs it" : "the goal can do without it",
    ...(needed && !open ? ["the project isn't known to be open, and only an open one takes more work"] : []),
    ...doubts,
  ].join("; ");
  if (listed) return { do: "leave", why: `it is on the project's list already; ${why}` };
  return { do: "record", needed, why: elsewhere ? `${why}; an open log outside the project covers it: name that log in the find` : why };
}
