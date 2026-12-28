import "server-only";
import { createApiClient } from "@fss/api-client";
import { currentClientIp } from "@/lib/client-ip-server";
import { currentTenantSelection, isApiMode, schoolHeaders } from "@/lib/tenant";
import type { PublicPage } from "@/lib/website/rules";

export type PublicPageResult = { kind: "ok"; page: PublicPage } | { kind: "unavailable" };

/**
 * Public school page, server-side: the school comes from the host / slug
 * (same headers as the tenant lookup), no login, nothing cached.
 * Module/flag off and API down both read as "unavailable" — the page
 * never guesses another school's text.
 */
export async function publicSchoolPage(school?: string): Promise<PublicPageResult> {
  const apiUrl = process.env.API_URL;
  if (!isApiMode() || !apiUrl) return { kind: "unavailable" };
  // Explicit ?school=<slug> wins on shared hosts; on a school domain the
  // visited host picks the school (a slug param cannot switch schools there).
  const selection = await currentTenantSelection();
  const headers = schoolHeaders(selection.kind === "host" || !school ? selection : school, await currentClientIp());
  if (!headers) return { kind: "unavailable" };
  try {
    const client = createApiClient(apiUrl, headers);
    const { data } = await client.GET("/api/v1/website/public", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return data ? { kind: "ok", page: data } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
