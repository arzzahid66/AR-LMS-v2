import "server-only";
import { scall, signal } from "@/lib/school/api";
import type { NamazPeriod } from "@/lib/namaz/rules";

// Server-side namaz reads (API mode). The API checks module, flag, permission
// and guardian/section scope on every call; a refusal becomes a plain screen
// state, never data. Parent reads are per linked child; staff reads are the
// settings switch and the aggregate-only class summary (no per-student rows).

const init = () => ({ cache: "no-store" as const, signal: signal() });

// Parent (per linked child)
export const childNamazLog = (student_id: string, period: NamazPeriod, anchor: string) =>
  scall((c) =>
    c.GET("/api/v1/parent/children/{student_id}/namaz", {
      ...init(),
      params: { path: { student_id }, query: { period, anchor } },
    }),
  );
export const childNamazSummary = (student_id: string) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/namaz/summary", { ...init(), params: { path: { student_id } } }));

// Office / teacher
export const namazSettings = () => scall((c) => c.GET("/api/v1/namaz/settings", init()));
export const namazClassSummary = () => scall((c) => c.GET("/api/v1/namaz/class-summary", init()));
