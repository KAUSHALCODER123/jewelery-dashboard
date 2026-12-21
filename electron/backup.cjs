/**
 * Reading and restoring backup files.
 *
 * Kept out of main.cjs so the risky parts — deciding whether a file is a real
 * Parivar database, and swapping it in without leaving a stale write-ahead log
 * behind — can be tested directly.
 */
const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')
const os = require('node:os')
const Module = require('node:module')

// All live snapshots and maintenance share one queue. Maintenance blocks writes as
// soon as it is requested, including while it waits for an earlier backup.
let tail = Promise.resolve(), maintenanceCount = 0, restartPending = false
function exclusive(work, maintenance = false) {
  if (maintenance) maintenanceCount++
  // A successful maintenance operation keeps queued jobs parked until process exit.
  const result = tail.then(() => restartPending ? new Promise(() => {}) : work())
  tail = result.catch(() => {})
  return result.finally(() => { if (maintenance) maintenanceCount-- })
}
const maintenanceActive = () => maintenanceCount > 0 || restartPending
const holdUntilRestart = () => { restartPending = true }

/** A backup missing any of these is not this app's database. */
const REQUIRED_TABLES = ['company', 'party', 'item', 'tag_stock', 'sale', 'ledger_entry']

const countOf = (database, table) => {
  try { return database.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c } catch { return 0 }
}

/** Counts and dates used to describe a database to the owner. */
function summarise(database) {
  const one = (sql) => { try { return database.prepare(sql).get() } catch { return null } }
  const co = one(`SELECT name, fy_start, fy_end FROM company WHERE id = 1`)
  return {
    company: co?.name || '',
    fy_start: co?.fy_start || '',
    fy_end: co?.fy_end || '',
    counts: {
      parties: countOf(database, 'party'),
      tags: countOf(database, 'tag_stock'),
      sales: countOf(database, 'sale'),
      purchases: countOf(database, 'purchase'),
    },
    last_entry: one(`SELECT MAX(entry_date) d FROM ledger_entry`)?.d || '',
  }
}

/**
 * Read a backup file without touching the live database. Throws a message meant
 * for the shopkeeper if the file is unusable — better to refuse here than to
 * fail half-way through replacing their books.
 */
function inspect(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('That backup file could not be found.')
  }
  let probe
  try {
    probe = new Database(filePath, { readonly: true, fileMustExist: true })
  } catch {
    throw new Error('That file could not be opened. Choose a .db backup created by this app.')
  }
  try {
    let integrity
    try {
      integrity = probe.pragma('integrity_check', { simple: true })
    } catch {
      throw new Error('That file is not a database. Choose a .db backup created by this app.')
    }
    if (integrity !== 'ok') {
      throw new Error('That backup file is damaged and cannot be restored.')
    }

    const tables = new Set(
      probe.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name)
    )
    if (REQUIRED_TABLES.some((t) => !tables.has(t))) {
      throw new Error("That file is not a Parivar backup — it is missing the shop's tables.")
    }

    return { filePath, size: fs.statSync(filePath).size, ...summarise(probe) }
  } finally {
    try { probe.close() } catch { /* nothing to close */ }
  }
}

/**
 * Replace the live database with a backup.
 *
 * The current books are copied aside first, so restoring the wrong file is
 * itself recoverable. The caller is expected to restart the app afterwards —
 * every module holds rows read from a database that no longer exists.
 */
