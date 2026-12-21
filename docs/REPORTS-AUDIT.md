# Reports Section — Audit Report

**Project:** Parivar Jewellery ERP v1.30.1 (`jewelery-dashboard-main`)
**Scope:** every screen and tab under **Reports** in `src/App.tsx` → `NAV.Reports`
**Method:** read-only source review + three purpose-built harnesses run against throwaway
databases and the real built app (no business logic modified).

| Harness | What it does | Result |
|---|---|---|
| `test/zz-audit-reports.cjs` | Seeds a controlled shop (Gold/Silver/Platinum, 3 months, returns, URD bills, vouchers, a gold scheme) and asserts every report against **hand-computed** figures | **133 assertions, 130 pass, 1 real defect, 2 harness slips** |
| `test/zz-audit-2.cjs` | Targeted probes: card fee, TCS, weightwise/metal-basis, loose stock, paging, GSTR-1/HSN cross-check | findings below |
| `test/zz-audit-ui.cjs` | Boots the built app, visits all 10 report screens, drives every tab, filter, search, export and print, audits empty states and write paths | **75 pass, 10 real defects**, **0 console errors on any screen** |

Every arithmetic claim below was reproduced against a live database.

---

## 1. Passed checks

### Stock Report
- Hand-checked: 6 pieces → gross **167.000 g**, net **165.000 g** (2 g stone out), fine **154.060 g**.
- Value at cost **₹2,80,950**; the `uncosted` flag correctly reports **1** piece with no Cost/Gm.
- Group-by weighted purity is `fine ÷ net`, not an average of percentages — the "Ring" group returns **91.600%**, matching the hand calculation.
- **Metal filters work and never merge metals**: `metal=Silver` → 1 piece, 92.500 g fine; `metal=Platinum` → 1 piece, 9.500 g fine.
- Search both matches and misses correctly; a no-match search returns `count 0` **and** the right empty state: *"No stock matches this filter / Create tags under Tag & Barcode to build up stock."*
- All **6** group-by modes work (Tag-wise / Item / Item Group / Location / Category / Salesman / Shelf-Tray), each with a footer that foots to the stat cards (`All matches 4 · 127.000 · 127.000 · 92.58% · 98,510.00`).
- Metal filter verified live: `before ["4","127.000 g","127.000 g","98,510.00"] → after ["1","100.000 g","100.000 g","5,550.00"]` when switching to Silver — metals never merge.
- Totals cover **all** matching rows, not just the visible page (`inventory.cjs` computes totals without a `LIMIT`; the page `LIMIT` is applied afterwards) — the screen's "Totals cover all matching tagged pieces" claim is true.
- `Edit Stock` is the **only** write on the screen and it is properly designed: a dedicated button (not cell-blur), every filter/pager/status control is `disabled` while editing, a `SOLD` piece is refused server-side (`api.cjs:814`), net and fine are recomputed rather than trusted, and the metal inflow is re-posted so the correction moves real stock.
- The `looseExcluded` banner is honest and fires correctly (setting `location` filter → `looseExcluded = true`, loose rows drop to 0).
- **Zero console errors.** 285 DOM nodes, 13 buttons, all filters present.

### Day Book
- Hand-checked on 2026-07-21: cash sales **1,16,802** (18 g × 6,000 = 1,08,000 goods + 5,400 making = 1,13,400 + 3% GST 3,402), credit sales **61,800** (inter-state), URD on bills **12,000** (4 g @ 75% = 3.000 fine × 4,000), old-gold bill paid **10,000** / still owed **8,000**, voucher receipts **5,000**, payments **2,000**. All exact.
- **Metal position per metal in gross/net/fine**, all hand-verified and kept apart: Gold opening **41.068 g** → closing **15.572 g**; Silver **92.500 g** untouched by a gold day; Platinum **9.500 g** untouched. URD gold tracked separately at **7.000 g**.
- `tagged_closing + loose_closing === gold_closing` exactly — the identity holds.
- Opening/closing use one consistent boundary across metal *and* money (`< from` vs `<= to`), so multi-day ranges are correct.
- "Today Received Details": a UPI receipt correctly lands in the **Bank**, not the cash drawer — only physical cash goes in the till. This matches the documented design and is the reason the two balances are meaningful.
- A quiet day is safe: no metal rows, "Nothing received today.", accounts still listed.

### Old Gold Report
- Hand-checked: 2 lines on D2 → fine **7.000 g**, amount **₹30,000**, average rate **₹4,285.71/fine gram** — all exact.
- `bySource` splits SALE (1 line, 3.000 g) / URD (1 line, 4.000 g) correctly.
- "URD Gold in Safe Now" is honestly labelled "gross · all time" and matches the un-dated `is_urd=1 AND metal='Gold'` predicate.
- Old gold taken at **order booking** is not double counted: booking writes the `loose_stock` IN row, and `order.toInvoice` deletes it when the bill takes over.
- Search narrows correctly; an empty result returns `0` rows and zeroed totals.
- The **export** correctly reflects the filtered rows and the recomputed total (it closes over `rows`/`tot`), so export ≠ screen does *not* occur here.

### Ledger / Khata
- Closing balance agrees with the party master to the paisa (**91,868**), and `drTotal − crTotal` equals the closing figure exactly.
- Opening balance correctly carries **prior-period** movements: a party opened at **10,000 Dr** shows 10,000 as the Dr opening.
- Opening arithmetic is sound when `from` is empty: `priorMoved = 0` and the entry query returns all history, so `closing === party.balance`.
- A **negative opening lands on the correct side** (a Cr opening is pushed to `credits` as a positive magnitude) and `closingSide` follows.
- **Metal sign convention is consistent and correct.** Verified against the raw `metal_entry` rows:

  | date | doc | Dr (fine_out) | Cr (fine_in) | meaning |
  |---|---|---|---|---|
  | 20 Jul | SALE COM3 | 10.992 | | we gave the ring |
  | 21 Jul | SALE COM1 | 16.488 | | we gave the ring |
  | 21 Jul | URD O1 | | 4.000 | they gave us old gold |
  | 21 Jul | SALERET SR1 | | 10.992 | the ring came back |

  All **11** `metal_entry` writers were audited (SALE, URD, PURCHASE, PURCHASE-paid-in-fine, REFINERY, ORDER, KARAGIR_ISSUE, KARAGIR_RECEIVE, SALERET, PURRET, SETTLE) — **not one is inverted**, and `metalLedger`/`metalOutstanding` read the sign consistently.
- Every `loose_stock` movement involving a party is paired with a `metal_entry`; only internal reclassifications (`OPENING`/`CONVERT`/tag-create) are unpaired, which is correct.
- Gold / Silver / Platinum are held apart on the khata — a Silver query returns 0.
- `accountCumStock` (Money + Metal tab) reconciles to both single statements: money closing **91,868** = ledger closing; metal closing **12.488 g** = khata closing.
- **Weightwise / metal-basis pending metal IS visible.** A metal-basis bill wrote `sale_metal {fine_sold 18.32, fine_urd 4, fine_wt 14.32, balance_wt 5, pending_wt 9.32}`, and that 9.32 g reaches the customer's gold khata and Outstanding → Metal (g). The metal receivable is not lost, and it is never monetised (only `balance_wt × rate` becomes money).
- `outstandingList`'s `0.009` threshold is **identical** to `computeBooks`' — same value, same unrounded test, same party population. (The `0.005` values elsewhere apply to *account* heads, not party balances.) Signs match the money list: positive = Dr = they owe us; KARAGIR and REFINERY parties are correctly included.

