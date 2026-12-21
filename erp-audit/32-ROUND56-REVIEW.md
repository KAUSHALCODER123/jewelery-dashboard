# Round 5.6 pilot re-review

**NO-GO.** MF-1 and MF-3 are closed. MF-2 remains open on supplier returns. The screen can show a different weight and credit from the debit note it saves, and a counted return saved by the previous version can still prevent the shop from recording the remaining piece.

Reviewed `phase5-fixes` at `cc4343f`, scoped to `5a5aaf3..cc4343f` and the three blockers in `31-ROUND55-REVIEW.md`.

| Item | Disposition | Evidence |
| --- | --- | --- |
| MF-1 · Dual refund legs | **Closed** | One walk-in tag refunded ₹150 Cash and ₹350 Bank, with matching account movements and reversal. The named order saved both the ₹100 cash advance and the remaining UPI receipt as refund legs. Partial returns reduced the two caps independently. Both per-leg overages and an excess combined payout were rejected. An edit changed both caps by the expected amounts and reversal restored them. Isolated rows written by the baseline API verified legacy Cash and Bank reads, Day Book totals and reversal. The prior-payout SQL uses the matching legacy tender when both new columns are zero. The renderer has both inputs, per-leg hints and separate walk-in and khata copy. |
| MF-2 · Counted returns | **Open on supplier side** | The customer quote and save allocate by whole count, including count-based valuation. Two 8 g returns at 91.62% posted 7.330 g and 7.329 g fine. A separate weightwise fixture verified cumulative gross, stone and net, piece and stock balances, metal khata and both reversals. New linked supplier returns conserve the same 14.659 g fine across successive returns, leave the untagged pool unchanged and reverse the tagged posting. Supplier `Pcs` scaling and linked weight locks are present. Supplier display and historical reconciliation remain open below. |
| MF-3 · Day Book refund split | **Closed** | The fixture reports ₹650 cash, ₹1,350 bank and ₹2,000 full credit-note value across Cash, UPI and split returns. Baseline Cash and Bank rows report in the correct fields. Source trace confirms the screen's Cash column uses the cash amount and the report builder shared by CSV and print uses a separately labeled Bank / UPI row. |

## Supplier blockers

- **The form and the posted debit note disagree.** Purchase Returns has no server quote. Its rows and totals use local proportional weight and `net × rate`, while save uses the remaining cumulative weight and the purchase's purity, wastage and rate basis. On a 2-piece, 16.001 g gold purchase at 91.6% and ₹7,000 rate, the renderer's formulas show **8.001 g / ₹56,007** for the second piece. An isolated save posted **8.000 g / ₹51,553.77** before GST. Show the server-normalized weights and amount before posting. `src/pages/Returns.tsx:155–165,211–241,319–349`, `electron/api.cjs:4510–4539,5194–5236`.
- **A historical counted return can strand the remaining piece.** In an isolated fixture the `5a5aaf3` API accepted a one-piece supplier return as **1 pc / 16 g** against a **2 pc / 16 g** purchase. At `cc4343f`, the remaining piece passes the count cap, normalizes to zero gross and fails with “Enter both quantity and weight for this item.” The additive migration leaves historical postings in place, including the old duplicate untagged deduction where applicable. Provide an owner reconciliation path for affected rows and verify that the remaining piece can be returned afterward. `electron/db.cjs:407–412`, `electron/api.cjs:1621–1631,5170–5217,5294–5328`.

## Should fix and manual Windows checks

- Keep walk-in over-cap errors consistent with the form's full-refund instruction. Show tender in return history and exports. The Round 5.5 paperwork-only edit, per-line paise allocation, historical sale-line identity and staff receiving follow-ups remain open.
- On a disposable Windows profile, verify Returns keyboard navigation, scaling and quote refresh. Reconcile a split walk-in and an order conversion through Cash Book, Bank Account, Day Book CSV and print. After the supplier fixes, check the on-screen debit note against posting for a residual-weight return and rehearse reconciling an affected historical row. The wider Round 5.5 Windows checks remain pending.

## Verification

- Reviewed `erp-audit/31-ROUND55-REVIEW.md`, `erp-audit/22-CHANGELOG.md`, `electron/db.cjs`, `electron/api.cjs`, `electron/calc.cjs`, `electron/main.cjs`, `electron/preload.cjs`, `src/pages/Returns.tsx`, `src/pages/DayBook.tsx` and `src/lib/grid.tsx`.
- Isolated Electron suites passed under `test/` with `ELECTRON_RUN_AS_NODE` cleared: `p5-r56-returns.cjs` 8/8, `p5-returns.cjs` 41/41, `returns.cjs` 31/31, `daybook.cjs` 39/39, `p5-upgrade.cjs` 6/6, `splitpay.cjs` 23/23, `books-orders.cjs` 71/71, `stockguards.cjs` 39/39, `loosepool.cjs` 10/10, `weightwise.cjs` 33/33 and `orderbooking.cjs` 29/29. `counted-metal.cjs` passed in a temporary Electron launcher that exited explicitly after the test's standalone process stayed open.
- Temporary Electron probes checked both supplier failures, baseline Cash and Bank refunds, and counted customer quote, save and reversal. Supplier screen values and Day Book export were source-traced. `npx.cmd tsc --noEmit` and `git diff --check 5a5aaf3..cc4343f` passed. The review file is the only workspace change.
