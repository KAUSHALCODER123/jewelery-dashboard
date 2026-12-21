# Competitive parity — research notes and build spec (2026-12-03)

Integration branch: `feat/competitive-parity` (from `pro/whatsapp-broadcast` @ 5e94ade).
Every implementer follows `erp-audit/_FIX-RULES.md` (own worktree, node_modules junction, throwaway DBs,
`npx tsc --noEmit` clean, LF endings, plain shopkeeper English, additive schema via `addCol` /
`CREATE TABLE IF NOT EXISTS` in `electron/db.cjs`, no destructive migrations, commit trailer).

Gap source: `audit/04-feature-gaps.md` (GAP-xx) and `erp-audit/15-FEATURE-GAP-ANALYSIS.md` (MKT-xx).
Already done and NOT to be rebuilt: daily rate board (`electron/metal-rate.cjs`), HUID/hallmarking,
WhatsApp offer broadcast (`electron/wa-broadcast.cjs`), loyalty, Google Drive backup, read-only mobile view.

Deferred on purpose (not in this round): multi-PC LAN billing (GAP-13, needs its own design for invoice
numbering / sold-tag conflicts), e-Invoice IRN + e-Way Bill (GAP-05, needs a paid GSP and only applies
to B2B turnover > ₹5 Cr), full UI translation (only printed documents are translated this round).

---

## How the app is wired (read before coding)

- Main process API: `electron/api.cjs` exports groups `{ group: { method } }`; `electron/main.cjs`
  `registerIpc()` exposes each as channel `group:method`. Extra groups are merged there
  (`{ ...api, auth, gdrive, mobile, dashboard, waBroadcast }`) — new feature groups go in that list.
- Permission per channel: `CHANNEL_PERMISSION` in `electron/main.cjs`. Actions (`electron/auth.cjs`):
  `daily` (everyone), `edit_saved` / `view_financials` / `irreversible_stock` (manager + owner),
  `manage_settings` and anything else (owner only). Add every new channel with least privilege and
  check what an unlisted channel defaults to.
- Renderer bridge: `electron/preload.cjs` `group(name, [methods])`, types in `src/global.d.ts`.
- Settings key/value: `settings:all` / `settings:set` (see the `PERSONAL_SETTINGS` / reserved-key guard
  in `electron/main.cjs` ~line 312 — new shop-wide keys may need allow-listing there).
- Audit trail: `electron/audit.cjs` writes `audit_event` inside the caller's transaction; `audit:list`
  already exists (no UI yet).
- Printing: `src/print/invoice.ts` (`invoiceHtml`, `thermalHtml`), `src/print/barcode.ts`
  (`labelSheetHtml`, `tscTagHtml`), `src/lib/printing.ts`. `qrcode` npm package is already a dependency
  (used in `electron/mobile.cjs`).
- WhatsApp: user-driven share via `electron/clipFile.cjs` + `src/lib/share.tsx`; phone normaliser in
  `electron/wa-phone.cjs` / `electron/phone.cjs`.
- Navigation and page titles: `src/App.tsx`. Dashboard: `src/pages/DashboardV2.tsx` + `electron/dashboard.cjs`.

## File ownership (to keep merges clean)

Each stream puts its logic in NEW files it owns. Shared files (`main.cjs`, `preload.cjs`, `global.d.ts`,
`db.cjs`, `App.tsx`, `Settings.tsx`, `api.cjs`) get only small, additive edits: one group in the IPC
list, permission entries, one preload line, one type block, one nav/route entry, one `<Section/>`
mount line. Never reformat or reorder shared files.

| Stream | Owner model | New files it owns |
|---|---|---|
| A — Payments & print (UPI QR, TSPL raw tags, regional-language bills) | Terra | `electron/raw-print.cjs`, `electron/raw-print.ps1`, `src/print/upi.ts`, `src/print/lang.ts`, `src/pages/settings/PrintPaySettings.tsx`, `test/cp-print.cjs` |
| B — Accounting exports (Tally XML, GSTR-1 JSON) | Terra | `electron/tax-export.cjs`, `test/cp-tax-export.cjs` |
| C — Weighing scale | Hydrogen | `electron/scale.cjs`, `src/lib/scale.tsx`, `src/pages/settings/ScaleSettings.tsx`, `test/cp-scale.cjs` |
| D — Follow-ups, activity history, backup health | Hydrogen | `electron/followups.cjs`, `src/pages/FollowUps.tsx`, `src/pages/ActivityLog.tsx`, `test/cp-followups.cjs` |
| E — Photos | Terra | `electron/photos.cjs`, `src/lib/photo.tsx`, `test/cp-photos.cjs` |

