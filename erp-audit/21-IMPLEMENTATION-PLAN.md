# 21 — Implementation Plan

## Before any code change (Phase 5 preconditions)
1. The repo is **not under git**. Run `git init && git add -A && git commit -m "baseline before audit fixes"` (or take a dated zip copy) so every fix is reversible.
2. Baseline: `npx tsc --noEmit` (clean today), scratch `vite build` (passes), and the focused suites the agents ran (loyalty 16/16, stockguards 38/38, item-mode migration 2/2, returns, splitpay — pass; backup 37/38 — fails on D-01). Record in 17.
3. Each fix: reproduce → failing regression test (`test/<area>.cjs` style, throwaway DB) → smallest fix → run that suite + `test:all` → log in 22-CHANGELOG.

## Sprint 1 (2 weeks) — ordered, start tomorrow
Safe, local, backward-compatible. No schema changes, no business-rule changes, except where marked.

| Order | Task | Backlog | Effort | Regression test |
|---|---|---|---|---|
| 1 | git baseline + run suites, fix D-01 so the backup test is green again | D-01 | 30 min | backup.cjs 38/38 |
| 2 | One `localISODate()` helper; replace `today()` in api.cjs/erp.cjs | B-07 | 1–2 h | TZ=Asia/Kolkata at 00:30 → today = local date |
| 3 | Shared URD validator on both paths | B-01 | 1–2 h | purity 916 rejected on sale.save; 91.6 OK |
| 4 | orderTotals includes stone+diamond (both calc copies) | B-02 | 1 h | gross10/stone2@3000 → total 6000 |
| 5 | Save & Print: respect save result + lockReason | B-03 | 30 min | locked bill: button disabled; failed save: no print |
| 6 | Print split payments from sale_payment; IGST vs CGST/SGST by place of supply via one helper | B-06, B-05 | 3–4 h | 20k cash + 30k UPI prints both; inter-state prints IGST; matches GST report |
| 7 | Server-side rate guard on weight lines; negative loose-stock guard | B-12, B-13 | 2–3 h | rate 0/−1/'x'/1e21 rejected; overdraw rejected |
| 8 | Wire auto-backup: local daily copy via `db.backup()` + Drive job; "Last backup" tile | B-08, B-17 | 3–4 h | fake clock: job runs once/day; backup passes integrity_check |
| 9 | Permission map: edit-existing sale, rateMaster:save, tagStock:updateRows, approvals cancel, gdrive:backupNow → manager/owner; audit before/after on bill edit and rate change | B-09, B-18 | 4–6 h | staff session denied on each channel (extend test/auth.cjs) |
| 10 | Force password change on first login; min length 6; throttle | B-10 | 2 h | admin/admin must change before any channel works |
| 11 | Returns bound to the original sale: tag.sold_doc check, value ≤ sold value, returned-qty tracking for loose lines; loyalty reversal | B-04, B-11 | 1–2 days — **needs approval** (adds columns `sale_item.returned_qty`, `sale_return.loyalty_reversed`; additive migration) | return of tag from another bill rejected; second loose return over qty rejected; points reversed |
| 12 | Transactions around tag delete and order conversion | B-15, B-16 | 3 h (re-run DB-01/02 repro first) | injected failure → nothing committed |
| 13 | Unsaved-bill guard on navigation (auto-park) | C-01 | 2 h | navigate away → draft in parked bills |
| 14 | Quick UX wins (labels ₹/g, Jama/Naam, Fine Wt, negative balance "Refund to customer") | UX top-10, D-03 | 3 h | snapshot/ui test |

## Next (1–2 months)
Mobile server lockdown (B-14) · daily rate board wired to `metal_rate` (C-03) · dashboard rework per 08 wireframes (C-02, C-04) · pagination + composite index (C-12) · sandbox:true + friendly errors (C-15) · whatsappFile path guard (C-14) · diagnostic log + support bundle + schema version gate (C-17) · hash-chained audit log (C-16) · karigar issue↔receipt matching (C-11) · UPI QR on invoice (GAP-03) · CI running `tsc`, build and `test:all` on every change · Vitest golden vectors shared by calc.cjs and calc.ts, then make calc.ts import calc.cjs (ARCH-12).

## Later
Code signing + auto-update + licensing (D-04) · Tally XML / GSTR-1 JSON (GAP-04) · weighing scale (GAP-02) · double-entry counter postings (C-09, needs CA input and approval) · split api.cjs into module services · local OCR pilot (AI-02) · e-invoice for shops above threshold (GAP-05).

## Requires explicit owner approval (do not auto-apply)
B-04/B-11 (schema additions + return business rule), C-08 (unique NOCASE tag index — may fail on DBs with existing duplicates; ship a duplicate-finder first), C-09 (ledger model), B-14 (changes how the mobile view is accessed), deleting DashboardV2 or root `main.cjs`, any change to GST/making business rules.

## Corrections from Sol's final review (24) — these override the above where they conflict
1. **Baseline safely.** Before the first git commit, review the file list and `.gitignore`: there must be no `.db`, dumps, secrets or `release/`. `npm run test:all` starts with an in-tree `vite build` that empties `dist/` (package.json:21, vite.config.ts:7), so run the chain in a scratch copy. Fix D-01 early and test it with a populated allocation.
2. **B-04 (P0) goes first.** Ship a reversible containment now: block a second return against the same sale line, and cap the returned value at the sold value. The durable fix needs:
   - binding to the original sale_item, sold_doc and party
   - cumulative returned qty **and** weight
   - the original rate, discount and tax allocation
   - the allowed refund mode

   Sale edits delete and recreate lines (api.cjs:2242), so a plain counter column is unsafe. Historical reconciliation needs approval.
3. **Security before any pilot.**
   - Do auth, desktop report roles (B-19) and the default-credential fix first.
   - Keep the mobile view (B-14) off until transport and roles are verified, including installs where it is already on.
   - Fix the indirect Drive entry (B-18b) **before** scheduling B-08.
   - Use one verified online snapshot (B-17) for manual, scheduled and safety copies.
   - Stage restore replacement with rollback (C-21).
   - Show local and off-device backup status separately, and correct the owner manual.
4. **Release/migration gate (B-22) before shipping any schema change.** It covers:
   - version ordering and a preflight check
   - a proven restore point
   - backups from a real prior version
   - repeated and interrupted migrations
   - foreign-key and business-total checks
   - downgrade refusal
   - an authenticated installer
   - fresh-install and upgrade smoke tests

   B-15 and B-16 can go earlier as focused transaction fixes with injected-failure tests. B-16 must keep the original advance receipt dated correctly.
5. **Expanded approval list.** These change how the shop operates, so the owner decides:
   - B-12: rate caps, and whether zero-rate lines are allowed
   - B-13: negative-stock overrides
   - B-07: anything beyond aligning the clocks
   - C-07: backdating policy
   - B-02: stone/diamond pricing on orders
   - C-05: idempotency schema and retention
   - C-08: tag collision handling
   - B-04/B-11: return and loyalty policy, including historic cases
   - B-05: tax determination changes (separate from printing a stored split)
   - default-credential reset, role changes, off-device backup retention, and mobile exposure

   C-09 also needs CA review. Re-estimate after these decisions.
