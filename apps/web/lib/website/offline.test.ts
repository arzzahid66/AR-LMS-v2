import { describe, expect, it, vi } from "vitest";

// School website offline behaviour: a dropped connection keeps the typed
// inquiry/settings on the same screen (keepOnFailure) and never shows a
// fake "sent" — success only comes from the server. The service worker
// side (never cached/stored) is covered in lib/parent/sw.test.ts.

vi.mock("next/navigation", () => ({
  unstable_rethrow: () => {},
  redirect: () => {
    throw new Error("redirect");
  },
}));

import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import type { AuthFormState } from "@/lib/auth/form-state";

describe("school website offline", () => {
  it("keeps typed inquiry values and reports plainly when the action drops", async () => {
    const dropped = keepOnFailure(getT("en"), 
      async (): Promise<AuthFormState> => {
        throw new TypeError("fetch failed");
      },
      "website.err.lost",
    );
    const form = new FormData();
    form.set("parent_name", "Fatima Bibi");
    form.set("phone", "0300 1234567");
    form.set("child_class", "Grade 5");
    form.set("consent", "true");
    const state = await dropped({}, form);
    expect(state.done).toBeUndefined();
    expect(state.error).toContain("connection dropped");
    expect(state.values?.parent_name).toBe("Fatima Bibi");
    expect(state.values?.child_class).toBe("Grade 5");
  });
});
