import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  // Mirrors Next: redirect/not-found control flow is rethrown, anything else is not.
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) throw error;
  },
}));

import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";

// The namaz forms wrap every write in keepOnFailure(getT("en"), ..., "namaz.err.lost"):
// offline, a prayer tap must fail plainly on the same screen — never the
// error page, never queued/stored on the phone, never shown as saved.
const form = () => {
  const fd = new FormData();
  fd.set("student_id", "abc");
  fd.set("log_date", "2026-12-28");
  fd.set("prayer", "fajr");
  fd.set("status", "prayed");
  return fd;
};

describe("namaz offline plain fail", () => {
  it("passes a normal result through", async () => {
    const run = keepOnFailure(getT("en"), async () => ({ done: true }), "namaz.err.lost");
    await expect(run({}, form())).resolves.toEqual({ done: true });
  });

  it("a dropped connection keeps the selection and says it may not be saved", async () => {
    const run = keepOnFailure(getT("en"), async () => {
      throw new TypeError("Failed to fetch");
    }, "namaz.err.lost");
    const state = await run({}, form());
    expect(state.error).toContain("may or may not have been saved");
    expect(state.values).toMatchObject({ prayer: "fajr", status: "prayed" });
    expect(state.done).toBeUndefined();
  });

  it("redirects still go on (sign-in)", async () => {
    const run = keepOnFailure(getT("en"), async () => {
      throw new Error("NEXT_REDIRECT;/login");
    }, "namaz.err.lost");
    await expect(run({}, form())).rejects.toThrow("NEXT_REDIRECT");
  });
});
