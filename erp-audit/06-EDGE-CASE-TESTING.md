# Agent 04 — Edge case and destructive scenario testing

Tested 2026-11-30 using Electron and the actual `electron/api.cjs` on fresh databases and profiles in OS temporary directories. No real database was opened. Reproduce with `electron erp-audit/evidence/edge-harness.cjs` after unsetting `ELECTRON_RUN_AS_NODE`. Exact payloads and observations are in [edge-harness.cjs](evidence/edge-harness.cjs) and [edge-run.log](evidence/edge-run.log). SQLite `integrity_check` was `ok` before and after; this only establishes structural integrity, not correct accounting. “Corruption” below includes incorrect business records, not just SQLite damage. Direct API calls bypass renderer validation and IPC authorization.

## Findings

### EDGE-01 — Identical receipt retry posts twice
- Reporting agent: 04; module: vouchers; roles: cashier, owner; severity: P1; verification: Verified-runtime.
- Description and repro: create a customer, then submit twice `{kind:'RECEIPT',voucher_date:'2026-03-31',party_id:1,amount:100,payment_type:'Cash'}` via `api.voucher.save`. Expected one receipt when retrying the same request; actual VR1 and VR2 were created. Data corruption: **Y**, if the second submission is a retry: duplicate receipt/accounting entry. No request identity distinguishes a retry from an intentional identical receipt.
- Evidence: `duplicate-receipt` in edge-run.log; source `electron/api.cjs:3834`. Business/user impact: customer balance and cash receipts can be overstated after retry. Root cause: new voucher submissions do not carry an enforced idempotency key. Fix: persist a unique client operation key in the same transaction and return the existing voucher on replay. Simpler alternative: synchronous submit lock reduces double clicks but cannot protect a retry after a lost response. Effort M; dependency: receipt client and schema migration. Regression: same key twice creates one voucher and ledger effect; different keys permit legitimate identical receipts.

### EDGE-02 — Untagged metal sale can overdraw the loose pool
- Reporting agent: 04; module: sale and loose stock; roles: cashier, owner; severity: P1; verification: Verified-runtime.
- Description and repro: on the fresh DB, sell untagged 1 g net gold, purity 91.6, rate ₹100/g, with no opening loose metal. The earlier sales of this same payload already left available fine at -9.160 g; another was accepted and changed it to -10.076 g. Expected an explicit stock policy and rejection or authorized override when unavailable. Actual: sale posts an OUT row without an availability check. Data corruption: **Y**, negative stock in the ledger (whether a negative balance is an intended operational override requires product policy).
- Evidence: `loose-negative` in edge-run.log; `electron/api.cjs:2393`, `electron/api.cjs:2448`; compare conversion guard at `electron/api.cjs:1244`. Impact: gold books can show metal sold that was never recorded as available, hiding stock-entry errors. Fix: validate available metal inside the sale transaction, with an explicit authorized, audited override if required. Simpler alternative: prominent negative-stock warning, which does not prevent overdraw. Effort M; dependency: decision on negative-stock policy and existing negative balances. Regression: zero/insufficient pool, exact balance, concurrent sales and override audit.

### EDGE-03 — Sale accepts invalid and unbounded rates
- Reporting agent: 04; module: sale calculation and save; roles: cashier, owner; severity: P1; verification: Verified-runtime.
- Repro: 1 g sale at `rate_per_gm` -1, `'abc'`, `1e20`, then `1e21`. Expected finite numeric rates in a supported range, with explicit validation. Actual: -1 and `'abc'` saved as zero-value bills; `1e20` saved, and `1e21` saved as 999999999999999900000. NaN failed at a NOT NULL database constraint. Data corruption: **Y**, invalid monetary bills were stored. This extends FLOW-07's zero-rate observation with invalid types, negative and huge direct API inputs; it is not a separate zero-rate finding.
- Evidence: `invalid-*` in edge-run.log; `electron/calc.cjs:25`, `electron/calc.cjs:60`, `electron/api.cjs:2366`. Root cause: coercion/clamping in calculations and lack of finite/range validation at the save boundary. Impact: incorrect bills and ledger amounts, including precision loss. Fix: validate types, finite values, nonnegative bounds and sensible maximums before calculation and persistence, with clear errors. Simpler alternative: input controls help but cannot secure direct API submissions. Effort M; dependency: agreed limits and authorized zero-rate cases. Regression: negative, NaN, Infinity, strings, huge values and valid boundary values across sale fields.

## Scenario results and cross-references