After merge, Sol does a cross-stream review and completion pass; Claude merges and verifies.

---

## A — Payments & print

### A1. UPI QR on invoices, estimates and receipts (GAP-03)
**How real apps do it.** NPCI UPI Linking Spec 1.6: `upi://pay?pa=<VPA>&pn=<payee name>&am=<amount>&cu=INR&tn=<note>&tr=<ref>`,
every value percent-encoded. `pa`, `pn` mandatory; `am` makes the amount fixed (omit → customer types it);
`tr` (bill number) is mandatory for merchant/dynamic QRs. Vyapar, Zoho Invoice and the Odoo
"UPI Payment QR on Invoices" module all print a QR of this link in the totals/footer area, amount = balance due,
`tn` = "Bill <no>". A static QR (no `am`) is used on receipts/estimates when amount is not final.
**Build.**
- Settings (owner, `manage_settings`): `upi_vpa` (validate `^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$`),
  `upi_payee_name` (default company name), `upi_qr_on` = `none | invoice | invoice_estimate`.
- `src/print/upi.ts`: `upiLink({vpa,name,amount?,note?,ref?})` (amount 2 dp, omitted when ≤ 0 or not given),
  `upiQrSvg(link)` via the existing `qrcode` package (`QRCode.toString(link,{type:'svg',margin:1})` — it is pure JS,
  works in the renderer; if bundling fails, render in main and pass the SVG in).
- A4 invoice + thermal: show QR + "Scan to pay ₹<balance> with any UPI app" + VPA text, only when VPA is set and
  balance due > 0. Estimates: same, if `invoice_estimate`. Do not change any money calculation.
- Tests: link encoding (spaces, `&`, Hindi names), amount omission, no QR when balance 0 / VPA blank, print HTML contains the SVG.

### A2. Direct TSPL tag printing for TSC / TVS / Honeywell-TSPL printers (GAP-12)
**How real apps do it.** Jewellery tag software sends TSPL straight to the printer (no Windows driver scaling):
`SIZE <w> mm,<h> mm` · `GAP <g> mm,0 mm` · `DIRECTION 1` · `CLS` · `TEXT x,y,"<font>",0,1,1,"..."` ·
`BARCODE x,y,"128",h,0,0,1,2,"<tag>"` or `QRCODE x,y,L,3,A,0,"<tag>"` · `PRINT 1,<copies>`. Dots = mm × 8 at 203 dpi
(× 11.8 at 300 dpi). Jewellery "dumbbell/barbell" tags are typically 95–100 × 12–15 mm with the printable
flag on one half (folded around the piece). On Windows, raw bytes are sent with the winspool API
(`OpenPrinter` → `StartDocPrinter` with datatype `RAW` → `WritePrinter` → `EndDocPrinter`), the
Microsoft "RawPrinterHelper" pattern; from Electron this is done with a PowerShell `Add-Type` C# helper,
the same way `electron/clip-file.ps1` is already used.
**Build.**
- `electron/raw-print.ps1` (RawPrinterHelper, reads bytes from a temp file path arg, prints to printer name arg),
  `electron/raw-print.cjs`: `rawPrint:printers()` (installed printer names via `webContents.getPrintersAsync`
  or PowerShell `Get-Printer`), `rawPrint:tags({ tagIds, copies })` builds TSPL server-side from the tag rows
  (tag no, item name, gross/net wt, purity/karat, HUID, size, branding text) and sends it.
- Settings: `tag_print_mode` = `driver` (current HTML path, default) | `tspl`; `tspl_printer`, `tspl_dpi` (203/300),
  `tspl_width_mm`, `tspl_height_mm`, `tspl_gap_mm`, `tspl_offset_x_mm`, `tspl_offset_y_mm`, `tspl_code` (`128|QR`),
  `tspl_density`. Presets: "Dumbbell 95×12", "Dumbbell 100×15", "Rectangle 50×25". "Print test tag" button.