async function snapshot(database, destination) {
  const temp = `${destination}.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
  try {
    await database.backup(temp)
    inspect(temp)
    fs.renameSync(temp, destination)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* no partial file */ }
    throw new Error('Could not create a verified backup. Please try again.')
  }
}

async function restoreUnlocked({ filePath, dataDir, db, stamp, afterCopy, afterMoveAside }) {
  inspect(filePath)
  const livePath = path.join(dataDir, 'parivar.db')
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const at = stamp || new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safety = path.join(dataDir, `pre-restore-${at}-${unique}.db`)
  const staged = path.join(dataDir, `.restore-${unique}.tmp`)
  const aside = path.join(dataDir, `.pre-restore-${unique}.db`)
  const journal = path.join(dataDir, 'restore-journal.json')
  const mark = (step) => {
    const temp = journal + '.tmp'
    const fd = fs.openSync(temp, 'w')
    try { fs.writeFileSync(fd, JSON.stringify({ aside, staged, safety, step })); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temp, journal)
  }
  let closed = false, moved = false, installed = false
  const rename = async (from, to) => {
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(from, to); return } catch (e) {
        if (!['EPERM', 'EBUSY'].includes(e.code) || attempt === 3) throw e
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
  }
  try {
    const source = new Database(filePath, { readonly: true, fileMustExist: true })
    try { await source.backup(staged) } finally { source.close() }
    if (afterCopy) afterCopy()
    inspect(staged)
    // Run the real app's schema and migrations in an isolated module and directory.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-restore-check-'))
    let checkDb
    try {
      fs.mkdirSync(path.join(temp, 'data'))
      fs.copyFileSync(staged, path.join(temp, 'data', 'parivar.db'))
      const filename = require.resolve('./db.cjs')
      const isolated = new Module(filename, module)
      isolated.filename = filename; isolated.paths = module.paths
      isolated._compile(fs.readFileSync(filename, 'utf8'), filename)
      checkDb = isolated.exports
      checkDb.open(temp)
      if (checkDb.get().pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Migration check failed')
    } finally {
      checkDb?.close()
      fs.rmSync(temp, { recursive: true, force: true })
    }
    // Archive the staged copy before installation, including if the app exits mid-restore.
    const stagedDb = new Database(staged)
    try { if (stagedDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wa_broadcast'").get()) stagedDb.prepare("UPDATE wa_broadcast SET status='ARCHIVED'").run() } finally { stagedDb.close() }
    await snapshot(db.get(), safety)
    mark('prepared')
    db.close(); closed = true
    await rename(livePath, aside); moved = true
    mark('moved-aside')
    // A closed SQLite connection normally checkpoints and removes these files.
    // Preserve any remaining sidecars along with the original, never replay them on the replacement.
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(livePath + suffix)) await rename(livePath + suffix, aside + suffix)
    }
    mark('sidecars-moved')
    if (afterMoveAside) afterMoveAside()
    await rename(staged, livePath); installed = true
    inspect(livePath)
    db.open(path.dirname(dataDir), { skipRestoreRecovery: true })
    db.get().prepare("UPDATE wa_broadcast SET status='ARCHIVED'").run()
    fs.writeFileSync(path.join(dataDir, 'restore-recovery-notice.txt'), 'Re-check WhatsApp offer permissions — the backup may not include recent opt-outs.')
    mark('install-complete')
    closed = false
    try { fs.unlinkSync(journal) } catch (e) { console.error('[restore] Could not remove recovery journal:', e.message) }
    for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(aside + suffix) } catch {} }
    return { safety, livePath }
  } catch (error) {
    if (closed) {
      try {
        db.close()
        if (installed) {
          for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(livePath + suffix) } catch (e) { if (e.code !== 'ENOENT') throw e } }
        }
        if (moved) {
          await rename(aside, livePath)
          for (const suffix of ['-wal', '-shm']) {
            if (fs.existsSync(aside + suffix)) await rename(aside + suffix, livePath + suffix)
          }
        }
        try { fs.unlinkSync(journal) } catch (e) { if (e.code !== 'ENOENT') throw e }
        db.open(path.dirname(dataDir)); closed = false
      } catch (rollbackError) {
        throw new Error(`Could not reopen the original books. Safety copy: ${safety}`)
      }
    }
    if (!closed) { try { fs.unlinkSync(journal) } catch {} }
    throw new Error('Could not restore the backup. Your original books are safe.')
  } finally {
    try { fs.unlinkSync(staged) } catch {}
  }
}

/*
 * Clearing the entries — for a shop that practised on the software, or made a
 * mess of its first days, and wants to start its real books clean.
 *
 * Every table is on exactly one of these two lists; the test suite fails if a
 * new table is added to neither, so nobody has to remember to come back here.
 *
 *   KEEP   the shop's setup: company and settings, logins, item masters,
 *          accounts, rates, scheme definitions and bill-number series.
 *   CLEAR  everything that happened: bills, purchases, returns, tags and stock,
 *          orders, karagir and refinery work, schemes joined, vouchers, both
 *          ledgers — and the customers and suppliers themselves.
 *
 * Stock and khata balances are sums over these entries, so emptying them leaves
 * every balance at zero with nothing to recalculate. Tag numbers restart too:
 * the next one is worked out from the tags that exist.
 */
const KEEP_TABLES = [
  'company', 'settings', 'app_user', 'branch', 'grid_pref',
  'item_type', 'item_group', 'design', 'item', 'rate_master', 'metal_rate',
  'account', 'voucher_series', 'gss_scheme',
  'category', 'item_alias', 'catalogue_batch', 'migration_log', 'photo',
  // The staff list is setup, like logins; their attendance and pay are not.
  'staff_employee',
  // The audit trail outlives a clear: it is the record that the clear happened.
  'audit_event',
]
const CLEAR_TABLES = [
  'wa_broadcast_recipient', 'wa_broadcast',
  'sale', 'sale_item', 'sale_urd', 'sale_payment', 'sale_metal',
  'sale_return', 'sale_return_item',
  'purchase', 'purchase_item', 'purchase_item_allocation', 'purchase_return', 'purchase_return_item',
  'urd_bill', 'refinery', 'refinery_item', 'stock_settlement',
  'tag_stock', 'loose_stock', 'item_stock', 'stock_transfer', 'stock_transfer_item',
  'order_booking', 'order_item', 'order_urd', 'preorder_followup', 'karagir_issue', 'karagir_receive',
  'gss_account', 'gss_receipt',
  'voucher', 'ledger_entry', 'metal_entry',
  'party', 'party_metal_opening',
  // ERP R2/R3. Holds, reservations, memos and hallmark lines point at tag_stock,
  // so they have to go with it or the deferred foreign keys fail the commit.
  'approval_request', 'stock_hold', 'custody_event', 'parked_bill',
  'stock_count_session', 'stock_count_expected', 'stock_count_scan', 'stock_count_resolution',
  'closing_session', 'closing_count', 'payment_settlement', 'settlement_match',
  'repair_job', 'repair_event', 'repair_attachment',
  'reservation', 'memo_doc', 'seller_issue_item', 'seller_issue', 'hallmark_batch', 'hallmark_item', 'hallmark_event',
  // Loans point at party and voucher, and payroll at voucher, so they go with them.
  'gold_loan', 'gold_loan_payment', 'staff_attendance', 'staff_payroll',
  'followup_done',
]

/**
 * Empty every CLEAR table and restart the bill numbers, after copying the whole
 * database aside. One transaction: it all happens or none of it does.
 */
async function clearEntriesUnlocked({ dataDir, db, stamp }) {
  const live = db.get()
  const at = stamp || new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safety = path.join(dataDir, `before-clear-${at}.db`)
  await snapshot(live, safety)

  const present = new Set(
    live.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name)
  )
  const tables = CLEAR_TABLES.filter((t) => present.has(t))
  const removed = {}
  live.transaction(() => {
    // Checked once at commit, not row by row, so the order tables are emptied
    // in does not matter — only that nothing kept still points at them.
    live.pragma('defer_foreign_keys = ON')
    if (present.has('photo')) removed.photo = live.prepare("DELETE FROM photo WHERE owner_type != 'item'").run().changes
    for (const t of tables) removed[t] = live.prepare(`DELETE FROM ${t}`).run().changes
    live.prepare(`UPDATE voucher_series SET next_no = 1`).run()
    if (present.has('sqlite_sequence')) {
      const del = live.prepare(`DELETE FROM sqlite_sequence WHERE name = ?`)
      for (const t of tables) del.run(t)
    }
  })()
  fs.rmSync(path.join(path.dirname(dataDir), 'broadcasts'), { recursive: true, force: true })
  return { safety, removed }
}

const restore = options => exclusive(async () => {
  const result = await restoreUnlocked(options)
  options.onSuccess?.()
  return result
}, true)
const clearEntries = options => exclusive(async () => {
  const result = await clearEntriesUnlocked(options)
  options.onSuccess?.()
  return result
}, true)
module.exports = { exclusive, maintenanceActive, holdUntilRestart, inspect, snapshot, restore, summarise, clearEntries, REQUIRED_TABLES, KEEP_TABLES, CLEAR_TABLES }
