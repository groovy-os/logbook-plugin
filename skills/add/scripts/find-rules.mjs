// Where work found on the way goes, when the log being built is in a project:
// into the project as a log, onto the project's own record, or nowhere new. An
// agent answers yes or no and shows its evidence; this decides. No network, no
// disk. references/finds.md is the page that asks the questions; find.mjs is
// the command line over this file.
//
// A project's scope is what people agreed to, so a log is added to it only when
// every answer is there and every yes is shown. Anything else is recorded for
// the project's report, where a person decides.

/** Every key an agent may send. */
export const FIELDS = Object.freeze(["project", "status", "log", "same", "brief", "done", "done_statement", "done_words", "fault", "fault_log", "blocks", "blocks_log"]);

/** What covers the find already: an open log of the project, a find recorded on it, an open log of the board outside it, or nothing. */
export const SAME = Object.freeze(["none", "log", "find", "outside"]);

/** Every word `do` can be. finds.md has a row for each. */
export const ANSWERS = Object.freeze(["today", "here", "note", "leave", "record", "file"]);

const ref = (prefix) => (v) => (typeof v === "string" && new RegExp(`^${prefix}-[1-9]\\d*$`, "i").test(v.trim()) ? v.trim().toUpperCase() : null);
export const projectRef = ref("PRJ");
export const logRef = ref("LOG");

const word = (v) => (v === true ? "yes" : v === false ? "no" : typeof v === "string" ? v.trim().toLowerCase() : null);
const line = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

const words = (v) => (typeof v === "string" ? v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : "");

/**
 * Whether `quote` stands in the done statement word for word, line breaks,
 * capitals and punctuation aside. Three words at least, or a whole line of it:
 * fewer than that is in any statement.
 */
export function quotes(quote, statement) {
  const said = words(quote);
  if (!said || typeof statement !== "string") return false;
  return statement.split("\n").some((l) => words(l) === said) || (said.split(" ").length >= 3 && ` ${words(statement)} `.includes(` ${said} `));
}

/**
 * What to do with a find: { do, why, needed, reason }. `needed` comes with
 * `record` and `file`, and `reason`, one line for the log's brief, with `file`.
 */
export function decide(given) {
  const project = projectRef(given.project);
  if (!project) return { do: "today", why: "the log is in no project: do what the skill that sent you says" };
  const log = logRef(given.log);

  if (word(given.brief) === "yes") return { do: "here", why: "your log's own brief covers it" };
  const faultLog = logRef(given.fault_log);
  if (word(given.fault) === "yes" && faultLog && faultLog === log) return { do: "here", why: "your own log's change brought it in" };

  const same = SAME.includes(word(given.same)) ? word(given.same) : null;
  if (same === "log") return { do: "note", why: "an open log of the project covers it" };

  // Each question: the reason a shown yes gives, or what keeps it from being one.
  const reasons = [];
  const doubts = [];
  const answer = (key, shown, reason, lacks) => {
    const said = word(given[key]);
    if (said === "no") return;
    if (said !== "yes") doubts.push(`"${key}" is not answered yes or no`);
    else if (shown) reasons.push(reason);
    else doubts.push(lacks);
  };
  answer(
    "done",
    quotes(given.done_words, given.done_statement),
    `its done statement says "${line(given.done_words)}"`,
    line(given.done_statement) ? `"done_words" is not in the done statement word for word: copy three words of it or more, or a whole line` : `there is no done statement to hold it against`,
  );
  answer("fault", faultLog, `a change made for it brought the fault in (${faultLog})`, `"fault_log" names no log whose change brought the fault in`);
  const blocked = logRef(given.blocks_log);
  answer("blocks", blocked && blocked !== log, `${blocked} can't be built without it`, `"blocks_log" names no other log that can't be built without it`);

  if (reasons.length && !doubts.length) {
    const record = (why) => ({ do: "record", needed: true, why: `the goal needs it, but ${why}` });
    if (same === "outside") return record("an open log outside the project covers it: name that log, and leave it where it is");
    if (word(given.status) !== "open") return record("the project isn't known to be open, and only an open one takes more work");
    if (!same) return record(`"same" doesn't say whether it is there already`);
    if (word(given.brief) !== "no") return record(`"brief" doesn't say whether your own log covers it`);
    return { do: "file", needed: true, why: "the goal needs it, and you have shown why", reason: `Needed by ${project}: ${reasons.join("; ")}.` };
  }
  if (same === "find") return { do: "leave", why: "it is recorded on the project already" };
  if (doubts.length) return { do: "record", needed: false, why: `in doubt, it is recorded: ${doubts.join("; ")}` };
  if (same === "outside") return { do: "note", why: "the goal can do without it, and an open log of the board covers it" };
  return { do: "record", needed: false, why: "the goal can do without it" };
}
