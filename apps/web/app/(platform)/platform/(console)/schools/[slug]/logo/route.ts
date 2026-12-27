import { proxyPlatformLogo } from "@/lib/branding/logo-proxy";
import { isPlatformRequest } from "@/lib/platform/request";
import { UUID_RE } from "@/lib/school/api";

// Super Admin preview of one school's uploaded logo ([slug] carries the
// tenant id here). Platform host only; the API checks the super-admin token.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug: tenantId } = await params;
  if (!UUID_RE.test(tenantId) || !(await isPlatformRequest())) {
    return new Response("Not found", { status: 404 });
  }
  return proxyPlatformLogo(tenantId, request);
}