### Outstanding
- Money debtors reconcile **exactly** with the party master (difference 0.00).
- Opening balances are included (Chetan, 10,000 Dr).
- Fully settled parties are excluded.
- Silver and Platinum outstanding are correctly empty when only gold was traded — metals are never folded together.
- "Nothing outstanding" empty state is present; print and CSV both produce a file.

### Accounting Books
- Trial Balance foots; Balance Sheet balances (380,972.51 / 379,814.01).
- Opening **party and account** balances both reach the books (verified: cash opening and old debtors/creditors all appear).
- **Sales discounts are not double counted.** Revenue is booked gross and the discount charged once: `1,12,000 − 15,000 = 97,000 = taxable`. The `MAX(0,…)` floor is the only case where it breaks (see H15).
- `card_charge_shop` is expensed **exactly once** to the `Card Charges` head and is correctly *not* in `otherCharges`; `card_charge_customer` is revenue. No double count.
- Scheme redemption settles **after** GST, so it never contaminates the tax figures.
- TCS/TDS never enter GST.
- Sales-Return and Purchase-Return registers foot **exactly** (`taxable + gst === total`, difference 0.00).

### Cash Book & Registers
- `opening + debit − credit === closing` exactly; the all-time cash book closing equals the Day Book closing (same predicate), so the two screens cannot disagree.
- Journal renders every posting in date order with the correct head.
- Empty states are all correct and specific: "No movements in this period", "No postings in this period", "No documents in this period".
- An empty register returns zeroed totals, not stale ones.

### GST Reports
- **CGST/SGST vs IGST split is correct.** Intra-state (Maharashtra) → CGST **1,701** + SGST **1,701**, IGST **0**. Inter-state (Gujarat) → IGST **1,800** only, CGST/SGST **0**.
- `CGST + SGST === GST` exactly — no rounding drift (`gst/2` is safe at these magnitudes).
- GSTR-1 taxable **1,73,400** and GST **5,202** match the hand calculation.
- B2B / B2C segmentation by GSTIN presence works.
- GSTR-3B input tax equals GSTR-2 input tax when there are no returns (**3,015.08**).
- GST-exempt bills are correctly **excluded** from GSTR-1 and from HSN.
- HSN taxable/tax foot to the bills.

### MIS & Scheme Reports
- Instalment schedule is correct: **11 paying + 1 `INTEREST` bonus row**, and the bonus is never counted as a pending instalment — `allocated.pending_count` (**9**) agrees exactly with the `pending` view (**9**).
- Balance is derived, not a running counter: 2 receipts → `paid_amount 2,000`, `balance_amount 2,000`, `matured false` (no bonus granted early).
- The maturity benefit is only counted once every paying instalment is in **and** the date has passed.
- All 5 scheme views switch correctly and each exports: Scheme Master (1 row), Allocated (1), Pending (10), Received (1), Scheme Sales (0 → correct empty state).
- All **6** MIS views switch correctly with the right column headers (verified live): Non-Moving Items · Quiet Customers · Top Selling Items · Top Areas · Purity Profit · Item-wise Profit. Views with no data show a proper empty state rather than a broken table.

### Changeover Check
- A blank box is reported **"Not checked"**, never as agreement.
- A matching figure → **Agrees**; a 0.004 g difference (inside the 0.005 g tolerance) → **Agrees**. Tolerance logic is sound.
- Debtors/creditors lists are inline for chasing.

### Read-only audit
All **10** report screens expose **no** business-data write button. The only "save" on the Stock Report is *"Save current view"*, which writes a **UI grid/view preference** (`grid_pref` / saved views), not a book. `MisReports`, `Changeover` and `Registers` contain no `window.api` call other than reads, `file:saveText` and `print:html`.

### Export / print reachability
Every export and print action that exists **works and produces a real file** — verified by intercepting the `file:saveText` / `print:html` IPC channels and checking the byte counts:
`stock-report.csv` (106 B) · `day-book-2026-07-21.csv` (838 B) + `print:html` 3,727 B · `old-gold-….xls` (2,109 B) · `ledger-Asha.csv` · `outstanding-money.csv` (107 B) · `trial-balance-….csv` (299 B) · `profit-loss-….doc` · `balance-sheet-….csv` · `gstr1-….csv` · `gstr2-….csv` · `hsn-summary-….csv` · `journal` · `-register-….csv` · `mis-itemProfit.csv` · `scheme-{master,allocated,pending,received,sales}.csv` · `changeover-….csv`. **Zero** console errors or IPC errors across the entire sweep.

---

## 2. Incorrect / suspicious business logic

Ranked. Every item has reproduction steps and expected-vs-actual in §5.

### Critical

| # | Defect | Where |
|---|---|---|
| **C1** | **Trading Account has no Opening Stock — gross profit equals turnover for any period that doesn't start at the shop's first transaction.** `computeBooks` defaults `openingStock = 0` and the UI never passes it, so the line is filtered out entirely. | `api.cjs:1674,1875,6541-6544` · `AccountBooks.tsx:118,240` |
| **C2** | **The Balance Sheet and Trial Balance are functions of `from`, not just `to`.** GST Payable / TCS / TDS / TCS Receivable are *period movements* but printed on an *as-on* statement. Capital is the plug, so the sheet still foots while being materially wrong. | `api.cjs:1761-1767, 6490-6533, 6574-6613` |
| **C3** | **GSTR-1 omits sales-return credit notes and stock-settlement invoices.** `gstReturn('OUT')` reads only the `sale` table. | `api.cjs:6357-6364` vs `1761` |
| **C4** | **GSTR-2 omits purchase-return debit notes and *all* refinery GST.** `gstReturn('IN')` reads only `purchase`. | `api.cjs:6349-6356` vs `1762` |
| **C5** | **MIS profit restates closed bills; sales returns are never netted.** `mis` has **no** `sale_return` reference anywhere. | `api.cjs:5320-5430` |

### High

