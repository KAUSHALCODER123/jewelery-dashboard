# 22 — Changelog

## 2026-11-30 — Audit (no source changes)
- **No application source, test, schema or configuration file was modified.**
- Added audit artefacts only: `audit/` (first-pass reports 00–06) and `erp-audit/` (00–24, `_AGENT-RULES.md`, `_VERIFICATION-LEDGER.md`), plus agent probe scripts and logs under `erp-audit/evidence/`.
- Runtime tests ran only against throwaway databases in temp folders. The real shop database (`%APPDATA%/Parivar Jewellery ERP/data/parivar.db`) was not opened; `npm run demo` was not run. Vite builds went to scratch directories, not `dist/`.
- Phase 5 (fixes) has not started. Plan: `21-IMPLEMENTATION-PLAN.md`. Each fix will be logged here with backlog ID, files changed, regression test and result.
- Sol (GPT-6.2) final independent review written to `24-FINAL-REVIEW.md`; lead applied its corrections to 00, 20, 21, 23 and the verification ledger (B-04 → P0, re-graded scores, 5 new P1s, expanded approval list, e-invoice/e-way wording). Still no source changes.

## Phase 5 — fixes (branch `phase5-fixes`, baseline `f34aed0`)
Baseline suites: erp-audit/evidence/baseline/. `test/startup.cjs` fails 8/14 on the UNCHANGED baseline too (it inspects Electron's internal ipcMain handler map) — pre-existing, not a regression.

### P5-C backup/restore — merged 7fe92ca (commit 61f3786, Terra)
| ID | Change | Files | Regression test | Result |
|---|---|---|---|---|
| D-01 | `purchase_item_allocation` added to CLEAR_TABLES | electron/backup.cjs | test/backup.cjs, test/p5-backup.cjs | backup 37/38 → 38/38 |
| B-17 | Online backup API (`db.backup`) + read-only integrity/required-table check for manual, safety and Drive copies | backup.cjs, main.cjs, gdrive.cjs | p5-backup: snapshot valid while another connection holds a write txn | pass |
| C-21 | Restore: verified safety snapshot → staged copy on same volume → verify → swap → reopen; rollback on failure | backup.cjs, main.cjs | p5-backup: swap + interrupted restore | pass |
| B-08 | Main-process scheduler: local daily snapshot at startup + every 6 h, local-date names, 14-day retention; Drive `maybeAutoBackup` when connected; `backup:status` + Settings panel | backup-scheduler.cjs (new), main.cjs, Settings.tsx | p5-backup scheduler with injectable clock | p5-backup 11/11; gdrive 26/26; e2e 77/77; tsc clean |
Notes: restore/clear became async; test/backup.cjs updated accordingly (assertion "WAL cleared" replaced by "reopened"). Live Drive upload not exercised. `backup:status` needs a permission-map entry (P5-B).

### P5-A returns + stock transactions — merged 741ae78 (commit 8060a21, Terra)
| ID | Change | Files | Test | Result |
|---|---|---|---|---|
| B-04 (containment) | Return must reference the bill and customer the tag/line was sold on; credited goods+making capped at the stored sale line; cumulative loose qty and net weight capped, excluding the return being edited | electron/api.cjs (~4488) | test/p5-returns.cjs | wrong-bill / over-value / duplicate loose return accepted before → refused; 11/11 |
| B-15 | Tag delete removes opening posting + tag in one transaction | api.cjs (~857) | test/p5-stocktx.cjs (injected FK failure) | tag-without-inflow before → nothing committed |
| B-16 | Order → bill conversion: sale + metal transfer + status + link in one transaction; retry guard on linked sale; advance keeps its date | api.cjs (~3785) | p5-stocktx rollback + retry | committed sale before → rolled back; retry makes one sale |
Limitation: return rows don't store the original sale-line id and sale edits recreate lines, so B-04 matches a unique item on the linked bill and refuses ambiguous duplicates; legacy unlinked loose returns still allowed. Durable fix = owner decision (see below).

### P5-D money, dates, print — merged 514fcf2 (commit 2844b65, Terra) + lead fix
| ID | Change | Files | Test | Result |
|---|---|---|---|---|
| B-07 | `calc.localISODate()` replaces UTC `today()` for main-process business dates | calc.cjs, api.cjs, erp.cjs | p5-money (Kolkata 00:30 → 2026-12-01) | fail → pass |
| B-01 | One old-gold validator for sale bill and standalone URD; purity >100 refused ("percentage, not 916") | api.cjs (~2000) | p5-money | 916 accepted → refused; 91.6 ok |
| B-03, B-23 | Shared synchronous busy guard on Save/Save&New/Save&Print/PDF; Save&Print checks save result and lockReason | src/pages/SalesInvoice.tsx | none automated — **needs manual UI check** | — |
| B-05 | `calc.isIntraState()` shared by GST report, bill screen and both invoice formats; inter-state prints IGST | calc.cjs, api.cjs, invoice.ts, SalesInvoice.tsx | p5-money (report and print agree) | pass |
| B-06 | Invoice prints each sale_payment row (fallback to single mode when none) | invoice.ts | p5-money (₹20,000 cash + ₹30,000 UPI both printed) | pass |
| B-12 | Weight-based lines refuse non-finite, ≤0 or >₹10,00,000/g rate | api.cjs (~2217) | p5-money (0, −1, 'bad', 1000001) | pass |
| B-13 | Untagged-metal overdraw guard — **lead changed to an owner setting `block_untagged_overdraw`, default OFF** | api.cjs (~2474), test/p5-money.cjs | p5-money (off: sale allowed; on: refused, incl. two lines jointly) | 12/12 |
Why B-13 is off by default: with a hard block, order conversion (orderbooking), plain untagged counter sales (e2e, looseitem) and stockguards all failed — the app is designed to bill pieces whose metal was never booked into the loose pool. A hard block would stop the counter. Pre-existing loose-*item* lot guard is unchanged. No Settings toggle UI yet.

### Integration run after A + C + D (erp-audit/evidence/merge1/)
tsc clean · p5-backup 11/0 · p5-returns 11/0 · p5-stocktx 3/0 · p5-money 12/0 · backup 38/0 · returns 31/0 · auth 53/0 · loyalty 16/0 · stockguards 38/0 · splitpay 23/0 · gst 27/0 · orderbooking 29/0 · oldgold 62/0 · e2e 77/0 · looseitem 163/0 · looseflow 33/0.

### Integration fixes by lead after B merge (commits 72857ce, 3d6ed5f, LF fix)
- main.cjs conflict: `backup:status` routed through the default-password `handle()` gate.
- auth.cjs: default-password check cached against stored hash+salt (scrypt ~40 ms would otherwise run on every IPC call).
- B-12: weightwise lines exempt from rate>0 (rate is on the settlement row); settlement rates validated. Fixed weightwise 10/1→33/0, acstock 5/1→46/0.
- B-01: restored original `gross > 0` condition on net≤gross; sale bills enforce weight+purity only (weightwise and manual_urd_amount lines carry no per-line amount); standalone voucher unchanged.
- test/faults.cjs, test/erp-core.cjs await async restore/clear. api.cjs line endings restored to LF; `.gitattributes` added.
- Full run after merge: 38 suites, 0 failures (evidence/merge2/). `startup.cjs` fails identically on baseline.

### Sol Phase 5 code review — `25-PHASE5-CODE-REVIEW.md`: fix first, 11 MUST-FIX
Round 5.2 (Terra, worktrees):
- **P5.2-K** (912719a, merged): MF-3 restore staged through SQLite (source WAL included), verified + migrated on an isolated copy before closing live DB, move-aside swap with EPERM/EBUSY retry and rollback, always reopens; MF-9 retention keeps newest/current, mtime order, real-existence status, coalesced runs, Settings refresh; MF-10 custody-catalogue awaits clear. p5-backup 16/0, backup 38/0, gdrive 26/0, faults 31/0, erp-core 22/0, custody-catalogue 51/0, e2e 77/0. Open: persistent FS failure during rollback; real Windows lock / kill-mid-swap not exercised; restore not serialized against concurrent writes.
- **P5.2-R** (8afa187, merged): MF-1 saved return can't change source bill; unlinked return manager/owner only + audited; cumulative checks across all linked returns; **new rule: a sale with saved returns cannot be edited** (test/stockguards.cjs expectations flipped accordingly). MF-2 purity/fine/lot derived from sale line, weight and discounted-value caps, refund ≤ credit — **partial**: metal/classification come from the current item master (sale line doesn't store them) and credit is capped rather than fully re-derived with tax allocation. MF-11 invoiced orders refuse save/status change; Orders form read-only. returns 31/0, p5-returns 20/0, p5-stocktx 4/0, orderbooking 29/0, stockguards 39/0, karagir 37/0, e2e 77/0.
- **P5.2-U** (d80d72b, merged): MF-5 saved id kept before any PDF/WhatsApp/print step; per-draft `client_key` makes new-sale creation idempotent (additive `sale.client_key` + unique partial index). MF-6 rate rule follows the line's pricing mode (making-only/service/stone/diamond lines may have metal rate 0; per-piece needs a rate; weightwise cash settlement needs a rate; order conversion shares the rule). Raw old-gold purity validated before coercion. p5-money 18/0 and 13 related suites green. Manual check: cancel PDF dialog / failed print then retry → one bill.
- **P5.2-P** (7346e8e, merged): MF-4 saved-tag edits gated on every path (saveBatch with ids, updateRows, branch rename, stock-settlement edit); role/actor only from main-process session; strict in-transaction audit for sale edits (line + payment totals), rate save and remove. MF-7 staff get Stock Report and Day Book (any date) with cost/valuation stripped server-side (desktop + mobile); financial screens hidden for staff. MF-8 mobile refuses login/reads while admin/admin; desktop login returns `mustChangePassword`. p5-perms 106/0, mobile 68/0.
- **Lead integration fixes after round 5.2:**
  - Reverted P's `stockTransfer:save → edit_saved`: that method only creates transfers, so it would have stopped staff moving stock between branches (unapproved policy change). Transfers stay 'daily'; edits/removes remain gated.
  - Narrowed R's "bill with returns cannot be changed" to **staff only**; manager/owner can still correct such a bill (supported flow in test/books-orders.cjs). Restored the two original `works` expectations in test/stockguards.cjs that R had flipped.
  - test/locks.cjs: staff editing today's *unlinked* return now expects refusal (MF-1 policy).
  - test/shopmonth.cjs: owner session set; fixture used a non-existent `sale_id` field — corrected to `against_sale_id` (what the Returns screen sends); refund corrected to the return credit ₹171,886.40. The old ₹171,932.75 included the ₹45 hallmark + GST, which a return does not credit, and silently left the customer owing ₹46.35 — the new refund≤credit guard catches that.
