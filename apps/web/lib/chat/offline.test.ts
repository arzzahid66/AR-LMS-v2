import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  // Mirrors Next: redirect/not-found control flow is rethrown, anything else is not.
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) throw error;
  },
}));

import { orLost } from "@/lib/chat/offline";

const form = () => {
  const fd = new FormData();
  fd.set("body", "Assalamualaikum");
  fd.set("conversation_id", "abc");
  return fd;
};

describe("chat offline plain fail", () => {
  it("passes a normal result through", async () => {
    const run = orLost(async () => ({ done: true }));
    await expect(run({}, form())).resolves.toEqual({ done: true });
  });

  it("a dropped connection keeps the typed message and stores nothing", async () => {
    const run = orLost(async () => {
      throw new TypeError("Failed to fetch");
    });
    const state = await run({}, form());
    expect(state.error).toContain("connection dropped");
    expect(state.values).toEqual({ body: "Assalamualaikum", conversation_id: "abc" });
    expect(state.done).toBeUndefined();
  });

  it("redirects still go on (thread opened, sign-in)", async () => {
    const run = orLost(async () => {
      throw new Error("NEXT_REDIRECT;/parent/chat/abc");
    });
    await expect(run({}, form())).rejects.toThrow("NEXT_REDIRECT");
  });
});
