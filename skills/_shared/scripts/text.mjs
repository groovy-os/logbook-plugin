// Text as Logbook stores it: what is sent is already clean, so what comes back is
// the same text. For the scripts that send it something and compare it later.

import { createHash } from "node:crypto";

const INVISIBLE = /[\u200b\u200e\u200f\u061c\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;
const UNPRINTED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;
/** Half of a character of two, which JSON can carry and Logbook does not keep. */
export const HALF = /\p{Surrogate}/gu;

/** Text of several lines. */
export const cleanBody = (s) =>
  typeof s === "string" ? s.replace(HALF, "\ufffd").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(INVISIBLE, "").replace(UNPRINTED, " ").trim() : "";
/** One line: a title, a criterion that was wrapped in the draft. */
export const cleanLine = (s) => cleanBody(s).replace(/\s+/g, " ").trim();
export const digest = (v) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
