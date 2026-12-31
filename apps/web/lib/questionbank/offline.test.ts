import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  // Mirrors Next: redirect/not-found control flow is rethrown, anything else is not.
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) throw error;
  },
}));

import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import nextConfig from "../../next.config";

// Question-bank PWA/mobile rules (Phase 3): correct/model answers and papers
// are staff-only and are never kept on the phone. The service worker side is
// covered in lib/parent/sw.test.ts (every question-bank URL untouched); here:
// writes fail plainly offline (nothing queued/stored, never shown as saved),
// and the pages themselves answer Cache-Control: no-store.
const form = () => {
  const fd = new FormData();
  fd.set("text_en", "What is half of 10?");
  fd.set("correct_option", "B");
  fd.set("model_answer_en", "5");
  return fd;
};

describe("question bank offline plain fail", () => {
  it("passes a normal result through", async () => {
    const run = keepOnFailure(getT("en"), async () => ({ done: true }), "qb.err.lost");
    await expect(run({}, form())).resolves.toEqual({ done: true });
  });

  it("a dropped connection keeps what was typed and says it may not be saved", async () => {
    const run = keepOnFailure(getT("en"), async () => {
      throw new TypeError("Failed to fetch");
    }, "qb.err.lost");
    const state = await run({}, form());
    expect(state.error).toContain("may or may not have been saved");
    expect(state.values).toMatchObject({ text_en: "What is half of 10?", correct_option: "B" });
    expect(state.done).toBeUndefined();
  });

  it("redirects still go on (sign-in, opening a new paper)", async () => {
    const run = keepOnFailure(getT("en"), async () => {
      throw new Error("NEXT_REDIRECT;/admin/questionbank/papers/abc");
    }, "qb.err.lost");
    await expect(run({}, form())).rejects.toThrow("NEXT_REDIRECT");
  });

  it("every write form is wrapped, and nothing is stored on the phone", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const forms = read("../../components/questionbank/forms.tsx");
    const compose = read("../../components/questionbank/compose.tsx");
    // Save question, submit/withdraw, approve/reject, save paper, finalize.
    expect(forms.match(/keepOnFailure\(t, \w+, "qb\.err\.lost"\)/g)).toHaveLength(5);
    // Save composition.
    expect(compose.match(/keepOnFailure\(t, \w+, "qb\.err\.lost"\)/g)).toHaveLength(1);
    for (const source of [forms, compose, read("../../lib/questionbank/actions.ts")]) {
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\./);
    }
    // AI quiz drafts: generate + edit wrapped the same way, accept/reject go
    // through ActionButton's lostMessage, pasted text/drafts/answers are
    // never stored on the phone, and draft-filter links never prefetch.
    const aiForms = read("../../components/questionbank/ai-forms.tsx");
    const aiView = read("../../components/questionbank/ai.tsx");
    expect(aiForms.match(/keepOnFailure\(t, \w+, "qb\.ai\.err\.lost"\)/g)).toHaveLength(2);
    expect(aiForms.match(/lostMessage="qb\.ai\.err\.lost"/g)).toHaveLength(2);
    expect(aiView).toContain("prefetch={false}");
    expect(aiView).not.toMatch(/<Link(?!\s+prefetch=\{false\})/);
    for (const source of [aiForms, aiView, read("../../lib/questionbank/ai-actions.ts")]) {
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|caches\./);
    }
  });

  it("question-bank pages (list, composer, print, answer key) answer no-store", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const noStore = rules
      .filter((rule) => rule.headers.some((h) => h.key === "Cache-Control" && h.value.includes("no-store")))
      .map((rule) => rule.source);
    for (const source of [
      "/admin/questionbank",
      "/admin/questionbank/:path*",
      "/teacher/questionbank",
      "/teacher/questionbank/:path*",
    ]) {
      expect(noStore).toContain(source);
    }
  });
});