- **Full run after round 5.2 (evidence/merge3/):** 58 suites, 0 failures; tsc clean. inventory-discovery prints PASS (no counter line), same as baseline.

## Sol round 5.2 re-review — `26-PHASE5-RE-REVIEW.md`: fix first (7 partial + 3 new)
### Round 5.3 (merged)
- **P5.3-R (932e044)**: MF-1 sale edits with returns — customer/returned line identity, qty/weight, price and purity protected for managers; staff refused. NEW-3 unlinked returns drop any client purchase lot.
- **MF-2 / NEW-1 (lead, 82949ee)** after two Terra attempts did not land it: linked sale returns valued by the server from the stored sale line (goods + stone + diamond + making × returned share × bill discount ratio; weightwise → rupee parts only, metal back as fine); GST at the bill's rate on cumulative returned value, capped at the bill's GST; tagged pieces whole at sold weights; negatives refused; cash refund ≤ cash received on the bill − earlier refunds (rest stays on khata); hallmark not credited (existing policy). New read-only `saleReturn.quote` (same code path) drives the Returns screen. counted-metal fail → PASS; p5-returns 29/0.
- **P5.3-S (c84cacf)**: NEW-2 staff billing keeps stone/diamond selling rates (only cost redacted; staff == owner totals test); MF-5 clean committed draft reused on retry; MF-6 service/flat hallmark lines, per-piece rates, negative settlements; MF-7 staff Sales Register entry.
- **P5.3-K (748dc04)**: MF-3 restore journal + startup recovery (never opens an empty DB while an aside copy exists), maintenance mutex across restore/clear/backups/Drive, writes refused during restore, sessions cleared after. p5-backup 23/0.
- **P5.3-H (e3d7a07, Hydrogen)**: MF-11 legacy DELIVERED orders (null sale_id) locked; `test/p5-upgrade.cjs` builds a v1.30.7 DB with the original code and opens it twice with the new code (client_key column/index, idempotent, integrity clean) 6/0.

