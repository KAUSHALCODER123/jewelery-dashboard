# 08 — Dashboard, Daily Closing, MIS & Mobile Owner View Audit

**Reporting agent:** Agent 06 — Dashboard and Analytics Specialist (`DASH-`)  
**Target:** Parivar Jewellery ERP `v1.30.7` (`C:\Users\Kaushal Rajput\Downloads\jewelery-dashboard-main (1)\jewelery-dashboard-main`)  
**Scope:** [App.tsx](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx), [Dashboard.tsx](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx), [DashboardV2.tsx](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/DashboardV2.tsx), [DailyClosing.tsx](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/DailyClosing.tsx), [MisReports.tsx](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/MisReports.tsx), [mobile.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.cjs), [mobile.html](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html), and supporting backend queries in [api.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs), [erp.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs), [closing.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/closing.cjs), [auth.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/auth.cjs), [main.cjs](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/main.cjs).  
**Method:** Static source review and SQL audit (`Verified-source`). No live DB in `%APPDATA%` was opened, `npm run demo` was not run, and no source or test files were modified. Cross-references existing audit IDs from `audit/01-code-bugs.md` (`BUG-*`), `audit/02-user-flow-bugs.md` (`FLOW-*`), `audit/03-architecture.md` (`ARCH-*`), `docs/REPORTS-AUDIT.md` (`C*`/`H*`/`M*`), and `docs/review-2026-09-23.md` (`D*`).

---

## 1. Executive Summary & Core Questions Answered

