import "server-only";
import type { Me } from "@/lib/auth/api";
import { SYSTEM_ROLE_KEYS } from "@/lib/announcements/rules";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";

export type BranchChoice = { id: string; name: string };
export type ClassChoice = { id: string; name: string; branch_id: string; sections: { id: string; name: string }[] };
export type RoleChoice = { key: string; name: string | null }; // name null = label from the message file

export type Pickers = {
  /** Branches this login may target; empty when it may not list branches. */
  branches: BranchChoice[];
  /** Classes (with sections) in the login's branches; empty when it may not list them. */
  classes: ClassChoice[];
  /** Roles of the school; system roles only when the login may not list roles. */
  roles: RoleChoice[];
  /** True when the session shows an all-branches grant, so whole-school posting is offered.
   *  The API re-checks the manage grant itself and refuses cleanly if it is narrower. */
  schoolWide: boolean;
};

/**
 * The audience pickers' choices, from the existing list APIs, each only when the login
 * holds that list's view permission. A picker that cannot load stays empty and the form
 * disables that audience instead of offering a target the API would refuse.
 */
export async function loadPickers(me: Me): Promise<Pickers> {
  const get = { cache: "no-store" as const, signal: signal() };
  const [branches, classes, roles] = await Promise.all([
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", get)) : null,
    can(me.permissions, "academics.view") ? scall((c) => c.GET("/api/v1/students/classes", get)) : null,
    can(me.permissions, "roles.view") ? scall((c) => c.GET("/api/v1/roles", get)) : null,
  ]);
  const allowed = me.allowed_branch_ids;
  return {
    branches:
      branches?.kind === "ok"
        ? branchChoices(allowed, branches.data.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name }))
        : [],
    classes:
      classes?.kind === "ok"
        ? classes.data
            .filter((c) => allowed === null || allowed.includes(c.branch_id))
            .map((c) => ({ id: c.id, name: c.name, branch_id: c.branch_id, sections: c.sections.map((s) => ({ id: s.id, name: s.name })) }))
        : [],
    roles:
      roles?.kind === "ok"
        ? roles.data.map((r) => ({ key: r.key, name: r.is_system ? null : r.name }))
        : SYSTEM_ROLE_KEYS.map((key) => ({ key, name: null })),
    schoolWide: allowed === null,
  };
}

/** Role key -> display name, for audience chips of custom roles. */
export const roleNames = (pickers: Pickers) =>
  new Map(pickers.roles.flatMap((r) => (r.name ? [[r.key, r.name] as const] : [])));