## Phase A — dashboard (merged)
- **PA-1 (dedf5f3)** `electron/dashboard.cjs`: summary (net sales = gross − returns, estimates separate, month capped at today; collections by mode; old gold in; stock per metal with held/loose; cost & bhav value), attention queue, leakage, ageing, health; staff redaction server-side. pa-dashboard 39/0.
- **PA-2 (0f55f72)** daily bhav board: `metalRate.today/save/history` on `metal_rate`, audited, manager/owner save; RateStrip; once-a-day prompt; sale and old-gold line rate prefill (never overwrites typed rates). pa-rates 12/0.
- **PA-3 (f591b03)** role-based dashboard screen.
- **PA-4 (e45f32c, Hydrogen)** labels: Fine Wt, Jama/Naam, Rate (₹/g), GSTR-2B, card swipe.
- Lead integration: one `ratesFor()` (metal-rate.cjs) — today's entry + latest carried forward; dashboard values stock at latest rate of the metal's purest group; "missing" = nothing entered today (unpriced groups like Old Gold don't keep the prompt open).

### Full run after round 5.3 + Phase A (evidence/r53-full/)
All suites pass except two that fail identically on the untouched v1.30.7 baseline: `shopstress` (1 FY trial-balance check) and `startup` (8 Electron-internals checks). counted-metal, item-mode-migration, loose-quantity print PASS then hit the 300 s timeout because they never call app.exit (pre-existing). tsc clean, scratch build OK.
Open owner decision: hallmark charge refunded on returns? (currently not). Pending approvals badge routes to Settings (no approvals page yet).

## Sol round 5.3 + Phase A review — `28-ROUND53-PHASEA-REVIEW.md`: fix first, 9 MUST-FIX
### Round 5.4 (merged)
- **Returns MF-1..5 (lead, 7567df4):** weightwise cash-settled metal credited in rupees from `sale_metal`, rest back to the metal khata; loose rupee lines keep value; bills with returns accept paperwork-only edits (line values, totals, GST, payments frozen); making discount on making only, bill/loyalty discounts in proportion, cumulative per-line crediting so paise never over-credit; identity copied from the matched sold line, partial loose gross/stone proportional; `sale_return_item.sale_line_no` (additive) lets same-item lines return separately; cash refund ≤ cash legs received − earlier refunds. Returns screen sends sale_line_no, clears stale quotes, disables Save until the quote is valid. p5-returns 35/0.
- **P5.4-B (a14ad43):** automatic vs manual rate per line (`src/lib/ratePrefill.ts`), recomputed while automatic; board modal from latest rates, touched fields kept, date-bound save, midnight rollover refresh, prompt rechecked each minute. pa-prefill 8/0 (node).
- **P5.4-D (6d637b3) + lead:** collections reconcile to the ledger (advance off cash legs first — now ONE `calc.advanceOffLegs` shared by posting, Day Book and dashboard); estimate deposits shown separately; counted metal in `countedFineWt` (document lines; opening/adjustment entries without fine basis still excluded — open); checkout hold rule incl. expiry; bhav = newest quote with its basis shown; leakage counts real edits by actor; dashboard reloads after rate save. pa-dashboard 45/0.
- **P5.4-C (9f4f34e):** staff never receive purchase cost: audit snapshots and financial reads gated; staff purchase reads get a physical-goods projection (items/weights) for receiving and labelling; mobile supplier balances protected; channel classification in `29-STAFF-COST-CHANNELS.md`. **Creating/editing a priced purchase now needs manager/owner** (owner to confirm). p5-staffcost 67/0.
- Full run (evidence/r54-full/): all green except `shopstress` (fails identically on v1.30.7) and `startup` (pre-existing). tsc clean.

## Sol round 5.4 review — `30-ROUND54-REVIEW.md`: fix first, 5 MUST-FIX
### Round 5.5 (merged)
- **Returns MF-1..4 (2636c19):**
  - MF-1: bills with returns use an in-place paperwork-only edit path (contact details, salesman, manual no., due date updated and audited without re-posting). Header, ordered lines, split legs (including an emptied split), old gold, and weightwise metal settlement are compared against stored rows; any money/tax/settlement change is refused.
  - MF-2: `making_discount` is taken as stored (effective rupees, no longer double-counted with percentage). Cumulative taxable credit is capped at the bill's posted taxable less its hallmark share, trimming excess from the current return's largest lines.
  - MF-3: counted pieces (coins/bars) return by whole count with weights derived proportionally from count; `Returns.tsx` adds a `Pcs` column.
  - MF-4: refund caps follow posting — cash = cash order advance + cash legs remaining after `calc.advanceOffLegs`, bank = digital legs, each less earlier refunds of that kind. Added `refund_mode` (`Cash` | `Bank/UPI/Card`) on `sale_return` (additive column in `electron/db.cjs`) posted to the matching account, allowing walk-in UPI returns to be refunded and saved. `p5-returns` 41/0 (+6 cases).
- **P5.5-C (080db99, merged 929414b):** MF-5 — `looseItem:ledger` and `looseStock:ledger` project staff responses through `electron/movement-redaction.cjs` to physical weights/quantities, running balance, and document identity (managers/owners keep full rows); channel list updated in `29-STAFF-COST-CHANNELS.md`. `p5-staffcost` 94/0 (+27 assertions covering loose purchases, counted coins, mixed allocations, and label flow).
- Full run (`evidence/r55-full/`): 68 Electron suites run — 67 green (`p5-returns` 41/0, `p5-staffcost` 94/0, `counted-metal`, `item-mode-migration`, `loose-quantity`, `inventory-discovery` PASS); `shopstress` 38/1 (same FY trial-balance failure as v1.30.7 baseline). `node test/pa-prefill.cjs` 8/0, `node test/parse.cjs` 23/0, `tsc --noEmit` clean, scratch `vite build` clean, `git diff --check 2e5b2fd..HEAD -- electron src test` clean.

## Sol round 5.5 review — `31-ROUND55-REVIEW.md`: fix first, 3 MUST-FIX
### Round 5.6 (branch `phase5-fixes`)
- **MF-1 — Dual refund legs on a single return (`electron/db.cjs`, `electron/api.cjs`, `src/pages/Returns.tsx`):**
  - Added additive `sale_return.refund_cash` and `sale_return.refund_bank` columns (`REAL NOT NULL DEFAULT 0`); `saleReturn.read` normalizes legacy rows where both are `0` and `refund_amount > 0` from `refund_mode`.
  - `saleReturn.save` & `quote` accept both `refund_cash` and `refund_bank` (setting `refund_mode = 'Split' | 'Bank' | 'Cash'`, persisting both legs, validating each leg against its remaining tender cap and their sum against return credit, and posting separate `Cash Account` and `Bank Account` ledger lines while retaining backward compatibility with `{ refund_amount, refund_mode }`).
  - `Returns.tsx` replaces the single `Refund by` selector + `Refund now` field on Sales Returns with `Cash refund` and `Bank / UPI refund` inputs showing per-leg caps from `quote`.
- **MF-2 — Conserve piece count and fine metal across counted returns (`electron/db.cjs`, `electron/api.cjs`, `src/pages/Returns.tsx`):**
  - Customer side: `sale.read` includes `is_counted_metal`; `saleReturn.save` & `quote` allocate `gross_wt`, `stone_wt`, `net_wt`, and `countedFine` cumulatively by whole piece count (`cumPieces / soldQty`) and value by count share (`q / soldQty`), conserving `14.659 g` fine across successive 1-pc returns of 2 × 8 g @ 91.62% (`7.330 + 7.329`).
  - Supplier side: added additive `purchase_return_item.purchase_line_no`; `purchaseReturn.save` validates whole `qty`, normalizes linked counted lines cumulatively against `purchase_item` minus prior returns, passes `counted_fine` into `postCountedMetalStock` (honoring exact cumulative fine in `loose_stock`), and computes `untaggedFineOut` from `!is_loose && !is_counted_metal` lines only so counted metal is never double-deducted from untagged `loose_stock`.
  - `Returns.tsx` stores `is_counted_metal` and original line qty/weights on `pullBill`, scales `gross_wt`/`stone_wt`/`net_wt` when `Pcs` changes, locks weight fields on linked counted & tagged lines (and `Pcs` on tagged lines), and shows server-normalized weights from `quote`.
- **MF-3 — Keep bank refunds out of Day Book cash (`electron/api.cjs`, `src/pages/DayBook.tsx`):**
  - `reports.dayBook` computes `sales_return.refunded_cash` and `sales_return.refunded_bank` (legacy-compatible when `refund_cash = refund_bank = 0`) independently of `amt` and `refunded`.
  - `DayBook.tsx` reports `refunded_cash` in the Cash column, keeps full credit-note value (`amt`) in Credit, and shows `refunded_bank` separately on screen (`Bank / UPI refund: ₹...`) and in CSV/print export (`Sales Returns — Bank / UPI Refund`).
- **Verification (Round 5.6):** `test/p5-r56-returns.cjs` (0/6 before → 8/0 after), `p5-returns` 41/0, `returns` 31/0, `counted-metal` PASS, `daybook` 39/0, `books-orders` 71/0, `stockguards` 39/0, `shopmonth` 63/0, `splitpay` 23/0, `orderbooking` 29/0, `weightwise` 33/0, `p5-upgrade` 6/0, `pa-dashboard` 45/0, `p5-perms` 106/0, `p5-staffcost` 94/0, `oldgold` 62/0, `mobile` 70/0, `e2e` 77/0, `full` 150/0, `p5-review-regression` 106/0; `node test/pa-prefill.cjs` 8/0, `node test/parse.cjs` 23/0, `npx.cmd tsc --noEmit` clean, scratch `vite build` clean, `git diff --check` clean.

### Round 5.7 (branch `phase5-fixes`)
Addresses the two remaining MF-2 supplier blockers from `32-ROUND56-REVIEW.md`:
- **Purchase Return server quote & screen parity (`electron/api.cjs`, `electron/main.cjs`, `electron/preload.cjs`, `src/global.d.ts`, `src/pages/Returns.tsx`):**
  - Added `purchaseReturn.quote` (`purchaseReturn:quote` gated `view_financials` and exposed in preload/types), backed by `purchaseReturn.save({ ...p, quoteOnly: true })` so the screen receives server-normalized cumulative weights, `purity`, `wastage_pct`, `rate_per_gm`, per-line debit `goods`, GST, `total_amount`, and `fine_out` without mutating DB state.
  - `purchaseReturn.save` also falls back to `orig.wastage_pct` on non-counted linked lines and requires non-zero weight on unlinked counted purchase returns (`"enter both pieces and weight"`).
  - `Returns.tsx` (`ReturnModal`) now passes `metal` and `wastage_pct` from `pullBill`, quotes all purchase returns via `window.api.purchaseReturn.quote` (both linked and unlinked), displays server-normalized weights, purity, line debit amounts, metal fine out, and `total_amount`, shows quote errors inline, and disables Save until the quote resolves cleanly.
- **Historical counted purchase return detection & owner reconciliation (`electron/api.cjs`, `electron/main.cjs`, `electron/preload.cjs`, `src/global.d.ts`, `src/pages/Returns.tsx`):**
  - Added `purchaseReturnNeedsReconcile(db, pr)` flagging rows with duplicate untagged (`is_tagged = 0`) `loose_stock` deductions for counted metal or cumulative weight/fine mismatches against the linked `purchase_item`; attached `needs_reconcile` (`0 | 1`) to `purchaseReturn.list` and `purchaseReturn.read`.
  - When prior un-reconciled return(s) already consumed all `net_wt` on a linked counted purchase line, `purchaseReturn.save` / `quote` refuses with a clear owner-reconcile error (`"Reconcile the earlier purchase return as owner before returning the remaining N pc(s)."`).
  - Added owner-only `purchaseReturn.reconcile({ id })` (`purchaseReturn:reconcile` gated `manage_settings` in `main.cjs` + `session.require('manage_settings')` in `api.cjs`), respecting Daily Closing locks (`doclock.assertOpen`), re-saving inside `db.transaction` to normalize cumulative weights/fine and clear duplicate untagged `loose_stock` deductions, and writing strict before/after `audit_event` (`operation = 'reconcile'`).
  - `Returns.tsx` checks `window.api.auth.permissions()` (`role === 'owner'`), shows a `Needs reconcile` badge on flagged Purchase Returns, and provides an owner-only `Reconcile` button.
- **Verification (Round 5.7):** `test/p5-r56-returns.cjs` 10/0 (added 16.001 g -> 8.001 g / ₹51,560.21 + 8.000 g / ₹51,553.77 quote-vs-save parity, `wastage_pct`, and historical `1 pc / 16 g` + duplicate `loose_stock` reconcile, manager refusal, Daily Closing lock, audit event, and 2nd-pc conservation), `p5-returns` 41/0, `returns` 31/0, `daybook` 39/0, `books-orders` 71/0, `stockguards` 39/0, `shopmonth` 63/0, `splitpay` 23/0, `orderbooking` 29/0, `weightwise` 33/0, `loosepool` 10/0, `p5-upgrade` 6/0, `p5-perms` 106/0, `p5-staffcost` 94/0, `e2e` 77/0; `node test/pa-prefill.cjs` 8/0, `node test/parse.cjs` 23/0, `npx.cmd tsc --noEmit` clean, scratch `vite build` clean, `git diff --check` clean.

### Round 5.8 (branch `phase5-fixes`)
Addresses the two remaining MUST-FIX items from `33-ROUND57-REVIEW.md`:
- **Coupled multi-return reconciliation in return-ID order (`electron/api.cjs`):**
  - `purchaseReturn.reconcile` now collects the target return plus all coupled counted-metal returns against the same `against_purchase_id` in `ORDER BY r.id`, checks `doclock.assertOpen` across all affected return dates upfront, clears postings and `purchase_return_item` rows for the entire sequence first (avoiding stale subtraction of later returns and intermediate stock dips), re-saves each return in `ORDER BY r.id`, verifies `after.needs_reconcile === 0` for every return in the sequence (rolling back atomically on failure), and writes `audit_event` (`operation = 'reconcile'`) for every modified row.
- **3-decimal precision parity & payload-bound quote state (`electron/api.cjs`, `src/pages/Returns.tsx`):**
  - `purchaseReturnLine` and `returnLine` now normalize `gross_wt`, `stone_wt`, and `net_wt` via `calc.r3` before computing `fine_wt` and rupee `total_amount` and before persisting/posting to DB (`purchase_return_item`, `item_stock`, `loose_stock`), so quote, display, and save match identically even on 4-decimal inputs.
  - `Returns.tsx` binds `quoteState` to its `targetKey` (`quoteFresh = quoteState.key === quoteKey`), immediately invalidating stale quotes on the very render inputs change, adds a `!canSave` guard inside `save()` as well as the Save button `disabled` state, updates `net_wt` automatically when `stone_wt`/`gross_wt` changes on non-counted lines, and rounds editable `gross_wt`/`stone_wt`/`net_wt` inputs to 3 decimals on blur.
- **Verification (Round 5.8):** `test/p5-r56-returns.cjs` 12/0 (added coupled 2 × `1 pc / 12 g` on `3 pc / 24 g` -> both `8 g / ₹51,553.77`, closing lock on later return date atomically blocks reconcile, 3rd pc returns cleanly conserving all buckets; plus unlinked `8.0014 / 0.0013 / 8.0001` quote == save == `loose_stock` at `8.001 / 0.001 / 8.000`), `p5-returns` 41/0, `returns` 31/0, `locks` 98/0, `daybook` 39/0, `books-orders` 71/0, `stockguards` 39/0, `shopmonth` 63/0, `splitpay` 23/0, `orderbooking` 29/0, `weightwise` 33/0, `loosepool` 10/0, `p5-upgrade` 6/0, `p5-perms` 106/0, `p5-staffcost` 94/0, `e2e` 77/0; `node test/pa-prefill.cjs` 8/0, `node test/parse.cjs` 23/0, `npx.cmd tsc --noEmit` clean, scratch `vite build` clean, `git diff --check` clean.

## Sol round 5.8 review — `34-ROUND58-REVIEW.md`: fix first, 1 MUST-FIX
### Round 5.9 (branch `phase5-fixes`)
Addresses the remaining MUST-FIX and reconciliation scoping feedback from `34-ROUND58-REVIEW.md`:
- **Block counted returns when any prior return on that purchase line needs reconciliation (`electron/api.cjs`):**
  - Refactored `purchaseReturn.save` into module-private `savePurchaseReturn(p, { reconciling = false } = {})` so client/IPC callers cannot supply a reconcile bypass flag (`_reconcile` in payload has no effect).
  - In `purchaseReturn.quote` and ordinary `purchaseReturn.save` (`reconciling: false`), before computing cumulative remaining weights on a linked counted purchase line, `priorRetIds` on matched `orig.id` are checked via `purchaseReturn.read({ id: rid })`: if any prior return has `needs_reconcile === 1`, quote and save refuse immediately with plain owner-reconciliation guidance naming the flagged return (`Line N: earlier return <return_no> on this purchase needs reconciliation first. Reconcile the earlier purchase return as owner before returning any more pieces.`), preventing non-zero mis-valued debit notes (e.g. `4 g / ₹25,776.88` instead of `8 g / ₹51,553.77`) while preserving the owner's sequential rebuild path (`reconciling: true`).
- **Scope `purchaseReturn.reconcile` to coupled counted-item returns (`electron/api.cjs`):**
  - Instead of collecting every counted return on `against_purchase_id`, `purchaseReturn.reconcile` now builds a connected-component closure over counted `item_id`s shared with the target return (plus `id`), leaving independent counted purchase lines on the same purchase (even on closed Daily Closing dates) untouched.
- **Verification (Round 5.9):** `test/p5-r56-returns.cjs` 13/0 (added single flagged `1 pc / 12 g` return on `3 pc / 24 g` purchase blocking `quote`, `save`, and `_reconcile: true` bypass until owner reconciles, leaving an independent counted return on a locked date untouched in `reconciled_ids`, then quoting & saving the 2nd piece at `8 g / ₹51,553.77`), `p5-returns` 41/0, `returns` 31/0, `locks` 98/0, `daybook` 39/0, `books-orders` 71/0, `stockguards` 39/0, `shopmonth` 63/0, `splitpay` 23/0, `orderbooking` 29/0, `weightwise` 33/0, `loosepool` 10/0, `p5-upgrade` 6/0, `p5-perms` 106/0, `p5-staffcost` 94/0, `e2e` 77/0; `node test/pa-prefill.cjs` 8/0, `node test/parse.cjs` 23/0, `npx.cmd tsc --noEmit` clean, scratch `vite build` clean, `git diff --check` clean.
