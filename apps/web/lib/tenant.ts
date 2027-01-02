import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { createApiClient } from "@fss/api-client";
import { currentClientIp } from "@/lib/client-ip-server";
import { normalizeRequestHost, schoolHeadersFor, schoolHeadersForSelection, tenantSelectionFor, type TenantSelection } from "@/lib/internal-tenant";
import { shouldRetryTenantStatus, TenantShellCache, TENANT_LOOKUP_TIMEOUTS_MS } from "@/lib/tenant-lookup";
import { fromMock, fromPublicTenant, type ShellTenant } from "@/lib/tenant-map";
import { mockTenants, type ModuleKey, type TenantContext } from "@/mocks/tenants";

// Where the school shell (name, logo, colours, modules, flags) comes from:
// - API mode (`API_URL` set): `GET /api/v1/tenant` from the Next.js server (never from the browser).
// - Mock mode (no `API_URL`): mocks/tenants.ts, as in the Phase 0A prototype (e2e runs this way).
// The prototype picks the school with `?school=<slug>` (saved in this cookie by proxy.ts).
// API mode on a school domain (platform subdomain or verified custom domain)
// picks by the exact visited host instead (lib/internal-tenant.ts); shared
// hosts keep the ?school= cookie behaviour.
export const SCHOOL_COOKIE = "fss_school";

export type { ShellTenant } from "@/lib/tenant-map";
export type TenantResult =
  | { kind: "ok"; school: ShellTenant }
  // Bare link on a shared host, no school chosen yet: the code-entry screen,
  // never a guess at some other school (and no API call is made for it).
  | { kind: "no_school" }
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
export function schoolHeaders(
  slugOrSelection: string | TenantSelection | undefined,
  clientIp?: string,
): Record<string, string> | null {
  if (slugOrSelection && typeof slugOrSelection === "object") {
    return schoolHeadersForSelection(slugOrSelection, process.env, clientIp);
  }
  return schoolHeadersFor(slugOrSelection, process.env, clientIp);
}

export type { TenantSelection };

/**
 * Which school this request is for. API mode on a school domain: the exact
 * host. Shared host / mock mode: the ?school= slug cookie. Never the
 * platform host (proxy.ts isolates it; tenantSelectionFor also excludes it).
 */
export async function currentTenantSelection(): Promise<TenantSelection> {
  const cookie = (await cookies()).get(SCHOOL_COOKIE)?.value;
  // API mode with no school cookie is the bare link: no school chosen yet (""
  // slug -> the code-entry screen). Mock mode keeps the prototype default.
  const slug = isApiMode() ? (cookie ?? "") : schoolSlug(cookie);
  if (!isApiMode()) return { kind: "slug", slug };
  let host: string | null = null;
  try {
    host = (await headers()).get("host");
  } catch {
    host = null; // outside a request scope: cookie behaviour
  }
  return tenantSelectionFor(host, slug, process.env);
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
  // Manifest/icon routes carry the school in the path: a slug on shared
  // hosts, the exact hostname on a school domain (it contains a dot).
  if (slug && slug.includes(".")) return resolveTenantForSelection({ kind: "host", host: slug });
  return resolveTenantForSelection({ kind: "slug", slug: slug ?? "" });
}

/** The school for one selection (slug cookie or exact visited host). */
export async function resolveTenantForSelection(selection: TenantSelection): Promise<TenantResult> {
  if (selection.kind === "slug" && !selection.slug) return { kind: "no_school" };
  const slug = selection.kind === "slug" ? selection.slug : selection.host;
  const apiUrl = process.env.API_URL;
  if (!apiUrl) {
    const ctx = selection.kind === "slug" ? findTenant(selection.slug) : undefined;
    return ctx ? { kind: "ok", school: fromMock(ctx) } : { kind: "not_found" };
  }

  const headers = schoolHeaders(selection, await currentClientIp());
  if (!headers) return { kind: "not_found" };
  // Outside dev, schoolHeaders forwards the school host with the shared secret
  // (lib/internal-tenant.ts); without that secret the API uses the Host header.
  // The API is serverless and the database autosuspends: entering a school
  // code is exactly the first (coldest) call a phone makes, and a valid code
  // (FSS01, 2027-01-02) still showed "We can't reach the school's server"
  // after a single short retry while the same lookup succeeded warm.
  // So: several attempts with growing timeouts on transient failures only
  // (a real 404/403 is authoritative, never retried, and clears the cache),
  // then the last-known-good shell for this selection if one is fresh
  // enough (lib/tenant-lookup.ts). Failure logging carries only the attempt
  // and status/error name — never headers, secrets or the school code.
  const cacheKey = `${selection.kind}:${selection.kind === "host" ? normalizeRequestHost(slug) : slug.toLowerCase()}`;
  for (let attempt = 0; attempt < TENANT_LOOKUP_TIMEOUTS_MS.length; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    try {
      const client = createApiClient(apiUrl, headers);
      const { data, response } = await client.GET("/api/v1/tenant", {
        cache: "no-store",
        signal: AbortSignal.timeout(TENANT_LOOKUP_TIMEOUTS_MS[attempt]),
      });
      // On a school domain the shell identity key is the host (the API does
      // not disclose the slug pre-login); manifest/logo routes accept it back.
      if (data) {
        const school = fromPublicTenant(slug, data);
        shellCache.set(cacheKey, school);
        return { kind: "ok", school };
      }
      if (response.status === 404) {
        shellCache.clear(cacheKey);
        return { kind: "not_found" };
      }
      if (response.status === 403) {
        shellCache.clear(cacheKey);
        return { kind: "suspended" };
      }
      console.error(`tenant lookup failed attempt=${attempt + 1} status=${response.status}`);
      // A non-transient answer (bad config/secret, malformed request) must
      // surface as unavailable, never be masked by a stale shell.
      if (!shouldRetryTenantStatus(response.status)) return { kind: "unavailable" };
    } catch (error) {
      console.error(
        `tenant lookup failed attempt=${attempt + 1} error=${error instanceof Error ? error.name : "unknown"}`,
      );
      // timeout / network: fall through to the next, longer attempt
    }
  }
  const stale = shellCache.getStale(cacheKey);
  if (stale) return { kind: "ok", school: stale };
  return { kind: "unavailable" }; // API down after every attempt, nothing cached
}

// Per-instance last-known-good shells (see lib/tenant-lookup.ts). Module
// scope survives across requests on a warm serverless instance.
const shellCache = new TenantShellCache<ShellTenant>();

/** The current request's school (deduplicated per request). */
export const getTenantResult = cache(async (): Promise<TenantResult> => {
  // No school chosen yet (bare link, API mode): "no_school", the code-entry screen.
  return resolveTenantForSelection(await currentTenantSelection());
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
  if (result.kind === "not_found" || result.kind === "no_school") notFound(); // no error log; the visible page is still the layout's status page
  if (result.kind !== "ok") throw new TenantUnavailableError(result.kind);
  return result.school;
}

export function enabledModules(ctx: ShellTenant): ModuleKey[] {
  return ctx.modules.filter((m) => m.enabled).map((m) => m.module_key);
}
