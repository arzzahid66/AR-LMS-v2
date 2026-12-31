import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { chatErrorKey } from "./chat/rules";
import { feeErrorKey } from "./fee-desk/errors";
import { getT } from "./i18n";
import { askErrorKey } from "./leave/rules";
import { liveClassErrorKey } from "./lms/live-rules";
import { onlineErrorKey } from "./online-fees/rules";
import { quizErrorKey } from "./onlineexams/rules";
import { qbErrorKey } from "./questionbank/rules";
import { staffAskErrorKey } from "./staff-leave/rules";
import { studentsErrorKey } from "./students/errors";

// Actionable API refusals that used to fall through to a plain/generic
// translated refusal in Urdu/Roman (the specific English detail is only
// shown in English mode). Each row pins detail -> specific key, and the key
// must carry real Urdu + Roman wording, so a mapping cannot quietly drop.
const CASES: [string, string][] = [
  ["a fee head appears twice", feeErrorKey("a fee head appears twice") ?? ""],
  ["enter the date you actually paid", onlineErrorKey(422, "enter the date you actually paid")],
  ["too many submissions", onlineErrorKey(429, "too many submissions; please wait and try again")],
  ["only a draft quiz can be edited", quizErrorKey(409, "only a draft quiz can be edited")],
  ["quiz has no questions (422)", quizErrorKey(422, "quiz has no questions")],
  ["quiz has no questions (409)", quizErrorKey(409, "quiz has no questions")],
  ["paper is already final", qbErrorKey(409, "paper is already final")],
  ["only the paper's author", qbErrorKey(403, "only the paper's author may change it")],
  ["a published draft cannot be edited", qbErrorKey(409, "a published draft cannot be edited")],
  ["a conversation needs one participant", chatErrorKey(409, "a conversation needs one participant")],
  ["add at least one person", chatErrorKey(422, "add at least one person")],
  ["leave last day before first", askErrorKey(422, "the last day is before the first day")],
  ["leave at most 30 days", askErrorKey(422, "at most 30 days at a time")],
  ["staff leave last day before first", staffAskErrorKey(422, "the last day is before the first day")],
  ["staff leave at most 30 days", staffAskErrorKey(422, "at most 30 days at a time")],
  ["masked field", studentsErrorKey("phone looks masked; enter the full value") ?? ""],
  ["relation cannot be empty", studentsErrorKey("relation cannot be empty") ?? ""],
  ["live class is not part of a series", liveClassErrorKey(409, "live class is not part of a series")],
  ["join window is not open", liveClassErrorKey(409, "join window is not open")],
];

const GENERIC = new Set([
  "",
  "sch.err.generic",
  "of.err.generic",
  "oe.err.generic",
  "oe.err.state",
  "qb.err.generic",
  "qb.err.state",
  "qb.err.noAccess",
  "chat.err.generic",
  "chat.err.blocked",
  "live.err.generic",
  "live.err.state",
]);

describe("mapped API refusals keep specific Urdu/Roman wording", () => {
  it.each(CASES)("%s maps to a specific translated key", (_detail, key) => {
    expect(GENERIC.has(key), key).toBe(false);
    const messageKey = key as keyof typeof en;
    expect(getT("ur")(messageKey), key).not.toBe(en[messageKey]);
    expect(getT("roman")(messageKey), key).not.toBe(en[messageKey]);
  });
});
