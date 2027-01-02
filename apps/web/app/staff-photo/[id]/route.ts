import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { UUID_RE } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";

// Staff photo bytes for the list/profile screens, passed through our
// server (the browser never calls the API directly). The API checks
// staff.view + branch scope (or own record) and proxies the private R2 object; the
// answer stays no-store, nosniff and sandboxed exactly as the API sent it.
// Mock mode has no photos: 404, and the initials avatar shows instead.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers: NO_STORE });

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiMode()) return refuse(404);
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return refuse(403);
  const { id } = await params;
  if (!UUID_RE.test(id)) return refuse(404);

  try {
    const { response } = await callWithAuth((c) =>
      c.GET("/api/v1/students/staff/{staff_id}/photo", {
        cache: "no-store",
        parseAs: "stream",
        signal: AbortSignal.timeout(30_000),
        params: { path: { staff_id: id } },
      }),
    );
    if (!response.ok) return refuse(response.status);
    return new Response(response.body, {
      headers: {
        ...NO_STORE,
        "Content-Type": response.headers.get("content-type") ?? "image/webp",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return refuse(error instanceof Error && error.name === "TimeoutError" ? 504 : 502);
  }
}
