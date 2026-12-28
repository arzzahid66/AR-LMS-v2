import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { callWithAuth } from "@/lib/auth/api";
import { isUuid } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

// A parent's online-payment claim (proof as base64 JSON), passed through our
// server: the file can exceed the server-action body cap. The API decides
// whose child/challan it is and validates the proof; only its plain detail
// is forwarded so the form can say the right thing.
const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers: NO_STORE });

export async function POST(request: NextRequest) {
  if (!isApiMode()) return refuse(404);
  if (!["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"))) return refuse(403);
  const student_id = request.nextUrl.searchParams.get("child") ?? "";
  if (!isUuid(student_id)) return refuse(404);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return refuse(422);

  try {
    const { response } = await callWithAuth((c) =>
      c.POST("/api/v1/parent/children/{student_id}/online-fees", {
        cache: "no-store",
        parseAs: "stream",
        signal: AbortSignal.timeout(60_000),
        params: { path: { student_id } },
        body,
      }),
    );
    const text = await response.text();
    return new Response(text, {
      status: response.status,
      headers: { ...NO_STORE, "Content-Type": "application/json" },
    });
  } catch (error) {
    unstable_rethrow(error); // redirect to login
    return refuse(error instanceof Error && error.name === "TimeoutError" ? 504 : 502);
  }
}
