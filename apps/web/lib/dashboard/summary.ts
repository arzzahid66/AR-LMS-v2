// Display helpers for the admin dashboard (M5, flag `admin_dashboard`).
// Pure and structural, so they are unit-tested without the generated client shapes.
// A block is null unless its module is on and the caller may view it; the page
// renders only what is non-null and never a placeholder for a hidden block.

export type DashboardPeople = { students_active: number | null; staff_active: number | null };

export type DashboardAttendance = {
  date: string;
  enrolled: number;
  present: number;
  absent: number;
  late: number;
  leave: number;
  half_day: number;
  unmarked: number;
  sections_total: number;
  sections_marked: number;
  sections_unmarked: number;
};

export type DashboardFees = {
  period: string;
  billed_minor: number;
  collected_minor: number;
  collected_today_minor: number;
  outstanding_minor: number;
  overdue_minor: number;
  defaulters_count: number;
};

export type DashboardSummary = {
  today: string;
  current_session: { id: string; name: string; starts_on: string; ends_on: string } | null;
  people: DashboardPeople | null;
  attendance_today: DashboardAttendance | null;
  fees: DashboardFees | null;
};

/** The API answers 403 unless the caller holds at least one of these (any branch);
 *  the menu/home link follows the same rule so nobody is led to a dead end. */
export const DASHBOARD_VIEW_PERMISSIONS = ["students.view", "staff.view", "attendance.view", "fees.view"] as const;

export function canSeeDashboard(permissions: readonly string[]): boolean {
  return DASHBOARD_VIEW_PERMISSIONS.some((key) => permissions.includes(key));
}

/** Whole percent of `whole`, or null when there is no denominator (an empty school
 *  shows zeros, not an error and not a made-up 0%). */
export function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 100);
}

export type AttendanceSegmentKey = "present" | "late" | "half_day" | "leave" | "absent" | "unmarked";
export type AttendanceSegment = { key: AttendanceSegmentKey; count: number; share: number };

/** Proportion-bar segments in reading order. Shares are of enrolled (the denominator
 *  for every attendance figure); unmarked is its own segment, never folded into absent. */
export function attendanceSegments(attendance: DashboardAttendance): AttendanceSegment[] {
  const counts: [AttendanceSegmentKey, number][] = [
    ["present", attendance.present],
    ["late", attendance.late],
    ["half_day", attendance.half_day],
    ["leave", attendance.leave],
    ["absent", attendance.absent],
    ["unmarked", attendance.unmarked],
  ];
  return counts.map(([key, count]) => ({
    key,
    count,
    share: attendance.enrolled > 0 ? count / attendance.enrolled : 0,
  }));
}

/** Collected-against-this-month as a 0..1 share of billed, for the progress bar.
 *  Null when nothing was billed; clamped so the bar can never overflow. */
export function collectionShare(fees: DashboardFees): number | null {
  if (fees.billed_minor <= 0) return null;
  return Math.min(1, Math.max(0, fees.collected_minor / fees.billed_minor));
}

/** True when at least one block (or people field) will render. All-null is the
 *  empty state: the login may open the page but no module/permission shows a block. */
export function hasVisibleBlock(summary: DashboardSummary): boolean {
  return (
    summary.attendance_today !== null ||
    summary.fees !== null ||
    (summary.people !== null && (summary.people.students_active !== null || summary.people.staff_active !== null))
  );
}

export type SetupStepKey = "class" | "section" | "subject" | "teacher" | "student";
export type SetupStep = { key: SetupStepKey; done: boolean; href: string };

/** Counts behind the "Getting started" checklist. Null = not known for this login
 *  (module/permission hides it), so that step is left out rather than guessed. */
export type SetupCounts = {
  classes: number | null;
  sections: number | null;
  subjects: number | null;
  teachers: number | null;
  students: number | null;
};

const SETUP_HREF: Record<SetupStepKey, string> = {
  class: "/admin/academics",
  section: "/admin/academics",
  subject: "/admin/academics",
  teacher: "/admin/staff",
  student: "/admin/students",
};

/** Checklist steps in setup order, or [] when setup is complete (or nothing is
 *  known) so a set-up school's dashboard stays exactly as it was. */
export function setupSteps(counts: SetupCounts): SetupStep[] {
  const known: [SetupStepKey, number | null][] = [
    ["class", counts.classes],
    ["section", counts.sections],
    ["subject", counts.subjects],
    ["teacher", counts.teachers],
    ["student", counts.students],
  ];
  const steps = known
    .filter((entry): entry is [SetupStepKey, number] => entry[1] !== null)
    .map(([key, count]) => ({ key, done: count > 0, href: SETUP_HREF[key] }));
  return steps.some((step) => !step.done) ? steps : [];
}
