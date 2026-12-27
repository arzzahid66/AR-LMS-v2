import "server-only";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { loadTimetablePickers, type TimetablePickers } from "@/lib/timetable/pickers";

export type ExamSessionChoice = { id: string; name: string; isCurrent: boolean };

/**
 * Section/subject choices for the date sheet — the same academics lists the
 * timetable uses (branch-scoped, class subjects included), each only when
 * the login holds `academics.view`.
 */
export const loadExamPickers = (me: Me): Promise<TimetablePickers> => loadTimetablePickers(me);

/**
 * Academic sessions for the exam form, only with `sessions.view`. Current
 * session first so the form can pre-select it. Empty when it cannot load —
 * the screen says so instead of offering a target the API would refuse.
 */
export async function loadExamSessions(me: Me): Promise<ExamSessionChoice[]> {
  if (!can(me.permissions, "sessions.view")) return [];
  const result = await scall((c) => c.GET("/api/v1/academic-sessions", { cache: "no-store", signal: signal() }));
  if (result.kind !== "ok") return [];
  return result.data
    .map((s) => ({ id: s.id, name: s.name, isCurrent: s.is_current }))
    .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || a.name.localeCompare(b.name));
}
