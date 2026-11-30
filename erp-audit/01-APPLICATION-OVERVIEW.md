# 00 — App Map (shared context for all audit agents)

Repo root: `C:\Users\Kaushal Rajput\Downloads\jewelery-dashboard-main (1)\jewelery-dashboard-main`
Not a git repo.

## CORRECTION TO THE BRIEF
The brief says Tauri v2 + Drizzle. **The app is Electron 33 + React 18 + Vite 6 + better-sqlite3 with hand-written SQL.** There is no Tauri, no Rust, no Drizzle. Map the audit questions like this:
- "Tauri commands / IPC" → Electron `ipcMain.handle('group:method')` channels, exposed through `electron/preload.cjs` (`window.api.<group>.<method>`).
- "Tauri capabilities / allowlist / CSP" → `BrowserWindow.webPreferences`, preload surface, the `guard()` permission map, CSP (renderer + `electron/mobile.cjs`).
- "Drizzle migrations" → `electron/schema.sql` (CREATE TABLE IF NOT EXISTS) + in-code migrations in `electron/db.cjs`, `electron/item-mode-migration.cjs`, `migration_log` table.
- "cargo check/clippy" → N/A. Use `npx tsc --noEmit` (passes clean today; `strict:false`), `vite build`, and `node --check` on `.cjs`. No ESLint, no Vitest configured.
Product: **Parivar Jewellery ERP** v1.30.7, offline Windows desktop ERP for an Indian jewellery shop. Windows NSIS installer, per-user.

