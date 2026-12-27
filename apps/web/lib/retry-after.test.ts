import { describe, expect, it } from "vitest";
import { rateLimitMessage, retryAfterSeconds, waitText } from "./retry-after";

const h = (v: string | null) => ({ get: () => v });
const t = (key: string, vars?: Record<string, string>) =>
  vars ? `${key}:${Object.values(vars).join(",")}` : key;

describe("retryAfterSeconds", () => {
  it("parses delta-seconds, clamps, rejects junk", () => {
    expect(retryAfterSeconds(h("30"))).toBe(30);
    expect(retryAfterSeconds(h("0"))).toBe(1);
    expect(retryAfterSeconds(h("99999"))).toBe(3600);
    expect(retryAfterSeconds(h(null))).toBeNull();
    expect(retryAfterSeconds(h("soon"))).toBeNull();
  });
  it("parses an HTTP-date", () => {
    const now = Date.parse("2026-12-27T00:00:00Z");
    expect(retryAfterSeconds(h("Sun, 27 Dec 2026 00:02:00 GMT"), now)).toBe(120);
  });
});

describe("rate limit wording", () => {
  it("is generic: a wait, never account/lock/existence wording", () => {
    expect(waitText(null, t)).toBe("auth.wait.moment");
    expect(waitText(42, t)).toBe("auth.wait.seconds:40");
    expect(waitText(60, t)).toBe("auth.wait.minute");
    expect(waitText(900, t)).toBe("auth.wait.minutes:15");
    expect(rateLimitMessage(h("900"), t)).toBe("auth.err.rateLimited:auth.wait.minutes:15");
  });
});
