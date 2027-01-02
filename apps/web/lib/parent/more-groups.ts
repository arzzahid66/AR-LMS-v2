import type { ShellMenuItem } from "@/lib/nav";

/**
 * More page grouping, presentation only: the menu builder and flag gating
 * stay in parentMenu/parentMoreMenu, this only sorts the rows a parent
 * already has under plain headings, daily things first. A section added to
 * the menu later (or namaz) lands in "other" in menu order, so no row is
 * ever dropped or shown twice.
 */
export type ParentMoreGroupId = "daily" | "study" | "other";

const GROUP_HREFS: Record<Exclude<ParentMoreGroupId, "other">, readonly string[]> = {
  daily: [
    "/parent/attendance",
    "/parent/announcements",
    "/parent/timetable",
    "/parent/lessons",
    "/parent/live-classes",
  ],
  study: ["/parent/exams", "/parent/syllabus", "/parent/quizzes", "/parent/tutor", "/parent/certificates"],
};

export function parentMoreGroups(
  menu: readonly ShellMenuItem[],
): { id: ParentMoreGroupId; items: ShellMenuItem[] }[] {
  const taken = new Set<number>();
  const groups: { id: ParentMoreGroupId; items: ShellMenuItem[] }[] = [];
  for (const id of ["daily", "study"] as const) {
    const items: ShellMenuItem[] = [];
    for (const href of GROUP_HREFS[id]) {
      const index = menu.findIndex((item, i) => item.href === href && !taken.has(i));
      if (index >= 0) {
        taken.add(index);
        items.push(menu[index]);
      }
    }
    if (items.length > 0) groups.push({ id, items });
  }
  const other = menu.filter((_, i) => !taken.has(i));
  if (other.length > 0) groups.push({ id: "other", items: other });
  return groups;
}
