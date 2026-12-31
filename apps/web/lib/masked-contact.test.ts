import { describe, expect, it } from "vitest";
import { isMaskedContact } from "@/lib/masked-contact";

describe("masked contact values", () => {
  it("API-masked phones are detected", () => {
    expect(isMaskedContact("****-****567")).toBe(true);
    expect(isMaskedContact("********567")).toBe(true);
  });

  it("whole, empty and missing values are not masked", () => {
    expect(isMaskedContact("03001234567")).toBe(false);
    expect(isMaskedContact("")).toBe(false);
    expect(isMaskedContact(null)).toBe(false);
    expect(isMaskedContact(undefined)).toBe(false);
  });
});
