# 22 — Changelog

## 2026-11-30 — Audit (no source changes)
- **No application source, test, schema or configuration file was modified.**
- Added audit artefacts only: `audit/` (first-pass reports 00–06) and `erp-audit/` (00–24, `_AGENT-RULES.md`, `_VERIFICATION-LEDGER.md`), plus agent probe scripts and logs under `erp-audit/evidence/`.
- Runtime tests ran only against throwaway databases in temp folders. The real shop database (`%APPDATA%/Parivar Jewellery ERP/data/parivar.db`) was not opened; `npm run demo` was not run. Vite builds went to scratch directories, not `dist/`.
- Phase 5 (fixes) has not started. Plan: `21-IMPLEMENTATION-PLAN.md`. Each fix will be logged here with backlog ID, files changed, regression test and result.
- Sol (GPT-6.2) final independent review written to `24-FINAL-REVIEW.md`; lead applied its corrections to 00, 20, 21, 23 and the verification ledger (B-04 → P0, re-graded scores, 5 new P1s, expanded approval list, e-invoice/e-way wording). Still no source changes.

## Phase 5 — fixes (branch `phase5-fixes`, baseline `f34aed0`)
Baseline suites: erp-audit/evidence/baseline/. `test/startup.cjs` fails 8/14 on the UNCHANGED baseline too (it inspects Electron's internal ipcMain handler map) — pre-existing, not a regression.

### P5-C backup/restore — merged 7fe92ca (commit 61f3786, Terra)
| ID | Change | Files | Regression test | Result |
|---|---|---|---|---|
| D-01 | `purchase_item_allocation` added to CLEAR_TABLES | electron/backup.cjs | test/backup.cjs, test/p5-backup.cjs | backup 37/38 → 38/38 |
| B-17 | Online backup API (`db.backup`) + read-only integrity/required-table check for manual, safety and Drive copies | backup.cjs, main.cjs, gdrive.cjs | p5-backup: snapshot valid while another connection holds a write txn | pass |
| C-21 | Restore: verified safety snapshot → staged copy on same volume → verify → swap → reopen; rollback on failure | backup.cjs, main.cjs | p5-backup: swap + interrupted restore | pass |
| B-08 | Main-process scheduler: local daily snapshot at startup + every 6 h, local-date names, 14-day retention; Drive `maybeAutoBackup` when connected; `backup:status` + Settings panel | backup-scheduler.cjs (new), main.cjs, Settings.tsx | p5-backup scheduler with injectable clock | p5-backup 11/11; gdrive 26/26; e2e 77/77; tsc clean |
Notes: restore/clear became async; test/backup.cjs updated accordingly (assertion "WAL cleared" replaced by "reopened"). Live Drive upload not exercised. `backup:status` needs a permission-map entry (P5-B).
