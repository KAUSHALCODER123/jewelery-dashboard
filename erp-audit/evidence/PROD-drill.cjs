/**
 * Production Readiness Drill (Agent 17 - PROD-).
 * Exercises electron/backup.cjs inspect/restore/clearEntries, old-schema migration,
 * downgrade safety, and corrupt-DB startup behavior on throwaway temp DBs only.
 * Never touches %APPDATA% or the real shop database.
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const Database = require('better-sqlite3')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-prod-drill-'))
app.setPath('userData', path.join(rootTmp, 'electron-userdata'))
app.on('window-all-closed', () => {})

const results = []
function log(section, label, status, detail = '') {
  results.push({ section, label, status, detail })
  console.log(`[${status}] ${section} | ${label}${detail ? ` — ${detail}` : ''}`)
}

app.whenReady().then(async () => {
  const db = require('../../electron/db.cjs')
  const backups = require('../../electron/backup.cjs')

  try {
    // ── 1. Backup / Inspect / Restore / ClearEntries Drill ──────────────────
    const bTmp = path.join(rootTmp, 'drill-backup')
    const bData = path.join(bTmp, 'data')
    db.open(bTmp)
    const api = require('../../electron/api.cjs')

    const g22 = api.itemGroup.list().find((g) => g.name === '22K Gold')
    const itemId = api.item.save({
      name: 'Chain', item_type_id: g22.item_type_id, item_group_id: g22.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
    })
    api.tagStock.saveBatch({
      itemId,
      rows: [{ gross_wt: 15, stone_wt: 0, purity: 91.6, purchase_rate: 6200, entry_date: '2026-10-01' }],
    })
    const supId = api.party.save({ party_type: 'SUPPLIER', name: 'Bullion House', metals: [] })
    const custId = api.party.save({ party_type: 'CUSTOMER', name: 'Ramesh Shah', metals: [] })

    // Create a purchase with allocation row to test BUG-08 / clearEntries cascade
    const raw = db.get()
    const purRes = raw.prepare(
      `INSERT INTO purchase (invoice_no, invoice_date, party_id, party_name, metal, bill_amount, net_balance)
       VALUES ('MI1', '2026-10-01', ?, 'Bullion House', 'Gold', 100000, 100000)`
    ).run(supId)
    const piRes = raw.prepare(
      `INSERT INTO purchase_item (purchase_id, item_id, item_name, direction, gross_wt, net_wt, purity, rate, amount)
       VALUES (?, ?, 'Chain', 'IN', 10, 10, 91.6, 6200, 62000)`
    ).run(purRes.lastInsertRowid, itemId)
    raw.prepare(
      `INSERT INTO purchase_item_allocation (purchase_item_id, item_id, gross_wt) VALUES (?, ?, 5)`
    ).run(piRes.lastInsertRowid, itemId)

    // Take backup
    const backupFile = path.join(rootTmp, 'shop-backup-v1.db')
    const cpRes = raw.pragma('wal_checkpoint(TRUNCATE)')
    log('BACKUP', 'wal_checkpoint(TRUNCATE) return', 'INFO', JSON.stringify(cpRes))
    fs.copyFileSync(path.join(bData, 'parivar.db'), backupFile)

    const inspected = backups.inspect(backupFile)
    log('BACKUP', 'inspect(goodBackup)', inspected.counts.tags === 1 && inspected.counts.parties === 2 ? 'PASS' : 'FAIL',
      JSON.stringify(inspected.counts))

    // Bad file checks
    const garbage = path.join(rootTmp, 'garbage.db')
    fs.writeFileSync(garbage, 'not-sqlite')
    try {
      backups.inspect(garbage)
      log('BACKUP', 'inspect(garbage)', 'FAIL', 'Accepted garbage file')
    } catch (e) {
      log('BACKUP', 'inspect(garbage) refused', 'PASS', e.message)
    }

    const corrupt = path.join(rootTmp, 'corrupt.db')
    const buf = fs.readFileSync(backupFile)
    buf.fill(0xff, 100, 4096)
    fs.writeFileSync(corrupt, buf)
    try {
      backups.inspect(corrupt)
      log('BACKUP', 'inspect(corrupt)', 'FAIL', 'Accepted corrupt file')
    } catch (e) {
      log('BACKUP', 'inspect(corrupt) refused', 'PASS', e.message)
    }

    // Mutate after backup
    api.party.save({ party_type: 'CUSTOMER', name: 'After Backup Customer', metals: [] })
    const partiesMid = api.party.list({ type: 'ALL' }).length
    log('BACKUP', 'party count after extra work', 'INFO', String(partiesMid))

    // Restore
    const rest = backups.restore({ filePath: backupFile, dataDir: bData, db, stamp: 'drill1' })
    log('RESTORE', 'restore() completed & safety copy created',
      fs.existsSync(rest.safety) && !fs.existsSync(path.join(bData, 'parivar.db-wal')) ? 'PASS' : 'FAIL',
      `safety=${path.basename(rest.safety)}`)

    db.open(bTmp)
    const partiesAfter = api.party.list({ type: 'ALL' }).length
    const integ = db.get().pragma('integrity_check', { simple: true })
    log('RESTORE', 'reopened restored DB state & integrity',
      partiesAfter === 2 && integ === 'ok' ? 'PASS' : 'FAIL',
      `parties=${partiesAfter}, integrity=${integ}`)

    // Undo restore from safety copy
    backups.restore({ filePath: rest.safety, dataDir: bData, db, stamp: 'drill2' })
    db.open(bTmp)
    log('RESTORE', 'undo restore via safety copy',
      api.party.list({ type: 'ALL' }).length === 3 ? 'PASS' : 'FAIL',
      `parties=${api.party.list({ type: 'ALL' }).length}`)

    // Clear entries with purchase_item_allocation present
    const cleared = backups.clearEntries({ dataDir: bData, db, stamp: 'drill3' })
    const allocLeft = db.get().prepare(`SELECT COUNT(*) c FROM purchase_item_allocation`).get().c
    const listedTables = new Set([...backups.KEEP_TABLES, ...backups.CLEAR_TABLES])
    const allTables = db.get().prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all().map(r => r.name)
    const unlisted = allTables.filter(t => !listedTables.has(t))
    log('CLEAR', 'clearEntries cascade on purchase_item_allocation',
      allocLeft === 0 ? 'PASS' : 'FAIL',
      `allocLeft=${allocLeft}, unlistedTables=${unlisted.join(',') || 'none'}`)

    db.close()

    // ── 2a. Pre-urd_bill_id Schema Crash Check ───────────────────────────────
    const preUrdTmp = path.join(rootTmp, 'drill-pre-urd')
    fs.mkdirSync(path.join(preUrdTmp, 'data'), { recursive: true })
    const preUrdDb = new Database(path.join(preUrdTmp, 'data', 'parivar.db'))
    preUrdDb.exec(`
      CREATE TABLE sale (id INTEGER PRIMARY KEY AUTOINCREMENT, bill_no TEXT);
      CREATE TABLE sale_urd (id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER, name TEXT, gross_wt REAL, net_wt REAL, purity REAL, fine_wt REAL, rate REAL, amount REAL);
    `)
    preUrdDb.close()
    try {
      db.open(preUrdTmp)
      log('MIGRATION', 'pre-urd_bill_id schema_sql ordering', 'FAIL', 'Unexpectedly succeeded')
    } catch (e) {
      log('MIGRATION', 'pre-urd_bill_id schema.sql crashes before migrate()', 'PASS', e.message)
    }
    db.close()

    // ── 2b. Old-Schema Migration Drill (with urd_bill_id present) ───────────
    const oldTmp = path.join(rootTmp, 'drill-old-schema')
    const oldData = path.join(oldTmp, 'data')
    fs.mkdirSync(oldData, { recursive: true })
    const oldDbFile = path.join(oldData, 'parivar.db')

    // Build a realistic minimal pre-v1.26 / pre-v1.30.1 database
    const odb = new Database(oldDbFile)
    odb.exec(`
      CREATE TABLE company (id INTEGER PRIMARY KEY CHECK (id=1), name TEXT NOT NULL DEFAULT 'Old Shop', address TEXT DEFAULT '', phone TEXT DEFAULT '', gstin TEXT DEFAULT '', state TEXT DEFAULT '', fy_start TEXT DEFAULT '2025-04-01', fy_end TEXT DEFAULT '2026-03-31', bank_name TEXT DEFAULT '', account_no TEXT DEFAULT '', branch TEXT DEFAULT '', ifsc TEXT DEFAULT '', declaration TEXT DEFAULT '');
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE item_type (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
      CREATE TABLE item_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, item_type_id INTEGER REFERENCES item_type(id), purity REAL NOT NULL DEFAULT 91.6);
      CREATE TABLE design (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
      CREATE TABLE item (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        item_type_id INTEGER REFERENCES item_type(id),
        item_group_id INTEGER REFERENCES item_group(id),
        design_id INTEGER REFERENCES design(id),
        weight_mode TEXT NOT NULL DEFAULT 'WEIGHT',
        uom TEXT NOT NULL DEFAULT 'GRAM',
        hsn TEXT DEFAULT '7113',
        image TEXT DEFAULT '',
        stock_mode TEXT NOT NULL DEFAULT 'TAG' CHECK (stock_mode IN ('TAG','LOOSE_WT'))
      );
      CREATE TABLE party (id INTEGER PRIMARY KEY AUTOINCREMENT, party_type TEXT NOT NULL DEFAULT 'CUSTOMER', name TEXT NOT NULL, mobile TEXT DEFAULT '', whatsapp TEXT DEFAULT '', email TEXT DEFAULT '', address TEXT DEFAULT '', city TEXT DEFAULT '', state TEXT DEFAULT '', gstin TEXT DEFAULT '', pan TEXT DEFAULT '', aadhar TEXT DEFAULT '', opening_balance REAL NOT NULL DEFAULT 0, opening_dr_cr TEXT NOT NULL DEFAULT 'Dr', loyalty_enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE tag_stock (id INTEGER PRIMARY KEY AUTOINCREMENT, tag TEXT NOT NULL UNIQUE, item_id INTEGER NOT NULL REFERENCES item(id), gross_wt REAL NOT NULL DEFAULT 0, black_beads REAL NOT NULL DEFAULT 0, stone_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, fine_wt REAL NOT NULL DEFAULT 0, mkg_per_gm REAL NOT NULL DEFAULT 0, hallmark_charges REAL NOT NULL DEFAULT 0, huid TEXT DEFAULT '', gst_pct REAL NOT NULL DEFAULT 3, qty INTEGER NOT NULL DEFAULT 0, location TEXT DEFAULT 'Shop', status TEXT NOT NULL DEFAULT 'IN_STOCK', sold_doc TEXT DEFAULT '', entry_date TEXT DEFAULT '2025-05-01');
      CREATE TABLE loose_stock (id INTEGER PRIMARY KEY AUTOINCREMENT, metal TEXT NOT NULL DEFAULT 'Gold', gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, fine_wt REAL NOT NULL DEFAULT 0, doc_type TEXT NOT NULL, doc_id INTEGER, doc_no TEXT DEFAULT '', direction TEXT NOT NULL, remark TEXT DEFAULT '', entry_date TEXT DEFAULT '2025-05-01', is_urd INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE account (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, acc_type TEXT NOT NULL, acc_group TEXT DEFAULT '', opening_balance REAL NOT NULL DEFAULT 0, opening_dr_cr TEXT NOT NULL DEFAULT 'Dr', is_system INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE voucher_series (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_type TEXT NOT NULL, prefix TEXT NOT NULL, label TEXT DEFAULT '', next_no INTEGER NOT NULL DEFAULT 1, UNIQUE(doc_type, prefix));
      CREATE TABLE sale (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'COM', bill_no TEXT NOT NULL UNIQUE, bill_date TEXT NOT NULL, manual_no TEXT DEFAULT '', party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT 'Walk-in', address TEXT DEFAULT '', mobile TEXT DEFAULT '', is_credit INTEGER NOT NULL DEFAULT 0, payment_mode TEXT DEFAULT 'Cash', goods_amount REAL NOT NULL DEFAULT 0, making_amount REAL NOT NULL DEFAULT 0, hallmark_amount REAL NOT NULL DEFAULT 0, bill_amount REAL NOT NULL DEFAULT 0, gst_pct REAL NOT NULL DEFAULT 3, gst_amount REAL NOT NULL DEFAULT 0, bill_discount REAL NOT NULL DEFAULT 0, making_discount REAL NOT NULL DEFAULT 0, other_amount REAL NOT NULL DEFAULT 0, tcs_pct REAL NOT NULL DEFAULT 0, tcs_amount REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL DEFAULT 0, urd_amount REAL NOT NULL DEFAULT 0, amount_received REAL NOT NULL DEFAULT 0, net_balance REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', weightwise INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE sale_item (id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sale(id) ON DELETE CASCADE, line_no INTEGER NOT NULL DEFAULT 1, tag_stock_id INTEGER REFERENCES tag_stock(id), tag TEXT DEFAULT '', item_id INTEGER REFERENCES item(id), item_name TEXT NOT NULL, hsn TEXT DEFAULT '7113', qty INTEGER NOT NULL DEFAULT 0, gross_wt REAL NOT NULL DEFAULT 0, black_beads REAL NOT NULL DEFAULT 0, stone_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, fine_wt REAL NOT NULL DEFAULT 0, rate_per_gm REAL NOT NULL DEFAULT 0, mkg_per_gm REAL NOT NULL DEFAULT 0, mkg_amount REAL NOT NULL DEFAULT 0, hallmark_charges REAL NOT NULL DEFAULT 0, huid TEXT DEFAULT '', total_amount REAL NOT NULL DEFAULT 0);
      CREATE TABLE sale_urd (id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sale(id) ON DELETE CASCADE, urd_bill_id INTEGER, name TEXT DEFAULT 'Old Gold', description TEXT DEFAULT '', gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 80, fine_wt REAL NOT NULL DEFAULT 0, rate REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0);
      CREATE TABLE urd_bill (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'O', bill_no TEXT NOT NULL UNIQUE, bill_date TEXT NOT NULL, party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT 'Walk-in', mobile TEXT DEFAULT '', purchase_amount REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL DEFAULT 0, amount_given REAL NOT NULL DEFAULT 0, net_balance REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE purchase (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'MI', invoice_no TEXT NOT NULL UNIQUE, invoice_date TEXT NOT NULL, manual_no TEXT DEFAULT '', party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', is_credit INTEGER NOT NULL DEFAULT 1, goods_amount REAL NOT NULL DEFAULT 0, bill_discount REAL NOT NULL DEFAULT 0, gst_pct REAL NOT NULL DEFAULT 0, gst_amount REAL NOT NULL DEFAULT 0, sub_tax REAL NOT NULL DEFAULT 0, tcs_amount REAL NOT NULL DEFAULT 0, bill_amount REAL NOT NULL DEFAULT 0, paid_amount REAL NOT NULL DEFAULT 0, net_balance REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE purchase_item (id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_id INTEGER NOT NULL REFERENCES purchase(id) ON DELETE CASCADE, direction TEXT NOT NULL DEFAULT 'IN', item_id INTEGER REFERENCES item(id), item_name TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 0, gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, wastage_pct REAL NOT NULL DEFAULT 0, fine_plus_wastage REAL NOT NULL DEFAULT 0, rate REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0, huid TEXT DEFAULT '');
      CREATE TABLE purchase_return (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'PR', return_no TEXT NOT NULL UNIQUE, return_date TEXT NOT NULL, party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', total_amount REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE purchase_return_item (id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL REFERENCES purchase_return(id) ON DELETE CASCADE, item_name TEXT NOT NULL, gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, fine_wt REAL NOT NULL DEFAULT 0, rate REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0);
      CREATE TABLE sale_return_item (id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL, tag_stock_id INTEGER REFERENCES tag_stock(id), tag TEXT DEFAULT '', item_id INTEGER REFERENCES item(id), item_name TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 0, gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, fine_wt REAL NOT NULL DEFAULT 0, rate_per_gm REAL NOT NULL DEFAULT 0, mkg_amount REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL DEFAULT 0);
      CREATE TABLE order_booking (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'NO', order_no TEXT NOT NULL UNIQUE, order_date TEXT NOT NULL, delivery_date TEXT DEFAULT '', party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', karigar_id INTEGER REFERENCES party(id), karigar_name TEXT DEFAULT '', advance_amount REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'BOOKED', remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE refinery (id INTEGER PRIMARY KEY AUTOINCREMENT, prefix TEXT NOT NULL DEFAULT 'MO', invoice_no TEXT NOT NULL UNIQUE, entry_date TEXT NOT NULL, party_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', direction TEXT NOT NULL, total_fine_wt REAL NOT NULL DEFAULT 0, rate_per_gm REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL DEFAULT 0, charges REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE karagir_issue (id INTEGER PRIMARY KEY AUTOINCREMENT, issue_no TEXT NOT NULL UNIQUE, issue_date TEXT NOT NULL, karagir_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, fine_wt REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE karagir_receive (id INTEGER PRIMARY KEY AUTOINCREMENT, receive_no TEXT NOT NULL UNIQUE, receive_date TEXT NOT NULL, karagir_id INTEGER REFERENCES party(id), party_name TEXT DEFAULT '', gross_wt REAL NOT NULL DEFAULT 0, net_wt REAL NOT NULL DEFAULT 0, purity REAL NOT NULL DEFAULT 91.6, wastage_pct REAL NOT NULL DEFAULT 0, fine_wt REAL NOT NULL DEFAULT 0, labour_amount REAL NOT NULL DEFAULT 0, tds_amount REAL NOT NULL DEFAULT 0, remark TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE gss_scheme (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, duration_months INTEGER NOT NULL DEFAULT 11, monthly_amount REAL NOT NULL DEFAULT 0, bonus_amount REAL NOT NULL DEFAULT 0, scheme_type TEXT NOT NULL DEFAULT 'On Amount', period_unit TEXT NOT NULL DEFAULT 'Months');
      CREATE TABLE gss_account (id INTEGER PRIMARY KEY AUTOINCREMENT, account_no TEXT NOT NULL UNIQUE, party_id INTEGER NOT NULL REFERENCES party(id), scheme_id INTEGER NOT NULL REFERENCES gss_scheme(id), start_date TEXT NOT NULL, monthly_amount REAL NOT NULL DEFAULT 0, bonus_amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
      CREATE TABLE gss_receipt (id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_no TEXT NOT NULL UNIQUE, account_id INTEGER NOT NULL REFERENCES gss_account(id) ON DELETE CASCADE, receipt_date TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, payment_mode TEXT DEFAULT 'Cash', remark TEXT DEFAULT '');
      CREATE TABLE ledger_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, entry_date TEXT NOT NULL, party_id INTEGER REFERENCES party(id), account_id INTEGER REFERENCES account(id), doc_type TEXT NOT NULL, doc_id INTEGER, doc_no TEXT DEFAULT '', particulars TEXT DEFAULT '', dr REAL NOT NULL DEFAULT 0, cr REAL NOT NULL DEFAULT 0);
      CREATE TABLE expense (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, amount REAL);

      INSERT INTO company (id, name) VALUES (1, 'Legacy Jewellers');
      INSERT INTO item_type (id, name) VALUES (1, 'Gold');
      INSERT INTO item_group (id, name, item_type_id, purity) VALUES (1, '22K Gold', 1, 91.6);
      INSERT INTO item (id, name, item_type_id, item_group_id, stock_mode) VALUES (1, 'Bangle', 1, 1, 'TAG');
      INSERT INTO party (id, party_type, name) VALUES (1, 'CUSTOMER', 'Legacy Customer');
      INSERT INTO tag_stock (id, tag, item_id, gross_wt, net_wt, purity, fine_wt, status, sold_doc) VALUES (1, 'BAN00001', 1, 20, 20, 91.6, 18.32, 'IN_STOCK', '');
      INSERT INTO voucher_series (doc_type, prefix, label, next_no) VALUES ('SALE', 'COM', 'COM bill', 5);
      INSERT INTO sale (id, prefix, bill_no, bill_date, party_id, party_name, total_amount) VALUES (1, 'COM', 'COM4', '2025-05-10', 1, 'Legacy Customer', 100000);
      INSERT INTO expense (title, amount) VALUES ('Tea', 50);
    `)
    odb.close()

    db.open(oldTmp)
    const migrated = db.get()
    const itemSql = migrated.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='item'`).get().sql
    const hasLooseQtyWt = itemSql.includes('LOOSE_QTY_WT')
    const expenseExists = !!migrated.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='expense'`).get()
    const userVer = migrated.pragma('user_version', { simple: true })
    const fkCheck = migrated.pragma('foreign_key_check')
    const migLog = migrated.prepare(`SELECT name FROM migration_log`).all().map(r => r.name)
    const coName = migrated.prepare(`SELECT name FROM company WHERE id = 1`).get().name
    const legacySale = migrated.prepare(`SELECT bill_no, total_amount FROM sale WHERE id = 1`).get()
    const comSeries = migrated.prepare(`SELECT * FROM voucher_series WHERE doc_type='SALE' AND prefix='COM'`).get()
    const itemModeBak = fs.readdirSync(oldData).filter(f => f.includes('before-item-mode'))

    log('MIGRATION', 'legacy schema upgraded cleanly',
      hasLooseQtyWt && !expenseExists && fkCheck.length === 0 && coName === 'Legacy Jewellers' && legacySale.bill_no === 'COM4' ? 'PASS' : 'FAIL',
      `hasLOOSE_QTY_WT=${hasLooseQtyWt}, expenseDropped=${!expenseExists}, fkErrors=${fkCheck.length}, user_version=${userVer}, migration_log=${migLog.join(',')}, COMSeriesKept=${!!comSeries}, bakFiles=${itemModeBak.length}`)

    // Simulate opening a DB from a hypothetical future v2.0.0 schema
    migrated.prepare(`INSERT INTO migration_log (name, detail) VALUES ('v2_0_0_future_breaking', 'Future version')`).run()
    db.close()
    let futureBlocked = false
    try {
      db.open(oldTmp)
    } catch {
      futureBlocked = true
    }
    log('VERSION-GATE', 'older binary refuses DB with unknown future migration_log entry',
      futureBlocked ? 'PASS' : 'FAIL',
      futureBlocked ? 'Refused newer DB' : 'Silently opened DB with unknown future migration_log and user_version=0')
    db.close()

    // ── 3. Corrupt Live DB Startup Check ────────────────────────────────────
    const corruptTmp = path.join(rootTmp, 'drill-corrupt-startup')
    fs.mkdirSync(path.join(corruptTmp, 'data'), { recursive: true })
    fs.writeFileSync(path.join(corruptTmp, 'data', 'parivar.db'), 'CORRUPT-HEADER-BYTES-NOT-SQLITE')
    let startupThrew = ''
    try {
      db.open(corruptTmp)
    } catch (e) {
      startupThrew = e.message
    }
    log('RECOVERY', 'db.open() behavior on corrupt live parivar.db',
      startupThrew ? 'INFO' : 'FAIL',
      `Unhandled throw before window creation: ${startupThrew}`)

    // ── 4. Check Electron log paths ─────────────────────────────────────────
    const logDir = (() => { try { return app.getPath('logs') } catch { return 'N/A' } })()
    const filesInUserData = fs.existsSync(app.getPath('userData')) ? fs.readdirSync(app.getPath('userData')) : []
    log('LOGGING', 'app.getPath(logs) and userData contents', 'INFO',
      `logsPath=${logDir}, exists=${fs.existsSync(logDir)}, userDataFiles=${filesInUserData.join(',') || 'none'}`)
  } catch (err) {
    log('DRILL', 'UNCAUGHT EXCEPTION', 'ERROR', err.stack || err.message)
  } finally {
    try { fs.rmSync(rootTmp, { recursive: true, force: true }) } catch {}
    app.exit(0)
  }
})