| # | Defect | Where |
|---|---|---|
| **H1** | **Day Book computes sales returns, purchase returns and settlements, then throws them away** — not on screen, not in the print/export. | `api.cjs:5965-5984` (computed) · `DayBook.tsx` (never read) |
| **H2** | **Day Book "Receipts · Money in" / "Payments · Money out" tiles are voucher-only subtotals** — a cash purchase, an URD payout or a purchase return moves the drawer but appears in neither tile, contradicting the Cash/Bank strip on the same screen. | `api.cjs:5997-6002` · `DayBook.tsx:74-75` |
| **H3** | **Outstanding → Metal (g) lists fully-paid cash customers as gold debtors — and the existing test suite asserts this as correct.** Every sale posts `fine_out` to the party khata regardless of settlement. | `api.cjs:2542, 2547-2557` · `test/outstanding.cjs:97-99` |
| **H20** | **The printed khata does not foot on the Dr side when the balance is Cr.** Both columns print `max(dr, cr)`; the "By Balance c/d" line is added only to the Cr column and only on a Dr balance, so a Cr-balance party shows an **empty Dr column labelled `Total 20,000.00`**. | `api.cjs:5474, 5696` · `Ledger.tsx:247, 263, 273` |
| **H21** | **Trial Balance Sundry Debtors and Outstanding → Money are struck on different dates.** `outstandingList` reads `party.list({})` with **no date predicate**; `computeBooks` uses `entry_date <= @asOn`. They agree today and diverge for every historical period. | `api.cjs:5733` vs `1820-1829` |
| **H22** | **Karagir issue/receive accept an unvalidated `karagir_id`.** No `throw` guard (unlike `order.save:3471` and `refinery.save:3260`), so metal leaves `loose_stock` and posts a `metal_entry` with `party_id = NULL` — the grams are on nobody's khata and in no inventory. | `api.cjs:3827-3836, 3911-3924` |
| **H23** | **Gold-saving-scheme grams are tracked by no ledger at all.** `gss.receive` writes `gss_receipt` + `ledger_entry` only — no `loose_stock`, no `metal_entry`. Scheme metal appears in no inventory, no khata and no outstanding list, in either direction. | `api.cjs:4949-4965` |
| **H4** | **The Journal never foots but prints a "Total" on both sides.** Raw `ledger_entry` with no balancing line — out by ~100% of one bill per document. | `api.cjs:5793-5809` · `Registers.tsx:173-179` |
| **H5** | **`is_urd` is never written on any outflow.** URD stock can only rise; the non-URD gold bucket can go **negative**. | `api.cjs:2394, 2750, 3424` (only IN writers) |
| **H6** | **Changeover: every keystroke unmounts the table and destroys the input being typed into.** Undebounced, ~21 SQL statements per keystroke. | `Changeover.tsx:21-24, 60` |
| **H7** | **Changeover's "Stock at cost" and `uncostedPieces` are "now", not as-of `as_on`** — on the one screen built for reconciling against an old system as on a past date. | `api.cjs:1837-1839, 6282, 6303` |
| **H8** | **`from > to` is accepted everywhere.** Day Book shows an *inverted* stock position (metal apparently appears); Changeover silently zeroes period figures and prints `GST payable 0.00`. | `api.cjs:5944, 6247` · no `min` on the date inputs |
| **H9** | **Scheme Reports has no date filter at all**, though `schemeReport` accepts `from`/`to` for 4 of 5 kinds. | `MisReports.tsx:198` |
| **H10** | **The MIS toolbar unmounts on every filter change** — view selector, dates, This FY/Last FY and Export all vanish into a skeleton. | `MisReports.tsx:93` (before the toolbar at `:98`) |
| **H11** | **Every MIS numeric cell goes through `money()`** — 12 columns mis-formatted; weights lose the 3rd decimal, counts render `1.00`. | `MisReports.tsx:181` |
| **H12** | **Trial Balance `drTotal = crTotal = max(…)`**; the raw `difference` is returned but read by no UI, so the plug's magnitude is hidden. | `api.cjs:6532` · `AccountBooks.tsx:107-110` |
| **H13** | **Closing stock is read from current inventory, not as-of `to`** — a historical balance sheet reports today's shelf and can show a negative Capital Account. | `api.cjs:1837-1839` |
| **H14** | **Trading "Purchases" disagrees with the Purchase Register and GSTR-2** by `paid_fine_amount`, with no reconciling line anywhere. | `api.cjs:1709` vs `5831` / `6351` |
| **H15** | **An over-discounted bill books revenue and discount that never happened** — ₹1,00,000 revenue and ₹1,50,000 discount on a bill that collected ₹0. | `api.cjs:1688` vs `calc.cjs:181` |
| **H16** | **`hsnSummary` silently drops an entire weightwise bill** when `SUM(item_total) = 0`. | `api.cjs:6442` |
| **H17** | **An empty `company.state` or `sale.state` converts every supply to Inter-state IGST.** Free-text fields, no validation. | `api.cjs:6347, 6367` |
| **H18** | **Stock Report `Edit Stock` is a `daily`-permission write to cost and rate data with no audit row** and an 18-column server-side whitelist behind a report endpoint. | `api.cjs:800-851` · `main.cjs:148,236` |
| **H19** | **A returned sale bill's `sale_urd` row survives** — no reversal row anywhere — so the Old Gold Report and the safe stay permanently over-stated. | `api.cjs:4094-4292` (no `sale_urd`) |

### Medium
M1 Old Gold "Month by Month" is not re-filtered by the source Segmented (verified on screen) · M2 Ledger has no Print and CSV-only export · M3 Cash Book account selector hard-coded to 2 accounts · M4 no party/doc filter on any Registers tab; no Settlement/Refinery/URD/Karagir book · M5 GSTR-3B and TCS/TDS have no print **and no export** (README claims "every view exports") · M6 register columns don't foot for bills with Other Charges / TCS / card fee / sub-tax · M7 Sales Register mixes GST-exempt supplies into "Taxable" · M8 Stock "Value at Cost" excludes the stone & diamond cost shown beside it · M9 Stock shows two different gross-weight totals; export drops loose lots and all total rows · M10 `topItems` groups by free-text `item_name`, so a rename splits history · M11 `topAreas` reads a stale bill-time snapshot and never falls back to `party.area` · M12 `dormant.lifetime` ignores returns and is capped at 100 with no "N of M" · M13 `allocated.Due` diverges from the `pending` view after a scheme merge · M14 Scheme `'Paying'` is sniffed as grams (`"11.000"`), counts print as rupees · M15 Changeover rounds gram differences to 2 dp and false-positives at exactly the tolerance · M16 Changeover `uncostedPieces` isn't as-of, metal-scoped, or loose-aware · M17 Day Book has no empty state (`Empty` is imported and never used) · M18 MIS / Changeover / Registers never render `rep.error` (8 other screens do) · M19 Old Gold search `%`/`_` are unescaped wildcards, unlike `reports.stock` · M20 no shop-wide metal journal / gold khata for all parties · **M21 GSS deposits never reach the party ledger, so Outstanding is blind to scheme money held** (`api.cjs:4955-4965`) — while redemption *does* credit the party (`2434-2438`), so the khata is credited for money never debited to it · **M22 `metal_entry` has no index at all**; `metalOutstanding` runs two correlated subqueries per party over a full scan — `O(parties × entries)` · **M23 `accountCumStock` `seq` is captured in the money loop first**, so same-day metal-only documents sort after money ones and the running *Balance g* on a same-day row is not the true balance at that moment · **M24 `isBoth` CSV omits the totals row the screen prints**, and writes raw signed floats where the screen writes `"9,500.00 Dr"` · **M25 `accountCumStock` `particulars` takes the money leg's wording** — a sale reads "Sales Account" instead of "Sale bill", discarding the better metal-leg text.

