import { describe, expect, it, vi } from "vitest";

// flags.ts reads enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { diaryEnabled } from "@/lib/diary/flags";
import {
  canWriteDiary,
  dateState,
  diaryBody,
  diaryDateParam,
  diaryErrorKey,
  diaryHref,
  diarySchema,
  entryFor,
  groupEntriesByDay,
  isDiaryDate,
  loadedDiaryEntry,
  officeDiaryHref,
  parseExpectedDiary,
  parseSavedDiary,
  schoolToday,
  shiftDate,
  teacherSlots,
  uuidParam,
  type DiaryEntry,
} from "@/lib/diary/rules";
import { getT } from "@/lib/i18n";
import type { ShellTenant } from "@/lib/tenant-map";

const t = getT();
const SECTION = "11111111-1111-4111-8111-111111111111";
const SUBJECT = "22222222-2222-4222-8222-222222222222";

const school = (flags: string[], modules: string[]): ShellTenant =>
  ({
    feature_flags: flags,
    modules: modules.map((module_key) => ({ module_key, enabled: true })),
  }) as unknown as ShellTenant;

describe("diaryEnabled", () => {
  it("needs the flag and the module", () => {
    expect(diaryEnabled(school(["daily_diary"], ["diary"]))).toBe(true);
    expect(diaryEnabled(school([], ["diary"]))).toBe(false);
    expect(diaryEnabled(school(["daily_diary"], []))).toBe(false);
    expect(diaryEnabled(school(["announcements"], ["announcements"]))).toBe(false);
  });
});

