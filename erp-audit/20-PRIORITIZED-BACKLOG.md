# 20 — Prioritized Backlog (single source of truth)

Deduplicated across all 16 agent reports. One row = one actionable issue; source IDs listed so detail can be found.
**Lead status**: `CONF-RUN` lead executed it · `CONF-SRC` lead read the code and agrees · `AGENT-RUN` agent executed it on a throwaway DB, lead not yet re-run · `AGENT-SRC` agent source-only, lead not yet checked · `UNVERIFIED`.
Severity: P0 critical · P1 high · P2 medium · P3 low · P4 enhancement. No item is fixed yet (audit only — see 22-CHANGELOG).

> **Revised after Sol's final review (24-FINAL-REVIEW.md).** B-04 → P0; B-02 → P2; B-18 split into two P2; C-04 → P3; new rows B-19…B-23 (P1), C-21…C-23 (P2). Sol independently reproduced B-12, B-13, B-15, B-16 and verified the B-17 SQLite mechanism.

## P0 — fix first

| # | Issue (plain language) | Module | Source IDs | Lead status | Root cause (file:line) | Fix | Effort |
|---|---|---|---|---|---|---|---|
| B-04 | A return accepts any sold tag, at any typed rate/weight, against any bill; **a loose-item return can be saved again and again, posting duplicate credit and stock** (Sol: P0) | Returns | BUG-04, FLOW-01, FLOW-05 | CONF-SRC + Sol CONF | api.cjs:4579-4590 checks only `status='SOLD'`, not `sold_doc`; values come from the submitted line; no cumulative returned qty/weight for loose lines (api.cjs:4469/4594). Sale edits delete and recreate sale lines (api.cjs:2242), so a counter column alone is unsafe | Containment now: block a second return against the same sale line and cap value at the sold value. Durable: bind to original sale_item identity + sold_doc + party; enforce cumulative qty, weight and credit; rate/discount/tax allocation from the sale. Needs approval (schema + historical reconciliation) | M–L |

## P1 — fix before onboarding a paying shop

