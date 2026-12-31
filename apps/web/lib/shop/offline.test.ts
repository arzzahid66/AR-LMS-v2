import { describe, expect, it, vi } from "vitest";

// School shop offline behaviour: a dropped connection keeps the bill on the
// same screen (keepOnFailure, client_request_id included so a retry cannot
// sell twice) and never shows a fake receipt — success only comes from the
// server. The service worker side (never cached/stored) is covered in
// lib/parent/sw.test.ts.

vi.mock("next/navigation", () => ({
  unstable_rethrow: () => {},
  redirect: () => {
    throw new Error("redirect");
  },
}));

import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import type { AuthFormState } from "@/lib/auth/form-state";

describe("school shop offline", () => {
  it("keeps the bill and its request id when the sale action drops", async () => {
    const dropped = keepOnFailure(getT("en"), 
      async (): Promise<AuthFormState> => {
        throw new TypeError("fetch failed");
      },
      "shop.err.lost",
    );
    const form = new FormData();
    form.set("branch_id", "22222222-2222-4222-8222-222222222222");
    form.set("items_json", '[{"product_id":"11111111-1111-4111-8111-111111111111","qty":2}]');
    form.set("tendered", "1000");
    form.set("client_request_id", "44444444-4444-4444-8444-444444444444");
    const state = await dropped({}, form);
    expect(state.done).toBeUndefined();
    expect(state.error).toContain("connection dropped");
    expect(state.values?.client_request_id).toBe("44444444-4444-4444-8444-444444444444");
    expect(state.values?.tendered).toBe("1000");
  });
});
