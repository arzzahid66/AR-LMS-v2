import { describe, expect, it, vi } from "vitest";

// flags.ts reads enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { timetableEnabled } from "@/lib/timetable/flags";
import {
  addParam,
  dayParam,
  entryAt,
  formatTime,
  groupByDay,
  officeTimetableHref,
  periodRows,
  suggestedTimes,
  timeRange,
  timetableBody,
  timetableErrorKey,
  timetableHref,
  timetableSchema,
  visibleDays,
  weekdayOf,
  type GridEntry,
} from "@/lib/timetable/rules";
import { getT } from "@/lib/i18n";
import type { ShellTenant } from "@/lib/tenant-map";

const t = getT();
const SECTION = "11111111-1111-4111-8111-111111111111";
const SUBJECT = "22222222-2222-4222-8222-222222222222";
const TEACHER = "33333333-3333-4333-8333-333333333333";

const school = (flags: string[], modules: string[]): ShellTenant =>
  ({
    feature_flags: flags,
    modules: modules.map((module_key) => ({ module_key, enabled: true })),
  }) as unknown as ShellTenant;

const entry = (weekday: number, period_no: number, extra: Partial<GridEntry> = {}): GridEntry => ({
  weekday,
  period_no,
  start_time: "08:00:00",
  end_time: "08:40:00",
  subject_name: "Maths",
  room: null,
  is_break: false,
  label: null,
  ...extra,
});

describe("timetableEnabled", () => {
  it("needs the flag and the module", () => {
    expect(timetableEnabled(school(["timetable"], ["timetable"]))).toBe(true);
    expect(timetableEnabled(school([], ["timetable"]))).toBe(false);
    expect(timetableEnabled(school(["timetable"], []))).toBe(false);
    expect(timetableEnabled(school(["daily_diary"], ["diary"]))).toBe(false);
  });
});

describe("weekday helpers", () => {
  it("weekdayOf is ISO (Monday 1, Sunday 7)", () => {
    expect(weekdayOf("2026-12-28")).toBe(1); // Monday
    expect(weekdayOf("2026-12-27")).toBe(7); // Sunday
    expect(weekdayOf("2027-01-02")).toBe(6); // Saturday
  });

  it("dayParam accepts 1-7 only", () => {
    expect(dayParam("3")).toBe(3);
    expect(dayParam("0")).toBeUndefined();
    expect(dayParam("8")).toBeUndefined();
    expect(dayParam("mon")).toBeUndefined();
    expect(dayParam(undefined)).toBeUndefined();
  });

  it("addParam parses weekday-period and refuses the rest", () => {
    expect(addParam("2-3")).toEqual({ weekday: 2, period: 3 });
    expect(addParam("7-20")).toEqual({ weekday: 7, period: 20 });
    expect(addParam("8-1")).toBeUndefined();
    expect(addParam("1-21")).toBeUndefined();
    expect(addParam("1-0")).toBeUndefined();
    expect(addParam("junk")).toBeUndefined();
    expect(addParam(undefined)).toBeUndefined();
  });
});

describe("time display", () => {
  it("formats wall-clock times for parents and teachers", () => {
    expect(formatTime("08:05:00")).toBe("8:05 AM");
    expect(formatTime("12:00:00")).toBe("12:00 PM");
    expect(formatTime("13:30")).toBe("1:30 PM");
    expect(formatTime("00:15:00")).toBe("12:15 AM");
    expect(formatTime("junk")).toBe("junk");
  });

  it("timeRange joins start and end", () => {
    expect(timeRange(entry(1, 1))).toBe("8:00 AM – 8:40 AM");
  });
});

