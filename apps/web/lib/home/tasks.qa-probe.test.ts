// QA probe (teacher-parent-easy, 2027-01-01): independent checks beyond the
// slice's own tests — every on/off combination, flag/module gating at the
// flag-function level, child preservation on every parent door, and the new
// i18n keys present in all three locales.
import { describe, expect, it, vi } from "vitest";

// flags.ts files read enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { parentTasks, teacherTasks } from "./tasks";
import { chatEnabled, parentChatEnabled } from "@/lib/chat/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { leaveEnabled } from "@/lib/leave/flags";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { timetableEnabled } from "@/lib/timetable/flags";
import type { ShellTenant } from "@/lib/tenant-map";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";

const school = (flags: string[], modules: string[]): ShellTenant =>
  ({
    feature_flags: flags,
    modules: modules.map((module_key) => ({ module_key, enabled: true })),
  }) as unknown as ShellTenant;

describe("QA probe: tile gating, every combination", () => {
  it("teacher: tile set exactly matches the three access booleans (8 combos)", () => {
    for (const diary of [false, true])
      for (const messages of [false, true])
        for (const timetable of [false, true]) {
          const keys = teacherTasks({ diary, messages, timetable }).map((t) => t.key);
          expect(keys).toEqual([
            ...(diary ? ["writeDiary"] : []),
            ...(messages ? ["teacherMessages"] : []),
            ...(timetable ? ["myTimetable"] : []),
          ]);
        }
  });

  it("parent: tile set exactly matches the three access booleans (8 combos)", () => {
    for (const messageTeacher of [false, true])
      for (const payFees of [false, true])
        for (const applyLeave of [false, true]) {
          const keys = parentTasks({ messageTeacher, payFees, applyLeave }, "kid-2").map((t) => t.key);
          expect(keys).toEqual([
            ...(messageTeacher ? ["parentMessage"] : []),
            ...(payFees ? ["payFees"] : []),
            ...(applyLeave ? ["applyLeave"] : []),
          ]);
        }
  });

  it("flag off OR module off hides each door (flag functions the pages use)", () => {
    // diary / chat / timetable: flag + module both required
    expect(diaryEnabled(school(["daily_diary"], ["diary"]))).toBe(true);
    expect(diaryEnabled(school([], ["diary"]))).toBe(false);
    expect(diaryEnabled(school(["daily_diary"], []))).toBe(false);
    expect(chatEnabled(school(["teacher_parent_chat"], ["chat"]))).toBe(true);
    expect(chatEnabled(school([], ["chat"]))).toBe(false);
    expect(chatEnabled(school(["teacher_parent_chat"], []))).toBe(false);
    expect(timetableEnabled(school(["timetable"], ["timetable"]))).toBe(true);
    expect(timetableEnabled(school([], ["timetable"]))).toBe(false);
    expect(timetableEnabled(school(["timetable"], []))).toBe(false);
    // parent chat additionally needs parent_portal
    expect(parentChatEnabled(school(["teacher_parent_chat", "parent_portal"], ["chat"]))).toBe(true);
    expect(parentChatEnabled(school(["teacher_parent_chat"], ["chat"]))).toBe(false);
    // online fees: flag + fees module
    expect(onlineFeesEnabled(school(["online_fees"], ["fees"]))).toBe(true);
    expect(onlineFeesEnabled(school([], ["fees"]))).toBe(false);
    expect(onlineFeesEnabled(school(["online_fees"], []))).toBe(false);
    // leave: both flags + attendance module
    expect(leaveEnabled(school(["leave_requests", "parent_portal"], ["attendance"]))).toBe(true);
    expect(leaveEnabled(school(["parent_portal"], ["attendance"]))).toBe(false);
    expect(leaveEnabled(school(["leave_requests"], ["attendance"]))).toBe(false);
    expect(leaveEnabled(school(["leave_requests", "parent_portal"], []))).toBe(false);
  });
});

describe("QA probe: parent doors keep the selected child", () => {
  it("message, pay and leave all carry ?child=<selected> (multi-child parent)", () => {
    const tasks = parentTasks({ messageTeacher: true, payFees: true, applyLeave: true }, "kid-2");
    // /parent/chat resolves a missing child to the FIRST child (pickChild),
    // so dropping it silently switches a 2+ child parent to the wrong child.
    expect(tasks.map((t) => t.href)).toEqual([
      "/parent/chat?child=kid-2",
      "/parent/fees/online?child=kid-2",
      "/parent/attendance/leave?child=kid-2",
    ]);
  });
});

describe("QA probe: new tile labels in EN/Roman/Urdu", () => {
  it("all tile label keys exist and are non-empty in the three locales", () => {
    const keys = [
      ...teacherTasks({ diary: true, messages: true, timetable: true }),
      ...parentTasks({ messageTeacher: true, payFees: true, applyLeave: true }, "kid-2"),
    ].map((t) => t.labelKey);
    for (const key of keys) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect(roman[key], `roman ${key}`).toBeTruthy();
      expect(ur[key], `ur ${key}`).toBeTruthy();
    }
  });
});
