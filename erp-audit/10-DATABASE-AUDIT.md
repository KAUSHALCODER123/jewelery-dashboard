# 10 — Database and data integrity audit

Agent 08 (DB). Scope: schema, startup migrations and write-path review focused on integrity. No real shop DB was opened. Evidence scripts use an in-memory DB or a temporary Electron user-data directory. This is not a proof that every API write path is safe: fault injection and all historical DB versions were not exhaustively exercised.

## DB-01 — Removing a referenced tag can remove its stock posting but leave the tag

**Reporting agent:** 08 | **Module:** tagged stock | **Roles:** stock staff, owner | **Severity:** P1 | **Status:** Verified-source

**Description/repro:** Create an opening tag, create a `stock_hold` or stock-count scan referring to it, then call `tagStock.remove` while it is in stock. The method deletes its `loose_stock` opening movement first, then deletes the tag, outside a transaction. The tag delete is rejected by the foreign key, but the first delete has already committed. A transfer reference is checked explicitly, but holds, count scans, reservations and other references also exist. **Expected:** either both records disappear or neither changes. **Actual:** the API can report failure while retaining the tag and losing its metal inflow. **Evidence/root cause:** SQLite autocommit; `electron/api.cjs:857`, `:883`; `electron/schema.sql:1115`, `:1154`. **Business/user impact:** physical jewellery remains visible but stock ledger and day-book metal balance can be understated. **Fix:** transact both deletes and test every referencing relation; prefer retiring historical tags. **Simpler alternative:** move the tag delete first, but transaction is still necessary. **Effort:** S. **Dependencies:** decide deletion/retirement policy. **Regression:** create a referenced tag, attempt removal, assert the error and unchanged tag and movement totals.

## DB-02 — Order conversion can commit an invoice before completing its metal transfer

**Reporting agent:** 08 | **Module:** order to invoice | **Roles:** counter staff, owner | **Severity:** P1 | **Status:** Verified-source

**Description/repro:** Convert an order containing old gold; inject a failure after `sale.save` returns and before the two ORDER movement deletes or order status update. `sale.save` commits its own transaction, while `order.toInvoice` has no outer transaction. **Expected:** invoice, transfer of old-gold entries and order status change together. **Actual:** a failure can leave a committed sale alongside the original order metal movements and an order still eligible for conversion. **Evidence/root cause:** `electron/api.cjs:3783`, `:3789`, `:3818`, `:3826`. **Impact:** duplicate gold in stock/khata or a duplicate invoice on retry; interrupted conversion has no reliable recovery signal. **Fix:** wrap the entire conversion in one SQLite transaction, including sale creation and order update, and guard repeat conversion by a unique association. **Simpler alternative:** no safe equivalent without atomicity. **Effort:** M. **Dependencies:** sale transaction nesting and order/sale linkage. **Regression:** inject failures after each step and assert no partial sale, duplicate stock, or duplicate retry.

## DB-03 — Ledger postings are not balanced per document

**Reporting agent:** 08 | **Module:** ledger and accounting reports | **Roles:** accountant, owner | **Severity:** P1 | **Status:** Verified-runtime

**Description/repro:** Run `electron erp-audit/evidence/DB-returns-probe.cjs` with `ELECTRON_RUN_AS_NODE` unset. The test creates a credit sale, sale return, credit purchase and purchase return via the API. Sale: debit ₹60,440.40, credit ₹0; sale return: debit ₹0, credit ₹60,440.40; purchase: debit ₹0, credit ₹502,512.56; purchase return: debit ₹100,502.51, credit ₹0. These are distinct `(doc_type, doc_id)` groups. **Expected:** each complete double-entry voucher balances. **Actual:** ledger records primarily party/cash movements; counter-accounts are not consistently posted. This confirms the still-present prior `docs/REPORTS-AUDIT.md` H4, rather than a new claim about every report. **Evidence/root cause:** API probe, `electron/api.cjs:1550`, schema `electron/schema.sql:789`. **Impact:** raw journal cannot be used as a self-balancing general ledger; derived report balances do not prove underlying postings balance. **Fix:** define a complete chart and post all counter-legs (sales, purchases, GST, discounts, cash, receivables and returns) atomically with a per-voucher balance invariant; plan reconciliation of historical data. **Simpler alternative:** label this as a subledger and do not present it as a balanced journal. **Effort:** L. **Dependencies:** accounting policy, migration and opening balances. **Regression:** independent expected debit/credit accounts and amounts for sale, returns, purchases, split payments, GST and adjustments.

## DB-04 — Tag identity is case-sensitive in storage but case-insensitive at lookup

**Reporting agent:** 08 | **Module:** tag stock | **Roles:** stock and sales staff | **Severity:** P1 | **Status:** Verified-source