## Size / layout
- `electron/` main process (CommonJS): `main.cjs` (IPC registration, print, backup, WhatsApp), `api.cjs` (7,182 lines — ALL business logic + SQL, grouped objects: company, settings, itemType, itemGroup, design, branch, stockTransfer, rateMaster, item, tagStock, looseItem, looseStock, party, account, series, sale, urd, purchase, …), `calc.cjs` (authoritative money math), `db.cjs` (open/migrate, WAL, foreign_keys=ON), `schema.sql` (1,267 lines, ~75 tables), `auth.cjs` (users, roles, session), `approvals.cjs`, `audit.cjs`, `backup.cjs`, `gdrive.cjs`, `mobile.cjs` + `mobile.html` (LAN owner phone view), `closing.cjs`, `custody.cjs`, `hallmarking.cjs`, `repairs.cjs`, `staff.cjs`, `stockCounts.cjs`, `parkedBills.cjs`, `catalogue.cjs`, `inventory.cjs`, `availability.cjs`, `doclock.cjs`, `clipFile.cjs`.
- **A second `main.cjs` sits at repo root** (516 lines, near-duplicate of `electron/main.cjs`; `package.json` `main` points to `electron/main.cjs`). Flag drift.
- `src/` renderer: `App.tsx` (nav + routing by state, no router lib), `lib/calc.ts` (renderer copy of the math: "KEEP IN SYNC" with `electron/calc.cjs`), `lib/{ui,grid,format,export,printing,share,inventory,listNavigation,icons}`, `pages/*.tsx` (~45 screens), `print/*.ts` (invoice, purchase, urd, barcode, header, layout, templates).
- `test/*.cjs` ~80 Electron-driven scripts (`npm run test:all` chains them). Run via `electron ./test/x.cjs`; they are meant to use throwaway DBs. **Never touch the real DB at `%APPDATA%/<app>/data/parivar.db`; never run `npm run demo`.**
- Prior reviews already in repo (read, do not just repeat): `docs/review-2026-09-23.md` (owner's review of v1.26.5), `docs/REPORTS-AUDIT.md`, `docs/ERP-IMPLEMENTATION-PLAN.md`, `docs/VIDEO-SPEC.md`. Original spec = reverse-engineered "Manabh Jewellery Desktop ERP" demo. Verify whether earlier findings are fixed in v1.30.7 instead of assuming.
- `fuli-purchase-guide/` is an unrelated HyperFrames video project. Ignore. `release/`, `dist/`, `node_modules/` are build output.

## Screens (nav in `src/App.tsx`)
Overview: Dashboard (`Dashboard.tsx`, `DashboardV2.tsx`), Daily Closing.
Transactions: Sales Invoice (F2, `SalesInvoice.tsx` 1,545 lines), Sales Register, Returns, Old Gold Purchase, Purchase (F3), Receipts (F4), Orders (F5), Refining (F9), Gold Scheme (GSS), Gold Loans.
Stock: Stock Report, Stock Verification, Reservations/Memos, Repairs, Hallmarking, Catalogue.
Masters: Item Creation (F6), Tag & Barcode (F7), Customers (F8), Suppliers, Staff & Payroll.
Reports: Day Book, Old Gold Report, Ledger/Khata, Outstanding, Accounting Books, Cash Book & Registers, GST Reports, MIS & Scheme Reports, Branches & Transfer, Changeover Check.
Settings (company, GST, rate master, invoice layout, users, backup, Google Drive, mobile access). Login screen (`Login.tsx`), Users (`Users.tsx`).

## Core flows
1. **Counter sale**: F2 → pick/create customer → add line by tag/barcode scan or loose item → gross/stone/beads/net wt → purity → rate (rate_master, per item/group) → making (per-gram / % / flat via rate master) → wastage → hallmark charge → line total → GST 3% on goods(+making), CGST/SGST vs IGST by state → optional old-gold (URD) exchange deducted at fine wt × rate → split payments (cash/UPI/card/cheque/scheme) → save (stock deduction, ledger entries, loyalty) → print / PDF / WhatsApp. Bills can be parked (`parkedBills.cjs`).
2. **Old gold purchase (URD)**: customer → weigh, test touch/purity → fine wt × rate → voucher, optional melt/refine batch.
3. **Purchase from supplier / karigar**: purchase + allocation; karagir issue/receive with weight reconciliation (`karagir_issue`, `karagir_receive`); mixed/loose purchase; Refining (`refinery`).
4. **Returns/exchange**: `sale_return` (+items), `purchase_return`; stock re-entry; credit note.
5. **Orders / custom design**: `order_booking` + `order_item`, advance, URD on order, due dates.
6. **Gold saving scheme**: `gss_scheme`, `gss_account`, `gss_receipt`.
7. **Gold loans / girvi**: `gold_loan`, `gold_loan_payment`.
8. **Stock**: tag stock, loose stock pool, stock counts (`stock_count_*`), stock hold, custody events, transfers between branches, stock settlement, hallmark batches (HUID).
9. **Accounts**: vouchers, `ledger_entry`, day book, cash book, trial balance, GSTR-1 style reports, Daily Closing + payment settlement.
10. **Admin**: users/roles/permissions, approval requests, audit_event, backup/restore (local + Google Drive), mobile LAN web view, Changeover check (opening balances).

## Data model (key tables, `electron/schema.sql`)
Masters: company, settings, item_type, item_group(purity), design, item, category, item_alias, party (customer/supplier/karigar), account, branch, rate_master, voucher_series, app_user.
Stock: tag_stock (per-piece tag, weights, HUID), loose_stock, item_stock, stock_transfer(+item), stock_hold, custody_event, stock_count_session/expected/scan/resolution, stock_settlement, hallmark_batch/item/event, catalogue_batch.
Sales: sale, sale_item, sale_urd (old gold on bill), sale_payment, sale_metal, sale_return(+item), parked_bill, reservation, memo_doc, repair_job/event/attachment.
Purchase/metal: purchase, purchase_item, purchase_item_allocation, purchase_return(+item), urd_bill, refinery(+item), karagir_issue, karagir_receive, metal_entry.
Orders: order_booking, order_item, order_urd.
Schemes/loans: gss_scheme, gss_account, gss_receipt, gold_loan, gold_loan_payment.
Accounts: voucher, ledger_entry, metal_rate, closing_session/closing_count, payment_settlement, settlement_match.
Staff: staff_employee, staff_attendance, staff_payroll.
Control: audit_event, approval_request, migration_log, grid_pref.
Money is stored as REAL rupees (not integer paise); weights as REAL grams. Rounding helpers `r2/r3` in `calc.cjs` (`Math.round(x*100)/100`).

## IPC / DB boundary
- Renderer never touches SQLite. `window.api.*` (preload, contextIsolation on, nodeIntegration off, **sandbox:false**) → `ipcRenderer.invoke('group:method')` → `main.cjs registerIpc()` → `guard(channel,payload)` (role permission via `CHANNEL_PERMISSION`, default `'daily'`) → `stampIdentity` → `api.cjs` method → better-sqlite3 (synchronous, main process, single connection, WAL, foreign_keys ON, 45 `transaction` usages in api.cjs).
- Money math is computed in `electron/calc.cjs` on save (authoritative) and in `src/lib/calc.ts` for live preview (duplicate).
- Extra surfaces: `electron/mobile.cjs` embedded HTTP server on LAN for the owner's phone; Google Drive OAuth backup (`gdrive.cjs`); `shell.openExternal`, WhatsApp via URL/clipboard (`clipFile.cjs`, PowerShell script `clip-file.ps1`); print via hidden BrowserWindow (`print:html`, `print:pdf`, `print:pdfFile`); `file:saveText`, `file:reveal`; backup create/inspect/restore/clearEntries.
- DB path: `<userData>/data/parivar.db`. Bills for WhatsApp in `<userData>/bills`.
- Installer: electron-builder NSIS, `signAndEditExecutable:false` (unsigned). No auto-updater dependency in package.json.

## Build / verify commands that exist
`npx tsc --noEmit` (clean), `npm run build` (vite; writes `dist/` — build to a scratch dir with `--outDir`), `node ./test/parse.cjs`, `electron ./test/<name>.cjs`. No lint, no unit-test runner.
