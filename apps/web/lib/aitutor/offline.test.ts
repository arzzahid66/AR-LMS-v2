import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) throw error;
  },
}));

import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import nextConfig from "../../next.config";

// AI tutor PWA/mobile rules (Phase 3): a child's questions/answers are
// never kept on the phone. The service worker side is covered in
// lib/parent/sw.test.ts (every tutor URL untouched); here: writes fail
// plainly offline (nothing queued/stored, never shown as answered), and
// the pages themselves answer Cache-Control: no-store.
const form = () => {
  const fd = new FormData();
  fd.set("question", "What is a fraction?");
  return fd;
};

describe("ai tutor offline plain fail", () => {
  it("passes a normal result through", async () => {
    const run = keepOnFailure(getT("en"), async () => ({ done: true }), "tutor.err.lost");
    await expect(run({}, form())).resolves.toEqual({ done: true });
  });

  it("a dropped connection keeps the typed question and gives no answer", async () => {
    const run = keepOnFailure(getT("en"), async () => {
      throw new TypeError("Failed to fetch");
    }, "tutor.err.lost");
    const state = await run({}, form());
    expect(state.error).toContain("no answer came back");
    expect(state.values).toMatchObject({ question: "What is a fraction?" });
    expect(state.done).toBeUndefined();
    expect(state.data).toBeUndefined();
  });

  it("the lost message follows the caller's locale (school default, no cookie)", async () => {
    for (const locale of ["ur", "roman"] as const) {
      const run = keepOnFailure(
        getT(locale),
        async () => {
          throw new TypeError("Failed to fetch");
        },
        "tutor.err.lost",
      );
      const state = await run({}, form());
      expect(state.error).toBe(getT(locale)("tutor.err.lost"));
      expect(state.error).not.toContain("no answer came back");
    }
  });

  it("every write form is wrapped, and nothing is stored on the phone", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const forms = read("../../components/aitutor/forms.tsx");
    // Ask keeps the question; the switch says it was not saved.
    expect(forms.match(/keepOnFailure\(t, askTutor, "tutor\.err\.lost"\)/g)).toHaveLength(1);
    expect(forms.match(/keepOnFailure\(t, saveTutorSettings, "tutor\.settings\.errLost"\)/g)).toHaveLength(1);
    for (const source of [forms, read("../../lib/aitutor/actions.ts"), read("./data.ts")]) {
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\./);
    }
  });

  it("tutor pages answer no-store", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const noStore = rules
      .filter((rule) => rule.headers.some((h) => h.key === "Cache-Control" && h.value.includes("no-store")))
      .map((rule) => rule.source);
    for (const source of ["/admin/tutor", "/teacher/tutor", "/parent/tutor"]) {
      expect(noStore).toContain(source);
    }
  });
});
