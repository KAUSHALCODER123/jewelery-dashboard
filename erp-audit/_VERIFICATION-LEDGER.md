# Lead verification ledger (Phase 2/3) — updated as agents report
Status key: CONFIRMED-RUNTIME (I executed it) | CONFIRMED-SOURCE (I read the code) | UNVERIFIED

## Terra agents (audit/01, 02, 03, 06) — High findings re-checked by lead
| ID | Title | Lead status | How verified |
|---|---|---|---|
| BUG-01 | Sale-bill old-gold has no purity/weight validation | CONFIRMED-RUNTIME | `calc.urdLine({net_wt:1,purity:916,rate:6500})` -> final_wt 9.16, amount 59540 (should be 0.916 / 5954). Standalone URD path (api.cjs:2789-2797) validates; sale.save path (api.cjs ~2022-2500) has no purity check. |
| BUG-02 | Order totals omit stone/diamond | CONFIRMED-RUNTIME | `calc.orderTotals` for gross10 stone2@3000 -> line item_total 6000 but totals.total_amount 0 (goods_amount sums total_amount only). |
| BUG-05 | Per-line half-paise rounding | CONFIRMED-RUNTIME (partial) | r2(1.005)=1 (float), r2(0.005)=0.01. Impact depends on how many lines are summed; severity may be Medium. |
| ARCH-01 | Daily Drive backup never invoked | CONFIRMED-SOURCE | `maybeAutoBackup` defined at gdrive.cjs:457; zero callers in electron/, main.cjs, src/. |
| ARCH-04 | Default admin/admin owner login | CONFIRMED-SOURCE (partly mitigated) | auth.cjs:104-105 seeds it; Login/Users show a warning banner via `defaultPassword`, but no forced change. Downgrade to P1. |
| FLOW-02 | Print invoice always CGST+SGST, never IGST | CONFIRMED-SOURCE | src/print/invoice.ts:304 prints CGST/SGST unconditionally; GST report (api.cjs:6786-6793) splits IGST by place of supply -> invoice and report disagree. |
| BUG-03, BUG-04, FLOW-01/03/04/05, ARCH-02/03/05 | — | PENDING lead check | read when all agents are in |

## Hydrogen UX agent (audit/05) — spot checks
| ID | Claim | Lead status | How |
|---|---|---|---|
| UX-03 | DashboardV2 crashes / is not the routed dashboard | CONFIRMED-SOURCE, but severity overstated | DashboardV2.tsx:155 `(d.alerts?.length \|\| []).filter` — `length` is a number so `.filter` would throw once alerts exists; line 84 `minmax(180, 1fr)` is invalid CSS. App.tsx:334 routes the OLD `Dashboard`, so V2 is dead code today, not a live crash. Report as P2 (unfinished feature), not Critical. |
| UX (Save&Print) | Save & Print not disabled when bill is locked | CONFIRMED-SOURCE | SalesInvoice.tsx:1281,1285 disable Save and Save&New on `lockReason`; the Save & Print button (line ~1289) only checks `busy \|\| overSettled`. Related to BUG-03. |
Note: the UX agent rated 3 items Critical; by the P0-P4 scale most are P2 (usability). I will re-grade when consolidating.

## Dashboard agent (erp-audit/08)
| ID | Claim | Lead status | How |
|---|---|---|---|
| DASH-04 | Backend "today" is UTC, not IST | CONFIRMED-RUNTIME, promote to cross-cutting P1 | api.cjs:11 `today = () => new Date().toISOString().slice(0,10)` (UTC); erp.cjs:99 same; renderer src/lib/format.ts:26 `todayISO` uses LOCAL date. Ran: 2026-12-01 00:30 IST -> server today() = 2026-11-30. 35 call sites in api.cjs incl. default bill_date (2262, 2827), GSS as_of (2112), gold-loan interest as_of (3967-4050). Between 00:00–05:30 IST dashboard shows yesterday and loan interest/defaults use yesterday. Fix S: one local-date helper shared by main+renderer. |
| DASH-02/03 | Stock-in-hand mixes metals; today's sales ignore returns | CONFIRMED-SOURCE | api.cjs:7086-7091 sums final_wt across all metals from tag_stock IN_STOCK; 7080-7085 SUM(sale.total_amount) with no sale_return netting; monthSales has no upper bound (harmless today, wrong for back-dated view). |