describe("grid shaping", () => {
  it("visibleDays is Mon-Sat, plus Sunday only when used", () => {
    expect(visibleDays([])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(visibleDays([entry(6, 1)])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(visibleDays([entry(7, 1)])).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("periodRows pads to the minimum and follows the highest period", () => {
    expect(periodRows([])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(periodRows([entry(1, 3)], 0)).toEqual([1, 2, 3]);
    expect(periodRows([entry(1, 10)])).toHaveLength(10);
    expect(periodRows([entry(1, 20)], 0)).toHaveLength(20);
  });

  it("entryAt finds the cell's period", () => {
    const entries = [entry(1, 1), entry(2, 1, { subject_name: "Urdu" })];
    expect(entryAt(entries, 2, 1)?.subject_name).toBe("Urdu");
    expect(entryAt(entries, 3, 1)).toBeUndefined();
  });

  it("groupByDay keeps week order under each visible day", () => {
    const groups = groupByDay([entry(2, 2), entry(1, 1), entry(2, 1)]);
    expect(groups.map((g) => g.weekday)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(groups[1].entries.map((e) => e.period_no)).toEqual([1, 2]);
    expect(groups[2].entries).toEqual([]);
  });

  it("suggestedTimes follows the previous period that day", () => {
    expect(suggestedTimes([], 1, 1)).toEqual({ start: "08:00", end: "08:40" });
    const entries = [entry(1, 1), entry(1, 2, { start_time: "08:40:00", end_time: "09:20:00" })];
    expect(suggestedTimes(entries, 1, 3)).toEqual({ start: "09:20", end: "10:00" });
    expect(suggestedTimes(entries, 2, 3)).toEqual({ start: "08:00", end: "08:40" });
  });
});

describe("period form schema and body", () => {
  const lesson = {
    entry_id: "",
    section_id: SECTION,
    weekday: "1",
    period_no: "2",
    start_time: "08:40",
    end_time: "09:20",
    subject_id: SUBJECT,
    staff_id: TEACHER,
    room: " 12 ",
    is_break: "",
    label: "",
  };

  it("accepts a lesson and shapes the API body", () => {
    const parsed = timetableSchema(t).safeParse(lesson);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(timetableBody(parsed.data)).toEqual({
        section_id: SECTION,
        weekday: 1,
        period_no: 2,
        start_time: "08:40",
        end_time: "09:20",
        subject_id: SUBJECT,
        staff_id: TEACHER,
        room: "12",
        is_break: false,
        label: null,
      });
    }
  });

  it("a break needs no subject or teacher and sends nulls", () => {
    const parsed = timetableSchema(t).safeParse({
      ...lesson,
      subject_id: "",
      staff_id: "",
      room: "",
      is_break: "on",
      label: "Lunch",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const body = timetableBody(parsed.data);
      expect(body.is_break).toBe(true);
      expect(body.subject_id).toBeNull();
      expect(body.staff_id).toBeNull();
      expect(body.label).toBe("Lunch");
    }
  });

  it("refuses a lesson without subject/teacher, bad times and period 21", () => {
    const schema = timetableSchema(t);
    expect(schema.safeParse({ ...lesson, subject_id: "" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, staff_id: "" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, end_time: "08:40" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, end_time: "08:00" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, start_time: "25:00" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, period_no: "21" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, period_no: "0" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, weekday: "8" }).success).toBe(false);
    expect(schema.safeParse({ ...lesson, room: "x".repeat(51) }).success).toBe(false);
  });
});

describe("refusal wording", () => {
  it("names each clash the database can refuse", () => {
    expect(timetableErrorKey(409, "this section already has a period at that time")).toBe("tt.err.clashSection");
    expect(timetableErrorKey(409, "this teacher already has a period at that time")).toBe("tt.err.clashTeacher");
    expect(timetableErrorKey(409, "this section already has that period number that day")).toBe("tt.err.clashPeriod");
    expect(timetableErrorKey(409, "conflicts with existing timetable")).toBe("tt.err.clash");
  });

  it("maps validation, gone and off", () => {
    expect(timetableErrorKey(422, "subject is not taught in this class")).toBe("tt.err.subjectNotTaught");
    expect(timetableErrorKey(422, "teacher must belong to the section's branch")).toBe("tt.err.teacherBranch");
    expect(timetableErrorKey(422, "teacher must be active staff")).toBe("tt.err.teacherInactive");
    expect(timetableErrorKey(404, "timetable entry not found")).toBe("tt.err.gone");
    expect(timetableErrorKey(403, "denied")).toBe("tt.err.off");
    expect(timetableErrorKey(500, "")).toBe("sch.err.generic");
  });
});

describe("menu and office links", () => {
  it("manage goes to the office grid, view to my timetable, else nowhere", () => {
    expect(timetableHref(["timetable.view", "timetable.manage"])).toBe("/admin/timetable");
    expect(timetableHref(["timetable.view"])).toBe("/admin/my-timetable");
    expect(timetableHref([])).toBeNull();
  });

  it("officeTimetableHref keeps section and day", () => {
    expect(officeTimetableHref()).toBe("/admin/timetable");
    expect(officeTimetableHref(SECTION)).toBe(`/admin/timetable?section=${SECTION}`);
    expect(officeTimetableHref(SECTION, 3)).toBe(`/admin/timetable?section=${SECTION}&day=3`);
  });
});
