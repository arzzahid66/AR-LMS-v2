import { describe, expect, it } from "vitest";
import {
  canManageNamaz,
  canViewNamaz,
  doneCount,
  isEditableDay,
  isFutureDay,
  isPrayer,
  isStatus,
  mondayIndex,
  namazErrorKey,
  namazHref,
  parsePeriod,
  parseSelectedDate,
  shiftPeriod,
  statusOf,
  streakKey,
  type NamazDay,
} from "./rules";

const day = (entries: NamazDay["entries"]): NamazDay => ({ date: "2026-12-28", entries });

describe("namaz edit window", () => {
  const today = "2026-12-28";
  it("today and the past 7 days are editable, older and future are not", () => {
    expect(isEditableDay(today, today)).toBe(true);
    expect(isEditableDay("2026-12-21", today)).toBe(true); // exactly 7 days back
    expect(isEditableDay("2026-12-20", today)).toBe(false); // 8 days back: view-only
    expect(isEditableDay("2026-12-29", today)).toBe(false);
    expect(isFutureDay("2026-12-29", today)).toBe(true);
    expect(isFutureDay(today, today)).toBe(false);
  });
});

describe("namaz date/period params", () => {
  const today = "2026-12-28";
  it("period defaults to week", () => {
    expect(parsePeriod("month")).toBe("month");
    expect(parsePeriod("week")).toBe("week");
    expect(parsePeriod("year")).toBe("week");
    expect(parsePeriod(undefined)).toBe("week");
  });
  it("selected date must be real and not in the future", () => {
    expect(parseSelectedDate("2026-12-25", today)).toBe("2026-12-25");
    expect(parseSelectedDate("2026-12-29", today)).toBe(today);
    expect(parseSelectedDate("2026-02-30", today)).toBe(today);
    expect(parseSelectedDate("junk", today)).toBe(today);
    expect(parseSelectedDate(undefined, today)).toBe(today);
  });
  it("period navigation moves a week or a calendar month", () => {
    expect(shiftPeriod("2026-12-28", "week", -1)).toBe("2026-12-21");
    expect(shiftPeriod("2026-12-28", "week", 1)).toBe("2027-01-04");
    expect(shiftPeriod("2026-12-28", "month", -1)).toBe("2026-11-01");
    expect(shiftPeriod("2026-12-31", "month", 1)).toBe("2027-01-01");
    expect(shiftPeriod("2027-01-15", "month", -1)).toBe("2026-12-01");
  });
  it("week starts on Monday", () => {
    expect(mondayIndex("2026-12-28")).toBe(0); // Monday
    expect(mondayIndex("2027-01-03")).toBe(6); // Sunday
  });
});

describe("namaz day entries", () => {
  it("statusOf finds the marked prayer and nothing else", () => {
    const d = day([
      { prayer: "fajr", status: "prayed" },
      { prayer: "isha", status: "qaza" },
    ]);
    expect(statusOf(d, "fajr")).toBe("prayed");
    expect(statusOf(d, "isha")).toBe("qaza");
    expect(statusOf(d, "zuhr")).toBeNull();
    expect(statusOf(undefined, "fajr")).toBeNull();
  });
  it("grid dots count prayed + qaza only, never missed", () => {
    const d = day([
      { prayer: "fajr", status: "prayed" },
      { prayer: "zuhr", status: "missed" },
      { prayer: "asr", status: "qaza" },
    ]);
    expect(doneCount(d)).toBe(2);
    expect(doneCount(day([]))).toBe(0);
    expect(doneCount(undefined)).toBe(0);
  });
  it("only the five prayers and three statuses are accepted", () => {
    expect(isPrayer("maghrib")).toBe(true);
    expect(isPrayer("tahajjud")).toBe(false);
    expect(isStatus("qaza")).toBe(true);
    expect(isStatus("late")).toBe(false);
  });
});

describe("namaz gentle summary wording", () => {
  it("every streak gets encouraging copy, never a scolding", () => {
    expect(streakKey(0)).toBe("namaz.summary.streakFresh");
    expect(streakKey(1)).toBe("namaz.summary.streakStart");
    expect(streakKey(2)).toBe("namaz.summary.streakKeep");
    expect(streakKey(30)).toBe("namaz.summary.streakKeep");
  });
});

describe("namaz permissions and nav", () => {
  it("teacher view and office manage both open the admin screen; others get no menu", () => {
    expect(canViewNamaz(["namaz.view"])).toBe(true);
    expect(canManageNamaz(["namaz.view"])).toBe(false);
    expect(canManageNamaz(["namaz.manage"])).toBe(true);
    expect(namazHref(["namaz.view"])).toBe("/admin/namaz");
    expect(namazHref(["namaz.manage"])).toBe("/admin/namaz");
    expect(namazHref(["fees.view", "fees.manage"])).toBeNull(); // accountant
    expect(namazHref([])).toBeNull();
  });
  it("refusals map to plain messages", () => {
    expect(namazErrorKey(429)).toBe("namaz.err.tooMany");
    expect(namazErrorKey(422)).toBe("namaz.err.window");
    expect(namazErrorKey(404)).toBe("namaz.err.gone");
    expect(namazErrorKey(403)).toBe("namaz.err.noAccess");
    expect(namazErrorKey(400)).toBe("namaz.err.generic");
  });
});
