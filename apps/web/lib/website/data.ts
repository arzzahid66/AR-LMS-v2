import "server-only";
import { scall, signal } from "@/lib/school/api";
import type { InquiryStatus } from "@/lib/website/rules";

// Server-side office reads (API mode, no-store: the inbox holds parent
// phone numbers). The API checks module, flag and permission every call.

const init = () => ({ cache: "no-store" as const, signal: signal() });

export const websiteSettings = () => scall((c) => c.GET("/api/v1/website/settings", init()));

export const admissionInbox = (status: InquiryStatus | "all") =>
  scall((c) =>
    c.GET("/api/v1/website/inquiries", { ...init(), params: { query: { status } } }),
  );
