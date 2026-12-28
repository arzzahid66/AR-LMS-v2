import { describe, expect, it } from "vitest";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { onlineErrorKey, proofFileProblem } from "@/lib/online-fees/rules";
import type { ShellTenant } from "@/lib/tenant-map";

const school = (flags: string[], fees: boolean): ShellTenant =>
  ({
    feature_flags: flags,
    modules: [{ module_key: "fees", enabled: fees }],
  }) as unknown as ShellTenant;

describe("online fees gating", () => {
  it("needs the flag and the fees module", () => {
    expect(onlineFeesEnabled(school(["online_fees"], true))).toBe(true);
    expect(onlineFeesEnabled(school([], true))).toBe(false);
    expect(onlineFeesEnabled(school(["online_fees"], false))).toBe(false);
  });
});

describe("refusal wording", () => {
  it("maps API refusals to plain keys", () => {
    expect(onlineErrorKey(403, "feature not enabled")).toBe("of.err.noAccess");
    expect(onlineErrorKey(409, "this transaction/reference id was already submitted")).toBe(
      "of.err.duplicate",
    );
    expect(onlineErrorKey(422, "the amount is more than this challan's balance")).toBe(
      "of.err.overpay",
    );
    expect(onlineErrorKey(422, "use a PNG, JPG or WebP screenshot, or a PDF receipt")).toBe(
      "of.err.proof",
    );
    expect(onlineErrorKey(500, "boom")).toBe("of.err.generic");
  });
});

describe("proof file check", () => {
  it("refuses oversize and wrong types before reading", () => {
    expect(proofFileProblem({ size: 100, type: "image/png" })).toBeNull();
    expect(proofFileProblem({ size: 3 * 1024 * 1024, type: "image/png" })).toBe("size");
    expect(proofFileProblem({ size: 100, type: "text/html" })).toBe("type");
    expect(proofFileProblem({ size: 100, type: "application/pdf" })).toBeNull();
  });
});
