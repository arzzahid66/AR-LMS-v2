import "server-only";
import type { Me } from "@/lib/auth/api";
import type { IdCard, ScanLogItem } from "@/lib/idcards/rules";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";

export type CardBranchChoice = { id: string; name: string };
export type CardClassChoice = {
  id: string;
  name: string;
  branchId: string;
  sections: { id: string; name: string }[];
};

export type CardPickers = {
  /** Branches this login may target in the office; derived from cards/scans
   *  when it may not list branches. */
  branches: CardBranchChoice[];
  /** Classes with sections, for bulk issue and the section filter. */
  classes: CardClassChoice[];
};

/** Branch choices from the branches list when allowed, else from rows the
 *  login already sees (cards / scan log carry branch id + name), else its one
 *  scoped branch unnamed. The API re-checks scope on every write/scan. */
export function deriveBranches(
  me: Me,
  listed: CardBranchChoice[],
  seen: readonly { branch_id: string; branch_name: string }[],
  yourBranchLabel: string,
): CardBranchChoice[] {
  if (listed.length > 0) return listed;
  const byId = new Map<string, string>();
  for (const row of seen) if (!byId.has(row.branch_id)) byId.set(row.branch_id, row.branch_name);
  if (byId.size > 0) {
    return [...byId.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const allowed = me.allowed_branch_ids;
  return allowed?.length === 1 ? [{ id: allowed[0], name: yourBranchLabel }] : [];
}

/**
 * Gate branch choices from the scan-scoped pickers endpoint: a scan-only
 * gate login (the default teacher) holds neither `branches.view` nor
 * `idcards.view`, so deriving branches from card/scan rows left an
 * all/multi-branch gate role with no picker (security F4).
 */
export async function loadGateBranches(): Promise<CardBranchChoice[]> {
  const result = await scall((c) => c.GET("/api/v1/idcards/pickers", { cache: "no-store", signal: signal() }));
  if (result.kind !== "ok") return [];
  return result.data.branches.map((b) => ({ id: b.id, name: b.name }));
}

/**
 * Office branch/class choices from the existing list APIs, each only when
 * the login holds that list's view permission (announcements/timetable
 * pattern), else from the cards/scans it can already see.
 */
export async function loadCardPickers(
  me: Me,
  seen: readonly (Pick<IdCard, "branch_id" | "branch_name"> | Pick<ScanLogItem, "branch_id" | "branch_name">)[],
  yourBranchLabel: string,
): Promise<CardPickers> {
  const get = { cache: "no-store" as const, signal: signal() };
  const [branches, classes] = await Promise.all([
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", get)) : null,
    can(me.permissions, "academics.view") ? scall((c) => c.GET("/api/v1/students/classes", get)) : null,
  ]);
  const allowed = me.allowed_branch_ids;
  const listed =
    branches?.kind === "ok"
      ? branchChoices(allowed, branches.data.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name }))
      : [];
  return {
    branches: deriveBranches(me, listed, seen, yourBranchLabel),
    classes:
      classes?.kind === "ok"
        ? classes.data
            .filter((c) => allowed === null || allowed.includes(c.branch_id))
            .map((c) => ({
              id: c.id,
              name: c.name,
              branchId: c.branch_id,
              sections: c.sections.map((s) => ({ id: s.id, name: s.name })),
            }))
        : [],
  };
}
