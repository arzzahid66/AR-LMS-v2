import "server-only";
import { currentClientIp } from "@/lib/client-ip-server";
import { cookies } from "next/headers";
import { platformInternalHeaders } from "@/lib/internal-tenant";
import { PLATFORM_ACCESS_COOKIE } from "@/lib/platform/cookies";
import { schoolHeaders, type TenantSelection } from "@/lib/tenant";

// The browser never calls the API directly (API_URL is server-only), so logo
// bytes are proxied through the web server with the school headers that pick
// the tenant. Cache/ETag/CSP headers from the API pass through unchanged.

const PASS = ["content-type", "cache-control", "etag", "x-content-type-options", "content-security-policy"];

export async function proxySchoolLogo(selection: string | TenantSelection, apiPath: string, request: Request): Promise<Response> {
  const apiUrl = process.env.API_URL;
  if (!apiUrl) return new Response("Not found", { status: 404 });
  const headers = schoolHeaders(selection, await currentClientIp());
  if (!headers) return new Response("Not found", { status: 404 });
  const version = new URL(request.url).searchParams.get("v");
  const target = `${apiUrl.replace(/\/$/, "")}${apiPath}${version ? `${apiPath.includes("?") ? "&" : "?"}v=${encodeURIComponent(version)}` : ""}`;
  try {
    const upstream = await fetch(target, {
      headers: { ...headers, ...(request.headers.get("if-none-match") ? { "If-None-Match": request.headers.get("if-none-match")! } : {}) },
      signal: AbortSignal.timeout(5000),
    });
    const out = new Headers();
    for (const name of PASS) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers: out });
  } catch {
    return new Response("Unavailable", { status: 503 });
  }
}

/** Super Admin preview: platform API logo bytes with the admin's token cookie. */
export async function proxyPlatformLogo(tenantId: string, request: Request): Promise<Response> {
  const apiUrl = process.env.PLATFORM_API_URL;
  const token = (await cookies()).get(PLATFORM_ACCESS_COOKIE)?.value;
  if (!apiUrl || !token) return new Response("Not found", { status: 404 });
  const version = new URL(request.url).searchParams.get("v");
  const target = `${apiUrl.replace(/\/$/, "")}/platform/v1/schools/${tenantId}/branding/logo${version ? `?v=${encodeURIComponent(version)}` : ""}`;
  try {
    const upstream = await fetch(target, {
      headers: {
        ...platformInternalHeaders(process.env, await currentClientIp()),
        Authorization: `Bearer ${token}`,
        ...(request.headers.get("if-none-match") ? { "If-None-Match": request.headers.get("if-none-match")! } : {}),
      },
      signal: AbortSignal.timeout(5000),
    });
    const out = new Headers();
    for (const name of PASS) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    out.set("Cache-Control", "private, max-age=300");
    return new Response(upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers: out });
  } catch {
    return new Response("Unavailable", { status: 503 });
  }
}