## Competitor agent (audit/04) — "we have it" claims spot-checked
| GAP | Claim | Lead status | How |
|---|---|---|---|
| GAP-01 | `metal_rate` table unused; no daily rate board | CONFIRMED-SOURCE | Only reference outside schema.sql is backup.cjs:125 (table list). Rates come from per-line entry + rate_master (making/wastage). |
| GAP-02 | No weighing-scale integration | CONFIRMED-SOURCE | No serialport dependency or code anywhere. |
| GAP-03 | No UPI QR on invoice | CONFIRMED-SOURCE | invoice.ts only prints "By Card/UPI" amount; `qrcode` dep exists (used by mobile pairing). |
| GAP-04/05 | Tally XML / e-invoice | Competitor-side claims UNVERIFIED by lead (web research); Sol to spot-check sources. |

## Production readiness (erp-audit/19, Terra medium)
| ID | Claim | Lead status | How |
|---|---|---|---|
| PROD-03 / BUG-08 | `purchase_item_allocation` missing from backup.cjs KEEP/CLEAR lists; backup test fails | CONFIRMED-SOURCE | backup.cjs:123-140 lists; table defined schema.sql:716 appears in neither. "Clear entries" leaves those rows behind (or trips FK) — same root cause as BUG-08 in audit/01. Dedupe into one issue. |
| PROD-01 | Manual promises automatic Drive backup | PARTIAL | Root cause = ARCH-01 (confirmed). Manual text tells owner to "keep the daily backup" (shop-owner-manual.html:780); Settings exposes a daily toggle. Merge with ARCH-01. |
  - Follow-up: schema.sql:718 `purchase_item_id ... ON DELETE CASCADE`, so clearing purchase_item removes allocations — no orphan/FK failure. Real impact = failing test + missing classification. Grade P3.

## Business logic (erp-audit/14)
| ID | Claim | Lead status | How |
|---|---|---|---|
| BIZ-01 | Returns don't claw back loyalty points | CONFIRMED-SOURCE (P1) | Balance = party.loyalty_points + SUM(sale.loyalty_earned - loyalty_redeemed) (api.cjs:1390-1397). saleReturn (api.cjs:4444+) has zero loyalty references -> customer keeps points earned on returned goods, and redeemed points are not restored on a return. |
| BIZ-03 | Transfer can be deleted after a tag is sold | CONFIRMED-SOURCE (P2) | stockTransfer.remove (api.cjs:231-250): tags whose status != IN_STOCK are `continue`d, then the transfer doc is deleted -> movement history for sold pieces disappears. |
| BIZ-02/04/05 | karigar reconciliation, tax config, cash/PAN controls | Source-level; legal items flagged unverified by agent. Sol to check. |

## Edge (06), DB (10), Security (11), Market (13/15)
| ID | Claim | Lead status | How |
|---|---|---|---|
| SEC-01 | Staff can save making/wastage rate master | CONFIRMED-SOURCE (+agent runtime) P1 | main.cjs:145 maps only `rateMaster:remove`; `rateMaster:save` falls to default 'daily' (main.cjs:244), which staff hold. |
| DB-03 | Ledger not balanced per document | RE-GRADE: design limitation, P2 | Agent runtime shows ledger_entry is a party/cash sub-ledger (one-sided rows), not full double-entry. Trial balance therefore relies on a derived plug (see docs/review/trial-balance-capital-difference.png). Real risk = accountant/CA mismatch, not lost money. Sol to adjudicate. |
| DB-04 | Tag UNIQUE case-sensitive vs NOCASE lookup | CONFIRMED-SOURCE per agent refs schema.sql:136, db.cjs:24, api.cjs:761/889 (lead to re-run in fix phase) P2 |
| SEC-02/04, EDGE-new P1s, DB-01/02 | — | Agent runtime evidence in erp-audit/evidence; lead will re-run in Phase 5 reproduction before any fix. |
| MKT-* | 8 P4 recommendations | Competitor claims cite docs with access dates; Sol to spot-check. |

## Sol final review outcome (24-FINAL-REVIEW.md) — supersedes PENDING rows above
- 18 backlog P1s: 16 Confirmed, 2 Downgraded (B-02 → P2, B-18 → split into two P2), 0 Rejected, 0 needing more evidence.
- P0 ruling: B-04 = P0 (repeated loose return duplicates credit and stock); B-01 stays P1.
- Sol independently reproduced B-12, B-13, B-15, B-16 and verified the B-17 SQLite mechanism.
- Added P1s: B-19 desktop report permissions, B-20 MIS ignores returns, B-21 karigar receipt unmatched to issue, B-22 release/upgrade gate, B-23 untagged sale double submit. Added P2s: C-21 restore replace, C-22 scheme ₹-as-grams, C-23 GSTIN/mixed supply.
- The earlier "PENDING lead check" items (BUG-03, BUG-04, FLOW-01/03/04/05, ARCH-02/03/05/06) were lead-checked during consolidation and Sol-confirmed.
