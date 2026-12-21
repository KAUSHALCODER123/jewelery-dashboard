# Performance and scalability audit — Agent 10

Scope: Electron main process, one synchronous better-sqlite3 connection, desktop and LAN mobile sharing it. Findings are performance observations, not a concurrent-user capacity claim. Cross-reference ARCH-11: that audit's simplified in-memory 50k tag query was 413.4 ms and sales 18.3 ms; the measurements below call actual APIs against disk and are not directly comparable. No real shop database was opened.

## Measured results and limits

`evidence/perf-bench.cjs` creates separate disposable databases in the OS temp directory using `db.open`, bulk SQL transactions, and actual API methods. Each has one item, one customer, all tags in stock, all bills on one date, one synthetic ledger entry per bill, and no seeded sale items, payment splits, metal movements, purchase history or network traffic. This is deliberately sparse, not a realistic shop distribution. One warm single observation per operation, in sequence, on Intel Core Ultra 5 225H; milliseconds include synchronous API execution and object creation but exclude IPC, rendering, network and user interaction. `db.open/reopen` is database initialization only, not end-to-end Electron startup. Save adds one real API-created sale with one tag to each dataset; no concurrency or percentile claims. Full reproducible timings, row counts and plans: [perf-results.json](evidence/perf-results.json); script and logs are in `evidence/perf-*`.

| Operation (ms) | 5k tags / 1k bills | 50k / 20k | 200k / 100k |
|---|---:|---:|---:|
| DB open fresh / reopen | 45.48 / 12.74 | 34.49 / 21.99 | 46.04 / 35.51 |
| Dashboard / dashboard V2 | 1.45 / 2.65 | 12.89 / 24.65 | 81.15 / 124.23 |
| Sales list (500 cap) | 5.47 | 6.71 | 4.00 |
| Stock report page 1 (50) / all | 7.72 / 60.37 | 57.93 / 777.48 | 278.28 / 3969.01 |
| Legacy tag list, all | 42.00 | 467.52 | 3154.34 |
| Customer ledger | 2.54 | 38.85 | 197.41 |
| Outstanding / outstandingList | 0.36 / 0.30 | 2.53 / 1.61 | 6.65 / 6.83 |
| GST register / return / summary | 1.61 / 3.52 / 2.61 | 30.73 / 39.37 / 22.55 | 217.50 / 274.09 / 166.65 |
| Day book | 1.41 | 7.81 | 69.18 |
| Tag substring / exact barcode lookup | 0.82 / 0.23 | 6.97 / 0.27 | 55.28 / 0.21 |
| Customer name search | 0.20 | 1.51 | 13.13 |
| Bill save, one tagged line | 5.20 | 5.45 | 10.26 |
| Checkpoint + local backup copy | 7.50 | 16.72 | 39.18 |
| Backup bytes | 2,228,224 | 18,948,096 | 81,199,104 |

The backup measurement reproduces checkpoint plus local copy, not the save dialog, cloud upload, integrity check, or busy WAL reader case; see ARCH-08 for snapshot correctness. Customer search and outstanding are not representative of many customers: the fixture has only one, and search includes calculating that customer's growing ledger balance. GST rows have headers but no line items. Blank report tables and unrelated documents are near empty, so day book and dashboard results cannot establish realistic worst case. Whole-app startup, renderer load/scroll, actual LAN contention and multi-user throughput were not measured; **Blocked** by absence of a representative interactive concurrent-load harness in this probe. These limits must not be filled with estimates.

Build measured: `vite build --outDir <temp>/parivar-perf-build` completed in 2.29 s; JS 894.38 kB / 272.20 kB gzip, CSS 28.21 / 6.42 kB gzip, JPEG 71.03 kB. Vite warns the JS chunk exceeds 500 kB. PowerShell returned exit 1 because it treats Vite's stderr warning as a native error; the log confirms successful build. No startup or loading delay was measured. `src/lib/grid.tsx` manages columns and settings, not virtualized data rows; pagination exists on Stock Report. Virtualization should follow evidence of slow rendering, not be assumed necessary for every grid.

## Findings

