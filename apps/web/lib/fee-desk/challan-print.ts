// Print model for the browser-print 3-up challan sheet (M6), matching the PDF
// template (apps/api .../templates/challan.html): same banner rules, same
// "total payable now" (live balance + earlier months), void = nothing payable.

export type ChallanPrintInput = {
  status: "unpaid" | "partial" | "paid" | "void";
  total_minor: number;
  balance_minor: number;
  previous_balance_minor: number;
};

export type ChallanBanner = "void" | "nothing" | "nothingThisMonth" | "paid" | "paidThisMonth" | null;

export function challanPrintModel(c: ChallanPrintInput): {
  banner: ChallanBanner;
  payableMinor: number | null; // null on void: nothing may be collected
} {
  if (c.status === "void") return { banner: "void", payableMinor: null };
  const payableMinor = c.balance_minor + c.previous_balance_minor;
  if (c.total_minor === 0) {
    return { banner: payableMinor > 0 ? "nothingThisMonth" : "nothing", payableMinor };
  }
  if (c.status === "paid") {
    return { banner: payableMinor > 0 ? "paidThisMonth" : "paid", payableMinor };
  }
  return { banner: null, payableMinor };
}

export const CHALLAN_COPIES = ["bank", "school", "parent"] as const;
