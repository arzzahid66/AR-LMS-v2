// "What do you want to do?" — the office's daily jobs as plain-word actions at
// the top of the dashboard (owner feedback 2027-01-01: "Fatima admin
// difficult"). Pure and structural: the page computes each boolean from the
// same permission + flag checks the target page enforces, so an action is
// only offered when its door actually opens for this login. Order is daily
// frequency for a school office, not module order.

export type DashboardTaskKey = "attendance" | "collectFees" | "addStudent" | "sendNotice" | "writeDiary" | "leave";
export type DashboardTask = { key: DashboardTaskKey; href: string };

export type DashboardTaskAccess = {
  /** Office attendance day view opens (/admin/attendance). */
  attendance: boolean;
  /** fees.manage: the collect page opens. */
  collectFees: boolean;
  /** students.manage: the add-student form opens. */
  addStudent: boolean;
  /** Announcements flag/module on + announcements.manage: the new-notice form opens. */
  sendNotice: boolean;
  /** Diary flag/module on + a diary door for this login (office list or own diary). */
  diaryHref: string | null;
  /** Leave flag/module on + attendance.view: the leave-requests page opens. */
  leave: boolean;
};

export function dashboardTasks(access: DashboardTaskAccess): DashboardTask[] {
  const tasks: DashboardTask[] = [];
  if (access.attendance) tasks.push({ key: "attendance", href: "/admin/attendance" });
  if (access.collectFees) tasks.push({ key: "collectFees", href: "/admin/fees/collect" });
  if (access.addStudent) tasks.push({ key: "addStudent", href: "/admin/students/new" });
  if (access.sendNotice) tasks.push({ key: "sendNotice", href: "/admin/announcements/new" });
  if (access.diaryHref) tasks.push({ key: "writeDiary", href: access.diaryHref });
  if (access.leave) tasks.push({ key: "leave", href: "/admin/attendance/leave" });
  return tasks;
}
