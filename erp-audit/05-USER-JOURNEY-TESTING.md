> Source report: `audit/02-user-flow-bugs.md` (agent Terra — user flows). Copied into the erp-audit numbering by the orchestrator; IDs unchanged. Lead verification status for P0/P1 items is in `_VERIFICATION-LEDGER.md` and `20-PRIORITIZED-BACKLOG.md`.

﻿# User-flow audit — v1.30.7

Scope: source walk of the mapped Electron/React flows, plus the existing returns, split-payment and backup scripts against their own temporary databases and Electron profiles. No real user DB or demo command was used. Findings marked read-only are reasoned from the current source, not claims of a live UI reproduction. The API tests bypass the IPC permission guard; they do not verify roles. No source or build output was changed.

**FLOW-01** | **Severity**: High; **Where**: `src/pages/Returns.tsx:160`, `electron/api.cjs:4465`, `electron/api.cjs:4579`; **What happens**: 1. Open a sales return and pull a bill with a tagged item. 2. Change its editable rate or weight to a higher value and save. The return calculator uses the entered values; the save only checks that the tag is currently SOLD, without comparing the value or tag's sale to the selected bill. A tag sold on a different bill can therefore also be returned against the selected bill. **Why it matters**: A credit/refund can exceed the original transaction or be attributed to the wrong customer/bill, losing money and undermining the audit trail. **Fix**: Validate tag ownership against the selected sale and cap returned quantity, weight and consideration against the original line, with a separate explicit authorized adjustment if required (M).

Evidence: read-only. The previous audit's same-tag-twice case is partially fixed by the SOLD status check, but original-bill identity and value checks remain absent. The existing normal-return test passed; it does not establish these edge cases.

**FLOW-02** | **Severity**: High; **Where**: `src/print/invoice.ts:105`, `src/print/invoice.ts:304`, `src/pages/SalesInvoice.tsx:1218`; **What happens**: 1. Make a taxable sale to a customer in another state. 2. Print the standard A4 invoice. The bill screen and invoice always split GST into CGST and SGST; they do not select IGST from the place of supply. **Why it matters**: The customer receives the wrong tax breakdown and the invoice can disagree with GST reporting, which does distinguish interstate supplies. **Fix**: Determine place of supply consistently at save time, show and print IGST for interstate sales and CGST/SGST for intrastate sales, and reconcile both against the GST report (M).

Evidence: read-only; physical printing and an interstate PDF could not be tested in this audit.

**FLOW-03** | **Severity**: High; **Where**: `src/App.tsx:180`, `src/App.tsx:344`, `src/pages/SalesInvoice.tsx:453`; **What happens**: 1. Start a sales invoice and enter a customer and items. 2. Click a different navigation item before saving or explicitly parking. Navigation replaces the screen without consulting its draft state, so returning opens a fresh bill. **Why it matters**: Counter staff lose weights, negotiated prices and time during an interruption. **Fix**: Register a dirty-form navigation guard with Save/Park, Discard and Cancel choices; preserve the draft until the user chooses (M).

Evidence: read-only; the explicit Park function exists but navigation does not invoke it.

**FLOW-04** | **Severity**: High; **Where**: `src/print/invoice.ts:290`, `src/print/invoice.ts:311`, `electron/api.cjs:2313`; **What happens**: 1. Save a ₹50,000 bill with ₹20,000 cash and ₹30,000 UPI. 2. Print the standard invoice. It uses the largest payment mode and the full received amount, displaying ₹50,000 as Card/UPI and also ₹50,000 as Cash Received instead of the actual split. **Why it matters**: The customer and shop receive conflicting proof of payment, making disputes and reconciliation harder. **Fix**: Render the saved `sale_payment` rows by mode and reference, and label the aggregate simply Total received; use the single mode only for older unsplit bills (S).

Evidence: read-only for print; ran `test/splitpay.cjs` against a temp DB: 23 passed, including the ₹20,000/₹30,000 posting and storage.

**FLOW-05** | **Severity**: Medium; **Where**: `src/pages/Returns.tsx:174`, `electron/api.cjs:4469`, `electron/api.cjs:4594`; **What happens**: 1. Sell a loose item. 2. Pull the bill into a sales return and save the line. 3. Pull the same bill again and save that loose line again. The tagged SOLD guard does not apply to loose stock and the return path does not aggregate prior returns against the sold quantity/weight. **Why it matters**: Repeated credits and invented stock can distort cash, customer balances and stock counts. **Fix**: Associate each return line with its original sale line and reject cumulative returned quantity and weight above the sold amounts, including edits and concurrent requests (M).

Evidence: read-only; the existing return test exercises a tagged piece, not this repeated loose-item case.