| Scenario and exact input | Observed result | Data corruption | Verdict |
| --- | --- | --- | --- |
| Empty initialized DB, count sale/tag and `integrity_check` | 0 sales, 0 tags, integrity ok; this is a seeded initialized DB, not a zero-byte SQLite file | N | Pass for initialization only |
| 50,000 tags and 10,000 bills | Attempted using edge-load.cjs with batches of 1,000 tags via the API; interrupted before the tag phase completed, so neither target nor timings were established | Unknown | Blocked: load run was not completed; edge-load.log contains no completed checkpoint |
| Same untagged sale twice: 1 g, 91.6%, ₹100/g, same customer/date | COM5 and COM6 created; stock and accounting posted twice | Y on retry | Fail; runtime confirmation of BUG-06's missing server idempotency, not a new duplicate finding |
| Same receipt twice | VR1 and VR2 | Y on retry | Fail, EDGE-01 |
| Tagged sale twice, tag EDG00001, 2 g | First COM12; second rejected `cannot be sold (SOLD)` | N observed | Pass for sequential same-tag replay |
| Tagged return twice, same sale and tag | SR1; second rejected `not sold (in stock)` | N observed | Pass for sequential replay while tag remains in stock; resale-to-another-customer case remains BUG-04/FLOW-01 and was not run |
| Untagged return twice against same 1 g sale | SR2 and SR3 both saved | Y: duplicate credit and stock movement | Fail; runtime confirmation of FLOW-05; this test used an untagged gold line, not a separate non-metal loose item |
| Loose metal with no opening balance, 1 g at 91.6% | Accepted and negative fine stock grew by 0.916 g | Y | Fail, EDGE-02 |
| Dates `2020-01-01`, `2099-01-01`, `2026-03-31`, `2026-04-01` | All accepted, COM7–COM10 sequentially | Potentially misdated business records; no structural corruption | Fail for unusual-date safeguards; confirms FLOW-08. FY turnover policy and reports were not checked |
| UTC vs IST at 00:30 IST | No clock-controlled API execution in this harness | Unknown | Blocked here; cross-reference lead runtime evidence DASH-04 (UTC helper shows prior date) |
| 100 lines × 1 g at ₹1.005, 0% GST, ₹50 Cash + ₹50 UPI | ₹100 bill, 100 line amounts ₹1 each, split rows 50/50 | Y under half-up line policy | Fail on rounding, runtime confirmation BUG-05; payment rows persisted. Print remains FLOW-04 |
| Delete referenced customer and item | Both rejected with references; item had tag, sales and returns | N observed | Pass for these references only; rate deletion not tested |
| Park draft, read again, finalize and retry same parked ID | Draft read at revision 1; COM14 created, retry returned same ID with `already:true` | N observed | Pass API persistence/idempotency. Actual renderer refresh and unparked form state were not tested; see FLOW-03 |
| NaN sale rate | NOT NULL constraint error, no successful sale result | N observed | Rejected, but database error is not a useful validation message |
| Negative, string, huge and 1e21 sale rates | Accepted, including zero-value and precision-lost totals | Y | Fail, EDGE-03 |
| Two writers: mobile server and main at once | Not executed; harness calls shared synchronous API directly and does not exercise authenticated mobile HTTP concurrency | Unknown | Blocked: no concurrent mobile/main harness was completed; no conclusion |
| Kill app mid-save | Not executed; no deterministic pause/kill point was installed in transaction | Unknown | Blocked: atomicity under process termination unverified; `integrity_check` after ordinary execution is not a substitute |
| Corrupt and older backup restore | Not executed with these inputs | Unknown | Blocked: no isolated restore harness completed. Existing normal restore test is described in BUG-08/FLOW coverage; it does not establish corrupt/older behavior |
| Unauthorized staff through IPC `guard()` | Not executed: API harness bypasses IPC and no authenticated staff IPC session was constructed | Unknown | Blocked; no security conclusion |
| Renderer refresh mid-bill | Actual renderer refresh not executed | Unknown | Blocked for live UI; parked API result above does not prove renderer behavior |
| Referenced rate deletion | Not executed | Unknown | Blocked; no conclusion |

The above sequential duplicate submissions cannot establish simultaneous race behavior. The `NaN` test uses JavaScript NaN directly, not a JSON transport representation. Results apply only to these exact input paths.

## Severity-sorted summary

| Severity | Count | Findings |
| --- | ---: | --- |
| P0 | 0 | — |
| P1 | 3 | EDGE-01, EDGE-02, EDGE-03 |
| P2 | 0 | — |
| P3 | 0 | — |
| P4 | 0 | — |