### Which Dashboard is actually routed in `src/App.tsx`?
- **`Dashboard.tsx` (v1) is the only routed dashboard** ([App.tsx:334](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx#L334)).
- **`DashboardV2.tsx` is imported at [App.tsx:8](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx#L8) and exposed via IPC (`reports.dashboardV2` at [api.cjs:7130](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L7130)), but is NEVER routed.** Furthermore, `DashboardV2.tsx` contains a fatal runtime crash at line 155 (`(d.alerts?.length || []).filter(...)` calls `.filter` on a number), mislabels two financial tiles, and breaks two CSS grids (`DASH-01`).
- **Mobile owner view** ([mobile.cjs:128](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.cjs#L128)) also serves the old `api.reports.dashboard()` (v1).

### KPI SQL Accuracy Summary
| Metric | SQL Source | Returns | Cancelled Bills | URD (Old Gold) | Order Advance | GST / TCS | Stock Valuation Basis |
|---|---|---|---|---|---|---|---|
| **Today's Sales** (`dashboard`, `dashboardV2`, `mobile`) | `SUM(total_amount)` on `sale` (`bill_date = t`) | **Not deducted** (`sale_return` ignored) | No `cancelled` flag (hard delete only) | **Included gross** (`total_amount` is pre-URD deduction) | **Booked on delivery bill**, not booking day | **Included** (3% GST + TCS inside `total_amount`) | N/A |
| **This Month** (`dashboard`, `dashboardV2`, `mobile`) | `SUM(total_amount)` on `sale` (`bill_date >= monthStart`) | **Not deducted** | Same | **Included gross** | Same | **Included**; **no `<= t` cap** (future bills leak in) | N/A |
| **Stock in Hand** (`dashboard` v1, `mobile`) | `tag_stock WHERE status = 'IN_STOCK'` | Re-enters `IN_STOCK` on return | N/A | Excludes URD safe (`loose_stock`) | N/A | N/A | **No ₹ value**; mixes Gold + Silver + Platinum fine grams (`DASH-02`) |
| **Stock in Hand** (`dashboardV2`, unused) | `tag_stock` grouped by `item_type` + `loose_stock` net/fine | Same | N/A | Mixes URD & bullion in `loose` (`is_urd` ignored) | N/A | N/A | **No ₹ value**; `loose` still mixes Gold/Silver/Platinum |
| **Stock Report / MIS Non-Moving** | `final_wt * purchase_rate` | N/A | N/A | N/A | N/A | N/A | **Cost (`purchase_rate`)**, excludes stones/diamonds (`M8`) and uncosted pieces = ₹0 |
| **Receivable** (`dashboard`, `dashboardV2`, `mobile`) | `party` (`CUSTOMER`) money ledger > 0 | Credited to khata | N/A | Credited | Credited | Included in ledger | Money only; excludes metal dues, loans, GSS liability |

### Prior Audit Status Check in `v1.30.7`
- **Still open in `v1.30.7`:**
  - `REPORTS-AUDIT.md` **`C5`** (MIS profit/topItems/dormant ignores `sale_return` — confirmed still absent in `api.cjs:5698-5808`, see `DASH-07`).
  - `REPORTS-AUDIT.md` **`M14`** (Scheme `'Per Period'` weight/money formatting — `MisReports.tsx:298` formats rupee amounts under `'Per Period'` as 3-decimal weights, see `DASH-07`).
  - `REPORTS-AUDIT.md` **`M18`** (`MisReports.tsx` never renders `rep.error`, see `DASH-12`).
  - `docs/review-2026-09-23.md` **Item #23** ("received today" beside "today's sales" — implemented in unrouted `dashboardV2`, still absent on live `Dashboard.tsx` and `mobile.html`).
  - `docs/review-2026-09-23.md` **§3.7** (unused `metal_rate` table / no market rate board — confirmed still unused in `v1.30.7`).
- **Fixed since prior reviews:**
  - `REPORTS-AUDIT.md` **`H9`** (Scheme Reports date filter — now present in `MisReports.tsx:247-252`).
  - `REPORTS-AUDIT.md` **`H10`** (MIS toolbar unmounting on filter change — fixed in `MisReports.tsx:94` by checking `!d` instead of `rep.loading`, though first paint still hides toolbar).
  - `REPORTS-AUDIT.md` **`H11`** (MIS numbers formatted via `money()` — fixed via `formatValue()` in `MisReports.tsx:295-302`, except `Per Period`).
  - `docs/review-2026-09-23.md` **§3.9** (Daily Closing workflow — `DailyClosing.tsx` + `closing.cjs` now exist, though disconnected from Dashboard).

### Answers to the 6 Design & Product Questions
1. **What should a user see right after login?**
   - **Owner:** Today's real cash pulse (*Invoiced Sales net of Returns* vs *Actual Money Collected by Cash/UPI/Card* vs *Old Gold URD Taken* vs *Refunds*), *Metal-split Stock Position* (Gold 22K/24K fine g + Silver g + ₹ value at cost & live board rate), *Cash & Bank Balances + Daily Closing status*, and a unified *Shop Exceptions & Action Queue* (open approvals, overdue orders/repairs, due schemes/loans, low stock, backup/security warnings).
   - **Counter Staff:** Quick counter actions (`F2` Sale, `F4` Receipt, `F5` Order, Parked Bills to resume), *Today's Gold/Silver Board Rate*, *Orders & Repairs Due Today/Tomorrow* (ready for customer pickup or overdue from karagir), *Low-stock fast-moving items*, and *their own Today's Bills / Pending Drafts* — **without** owner profit margins, P&L, capital, or payroll.
   - **Accountant (missing role today):** *Daily Closing status* (open/stale/variance days + unmatched UPI/Card settlements), *Today's Day Book snapshot* (Cash/Bank opening→closing, GST output vs input), *Pending Tax/Compliance exceptions* (B2B bills missing GSTIN, blank state, uncosted stock), and *Credit Receivables / Payables ageing*.
2. **Which metrics are unnecessary?**
   - On `Dashboard.tsx`: Mixing Gold + Silver + Platinum into a single `"g fine"` number (`DASH-02`); raw `"34 customers"` total count under Receivable (`DASH-13`); `"Recent Bills"` showing only 8 mixed COM/ESM rows with clickable edit access for staff.
   - On `DashboardV2.tsx`: `"Unsettled Digital"` (broken math subtracting sales cash-in from receipt vouchers) and `"Collections (Cash)"` (actually includes UPI/Card/Cheque).
3. **Which metrics are missing?**
   - Net sales (Sales − Returns), Actual collections today split by Cash vs UPI/Card vs URD vs Credit, Estimate (`ESM`) vs Tax (`COM`) split, Metal-by-metal stock (tagged vs loose bullion vs URD safe vs held/hallmarking) with **₹ Cost and ₹ Market Value**, Today's Gold/Silver Rate Board (`metal_rate`), Daily Closing / Cash Drawer status, Karagir & Order Metal Outstanding, Gold Loan overdue interest & LTV alerts, Gold Scheme overdue instalments & upcoming maturities, and Backup/Security health.
4. **What differs per role?**
   - Today: **Nothing differs** (`App.tsx` ignores `perms`, `Dashboard.tsx` is identical, `mobile.cjs` exposes all routes to `staff`).
   - Needed: Role-scoped Home view + Sidebar + IPC guards for **Owner**, **Counter Staff**, and **Accountant** (see Section 3 wireframes).
5. **Can they act from the dashboard?**
   - Partially on `Dashboard.tsx`: 4 shortcut buttons (`New Sales Invoice`, `Add Stock`, `New Customer`, `Receive Payment`), but **zero action on exceptions** (cannot approve pending requests, cannot resume parked bills from Dashboard, cannot open/submit Daily Closing, cannot filter overdue orders/repairs/schemes/loans, cannot update today's gold rate).
6. **Can the owner understand performance without generating reports?**
   - **No.** On the active `Dashboard.tsx`, the owner cannot tell: (a) whether today's sales brought in cash or sat on credit/URD, (b) whether any bills were returned today, (c) how much Gold vs Silver is actually on hand vs in the melting tin vs at hallmarking, (d) how much cash is in the drawer vs bank or whether yesterday was closed, (e) gross margin or profitability (hidden inside `MIS`), or (f) whether any orders, schemes, repairs, or gold loans are overdue. Even `mobile.html` (meant for the owner away from the counter) forces the owner to manually open Day Book, Stock, and Dues separately and still lacks margins, alerts, schemes, loans, and closing status.

---

## 2. Detailed Findings

### DASH-01 — `DashboardV2.tsx` is unrouted dead code, crashes on render, and miscomputes money tiles
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard (`DashboardV2.tsx`, `App.tsx`, `erp.cjs`)
- **User roles affected:** Owner, Manager, Staff
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** `DashboardV2.tsx` was built as the upgraded owner dashboard (`T09`), imported in `src/App.tsx`, and backed by `reports.dashboardV2` in `electron/erp.cjs`, yet `src/App.tsx` still routes `dashboard` to the old v1 `Dashboard.tsx`. Worse, `DashboardV2.tsx` has a syntax/type bug on line 155 that throws a `TypeError` on render, invalid CSS grid definitions without `px` units, and two money tiles whose labels contradict the SQL feeding them.
- **Repro steps:**
  1. Open `src/App.tsx`: line 8 imports `DashboardV2`, line 334 renders `<Dashboard go={go} />`.
  2. Inspect `src/pages/DashboardV2.tsx:155`: `{(d.alerts?.length || []).filter(a => a.count > 0).length > 0 && (` — `d.alerts` is always a 5-element array from `erp.cjs:141`, so `d.alerts?.length` evaluates to `5` (number), and `(5).filter` throws `TypeError: (d.alerts?.length || []).filter is not a function`.
  3. Inspect `DashboardV2.tsx:37-40` & `144-149` vs `erp.cjs:103-111`: `"Collections (Cash)"` displays `d.cashSales.v` (which includes Cash + UPI + Card + Cheque on bills + order advances) while claiming `"Cash + card on bills"`; `"Unsettled Digital"` computes `Math.max(0, collections - cashSales)` (`voucher` receipts minus `sale` receipts), which is unrelated to `closing.cjs` `settlement_match`.
  4. Inspect `DashboardV2.tsx:84,122`: `minmax(180, 1fr)` and `minmax(160, 1fr)` omit `px`.
- **Expected:** A single, crash-free, accurately labelled owner dashboard wired into `App.tsx` and verified with real UI smoke tests.
- **Actual:** `DashboardV2.tsx` is unreachable, crashes if routed, breaks CSS grid layout, and displays false settlement/cash labels.
- **Evidence:** [App.tsx:8,334](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx#L8); [DashboardV2.tsx:37-40,84,122,144-155](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/DashboardV2.tsx#L155); [erp.cjs:97-149](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L97-L149).
- **Root cause:** Incomplete rollout of `T09`; `d` typed as `any` hid `(d.alerts?.length || []).filter` from `tsc --noEmit`; UI labels were written without checking `erp.cjs` SQL or `closing.cjs` settlement tables.
- **Files:lines:** `src/App.tsx:8,334`; `src/pages/DashboardV2.tsx:37-40,84,122,144-155`; `electron/erp.cjs:97-149`.
- **Business impact:** All `T09` improvements (metal-split stock, refunds, attention queue) are invisible to shop owners; enabling `DashboardV2` as-is would white-screen the app on login and mislead owners about cash vs unsettled UPI/Card.
- **User impact:** Users stay stuck on bare v1 `Dashboard.tsx` with no alerts or money breakdown.
- **Recommended fix:** Fix line 155 to `(d.alerts || []).some((a: any) => a.count > 0)`, add `px` to `minmax(180px, 1fr)`, replace `cashSales`/`collections` math in `erp.cjs` with real payment-mode aggregation from `sale_payment` + `sale` + `voucher` + `closing.nonCash` unmatched balance, remove dead v1 `Dashboard.tsx` once replaced, and route `dashboard` to the unified role-aware component.
- **Simpler alternative (if any):** Fix line 155 + CSS + tile labels in `DashboardV2.tsx` and route it in `App.tsx` as Phase 1.
- **Effort:** M
- **Dependencies:** Fix `approvals` route & `Orders` query params (`DASH-06`).
- **Required regression test:** Electron UI smoke test booting as Owner/Staff, asserting `Dashboard` renders with non-empty `alerts`, zero console/page errors, and exact agreement with `sale_payment` / `closing.nonCash`.

---

### DASH-02 — `"Stock in Hand"` mixes Gold, Silver & Platinum fine grams, omits loose/URD stock & valuation, and counts held/away pieces
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard & Mobile Home (`reports.dashboard`, `Dashboard.tsx`, `mobile.html`)
- **User roles affected:** Owner, Manager, Staff
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** The live `Dashboard.tsx` and `mobile.html` Home tile `"Stock in Hand"` / `"Stock in trays"` runs `SELECT COUNT(*) pieces, COALESCE(SUM(gross_wt),0) gross, COALESCE(SUM(final_wt),0) fine FROM tag_stock WHERE status = 'IN_STOCK'`. In a jewellery shop stocking Gold (₹7,500+/g), Silver (₹95+/g), and Platinum, adding their fine weights into one scalar (`"350.000 g fine"`) is meaningless. Moreover, it ignores untagged bullion and URD old gold in `loose_stock`, ignores loose items (`item_stock`), includes pieces physically away at hallmarking or on memo/reservation (`stock_hold` does not change `tag_stock.status`), and displays zero rupee value (neither cost nor market value). Even `erp.dashboardV2` (`erp.cjs:120-122`) mixes all metals and URD into one `loose` sum.
- **Repro steps:**
  1. Tag 100 g 92.5% Silver (`final_wt = 92.500 g`) and 10 g 22K Gold (`final_wt = 9.160 g`).
  2. Dispatch the Gold piece for hallmarking (`hallmark.dispatch` places `stock_hold`, `tag_stock.status` remains `'IN_STOCK'`).
  3. Hold 50 g URD old gold in `loose_stock`.
  4. Open `Dashboard.tsx` or `mobile.html` Home.
- **Expected:** Separate rows per metal (`Gold`, `Silver`, `Platinum`) showing shelf-available vs held/away pieces, separate `Loose Bullion` vs `URD Safe`, and ₹ value (at cost + optional market rate), excluding non-metal beads (`item_stock`).
- **Actual:** Displays `"101.660 g fine · 2 pieces"` (mixing Gold + Silver, counting the hallmarking piece as in trays, omitting the 50 g URD gold, and showing ₹0 valuation).
- **Evidence:** [api.cjs:7086-7091](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L7086-L7091); [Dashboard.tsx:24-27](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx#L24-L27); [mobile.html:115](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html#L115); [hallmarking.cjs:89-93](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/hallmarking.cjs#L89-L93); [custody.cjs:51-69](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/custody.cjs#L51-L69); [erp.cjs:115-122](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L115-L122).
- **Root cause:** `reports.dashboard` performs an ungrouped aggregate on `tag_stock` without joining `item_type` or checking `stock_hold` / `loose_stock`.
- **Files:lines:** `electron/api.cjs:7086-7091`; `electron/erp.cjs:115-122`; `src/pages/Dashboard.tsx:24-27`; `electron/mobile.html:115`.
- **Business impact:** Owner cannot tell real gold inventory on the counter vs silver vs metal at the hallmarking centre vs URD melting tin, nor total capital tied up in stock.
- **User impact:** Forces owner to open Stock Report + Day Book + Hallmarking separately every day.
- **Recommended fix:** Group tagged stock by `item_type.name`, split `AVAILABLE` vs `ON_HOLD` (subquery on `stock_hold WHERE state='ACTIVE'`), group `loose_stock` by `(metal, is_urd)`, compute cost valuation (`final_wt * purchase_rate + stone_wt * stone_rate + diamond_wt * diamond_rate`) plus `uncosted_count`, and optionally compute market valuation from `metal_rate` once wired.
- **Simpler alternative (if any):** Reuse `erp.dashboardV2`'s `stockByMetal` query with `is_urd` and `metal` grouping added to `loose_stock`, and surface `on_hold` count.
- **Effort:** M
- **Dependencies:** None (market valuation depends on wiring `metal_rate` board).
- **Required regression test:** Seed Gold + Silver + Platinum tags, 1 Hallmark hold, 1 URD loose inflow, 1 loose bead lot; assert `dashboard` returns distinct metal buckets, excludes hold from shelf-available, and does not fold Silver/Beads into Gold fine weight.

---

### DASH-03 — `"Today's Sales"` & `"This Month"` overstate trade by ignoring returns, mixing GST/estimates/credit/URD, and lacking an upper date bound
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard & Mobile Home (`reports.dashboard`, `erp.dashboardV2`, `mobile.html`)
- **User roles affected:** Owner, Accountant, Staff
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** Both `reports.dashboard` (`api.cjs:7080-7085`) and `erp.dashboardV2` (`erp.cjs:101-102`) query `SUM(total_amount)` from `sale`. Because `sale.total_amount` (`calc.cjs:233`) is gross invoice value (goods + making + hallmark − discounts + GST + TCS + other) **before** deducting URD old-gold exchange (`urd_amount`) and **before** any `sale_return`, the headline `"Today's Sales"` flatters turnover when bills are returned, exchanged against old gold, or sold on udhaar (credit). Additionally, `monthSales` (`WHERE bill_date >= monthStart`) has no `AND bill_date <= @t` upper bound, so any future-dated bill (`FLOW-08`) inflates `"This Month"`, and non-GST estimate bills (`gst_not_required=1` / `prefix='ESM'`) are silently merged into tax sales.
- **Repro steps:**
  1. Create a ₹1,00,000 sale today with ₹90,000 URD exchange and ₹10,000 credit (₹0 cash received), then return it in full today (`sale_return` ₹1,00,000).
  2. Create a future-dated bill (`next month`).
  3. View `Dashboard.tsx` or `mobile.html` Home.
- **Expected:** Show Net Sales (Gross Sales − Returns) alongside Actual Cash/UPI/Card Received Today, Credit Given, URD Exchange Taken, and Tax vs Estimate split; restrict `This Month` to `bill_date BETWEEN monthStart AND t`.
- **Actual:** `Today's Sales` shows **₹1,00,000 (1 bill)** with ₹0 indication of returns, URD swap, or ₹0 cash collected; `This Month` includes next month's bill.
- **Evidence:** [api.cjs:7080-7085](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L7080-L7085); [erp.cjs:101-102](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L101-L102); [calc.cjs:233-242](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/calc.cjs#L233-L242); [Dashboard.tsx:13-22](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx#L13-L22).
- **Root cause:** Single-table `SUM(total_amount)` query copied from early prototype without joining `sale_return`, `sale_payment`, or splitting URD/credit/GST.
- **Files:lines:** `electron/api.cjs:7080-7085`; `electron/erp.cjs:101-102`; `electron/calc.cjs:233-242`.
- **Business impact:** Owner believes the shop made ₹1,00,000 today when net trade was ₹0 and cash collected was ₹0, or thinks ₹1,00,000 came in when ₹90,000 was old-gold swap.
- **User impact:** Distrust of dashboard KPIs; forces manual checking of Day Book and Sales Register.
- **Recommended fix:** Return structured today/month metrics: `grossSales`, `returns`, `netSales`, `taxableSales`, `gstAmount`, `estimateSales`, `urdOnBills`, `urdBills` (standalone), `creditIssued`, and `collectedByMode` (Cash / UPI / Card / Bank from `sale_payment` + `sale` + `voucher` + `order_booking` advances − cash refunds), with `bill_date BETWEEN @monthStart AND @t`.
- **Simpler alternative (if any):** Subtract `sale_return.total_amount` from `todaySales`/`monthSales`, bound `monthSales <= @t`, and display `"Net Sales (incl. GST)"` + `"Cash/Digital Collected Today"` side by side.
- **Effort:** S–M
- **Dependencies:** Consistent local `today()` helper (`DASH-04`).
- **Required regression test:** Seed 1 cash bill, 1 credit bill, 1 URD-exchange bill, 1 same-day full return, 1 standalone URD bill, 1 next-month bill; verify Dashboard matches Day Book to the paisa.

---

### DASH-04 — UTC vs Local (IST) date mismatch hides today's KPIs between 00:00 and 05:30 AM and skews day counts
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Core Backend Date Helper (`api.cjs`, `erp.cjs`, `goldLoans`, `gss`, `orderTracking`)
- **User roles affected:** Owner, Manager, Staff, Accountant
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** In `electron/api.cjs:12` and `electron/erp.cjs:99`, `today()` is defined as `new Date().toISOString().slice(0, 10)`, which returns **UTC date**, whereas renderer `todayISO()` ([format.ts:26-30](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/lib/format.ts#L26-L30)), mobile `today()` ([mobile.html:88](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html#L88)), and SQLite (`date('now','localtime')` in `schema.sql`, `closing.cjs`, `repairs.cjs`) all use **local system date** (IST, UTC+5:30). Between 00:00 and 05:30 AM IST (and on the 1st of any month until 05:30 AM!), the backend dashboard queries **yesterday** (or **last month**!) while new bills default to today's local date.
- **Repro steps:**
  1. Set Windows clock to `2026-12-01 01:00 IST` (`2026-11-30 19:30 UTC`).
  2. Create a bill in `SalesInvoice.tsx` — `bill_date` defaults to `todayISO()` = `2026-12-01`.
  3. Open `Dashboard.tsx` (calls `reports.dashboard()`) or `DailyClosing` vs `DayBook`.
- **Expected:** All backend `today()` helpers return local calendar date (`YYYY-MM-DD`) matching `todayISO()` and SQLite `date('now','localtime')`.
- **Actual:** Backend `today()` returns `2026-11-30`, so `Today's Sales` shows ₹0 (actually yesterday's sales), `This Month` queries `>= 2026-11-01` (last month!), and `goldLoans.list` / `gss.balance` / `orderTracking` compute interest/overdue dates 1 day behind SQLite `localtime`.
- **Evidence:** [api.cjs:12](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L12); [erp.cjs:99](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L99); [format.ts:26-30](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/lib/format.ts#L26-L30); [mobile.html:88](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html#L88); [api.cjs:3967,5182,5985](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L3967).
- **Root cause:** Using `.toISOString()` (always UTC) instead of local `getFullYear()/getMonth()/getDate()` formatting.
- **Files:lines:** `electron/api.cjs:12`; `electron/erp.cjs:99` (plus `dayDiff` / `MisReports.tsx:34` `new Date(iso)` parsing).
- **Business impact:** Late-night wedding/Dhanteras/Akshaya Tritiya billing after midnight or early-morning shop opening shows wrong day/month KPIs and off-by-one loan interest/overdue flags.
- **User impact:** Topbar date disagrees with Dashboard/Day Book; bills just saved vanish from "Today's Sales".
- **Recommended fix:** Replace `today()` in `api.cjs` and `erp.cjs` with a single shared local-date helper:
  `const today = () => { const d = new Date(); return \`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}\` }`.
- **Simpler alternative (if any):** Same — 3-line helper change.
- **Effort:** S
- **Dependencies:** None.
- **Required regression test:** Unit test invoking `today()` / `reports.dashboard()` / `reports.dayBook()` with mocked system time at `00:30 IST` (`19:00 UTC` prior day), asserting `business_date` matches local `YYYY-MM-DD`.

---

### DASH-05 — No role-based views or analytics access control: counter staff see Owner P&L, cost margins, and mobile owner reports
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Role & Navigation Control (`App.tsx`, `main.cjs`, `auth.cjs`, `mobile.cjs`, `Dashboard.tsx`, `MisReports.tsx`)
- **User roles affected:** Owner, Manager, Staff, Accountant (missing role)
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** `App.tsx:152,173` fetches `perms` via `window.api.auth.permissions()`, **and never references `perms` anywhere in the file**. Every logged-in user (`staff`, `manager`, `owner`) sees the identical sidebar (`NAV` has all 32 items including `MIS & Scheme Reports`, `Accounting Books`, `GST Reports`, `Staff & Payroll`, `Settings`) and the identical `Dashboard.tsx`. Backend `main.cjs:244` defaults all `reports:*` channels to `'daily'`, so a `staff` user can view exact purchase cost (`purchase_rate`), item-wise profit margins, P&L, Balance Sheet, Capital Account, and payroll. Similarly, `mobile.cjs:238-244` allows any active `staff` login to pull `dashboard`, `stock`, `sales`, `parties`, `ledger`, `daybook`, and `outstanding` over LAN (cross-ref `ARCH-05`). There is also no dedicated `accountant` role in `auth.cjs:41`.
- **Repro steps:**
  1. Create a `staff` login under Users, sign in as `staff`.
  2. Observe `Dashboard` shows full monthly revenue, total stock, and receivables; click `Reports → MIS & Scheme Reports → Item-wise Profit` or `Accounting Books → Profit & Loss` — all cost rates and shop profits render with no restriction.
  3. Sign in with the same `staff` login on the LAN Mobile View (`mobile.cjs`) — all owner reports load.
- **Expected:** Role-scoped Dashboard, Sidebar, and IPC guards: `staff` sees counter operations only (no cost prices, profit margins, P&L, Balance Sheet, Payroll, or Mobile Owner View); `accountant` sees closing, ledgers, books, GST, and exports without stock-destruction/settings rights; `owner` sees everything.
- **Actual:** `perms` is dead state in `App.tsx`; all read analytics and mobile owner routes are open to `staff`.
- **Evidence:** [App.tsx:46-109,152,173](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx#L152); [main.cjs:116-245](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/main.cjs#L244); [auth.cjs:41-60,226-235](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/auth.cjs#L41-L60); [mobile.cjs:238-244](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.cjs#L238-L244). (Cross-ref `ARCH-05` for LAN TLS/mobile auth details.)
- **Root cause:** `CHANNEL_PERMISSION` in `main.cjs` only gated destructive writes and never mapped sensitive read analytics (`reports:mis`, `reports:profitAndLoss`, `reports:balanceSheet`, `reports:trialBalance`, `reports:gst*`, `staff:*`); `App.tsx` fetched `perms` as scaffolding and never filtered `NAV` or `Page`.
- **Files:lines:** `src/App.tsx:46-109,152,173,332-371`; `electron/main.cjs:116-245`; `electron/auth.cjs:41-60`; `electron/mobile.cjs:238-244`.
- **Business impact:** Counter salesmen can inspect the jeweller's wholesale buying rates, making-charge margins, net profits, cash/bank balances, and staff salaries — major confidentiality and competitive leak.
- **User impact:** Cluttered 32-item sidebar for counter staff; no tailored workspace for accountants.
- **Recommended fix:** Add `accountant` to `ROLES` (`auth.cjs`), add read permission levels (`view_financials`, `view_margins`, `view_mobile`) in `auth.cjs` & `main.cjs`, filter `NAV` and `Page()` in `App.tsx`, restrict `mobile.cjs` to `owner` (or explicit `mobile_access` flag), and render role-specific Dashboard views (Section 3).
- **Simpler alternative (if any):** Gate `reports:mis`, `reports:profitAndLoss`, `reports:balanceSheet`, `reports:trialBalance`, `staff:list/payrollPreview`, and `mobile.cjs` routes to `owner`/`manager` in `main.cjs`/`mobile.cjs` and hide `Reports` (except `Day Book` / `Stock Report` without cost) + `Settings` from `staff` in `App.tsx`.
- **Effort:** M
- **Dependencies:** Role-based dashboard component split (`DASH-14`).
- **Required regression test:** IPC + UI test signing in as `staff` vs `owner`, asserting `reports:mis` / `reports:profitAndLoss` / `mobile` reject `staff` and `App.tsx` hides restricted `NAV` items.

---

### DASH-06 — Pending Approvals UI is completely missing and `DashboardV2` alert drill-downs lead to 404 or unfiltered screens
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Approvals & Alert Drill-Down (`App.tsx`, `DashboardV2.tsx`, `Orders.tsx`, `approvals.cjs`)
- **User roles affected:** Owner, Manager, Staff
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** `electron/approvals.cjs` implements an entire `approval_request` workflow (`REQUESTED → APPROVED/REJECTED/CANCELLED/EXECUTED`) and `erp.dashboardV2` returns an alert `{ key: 'approvals_open', route: 'approvals', params: {} }` (`erp.cjs:144`). However, `src/App.tsx:332-371` has **no `case 'approvals'`** and no page anywhere in `src/pages/` calls `window.api.approvals.*` (`Select-String` found zero UI callers). Clicking it hits `default: return <div>Not found</div>`. Additionally, `{ key: 'orders_overdue', route: 'orders', params: { status: 'BOOKED', overdue: 1 } }` routes to `<Orders go={go} />` ignoring `route.params` (`Orders.tsx:38` doesn't accept `params`, defaults `status` to `'ALL'` and `from` to `monthStartISO()`, missing prior-month overdue orders).
- **Repro steps:**
  1. Insert a row into `approval_request` with `status = 'REQUESTED'`.
  2. Search `src/` for any screen to review/approve it — none exists; navigating to `'approvals'` (as `DashboardV2` does) renders `"Not found"`.
  3. Navigate to `'orders'` with `{ status: 'BOOKED', overdue: 1 }` — `Orders.tsx` ignores the params and shows current month `'ALL'` orders instead.
- **Expected:** An Approvals queue (inline drawer/card on Owner Dashboard + dedicated page/tab) allowing Owner/Manager to inspect requested payload, requester, reason, and Approve/Reject with note; clicking `Overdue Orders` opens `Orders` pre-filtered to `overdue=true` across all dates.
- **Actual:** `approvals` route 404s; `orders` params are silently dropped; `approval_request` has zero UI.
- **Evidence:** [App.tsx:332-371](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/App.tsx#L332-L371); [erp.cjs:141-147](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L141-L147); [Orders.tsx:38,63-67](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Orders.tsx#L38); [approvals.cjs:1-82](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/approvals.cjs#L1-L82). (Cross-ref `ARCH-03` on backend enforcement.)
- **Root cause:** Backend `T05`/`T09` APIs were built ahead of the renderer routes (`approvals` page never created; `Orders.tsx` never wired to `route.params`).
- **Files:lines:** `src/App.tsx:347,369`; `src/pages/Orders.tsx:38,63-67`; `src/pages/DashboardV2.tsx:162-173`; `electron/erp.cjs:141-147`; `electron/approvals.cjs:9-80`.
- **Business impact:** Any approval-gated operation (discounts, backdated edits, stock count resolutions) cannot be reviewed or cleared in the app; overdue orders from last month stay hidden.
- **User impact:** Dead `"Not found"` screen or confusing unfiltered lists when clicking alerts.
- **Recommended fix:** Create an `Approvals` page/drawer (or Owner Dashboard inline approval queue calling `approvals.list`, `approvals.decide`) wired to `case 'approvals'` in `App.tsx`, and pass `route.params` into `Orders`, `Repairs`, `Hallmarking`, `Schemes`, `GoldLoans`, `StockReport`, and `SalesList` so every alert opens pre-filtered.
- **Simpler alternative (if any):** Add an inline "Pending Approvals" modal/card on the Owner Dashboard first, plus wire `initialStatus` / `overdueOnly` props on `Orders.tsx`.
- **Effort:** M
- **Dependencies:** `ARCH-03` (backend enforcement of `approvals.checkValid`).
- **Required regression test:** Create an `approval_request` and an overdue order from 2 months ago; click each dashboard alert and assert the Approvals action updates status and `Orders` lists the prior-month overdue order.

---

### DASH-07 — `reports.mis` still ignores `sale_return` (`C5` unfixed) and `SchemeReports` formats rupee instalments as grams (`M14` unfixed)
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** MIS & Scheme Reports (`api.cjs`, `MisReports.tsx`)
- **User roles affected:** Owner, Accountant
- **Severity:** P1
- **Verification status:** Verified-source
- **Description:** Verification of `docs/REPORTS-AUDIT.md` in `v1.30.7` shows that while `H9` (scheme date filter), `H10` (toolbar unmounting on filter change), and `H11` (MIS number formatting) were fixed, two critical/medium MIS defects remain live:
  1. **`C5` (still present):** `reports.mis` (`api.cjs:5698-5808`) still contains **zero references to `sale_return`**. A ring bought for ₹54,960, sold for ₹60,000, and returned in full still reports **₹5,040 profit** in `purityProfit`, `itemProfit`, and the `"Profit at Cost"` KPI tile, still counts in `topItems` and `topAreas`, still inflates `dormant.lifetime`, AND simultaneously appears in `nonMoving` as unsold stock! Also `topItems` and `topAreas` use `LIMIT 20` without telling the user, and `dormant` caps at `LIMIT 100`.
  2. **`M14` (still present):** In `MisReports.tsx:207,298`, `Scheme Master` defines the column `'Per Period'`, which holds rupees (`r.monthly_amount`) for `'On Amount'` / `'On Making'` schemes. `formatValue()` matches `'Per Period'` in the weight regex `/(Wt|Weight|Grams|Accrued g|Balance g|Fine Wt|Per Period)/`, formatting `₹2,000` as **`2,000.000`** (3 decimal places like grams).
- **Repro steps:**
  1. Sell a costed tag and immediately return it via `sale_return`. Open `MIS & Scheme Reports → Purity Profit` and `Non-Moving Items`.
  2. Create an `On Amount` Gold Scheme with `monthly_amount = 2000`. Open `MIS & Scheme Reports → Gold Scheme Reports → Scheme Master`.
- **Expected:** Returned items/amounts are excluded/netted from `purityProfit`, `itemProfit`, `topItems`, `topAreas`, and `dormant.lifetime`; `On Amount` scheme `'Per Period'` renders as `₹2,000.00`.
- **Actual:** Full profit of ₹5,040 is reported on a reversed sale while the piece sits in Non-Moving; `'Per Period'` prints `2,000.000`.
- **Evidence:** [api.cjs:5718-5799](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L5718-L5799); [MisReports.tsx:207-209,295-302](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/MisReports.tsx#L298); `docs/REPORTS-AUDIT.md` `C5`, `M14`.
- **Root cause:** `reports.mis` queries `sale_item` joined to `tag_stock` without checking `sale_return_item` (or netting returns), and `formatValue()` relies on header-string regexes instead of explicit column types.
- **Files:lines:** `electron/api.cjs:5718-5799`; `src/pages/MisReports.tsx:207-209,295-302`.
- **Business impact:** Owner overestimates profit margins and top-selling items whenever exchanges/returns occur (common in jewellery retail), and misreads scheme terms.
- **User impact:** Misleading MIS KPIs and inconsistent unit formatting.
- **Recommended fix:** Exclude/net `sale_return_item` lines matched by `tag_stock_id` / `against_sale_id` in `reports.mis` (after fixing `BUG-04`/`FLOW-01` return attribution) and pass explicit cell types (`money | wt | pct | int | text`) in `MisReports.tsx` instead of regex-sniffing headers.
- **Simpler alternative (if any):** In `reports.mis`, exclude `sale_item` rows whose `tag_stock_id` has a subsequent `sale_return_item` against that `sale_id` (and subtract `sale_return` totals in `topItems`/`topAreas`/`dormant`), and format `r.monthly_amount` with `money()` before passing to `row()`.
- **Effort:** M
- **Dependencies:** `BUG-04` / `FLOW-01` (linking returns accurately to original sale lines).
- **Required regression test:** Extend `test/zz-audit-reports.cjs` `C5` case to assert `purityProfit`, `itemProfit`, `topItems`, and `Profit at Cost` = 0 after a full return, and assert `Scheme Master` `Per Period` for `On Amount` formats with 2 decimals.

---

### DASH-08 — Dashboard lacks critical jewellery exception reporting and actionable alerts
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard (`Dashboard.tsx`, `DashboardV2.tsx`, `api.cjs`, `erp.cjs`)
- **User roles affected:** Owner, Manager, Counter Staff, Accountant
- **Severity:** P2
- **Verification status:** Verified-source
- **Description:** Even though the backend already stores or computes the underlying exceptions across 8 modules, the active `Dashboard.tsx` shows **zero alerts**, and `DashboardV2.tsx` covers only 5 (with broken links). Specifically missing from the Dashboard:
  1. **Low Stock / Reorder Alerts:** `reports.reorder()` ([api.cjs:6693](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L6693)) exists and appears on `StockReport.tsx:180`, but is absent on Dashboard (and `reorder()` ignores `LOOSE_WT` items).
  2. **Order & Karagir Deadlines:** Only `delivery_date < t` (`orders_overdue`) is counted in `erp.cjs:123`; **Due Today / Next 3 Days** and **`karagir_overdue`** ([api.cjs:6020](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L6020)) are not surfaced.
  3. **Gold Scheme (GSS) Dues & Maturities:** `gss.accounts` computes `overdue_count` (`api.cjs:5116`), yet neither overdue monthly instalments nor accounts maturing in the next 7 days appear on Dashboard.
  4. **Gold Loan Overdue & Interest Alerts:** `goldLoans.list` flags `OVERDUE` (`maturity_date < as_of`) and `loanQuote` calculates `accrued_interest` (`api.cjs:3953-3978`), yet overdue loans and total interest receivable are absent from Dashboard.
  5. **Repairs Overdue & Ready:** `erp.cjs:127` lumps all open repairs (`repairsOpen`) into one badge instead of highlighting **`overdue` (`promised_date < today`, supported by `repairs.cjs:78`)** and **`READY` for pickup**.
  6. **Unreconciled Cash / Open Daily Closes / Unmatched UPI & Card:** `closing.cjs` tracks `DRAFT`/`SUBMITTED` closes, cash `variance`, `stale` flag, and unmatched `nonCash` receipts, none of which appear on Dashboard.
  7. **Inventory & Compliance Hygiene:** Uncosted pieces (`purchase_rate <= 0`), unlabelled purchase metal (`purchase.openForTagging()`), negative `loose_stock`, missing HUID on `IN_STOCK` gold tags, default `admin/admin` password (`auth.status().defaultPassword`), and last backup status (`ARCH-01`).
- **Repro steps:** Seed 1 reorder-short item, 1 overdue GSS instalment, 1 overdue Gold Loan, 1 overdue Repair, 1 unclosed yesterday `closing_session`, and keep default `admin` password; log in as Owner and view `Dashboard.tsx`.
- **Expected:** Prioritized, severity-badged Attention Queue showing counts, ₹/gram impact, and one-click filtered drill-down.
- **Actual:** `Dashboard.tsx` displays only 4 static tiles and Recent Bills — zero alerts.
- **Evidence:** [Dashboard.tsx:1-99](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx); [erp.cjs:123-147](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/erp.cjs#L123-L147); [api.cjs:3978,5116,6020,6693](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L6693); [repairs.cjs:78](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/repairs.cjs#L78).
- **Root cause:** `reports.dashboard()` predates the T05–T12 ERP modules (Repairs, Hallmarking, Approvals, Closing, Gold Loans) and `T09` only wired 5 raw counts into unrouted `DashboardV2`.
- **Files:lines:** `src/pages/Dashboard.tsx`; `electron/api.cjs:7075-7113`; `electron/erp.cjs:97-149`.
- **Business impact:** Missed customer deliveries, uncollected scheme/loan dues, cash drawer discrepancies discovered weeks late, and compliance/security exposure.
- **User impact:** Staff and owners must manually open 7+ screens every morning to check what needs attention.
- **Recommended fix:** Build a consolidated `dashboard.alerts` query returning actionable exception counts + ₹/gram exposure + deep-link filters, grouped by urgency (`Critical/Today` vs `Follow-up`), filtered by role (`DASH-14`).
- **Simpler alternative (if any):** Add a single `Attention Today` card reading `reorder`, `overdueOrders`, `overdueRepairs`, `overdueGss`, `overdueLoans`, `openClosings`, and `defaultPassword`.
- **Effort:** M
- **Dependencies:** `DASH-01`, `DASH-06` (route params).
- **Required regression test:** Seed one exception of each category and assert exact counts and filtered drill-down navigation.

---

### DASH-09 — Missing date/FY filters and weak or unsafe drill-down across Dashboard, Mobile Home, and MIS
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard, Mobile Home, MIS (`Dashboard.tsx`, `mobile.html`, `MisReports.tsx`, `App.tsx`)
- **User roles affected:** Owner, Staff, Accountant
- **Severity:** P2
- **Verification status:** Verified-source
- **Description:**
  1. **No date selector on Desktop Dashboard or Mobile Home:** Users cannot switch the dashboard between `Today`, `Yesterday`, `This Week`, `This Month`, `This FY`, or a custom date.
  2. **Context-free Dashboard drill-down:** Clicking `Today's Sales` or `This Month` in `Dashboard.tsx:14,19` calls `go('sales')`, which opens `SalesList` with default month range rather than filtering to today or credit/cash. Clicking `Receivable` opens `Outstanding` unfiltered.
  3. **Unsafe edit-on-click in Recent Bills:** `Dashboard.tsx:83` navigates to `go('sales.new', { id: r.id })`, opening the live editable invoice form directly (and combined with `ARCH-02`, staff can mutate saved bills on click).
  4. **Zero drill-down in MIS & Scheme Reports:** `MisReports.tsx:179,275` renders `<tr>` with no `onClick` — an owner looking at a Non-Moving tag, a Quiet Customer, a Purity/Item Profit row, or a Pending GSS instalment cannot click through to `TagStock`, `CustomerSummary` (`App.tsx:368`), `SalesInvoice`, or `Schemes`.
  5. **Non-tappable Mobile Home tiles:** `mobile.html:112-117` tiles have no `data-go` click handlers even though `stock`, `sales`, and `outstanding` tabs sit right below in the bottom nav.
- **Repro steps:**
  1. On `Dashboard.tsx`, click `"Today's Sales"` → lands on `SalesList` showing full month instead of today; click any `"Recent Bills"` row → opens editable `SalesInvoice`.
  2. On `MisReports.tsx`, inspect `Quiet Customers` or `Item-wise Profit` → rows are non-clickable.
  3. On `mobile.html` Home, tap `"Customers owe"` tile → nothing happens.
- **Expected:** Quick period pills (`Today` / `Yesterday` / `This Week` / `This Month` / `This FY`) on Dashboard; drill-downs pass target filter params (`from`, `to`, `status`, `partyId`, `billId`); Recent Bills open a read-only preview modal (with `Edit` only if permitted); MIS rows link to `customer` / `sales.new` / `stock`; Mobile Home tiles tap through to their tabs.
- **Actual:** Static Today/Month only; unfiltered drill-downs; direct edit on Recent Bills click; dead rows in MIS; inert tiles on Mobile Home.
- **Evidence:** [Dashboard.tsx:13-32,42,83](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx#L83); [MisReports.tsx:179,275](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/MisReports.tsx#L179); [mobile.html:112-117](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html#L112-L117).
- **Root cause:** `App.tsx` `Page()` ignores `route.params` for most list screens (`SalesList`, `Orders`, `Outstanding`, `StockReport`), and `MisReports` takes no `go` prop (`App.tsx:360`).
- **Files:lines:** `src/App.tsx:340,347,353,356,360`; `src/pages/Dashboard.tsx:13-32,83`; `src/pages/MisReports.tsx:15,179,275`; `electron/mobile.html:112-117`.
- **Business impact:** Slower investigation of exceptions and accidental edits to finalized bills by counter staff.
- **User impact:** Extra clicks and manual re-filtering after every click from Dashboard or MIS.
- **Recommended fix:** Add period switcher (`business_date` / `range`) to `dashboardV2`, forward `route.params` to list pages, pass `go` to `MisReports`, open bills in read-only preview/print mode by default for staff, and add `data-go` handlers to `mobile.html` Home tiles.
- **Simpler alternative (if any):** Pass `go` to `MisReports` for `CustomerSummary`/`SalesInvoice` links and wire `data-go` on `mobile.html` tiles (1–2 hours).
- **Effort:** M
- **Dependencies:** `DASH-06`.
- **Required regression test:** Click each Dashboard tile, MIS customer/bill row, and Mobile Home tile; verify target screen opens pre-filtered without opening an unintended edit state.

---

### DASH-10 — `DailyClosing.tsx` shows Owner-only actions to Staff and hides unclosed prior days / digital carryovers
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Daily Closing (`DailyClosing.tsx`, `closing.cjs`, `main.cjs`)
- **User roles affected:** Staff, Manager, Owner, Accountant
- **Severity:** P2
- **Verification status:** Verified-source
- **Description:**
  1. **UI vs IPC mismatch:** `main.cjs:199-201` restricts `closing:approve`, `closing:reopen`, and `closing:match` to `'approve_close'` (`owner` only in `auth.cjs:59`). However, `DailyClosing.tsx:150-157,269-271` renders `Approve & Lock`, `Reopen`, and `Match Settlement` to **all roles** including `staff`, causing an error only after click.
  2. **No backlog / unclosed-day visibility:** `DailyClosing.tsx:31-37` only auto-loads *today's* close. If yesterday (or the last 3 days) is still `DRAFT`, `SUBMITTED`, `stale`, or never opened, nothing warns the user on `Dashboard` or `DailyClosing` unless they manually click `All Closes`.
  3. **Same-day-only settlement matching:** `closing.cjs:60-71` (`nonCash`) queries `l.entry_date = @date`. In Indian retail, UPI/Card batches often settle T+1 or T+2, yet unmatched bank receipts from earlier days disappear from today's `DailyClosing` view and cannot be matched from today's screen without reopening old dates.
- **Repro steps:**
  1. Sign in as `staff`, open `Daily Closing`, submit a close — observe `Approve & Lock` and `Reopen` buttons remain visible and enabled; clicking throws `"This action is restricted to an authorised role"`.
  2. Leave yesterday's close `DRAFT` or uncreated, open `Daily Closing` today — no banner warns about yesterday.
- **Expected:** Hide/disable `Approve & Lock`, `Reopen`, and `Match Settlement` for roles lacking permission; show a persistent banner listing any prior unclosed/unlocked/stale days and unmatched digital receipts across recent days.
- **Actual:** Permission-denied buttons rendered to staff; prior unclosed days invisible unless browsing `All Closes`.
- **Evidence:** [DailyClosing.tsx:31-37,150-157,269-271](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/DailyClosing.tsx#L150-L157); [main.cjs:199-201](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/main.cjs#L199-L201); [closing.cjs:60-71](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/closing.cjs#L60-L71).
- **Root cause:** `DailyClosing.tsx` never reads `auth.permissions()`; `closing.list` is only opened inside a modal (`History`).
- **Files:lines:** `src/pages/DailyClosing.tsx:31-37,150-157,269-271`; `electron/closing.cjs:60-71`; `electron/main.cjs:199-201`.
- **Business impact:** Days go unlocked indefinitely without the owner noticing, leaving past bills editable (`doclock.cjs`) and T+1 UPI/Card settlements unreconciled.
- **User impact:** Staff hit confusing permission errors; accountants/owners miss open days.
- **Recommended fix:** Gate `Approve & Lock`, `Reopen`, and `Match` UI controls via `auth.permissions()`; show an `"Open / Unreconciled Days"` strip at top of `DailyClosing` and on Owner/Accountant Dashboard; allow matching pending `nonCash` receipts from prior unlocked/recent dates.
- **Simpler alternative (if any):** Check `auth.permissions()` in `DailyClosing.tsx` and fetch `closing.list({ status: 'SUBMITTED' })` + `DRAFT` to show a 1-line warning banner above the toolbar.
- **Effort:** S–M
- **Dependencies:** `DASH-05` (if `accountant` role is granted `approve_close` or match permission).
- **Required regression test:** Sign in as `staff` vs `owner` on `DailyClosing`; verify `Approve & Lock` is hidden for `staff`, and an unclosed prior day triggers the warning banner.

---

### DASH-11 — Mobile owner view serves v1 `reports.dashboard()` and lacks cash/metal/alert clarity
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Owner Phone View (`mobile.cjs`, `mobile.html`)
- **User roles affected:** Owner
- **Severity:** P2
- **Verification status:** Verified-source
- **Description:** `electron/mobile.cjs:128` exposes `dashboard: () => api.reports.dashboard()`, so the owner's phone view inherits every defect of `DASH-02`, `DASH-03`, and `DASH-04` (mixed Gold+Silver+Platinum fine grams, gross sales ignoring returns/URD/credit, no cash vs UPI/Card split, no alerts). Even though `mobile.html` has solid read-only screens for Stock, Sales, Khata, Day Book, and Dues, the Home screen gives no Cash/Bank today summary, no Daily Closing status, no Gold Loan / Gold Scheme / Overdue Orders summary, and no date filter. (Permission leak to `staff` covered in `DASH-05` / `ARCH-05`.)
- **Repro steps:**
  1. Enable Mobile View in Settings and open `mobile.html` Home on a phone/browser.
  2. Compare Home against `Day Book` tab: Home shows `"Today's sales"` (gross) and `"Stock in trays"` (mixed metals), omitting cash collected, bank balance, URD, returns, and pending alerts.
- **Expected:** Phone Home should answer the away-from-shop owner's 5 questions in one scroll: (1) Net Sales vs Cash/UPI Collected vs Refunds today, (2) Gold vs Silver physical stock, (3) Cash & Bank closing balances + Closing lock status, (4) Attention count (overdue orders/repairs/loans/schemes, open approvals), (5) Recent bills with tap-through from every tile.
- **Actual:** 4 static v1 tiles + Recent bills.
- **Evidence:** [mobile.cjs:126-174](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.cjs#L126-L174); [mobile.html:109-120](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/mobile.html#L109-L120).
- **Root cause:** `mobile.cjs` was built against v1 `reports.dashboard()` and never updated when `T09` (`dashboardV2`) or `T08` (`closing`) were added.
- **Files:lines:** `electron/mobile.cjs:128`; `electron/mobile.html:109-120`.
- **Business impact:** Owner checking shop performance from home or while travelling gets an incomplete and distorted snapshot (mixed metals, inflated credit/URD sales).
- **User impact:** Owner must tap across 4 different bottom tabs and mentally subtract returns/URD.
- **Recommended fix:** Point `mobile.cjs` `/api/dashboard` to the corrected v2 owner payload (`DASH-01`–`DASH-04`), render metal-split stock, money collected strip, closing status badge, and read-only alert counts on `mobile.html` Home, and make all Home tiles tappable.
- **Simpler alternative (if any):** Reuse `dayBook` + metal-grouped `stock` summary on `mobile.html` Home and make the 4 tiles tap to `sales`, `stock`, `daybook`, and `outstanding`.
- **Effort:** S–M
- **Dependencies:** `DASH-02`, `DASH-03`, `DASH-04`, `DASH-05`.
- **Required regression test:** Extend `test/mobile.cjs` to assert `/api/dashboard` splits metals, deducts returns, matches `dayBook` cash/bank, and rejects `staff` role (per `DASH-05`).

---

### DASH-12 — `MisReports.tsx` & `reports.mis` have N+1 SQLite query compilation, unbounded tables, swallowed errors, and hardcoded FY start
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** MIS & Scheme Reports (`api.cjs`, `MisReports.tsx`)
- **User roles affected:** Owner, Accountant
- **Severity:** P2
- **Verification status:** Verified-source
- **Description:**
  1. **N+1 SQL compile per sold row:** `api.cjs:5779` executes `db.prepare('SELECT CAST(julianday(?) - julianday(?) AS INTEGER) d').get(r.bill_date, r.entry_date)` inside `sold.filter(...).map(...)` for every sold item — 5,000 sales in an FY compile and run 5,000 SQLite statements on every filter change (when JS date arithmetic or a single SQL `CAST` in the main `SELECT` costs zero extra queries).
  2. **Unbounded `nonMoving` & redundant `exportData()` calls:** `api.cjs:5706-5715` has no `LIMIT` or pagination on `nonMoving` (a 15,000-piece shop renders 15,000 `<tr>` nodes), and `MisReports.tsx:174,178,182` invokes `exportData()` inside render for headers, rows, and every cell's `formatValue()`!
  3. **Swallowed errors (`M18` still open):** `MisReports.tsx` never renders `rep.error` for either `Mis` or `SchemeReports`, so a failed IPC call spins or displays `"Nothing to show"`.
  4. **Hardcoded FY start:** `MisReports.tsx:33-37` computes `fyStart()` from April 1 instead of reading `company.fy_start` / `company.fy_end` (`schema.sql:19-20`), and uses `new Date(iso)` without explicit UTC/local guard.
- **Repro steps:** Inspect `api.cjs:5779` and `MisReports.tsx:33-37,94,174-184,263`.
- **Expected:** Compute `days_held` in SQL (or JS `dayDiff`) in 1 query; memoize or derive table rows outside the cell loop; paginate/limit large MIS tables; surface `rep.error`; read FY bounds from `company` (falling back to Apr 1).
- **Actual:** N+1 `db.prepare` inside `.map()`, repeated `exportData()` calls per cell, silent error swallowing, hardcoded FY.
- **Evidence:** [api.cjs:5706-5715,5779](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L5779); [MisReports.tsx:33-37,94,174-184,263](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/MisReports.tsx#L174-L184).
- **Root cause:** Incremental additions to `reports.mis` and `MisReports.tsx` without query profiling or shared error/FY helpers.
- **Files:lines:** `electron/api.cjs:5706-5715,5779`; `src/pages/MisReports.tsx:33-37,94,174-184,263`.
- **Business impact:** Sluggish UI on multi-year shops; silent blank screens if an error occurs; mismatch if a shop configures a non-standard FY in `company`.
- **User impact:** Noticeable UI freeze when changing MIS date ranges or opening Non-Moving Items on large inventories.
- **Recommended fix:** Compute `days_held` directly in the `sold` SQL query (`CAST(julianday(s.bill_date) - julianday(ts.entry_date) AS INTEGER)`), memoize `exportData` via `useMemo`, add pagination/limit + "showing N of M" to `nonMoving`, render `rep.error`, and derive `This FY` from `company.read()`.
- **Simpler alternative (if any):** Move `days_held` into SQL `SELECT` and compute `const spec = exportData()` once before `return` in `Mis()` (15-minute fix).
- **Effort:** S
- **Dependencies:** None.
- **Required regression test:** Seed 1,000 sold items and verify `reports.mis` executes a single query for `itemProfit` with exact `days_held` values and <50 ms runtime.

---

### DASH-13 — Unnecessary / incomplete KPIs (`customers` count, partial `Receivable`) and missing live Gold/Silver Rate Board
- **Reporting agent:** Agent 06 — Dashboard and Analytics Specialist
- **Module:** Dashboard (`Dashboard.tsx`, `DashboardV2.tsx`, `api.cjs`, `schema.sql`)
- **User roles affected:** Owner, Counter Staff, Accountant
- **Severity:** P3
- **Verification status:** Verified-source
- **Description:**
  1. **Unnecessary / low-signal metric:** `"Receivable"` shows `meta: "${data.customers} customers"` (`Dashboard.tsx:31`, `DashboardV2.tsx:54`) — total customer rows in CRM (`SELECT COUNT(*) FROM party WHERE party_type='CUSTOMER'`), NOT the count of customers who actually owe money! Showing `"34 customers"` under `"Receivable ₹0"` confuses the user.
  2. **Partial Receivable picture:** `"Receivable"` omits Supplier/Karagir advances or payables (`party_type IN ('SUPPLIER','KARAGIR')`), omits **Metal Receivable / Payable** (`metalOutstanding`: fine grams owed by/to customers & karagirs), omits **Gold Loan Principal + Accrued Interest** (`gold_loan`), and omits **Gold Saving Scheme Customer Liability** (`Gold Saving Scheme` account).
  3. **Unused `metal_rate` table (no Rate Board):** `schema.sql:1073-1079` defines `metal_rate` (`item_group_id`, `rate_date`, `rate_per_gm`), yet it is still never read or written anywhere in `electron/` or `src/` (first flagged in `docs/review-2026-09-23.md` §3.1/§3.7, also `FLOW-07`). Neither the Dashboard nor `SalesInvoice` displays today's 24K / 22K / 18K Gold and Silver rates, and stock cannot be valued at today's market bhav.
- **Repro steps:**
  1. Have 50 customers in CRM with only 3 owing money — `Dashboard.tsx` prints `"50 customers"` under `Receivable`.
  2. Search repo for `metal_rate` — only `schema.sql` and `backup.cjs` mention it.
- **Expected:** `"Receivable"` meta shows `"N debtors owing"` (alongside `"We owe suppliers ₹X"`, `"Karagir metal: X g"`, `"Gold Loans active: ₹X"`); Dashboard header/bar displays today's live Rate Board (editable by Owner/Manager) and stock market value alongside cost value.
- **Actual:** Displays total CRM count under Receivable, hides Supplier/Karagir/Loan/Scheme exposure, and has no Rate Board.
- **Evidence:** [Dashboard.tsx:29-31](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/src/pages/Dashboard.tsx#L29-L31); [api.cjs:7092-7110](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/api.cjs#L7092-L7110); [schema.sql:1073-1079](file:///C:/Users/Kaushal%20Rajput/Downloads/jewelery-dashboard-main%20%281%29/jewelery-dashboard-main/electron/schema.sql#L1073-L1079). (Cross-ref `FLOW-07`, `H3`, `M21`.)
- **Root cause:** `reports.dashboard()` used a quick `COUNT(*)` on `party` and `metal_rate` was never wired to UI/IPC.
- **Files:lines:** `electron/api.cjs:7092-7110`; `electron/erp.cjs:129-139`; `src/pages/Dashboard.tsx:29-31`; `electron/schema.sql:1073-1079`.
- **Business impact:** Owner cannot see net shop exposure (money + gold owed vs payable + gold loans + GSS deposits) or stock value at today's bullion price; counter staff lack an authoritative daily rate board.
- **User impact:** Ambiguous `"N customers"` label; repetitive manual rate entry on bills.
- **Recommended fix:** Replace `customers` count with `debtorCount` (`COUNT` where `bal > 0.009`), add `payable` (`Suppliers`), `karagirGoldHeld`, `goldLoansActive`, and `gssLiability` tiles for Owner/Accountant, and wire `metal_rate` CRUD + Dashboard Rate Strip.
- **Simpler alternative (if any):** Fix `debtorCount` in SQL immediately (`S`), then wire `metal_rate` (`M`).
- **Effort:** M
- **Dependencies:** `FLOW-07` for billing rate-board defaults; `H3` decision for clean customer metal receivables.
- **Required regression test:** Seed 10 customers where 2 have `bal > 0` and 1 supplier has `bal < 0`; assert `debtorCount === 2` and `payable` reflects supplier credit.

---

## 3. Role-Based Dashboards, Wireframes & API Mapping (`DASH-14` — Recommendation)

- **ID:** `DASH-14` | **Reporting agent:** Agent 06 | **Module:** Dashboard & Role Workspaces | **User roles affected:** Owner, Counter Staff, Accountant | **Severity:** P4 | **Verification status:** Recommendation
- **Description / Rationale:** A single generic dashboard cannot serve an Indian jewellery shop owner, a counter salesman, and an accountant without either hiding vital owner controls or leaking confidential costs/profits to staff. Below are concrete post-login wireframes per role, mapping every tile to an existing IPC method or explicitly marking **`needs new query`**.
- **Chart Discipline:** **Zero decorative charts are proposed.** Every operational decision below (collecting cash vs credit, unlocking closing, chasing overdue orders/loans/schemes, replenishing low stock) is served faster and more accurately by tabular exception lists, KPI strips with signed deltas, and horizontal proportion indicators (e.g., Cash/UPI/Card/Credit bar). The *only* candidate visual worth considering later is a **7-day Sales vs Collections mini bar** for the Owner if credit slippage becomes chronic — omitted below until needed.
- **Files:lines:** `src/App.tsx`, `src/pages/Dashboard.tsx` / `DashboardV2.tsx`, `electron/auth.cjs`, `electron/main.cjs`, `electron/api.cjs`, `electron/erp.cjs`.
- **Effort:** L | **Dependencies:** `DASH-01`–`DASH-13`.
- **Required regression test:** Role-matrix UI + IPC test verifying each role sees only its designated tiles/routes and all numbers foot to `Day Book` / `Outstanding` / `Closing`.

### 3.1 Owner Dashboard (Desktop + Mobile Parity)
**What the Owner sees right after login:** Today's real cash & trade health, metal-by-metal inventory & valuation, working capital exposure (receivables/payables/loans/schemes), and an actionable exception queue.

```text
+---------------------------------------------------------------------------------------------------+
| OWNER DASHBOARD   [Today v] [Yesterday] [This Week] [This Month] [This FY]   Rates: 24K ₹X | 22K ₹Y |
+---------------------------------------------------------------------------------------------------+
| [!] SECURITY/HEALTH: Default admin password active (Change) | Last Drive Backup: 14h ago          |
+---------------------------------------------------------------------------------------------------+
| ROW 1: TODAY'S TRADE & MONEY PULSE (Click any tile -> filtered Day Book / Sales / Returns)        |
| +----------------------+ +----------------------+ +----------------------+ +----------------------+ |
| | NET SALES TODAY      | | COLLECTED TODAY      | | OLD GOLD (URD) IN    | | CASH & BANK NOW      | |
| | ₹ 4,85,200.00        | | ₹ 3,92,000.00        | | 18.450 g fine        | | Cash: ₹ 1,42,500.00  | |
| | 6 COM · 1 ESM        | | Cash 1.4L | UPI 2.5L | | ₹ 1,38,375 (Bills+1) | | Bank: ₹ 18,20,000.00 | |
| | Gross 5.1L − Ret 25k | | + Order Adv ₹ 20,000 | | Safe URD: 64.200 g   | | Close: YESTERDAY OPEN| |
| +----------------------+ +----------------------+ +----------------------+ +----------------------+ |
|                                                                                                   |
| ROW 2: STOCK IN HAND BY METAL (Never mixed; Shelf vs Held/Away; Cost + Market Value)              |
| +--------------------------------------+ +--------------------------------------+ +---------------+ |
| | GOLD STOCK (Tagged + Bullion)        | | SILVER & PLATINUM                    | | LOOSE LOTS    | |
| | Shelf: 1,420.500 g fine (184 pcs)    | | Silver: 4,250.000 g fine (92 pcs)    | | Mani/Fuli:    | |
| | Loose Bullion: 112.000 g fine        | | Platinum: 34.200 g fine (4 pcs)      | | 480.000 g     | |
| | Held/Hallmark/Memo: 14 pcs (88.4 g)  | | Cost: ₹ 3,98,000 (3 uncosted)        | | (12 lots)     | |
| | Cost: ₹ 1.08 Cr | Bhav: ₹ 1.19 Cr    | |                                      | | Cost: ₹ 42k   | |
| +--------------------------------------+ +--------------------------------------+ +---------------+ |
|                                                                                                   |
| ROW 3: WORKING CAPITAL & COMMITMENTS (Click -> Outstanding / Gold Loans / Schemes)                |
| +----------------------+ +----------------------+ +----------------------+ +----------------------+ |
| | WE ARE OWED (DR)     | | WE OWE (CR)          | | GOLD LOANS ACTIVE    | | GOLD SCHEMES (GSS)   | |
| | Cust ₹ 6,40,000 (14) | | Supp ₹ 4,10,000 (5)  | | Principal ₹ 8,50,000 | | Deposit ₹ 11,20,000  | |
| | Karagir: 42.300 g Au | | Metal Cr: 12.000 g   | | Interest Due: ₹ 28k  | | 38 active · 6 overdue| |
| +----------------------+ +----------------------+ +----------------------+ +----------------------+ |
|                                                                                                   |
| ROW 4: ACTIONABLE ATTENTION QUEUE (One-click filtered drill-down or inline action)                |
| [ 2 Open Approvals -> ]  [ 3 Overdue Orders -> ]  [ 2 Karagir Overdue -> ]  [ 4 Repairs Overdue -> ]|
| [ 5 Low Stock Items -> ] [ 6 GSS Dues / 2 Maturing -> ] [ 2 Overdue Loans -> ] [ 1 Unclosed Day -> ]|
|                                                                                                   |
| ROW 5: QUICK ACTIONS & RECENT BILLS (Read-only preview on click; Edit only with confirm)          |
| [F2 New Sale] [F4 Receipt] [F5 Order] [Daily Closing] [Update Today's Rates]                      |
| Recent Bills: COM-142 | 30/Nov | Asha Patel | ₹ 75,600 (Paid) | COM-141 | ...                     |
+---------------------------------------------------------------------------------------------------+
```

**Owner Tile → API Mapping:**
| Tile / Widget | API Method / Source | Notes |
|---|---|---|
| Period Selector (`Today`..`This FY`) | `company.read` + **`needs new query`** | `dashboardV2` needs `{ from, to }` range support (not single `business_date`) + local `today()` fix (`DASH-04`). |
| Live Rate Strip (24K / 22K / Silver) | **`needs new query`** (`metalRate.latest/save`) | `metal_rate` table exists in `schema.sql:1073` with zero API methods today. |
| Security / Backup Health Banner | `auth.status` + `gdrive.status` | Already exists (`defaultPassword`, `lastBackup`); add local backup timestamp. |
| Net Sales Today (COM vs ESM, Gross − Ret) | **`needs new query`** (extend `erp.dashboardV2`) | Must subtract `sale_return`, split `gst_not_required` / `prefix='ESM'`, cap `monthSales <= to`. |
| Collected Today (Cash / UPI / Card + Order Adv) | **`needs new query`** (extend `erp.dashboardV2` + `sale_payment`) | Aggregate `sale_payment`, `sale.amount_received`, `voucher` (`RECEIPT`), `order_booking.advance_amount`, less `sale_return.refund_amount`. |
| Old Gold (URD) In & Safe URD | `reports.oldGold` / **`needs new query`** | Reuse `sale_urd` + `urd_bill` today + `loose_stock WHERE is_urd=1`. |
| Cash & Bank Now + Close Status | `reports.dayBook` (`accounts`) + `closing.list` | Reuse `dayBook.accounts` + check yesterday/open `closing_session`. |
| Stock in Hand by Metal (Shelf vs Held + Cost/Bhav) | **`needs new query`** (extend `reports.stock` / `dashboardV2`) | Group `tag_stock` by `item_type` + `stock_hold`, `loose_stock` by `(metal, is_urd)`, `item_stock`, cost + `metal_rate` value. |
| We Are Owed / We Owe (Money + Karagir Metal) | `reports.outstandingList` + `karagir.ledger` | Already exists (`debtorTotal`, `creditorTotal`, `karagir` outstanding); add summary mode so full rows aren't needed. |
| Gold Loans Active & Interest Due | `goldLoans.list({ status: 'ACTIVE' })` | Already exists (`principal_outstanding`, `interest_due`, `display_status === 'OVERDUE'`). |
| Gold Schemes (GSS) Liability & Overdue | `gss.accounts({ closed: 0 })` + `reports.schemeReport` | Already exists (`overdue_count`, `paid_amount`); add maturity-in-7d filter. |
| Attention Queue (8 badges) | `approvals.list`, `reports.orderTracking`, `repairs.list({ overdue: 1 })`, `reports.reorder`, `hallmark.list`, `parked.list`, `closing.list`, `goldLoans.list`, `gss.accounts` | Consolidate into one fast SQL summary call (`needs new query` wrapper) so Dashboard doesn't fire 9 IPC calls on boot. |
| Recent Bills | `sale.page({ pageSize: 8 })` | Already exists; click opens read-only detail modal/view first. |

---

### 3.2 Counter Staff Dashboard (`role === 'staff'` / `'manager'`)
**What Counter Staff see right after login:** Today's board rates, fast billing & parked drafts, today's customer pickups (orders/repairs/reservations), and low-stock flags — **with zero purchase costs, zero profit margins, zero P&L/Balance Sheet, and zero payroll**.

```text
+---------------------------------------------------------------------------------------------------+
| COUNTER WORKSPACE   Signed in: Ravi (Staff)   Today: 30/Nov/2026   Rates: 22K ₹6,850/g | Sil ₹95/g|
+---------------------------------------------------------------------------------------------------+
| QUICK COUNTER ACTIONS                                                                             |
| [ F2 New Sales Invoice ]  [ Resume Parked Bill (2) ]  [ F4 Receive Payment ]  [ F5 New Order ]    |
| [ Old Gold Purchase ]     [ New Repair Intake ]       [ F7 Add Tag ]          [ F8 New Customer ] |
+---------------------------------------------------------------------------------------------------+
| ROW 1: MY COUNTER SNAPSHOT TODAY (No shop-wide P&L, no cost rates, no monthly owner turnover)      |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
| | PARKED BILLS TO RESUME    | | DUE FOR PICKUP TODAY/SOON | | TODAY'S COUNTER BILLS             | |
| | 2 Drafts waiting          | | 2 Orders due today        | | 6 Bills created today             | |
| | (Click to resume in F2)   | | 1 Repair READY for pickup | | 1 Return processed                | |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
|                                                                                                   |
| ROW 2: COUNTER QUEUE — ORDERS, REPAIRS & RESERVATIONS DUE (Click row -> open record)              |
| +---------------------------------------------------------------+ +-----------------------------+ |
| | DUE / OVERDUE CUSTOMER COMMITMENTS                            | | TAG & STOCK ALERTS          | |
| | [OVERDUE] ORD-088 · Meena Shah · Bangle · Due 28/Nov (Issued) | | Reorder Short: 5 items      | |
| | [TODAY]   ORD-094 · Raj Verma  · Chain  · Due 30/Nov (Ready)  | | Expiring Holds: 1 tag today | |
| | [READY]   REP-041 · S. Joshi   · Ring polish (Call customer)  | | Unprinted Tags: 12 labels   | |
| +---------------------------------------------------------------+ +-----------------------------+ |
|                                                                                                   |
| ROW 3: RECENT BILLS TODAY (Read-only view / Reprint / WhatsApp share; no historical editing)      |
| Bill No | Time/Date | Customer | Mode | Amount | Actions                                          |
| COM-142 | 30/Nov    | Asha P.  | UPI  | ₹75,600| [Print] [WhatsApp]                               |
+---------------------------------------------------------------------------------------------------+
```

**Counter Staff Tile → API Mapping:**
| Tile / Widget | API Method / Source | Notes |
|---|---|---|
| Today's Gold/Silver Board Rate | **`needs new query`** (`metalRate.latest`) | Read-only for `staff`; editable by `owner`/`manager`. |
| Parked Bills to Resume | `parked.list({ status: 'PARKED' })` | Already exists (`parkedBills.cjs`); click opens `sales.new` with `{ openParked: true }`. |
| Due / Overdue Customer Commitments | `reports.orderTracking` + `repairs.list({ status: 'OPEN' })` | Already exists; filter in SQL/UI to `overdue || remaining_days <= 2` and `status === 'READY'`. |
| Tag & Stock Alerts (Reorder / Expiring Holds / Unprinted Tags) | `reports.reorder` + `tagStock.list` (`printed: 0`) + **`needs new query`** (expiring holds) | `reorder` & `tagStock` unprinted filter already exist; add `stock_hold` expiring within 24h query. |
| Today's Counter Bills (Print / WhatsApp) | `sale.page({ from: today, to: today })` | Already exists; restrict click to read-only / reprint / WhatsApp for `staff` (`ARCH-02`). |
| Daily Cash Count Shortcut (End of Shift) | `closing.open` / `closing.saveCounts` / `closing.submit` | Accessible via `Daily Closing` nav; `Approve & Lock` / `Reopen` hidden for `staff` (`DASH-10`). |

---

### 3.3 Accountant Dashboard (`role === 'accountant'` — proposed new role in `auth.cjs`)
**What the Accountant sees right after login:** Reconciliation status (Daily Closing + UPI/Card settlements), Cash & Bank movement, GST output vs input readiness & exceptions, Receivables/Payables, and Trial Balance / Changeover health — **without destructive stock/delete/user-management rights**.

```text
+---------------------------------------------------------------------------------------------------+
| ACCOUNTANT WORKSPACE   Period: [This FY: 01/Apr/2026 – 30/Nov/2026 v]   [Today] [This Month] [FY] |
+---------------------------------------------------------------------------------------------------+
| ROW 1: RECONCILIATION & CLOSE STATUS (Click -> Daily Closing / Match Settlement)                   |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
| | DAILY CLOSING BACKLOG     | | UNMATCHED DIGITAL (UPI/CC)| | TRIAL BALANCE & BOOKS HEALTH      | |
| | Today: DRAFT (Var ₹ 0)    | | 4 receipts pending match  | | Trial Balance Diff: ₹ 0.00 (OK)   | |
| | 2 prior days NOT LOCKED   | | Total: ₹ 1,84,500.00      | | Uncosted Stock: 14 pcs (Fix cost) | |
| | (28/Nov, 29/Nov)          | | [Match Settlements ->]    | | [Accounting Books ->]             | |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
|                                                                                                   |
| ROW 2: CASH, BANK & TAX POSITION (Period-to-date & As-on)                                         |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
| | CASH & BANK BALANCES      | | GST SUMMARY (THIS MONTH)  | | RECEIVABLES & PAYABLES            | |
| | Cash Drawer: ₹ 1,42,500   | | Output Tax: ₹ 1,62,400    | | Debtors (Cust): ₹ 6,40,000 (14)   | |
| | SBI Bank:    ₹ 14,10,000  | | Input ITC:  ₹   94,200    | | Creditors (Supp): ₹ 4,10,000 (5)  | |
| | HDFC Card:   ₹  4,10,000  | | Net Payable: ₹ 68,200     | | TCS/TDS Payable: ₹ 12,400         | |
| +---------------------------+ +---------------------------+ +-----------------------------------+ |
|                                                                                                   |
| ROW 3: COMPLIANCE & AUDIT EXCEPTIONS (Zero-noise list — only items needing action)                |
| * 3 B2B / >₹2L bills missing valid GSTIN or Place-of-Supply State          [Open GST Reports ->]  |
| * 2 Draft/Stale Daily Closes needing review & lock                         [Open Daily Closing ->]|
| * 14 IN_STOCK tags have Purchase Rate = ₹0 (distorts P&L / Stock Value)    [Open Stock Report ->] |
| * 1 Purchase invoice has unallocated/untallied metal (18.400 g pending)    [Open Purchase ->]     |
+---------------------------------------------------------------------------------------------------+
```

**Accountant Tile → API Mapping:**
| Tile / Widget | API Method / Source | Notes |
|---|---|---|
| Daily Closing Backlog | `closing.list` | Filter `status IN ('DRAFT','SUBMITTED')` — already exists (`closing.cjs:91`). |
| Unmatched Digital (UPI/Card) | **`needs new query`** (extend `closing.nonCash`) | Today `closing.nonCash` only checks 1 `business_date`; needs a multi-day pending settlements query (`amount - matched > 0.004`). |
| Trial Balance & Uncosted Stock Health | `reports.trialBalance` + `reports.reconcile` (`uncostedPieces`) | Already exists (`api.cjs:6687`). |
| Cash & Bank Balances (all accounts) | `reports.dayBook` (`accounts`) | Already exists (`api.cjs:6474`); surface all Cash/Bank accounts, not just 2 hard-coded in `CashBook` (`M3`). |
| GST Summary + TCS/TDS | `reports.gstSummary` + `reports.tcsTds` | Already exists (`api.cjs:6900+`); note `C3`/`C4` GST credit/debit note alignment (`REPORTS-AUDIT.md`). |
| Receivables & Payables | `reports.outstandingList` | Already exists; add `as_on` date filter (`H21`). |
| Compliance & Audit Exceptions | **`needs new query`** (B2B invalid GSTIN/state) + `purchase.openForTagging` + `reports.stock` (`uncosted`) | `purchase.openForTagging` & `uncosted` exist; B2B GSTIN/blank-state check is a lightweight SQL query on `sale` + `party`. |

---

## 4. Severity-Sorted Summary Table

| ID | Severity | Status | Module | Title | Effort |
|---|---|---|---|---|---|
| **DASH-01** | P1 | Verified-source | Dashboard (`DashboardV2.tsx`, `App.tsx`, `erp.cjs`) | `DashboardV2.tsx` is unrouted dead code, crashes on render (`d.alerts?.length.filter`), breaks grid CSS, and miscomputes money tiles | M |
| **DASH-02** | P1 | Verified-source | Dashboard & Mobile (`api.cjs`, `Dashboard.tsx`, `mobile.html`) | `"Stock in Hand"` mixes Gold + Silver + Platinum fine grams, omits loose/URD stock & valuation, and counts held/away pieces | M |
| **DASH-03** | P1 | Verified-source | Dashboard & Mobile (`api.cjs`, `erp.cjs`, `calc.cjs`) | `"Today's Sales"` & `"This Month"` ignore returns, mix GST/estimates/credit/URD, and lack an upper date bound | S–M |
| **DASH-04** | P1 | Verified-source | Backend Date Helper (`api.cjs`, `erp.cjs`) | UTC vs Local (IST) `today()` mismatch hides today's KPIs between 00:00 and 05:30 AM and skews day counts | S |
| **DASH-05** | P1 | Verified-source | Role Views & Access (`App.tsx`, `main.cjs`, `mobile.cjs`, `auth.cjs`) | No role-based views or analytics gating: counter staff see Owner P&L, cost margins, and LAN mobile owner reports | M |
| **DASH-06** | P1 | Verified-source | Approvals & Drill-Down (`App.tsx`, `Orders.tsx`, `approvals.cjs`) | Pending Approvals UI is completely missing (404 route) and `DashboardV2` alert drill-downs drop filter params | M |
| **DASH-07** | P1 | Verified-source | MIS & Scheme Reports (`api.cjs`, `MisReports.tsx`) | `reports.mis` still ignores `sale_return` (`C5` unfixed) and `SchemeReports` formats rupee `'Per Period'` as grams (`M14` unfixed) | M |
| **DASH-08** | P2 | Verified-source | Dashboard Alerts (`Dashboard.tsx`, `erp.cjs`, `api.cjs`) | Dashboard lacks critical jewellery exception reporting (low stock, GSS dues, gold loan overdue/interest, overdue repairs, unclosed cash, missing HUID, default password, backup) | M |
| **DASH-09** | P2 | Verified-source | Filters & Drill-Down (`Dashboard.tsx`, `MisReports.tsx`, `mobile.html`) | Missing date/FY filters and weak or unsafe drill-down (Recent Bills opens editable invoice; MIS rows & Mobile tiles inert) | M |
| **DASH-10** | P2 | Verified-source | Daily Closing (`DailyClosing.tsx`, `closing.cjs`) | `DailyClosing.tsx` exposes owner-only lock/reopen/match buttons to staff and hides prior unclosed days / T+1 digital settlements | S–M |
| **DASH-11** | P2 | Verified-source | Mobile Owner View (`mobile.cjs`, `mobile.html`) | Mobile owner view serves v1 `reports.dashboard()` and lacks cash/metal/closing/alert clarity | S–M |
| **DASH-12** | P2 | Verified-source | MIS Performance & UX (`api.cjs`, `MisReports.tsx`) | `reports.mis` has N+1 SQLite compile per sold row, unbounded `nonMoving`, swallowed errors (`M18`), and hardcoded FY start | S |
| **DASH-13** | P3 | Verified-source | Dashboard KPIs & Rates (`Dashboard.tsx`, `api.cjs`, `schema.sql`) | Misleading `"N customers"` under Receivable, partial exposure view, and unused `metal_rate` board | M |
| **DASH-14** | P4 | Recommendation | Role Dashboards & Wireframes | Role-tailored Dashboards (Owner, Counter Staff, Accountant) with ASCII wireframes & API mapping | L |

**Counts by severity:** `P0`: **0** · `P1`: **7** (`DASH-01`–`DASH-07`) · `P2`: **5** (`DASH-08`–`DASH-12`) · `P3`: **1** (`DASH-13`) · `P4`: **1** (`DASH-14`) — **Total: 14**.
