import "server-only";
import { createApiClient } from "@fss/api-client";
import type { VerifyOut } from "@/lib/certificates/rules";
import { currentClientIp } from "@/lib/client-ip-server";
import { currentTenantSelection, isApiMode, schoolHeaders } from "@/lib/tenant";

export type VerifyResult =
  | { kind: "ok"; result: VerifyOut }
  | { kind: "unavailable" };

/**
 * Public certificate check, server-side: the school comes from the host /
 * slug (same headers as the tenant lookup), no login, nothing cached.
 * Module/flag off, API down and rate limits all read as "unavailable" —
 * the page never guesses whether a certificate is real.
 */
export async function verifyCertificate(code: string, school?: string): Promise<VerifyResult> {
  const apiUrl = process.env.API_URL;
  if (!isApiMode() || !apiUrl) return { kind: "unavailable" };
  // Explicit ?school=<slug> wins on shared hosts; on a school domain the
  // visited host picks the school (a slug param cannot switch schools there).
  const selection = await currentTenantSelection();
  const headers = schoolHeaders(selection.kind === "host" || !school ? selection : school, await currentClientIp());
  if (!headers) return { kind: "unavailable" };
  try {
    const client = createApiClient(apiUrl, headers);
    const { data } = await client.POST("/api/v1/certificates/verify", {
      body: { code },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return data ? { kind: "ok", result: data } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
