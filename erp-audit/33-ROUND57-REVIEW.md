# Round 5.7 pilot re-review

**NO-GO for the supervised single-shop pilot.** MF-1 and MF-3 remain closed. MF-2 still has two supplier gaps. Reconciliation can rewrite historical debit notes to incorrect individual weights and amounts, and the supplier quote and save paths still disagree on some submitted weights.

Reviewed `phase5-fixes` at `fe12c04`, covering `cc4343f..fe12c04` and the full Round 5.6+5.7 range `5a5aaf3..fe12c04` against `32-ROUND56-REVIEW.md`.

| Item | Disposition | Evidence |
| --- | --- | --- |
| MF-1 · Dual refund legs | **Closed** | Split walk-in and converted-order refunds, prior partials, per-leg caps and account postings passed. |
| MF-2 · Counted returns and supplier quotes | **Partially closed** | Customer counted-return regressions passed. Both supplier paths call `window.api.purchaseReturn.quote` through the preload and typed bridge, with `view_financials` on IPC. `pullBill` copies purchase metal and wastage and skips `OUT` lines. The linked counted grid uses quoted gross, stone, net and purity. Both supplier paths use quoted line debits, GST, fine out and total. The steady-state pending and error states disable Save. |
| MF-2 · Historical supplier reconciliation | **Partially closed** | A real `5a5aaf3` save produced a **1 pc / 16 g** return against **2 pc / 16 g**, with 14.656 g deducted from both tagged and untagged stock. At `fe12c04`, `list` and `read` flagged it, quote and save refused the second piece with owner-reconciliation guidance, and the manager and locked-date attempts failed. Owner reconciliation posted **8 g / 7.328 g fine**, removed the duplicate untagged movement and wrote a strict `reconcile` audit event with before and after rows. Returning the second piece restored tagged, loose, URD and total fine, plus supplier money and metal khata, to their pre-purchase balances. The renderer shows the badge to users who can view returns and the Reconcile button to owners. IPC and the API require `manage_settings`. |
| MF-3 · Day Book refund split | **Closed** | The fixture reports ₹650 cash, ₹1,350 bank and ₹2,000 full credit-note value. The on-screen and shared CSV/print report paths retain separate cash and bank figures. |

The linked **16.001 g** fixture matched the stored line and ledger on both returns. Gross/net, purity, line debit, GST, fine out and the total matched, including the original 91.6% purity when the payload supplied 93%. Linked 2% wastage affected valuation as expected, and a standard-precision unlinked return matched the quote and posting.

| Piece | Gross/net | Line debit | GST at 3% | Fine out | Total debit note |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 8.001 g | ₹51,560.21 | ₹1,546.81 | 7.329 g | ₹53,107.02 |
| Second | 8.000 g | ₹51,553.77 | ₹1,546.61 | 7.328 g | ₹53,100.38 |

## MUST-FIX

- **Reconcile all affected returns using the same ordering as detection.** Using `5a5aaf3`, save two **1 pc / 12 g** returns against **3 pc / 24 g**. The current API flags both and blocks the third piece. Reconcile the first and then the second. Both calls succeed and write audits, but the saved notes come out at **4 g / ₹25,776.88** and **12 g / ₹77,330.65**. Both stay flagged, and retrying the first leaves it at 4 g. The third piece then posts at 8 g while the first two documents remain wrong. Detection computes cumulative deltas in return ID and line order. Reconciliation calls the ordinary save calculation, which subtracts the actual weights of every other return, including later ones. Recompute the affected sequence in one transaction, respect the locks on affected dates, and verify each note and posting before reporting success. `electron/api.cjs:5152–5194,5243–5289,5483–5513`, `src/pages/Returns.tsx:44–46`.
- **Use the same normalized weights for quoting, display and posting, and require a current quote before Save.** An unlinked hand-typed line with **8.0014 g gross / 0.0013 g stone / 8.0001 g net** quoted **8.001 / 0.001 / 8.000 g** but saved **8.0014 / 0.0013 / 8.000 g**. The editable grid also retains the typed net while showing the server debit. Normalize or reject the precision consistently. The pending/error condition checks only for a quote object and error text. On the first render after an edit, that object can still belong to the previous payload until the effect clears it, and the Save handler has no quote guard. Bind displayed quote data, button state and the save check to the current payload. `electron/api.cjs:4510–4540,5320–5338,5394–5407`, `src/pages/Returns.tsx:244–289,349–384`.

## Should-fix and manual Windows checks

- Carry forward the Round 5.6 follow-ups on walk-in over-cap wording, tender in history and exports, paperwork-only edits, paise allocation, historical sale-line identity and staff receiving. The isolated upgrade also exposed a pre-existing startup backfill that moved a loose-metal opening into tagged stock. Check opening balances by bucket on the pilot copy. `electron/db.cjs:226–235`.
- On a disposable Windows profile, pull a mixed supplier bill with an `OUT` row and a non-Gold bill. Check line population, quote refresh, inline errors, keyboard navigation and Save at shop scaling. Compare both counted debit notes and an unlinked return with their postings. Rehearse manager versus owner access, Daily Closing lock and reopen, badge clearing and reconciliation for multiple historical returns after the fix. Recheck split refunds through Cash Book, Bank Account, Day Book CSV and print. The wider Round 5.5 Windows checks remain pending.

## Verification

- Isolated Electron runs with `ELECTRON_RUN_AS_NODE` cleared passed `p5-r56-returns` 10/10, `p5-returns` 41/41, `returns` 31/31, `daybook` 39/39, `p5-upgrade` 6/6, `splitpay` 23/23, `books-orders` 71/71, `stockguards` 39/39, `loosepool` 10/10, `weightwise` 33/33, `orderbooking` 29/29 and `locks` 98/98. `counted-metal` passed in a temporary launcher.
- The separate temp-directory probe wrote historical rows through the `5a5aaf3` API and opened them at `fe12c04`. It verified the single-return recovery and reproduced both API discrepancies above. Renderer behavior, IPC wiring and the Day Book export were source-traced. `npx.cmd tsc --noEmit` and both scoped `git diff --check` runs passed. The shop profile was untouched. This report is the only workspace change.