### Low
L1 Old Gold search covers only bill no + customer · L2 Stock group purity prints `0.00%` where the footer prints blank · L3 `looseTotals.uncosted` computed but never displayed · L4 account lookup by hard-coded English name — renaming "Cash Account" silently voids the money trail · L5 `gstRegister` is dead API surface · L6 dead imports in `DayBook.tsx` · L7 no date-range sanity check on any report · L8 Day Book print puts money-**out** in the "Cash" column and money-**in** in the "Credit" column · **L9 the metal-ledger Opening Balance row is undated while the money one is dated** (`api.cjs:5680` vs `5460`) — two conventions on one screen · **L10 the Outstanding export drops Mobile and Party Type**, which the screen shows — the exported sheet is unusable for calling debtors · **L11 `metalLedger`'s "By Balance c/d" guard uses the money tolerance** (0.005) in grams, so a 0.003 g closing produces no balancing row while `grandTotal` still prints.

---

## 3. Missing reports, filters, totals, exports

| Missing | Evidence |
|---|---|
| **Opening-stock input on Accounting Books** | The API parameter exists (`api.cjs:6537,6574`) and is reachable from nowhere in the UI. Root cause of C1. |
| **Date filter on Scheme Reports** | `schemeReport({kind})` only; `from`/`to` honoured for pending/received/sales/allocated. Root cause of H9. |
| **Print + export on GSTR-3B and TCS/TDS** | `Summary3B` and `TcsTds` render a bare `.card` with no `ReportActions`. All other 9 GST tabs have it. |
| **Print + Excel/Word on Ledger / Khata** | Bare `exportCsv()` button → CSV only. Every other report uses `ReportActions`. |
| **Account selector for the Cash/Bank Book** | `Select` hard-codes `['Cash Account','Bank Account']`. A shop with an SBI account **cannot open its bank book** — the Day Book lists it, but nothing can show it in detail. |
| **Party / document-number filter on all Registers tabs** | A shop with 4,000 bills in an FY cannot find one. `accountCumStock` already shows the `@search` pattern to copy. |
| **Shop-wide metal journal** (Dr/Cr fine grams across all parties) | `metal_entry` is exposed only per-party. The owner cannot answer "how much gold do I owe my customers in total?" from any screen. |
| **Party filter on Outstanding; age of oldest debt** | No search box, no ageing. |
| **Ledger date shortcuts** | `AccountBooks`, `GstReports`, `Registers`, `MisReports`, `OldGoldReport` and `DayBook` all have Today/This-FY/This-Month buttons. The **Ledger has none** — a user with 500 rows must pick two dates by hand to see today. |
| **Doc-type filter and in-statement search on the Ledger** | Nine document types (SALE, PURCHASE, URD, REFINERY, RECEIPT, PAYMENT, SALERET, PURRET, SETTLE, scheme redemption, order advance) interleave with no way to isolate one, and no search. `accountCumStock` already shows the `@search` pattern to copy. |
| **Outstanding struck "as on" a date** | `metalOutstanding` (`api.cjs:5703`) and `outstandingList` (`:5728`) take no date, while `computeBooks:1824` has the SQL ready. This is the enabler for H21 and blocks any period-end receivables statement. |
| **`accountCumStock` Making / Wastage columns** | Acknowledged as a gap at `docs/VIDEO-SPEC-2.md:142-144`; still open. |
| **Stock-Settlement / Refinery / Old-Gold / Karagir registers** | Four document types carry GST and feed GSTR-3B but have no book. |
| **GSTR-1 section-wise breakup** (B2B invoices / B2B CS / B2C / credit notes / nil-rated / exempt), 11A cess, UQC/qty | `gstReturn` returns two flat buckets. |
| **GST-portal JSON** (GSTR-1 / IFF / 3B) | `export.ts` emits only HTML-table CSV/Excel/Word. |
| **GSTR-1 ↔ GSTR-3B reconciliation view** | C3/C4 mean they cannot tie; nothing flags it. The footer even claims "These match the GST line in the Accounting Books" — true vs the books, false vs GSTR-1/2. |
| **HSN table inside the GSTR-1 tab** | HSN is a sibling tab; in the real return it is GSTR-1 Table 12. |
| **Total rows in the Stock export** | `exportData` emits no totals row at all and drops the on-hand loose lots, while the screen promises "Print and export include every match". |
| **Pagination/virtualisation on MIS tables** | `nonMoving` is unbounded server-side; a 20,000-piece shop materialises a 20,000-row `<table>` on every filter change. |

---

## 4. Pass/fail summary per report

| Report / tab | Renders | Filters | Totals vs books | Metal split | Exports | Verdict |
|---|---|---|---|---|---|---|
| **Stock Report** | PASS | PASS | PASS | PASS | PASS | **PASS** with M8, M9, H18 |
| **Day Book** | PASS | PASS | **FAIL** | PASS | PASS | **FAIL** — H1, H2, H5, H8, M17 |
| **Old Gold Report** | PASS | PASS | PASS | PASS | PASS | **FAIL** — M1, H19, M19 |
| **Ledger / Khata** (Money) | PASS | PASS | PASS | PASS | **FAIL** | **FAIL** — H20 (does not foot on Cr) |
| **Ledger / Khata** (Metal) | PASS | PASS | PASS | PASS | **FAIL** | **FAIL** — H20, L9, L11 |
| **Ledger / Khata** (Money+Metal) | PASS | PASS | PASS | PASS | **FAIL** | **FAIL** — H20, M23, M24, M25 |
| **Outstanding** (Money) | PASS | n/a | **FAIL** | n/a | PASS | **FAIL** — H21 (no as-on date), M21 (blind to scheme money) |
| **Outstanding** (Metal) | PASS | PASS | **FAIL** | PASS | PASS | **FAIL** — H3, H21, M22, L10 |
| **Accounting Books** — Trial Balance | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — C2, H12, H13, H14, H15, H21 |
| **Accounting Books** — P&L | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — C1, H14, H15 |
| **Accounting Books** — Balance Sheet | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — C2, H13, H15 |
| **Cash Book & Registers** — Cash/Bank | PASS | PASS | PASS | n/a | PASS | **PASS** — M3, M4 |
| **— Journal | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — H4 |
| **— Sales & Purchase Books | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — M6, M7 |
| **GST** — GSTR-1 | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — C3, H17, M6, M7 |
| **GST** — GSTR-2 | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — C4, H17 |
| **GST** — GSTR-3B | PASS | PASS | PASS | n/a | **FAIL** | **FAIL** — M5 (no export/print) |
| **GST** — HSN Summary | PASS | PASS | **FAIL** | n/a | PASS | **FAIL** — H16 |
| **GST** — TCS / TDS | PASS | PASS | PASS | n/a | **FAIL** | **FAIL** — M5 (no export/print) |
| **MIS & Scheme** — MIS | PASS | **FAIL** | **FAIL** | n/a | PASS | **FAIL** — H11, C5, M10-M12 (H10 source-confirmed) |
| **MIS & Scheme** — Gold Scheme | PASS | **FAIL** | **FAIL** | n/a | PASS | **FAIL** — H9, H23, M13, M14, M21 |
| **Changeover Check** | PASS | **FAIL** | **FAIL** | **FAIL** | PASS | **FAIL** — H6, H7, H8, H21, M15, M16 |
| **Read-only guarantee** | PASS | — | — | — | — | **PASS** — 10/10 screens clean |

**Totals: 7 PASS · 16 FAIL** across 24 screens/tabs. 24 defects Critical/High, 25 Medium, 11 Low.

---

## 5. Reproduction steps — expected vs actual

### C1 — Trading Account has no Opening Stock *(Critical)*