**Description/repro:** Save two distinct rows with tags `abc` and `ABC` using `tagStock.saveBatch`; binary `UNIQUE` permits both. Scan either case: `findByTag` uses `COLLATE NOCASE` and `.get()`, so both match and only one is returned. **Expected:** one unambiguous scanned tag per physical piece. **Actual:** the schema's unique rule disagrees with lookup; the additional NOCASE index is not unique. **Evidence/root cause:** `electron/schema.sql:136`, `electron/db.cjs:24`, `electron/api.cjs:761`, `:889`. **Impact:** scan may select the wrong jewellery item, weight or HUID. **Fix:** identify existing collisions, resolve them with a documented relabel process, then add a unique NOCASE index and normalize at all entry points. **Simpler alternative:** refuse a colliding tag in the API until a migration can enforce it. **Effort:** M. **Dependencies:** collision resolution, barcode normalization rules. **Regression:** reject case variants both through API and direct SQL; verify exact scans select the intended tag.

## DB-05 — Parent reads and posting cleanup scan growing transaction tables

**Reporting agent:** 08 | **Module:** database indexes | **Roles:** all users | **Severity:** P2 | **Status:** Verified-runtime

**Description/repro:** `python erp-audit/evidence/DB-synthetic.py` loads 10,000 synthetic sales, sale items, stock and ledger rows and runs ANALYZE. `EXPLAIN QUERY PLAN` reports `SCAN sale_item` for `sale_id`, and `SCAN loose_stock` and `SCAN ledger_entry` for `(doc_type,doc_id)`; sale date uses `idx_sale_date`. The schema-only probe also reports scans for purchase-item parent and purchase date. **Expected:** selective document reads/cleanup use indexes. **Actual:** parent reads (`api.cjs:2019`, `:3118`) and posting replacement/deletes (`:1561`) scan whole tables. **Impact:** bill opening and edits become slower as shop history grows; timing and production-size thresholds were not measured. **Fix:** benchmark composite indexes on `sale_item(sale_id,line_no)`, `purchase_item(purchase_id,line_no)`, `ledger_entry(doc_type,doc_id)`, `loose_stock(doc_type,doc_id)` and purchase date; weigh write cost. **Simpler alternative:** add the most selective indexes first after profiling. **Effort:** S. **Dependencies:** migration and representative data. **Regression:** plan assertions plus benchmark of representative read/edit with realistic skew.

## DB-06 — Database permits invalid weights and duplicate HUIDs

**Reporting agent:** 08 | **Module:** tagged stock schema | **Roles:** stock staff, owner | **Severity:** P2 | **Status:** Verified-source

**Description/repro:** `tag_stock` has no checks on non-negative gross/net/fine weight or purity range; `tagStock.saveBatch` computes and saves supplied values without an evident range guard. `huid` has a non-unique NOCASE index. Save two pieces with the same nonblank HUID, or supply invalid negative weight, through an unchecked caller; SQLite does not reject the data. **Expected:** physical weight invariants and the shop's agreed HUID identity policy are enforced consistently. **Actual:** invalid data and repeated HUID are representable; status/source enums are checked. **Evidence:** `electron/schema.sql:140`, `:159`, `:171`; `electron/api.cjs:720`; `electron/db.cjs:22`. **Impact:** wrong stock weight or ambiguous hallmark trace. **Fix:** validate at the API and add constraints after auditing existing rows; consider a partial normalized unique HUID index only after confirming business rules for blank, historic and multi-article HUIDs. **Simpler alternative:** flag collisions and invalid rows for review first. **Effort:** M. **Dependencies:** business rules and legacy cleanup. **Regression:** negative weights, invalid purity and duplicate/blank HUID cases, including migration with existing bad rows.

## Other checks and limitations

- `UNIQUE(prefix,bill_no)` exists, but there is no financial-year component on `sale` or `voucher_series` (`schema.sql:283,344`). Thus the same prefix and number cannot repeat in a later FY in one DB. Whether FY numbering should reset is a product/tax-policy decision; do not add FY to the key without a migration and clear numbering policy. Tag has binary uniqueness; HUID and mobile do not. A shared household phone may legitimately identify multiple parties, so duplicate phones are a review signal, not automatically an error.
- Parent-child cascades exist for several document lines; many history references default to RESTRICT, while polymorphic `doc_type/doc_id` postings cannot have ordinary FKs. `clearPostings` is application-managed; `foreign_key_check` cannot find those orphans. Deletion is generally hard deletion, including ledger postings, so see ARCH-02/03 for audit and history risks. DB-01 is the specific partial-delete case established here; not every delete was fault-injected.
- Loose-item opening replacement is wrapped in a transaction (`api.cjs:987–1019`), so its delete and replacement are atomic. `order.toInvoice` differs because its effects span a committed sale and subsequent writes.
- MONEY REAL: the synthetic probe returns `0.1 + 0.1 + 0.1 = 0.30000000000000004`. This demonstrates representation/SUM drift, not an observed one-paise loss at normal rounded report boundaries. See BUG-05 for the separately verified half-paise pricing bug and integer/decimal remediation.
- The API fixture checked tag status and party metal balance after a sale and a return (31 existing assertions pass); that is not a complete stock-to-metal-ledger reconciliation. Internal transfers and opening stock are intentionally not necessarily paired one-to-one (`docs/REPORTS-AUDIT.md:64`), so comparing aggregate tables blindly yields false alarms. Prior report H22 is cross-referenced by ARCH-15. Other historical stock claims were not independently verified here.
- `test/item-mode-migration.cjs` passed old-constraint and damaged-reference in-memory fixtures with migration called twice. The earlier audit reports `migration-full-recovery` passed 150 assertions. This does not establish startup migration idempotence across every old release; no production copy was tested. ARCH-10 covers broad upgrade safety.
- `PRAGMA integrity_check` returned `ok` and `foreign_key_check` no rows on the API fixture. Backup inspection itself runs integrity_check; WAL checkpoint/copy and restore interruption issues are already ARCH-08, and automatic backup scheduling ARCH-01. Cloud backup retains 10 (`electron/gdrive.cjs:39,333`); no general automatic local-retention policy was established. Keep independently tested offline copies for the shop's legal/accounting retention period; do not treat 10 rolling cloud copies as long-term retention. Retention duration requires local professional advice.
- Audit coverage and mutable same-DB logs are ARCH-02/03. No separate duplicate finding is raised. `audit.record` failures can be swallowed; a passing integrity check is not evidence of complete audit history.