- Tag Stock / Purchase "Print labels" use TSPL when mode = tspl, else today's path unchanged.
- Escape `"` in TEXT (TSPL uses `\["]`), strip non-ASCII from TSPL text (TSPL fonts are ASCII; keep Hindi out of tags).
- Tests: TSPL string for a known tag (exact snapshot), mm→dots for 203/300 dpi, quote escaping, never invokes
  PowerShell in tests (inject the sender).

### A3. Regional-language printed bills (GAP-09, print only)
**How real apps do it.** Vyapar/Marg/Busy offer bilingual invoices: field labels in the local language
with English below, local-script item names, shop name/address in local script, using a Unicode font
(Noto Sans Devanagari / Gujarati, bundled for offline). Numbers stay in Western digits for GST compliance.
**Build.**
- Setting `print_language` = `en | hi | gu | mr`, `print_bilingual` (0/1, default 1), optional company
  `name_local`, `address_local`, and optional item-group/item `print_name_local` (additive columns).
- `src/print/lang.ts`: label dictionary for every fixed label on invoice, estimate, thermal, receipt,
  URD/old-gold slip, purchase print (Tax Invoice, Bill No, Date, Customer, Item, Gross Wt, Net Wt, Purity,
  Rate, Making, Amount, CGST, SGST, IGST, Total, Old Gold, Balance, Paid, Signature, Terms, Thank you, …).
  Have the Hindi, Gujarati and Marathi strings reviewed for natural shop usage (e.g. "बिल नं.", "कुल वजन",
  "शुद्ध वजन", "घड़ाई", "पुराना सोना"); put them in one table so the owner/vendor can correct them later.
- Bundle Noto Sans Devanagari + Noto Sans Gujarati (OFL) woff2 under `src/assets/fonts/` and use via @font-face
  in print HTML so it renders offline.
- Tests: every label key has all 4 languages, bilingual output contains both, English mode output byte-identical
  to today for a fixed invoice (no regression).

## B — Accounting exports

### B1. TallyPrime XML (GAP-04)
**How real apps do it.** Tally's documented import: `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST>
<TYPE>Data</TYPE><ID>Vouchers</ID></HEADER><BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>…</SVCURRENTCOMPANY></STATICVARIABLES></DESC>
<DATA><TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View">…`
with `DATE` (YYYYMMDD), `VOUCHERTYPENAME`, `VOUCHERNUMBER`, `PARTYLEDGERNAME`, `PERSISTEDVIEW`, and
`ALLLEDGERENTRIES.LIST` rows (`LEDGERNAME`, `ISDEEMEDPOSITIVE` Yes/No, `AMOUNT` — debit negative, credit positive;
each voucher must net to 0). Masters (ledgers with `PARENT` group, GST details) go in a separate
`<ID>All Masters</ID>` file imported first. Never emit `GUID`/`REMOTEID` collisions — use a stable
`REMOTEID` = `parivar-<doctype>-<id>` so re-importing updates rather than duplicates. Jewellery shops
export in **accounting voucher view** (not inventory) — CAs keep stock in the jewellery software.
**Build.** `electron/tax-export.cjs`:
- `taxExport:tally({ from, to, include: ['sales','purchases','receipts','payments','urd','returns'] , ledgerMap? })` →
  writes two files chosen with a save dialog (masters.xml, vouchers.xml) or returns strings for tests.
- Default ledger names (editable in a small mapping form, saved as setting `tally_ledger_map`): Sales Gold 3%,
  Sales Silver 3%, Making Charges, Output CGST, Output SGST, Output IGST, Purchase …, Input CGST/SGST/IGST,
  Cash, Bank, UPI → Bank, Old Gold Purchase (URD), Round Off, Discount, TCS. Party ledgers under Sundry
  Debtors/Creditors with GSTIN + state; walk-in customers → "Cash Sales" ledger.
- Every voucher balances to the paisa (round-off line if needed); XML-escape all text; dates YYYYMMDD.
- Tests: sale with GST + old-gold exchange + split payment produces balanced entries; return → Credit Note;
  escaping; REMOTEID stable; masters contain every ledger used.

