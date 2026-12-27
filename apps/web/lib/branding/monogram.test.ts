import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, logoFileProblem, monogramInitials } from "./monogram";

describe("monogramInitials", () => {
  it("takes the first letters of the first two words", () => {
    expect(monogramInitials("Al-Noor School")).toBe("AN");
    expect(monogramInitials("city grammar")).toBe("CG");
    expect(monogramInitials("Beaconhouse")).toBe("B");
    expect(monogramInitials("  ")).toBe("S");
    expect(monogramInitials("3rd Eye Academy")).toBe("3E");
  });
});

describe("logoFileProblem", () => {
  it("accepts the four logo types within 512 KB", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/svg+xml"]) {
      expect(logoFileProblem({ size: LOGO_MAX_BYTES, type })).toBeNull();
    }
  });
  it("refuses oversize and other types", () => {
    expect(logoFileProblem({ size: LOGO_MAX_BYTES + 1, type: "image/png" })).toBe("size");
    expect(logoFileProblem({ size: 10, type: "image/gif" })).toBe("type");
    expect(logoFileProblem({ size: 10, type: "text/html" })).toBe("type");
  });
});