describe("diary dates", () => {
  it("accepts real days only", () => {
    expect(isDiaryDate("2026-12-27")).toBe(true);
    expect(isDiaryDate("2026-02-31")).toBe(false);
    expect(isDiaryDate("27-12-2026")).toBe(false);
    expect(isDiaryDate("")).toBe(false);
  });

  it("school today is the Karachi day, not UTC", () => {
    // 20:30 UTC is already 01:30 next day in Karachi (UTC+5).
    expect(schoolToday(new Date("2026-12-27T20:30:00Z"))).toBe("2026-12-28");
    expect(schoolToday(new Date("2026-12-27T10:00:00Z"))).toBe("2026-12-27");
  });

  it("shifts across month ends", () => {
    expect(shiftDate("2026-12-01", -1)).toBe("2026-11-30");
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("edit window: today and yesterday writable, older locked, future refused", () => {
    expect(dateState("2026-12-27", "2026-12-27")).toBe("editable");
    expect(dateState("2026-12-26", "2026-12-27")).toBe("editable");
    expect(dateState("2026-12-25", "2026-12-27")).toBe("locked");
    expect(dateState("2026-12-28", "2026-12-27")).toBe("future");
  });

  it("a bad ?date= falls back to today", () => {
    expect(diaryDateParam("2026-12-20", "2026-12-27")).toBe("2026-12-20");
    expect(diaryDateParam("junk", "2026-12-27")).toBe("2026-12-27");
    expect(diaryDateParam(undefined, "2026-12-27")).toBe("2026-12-27");
  });
});

describe("diary form", () => {
  const base = { section_id: SECTION, subject_id: SUBJECT, entry_date: "2026-12-27", homework: "Page 10", note: "", due_date: "" };

  it("accepts a plain entry and maps empty optionals to null", () => {
    const parsed = diarySchema(t).parse({ ...base, homework: "  Page 10  " });
    expect(diaryBody(parsed, null)).toEqual({
      section_id: SECTION,
      subject_id: SUBJECT,
      entry_date: "2026-12-27",
      homework: "Page 10",
      note: null,
      due_date: null,
      expected: null,
    });
  });

  it("keeps a note and a due date on or after the entry day", () => {
    const parsed = diarySchema(t).parse({ ...base, note: "Bring colours", due_date: "2026-12-27" });
    expect(diaryBody(parsed, null).note).toBe("Bring colours");
    expect(diaryBody(parsed, null).due_date).toBe("2026-12-27");
  });

  it("refuses blank or over-long homework, a long note, and a due date before the entry", () => {
    const bad = (patch: Partial<typeof base>) => diarySchema(t).safeParse({ ...base, ...patch }).success;
    expect(bad({ homework: "   " })).toBe(false);
    expect(bad({ homework: "x".repeat(2001) })).toBe(false);
    expect(bad({ note: "x".repeat(1001) })).toBe(false);
    expect(bad({ due_date: "2026-12-26" })).toBe(false);
    expect(bad({ due_date: "tomorrow" })).toBe(false);
    expect(bad({ section_id: "" })).toBe(false);
    expect(bad({ entry_date: "2026-02-31" })).toBe(false);
  });

  it("carries the loaded entry as expected: null for a new slot, loaded fields for an edit", () => {
    const parsed = diarySchema(t).parse(base);
    expect(loadedDiaryEntry(undefined)).toBeNull();
    const entry = { homework: " Page 9 ", note: null, due_date: null } as DiaryEntry;
    expect(loadedDiaryEntry(entry)).toEqual({ homework: "Page 9", note: null, due_date: null });
    const full = { homework: "Page 9", note: "Bring colours", due_date: "2026-12-28" } as DiaryEntry;
    expect(diaryBody(parsed, loadedDiaryEntry(full)).expected).toEqual({
      homework: "Page 9",
      note: "Bring colours",
      due_date: "2026-12-28",
    });
    // Empty optionals on a loaded entry become null, never "".
    const blank = { homework: "Page 9", note: "", due_date: "" } as unknown as DiaryEntry;
    expect(loadedDiaryEntry(blank)).toEqual({ homework: "Page 9", note: null, due_date: null });
  });

  it("parses the carried loaded entry, refusing missing or unreadable state", () => {
    expect(parseExpectedDiary("null")).toBeNull();
    expect(parseExpectedDiary(JSON.stringify({ homework: " Page 9 ", note: "", due_date: null }))).toEqual({
      homework: "Page 9",
      note: null,
      due_date: null,
    });
    expect(
      parseExpectedDiary(JSON.stringify({ homework: "Page 9", note: "Bring colours", due_date: "2026-12-28" })),
    ).toEqual({ homework: "Page 9", note: "Bring colours", due_date: "2026-12-28" });
    // Missing field (page cached from before the guard) or junk: refuse locally.
    expect(parseExpectedDiary(null)).toBeUndefined();
    expect(parseExpectedDiary("")).toBeUndefined();
    expect(parseExpectedDiary("not json")).toBeUndefined();
    expect(parseExpectedDiary(JSON.stringify({ homework: "Page 9" }))).toBeUndefined();
    expect(parseExpectedDiary(JSON.stringify({ homework: "  ", note: null, due_date: null }))).toBeUndefined();
    expect(parseExpectedDiary(JSON.stringify({ homework: "Page 9", note: 3, due_date: null }))).toBeUndefined();
    expect(parseExpectedDiary(JSON.stringify({ homework: "Page 9", note: null, due_date: "2026-02-31" }))).toBeUndefined();
    expect(parseExpectedDiary(JSON.stringify(["Page 9"]))).toBeUndefined();
  });

  it("translates API refusals, wording the changed 409 by the expected that was sent", () => {
    const changed = "someone else changed this diary entry; reload the page";
    const loaded = { homework: "Page 9", note: null, due_date: null };
    // Picker sent null and the slot already had an entry: exists, not changed.
    expect(diaryErrorKey(409, changed, null)).toBe("diary.err.exists");
    // A loaded entry was sent and the slot moved under it: changed.
    expect(diaryErrorKey(409, changed, loaded)).toBe("diary.err.changed");
    // Locked stays locked whatever was sent (compare runs after the lock).
    expect(diaryErrorKey(409, "this diary entry is locked", null)).toBe("diary.err.locked");
    expect(diaryErrorKey(409, "this diary entry is locked", loaded)).toBe("diary.err.locked");
    expect(diaryErrorKey(422, "entry_date must not be in the future", null)).toBe("diary.err.future");
    expect(diaryErrorKey(404, "section", null)).toBe("diary.err.gone");
    expect(diaryErrorKey(403, "denied", loaded)).toBe("diary.err.off");
    expect(diaryErrorKey(422, "homework: too long", null)).toBe("sch.err.generic");
  });

  it("parses the stored entry handed back for own-save adoption, refusing junk", () => {
    const saved = {
      saved_entry: JSON.stringify({
        section_id: SECTION,
        subject_id: SUBJECT,
        entry_date: "2026-12-27",
        homework: "Page 10",
        note: null,
        due_date: "2026-12-28",
      }),
    };
    expect(parseSavedDiary(saved)).toEqual({
      sectionId: SECTION,
      subjectId: SUBJECT,
      entryDate: "2026-12-27",
      expected: { homework: "Page 10", note: null, due_date: "2026-12-28" },
    });
    expect(parseSavedDiary(undefined)).toBeUndefined();
    expect(parseSavedDiary({})).toBeUndefined();
    expect(parseSavedDiary({ saved_entry: "not json" })).toBeUndefined();
    expect(parseSavedDiary({ saved_entry: JSON.stringify({ homework: "Page 10" }) })).toBeUndefined();
    const badSlot = JSON.parse(saved.saved_entry) as Record<string, unknown>;
    expect(parseSavedDiary({ saved_entry: JSON.stringify({ ...badSlot, section_id: "x" }) })).toBeUndefined();
    expect(parseSavedDiary({ saved_entry: JSON.stringify({ ...badSlot, entry_date: "2026-02-31" }) })).toBeUndefined();
    expect(parseSavedDiary({ saved_entry: JSON.stringify({ ...badSlot, homework: "  " }) })).toBeUndefined();
  });
});

describe("teacherSlots", () => {
  const mine = [{ section_id: "s1", section_name: "A", class_id: "c1", class_name: "Grade 5" }];
  const teaching = [
    { section_id: "s2", section_name: "B", class_id: "c1", class_name: "Grade 5", subject_id: "maths", subject_name: "Mathematics" },
    { section_id: "s1", section_name: "A", class_id: "c1", class_name: "Grade 5", subject_id: "maths", subject_name: "Mathematics" },
  ];
  const classes = [{ id: "c1", subject_ids: ["maths", "urdu"] }];
  const subjects = [
    { id: "maths", name: "Mathematics" },
    { id: "urdu", name: "Urdu" },
  ];

  it("assignments plus every subject of the class-teacher section, de-duplicated and sorted", () => {
    expect(teacherSlots(mine, teaching, classes, subjects)).toEqual([
      { sectionId: "s1", sectionName: "A", classId: "c1", className: "Grade 5", subjectId: "maths", subjectName: "Mathematics", classTeacher: true },
      { sectionId: "s1", sectionName: "A", classId: "c1", className: "Grade 5", subjectId: "urdu", subjectName: "Urdu", classTeacher: true },
      { sectionId: "s2", sectionName: "B", classId: "c1", className: "Grade 5", subjectId: "maths", subjectName: "Mathematics", classTeacher: false },
    ]);
  });

  it("without the class subject list only assigned subjects appear", () => {
    expect(teacherSlots(mine, teaching, [], []).map((s) => `${s.sectionId}:${s.subjectId}`)).toEqual(["s1:maths", "s2:maths"]);
    expect(teacherSlots([], [], classes, subjects)).toEqual([]);
  });
});

describe("diary lists and links", () => {
  const entry = (id: string, entry_date: string, section_id = SECTION, subject_id = SUBJECT) =>
    ({ id, entry_date, section_id, subject_id }) as DiaryEntry;

  it("groups by diary day, order kept", () => {
    const groups = groupEntriesByDay([entry("1", "2026-12-27"), entry("2", "2026-12-27"), entry("3", "2026-12-26")]);
    expect(groups.map((g) => [g.day, g.items.map((i) => i.id)])).toEqual([
      ["2026-12-27", ["1", "2"]],
      ["2026-12-26", ["3"]],
    ]);
  });

  it("finds the entry for one slot", () => {
    const items = [entry("1", "2026-12-27"), entry("2", "2026-12-27", SECTION, "other")];
    expect(entryFor(items, SECTION, SUBJECT)?.id).toBe("1");
    expect(entryFor(items, SECTION, "missing")).toBeUndefined();
  });

  it("menu target follows permissions", () => {
    expect(diaryHref(["diary.view", "diary.manage"])).toBe("/admin/diary");
    expect(diaryHref(["diary.write"])).toBe("/admin/my-diary");
    expect(diaryHref(["diary.manage"])).toBe("/admin/my-diary");
    expect(diaryHref(["students.view"])).toBeNull();
    expect(canWriteDiary(["diary.view"])).toBe(false);
    expect(canWriteDiary(["diary.write"])).toBe(true);
  });

  it("office filter links keep filters and drop page 1", () => {
    expect(officeDiaryHref({})).toBe("/admin/diary");
    expect(officeDiaryHref({ section: SECTION, date: "2026-12-27", page: 1 })).toBe(
      `/admin/diary?section=${SECTION}&date=2026-12-27`,
    );
    expect(officeDiaryHref({ subject: SUBJECT, page: 3 })).toBe(`/admin/diary?subject=${SUBJECT}&page=3`);
    expect(uuidParam(SECTION)).toBe(SECTION);
    expect(uuidParam("nope")).toBeUndefined();
  });
});
