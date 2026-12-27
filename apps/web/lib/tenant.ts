import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { createApiClient } from "@fss/api-client";
import { currentClientIp } from "@/lib/client-ip-server";
import { schoolHeadersFor } from "@/lib/internal-tenant";
import { fromMock, fromPublicTenant, type ShellTenant } from "@/lib/tenant-map";
import { mockTenants, type ModuleKey, type TenantContext } from "@/mocks/tenants";

// Where the school shell (name, logo, colours, modules, flags) comes from:
// - API mode (`API_URL` set): `GET /api/v1/tenant` from the Next.js server (never from the browser).
// - Mock mode (no `API_URL`): mocks/tenants.ts, as in the Phase 0A prototype (e2e runs this way).
// The prototype picks the school with `?school=<slug>` (saved in this cookie by proxy.ts).
export const SCHOOL_COOKIE = "fss_school";

export type { ShellTenant } from "@/lib/tenant-map";
export type TenantResult =
  | { kind: "ok"; school: ShellTenant }
  | { kind: "not_found" }
  | { kind: "suspended" }
  | { kind: "unavailable" };

export function findTenant(slug: string | undefined): TenantContext | undefined {
  return mockTenants.find((t) => t.tenant.slug === slug);
}

export const isApiMode = () => Boolean(process.env.API_URL);


/**
 * Headers that pick the school on a server-side API call, or null when there is no school to ask for.
 * Shared by the tenant lookup and the auth calls (lib/auth/api.ts).
 */
export function schoolHeaders(slug: string | undefined, clientIp?: string): Record<string, string> | null {
  return schoolHeadersFor(slug, process.env, clientIp);
}

/** The school slug for this request (prototype picker cookie; first demo school by default, dev only). */
export function schoolSlug(cookieValue: string | undefined): string {
  return cookieValue ?? mockTenants[0].tenant.slug;
}

/**
 * The school for one slug. API mode: calls the API (errors become a result, never another school).
 * Dev only (`FSS_DEV_TENANT_HEADER=1` and `FSS_ENV=local`): sends `X-Tenant: <slug>` to `API_URL` (e.g. http://127.0.0.1:8000),
 * because Node cannot resolve `<slug>.localhost`.
 */
export async function resolveTenant(slug: string | undefined): Promise<TenantResult> {
  const apiUrl = process.env.API_URL;
  if (!apiUrl) {
    const ctx = findTenant(slug);
    return ctx ? { kind: "ok", school: fromMock(ctx) } : { kind: "not_found" };
  }

  const headers = schoolHeaders(slug, await currentClientIp());
  if (!headers) return { kind: "not_found" };
  // Outside dev, schoolHeaders forwards the school host with the shared secret
  // (lib/internal-tenant.ts); without that secret the API uses the Host header.
  try {
    const client = createApiClient(apiUrl, headers);
    const { data, response } = await client.GET("/api/v1/tenant", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (data) return { kind: "ok", school: fromPublicTenant(slug ?? "", data) };
    if (response.status === 404) return { kind: "not_found" };
    if (response.status === 403) return { kind: "suspended" };
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" }; // API down, timeout or bad response
  }
}

/** The current request's school (deduplicated per request). */
export const getTenantResult = cache(async (): Promise<TenantResult> => {
  // No school chosen yet: the first demo school, in both modes (prototype default, dev only).
  return resolveTenant(schoolSlug((await cookies()).get(SCHOOL_COOKIE)?.value));
});

export class TenantUnavailableError extends Error {
  constructor(readonly kind: Exclude<TenantResult["kind"], "ok">) {
    super(`school ${kind}`);
  }
}

/**
 * The current school. When it can't be loaded, the root layout shows the not-found / suspended /
 * unavailable page instead of its children; pages may still start rendering in parallel, so they stop here.
 */
export async function getCurrentTenant(): Promise<ShellTenant> {
  const result = await getTenantResult();
  if (result.kind === "not_found") notFound(); // no error log; the visible page is still the layout's status page
  if (result.kind !== "ok") throw new TenantUnavailableError(result.kind);
  return result.school;
}

export function enabledModules(ctx: ShellTenant): ModuleKey[] {
  return ctx.modules.filter((m) => m.enabled).map((m) => m.module_key);
}
