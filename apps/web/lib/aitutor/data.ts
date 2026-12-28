import "server-only";
import { scall, signal } from "@/lib/school/api";

// Server-side AI tutor reads (API mode, no-store: a child's questions
// and answers stay out of browser/proxy caches). The API checks module,
// flag, guardian link / permission on every call.

const init = () => ({ cache: "no-store" as const, signal: signal() });

export const childTutorStatus = (student_id: string) =>
  scall((c) =>
    c.GET("/api/v1/parent/children/{student_id}/tutor", { ...init(), params: { path: { student_id } } }),
  );

export const tutorUsage = () => scall((c) => c.GET("/api/v1/aitutor/usage", init()));
