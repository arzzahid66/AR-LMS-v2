import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";
import { SETTINGS_HELP } from "./settings-help";

describe("settings help rail copy", () => {
  it("every section has three lines in English, Roman Urdu and Urdu", () => {
    for (const [section, keys] of Object.entries(SETTINGS_HELP)) {
      expect(keys, section).toHaveLength(3);
      for (const key of keys) {
        expect(en[key]?.trim().length, key).toBeGreaterThan(0);
        expect(roman[key]?.trim().length, key).toBeGreaterThan(0);
        expect(ur[key]?.trim().length, key).toBeGreaterThan(0);
      }
    }
  });

  it("rail chrome strings exist in all three languages", () => {
    for (const key of ["sch.help.title", "sch.help.back", "chat.selectTitle", "chat.selectHint", "shell.help"] as const) {
      expect(en[key]?.trim().length, key).toBeGreaterThan(0);
      expect(roman[key]?.trim().length, key).toBeGreaterThan(0);
      expect(ur[key]?.trim().length, key).toBeGreaterThan(0);
    }
  });
});