## Proposed read-only Data Health SQL

Run on a **verified backup copy** using the matching app schema, with `PRAGMA query_only=ON`; preserve originals. Each result is a review queue, not permission to delete or auto-repair. Weights have a 0.001 g tolerance and money 0.01 rupee; tailor rounding and valid exceptions with an accountant. No SQL query can infer physical stock or prove completeness of a backup.

```sql
PRAGMA query_only=ON;
PRAGMA integrity_check;
PRAGMA foreign_key_check;

-- Case-insensitive tag collisions and nonblank HUID review.
SELECT upper(trim(tag)) AS normalized, count(*) AS n, group_concat(id) AS ids
FROM tag_stock GROUP BY upper(trim(tag)) HAVING count(*)>1;
SELECT upper(trim(huid)) AS normalized, count(*) AS n, group_concat(id) AS ids
FROM tag_stock WHERE trim(coalesce(huid,''))<>''
GROUP BY upper(trim(huid)) HAVING count(*)>1;
SELECT trim(mobile) AS phone, count(*) AS n, group_concat(id) AS ids
FROM party WHERE trim(coalesce(mobile,''))<>'' GROUP BY trim(mobile) HAVING count(*)>1;

-- Impossible weights and purity; investigate exceptions and old data.
SELECT id, tag, gross_wt, net_wt, final_wt, purity FROM tag_stock
WHERE gross_wt<0 OR net_wt<0 OR final_wt<0 OR net_wt>gross_wt+0.001
   OR purity<0 OR purity>100 OR abs(final_wt-net_wt*purity/100)>0.0011;

-- Orphans in polymorphic document references: SALE and PURCHASE examples only.
SELECT l.id,l.doc_type,l.doc_id FROM ledger_entry l
LEFT JOIN sale s ON l.doc_type='SALE' AND s.id=l.doc_id
WHERE l.doc_type='SALE' AND l.doc_id IS NOT NULL AND s.id IS NULL;
SELECT l.id,l.doc_type,l.doc_id FROM loose_stock l
LEFT JOIN purchase p ON l.doc_type='PURCHASE' AND p.id=l.doc_id
WHERE l.doc_type='PURCHASE' AND l.doc_id IS NOT NULL AND p.id IS NULL;

-- Opening-tag movements: investigate missing/multiple entries, including legacy exceptions.
SELECT t.id,t.tag,t.status,count(l.id) AS opening_movements
FROM tag_stock t LEFT JOIN loose_stock l
 ON l.doc_type='OPENING' AND l.doc_id=t.id AND l.is_tagged=1
WHERE t.source='OPENING' GROUP BY t.id HAVING count(l.id)<>1;

-- Subledger imbalance diagnostic, NOT an assertion that current postings are double-entry.
SELECT doc_type,doc_id,round(sum(debit),2) AS debits,
       round(sum(credit),2) AS credits,round(sum(debit-credit),2) AS difference
FROM ledger_entry WHERE doc_id IS NOT NULL
GROUP BY doc_type,doc_id HAVING abs(sum(debit-credit))>=0.005;

-- Loose item ledger balance; confirm whether negative balances are legitimate corrections.
SELECT item_id,round(sum(CASE direction WHEN 'IN' THEN gross_wt ELSE -gross_wt END),3) AS grams
FROM item_stock GROUP BY item_id
HAVING sum(CASE direction WHEN 'IN' THEN gross_wt ELSE -gross_wt END)<-0.0005;
```

## Severity-sorted summary

| Severity | ID | Finding | Verification |
|---|---|---|---|
| P1 | DB-01 | Failed tag delete can erase stock inflow | Verified-source |
| P1 | DB-02 | Order conversion can partially commit | Verified-source |
| P1 | DB-03 | Document ledger postings do not balance | Verified-runtime |
| P1 | DB-04 | Tag lookup and unique key disagree on case | Verified-source |
| P2 | DB-05 | Common document lookups and cleanup scan tables | Verified-runtime |
| P2 | DB-06 | Weight and HUID constraints are incomplete | Verified-source |

