import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { isUuid } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

// Payment proof bytes for the office queue, passed through our server. The
// API checks flag + fees.view + branch scope; the answer stays no-store,
// nosniff and sandboxed exactly as the API sent it.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  if (!isApiMode()) return refuse(404);
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return refuse(403);
  const submission_id = request.nextUrl.searchParams.get("submission") ?? "";
  if (!isUuid(submission_id)) return refuse(404);

  try {
    const { response } = await callWithAuth((c) =>
      c.GET("/api/v1/fees/online/submissions/{submission_id}/proof", {
        cache: "no-store",
        parseAs: "stream",
        signal: AbortSignal.timeout(60_000),
        params: { path: { submission_id } },
      }),
    );
    if (!response.ok) return refuse(response.status);
    return new Response(response.body, {
      headers: {
        ...NO_STORE,
        "Content-Type": response.headers.get("content-type") ?? "application/octet-stream",
        "Content-Disposition":
          response.headers.get("content-disposition") ?? 'attachment; filename="payment-proof"',
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return refuse(error instanceof Error && error.name === "TimeoutError" ? 504 : 502);
  }
}
