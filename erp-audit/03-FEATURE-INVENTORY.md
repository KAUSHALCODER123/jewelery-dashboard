# 03 — Feature Inventory

Status: **Working** (exists, no open P1) · **Working w/ defects** (open P1/P2, backlog ID) · **Partial** · **Built but not wired** · **Missing**. Based on source review + agent runtime tests; status ≠ "fully verified in the UI" (Electron UI was not driven end-to-end — see 17).

## Roles and permissions (electron/auth.cjs, main.cjs)
| Role | Can do | Notable gaps |
|---|---|---|
| owner | everything incl. `permanent_delete`, `manage_users`, `restore_backup`, `manage_settings`, `approve_request` | default admin/admin (B-10) |
| manager | daily + selected sensitive ops | — |
| staff | `daily`: all unmapped channels — incl. editing saved bills, rate master save, tag edits (B-09) | no read-only role; no accountant role (DASH-05) |
Legacy `cashier` is migrated to `staff` (auth.cjs:45,98).

## Modules
| Module | Screen | Status | Backlog |
|---|---|---|---|
| Login / users / roles | Login, Users | Working w/ defects | B-10, B-09 |
| Dashboard | Dashboard (live), DashboardV2 (unrouted) | Working w/ defects / Built but not wired | C-02, C-04, B-07 |
| Daily closing, locks | DailyClosing, doclock.cjs | Working | — |
| Sales invoice (tag, loose, URD, split pay, loyalty, GSS redeem, park) | SalesInvoice | Working w/ defects | B-01, B-03, B-05, B-06, B-12, C-01, C-06 |
| Sales register | SalesList | Working w/ defects | C-12 (500 cap) |
| Returns (sale/purchase) | Returns | Working w/ defects | B-04, B-11 |
| Old gold purchase / report | OldGold, OldGoldReport | Working | — |
| Purchase (tagged, loose, mixed) | Purchase | Working | — |
| Receipts / payments | Receipts | Working w/ defects | C-05 |
| Orders / custom design | Orders | Working w/ defects | B-02, B-16 |
| Karigar job work | JobWork | Partial (no issue↔receipt matching) | C-11 |
| Refining | Refining | Working | — |
| Gold saving scheme | Schemes | Working | (B-07 dates) |
| Gold loans / girvi | GoldLoans | Working | (B-07 interest date) |
| Tag & barcode / labels | TagStock, print/barcode.ts | Working w/ defects | C-08, B-15 |
| Stock report / verification | StockReport, StockCheck | Working w/ defects | C-12, B-13 |
| Reservations / memos, repairs, hallmarking (HUID), catalogue | respective pages | Working (HUID not unique, DB-06) | — |
| Branches & stock transfer | Branches | Working w/ defects | C-10 |
| Ledger/khata, outstanding, day book, cash book, books, MIS | respective pages | Working; ledger is sub-ledger only | C-09, DASH-07 |
| GST reports (GSTR-1 style) | GstReports | Working; no portal JSON | GAP-04 |
| Staff & payroll | StaffPayroll | Working | — |
| Settings, invoice layout editor | Settings, InvoiceLayoutEditor | Working | — |
| Local backup / restore / clear entries | Settings → backup | Working w/ defects | B-17, D-01 |
| Google Drive daily backup | GoogleDrive | **Built but not wired** | B-08 |
| Mobile owner view (LAN) | MobileAccess, mobile.cjs | Working w/ defects | B-14 |
| WhatsApp / SMS / email share | share.tsx, main.cjs | Working w/ defects | C-14 |
| Daily metal rate board | `metal_rate` table | **Built but not wired** | C-03 |
| Weighing scale, UPI QR, Tally XML, e-invoice | — | Missing | P4 |
| Auto-update, licensing, code signing, crash log | — | Missing | C-17, D-04 |

## Duplicated / abandoned
- `main.cjs` at repo root duplicates `electron/main.cjs` (D-02).
- `src/lib/calc.ts` duplicates `electron/calc.cjs` ("KEEP IN SYNC" comment) (ARCH-12).
- `DashboardV2.tsx` imported, never routed (C-04). `metal_rate` table and `maybeAutoBackup` unused.
- No scheduled jobs run at all today (the only one, auto-backup, is unwired).
