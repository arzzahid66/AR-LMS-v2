import { describe, expect, it } from "vitest";
import { pwaShortName } from "./short-name";

describe("pwaShortName", () => {
  it("keeps a name that already fits", () => {
    expect(pwaShortName("Al-Noor")).toBe("Al-Noor");
    expect(pwaShortName("City Grammar")).toBe("City Grammar");
  });

  it("drops whole words instead of truncating mid-word", () => {
    expect(pwaShortName("Fatima School and College")).toBe("Fatima");
    expect(pwaShortName("Al-Noor Public School")).toBe("Al-Noor");
    expect(pwaShortName("City Grammar School")).toBe("City Grammar");
  });

  it("hard-truncates a single over-long word and handles blanks", () => {
    expect(pwaShortName("Beaconhouseschool")).toBe("Beaconhouses");
    expect(pwaShortName("  ")).toBe("School");
    expect(pwaShortName("  Fatima   School  ")).toBe("Fatima");
  });
});