1. 15-Apr-2026: `Purchase` MI1, Gold, 20 g net @ 100% touch, rate 5,000/g, GST 0 → **₹1,00,502.51**; tag one 20 g piece at Cost/Gm 5,000 → stock **₹1,00,000**.
2. 20-Jul: sell 6 pieces; 21-Jul: buy 10 g × 2 with 3% GST.
3. Accounting Books → Profit & Loss → dates `2026-04-15` → `2026-07-22`.
4. Observed: Trading Dr = **Purchases 1,00,502.51 · Old Gold Purchase 51,120.00** only. **No "Opening Stock" line.** Gross Profit **₹1,23,149.89**.

| | Expected | Actual |
|---|---|---|
| Opening Stock | **₹1,00,000** (20 g still on the shelf) | **absent** |
| Gross Profit | 1,73,400 + 1,54,772 − 1,00,000 − 51,120 = **₹1,77,052** | **₹1,23,149.89** |
| Overstatement | — | **₹53,902 = the entire opening stock** |

A narrower case: buy 100 g on 10-Apr, sell all of it on 10-Sep. P&L for Sep shows `trading.dr = []`, Gross Profit = **turnover**. True gross profit was (6,000 − 5,020.96) × 100.083 = **₹97,985**; the app reports **₹6,00,498** — overstated by **₹5,02,513 (6.1×)**.

---

### C2 — Balance Sheet / Trial Balance depend on `from` *(Critical)*

3 sales of ₹1,00,000 + 3% GST + 1% TCS (Apr / Jul / Sep), 2 karagir receipts with 2% TDS. Balance Sheet **as on 2026-09-10**:

| `from` | Capital | GST Payable | TCS | TDS |
|---|---|---|---|---|
| 2026-04-10 | ₹2,90,000 | ₹9,000 | ₹3,090 | ₹200 |
| 2026-07-15 | ₹2,94,130 | ₹6,000 | ₹2,060 | ₹100 |
| 2026-09-10 | ₹2,98,260 | ₹3,000 | ₹1,030 | ₹0 |

**Expected:** one balance sheet for a given date (an as-on statement is a function of `to`).
**Actual:** capital moves by ₹8,260 and GST Payable by ₹6,000 for the same date, with no transaction between. Both foot perfectly, because capital is the plug. The same data makes the Trial Balance report `difference = 0` for one window and `99,130` for another — both labelled "Trial Balance as on 2026-09-10".

---

### C3 — GSTR-1 omits credit notes *(Critical)*

Same day: 2 in-state sales ₹1,00,000 + 3,000 GST each, one sales return ₹1,00,000 + 3,000 GST, one settlement IN 10 g @ 5,000 = ₹50,000 + 3% GST.

| | Expected (3B) | Actual (GSTR-1) |
|---|---|---|
| Output tax | **19,514.94** | **21,014.94** |
| Difference | | **+1,500** (credit note not applied) **−1,500** (settlement not listed) |

GSTR-1 has no Table 9B/9C/9D credit-note section and no settlement rows, so a shop filing from it overstates output tax by the full GST on returns and understates it by any settlement.

---

### C4 — GSTR-2 omits debit notes and refinery GST *(Critical)*

Purchase ₹2,51,256.28 + ₹7,537.69 GST; debit note ₹50,251.26 + ₹1,507.54; refinery ₹1,000 charges + ₹180 GST.

| | Expected (= GSTR-3B) | Actual (GSTR-2) |
|---|---|---|
| Input tax credit | **6,030.15** | **7,537.69** — overstated by ₹1,507.54 (25%) |
| with the refinery job | **6,210.15** | **6,030.15** — 100% of refinery ITC missing |

---

### C5 — MIS restates closed bills *(Critical)*

Sell a 9.160 g ring for ₹60,000 (cost ₹54,960, profit ₹5,040), then return it in full. `sale_return` carries a ₹60,000 credit note; `tag_stock.status` reverts to `IN_STOCK`.

**Expected:** Purity Profit **₹0** for a trade that never happened; the piece not in Non-Moving.
**Actual:** `purityProfit` still books revenue ₹60,000 / cost ₹54,960 / profit **₹5,040**; `nonMoving` now lists the piece as ₹54,960 of dead stock; `topItems` counts the line; the "Profit at Cost" tile is overstated by ₹5,040. Nothing discloses it — `uncostedSold` counts only *missing costs*.

---

### H1 — Day Book drops returns *(High)*

21-Jul: one cash sale ₹1,16,802; one sales return ₹77,868; one old-gold bill ₹18,000 (₹10,000 paid); vouchers ₹5,000 in / ₹2,000 out.

**Observed Day Book text:** `Total Sales 0.00 | 2,01,468.00` · `Old Gold Bills 10,000.00 | 8,000.00` · `Voucher Receipt 5,000.00` · `Voucher Payment 2,000.00`. **No return row.** CSV export (838 bytes) likewise.

**Expected:** Sales ₹2,01,468 **less** a Sales Return row of ₹77,868.
**Actual:** the day's trade reads as ₹2,01,468 gross of sales with no offset, while the drawer moved ₹1,05,802. Trade overstated by ₹77,868; the gap is invisible on screen and on paper. The API *does* return `sales_return.amt = 77,868` — `DayBook.tsx` simply never references the field.

---

### H3 — Outstanding by weight lists cash customers — and a test asserts it as correct *(High)*

Party buys 3 pieces and **pays every bill in full in cash**.

**Expected:** outstanding metal **₹0 / 0.000 g** — no metal remains owed.
**Actual:** gold khata Dr 27.480 / Cr 14.992 → **12.488 g Dr**, and `Outstanding → Metal (g)` lists the party as a gold debtor. On a metal-basis bill the same test gave `pending_wt = 9.320 g` but `Outstanding` showed **36.800 g** — overstated by 27.480 g of fully-paid cash sales.

Cause: `api.cjs:2542` posts `fine_out` for every sale line with a `party_id`, with no condition on settlement or on old gold having actually changed hands.

**This is why it has survived.** `test/outstanding.cjs:97-99` encodes the bug as the intended behaviour:

```js
// The gold is still owed — a cash receipt does not touch the metal khata.
check('but the gold is still outstanding',
  api.reports.outstandingList({ basis: 'metal', metal: 'Gold' }).debtors.length, 1)
```

The customer in that test bought a 10 g ring on credit (`:50-58`), paid the **full ₹50,000** by receipt voucher (`:91-94`), is correctly dropped from the money list (`:96`), and is then asserted to **still owe 10 g of gold**. Fixing H3 will turn a green test red — it must be updated deliberately, and the intent decided, rather than the fix being quietly reverted.

---

### H20 — Printed khata does not foot on a Cr balance *(High)*

1. Suppliers → add a supplier with **Opening Balance ₹20,000 Cr** and no transactions.
2. Ledger / Khata → Money → pick that supplier.

**Expected:** `By Balance b/d 20,000.00` in the **Dr** column, so both columns foot to 20,000.
**Actual:** the Dr column contains **zero rows** but its `tfoot` prints `Total 20,000.00`; the Cr column prints `Opening Balance 20,000.00 / Total 20,000.00`. The Dr column foots to 0 and is labelled 20,000.

