import "server-only";
import { scall, signal } from "@/lib/school/api";

// Server-side shop reads (API mode, no-store: prices, stock and customer
// names). The API checks module, flag, permission and branch scope on
// every call.

const init = () => ({ cache: "no-store" as const, signal: signal() });

export const shopBranches = () => scall((c) => c.GET("/api/v1/shop/branches", init()));

export const shopSummary = (branchId: string | null) =>
  scall((c) =>
    c.GET("/api/v1/shop/summary", {
      ...init(),
      params: { query: branchId ? { branch_id: branchId } : {} },
    }),
  );

export const shopProducts = (branchId: string | null, includeInactive = false) =>
  scall((c) =>
    c.GET("/api/v1/shop/products", {
      ...init(),
      params: {
        query: {
          ...(branchId ? { branch_id: branchId } : {}),
          include_inactive: includeInactive,
        },
      },
    }),
  );

export const shopSales = (branchId: string | null) =>
  scall((c) =>
    c.GET("/api/v1/shop/sales", {
      ...init(),
      params: { query: branchId ? { branch_id: branchId } : {} },
    }),
  );
