import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";

// QA probe (admin-easy-flows): the plain words promised in the menu must be
// the same words on the page the menu opens, in every language — a clerk who
// taps "Fees not paid yet" must not land on a page titled "Defaulters".
const PAIRS = [
  ["nav.sub.registerStudent", "students.register"],
  ["nav.sub.importStudents", "imp.title"],
  ["nav.sub.generateChallans", "fees.generate"],
  ["nav.sub.defaulters", "fd.defaulters.title"],
] as const;

describe("plain menu words match page titles", () => {
  for (const [name, messages] of [["en", en], ["roman", roman], ["ur", ur]] as const) {
    it(`${name}: nav label equals page title`, () => {
      for (const [nav, title] of PAIRS) {
        expect(messages[title], `${name} ${title} vs ${nav}`).toBe(messages[nav]);
      }
    });
  }
});
