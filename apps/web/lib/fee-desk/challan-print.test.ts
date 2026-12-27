import { describe, expect, it } from "vitest";
import { challanPrintModel } from "./challan-print";

const base = { total_minor: 500000, balance_minor: 500000, previous_balance_minor: 100000 };

describe("challanPrintModel (matches the PDF template)", () => {
  it("unpaid: payable is balance + earlier months, no banner", () => {
    expect(challanPrintModel({ ...base, status: "unpaid" })).toEqual({ banner: null, payableMinor: 600000 });
  });
  it("void: banner and nothing payable", () => {
    expect(challanPrintModel({ ...base, status: "void" })).toEqual({ banner: "void", payableMinor: null });
  });
  it("paid / nothing-to-pay banners distinguish earlier months still due", () => {
    expect(challanPrintModel({ ...base, status: "paid", balance_minor: 0 }).banner).toBe("paidThisMonth");
    expect(challanPrintModel({ ...base, status: "paid", balance_minor: 0, previous_balance_minor: 0 }).banner).toBe("paid");
    expect(challanPrintModel({ ...base, status: "unpaid", total_minor: 0, balance_minor: 0 }).banner).toBe("nothingThisMonth");
    expect(challanPrintModel({ status: "unpaid", total_minor: 0, balance_minor: 0, previous_balance_minor: 0 }))
      .toEqual({ banner: "nothing", payableMinor: 0 });
  });
});