Cause: `grandTotal = Math.max(drTotal, crTotal)` (`api.cjs:5474`) is printed in **both** feet (`Ledger.tsx:247` and `:273`), and the balancing row is added only to the Cr column and only when `closingSide === 'Dr'` (`Ledger.tsx:263`). Same root cause on the Metal tab (`api.cjs:5696`).

---

### H21 — Sundry Debtors and Outstanding struck on different dates *(High)*

1. Sale ₹50,000 on credit to Ramesh on **2026-03-20**; receipt ₹50,000 on **2026-04-05**.
2. Accounting Books → Trial Balance → dates `2026-04-01` to `2026-03-31`… i.e. any window ending before 5-Apr.

**Expected:** both screens say the same thing.
**Actual:** `Sundry Debtors` on the Trial Balance is **₹50,000** (it filters `l.entry_date <= @asOn`, `api.cjs:1824`); `Outstanding → Money` shows **nothing** (it reads `party.list({})`, `api.cjs:5733`, with **no date predicate**). Today they agree only because today is after both dates — which is why my empirical check found them reconciling.

**Compounding:** `reports.reconcile` computes the debtors figure *as-of a past `as_on`* and then labels the row *"Outstanding → Money. Compare customer by customer"* (`api.cjs:6276-6277`). For any period other than today that instruction is wrong, and the user is sent to a screen that cannot show them the number being compared against.

---

### H22 — Karagir metal can vanish from every statement *(High)*

`karagir.issue` / `karagir.receive` write `loose_stock` and `metal_entry` using whatever `karagir_id` the payload carries, with **no validation** — unlike `order.save` (`'An order needs a customer.'`) and `refinery.save` (`'Select the refiner…'`).

**Expected:** the document is refused without a karagir.
**Actual:** metal leaves physical stock into a `metal_entry` row with `party_id = NULL`. The grams are on **nobody's** khata, in no inventory, and in no outstanding report — the gold simply disappears from the books while remaining in the shop. There is also no on-hand guard on the issue.

---

### H23 — Scheme grams are tracked by nothing *(High)*

`gss.receive` writes `gss_receipt` + `ledger_entry` and nothing else. A grep for `gss_weight` finds **no `loose_stock` insert and no `metal_entry` insert anywhere**.

A *Weight Wise* member paying 10 instalments of 1 g at ₹6,500/g = ₹65,000:

| Statement | Shows |
|---|---|
| `looseStock.summary` / Stock Report / `reconcile.stock_fine` | **grams not in the safe** — physical gold understated by 10 g |
| `party.metalBalance` / the member's gold khata | **0** |
| `metalOutstanding` | **absent** |
| Redemption (`2040-2041`) | writes `sale.gss_weight`, posts **no** `metal_entry` and **no** `loose_stock OUT` |

The shop is holding a customer's grams that appear in **no** inventory, **no** khata and **no** outstanding report, in either direction. (Distinct from the metal-**basis** sale, where `pending_wt` *is* correctly tracked — that one passes.)

---

### H4 — Journal does not foot *(High)*

One cash sale, ₹1,00,000, no URD, no scheme. The sale writes: party Dr 1,00,000 · party Cr 1,00,000 · Cash Dr 1,00,000.

**Expected:** a balancing line, or a "does not foot by design" note.
**Actual:** `Total Debit 2,00,000 · Total Credit 1,00,000` printed as a `tfoot` under "Total" — reads as a balanced journal. `trialBalance` *does* add a `Capital / Opening Difference` line for exactly this reason (`api.cjs:6527-6531`); the Journal has no equivalent. A ₹5-lakh week of cash sales shows a ₹5-lakh phantom imbalance.

---

### H6 — Changeover destroys the field you are typing in *(High)*

1. Changeover Check → click the first "Your old books" box → type `45000`.
2. Observed: `keptFocusThrough5Keystrokes: false`, field value `""`. Focus is lost after the **first** keystroke, so each digit needs a re-click.

**Expected:** the input keeps focus; only the Difference column updates.
**Actual:** `set()` creates a new `theirs` object per keystroke → `useAsync` deps change → `loading` flips true → `Changeover.tsx:60` unmounts the whole table including the focused `<input>`. Also undebounced (the app has `useDebounced` used by 13 other pages), ~21 SQL statements per keystroke, 9 of which are unindexed full table scans.

---

### H9 — Scheme Reports has no date filter *(High)*

`pending(all) = 9` vs `pending(D1..D1) = 0`. **Expected:** a date control. **Actual:** `SchemeReports` calls `schemeReport({ kind })` with no dates and renders only a `Segmented` + `ReportActions` — 0 date inputs. The API honours `from`/`to` for pending, received, sales and allocated, so the capability exists and is unreachable. "Pending" always returns the entire lifetime backlog.

---

### H10 — MIS toolbar vanishes on every filter change *(High — source-confirmed, probe inconclusive)*

`MisReports.tsx:93` — `if (rep.loading || !d) return <Loading rows={6} />` — sits **before** the `<div className="toolbar">` at `:98`. `useAsync` sets `loading = true` synchronously in its effect (`ui.tsx:74`), so the toolbar and the loading state are mutually exclusive **by construction**. `loading` also initialises to `true`, so the page's first paint has no controls at all.

**Expected:** the view selector, dates, "This FY"/"Last FY" and Export/Print stay mounted; only the table dims.
**Actual:** every one of them is replaced by a 6-bar skeleton for the full duration of `reports.mis` — which recompiles a statement **per `itemProfit` row** (`api.cjs:5401`), so on 5,000 sold lines that is 5,000 statement compiles on every filter change.

*Honest caveat:* my UI probe could not trigger it. The default MIS view is **Non-Moving Items**, which is one of the two views the code deliberately excludes from the date range (`MisReports.tsx:54-55`), so the probe found only 2 controls (view Select + "Quiet after days") and no date input to change — controls stayed 2 → 2 because **no refetch was triggered**, not because the toolbar survived. Switching to a dated view (Purity Profit / Top Selling Items) and changing a date reproduces it immediately. The defect is unambiguous in the source; treat it as confirmed on reading, and the one-line fix is to move the early return below the toolbar.

---

### H11 — MIS number formatting *(High)* — captured live off the screen

Item-wise Profit view, actual rendered cells:

```
Bill  Date        Customer  Tag       Item     Purity  Fine Wt  Cost/Gm    Cost       Sold For    Profit  Margin %  Days Held
COM1  21/Jul/2026 Asha      RIN00001  Ring     91.60   10.99   5,000.00   54,960.00   75,600.00  20,640.00  27.30    1.00
COM2  21/Jul/2026 Bhavesh   BAN00001  Bangle   100.00  20.00   5,000.00   1,00,000.00 1,20,000.00 20,000.00  16.67    97.00
```

Every cell goes through `money()` (`MisReports.tsx:181`), which is 2 dp with thousands separators. So:

| Should be | Renders | Column |
|---|---|---|
| `10.992 g` | **`10.99`** | Fine Wt — 3rd decimal computed server-side (`calc.r3`), sent, then discarded |
| `20.000 g` | **`20.00`** | Fine Wt |
| `91.6 %` | **`91.60`** | Purity — no `%` sign |
| `100 %` | **`100.00`** | Purity |
| `1 day` | **`1.00`** | Days Held |
| `97 days` | **`97.00`** | Days Held |

