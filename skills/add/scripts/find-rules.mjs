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
const line = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** What stands in front of a line and is only layout: a quote mark, a heading's hashes, a bullet, a box. A list's number is kept, and may be left out of a quote. */
const MARK = /^[\s>]*(#+\s+)?([-*+•–]\s+|•)?(\[[ xX]?\]\s+)?/;
const NUMBER = /^\d+[.)]\s+/;
/** Written where the text is still to come. */
const PLACEHOLDER = /^(tbd|tba|tbc|todo|to do|to be \w+|n a|none|nothing( yet)?|not yet|unknown|draft|placeholder)$/;
/** A title that people write with no mark of its own. */
const TITLE = /^(done( when| means| statement)?|definition of done|acceptance criteria)$/;
/** Scripts that put no space between words: each letter counts as one. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/gu;

/** The words of a text and nothing else: no layout, emphasis, punctuation, capitals or accents. */
const words = (v) => v.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(UNSPACED, " $& ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const lines = (v) => v.split(/\r\n?|[\n\u2028\u2029]/);

/** The done statement in the parts it was written in: headings, items and paragraphs, wrapped lines joined, each with the heading or the line ending in a colon that it stands under. */
function parts(statement) {
  const all = [];
  let open = null;
  for (const raw of lines(statement)) {
    const [mark, heading, bullet, box] = raw.match(MARK);
    const text = line(raw.slice(mark.length));
    const item = Boolean(bullet || box || NUMBER.test(text));
    if (!words(text).length) open = null;
    else if (open && !heading && !item) open.text += ` ${text}`;
    else all.push((open = { text, item, title: Boolean(heading) }));
    if (heading) open = null;
  }
  let under = null;
  return all.filter(({ text }) => !PLACEHOLDER.test(words(text).join(" "))).map((part) => {
    part.title ||= TITLE.test(words(part.text).join(" "));
    part.leads = part.title || /[:：][*_]*$/.test(part.text);
    if (part.leads) under = part;
    else {
      if (!part.item && !under?.title) under = null;
      part.under = under;
    }
    return part;
  });
}

/**
 * What the done statement says at the words an agent copied from it: the whole
 * item or paragraph they stand in, under its heading, and every one of them
 * when they stand in more. Null when it doesn't have them, or has only a
 * heading or a placeholder there.
 *
 * A script can't judge whether words mean anything, and people lay a text out
 * as they like. So nothing here asks for a sentence: what a short quote leaves
 * out, the reason shows to whoever reads it.
 */
export function passage(quote, statement) {
  if (typeof quote !== "string" || typeof statement !== "string") return null;
  const written = parts(statement);
  const bare = (text) => text.replace(NUMBER, "");
  // As it stands first, then with the numbers of its lists left out.
  for (const [said, read] of [[quote, (t) => t], [lines(quote).map((l) => bare(l.replace(MARK, ""))).join(" "), bare]]) {
    const wanted = words(said);
    const has = written.flatMap((part) => words(read(part.text)).map((w) => [w, part]));
    const at = new Set();
    if (wanted.length)
      for (let i = 0; i + wanted.length <= has.length; i++)
        if (wanted.every((w, j) => has[i + j][0] === w)) for (let j = 0; j < wanted.length; j++) at.add(has[i + j][1]);
    const shown = written.filter((part) => !part.leads && (at.has(part) || at.has(part.under)));
    if (shown.length)
      return shown.map(({ text, under }, i) => (under && under !== shown[i - 1]?.under ? `${under.text.replace(/[:：]([*_]*)$/, "$1")}: ${text}` : text)).join(" / ");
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
  const part = says && words(says).join() !== words(given.done_words).join() ? ` (at "${line(given.done_words)}")` : "";
  need("done", says, `its done statement says "${says}"${part}`, `"done_words" is not in the done statement, or only in a heading or a placeholder`);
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
