import "server-only";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export type DiarySectionChoice = { id: string; name: string; classId: string; className: string };
export type DiarySubjectChoice = { id: string; name: string };

export type DiaryPickers = {
  /** Sections in this login's branches; empty when it may not list classes. */
  sections: DiarySectionChoice[];
  /** Every subject of the school; empty when it may not list them. */
  subjects: DiarySubjectChoice[];
  /** Class -> subject ids (a class teacher may write any of them); empty without access. */
  classes: { id: string; subject_ids: string[] }[];
};

/**
 * Section/subject choices from the existing academics lists, each only when the
 * login holds `academics.view`. A list that cannot load stays empty and the
 * screens say so instead of offering a target the API would refuse.
 */
export async function loadDiaryPickers(me: Me): Promise<DiaryPickers> {
  if (!can(me.permissions, "academics.view")) return { sections: [], subjects: [], classes: [] };
  const get = { cache: "no-store" as const, signal: signal() };
  const [classes, subjects] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", get)),
    scall((c) => c.GET("/api/v1/students/subjects", get)),
  ]);
  const allowed = me.allowed_branch_ids;
  const inScope = classes.kind === "ok" ? classes.data.filter((c) => allowed === null || allowed.includes(c.branch_id)) : [];
  return {
    sections: inScope.flatMap((c) => c.sections.map((s) => ({ id: s.id, name: s.name, classId: c.id, className: c.name }))),
    subjects: subjects.kind === "ok" ? subjects.data.map((s) => ({ id: s.id, name: s.name })) : [],
    classes: inScope.map((c) => ({ id: c.id, subject_ids: c.subject_ids })),
  };
}
