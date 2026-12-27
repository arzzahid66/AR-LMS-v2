import "server-only";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export type TimetableSectionChoice = {
  id: string;
  name: string;
  classId: string;
  className: string;
  branchId: string;
  /** Subjects taught in this section's class (the API refuses any other). */
  subjectIds: string[];
};
export type TimetableSubjectChoice = { id: string; name: string };
export type TimetableTeacherChoice = { id: string; name: string };

export type TimetablePickers = {
  /** Sections in this login's branches; empty when it may not list classes. */
  sections: TimetableSectionChoice[];
  /** Every subject of the school; empty when it may not list them. */
  subjects: TimetableSubjectChoice[];
};

/**
 * Section/subject choices from the existing academics lists, each only when
 * the login holds `academics.view` (diary pattern). A list that cannot load
 * stays empty and the screen says so instead of offering a target the API
 * would refuse.
 */
export async function loadTimetablePickers(me: Me): Promise<TimetablePickers> {
  if (!can(me.permissions, "academics.view")) return { sections: [], subjects: [] };
  const get = { cache: "no-store" as const, signal: signal() };
  const [classes, subjects] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", get)),
    scall((c) => c.GET("/api/v1/students/subjects", get)),
  ]);
  const allowed = me.allowed_branch_ids;
  const inScope = classes.kind === "ok" ? classes.data.filter((c) => allowed === null || allowed.includes(c.branch_id)) : [];
  return {
    sections: inScope.flatMap((c) =>
      c.sections.map((s) => ({
        id: s.id,
        name: s.name,
        classId: c.id,
        className: c.name,
        branchId: c.branch_id,
        subjectIds: c.subject_ids,
      })),
    ),
    subjects: subjects.kind === "ok" ? subjects.data.map((s) => ({ id: s.id, name: s.name })) : [],
  };
}

/**
 * Active teachers of one branch for the period form, only with `staff.view`
 * (the API refuses a teacher from another branch or inactive staff). Fetched
 * per branch so a big school never truncates one branch behind another's
 * 200 rows (academics pattern).
 */
export async function loadTimetableTeachers(me: Me, branchId: string): Promise<TimetableTeacherChoice[]> {
  if (!can(me.permissions, "staff.view")) return [];
  const result = await scall((c) =>
    c.GET("/api/v1/students/staff", {
      params: { query: { branch_id: branchId, status: "active", page_size: 200 } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  return result.kind === "ok"
    ? result.data.items.map((x) => ({ id: x.id, name: x.designation ? `${x.name} · ${x.designation}` : x.name }))
    : [];
}
