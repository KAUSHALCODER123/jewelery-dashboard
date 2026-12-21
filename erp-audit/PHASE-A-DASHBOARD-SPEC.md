# Phase A — Dashboard spec (shared contract for all Phase A agents)

Base: branch `phase5-fixes` HEAD. Follow `erp-audit/_FIX-RULES.md` (worktree setup with node_modules junction, tests on throwaway DBs, commit rules, LF line endings — `.gitattributes` pins LF; never save files as CRLF).
Background: `erp-audit/08-DASHBOARD-REVIEW.md` §3 (wireframes), DASH-02/03/08/13.

## Goal
Replace the 4-tile dashboard (`src/pages/Dashboard.tsx`, fed by `reports.dashboard`) with a jewellery-owner dashboard that is **correct first**: net sales net of returns, stock per metal, today's local date. Owner and counter staff see different things; staff never see cost, margin or valuation.

## Non-goals (Phase A)
Net gold position, karigar scorecard, margin per bill, mobile/remote view, charts, festival comparisons, date-range picker beyond Today / This month. Do not delete `DashboardV2.tsx` (needs owner approval) — just stop importing it if the new dashboard replaces it.

## API contract — new module `electron/dashboard.cjs`, registered as IPC group `dashboard`
All dates are LOCAL (`calc.localISODate()`). All money rupees rounded to 2 dp, weights grams to 3 dp. The handler must receive the caller's role from the main-process session (`session.get()?.role`, see electron/auth.cjs) — never from the payload.

### `dashboard:summary` → permission 'daily'
```
{
  date: 'YYYY-MM-DD',
  role: 'owner'|'manager'|'staff',
  sales: {               // sale rows of `date` and of the current calendar month
    today: { gross, returns, net, bills, estimates },   // net = gross − returns; estimates = count of non-GST/estimate bills (gst_not_required=1), excluded from gross
    month: { gross, returns, net, bills }
  },
  collected: { cash, upi, card, cheque, neft, other, total, orderAdvance },   // today, from sale_payment + receipt vouchers + order advances
  oldGold:   { fineToday, amountToday },              // URD taken in today (sale_urd + urd_bill)
  stock: [                                             // one row per metal, never mixed
    { metal: 'Gold'|'Silver'|'Platinum'|..., pieces, grossWt, fineWt, heldPieces, heldFineWt,
      looseFineWt,
      costValue?: number,   // OMITTED for staff
      bhavValue?: number    // OMITTED for staff; fineWt × today's 24K-equivalent rate if rates exist, else null
    }
  ],
  rates: { date, rates: [{ item_group_id, group_name, purity, rate_per_gm }], missing: boolean },  // from metal_rate for `date`
  health: { lastLocalBackup: iso|null, lastDriveBackup: iso|null, defaultPassword: boolean, unclosedDays: number }   // owner/manager only; staff get null
}
```

### `dashboard:attention` → permission 'daily'
```
{ items: [ { key, label, count, route, params } ] }
```
keys (include only those with count > 0): `ordersDue` (due today/overdue, not delivered), `karigarOverdue`, `repairsReady`, `repairsOverdue`, `gssDueToday`, `goldLoanInterestDue`, `udhaarOld` (customer balance > 0 and last movement > 30 days), `unclosedDays`, `approvalsPending` (owner/manager only), `lowStock` (reorder report). `route`/`params` must be a real route in `src/App.tsx` that opens a filtered list (add the filter param to the target page only if trivial; otherwise route to the unfiltered page).

### `dashboard:leakage` → permission owner/manager (add to CHANNEL_PERMISSION as 'view_financials' or the existing equivalent)
```
{ date, edits: [{ at, user, doc, before, after }], deletes: [...], bigDiscounts: [{ bill_no, user, discount, pct }], returns: { count, amount, unlinked }, refunds: amount, cashVariance: number|null }
```
Sources: `audit_event` for today, `sale` discounts above setting `leakage_discount_pct` (default 5%), `sale_return`, closing_session variance.

### `dashboard:ageing` → owner/manager
```
{ buckets: [ { label: '0–90', pieces, fineWt, costValue }, '91–180', '181–365', '365+' ], oldest: [ { tag, item_name, days, fineWt, costValue } × 20 ] }
```
from `tag_stock` IN_STOCK by tag/inward date.

### Metal rates — module owned by the bhav-board agent (`metalRate` group in electron/api.cjs or its own module)
- `metalRate:today` → 'daily': `{ date, rates:[{ item_group_id, group_name, purity, metal, rate_per_gm }], missing }`
- `metalRate:save({ date?, rates:[{ item_group_id, rate_per_gm }] })` → manager/owner; upsert into `metal_rate` (UNIQUE item_group_id, rate_date); audit_event row; rates > 0 and ≤ 1,000,000.
- `metalRate:history({ item_group_id, days = 30 })` → 'daily'.
Dashboard `summary.rates` reads the same table (dashboard agent may call the metalRate helper or query directly — keep ONE SQL query function exported from the metalRate module and import it).

## UI (owner/manager layout; staff layout drops cost/valuation/leakage/ageing/health)
Row 0 rate strip: today's 24K/22K/18K/Silver rates; "Update today's rates" button (manager/owner) — if `rates.missing`, a yellow banner. Row 1: Net sales today (gross − returns, bills, estimates) · Collected today (by mode + order advance) · Old gold in today · Month net sales. Row 2: stock cards per metal (shelf pieces/fine, held, loose; cost & bhav value for owner). Row 3: attention queue badges → click routes. Row 4 (owner/manager): leakage card, ageing card, health strip. Quick actions: New sale (F2), Receipt (F4), Order (F5), Daily closing, Update rates. Use existing `src/lib/ui.tsx` components and existing CSS classes (`stat-grid`, etc.); no new UI library. Empty/loading/error states required. Indian number format via `src/lib/format.ts`.

## Permissions
Add new channels to `CHANNEL_PERMISSION` in electron/main.cjs and to `electron/preload.cjs`. Staff-redaction must be server-side.

## Tests
Each agent adds `test/pa-<area>.cjs` with numbers computed by hand on a throwaway DB: a sale, a partial return, an estimate, a URD line, gold + silver tags, a held piece, rates saved — and asserts the contract fields, staff redaction, and local-date behaviour.