### PERF-01 — Full stock export and legacy stock lists block the main process
- **Reporting agent / module / roles:** Agent 10; stock reporting and tag lists; owner, counter staff, LAN users.
- **Severity / verification:** P2 / Verified-runtime. **Measured.**
- **Description:** `reports.stock({})` materialized 200,000 rows in 3,969 ms and `tagStock.list` in 3,154 ms. Page 1 produced 50 rows in 278 ms. Stock Report's export deliberately requests all rows, and Branches also calls the legacy list. Main-process work is synchronous, so requests queued on the same event loop can wait for it; the exact UI delay and mobile contention are **theoretical**, not measured. This expands ARCH-11 with real API calls; it does not mean normal stock browsing returns all rows.
- **Repro:** Run `electron erp-audit/evidence/perf-bench.cjs` with `ELECTRON_RUN_AS_NODE` unset; compare stock.page and stock.all. Source: `src/pages/StockReport.tsx:81`, `:146`, `src/pages/Branches.tsx:151`, `electron/api.cjs:658`, `:5471`, `electron/inventory.cjs:104`.
- **Expected / actual:** Browse and export large stocks without long blocking / unpaged export materializes all pieces synchronously. **Evidence:** results JSON. **Root cause:** unbounded query and JS object creation; pagination only applies when `page` is supplied.
- **Business / user impact:** Large gold and silver inventories can delay counter actions while an export runs. **Recommended fix:** Retain paged browsing; make exports bounded batches with stable ordering and a visible progress/cancel flow, or constrain export filters. **Simpler alternative:** prompt for a narrower filter. **Effort:** M. **Dependencies:** preserve complete totals and loose-stock export semantics. **Regression:** compare paginated and exported rows and totals over multiple pages with concurrent requests; test no omitted/duplicate tags.

### PERF-02 — Stock page sorting lacks a matching composite index
- **Reporting agent / module / roles:** Agent 10; stock discovery; all stock users. **Severity / verification:** P2 / Verified-runtime. **Measured.**
- **Description:** On the 200k dataset, three page calls before a disposable `(status, tag COLLATE NOCASE)` index were 291.36, 262.11, 303.41 ms; after: 213.92, 189.17, 190.27 ms. The simplified matching row-selection plan changed from `idx_tag_status` plus `USE TEMP B-TREE FOR ORDER BY` to `perf_status_tag` without the sort. These are warm runs on one fixture, not a universal speedup; full page also computes all-match totals, so it still scans and cannot become constant-time just by indexing.
- **Repro:** Run `perf-index.cjs` after the benchmark; see `evidence/perf-index.json`. **Expected / actual:** avoid sorting every matching tag for the first page / existing status index requires temporary ordering. **Root cause:** filter and case-insensitive sort are not covered by a single index. **Files:** `electron/inventory.cjs:104`, `:120`, `electron/db.cjs:19`.
- **Business / user impact:** Stock browsing costs grow with stock size. **Fix:** Add the measured composite index in the migration path and profile other sorts and write overhead with realistic data. **Simpler alternative:** none that preserves this ordering. **Effort:** S. **Dependencies:** migration and disk/write cost. **Regression:** assert ordering including case and duplicate tie-breaks, filtering, and compare totals before/after index.

### PERF-03 — Substring tag search scans matches despite an indexed exact lookup
- **Reporting agent / module / roles:** Agent 10; billing search; counter staff. **Severity / verification:** P2 / Verified-runtime. **Measured.**
- **Description:** At 200k tags, `tagStock.search` took 55.28 ms for one exact-looking tag while `tagStock.exact` took 0.21 ms on the same fixture. Search plan uses `idx_stock_discovery` only for status, joins item rows and uses a temporary order B-tree; leading wildcard prevents a normal tag index seek. The exact method already has case-insensitive tag/HUID indexes. The two APIs have different result semantics; comparison demonstrates an available fast path, not a drop-in equivalent for all searches.
- **Repro:** Run benchmark; examine search plan in results. **Expected / actual:** a scanned barcode should seek its exact tag / broad search performs substring matching first. **Root cause / files:** `electron/api.cjs:900`, `electron/inventory.cjs:133`, `electron/db.cjs:24`. **Impact:** repeated barcode lookups consume main-process time on large trays. **Fix:** Route scanner/exact identifier workflows through the existing exact lookup, falling back to paged substring search when appropriate. **Simpler alternative:** explicit exact scan action. **Effort:** S. **Dependencies:** preserve sold/availability checks and barcode semantics. **Regression:** mixed-case tags, HUID, missing, sold and ambiguous inputs; compare results with existing billing behavior.

