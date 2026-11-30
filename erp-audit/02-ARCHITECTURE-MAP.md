# 02 — Architecture Map

Detail: `01-APPLICATION-OVERVIEW.md` (screens, flows, tables, IPC). Deep review: `09-BACKEND-ARCHITECTURE.md`, `10-DATABASE-AUDIT.md`, `11-SECURITY-AUDIT.md`.

## Current architecture
```
┌──────────────────────── Windows PC (one shop counter) ────────────────────────┐
│  Renderer (React 18, Vite)                    Main process (Electron 33, Node) │
│  src/App.tsx  ── state-based routing          electron/main.cjs                │
│  src/pages/*.tsx (~45 screens)                 ├─ registerIpc(): every          │
│  src/lib/calc.ts  (preview copy of math) ◄┐   │   api.<group>.<method> →       │
│  src/print/*.ts   (invoice/tag HTML)      │   │   'group:method' channel       │
│          │ window.api.* (preload.cjs)     │   ├─ guard(): CHANNEL_PERMISSION   │
│          └──── ipcRenderer.invoke ────────┼──►│   (unmapped → 'daily')  ⚠ B-09 │
│                                           │   ├─ stampIdentity → api.cjs        │
│   contextIsolation ✓ nodeIntegration ✗    │   │   (7,182 lines: all business   │
│   sandbox ✗ (C-15)                        │   │   rules + SQL)                  │
│                                           └── │ electron/calc.cjs (authoritative│
│                                               │   math — duplicated, ARCH-12)   │
│                                               ├─ better-sqlite3 (sync, 1 conn,  │
│                                               │   WAL, FK on)                    │
│                                               │   <userData>/data/parivar.db     │
│                                               ├─ backup.cjs / gdrive.cjs        │
│                                               │   (auto job never called, B-08) │
│                                               ├─ mobile.cjs  HTTP :LAN (B-14) ──┼──► owner phone
│                                               └─ print (hidden window), WhatsApp│
│                                                   via URL + PowerShell clipboard│
└────────────────────────────────────────────────────────────────────────────────┘
```

## Module dependencies (simplified)
```
Masters (item, item_group/purity, design, party, account, rate_master, series)
   │
   ├──► Purchase / Karigar / Refining ──► tag_stock, loose_stock, metal ledger
   │                                            │
   ├──► Sales (sale, sale_item, sale_urd, sale_payment) ──► stock out, ledger_entry,
   │         ▲            │                                loyalty (derived), GSS
   │      Orders ──convert┘                                 
   ├──► Returns (sale_return / purchase_return) ──► stock back, ledger (no loyalty, B-11)
   ├──► Schemes (gss_*), Gold loans (gold_loan_*)  ──► ledger_entry
   └──► Reports (day book, ledger, outstanding, GST, MIS, dashboard) — read-only SQL
Control: auth (app_user), approvals, audit_event, doclock (closing locks), backup
```

## Data flow of a counter sale
Renderer computes preview with `calc.ts` → `sale:save` → `guard('daily')` → `api.sale.save` in one `db.transaction`: recompute with `calc.cjs` → reserve bill no (voucher_series) → insert sale/sale_item/sale_urd/sale_payment → mark tags SOLD → URD into loose_stock → ledger_entry (party, cash/bank) → metal ledger → loyalty earned stored on `sale` → commit → renderer prints from `print/invoice.ts` (reads sale row; payment mode single-valued, B-06; GST always CGST/SGST, B-05).

## Proposed architecture (minimal change — no new services)
```
Renderer ──IPC──► guard (explicit map for EVERY write channel; default DENY for writes)
                    └─► domain services split out of api.cjs by module (sales, stock,
                        returns, accounts, schemes) — same process, same DB
                    └─► ONE calc module (calc.cjs) shared via import into renderer
                        (Vite can import CJS) + golden-vector tests
                    └─► audit(): before/after on every edit/delete, hash-chained
DB: same SQLite file; online backup API (`db.backup`) local daily + optional Drive;
    versioned migrations with a schema_version gate.
```
Keep: offline single-file SQLite, Electron, synchronous better-sqlite3 (measured fast enough — see 12), IPC envelope. Do not add: servers, queues, cloud DB, microservices.
