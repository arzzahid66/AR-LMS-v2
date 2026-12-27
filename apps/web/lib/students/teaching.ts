// Display helpers for subject-teacher assignments (M2, flag `teaching_assignments`).
// Pure and structural, so they are unit-tested without the generated client shapes.

export type AssignmentLike = {
  id: string;
  staff_id: string;
  staff_name: string;
  staff_designation: string | null;
  section_id: string;
  section_name: string;
  class_id: string;
  class_name: string;
  subject_id: string;
  subject_name: string;
};

export type SubjectRow = {
  subjectId: string;
  subjectName: string;
  assignment: AssignmentLike | null;
};

/** One row per subject the class teaches, in the class's subject order, with its
 *  assigned teacher (or null = "Not assigned", the office's to-do). Assignments for
 *  subjects no longer in the class are left out — the API blocks removing a subject
 *  that still has teachers, so this is only belt-and-braces. */
export function sectionSubjectRows(
  subjects: { id: string; name: string }[],
  assignments: AssignmentLike[],
): SubjectRow[] {
  const bySubject = new Map(assignments.map((a) => [a.subject_id, a]));
  return subjects.map((s) => ({ subjectId: s.id, subjectName: s.name, assignment: bySubject.get(s.id) ?? null }));
}

export function unassignedCount(rows: SubjectRow[]): number {
  return rows.filter((r) => r.assignment === null).length;
}

/** "Mathematics · Grade 5 - A" for a staff profile's Teaches list. */
export function teachesLabel(row: { subject_name: string; class_name: string; section_name: string }): string {
  return `${row.subject_name} · ${row.class_name} - ${row.section_name}`;
}

export type MyClassGroup = {
  key: string;
  className: string;
  sectionName: string;
  isClassTeacher: boolean;
  studentCount: number | null;
  subjects: string[];
};

type ClassTeacherLike = {
  section_id: string;
  class_name: string;
  section_name: string;
  student_count: number;
};

/** My classes, grouped per class-section: class-teacher sections first (badged,
 *  with student count), then subject-only sections; a section that is both appears
 *  once, badged, with its subjects. Subjects keep API order, de-duplicated. */
export function groupMyClasses(classTeacherOf: ClassTeacherLike[], teaching: AssignmentLike[]): MyClassGroup[] {
  const groups = new Map<string, MyClassGroup>();
  for (const row of classTeacherOf) {
    groups.set(row.section_id, {
      key: row.section_id,
      className: row.class_name,
      sectionName: row.section_name,
      isClassTeacher: true,
      studentCount: row.student_count,
      subjects: [],
    });
  }
  for (const row of teaching) {
    let group = groups.get(row.section_id);
    if (!group) {
      group = {
        key: row.section_id,
        className: row.class_name,
        sectionName: row.section_name,
        isClassTeacher: false,
        studentCount: null,
        subjects: [],
      };
      groups.set(row.section_id, group);
    }
    if (!group.subjects.includes(row.subject_name)) group.subjects.push(row.subject_name);
  }
  return [...groups.values()];
}

/** Picker options that always include the saved class teacher, even when they are
 *  missing from the picker list (inactive, another branch, past the staff page
 *  size) — otherwise the dropdown shows blank for a section that has a teacher. */
export function classTeacherOptions(
  teachers: { id: string; name: string }[],
  current: string | null,
  currentName?: string | null,
): { id: string; name: string }[] {
  if (!current || teachers.some((x) => x.id === current)) return teachers;
  return [{ id: current, name: currentName ?? current }, ...teachers];
}