**FLOW-06** | **Severity**: Medium; **Where**: `src/App.tsx:209`; **What happens**: 1. Enter a bill and leave focus in any text field or select. 2. Press F3, F4 or another advertised navigation shortcut. The global handler returns before processing function keys while an input has focus. **Why it matters**: Keyboard-first counter work requires an unexpected mouse click or focus change on each switch. **Fix**: Handle the advertised F-keys before the editable-control guard, while using the dirty-form guard in FLOW-03 (S).

Evidence: read-only; keyboard focus order, modal traps and Enter-to-submit could not be tested live.

**FLOW-07** | **Severity**: Medium; **Where**: `src/pages/SalesInvoice.tsx:322`, `electron/api.cjs:2188`; **What happens**: 1. Enter a normal weight-based line with a zero or mistyped metal rate. 2. Save it. The visible positive-amount validation applies to Direct amount mode; the ordinary line has no rate-board comparison or positive-rate guard. Same-purity copying only copies an earlier manually entered rate. **Why it matters**: A missing zero or stale mid-day rate can undercharge a sale without an actionable warning. **Fix**: Maintain a timestamped metal/purity rate board, default new lines to its current rate, and warn or require authorization on zero or material deviations (M).

Evidence: read-only. The earlier review's missing metal-rate board remains relevant; `rateMaster` manages making/wastage rules rather than a current bullion board.

**FLOW-08** | **Severity**: Medium; **Where**: `electron/api.cjs:2262`, `electron/doclock.cjs:69`; **What happens**: 1. Enter a future date or an old date for which Daily Closing is not locked. 2. Save a new invoice. The date is accepted and receives the next sequential bill number; the closing lock checks explicitly locked dates, not financial-year bounds or chronological numbering. **Why it matters**: Accidental dates can misstate period reports and make numbered invoices difficult to reconcile. **Fix**: Validate dates against the active financial year, warn on unusual backdating/future dating, and provide owner-authorized overrides with a recorded reason (M).

Evidence: read-only. The old audit's assertion of no locks is obsolete: Daily Closing and staff edit locks now exist, but do not impose these date bounds.

**FLOW-09** | **Severity**: Low; **Where**: `electron/api.cjs:1400`, `src/pages/SalesInvoice.tsx:1518`; **What happens**: 1. Create two customers with different names and the same mobile number. 2. Save both. The party save does not check mobile duplication and the quick-create form checks only the name. **Why it matters**: Staff can choose the wrong khata or send a bill to the wrong customer; shared family phones can also be legitimate. **Fix**: Show existing matching customers before saving and allow an explicit override for a shared number (S).

Evidence: read-only; duplicate-phone UI behavior was not exercised live.

## Coverage and verification limits

- Sale, old-gold exchange, partial/credit and split payments: source reviewed; split test passed 23/23. No end-to-end live counter session was run. Walk-in blank/short payment now has server-side settlement protection (`api.cjs:2199–2222`). Sold-tag and return status checks exist, but see FLOW-01 and FLOW-05.
- Returns: normal sales/purchase return and ledger tests passed 31/31. Orders/advance, karigar issue/receive, GSS, gold loan, purchases, receipts, refining and stock verification were source-scanned only; full happy paths, unusual weights, negative quantities, edits and reconciliation could not be tested in this audit. A source scan is not a pass for those flows.
- Backup: `test/backup.cjs` ran on a throwaway DB: 37 passed, 1 failed. The failure is its completeness assertion: `purchase_item_allocation` is not explicitly in KEEP or CLEAR. This alone does not demonstrate lost data: inspect its foreign-key cascade and exercise a mixed purchase before concluding clear/restore is broken. Local backup restore and safety-copy checks passed in that run. Google Drive offline/restore, WhatsApp offline, mobile-server offline/LAN, physical printer and login/role behavior could not be tested here.
- Print: standard invoice source reviewed for GST and payments. Amount in words, rupee rounding, long multi-page bills, Hindi/Gujarati/Marathi shaping, special characters, and very long names could not be visually verified. Do not infer print correctness from source alone.
- Earlier owner review: blank walk-in settlement, party deletion protection, sold-tag return check, audit-event infrastructure and role/period locks now exist; the original blanket claims are not repeated as current. The changed controls were not comprehensively exercised across all channels. The prior reports audit was skimmed; its many report-specific findings were not individually re-run or independently verified in this user-flow pass, so their present status remains unknown.
- UI error presentation, loading/empty states, delete confirmations across every screen, rate changes mid-bill and exhaustive validation were not fully tested. `test/backup.cjs` initially failed because the inherited environment set `ELECTRON_RUN_AS_NODE`; rerunning with that variable removed produced the results above.

## Severity-sorted summary

| Severity | IDs | Count |
|---|---|---:|
| Critical | — | 0 |
| High | FLOW-01, FLOW-02, FLOW-03, FLOW-04 | 4 |
| Medium | FLOW-05, FLOW-06, FLOW-07, FLOW-08 | 4 |
| Low | FLOW-09 | 1 |