The same failure hits 12 columns across the pack — `Age (days)`, `Quiet (days)`, `Bills`, `Lines`, `Qty`, `Pieces`, `Net Wt` (`1,234.567` → `1,234.57`). A `fine_wt` of `9.167` renders `9.17`, **overstating** the weight by 0.003 g, and a 90-row Non-Moving list will not sum against a 3-dp physical count.

The same concept is formatted two different ways in two tabs: `purityProfit.Purity` is a **string** `"91.6%"` (`api.cjs:5380`) and prints raw, while `itemProfit.Purity` is a **number** and prints `"91.60"`.

---

### M1 — Old Gold "Month by Month" ignores the source filter *(Medium)* — verified on screen

Period `2026-06-01` → `2026-07-22` (2 months). Source = **All** vs **Old gold bills**:

```
Both show:  2026-06  1 bill  6.000 g  ₹21,120.00
            2026-07  2 bills 9.000 g  ₹30,000.00
```

**Expected:** with source = Old gold bills the card must exclude the sale-bill line.
**Actual:** identical — `byMonth` is built server-side from all rows (`api.cjs:5905-5910`) and rendered raw at `OldGoldReport.tsx:176`. The card then contradicts the six filtered figures above it. The visibility gate `byMonth.length > 1` is unfiltered too, so the card can appear only in the wrong filter state. The two adjacent stat tiles are hard-wired to `bySource.SALE`/`bySource.URD` and never re-scope either.

---

### M2 / M3 / M5 — Export and filter gaps *(Medium)* — verified on screen

| Screen | Observed | Every other report |
|---|---|---|
| **Ledger / Khata** | buttons `[Receive, New Bill, Money, Metal, Money + Metal, Export]`. No Print. Export produced `ledger-Asha.csv` on a **direct click** — CSV only. | Print + CSV + Excel + Word |
| **GSTR-3B** | `no-export-button` | Print + CSV + Excel + Word |
| **TCS / TDS** | `no-export-button` | Print + CSV + Excel + Word |
| **Cash/Bank Book** | account options `["Cash Account","Bank Account"]` only | — a second bank account **cannot** be opened in any book |

---

### M6 — Register columns do not foot *(Medium)*

Sale: `other_amount 500`, `tcs_pct 1`, bill of ₹1,20,000 + 3,600 GST.

**Expected:** Taxable + GST = Total.
**Actual:** `120,000 + 3,600 = 123,600` vs `total 125,336`. **Gap ₹1,736** = other 500 + TCS 1,236. There is no Other/TCS column, so the footer visibly disagrees with the row above it, and the CSV is unusable for a return. Same class for Purchase (gap = `sub_tax + tcs`), and for a card fee (gap = `card_charge_customer`).

---

### M7 — Sales Register mixes exempt supplies *(Medium)*

One taxable bill ₹1,20,000 + 3,600 GST; one **GST-exempt** bill ₹60,000.

| | Value |
|---|---|
| GSTR-1 taxable | **₹1,20,000** ✓ |
| HSN taxable | **₹1,20,000** ✓ |
| **Sales Register "Taxable"** | **₹1,80,000** ✗ |

The exempt supply is folded into the taxable column with no flag, so a shop filing from the register over-reports taxable value by ₹60,000.

---

### M8 — Stock "Value at Cost" excludes stones *(Medium)*

Ring: gross 20 g, stone 2 g @ ₹3,000/g, purity 91.6%, Cost/Gm ₹5,000/fine g.

**Expected landed cost:** 16.488 × 5,000 + 6,000 = **₹88,440**.
**Actual card:** **₹82,440** — understated by **₹6,000 (6.8%)**, with no flag. `StoneAmt` and `DiamondAmt` sit in the same row as `Value at Cost` in the group table, inviting the reader to add them. Worse, `stone_rate` is not in `EDITABLE`, so a clerk changing `stone_wt` from 2 g to 5 g sees `StoneAmt` jump ₹6,000 → ₹15,000 while **Value at Cost does not move at all**. The Changeover screen's hint tells the user to check "Stock Report → Value at Cost", which is therefore not the figure it compares against.

---

### H8 — `from > to` accepted *(High)*

Day Book, `from = 2026-07-21`, `to = 2026-07-01`; gold tagged 500 g on 1-Jul, 200 g sold on 10-Jul.

**Expected:** reject or auto-swap (as `inventory.cjs:80` already does for entry dates).
**Actual:** `gold.opening.fine_wt = 300 g`, `gold.closing.fine_wt = 500 g` — the shop appears to have **gained 200 g on a day with no bills**, and it is printable. Changeover with `as_on` before the FY start gives `from > to`, so all `BETWEEN` queries match nothing: six figures print as `0.00` / `10000.00` with no indication the window is empty.

---

### H17 — Empty state → everything becomes IGST *(High)*

Clear **Settings → Company → State** (a free-text field, no validation), then open GSTR-1.

**Expected:** a warning, or a sensible fallback.
**Actual:** `homeState = ''`, so `placeOfSupply.toLowerCase() === ''` is false for every bill → **100% of output tax reported as IGST, 0 CGST, 0 SGST**. The customer's invoice shows CGST/SGST but the return shows IGST-only. Same for a blank `sale.state` on an individual bill.

---

## 6. Recommended implementation plan

Ordered by dependency and blast radius. Items 1–3 are prerequisites for trusting anything else on the screen.

### Phase 0 — Safety net (½ day)
1. Add `test/reports-audit.cjs` to `test:all`, built from `zz-audit-reports.cjs` + `zz-audit-ui.cjs` with the hand-computed expectations as permanent assertions. Add a July-period P&L case and a return/settlement Day Book case so C1 and H1 cannot regress. Add the MIS dated-view case so H10 is caught by a test rather than by reading.
2. Add a **`from > to` guard** to every report entry point (`dayBook`, `reconcile`, `cashBook`, `journal`, `register`, `trialBalance`, `profitAndLoss`, `balanceSheet`, `schemeReport`, `oldGold`) — return the same message `inventory.cjs:80` already uses. H8 disappears everywhere at once.
3. Render `rep.error` + a Retry on MIS, Changeover and Registers, matching the 8 screens that already do. M18.
3b. **Decide H3 and update the test that asserts the bug.** `test/outstanding.cjs:97-99` currently pins the metal-outstanding defect as correct. Agree the intended rule (only `weightwise` bills and genuine metal exchanges leave a gram balance), then change the test to pin the *correct* behaviour in the same commit as the fix — otherwise the next person to see it go red will revert the fix.

