import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  canEditLiveClass,
  canSeeLiveAttendance,
  countdownText,
  liveClassCreateBody,
  liveClassErrorKey,
  liveClassSchema,
  liveClassSeriesBody,
  parseStudentIds,
  liveClassesHref,
  liveStatusParam,
  pktIso,
  pktLocalValue,
  showLiveReminder,
} from "@/lib/lms/live-rules";

const t = getT("en");
const SECTION = "0190f2c0-0000-7000-8000-000000000001";
const SUBJECT = "0190f2c0-0000-7000-8000-000000000002";

describe("live class menu + edit rights", () => {
  it("menu needs an lms right", () => {
    expect(liveClassesHref(["lms.view"])).toBe("/admin/live-classes");
    expect(liveClassesHref(["lms.write"])).toBe("/admin/live-classes");
    expect(liveClassesHref(["fees.view"])).toBeNull();
  });

  it("office edits anyone's, teacher only own (link present), locked states nobody", () => {
    const own = { status: "scheduled" as const, meeting_url: "https://meet.google.com/abc" };
    const others = { status: "scheduled" as const, meeting_url: null };
    expect(canEditLiveClass(["lms.manage"], others)).toBe(true);
    expect(canEditLiveClass(["lms.write"], own)).toBe(true);
    expect(canEditLiveClass(["lms.write"], others)).toBe(false);
    expect(canEditLiveClass(["lms.view"], own)).toBe(false);
    expect(canEditLiveClass(["lms.manage"], { ...own, status: "cancelled" as const })).toBe(false);
    expect(canEditLiveClass(["lms.manage"], { ...own, status: "completed" as const })).toBe(false);
  });

  it("attendance names: office + host only, still open after the class", () => {
    const own = { meeting_url: "https://meet.google.com/abc" };
    const others = { meeting_url: null };
    expect(canSeeLiveAttendance(["lms.manage"], others)).toBe(true);
    expect(canSeeLiveAttendance(["lms.write"], own)).toBe(true);
    expect(canSeeLiveAttendance(["lms.write"], others)).toBe(false);
    expect(canSeeLiveAttendance(["lms.view"], own)).toBe(false);
    expect(canSeeLiveAttendance([], own)).toBe(false);
  });

  it("reminder chip only while a scheduled class reminder is ahead", () => {
    const at = "2026-12-30T09:45:00+05:00"; // class starts 10:00, join opens 09:45
    const before = new Date("2026-12-30T09:30:00+05:00").getTime();
    const insideWindow = new Date("2026-12-30T09:50:00+05:00").getTime();
    expect(showLiveReminder({ status: "scheduled", reminder_at: at }, before)).toBe(true);
    // Inside the join window the reminder is already due: no chip/hint.
    expect(showLiveReminder({ status: "scheduled", reminder_at: at }, insideWindow)).toBe(false);
    expect(showLiveReminder({ status: "scheduled", reminder_at: null }, before)).toBe(false);
    expect(showLiveReminder({ status: "live", reminder_at: at }, before)).toBe(false);
    expect(showLiveReminder({ status: "completed", reminder_at: at }, before)).toBe(false);
    expect(showLiveReminder({ status: "cancelled", reminder_at: null }, before)).toBe(false);
  });

  it("status filter only accepts known statuses", () => {
    expect(liveStatusParam("live")).toBe("live");
    expect(liveStatusParam("nope")).toBeUndefined();
    expect(liveStatusParam(undefined)).toBeUndefined();
  });
});

