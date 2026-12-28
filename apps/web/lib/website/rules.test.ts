import { describe, expect, it } from "vitest";
import { canManageWebsite, canViewWebsite, formatPhone, telHref, websiteErrorKey } from "@/lib/website/rules";

describe("school website rules", () => {
  it("office permissions only", () => {
    expect(canViewWebsite(["website.view"])).toBe(true);
    expect(canViewWebsite(["website.manage"])).toBe(false);
    expect(canManageWebsite(["website.manage"])).toBe(true);
    expect(canManageWebsite(["aitutor.manage"])).toBe(false);
  });

  it("plain words for refusals", () => {
    expect(websiteErrorKey(429, "too many")).toBe("website.err.tooMany");
    expect(websiteErrorKey(409, "admissions are closed")).toBe("website.err.closed");
    expect(websiteErrorKey(403, "module not enabled")).toBe("website.err.noAccess");
    expect(websiteErrorKey(404, "inquiry not found")).toBe("website.err.notFound");
    expect(websiteErrorKey(422, "phone: give a phone number")).toBe("website.err.phone");
    expect(websiteErrorKey(422, "consent: input should be true")).toBe("website.err.consent");
    expect(websiteErrorKey(422, "headline: too long")).toBe("website.err.fields");
    expect(websiteErrorKey(500, "")).toBe("website.err.generic");
  });

  it("phones display grouped for reading", () => {
    expect(formatPhone("03001234567")).toBe("0300 1234567");
    expect(formatPhone("0411234567")).toBe("041 1234567");
    expect(formatPhone("+923487356993")).toBe("+92 348 7356993");
    expect(formatPhone("12345")).toBe("12345");
  });

  it("tel links keep only + and digits", () => {
    expect(telHref("+923487356993")).toBe("tel:+923487356993");
    expect(telHref("0300 123-4567")).toBe("tel:03001234567");
  });
});