| # | Issue (plain language) | Module | Source IDs | Lead status | Root cause (file:line) | Fix (smallest reliable) | Effort |
|---|---|---|---|---|---|---|---|
| B-01 | Old gold on a sales bill accepts purity "916" and credits 10× (₹59,540 instead of ₹5,954) | Sales / URD | BUG-01, UX-01 | CONF-RUN | sale.save URD path (api.cjs ~2022–2500) skips the validator used by standalone URD (api.cjs:2789-2797); calc.cjs:114 | Move the URD validator into one function, call it from both paths; accept 916→91.6 only via explicit "KDM/916" picker | S |
| B-03 | "Save & Print" on an edited bill prints even when the save failed or the bill is locked | Sales | BUG-03, UX (Save&Print) | CONF-SRC | SalesInvoice.tsx:574-584 ignores 2nd `doSave()` result; button at ~1289 not disabled on `lockReason` | Use the result: `if (!(await doSave())) return`; add `|| !!lockReason` to disabled | S |
| B-05 | Inter-state invoice prints CGST + SGST instead of IGST; disagrees with the GST report | Print / GST | FLOW-02, BIZ-04 | CONF-SRC | src/print/invoice.ts:304 always splits; GST report splits by place of supply (api.cjs:6786-6793) | One `taxSplit(sale, company)` helper used by bill screen, print and GST report | S–M |
| B-06 | Printed invoice shows only one payment mode for split payments (₹20k cash + ₹30k UPI prints ₹50k UPI) | Print | FLOW-04 | CONF-SRC | invoice.ts:288-292 reads `s.payment_mode` / `amount_received` instead of `sale_payment` rows | Print from sale_payment rows | S |
| B-07 | Main process thinks "today" is UTC: 00:00–05:30 IST the dashboard shows yesterday, and default bill date / scheme / gold-loan interest dates use yesterday | All | DASH-04 | CONF-RUN | api.cjs:11 & erp.cjs:99 `toISOString().slice(0,10)`; renderer uses local date (format.ts:26) | One `localISODate()` in calc.cjs used everywhere (35 call sites) | S |
| B-08 | "Daily Google Drive backup" toggle does nothing — job is never called; manual promises daily/automatic backup | Backup | ARCH-01, PROD-01 | CONF-SRC | gdrive.cjs:457 `maybeAutoBackup` has zero callers | Call it after DB init and on a 6-hour timer; show "Last backup: …" on dashboard; also do a daily LOCAL copy (no internet needed) | S |
| B-09 | Staff can edit saved bills (day locks from Daily Closing do limit edits of closed days — Sol) and change making/wastage master rates; edits are not reliably logged (theft risk) | Permissions | ARCH-02, SEC-01, ARCH-03 | CONF-SRC (+SEC-01 AGENT-RUN) | main.cjs:116-245 `CHANNEL_PERMISSION` maps deletes only; `sale:save` (existing id), `rateMaster:save`, `tagStock:updateRows` fall to default `'daily'` (main.cjs:244) | Map edit-of-existing and master-rate channels to `manager`; write audit_event with before/after on every bill edit and rate change | S–M |
| B-10 | Fresh install logs in as admin/admin; 4-char passwords; no lockout | Auth | ARCH-04 | CONF-SRC | auth.cjs:95-123 | Force password change on first login (warning already exists — make it blocking); min length 6; 5-try back-off | S |
| B-11 | Returns do not take back loyalty points earned on returned goods, or restore points redeemed | Loyalty | BIZ-01 | CONF-SRC | balance = sum over `sale` only (api.cjs:1390-1397); saleReturn (api.cjs:4444+) never touches loyalty | Add loyalty_reversed to sale_return, include in balance | S |
| B-12 | Sale line accepts zero, negative, text or huge rates and saves a ₹0 or nonsense line | Sales | EDGE-03, FLOW-07 | AGENT-RUN + Sol re-run (+FLOW-07 src) | api.cjs:2188 validates only direct-amount mode | Server-side: rate > 0 and < configurable max for weight lines; warn if off today's rate by >10% | S |
| B-13 | Selling untagged metal can push loose stock below zero | Stock | EDGE-02 | AGENT-RUN + Sol re-run | loose pool has no non-negative guard on sale | Block (or require manager override) when fine stock would go negative | S |
| B-14 | Mobile "owner view" serves sensitive reports over plain HTTP on all network interfaces to every role | Mobile | ARCH-05, DASH-05 | AGENT-SRC + Sol CONF | mobile.cjs:81,126,236,260 | Owner/manager only; bind to chosen LAN IP; off by default; show pairing QR with expiring token | M |
| B-15 | A failed tag delete can remove the stock inflow but leave the tag | Stock | DB-01 | Sol reproduced | see 10-DATABASE-AUDIT DB-01 | Wrap in one transaction; re-run before fixing | S |
| B-16 | Order → bill conversion can commit the sale before the metal transfer finishes | Orders | DB-02 | Sol reproduced | see DB-02 | Single transaction around conversion | S |
| B-17 | Backup copies the DB after a WAL checkpoint without checking it completed | Backup | ARCH-08 | Sol verified mechanism | backup.cjs:83, main.cjs:395, gdrive.cjs:413 | Use better-sqlite3 `db.backup()` (online backup API) instead of file copy | S |
| B-19 | Staff can open owner reports on the desktop (P&L, MIS margins, account books) — default permission applies to all report channels | Permissions | DASH-05 (Sol) | Sol CONF | `reports:profitAndLoss` etc. unmapped → 'daily' (main.cjs:238-258); called from AccountBooks.tsx:118 | Report/export permission matrix; owner/manager only for P&L, MIS, books; role test at the IPC boundary | S–M |
| B-20 | MIS revenue/margin ignores returns | Reports | DASH-07, ARCH-15 (Sol) | Sol CONF | api.cjs:5745-5804 | Net sale_return in MIS queries | S |
| B-21 | Karigar receipt relieves metal by karigar without matching a specific issue or checking what is still accountable (over-receipt possible) | Karigar | BIZ-02, ARCH-15 (Sol) | Sol CONF | api.cjs:4223-4295 | Link receipt to issue; reject receipt > outstanding fine weight unless manager override; split/over-receipt test. Job-work GST only after verified applicability | M |
| B-22 | No release/upgrade gate: no proven clean-machine install, real prior-version upgrade, rollback or interrupted-migration test | Release | PROD-02, ARCH-10 (Sol) | Sol CONF | package.json:104-132, scripts/make-installer.cjs:42-79, db.cjs:536-543 | Release checklist + prior-version DB fixtures + repeat/interrupted migration tests + downgrade refusal; must pass before any schema change ships | M–L |
| B-23 | Untagged sale can be submitted twice (unsaved PDF click triggers save without the busy guard) | Sales | C-05 split, BUG-06 (Sol) | Sol CONF | SalesInvoice.tsx:535-559, 600-604, 1278-1289 | Same busy guard on PDF/Save/Save&Print; client request id | S |