### Phase 1 — Correctness of the numbers (the highest-value work)
4. **Opening Stock (C1).** Derive it in `computeBooks` as stock-at-cost as-of `from − 1 day` (tagged `final_wt × purchase_rate` + loose at the period-average rate), so no UI plumbing is needed and the number can never be wrong. Keep the `openingStock` parameter for manual override. Add `min`/`max` on the Accounting Books date inputs so `to` cannot precede `from`. *Unblocks: the P&L, the Balance Sheet, Changeover, GST-3B's closing stock, the shop owner's single most-looked-at figure.*
5. **As-of vs period (C2, H13, H21).** Split `computeBooks` into `flows(from,to)` and `balances(asOf)`. Feed Trial Balance and Balance Sheet from `balances(to)` only. Keep capital as the plug, but surface the raw pre-plug `difference` on the Trial Balance (H12) so a plug of 41% of the column is visible rather than silently absorbed. Give `outstandingList` an `asOf` parameter and route Changeover's debtors row through it, so its "compare customer by customer" instruction is actually followable.
6. **Register footing (M6, M7).** Add `other_charges` and `tcs` columns to the Sales register and `tcs`/`sub_tax` to the Purchase register, and split the Sales book into *Taxable supplies* / *Exempt & nil-rated* so the Taxable column means one thing. Then make `taxable + gst + other + tcs = total` on every row and in every export.
7. **GST return completeness (C3, C4, H16, H17).** Add a credit-note/debit-note section to `gstReturn`, include `stock_settlement` and `refinery`, include `purchase_return` in GSTR-2 ITC, and fix `hsnSummary` to allocate a weightwise bill's value by `net_wt` share when `SUM(item_total) = 0`. Guard `homeState`: fall back to the GSTIN state code or refuse to file with a clear message. Add a **GSTR-1 vs GSTR-3B reconciliation banner** — once 5–7 land they should tie, and the banner proves it.
8. **Metal movements (H3, H5, H19, H22, H23).** Add `is_urd` to every `loose_stock` outflow writer, propagating the metal's actual origin. Post `sale_metal.pending_wt` as a **distinct** `metal_entry` reason rather than folding it into "Sale bill". Write `sale_urd` reversal rows (plus an `is_urd=1, direction='OUT'` stock row and a `metal_entry` credit) in `saleReturn.save`. Give `gss.receive` a `loose_stock` + `metal_entry` posting so scheme grams exist somewhere. Add `if (!karagir_id) throw` plus an on-hand guard to `karagir.issue`/`receive`, matching `order.save` and `refinery.save`.
   **H3 needs a decision, not just a patch.** Only `weightwise` bills and genuine metal exchanges should leave a gram balance. That means `test/outstanding.cjs:97-99` — which asserts the opposite — must be rewritten deliberately, and the README's claim that old gold "still settles in rupees … not as metal" reconciled with `api.cjs:2543`.
9. **Metal index (M22).** `CREATE INDEX idx_metal_party ON metal_entry(party_id, metal, entry_date)` in `schema.sql` plus a migration in `db.cjs`. One line; `Outstanding → Metal` and both khata tabs currently cost `O(parties × entries)`.
10. **Statement footing (H20, M23, M24, M25).** Give each Dr/Cr column its own total plus the balancing figure carried from the other side, so both foot. Add a "By Balance b/d" on the Dr side for a Cr balance. Fix `seq` so metal-only and money-bearing documents on the same day order by real posting time, and take `particulars` from the metal leg where one exists.
11. **Day Book returns (H1, H2).** Render `sales_return`, `purchase_return` and `settlements` in the Transactions card *and* in `report()`; relabel the tiles or compute them from the Cash/Bank movement so they agree with the strip below.

### Phase 2 — Trustworthy read-backs
12. **Journal (H4).** Add the same `balancing` line the Trial Balance has, or a footnote stating the journal is single-entry and does not foot. Cheap and removes a false alarm every week.
13. **Purchases reconciliation (H14, H15).** Cap `bill_discount` at `bill_amount` on save, or charge `billAmount − taxable` to the P&L so an over-discount cannot invent a loss. Show a `Paid in fine` column in the Trading account so it ties to the Purchase Register and GSTR-2.
14. **MIS correctness (C5, M10, M11, M12).** Exclude `sale_return` lines and net returns from `purityProfit`, `itemProfit`, `topItems` and `dormant.lifetime`. Group `topItems` by `si.item_id` with `item_name` resolved live. `COALESCE(NULLIF(s.area,''), p.area)` in `topAreas`. Add `item_stock` loose lots to `nonMoving`.
15. **Stock valuation (M8, M9).** Report `Value at Cost` as metal + stone + diamond with the metal-only figure beside it, or label it explicitly. Emit the loose-lot section and a total row in the export. Show one gross-weight total.

### Phase 3 — Interaction defects (quick wins, all small)
16. **MIS toolbar (H10)** — move `if (rep.loading)` *below* the toolbar, or render the toolbar unconditionally and dim only the table. One-line move.
17. **Changeover (H6, H7, M15, M16)** — debounce `theirs` with the existing `useDebounced(value, 250)`; keep the table mounted while loading; `calc.r3` the difference for gram rows; date-bound `uncostedPieces` and include loose lots.
18. **Old Gold (M1, M19)** — compute `byMonth` in the renderer from the already-filtered `rows` and gate on the filtered month count; escape `%`/`_` in the search exactly as `reports.stock:5137-5138` already does; re-scope the two hard-wired stat tiles.
19. **Formatting (H11, M14)** — give the MIS and Scheme grids a per-column kind (`money` / `wt` / `int` / `text`) instead of sniffing the header string; 3 dp for grams, 0 dp for counts.
20. **Scheme Reports dates (H9)** — add date inputs + "This FY"/"Last FY" and pass `from`/`to` through; the API is ready.
21. **Export/print gaps (M2, M5)** — swap `Ledger`'s bare button for `ReportActions`; add `ReportActions` to `Summary3B` and `TcsTds`. The khata is *the* document a jeweller prints and hands to a customer, and it is currently the one report that cannot be printed.
22. **Cash Book account list (M3)** — drive the `Select` from `account.list()` with the exact predicate the Day Book already uses (`acc_type IN ('Cash','Bank') OR acc_group='Bank Accounts'`).
23. **Ledger ergonomics** — add Today/This-FY shortcuts, a doc-type filter and in-statement search; add Mobile + Party Type to the Outstanding export (L10).
24. **Empty state (M17)** — `DayBook.tsx` already imports `Empty` and never uses it; add a whole-sheet empty state.

### Phase 4 — Missing capability
25. Shop-wide metal journal; Outstanding as-on + ageing; Settlement/Refinery/URD/Karagir books; GSTR-1 section-wise breakup + 11A cess; portal JSON; HSN inside the GSTR-1 tab; `accountCumStock` making/wastage columns; pagination on MIS tables.
26. **Lock down the one write on a report screen (H18).** Move `tagStock:updateRows` into `CHANNEL_PERMISSION` at manager level, narrow the server-side whitelist to the six UI-editable columns, and write an `audit_event` row — the plumbing already exists (`main.cjs:210-217` stamps the actor) and is simply unused.

---

## 7. Harness files

Left in `test/` for reuse; all are read-only against throwaway databases.

| File | Purpose |
|---|---|
| `test/zz-audit-reports.cjs` | 133 hand-computed assertions across all 10 reports |
| `test/zz-audit-2.cjs` | Focused probes: card fee, TCS, metal-basis, loose stock, paging |
| `test/zz-audit-ui.cjs` | Drives the built app: every screen, tab, filter, export, print, empty state. **75 pass / 10 real defects / 0 console errors.** |
| `test/audit-reports.json`, `test/audit-ui.json`, `test/audit-ui-probe.json` | Machine-readable results |

**No business logic, schema or source file was modified.**
