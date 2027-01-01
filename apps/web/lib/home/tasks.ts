// "What do you want to do?" for the teacher and parent homes — the same
// plain-verb task tiles the office dashboard got (owner 2027-01-01: Fatima
// admin difficult, everything easy to use/understand). Audit finding: a
// teacher's daily jobs after marking attendance (write the diary, answer
// parents, see the timetable) lived only in grouped menu sections, and a
// parent's message-the-teacher / pay-online / ask-for-leave doors were a
// menu item, a page deeper in Fees, and a small underlined link. Pure and
// structural: each boolean is computed by the page from the same flag +
// permission checks the target page/menu enforces, so a tile is only
// offered when its door actually opens for this login.

import type { MessageKey } from "@/messages/en";

export type HomeTaskKey = "writeDiary" | "teacherMessages" | "myTimetable" | "parentMessage" | "payFees" | "applyLeave";
export type HomeTask = { key: HomeTaskKey; href: string; labelKey: MessageKey };

export type TeacherTaskAccess = {
  /** Diary flag/module on + diary.view or diary write: /teacher/diary opens. */
  diary: boolean;
  /** Chat flag/module on + chat.view: /teacher/chat opens (menu guard). */
  messages: boolean;
  /** Timetable flag/module on + timetable.view: /teacher/timetable opens. */
  timetable: boolean;
};

/** Daily order after today's sections (marking attendance itself): diary, parents, timetable. */
export function teacherTasks(access: TeacherTaskAccess): HomeTask[] {
  const tasks: HomeTask[] = [];
  if (access.diary) tasks.push({ key: "writeDiary", href: "/teacher/diary", labelKey: "dash.tasks.writeDiary" });
  if (access.messages) tasks.push({ key: "teacherMessages", href: "/teacher/chat", labelKey: "home.tasks.teacherMessages" });
  if (access.timetable) tasks.push({ key: "myTimetable", href: "/teacher/timetable", labelKey: "home.tasks.myTimetable" });
  return tasks;
}

export type ParentTaskAccess = {
  /** Parent chat on (chat flag/module + parent_portal): /parent/chat opens. */
  messageTeacher: boolean;
  /** Online fees flag/module on: /parent/fees/online opens for this child. */
  payFees: boolean;
  /** Leave on + attendance module + child attending: the leave form opens. */
  applyLeave: boolean;
};

/** Actions only — today's status, fees due, notices and diary already show as cards on the home. */
export function parentTasks(access: ParentTaskAccess, childId: string): HomeTask[] {
  const tasks: HomeTask[] = [];
  if (access.messageTeacher) tasks.push({ key: "parentMessage", href: `/parent/chat?child=${childId}`, labelKey: "home.tasks.parentMessage" });
  if (access.payFees) tasks.push({ key: "payFees", href: `/parent/fees/online?child=${childId}`, labelKey: "of.parentTitle" });
  if (access.applyLeave) tasks.push({ key: "applyLeave", href: `/parent/attendance/leave?child=${childId}`, labelKey: "lv.open" });
  return tasks;
}