### B2. GSTR-1 JSON for the GST portal (GAP-04)
**How real apps do it.** The Returns Offline Tool / portal JSON: top level `{ gstin, fp: "MMYYYY", version: "GST3.x", hash: "hash",
b2b, b2cl, b2cs, cdnr, cdnur, hsn, doc_issue }`.
`b2b[] = { ctin, inv[]: { inum, idt "DD-MM-YYYY", val, pos "2-digit state", rchrg "N", inv_typ "R", itms[]: { num, itm_det: { rt, txval, iamt, camt, samt, csamt } } } }`;
`b2cl` = inter-state B2C invoices above the current B2CL threshold (₹1,00,000 since Aug 2024 — make it a constant with a comment);
`b2cs[] = { sply_ty INTRA|INTER, pos, typ "OE", rt, txval, iamt, camt, samt, csamt }` aggregated per pos+rate;
`cdnr`/`cdnur` for sale returns (credit notes, `ntty "C"`);
HSN is now split: `hsn: { hsn_b2b: [...], hsn_b2c: [...] }` rows `{ num, hsn_sc, desc, uqc, qty, rt, txval, iamt, camt, samt, csamt }`
(jewellery: HSN 7113 / 7114, UQC `GMS` with qty = grams; making-charge services 9988 at 5% only if the shop bills them as separate service lines);
`doc_issue: { doc_det: [{ doc_num: 1, docs: [{ num, from, to, totnum, cancel, net_issue }] }, { doc_num: 5 credit notes … }] }`.
**Build.** `taxExport:gstr1({ month, year })` → JSON saved with a dialog (`GSTR1_<gstin>_<MMYYYY>.json`) + a
pre-flight list of problems (missing/invalid buyer GSTIN for B2B, missing HSN, missing state code, cancelled bills)
shown before saving. Totals must reconcile with the existing GSTR-1 screen (`reports:gstReturn`) — reuse its query,
don't write a second one. Round to 2 dp.
- UI: buttons "Export for Tally" and "GSTR-1 file (JSON)" on `src/pages/GstReports.tsx` (and Tally also on Account Books).
- Permission: `view_financials`.
- Tests: b2b/b2cs/b2cl split, intra vs inter, credit notes, HSN split + GMS qty, doc_issue ranges and cancel counts,
  totals equal the GSTR-1 screen totals for the same month.

## C — Weighing scale (GAP-02)
**How real apps do it.** Jewellery scales (Essae, Citizen CY/CG, Shinko/Vibra, A&D, Wensar) output ASCII over
RS-232 or USB-serial, mostly 9600 8N1, either continuously or on a PRINT key / on request (`W`, `P`, `Q`, `SI`).
Typical frames: `ST,GS,+  12.345 g`, `US,GS,+  12.340 g` (A&D: ST = stable, US = unstable), `   12.345g`, `+0012.345`.
Software reads lines, takes the number, accepts only stable readings (status ST or N identical readings in a row),
converts units (g / ct / mg), and drops it into the focused weight field (Omunim "Weighing Scale Integration",
Odoo IoT `web_serial_scale.js`).
**Build (no new native dependency).** Electron 33's Chromium has the **Web Serial API**: in main,
`session.defaultSession.on('select-serial-port', …)` (pick the saved port by `portId`/vendor+product, else first
FTDI/CH340/PL2303/CP210x) and `setPermissionCheckHandler`/`setDevicePermissionHandler` allowing `serial` only for
the app origin. Renderer `src/lib/scale.tsx`: `useScale()` hook (connect, live reading, stable flag, last error),
a `<ScaleButton onWeight={…}/>` that fills a weight input, and a parser `parseScaleLine(line, cfg)` (pure, unit-tested).
- Settings (any role can connect; config owner): baud 2400/4800/9600/19200, data bits, parity, stop bits,
  mode `continuous | on_request` + request command, unit, decimals, stable rule (`status_flag` or `n_equal` with N).
  "Test scale" panel showing the raw lines.
- Wire the button next to gross-weight inputs in Tag Stock (new tag), Purchase lines, Sales Invoice manual lines,
  Old Gold / URD, Repairs intake, Gold Loans pledge. Keyboard: F9 = take weight into focused weight field.
- Never auto-save; the weight only fills the field. Show "Scale not stable" instead of filling an unstable value.
- Tests: parser over a corpus of real frame styles (A&D, Essae, Citizen, plain), negative/zero, unit conversion,
  stable rule; main-process permission handler only allows serial for the app origin.

## D — Follow-ups, activity history, backup health