## P2 — fix within 30 days

| # | Issue | Source IDs | Lead status | Fix | Effort |
|---|---|---|---|---|---|
| B-02 | Order total leaves out stone & diamond charges (₹6,000 stone → order ₹0). Sol: P2 — the Orders form only captures stone weight, so it is a pricing gap + calculator omission, not a silently lost entered price | BUG-02 | CONF-RUN + Sol | Decide stone/diamond pricing on orders (needs approval), then fix calc.cjs:443-455, calc.ts:320-327, Orders UI, save and conversion (api.cjs:3725-3740, 3801-3806) together | M |
| B-18a | Staff can cancel another user's pending approval | SEC-02 | Sol CONF (approvals.cjs:41-48; inherits 'daily') | Only requester/owner may cancel | S |
| B-18b | Staff can trigger a Drive backup through an indirect entry point — fix before enabling B-08 scheduling | SEC-05 | Sol CONF | Gate every Drive entry point by role | S |
| C-21 | Restore overwrites the live DB file directly; no staged replace/rollback, interruption untested | ARCH-08 (Sol) | Sol CONF (backup.cjs:97-101) | Stage on same volume, verify, atomic rename, keep rollback copy | S–M |
| C-22 | Scheme report formats rupee instalments as grams | DASH-07 (Sol) | Sol CONF (MisReports.tsx:207,298) | Fix formatter | S |
| C-23 | GSTIN validation and mixed-supply GST cases not covered | BIZ-04 (Sol) | AGENT-SRC | GSTIN checksum; P1 if those taxable cases are supported | S–M |
| C-01 | Leaving the Sales screen loses an unsaved bill without warning | FLOW-03 | CONF-SRC (App.tsx:180 `go()` has no dirty guard) | Auto-park draft on navigate, or confirm dialog | S |
| C-02 | Dashboard numbers misleading: "Stock in hand" adds gold+silver+platinum grams together; "Today's sales" ignores returns | DASH-02, DASH-03, DASH-07 | CONF-SRC (api.cjs:7080-7091) | Per-metal stock + ₹ value at today's rate; net of returns; see 08 wireframes | S–M |
| C-03a | Rate unit ambiguity (₹/g vs ₹/10g) on URD/orders/returns | UX-01 | CONF-SRC | Label every rate field "₹/g"; warn on 10× deviation | S |
| C-03b | No daily rate board — `metal_rate` table unused | UX-02, GAP-01 | CONF-SRC | Daily rate board on login (24K/22K/18K/silver), auto-fill lines | M |
| C-04 | **(P3 per Sol)** DashboardV2 exists, is unrouted and would crash (`(d.alerts?.length \|\| []).filter`) | UX-03, DASH-01 | CONF-SRC (DashboardV2.tsx:155, :84) | Fix and switch, or delete | S |
| C-05 | Same receipt voucher saved twice on retry/double-click (sale-side duplicate split out as B-23) | EDGE-01 | AGENT-RUN | Disable button while busy + client request id stored with voucher (unique) | S |
| C-06 | Customer switch race: previous customer's balance/scheme overwrites the new one | BUG-07 | AGENT-SRC | Ignore stale responses (request counter) | S |
| C-07 | Future/back dates accepted and numbered in sequence | FLOW-08 | AGENT-SRC | Block future; back-date beyond N days needs manager | S |
| C-08 | Tag `abc` and `ABC` both allowed, scan picks one | DB-04 | AGENT-SRC | Unique index on `tag COLLATE NOCASE` after a duplicate check migration (needs approval — schema change) | S |
| C-09 | Ledger is a party/cash sub-ledger, not full double-entry; trial balance needs a plug | DB-03 | AGENT-RUN, lead re-graded from P1 | Document it; add counter-account postings later (needs approval — business rule) | L |
| C-10 | Stock transfer can be deleted after a tag is sold, losing movement history | BIZ-03 | CONF-SRC (api.cjs:231-250) | Refuse delete if any line is no longer IN_STOCK | S |
| C-11 | Karigar receipt not matched to issue; no ghat reconciliation | BIZ-02, SIMP-02 | AGENT-SRC | Link receipt→issue; show expected vs received fine wt | M |
| C-12 | Performance: stock report 3.97 s at 200k tags; sales list silently capped at 500; ledger/GST unbounded | PERF-01..05, ARCH-11 | AGENT-RUN (measured) | Composite index (status,tag); pagination with "load more"; exact-match barcode lookup first | S–M |
| C-13 | F-keys do nothing while focus is in a text field | FLOW-06 | AGENT-SRC | Handle F1–F12 before the input-focus early return (App.tsx:209) | S |
| C-14 | `send:whatsappFile` has no permission check and accepts any path | ARCH-06 | CONF-SRC (main.cjs:490) | Require session; only allow files under `<userData>/bills` | S |
| C-15 | Renderer `sandbox:false`; raw error text shown to users | ARCH-07, ARCH-13 | AGENT-SRC | sandbox:true (preload already uses only contextBridge/ipcRenderer); map errors to friendly text | S–M |
| C-16 | Audit log is editable rows in the same DB | ARCH-03 | AGENT-SRC | Hash-chain each audit_event row; show "log intact" in Settings | M |
| C-17 | No persistent diagnostic log; no release/upgrade gate; migrations unversioned | PROD-02, PROD-04, ARCH-10 | AGENT-SRC | electron-log to userData/logs (rotating) + "Export support bundle"; schema version gate | M |
| C-18 | Workflow friction: context lost between sale↔return↔purchase; can't act from account rows | SIMP-01, SIMP-03, SIMP-04 | Recommendation | See 18-WORKFLOW-SIMPLIFICATION | M |
| C-19 | Duplicate customer mobile numbers allowed | FLOW-09 | AGENT-SRC | Warn (not block) on duplicate mobile | S |
| C-20 | Float rounding (`r2(1.005)=1`) | BUG-05 | CONF-RUN | Round via integer paise (`Math.round(Number((x*100).toFixed(6)))`) or EPSILON; golden vectors | S |