describe("countdown + Pakistan time conversion", () => {
  it("counts down in d/h/m", () => {
    const start = "2026-12-30T10:00:00+05:00";
    const at = (iso: string) => new Date(iso).getTime();
    expect(countdownText(start, at("2026-12-28T07:00:00+05:00"))).toBe("2d 3h");
    expect(countdownText(start, at("2026-12-30T07:55:00+05:00"))).toBe("2h 5m");
    expect(countdownText(start, at("2026-12-30T09:55:00+05:00"))).toBe("5m");
    expect(countdownText(start, at("2026-12-30T09:59:30+05:00"))).toBe("1m");
  });

  it("datetime-local is Pakistan wall time both ways", () => {
    expect(pktIso("2026-12-30T10:00")).toBe("2026-12-30T05:00:00.000Z");
    expect(pktLocalValue("2026-12-30T05:00:00.000Z")).toBe("2026-12-30T10:00");
    expect(pktIso("30/12/2026 10:00")).toBeNull();
    expect(pktIso("")).toBeNull();
  });
});

describe("live class form schema", () => {
  const good = {
    session_id: "",
    section_id: SECTION,
    subject_id: SUBJECT,
    teacher_id: "",
    title: "Fractions live",
    meeting_url: "https://meet.google.com/abc-defg-hij",
    starts_at: "2026-12-30T10:00",
    ends_at: "2026-12-30T10:45",
    notes: "",
  };

  it("accepts a good class and builds the API body", () => {
    const parsed = liveClassSchema(t).safeParse(good);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const body = liveClassCreateBody(parsed.data);
      expect(body.starts_at).toBe("2026-12-30T05:00:00.000Z");
      expect(body.teacher_id).toBeNull();
      expect(body.notes).toBeNull();
    }
  });

  it("refuses bad links, reversed windows and missing targets", () => {
    const schema = liveClassSchema(t);
    expect(schema.safeParse({ ...good, meeting_url: "javascript:alert(1)" }).success).toBe(false);
    expect(schema.safeParse({ ...good, meeting_url: "http://meet.google.com/abc" }).success).toBe(false);
    expect(schema.safeParse({ ...good, ends_at: "2026-12-30T09:00" }).success).toBe(false);
    expect(schema.safeParse({ ...good, section_id: "" }).success).toBe(false);
    expect(schema.safeParse({ ...good, title: " " }).success).toBe(false);
    // Editing does not need the target again.
    expect(schema.safeParse({ ...good, session_id: SECTION, section_id: "", subject_id: "" }).success).toBe(true);
  });

  it("selected students need at least one picked student", () => {
    const schema = liveClassSchema(t);
    expect(schema.safeParse({ ...good, audience: "selected", student_ids: "" }).success).toBe(false);
    const parsed = schema.safeParse({
      ...good,
      audience: "selected",
      student_ids: `${SECTION},${SECTION},junk`,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const body = liveClassCreateBody(parsed.data);
      expect(body.audience).toBe("selected");
      expect(body.student_ids).toEqual([SECTION]);
    }
    expect(parseStudentIds("")).toEqual([]);
  });

  it("weekly series needs 2-52 occurrences and builds the series body", () => {
    const schema = liveClassSchema(t);
    expect(schema.safeParse({ ...good, repeat: "weekly", occurrences: "1" }).success).toBe(false);
    expect(schema.safeParse({ ...good, repeat: "weekly", occurrences: "53" }).success).toBe(false);
    expect(schema.safeParse({ ...good, repeat: "weekly", occurrences: "x" }).success).toBe(false);
    const parsed = schema.safeParse({ ...good, repeat: "weekly", occurrences: "12" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(liveClassSeriesBody(parsed.data).occurrences).toBe(12);
    // One-off ignores the occurrences box.
    expect(schema.safeParse({ ...good, repeat: "once", occurrences: "1" }).success).toBe(true);
  });

  it("maps refusals to plain words", () => {
    expect(liveClassErrorKey(409, "teacher already has a live class at that time")).toBe("live.err.overlap");
    expect(liveClassErrorKey(422, "start time is in the past")).toBe("live.err.past");
    expect(liveClassErrorKey(404, "live class not found")).toBe("live.err.notFound");
    expect(liveClassErrorKey(403, "feature not enabled")).toBe("live.err.noAccess");
  });
});