### PERF-04 — Sales register caps results without continuation
- **Reporting agent / module / roles:** Agent 10; sales list; owners and accounts staff. **Severity / verification:** P2 / Verified-runtime. **Measured:** all three datasets returned 500 rows despite 1k–100k bills. **Expected / actual:** users can reach every matching invoice / legacy `sale.list` limits to 500 with no continuation. **Repro:** run benchmark and inspect row counts; open Sales Register with more than 500 matching dates. **Evidence / root cause:** `electron/api.cjs:2001`, `src/pages/SalesList.tsx:15`; cross-reference ARCH-11. **Impact:** older invoice can be missed in a busy GST period. **Fix:** use existing `sale.page` (`electron/erp.cjs:61`) with visible paging and total; verify sorting/filter parity. **Simpler alternative:** require narrower date range and disclose truncation, though that still limits access. **Effort:** M. **Dependencies:** preserve return lookup and date filters. **Regression:** more than 500 same-date bills, navigate every page without duplicates or omissions; date and search filters.

### PERF-05 — Large ledger and GST outputs materialize all matching entries
- **Reporting agent / module / roles:** Agent 10; ledger and GST reports; accounts and owner. **Severity / verification:** P2 / Verified-runtime. **Measured:** at 100k synthetic bill headers, GST register returned 100k rows in 217.50 ms; GST return 100k in 274.09 ms; the one-customer ledger took 197.41 ms. These exclude IPC/rendering, and actual complexity depends on distribution and line items. **Repro:** benchmark with full-year dates. **Expected / actual:** browse large reports with bounded result transfer / APIs return all matching rows. **Evidence:** results JSON; `electron/api.cjs:5811`, `:6706`, `:6728`. **Root cause:** unbounded result arrays. **Impact:** long histories can delay accounting and main-process requests; actual screen time is unmeasured. **Fix:** server-side pagination for detail views, calculate full-range totals independently, batch complete exports. **Simpler alternative:** narrow date ranges with clear indication. **Effort:** M. **Dependencies:** preserve opening balances, running balances and GST totals across pages. **Regression:** compare all pages and running balances with full report, including date boundaries, returns and GST 3%/5% cases.

### PERF-06 — Per-line item-mode lookups and correlated party balances scale with input count
- **Reporting agent / module / roles:** Agent 10; sale read/save and customer accounts; counter and accounts staff. **Severity / verification:** P3 / Verified-source; performance impact **theoretical**, not separately timed. `sale.read` calls `isNonMetalLooseItem` per line (`electron/api.cjs:2021`), and save does similarly (`:2052`); `party.list` uses a correlated indexed ledger sum per party (`:1320–1333`). The latter is an N-per-party SQL subquery, not a separate JS network query, and `idx_ledger_party` exists. One-customer tests cannot characterize many-customer scaling. **Repro:** inspect the mapped calls and correlated SQL; profile many-line bills and many parties before changing. **Expected / actual:** avoid repeated identical item mode reads / one lookup per line. **Impact:** possible extra synchronous work for long invoices and customer lists. **Fix:** join/cache item modes within each request; only consider grouped balance aggregation if representative plans and timings show a benefit. **Simpler alternative:** leave correlated indexed query until measured. **Effort:** S–M. **Dependencies:** respect missing/changed item semantics. **Regression:** mixed tagged/loose lines, duplicate item IDs, and balances including opening debit/credit.

## Prior review cross-check

`docs/REPORTS-AUDIT.md` M22 asserted no metal-entry index. Current `electron/db.cjs:31` creates `(party_id, metal)`; the older assertion is no longer accurate, although the prior suggested date third column has not been benchmarked here. Its unbounded MIS `nonMoving` concern remains visible in `electron/api.cjs:5706` and `src/pages/MISReports.tsx:77`; no runtime measurement was made for that screen. The owner review and architecture audit do not supply comparable end-to-end concurrency benchmarks. No worker thread or service split is justified by these measurements alone; first test the bounded/indexed approaches and actual UI/LAN latency.

## Severity-sorted summary

| ID | Severity | Finding | Verification |
|---|---|---|---|
| PERF-01 | P2 | Unbounded stock export/list blocks synchronous main process | Verified-runtime |
| PERF-02 | P2 | Composite status/tag index improves stock page | Verified-runtime |
| PERF-03 | P2 | Barcode exact lookup avoids substring scan | Verified-runtime |
| PERF-04 | P2 | Sales list truncates after 500 | Verified-runtime |
| PERF-05 | P2 | Ledger and GST return unbounded detail | Verified-runtime |
| PERF-06 | P3 | Per-line and per-party repeated lookups | Verified-source |