## P3 — low
| # | Issue | Source | Fix |
|---|---|---|---|
| D-01 | `purchase_item_allocation` in neither backup list → backup test fails (no data harm: ON DELETE CASCADE) | BUG-08, PROD-03 (CONF-SRC) | Add to CLEAR_TABLES |
| D-02 | Duplicate root `main.cjs` drifts from `electron/main.cjs` | ARCH (map) | Delete root copy after confirming nothing references it |
| D-03 | Label/jargon fixes (Final Wt→Fine Wt, Money In/Out→Jama/Naam, "Service" default series, typos) | UX top-10 #6–#9 | Rename |
| D-04 | Installer unsigned; no auto-update; no licensing | ARCH-16, PROD | See 19 (MUST/SHOULD list) |
| D-05 | 34 npm advisories in dev tree, 0 in production deps | SEC-04 | Upgrade dev tooling |

## P4 — enhancements (see 13, 13a, 15, 16)
UPI QR on invoice (GAP-03, S) · weighing-scale input (GAP-02, M) · Tally XML + GSTR-1 JSON export (GAP-04, M) · role-based daily work list (MKT-01) · single "due today" queue + WhatsApp reminder drafts (MKT-03, AI-10) · karigar shortfall flags (AI-04) · stock-count and cash-variance exceptions (AI-06/07) · local OCR pilot for supplier bills (AI-02) · e-invoice/e-way bill only for shops above threshold (GAP-05, L).


## Counts after Sol review
P0 **1** (B-04) · P1 **20** (B-01, B-03, B-05…B-17, B-19…B-23) · P2 **26** (B-02, B-18a, B-18b, C-01…C-23 excl. C-04, with C-03 split) · P3 **6** (C-04, D-01…D-05) · total **53** unique issues · P4 ~25.
