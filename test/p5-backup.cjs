const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const Database = require('better-sqlite3')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-backup-'))
app.setPath('userData', tmp)
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs'), backup = require('../electron/backup.cjs')
  const { createBackupScheduler } = require('../electron/backup-scheduler.cjs')
  db.open(tmp)
  let pass = 0
  const check = (name, condition) => { if (!condition) throw new Error(name); pass++; console.log('PASS', name) }
  try {
    const file = path.join(tmp, 'snapshot.db'), live = path.join(tmp, 'data', 'parivar.db')
    const journal = path.join(path.dirname(live), 'restore-journal.json')
    const asideCrash = path.join(path.dirname(live), '.crash-aside.db')
    const stageCrash = path.join(path.dirname(live), '.crash-stage.tmp')
    db.get().prepare("INSERT INTO party (name, party_type) VALUES ('Crash original', 'CUSTOMER')").run()
    db.close()
    fs.writeFileSync(journal, JSON.stringify({ aside: asideCrash, staged: stageCrash, safety: asideCrash, step: 'prepared' }))
    fs.renameSync(live, asideCrash)
    db.open(tmp)
    check('startup recovers after move aside', db.get().prepare("SELECT COUNT(*) n FROM party WHERE name='Crash original'").get().n === 1 && !fs.existsSync(journal))
    db.get().prepare("DELETE FROM party WHERE name='Crash original'").run()
    db.close()
    fs.copyFileSync(live, asideCrash)
    const installed = new Database(live)
    installed.prepare("INSERT INTO party (name, party_type) VALUES ('Installed', 'CUSTOMER')").run()
    installed.close()
    fs.writeFileSync(journal, JSON.stringify({ aside: asideCrash, staged: stageCrash, safety: asideCrash, step: 'install-complete' }))
    db.open(tmp)
    check('startup keeps verified installed database', db.get().prepare("SELECT COUNT(*) n FROM party WHERE name='Installed'").get().n === 1 && !fs.existsSync(journal) && !fs.existsSync(asideCrash))
    db.get().prepare("DELETE FROM party WHERE name='Installed'").run()
    db.get().prepare("INSERT INTO party (name, party_type) VALUES ('Original', 'CUSTOMER')").run()
    const writer = new Database(live)
    writer.exec('BEGIN IMMEDIATE')
    writer.prepare("INSERT INTO party (name, party_type) VALUES ('Uncommitted', 'CUSTOMER')").run()
    await backup.snapshot(db.get(), file)
    const probe = new Database(file, { readonly: true })
    check('online snapshot integrity with active writer', probe.pragma('integrity_check', { simple: true }) === 'ok')
    check('snapshot excludes uncommitted data', probe.prepare('SELECT COUNT(*) n FROM party').get().n === 1)
    probe.close(); writer.exec('ROLLBACK'); writer.close()
    db.get().prepare("INSERT INTO party (name, party_type) VALUES ('Later', 'CUSTOMER')").run()
    try { await backup.restore({ filePath: file, dataDir: path.dirname(live), db, afterCopy: () => { throw new Error('interrupted') } }); throw new Error('interruption accepted') } catch (e) { if (e.message === 'interruption accepted') throw e }
    check('interrupted restore preserves original data', db.get().prepare('SELECT COUNT(*) n FROM party').get().n === 2)
    const source = path.join(tmp, 'wal-source.db')
    fs.copyFileSync(file, source)
    const wal = new Database(source)
    wal.pragma('journal_mode = WAL')
    wal.pragma('wal_autocheckpoint = 0')
    wal.prepare("INSERT INTO party (name, party_type) VALUES ('In WAL', 'CUSTOMER')").run()
    await backup.restore({ filePath: source, dataDir: path.dirname(live), db })
    check('restore includes committed source WAL', db.get().prepare("SELECT COUNT(*) n FROM party WHERE name='In WAL'").get().n === 1)
    wal.close()
    const originalRename = fs.renameSync
    fs.renameSync = (from, to) => { if (from.includes('.restore-') && to === live) { const e = new Error('locked'); e.code = 'EPERM'; throw e } return originalRename(from, to) }
    try { await backup.restore({ filePath: file, dataDir: path.dirname(live), db }) } catch {} finally { fs.renameSync = originalRename }
    check('failed replacement reopens unchanged original', db.get().prepare("SELECT COUNT(*) n FROM party WHERE name='In WAL'").get().n === 1)
    try { await backup.restore({ filePath: file, dataDir: path.dirname(live), db, afterMoveAside: () => { throw new Error('interrupted') } }) } catch {}
    check('interruption after move aside restores original', db.get().prepare("SELECT COUNT(*) n FROM party WHERE name='In WAL'").get().n === 1)
    const restored = await backup.restore({ filePath: file, dataDir: path.dirname(live), db })
    check('restore swaps and reopens', db.get().prepare('SELECT COUNT(*) n FROM party').get().n === 1)
    check('restore safety is verified', backup.inspect(restored.safety).counts.parties === 2)
    const group = db.get().prepare('SELECT id, item_type_id FROM item_group LIMIT 1').get()
    const item = db.get().prepare("INSERT INTO item (name, item_type_id, item_group_id) VALUES ('Allocation test', ?, ?)").run(group.item_type_id, group.id).lastInsertRowid
    const purchase = db.get().prepare("INSERT INTO purchase (invoice_no, invoice_date) VALUES ('TEST', '2026-01-01')").run().lastInsertRowid
    const line = db.get().prepare("INSERT INTO purchase_item (purchase_id, item_name, gross_wt) VALUES (?, 'Test', 5)").run(purchase).lastInsertRowid
    db.get().prepare('INSERT INTO purchase_item_allocation (purchase_item_id, item_id, gross_wt) VALUES (?, ?, 5)').run(line, item)
    const cleared = await backup.clearEntries({ dataDir: path.dirname(live), db })
    check('populated allocation cleared', db.get().prepare('SELECT COUNT(*) n FROM purchase_item_allocation').get().n === 0)
    check('clear preserves foreign keys', db.get().pragma('foreign_key_check').length === 0)
    await backup.restore({ filePath: cleared.safety, dataDir: path.dirname(live), db, stamp: 'undo-clear' })
    check('allocation and weight restored', db.get().prepare('SELECT gross_wt FROM purchase_item_allocation').get().gross_wt === 5)
    let date = new Date(2026, 0, 1, 0, 30), calls = 0
    const drive = { status: () => ({ connected: true, autoDaily: true }), maybeAutoBackup: async () => { calls++; throw new Error('offline') } }
    const scheduler = createBackupScheduler({ userData: tmp, db, gdrive: drive, clock: () => date, logger: { error() {} } })
    await scheduler.run(); const first = scheduler.status().localAt
    date = new Date(2026, 0, 1, 12); await scheduler.run()
    check('local snapshot once per local day', scheduler.status().localAt === first && fs.readdirSync(path.join(tmp, 'backups')).filter(n => n.endsWith('.db')).length === 1)
    for (let i = 2; i <= 16; i++) { date = new Date(2026, 0, i, 0, 30); await scheduler.run() }
    const names = fs.readdirSync(path.join(tmp, 'backups')).filter(n => n.endsWith('.db')).sort()
    check('retains last 14 local days', names.length === 14 && names[0] === 'auto-2026-01-03.db' && names[13] === 'auto-2026-01-16.db')
    check('Drive failure is reported without throwing', calls === 17 && scheduler.status().driveError === 'offline')
    date = new Date(2025, 0, 1); await scheduler.run()
    check('clock correction retains reported snapshot', fs.existsSync(scheduler.status().localPath))
    const a = scheduler.run(), b = scheduler.run()
    check('overlapping runs coalesce', a === b)
    await a
    let release
    const gate = new Promise(resolve => { release = resolve })
    const blocker = backup.exclusive(() => gate)
    const pendingRestore = backup.restore({ filePath: file, dataDir: path.dirname(live), db })
    const nextDay = new Date(2026, 1, 1)
    const queuedScheduler = createBackupScheduler({ userData: tmp, db, gdrive: { status: () => ({ connected: false }) }, clock: () => nextDay })
    const scheduled = queuedScheduler.run()
    check('maintenance blocks writes while waiting for earlier backup', backup.maintenanceActive())
    check('scheduler waits behind restore', !fs.existsSync(path.join(tmp, 'backups', 'auto-2026-02-01.db')))
    release(); await blocker; await pendingRestore; await scheduled
    const queuedFile = path.join(tmp, 'backups', 'auto-2026-02-01.db')
    check('scheduler snapshots restored generation', backup.inspect(queuedFile).counts.parties === 1)
    const { ipcMain } = require('electron')
    const { auth, session, bootstrap } = require('../electron/auth.cjs')
    const { _tokens } = require('../electron/mobile.cjs')
    bootstrap()
    const oldReady = app.whenReady, oldHandle = ipcMain.handle
    app.whenReady = () => new Promise(() => {})
    const handlers = new Map()
    ipcMain.handle = (channel, fn) => handlers.set(channel, fn)
    require('../electron/main.cjs').registerIpc()
    ipcMain.handle = oldHandle; app.whenReady = oldReady
    let unlock
    const blocked = backup.exclusive(() => new Promise(resolve => { unlock = resolve }))
    const waiting = backup.restore({ filePath: file, dataDir: path.dirname(live), db })
    await Promise.resolve()
    let error = ''
    try { await handlers.get('party:save')({}, {}) } catch (e) { error = e.message }
    check('IPC writes refused during restore', error === 'Restore in progress — try again in a minute')
    unlock(); await blocked; await waiting
    session.set({ username: 'admin', role: 'owner' })
    _tokens.set('test', { user: { id: 1 }, expires: Date.now() + 10000 })
    // Exercise the real IPC success callback without scheduling an app restart.
    const oldSetTimeout = global.setTimeout
    global.setTimeout = (fn, ms, ...args) => ms === 600 ? 0 : oldSetTimeout(fn, ms, ...args)
    // The handler uses the app profile's data directory; point it at this fixture.
    app.setPath('userData', tmp)
    const result = await handlers.get('backup:restore')({}, { filePath: file })
    global.setTimeout = oldSetTimeout
    check('restore clears desktop and mobile sessions', result.ok && !session.get() && _tokens.size === 0)
    console.log(`${pass} passed, 0 failed`); db.close(); process.exit(0)
  } catch (e) { console.error('FAIL', e.stack); db.close(); process.exit(1) }
})
