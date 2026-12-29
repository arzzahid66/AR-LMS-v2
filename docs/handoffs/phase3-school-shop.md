# Handoff: Phase 3 school shop POS + inventory v1

- **Milestone:** Phase 3 differentiators
- **Branch:** `feature/phase3-school-shop` (from school-website tip, migration 0051)
- **Feature flag:** module `shop` + flag `school_shop` (both off; pilot-first)
- **Goal (one line):** branch counter sales with receipts, stock that always matches the record, reverse-only corrections.
- **Scope:** products (SKU/category/sale+cost price/low-stock warning), insert-only stock movements, POS sale (cash/JazzCash/Easypaisa/bank/card, change, idempotent double-tap), sales list, reversal with reason, today summary. **Out of scope:** parent/student ordering, barcode scanning, supplier purchases ledger beyond stock-in reference, fee-challan integration.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Backend
- Verdict: done. Migration `0052` (revises 0051): `shop_products`, `shop_sales`, `shop_sale_items`, `shop_stock_movements` — tenant_id, RLS enable+force, composite PK/FKs, audit columns/triggers, customer_name audit-redacted; grants: products UPDATE catalog cols only, sales UPDATE reversal cols only, items/movements SELECT+INSERT (no DELETE anywhere).
- Money bigint paisa, CHECKs (tendered ≥ total, non-cash exact, line_total = qty×price, reversal all-or-nothing, movement kind/sign/sale-link/reason). Stock = sum(qty_delta), never a counter.
- API `/api/v1/shop`: branches picker (shop.view scope; accountant has no branches.view), products CRUD-ish (deactivate, never delete), stock-in/adjust (reason for adjustments, never below zero), movements, POS sale (product rows locked in id order, price snapshot, `SHOP-000001` receipt via number_sequences, client_request_id idempotency incl. race), sales list/get, reverse (shop.reverse + reason, stock back), summary (school-tz today).
- Permissions shop.view/manage/reverse; principal all three, accountant view+manage (seller cannot reverse own sale), teacher/parent/student none; branch scope everywhere, out-of-scope = 404.
- Tests: `tests/test_shop.py` (flag off, sale/change/idempotent/stock/summary, oversell/underpay/non-cash 409, duplicate SKU, stock-in/adjust rules, price edit does not rewrite receipt, accountant cannot reverse, branch scope, reversal restores stock, cross-tenant empty/404). OpenAPI + TS client regenerated (Summary renamed ShopSummaryOut to avoid schema collision).

## Frontend
- `/admin/shop` (admin + accountant nav, module+flag gated, Fees & Finance group): summary cards (today sales/products/low stock/stock value at cost), branch pills, tabs Counter (POS) / Products & stock / Sales (plain links, 360px-safe).
- POS: product search + tap-to-add grid (price/stock/low/out), bill with qty steppers, customer name/class optional, payment method, amount received with live change/shortfall, receipt view (print button, new sale). Bill state is screen-only; client_request_id made at bill start.
- Products: list with low-stock/inactive pills, add/edit form (rupees in, paisa stored), stock-in/adjust form, stop/resume selling. Sales: receipt rows, two-step reverse with reason (shop.reverse only).
- Wiring: nav, tenant-map/platform MODULE_KEYS, mocks ModuleKey, role-editor area/extra-permission labels, messages `shop.*`, no-store header for /admin/shop.
- Visual QA: screenshots 01–10 in `docs/handoffs/screenshots/phase3-school-shop/` (360px + desktop 1280) inspected; fixed add-product form keeping old values after save (form now clears). Sticky mobile header overlay in full-page shots is a capture artifact.

## PWA / Mobile
- Verdict: PASS. Shop page/API/writes never SW-cached or stored (explicit entries in `lib/parent/sw.test.ts`, allowlist SW untouched), no-store page + API, prefetch off on shop links, no browser storage; offline write plain-fails keeping the bill + request id (`lib/shop/offline.test.ts`).
- 360px + desktop 1280 no side scroll in e2e spec 68; tap targets ≥44px, 16px-class fields via shared fieldClass.

## Security
- Verdict: PASS. Verified in DB: RLS enabled+forced on all 4 tables; fss_app grants exactly as designed (no DELETE, no UPDATE on items/movements, column-scoped UPDATE elsewhere); flag `school_shop` stage off, 0 pilots, module disabled after QA, 0 shop rows left.
- Tenant/branch isolation tested (cross-tenant 404/empty, branch-scoped accountant sees one branch, teacher 403, accountant reverse 403). Product search ILIKE wildcards escaped.
- Money integrity: server recomputes total from stored prices under product locks (one lock order: sale row → products by id; stock-in locks product), stock judged under lock, tendered cap (≤ Rs 1bn paisa) bounds total before insert so no bigint overflow path, idempotency unique (tenant, client_request_id) with race returning winner's receipt.
- Residuals: client_request_id reuse with different items returns the original receipt (POS retry semantics, same-branch checked); no per-user sale rate limit (authenticated office, payroll precedent); customer name is free text (audit-redacted, shop.view only).

## QA
- Verdict: **READY FOR OWNER** (counts in PROGRESS.md entry; isolated `fss_shop` DB, portable Postgres 5433, migration 0052 from scratch + downgrade/upgrade; Neon untouched until coordinator step).
- e2e-api spec 68: 4 passed (flag off 403/no page → add products → POS sale Rs 550/change Rs 450/receipt/stock down → stock-in → reverse/stock back → teacher no access → desktop → flag off hides), screenshots 01–10 verified.
- Owner try (after merge/push/Neon): Super Admin switch module `shop` on + flag `school_shop` pilot for one school → admin/accountant opens School shop → add product with opening stock → sell at counter → reverse from Sales tab.
