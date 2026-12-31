// Permission helpers for the school admin screens. Pure (no Next.js imports). The menus follow the
// signed-in user's permissions from GET /auth/me; the API stays the real check.
import type { MessageKey } from "@/messages/en";

export const can = (permissions: readonly string[], key: string) => permissions.includes(key);

export type SettingsItem = { section: string; perm: string; titleKey: MessageKey; descKey: MessageKey };

export const SETTINGS_ITEMS: readonly SettingsItem[] = [
  { section: "users", perm: "users.view", titleKey: "sch.users.title", descKey: "sch.users.desc" },
  { section: "roles", perm: "roles.view", titleKey: "sch.roles.title", descKey: "sch.roles.desc" },
  { section: "branches", perm: "branches.view", titleKey: "sch.branches.title", descKey: "sch.branches.desc" },
  { section: "sessions", perm: "sessions.view", titleKey: "sch.sessions.title", descKey: "sch.sessions.desc" },
];

/** Where "Attendance" leads: the office day view for `academics.manage`, else own classes. Null = no menu. */
export function attendanceHref(permissions: readonly string[]): string | null {
  if (!can(permissions, "attendance.view")) return null;
  return can(permissions, "academics.manage") ? "/admin/attendance" : "/teacher";
}

/** Branding colours need settings.manage (PATCH /api/v1/tenant/branding; the API is the real check). */
export function canManageBranding(permissions: readonly string[]): boolean {
  return permissions.includes("settings.manage");
}

/**
 * Own-account pages under /admin (my-profile, my-leave, my-payslips, …) are
 * not menu features: a login whose admin menu shrinks to Home alone still
 * owns its account page (login details + phone-alerts turn-on) and its own
 * records, each page keeping its own flag/permission guard and the API as
 * the real check. The admin layout's "nothing to open here" redirect must
 * not bounce these back to /home. Unknown/absent pathname = not exempt
 * (the old redirect stays, fail-closed).
 */
export function adminOwnPage(pathname: string | null | undefined): boolean {
  return typeof pathname === "string" && /^\/admin\/my-[a-z-]+(\/|$)/.test(pathname);
}

/** Settings areas this user may open (hidden when the `<area>.view` permission is missing). */
export function settingsItems(permissions: readonly string[]): SettingsItem[] {
  return SETTINGS_ITEMS.filter((item) => can(permissions, item.perm));
}

const AREA_LABELS: Record<string, MessageKey> = {
  users: "sch.area.users",
  roles: "sch.area.roles",
  branches: "sch.area.branches",
  sessions: "sch.area.sessions",
  settings: "sch.area.settings",
  students: "sch.area.students",
  academics: "sch.area.academics",
  staff: "sch.area.staff",
  attendance: "sch.area.attendance",
  fees: "sch.area.fees",
  announcements: "sch.area.announcements",
  diary: "sch.area.diary",
  timetable: "sch.area.timetable",
  exams: "sch.area.exams",
  payroll: "sch.area.payroll",
  idcards: "sch.area.idcards",
  certificates: "sch.area.certificates",
  syllabus: "sch.area.syllabus",
  chat: "sch.area.chat",
  namaz: "sch.area.namaz",
  questionbank: "sch.area.questionbank",
  lms: "sch.area.lms",
  onlineexams: "sch.area.onlineexams",
  aitutor: "sch.area.aitutor",
  website: "sch.area.website",
  shop: "sch.area.shop",
};

export type PermissionRow = { area: string; labelKey: MessageKey | null; view?: string; manage?: string };
export type ExtraPermission = { key: string; areaKey: MessageKey | null; area: string; actionKey: MessageKey | null; action: string };

const ACTION_LABELS: Record<string, MessageKey> = {
  "fees.reverse": "sch.perm.fees.reverse",
  "fees.waive": "sch.perm.fees.waive",
  "fees.approve": "sch.perm.fees.approve",
  "diary.write": "sch.perm.diary.write",
  "exams.marks": "sch.perm.exams.marks",
  "payroll.approve": "sch.perm.payroll.approve",
  "payroll.reverse": "sch.perm.payroll.reverse",
  "idcards.scan": "sch.perm.idcards.scan",
  "syllabus.write": "sch.perm.syllabus.write",
  "chat.moderate": "sch.perm.chat.moderate",
  "questionbank.approve": "sch.perm.questionbank.approve",
  "lms.write": "sch.perm.lms.write",
  "onlineexams.write": "sch.perm.onlineexams.write",
  "shop.reverse": "sch.perm.shop.reverse",
};

/** `users.view` + `users.manage` -> one row per area (catalog order). Every other key is in `extraPermissions`. */
export function groupPermissions(keys: readonly string[]): PermissionRow[] {
  const rows = new Map<string, PermissionRow>();
  for (const key of keys) {
    const [area, action] = key.split(".");
    if (!area || (action !== "view" && action !== "manage")) continue;
    const row = rows.get(area) ?? { area, labelKey: AREA_LABELS[area] ?? null };
    row[action] = key;
    rows.set(area, row);
  }
  return [...rows.values()];
}

/** Keys that are not view / manage, including ones this screen has never heard of: each gets its own box. */
export function extraPermissions(keys: readonly string[]): ExtraPermission[] {
  return keys
    .filter((key) => !/^[^.]+\.(view|manage)$/.test(key))
    .map((key) => {
      const [area = key, ...rest] = key.split(".");
      return { key, area, areaKey: AREA_LABELS[area] ?? null, action: rest.join(".") || key, actionKey: ACTION_LABELS[key] ?? null };
    });
}

/** The keys a saved permission form sends. Nothing is filtered by a list of known actions: the API
 *  refuses a key it does not have, which is better than silently taking it off the role. */
export function submittedPermissions(values: readonly unknown[]): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === "string" && v !== ""))];
}

/** Branches a picker may offer. `allowed` null = the user has all-branch scope. */
export function branchChoices<B extends { id: string }>(allowed: readonly string[] | null, branches: readonly B[]): B[] {
  return allowed === null ? [...branches] : branches.filter((b) => allowed.includes(b.id));
}

/** Role key for the API, from the name a person typed: "Front Desk" -> "front_desk". Null when no letters/digits. */
export function roleKeyFromName(name: string): string | null {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (slug === "") return null;
  const key = /^[a-z]/.test(slug) ? slug : `r_${slug}`;
  const cut = key.slice(0, 40).replace(/_+$/, "");
  return cut.length >= 2 ? cut : `${cut}_x`.slice(0, 40);
}