### D1. Follow-ups list (GAP-07, MKT-03, MKT-05)
**How real apps do it.** Omunim/JewelBooks: birthday & anniversary wishes, outstanding-payment reminders,
pending-approval alerts, "order ready" messages to the customer. Without the paid WhatsApp API these open a
pre-filled chat (`https://wa.me/<91number>?text=<urlencoded>`) for staff to press Send.
**Build.** New page "Follow-ups" (nav, `daily` to view; amounts hidden for staff unless they have `view_financials`):
tabs Today / This week with sections: Payment due (outstanding > 0 and older than N days, setting), Birthdays,
Anniversaries, Scheme instalment due, Orders ready / overdue, Repairs ready, Approval memos out > N days.
Each row: name, phone, reason, amount (if allowed), buttons **WhatsApp** (opens preview → wa.me link via
`shell.openExternal` or the existing share flow), **Call** (copy number), **Done** (records `followup_done(kind, ref_id, date, actor)`
so it disappears for that period). Message templates editable in Settings (owner) with `{name}`, `{amount}`,
`{shop}`, `{order_no}`, `{due_date}` placeholders; default English + Hindi templates.
Respect consent: payment/order/repair messages are transactional (allowed); birthday/anniversary greetings only
for customers with any phone, but never include amounts. Dashboard gets a "Follow-ups today: N" link.
- Tests: date windows incl. 29-Feb birthdays in non-leap years (use 28-Feb), year wrap for "this week",
  paid/cancelled excluded, Done hides only for that period, staff sees no amounts, URL encoding.

### D2. Activity history screen (MKT-02, GAP-08)
Owner/manager page over the existing `audit:list` (do not add a second audit table): filters date range, user,
action type, document no; columns time, user, action, document, summary, before→after where recorded; CSV export
via existing `src/lib/export.ts`. Read-only. Check `audit:list` paging and filters; extend the backend query only
additively.

### D3. Backup health (MKT-07)
Dashboard card + Settings banner from existing backup metadata (`electron/backup.cjs`, `electron/gdrive.cjs`,
`electron/backup-scheduler.cjs`): last successful local backup time, last Drive upload, state Fresh (< 24 h) /
Stale / Failed / Never, button "Back up now". No new backup mechanism.

## E — Photos (GAP-11 photo part, MKT-06)
**How real apps do it.** Omunim/Logic store a product photo per item/tag (shown in catalogue, at billing, on
estimates), pledge-article photos in girvi/gold loans, and design photos on custom orders.
**Build.** Store photos **inside the database** so existing backup/restore and Drive backup cover them with no
extra mechanism: table `photo(id, owner_type TEXT CHECK in ('item','tag','order','repair','loan'), owner_id INTEGER,
mime TEXT, width, height, bytes BLOB, thumb BLOB, created_at, actor)`, index on (owner_type, owner_id).
Main process resizes with Electron `nativeImage` (max 1280 px long side, JPEG q≈80, thumb 240 px), rejects
non-image / > 15 MB input before decoding. IPC `photo:add({ ownerType, ownerId, source:'file'|'camera', dataUrl? })`
(file picker in main for 'file'; webcam capture via `getUserMedia` in a small modal returns a dataUrl),
`photo:list({ownerType, ownerId})` → thumbs as data URLs, `photo:get({id})` full image, `photo:remove({id})`.
Limit 6 photos per owner. Permissions: add/list/get `daily`; remove `edit_saved`.
UI: photo strip component `src/lib/photo.tsx` used on Items, Tag Stock detail, Catalogue (first photo as card image),
Sales Invoice line (small thumb when a tag is scanned), Orders (design photo), Repairs (intake photo, replaces the
"attachments listed only" note), Gold Loans (pledged article). Optional "photo on estimate print" toggle.
- Tests: resize caps, thumb created, rejects non-image/oversize, limit 6, survives backup→restore in a temp dir,
  staff cannot remove, DB size sanity (100 photos < 25 MB).

---

## Definition of done (every stream)
1. Failing test first, then code, then the test passes (`npx electron ./test/cp-<area>.cjs`).
2. Re-run the existing suites that touch files you changed (at least `e2e`, `auth`, `ui`, plus area suites such as
   `gst`, `books`, `returns`, `backup`, `mobile`, `p5-perms` if present) and `npx tsc --noEmit`; scratch vite build
   `npx vite build --outDir <temp dir>`.
3. Commit(s) in your worktree: `CP-<A|B|C|D|E>: <summary>` + trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
4. Final report: branch + SHAs, what was built (files:lines), tests run with pass/fail counts, anything not done,
   "Needs owner decision" list.
