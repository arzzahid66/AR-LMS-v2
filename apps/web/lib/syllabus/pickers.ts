import "server-only";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import type { SyllabusPickers } from "@/lib/syllabus/rules";

/**
 * Class/subject/section choices from the existing academics lists, each only
 * when the login holds `academics.view`, narrowed to its branches. A list that
 * cannot load stays empty and the screen says so instead of offering a target
 * the API would refuse.
 */
export async function loadSyllabusPickers(me: Me): Promise<SyllabusPickers> {
  if (!can(me.permissions, "academics.view")) return { classes: [], subjects: [] };
  const get = { cache: "no-store" as const, signal: signal() };
  const [classes, subjects] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", get)),
    scall((c) => c.GET("/api/v1/students/subjects", get)),
  ]);
  const allowed = me.allowed_branch_ids;
  const inScope =
    classes.kind === "ok" ? classes.data.filter((c) => allowed === null || allowed.includes(c.branch_id)) : [];
  return {
    classes: inScope.map((c) => ({
      id: c.id,
      name: c.name,
      subjectIds: c.subject_ids,
      sections: c.sections.map((s) => ({ id: s.id, name: s.name })),
    })),
    subjects: subjects.kind === "ok" ? subjects.data.map((s) => ({ id: s.id, name: s.name })) : [],
  };
}
