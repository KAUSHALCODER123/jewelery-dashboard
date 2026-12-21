const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')

const db = require('./db.cjs')
const api = require('./api.cjs')
const backups = require('./backup.cjs')
const { createAnswers } = require('./answers.cjs')
const { auth, session, bootstrap } = require('./auth.cjs')
const { dashboard } = require('./dashboard.cjs')
const { gdrive, init: initDrive } = require('./gdrive.cjs')
const { mobile, init: initMobile, stop: stopMobile, _tokens: mobileTokens } = require('./mobile.cjs')
const clipFile = require('./clipFile.cjs')
const { digits, phoneE164 } = require('./phone.cjs')
const { waBroadcast } = require('./wa-broadcast.cjs')
const photo = require('./photos.cjs')
const { followups } = require('./followups.cjs')
const { createPreorders } = require('./preorders.cjs')
const preorders = createPreorders(api)
const { createBackupScheduler } = require('./backup-scheduler.cjs')
const { buildTallyExport, buildGstr1, tallyConfig, tallyConnection, validateTallyMap } = require('./tax-export.cjs')
const { openCompanies, sendToTally } = require('./tally-send.cjs')
let backupScheduler

const isDev = process.env.NODE_ENV === 'development'
const rendererFile = path.join(__dirname, '..', 'dist', 'index.html')
let win = null
const rawPrint = require('./raw-print.cjs').createRawPrint({
  api,
  getPrinters: () => win?.webContents.getPrintersAsync() ?? [],
})

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#FBFBFB',
    title: 'Parivar Jewellery ERP',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  win.once('ready-to-show', () => win.show())
  win.setMenuBarVisibility(false)

  if (isDev) {
    win.loadURL('http://localhost:5173')
  } else {
    win.loadFile(rendererFile)
  }

  // External links open in the real browser, never inside the app shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
}

/* ── Bills shared over WhatsApp ───────────────────────────────────────────
   Module scope, not inside registerIpc: whenReady() sweeps this folder on every
   start, which is before any window exists. Declared down inside registerIpc
   instead, the call was a ReferenceError and the app never opened a window. */

/**
 * A real folder and not the temp directory, because the PDF has to still be on
 * disk a minute later when the shopkeeper reaches the paperclip in WhatsApp.
 */
const shareDir = () => path.join(app.getPath('userData'), 'bills')

/** Only the name is used, so a bill can never be written outside this folder. */
function sharePath(fileName) {
  const safe = path.basename(String(fileName || 'bill.pdf')).replace(/[^\w.\- ]+/g, '_')
  return path.join(shareDir(), /\.pdf$/i.test(safe) ? safe : `${safe}.pdf`)
}

/**
 * These shared PDFs are written and then handed to WhatsApp; the app never reads
 * them back. The folder is trimmed on start so it cannot grow forever. Only files
 * this app wrote are ever considered — a bill the shopkeeper saved to their own
 * disk through the PDF button is somewhere else entirely.
 */
function sweepSharedBills() {
  let names = []
  try { names = fs.readdirSync(shareDir()) } catch { return }
  const rows = []
  for (const name of names) {
    if (!/\.pdf$/i.test(name)) continue
    try {
      rows.push({ p: path.join(shareDir(), name), t: fs.statSync(path.join(shareDir(), name)).mtimeMs })
    } catch { /* a file that vanished, or one being written right now */ }
  }
  const monthAgo = Date.now() - 30 * 864e5
  const stale = rows.filter((r) => r.t < monthAgo).map((r) => r.p)
  const recent = rows.filter((r) => r.t >= monthAgo).sort((a, b) => b.t - a.t)
  for (const r of recent.slice(300)) stale.push(r.p)
  for (const p of stale) { try { fs.unlinkSync(p) } catch { /* leave it to Windows */ } }
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()
// Clicking the shortcut again brings the open window forward instead of
// silently doing nothing.
app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
})
app.whenReady().then(() => {
  if (!singleInstance) return
  db.open(app.getPath('userData'))
  waBroadcast.recover()
  bootstrap()          // creates the default owner on a fresh database
  initDrive(app.getPath('userData'))
  backupScheduler = createBackupScheduler({ userData: app.getPath('userData'), db, gdrive })
  backupScheduler.start()
  initMobile()         // read-only phone view, only if the owner switched it on
  registerIpc()
  require('./scale.cjs').init({ isDev, appUrl: pathToFileURL(rendererFile).href, getAppContents: () => win?.webContents })
  sweepSharedBills()   // keeps the folder of bills shared over WhatsApp in check
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => { backupScheduler?.stop(); stopMobile(); clipFile.stop() })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

/**
 * Which permission each channel needs. Anything not listed needs only a signed-in
 * user ("daily"). These checks live here, in the main process, because anything
 * enforced only in the renderer can be bypassed from developer tools.
 */
const CHANNEL_PERMISSION = {
  'photo:add': 'daily', 'photo:list': 'daily', 'photo:firstThumbs': 'daily', 'photo:get': 'daily', 'photo:remove': 'edit_saved',
  'rawPrint:printers': 'manage_settings',
  'rawPrint:testTag': 'manage_settings',
  'rawPrint:tags': 'daily',
  'voucher:forPrint': 'daily',
  'settings:savePrint': 'manage_settings',
  ...Object.fromEntries(['settings','saveSettings','test'].map(name => [`waBroadcast:${name}`, 'manage_settings'])),
  ...Object.fromEntries(['ready','preview','setConsent','start','status','retryFailed','resendUnknown','resume','list','pickImage'].map(name => [`waBroadcast:${name}`, 'irreversible_stock'])),
  'dashboard:summary': 'daily',
  'dashboard:attention': 'daily',
  'dashboard:leakage': 'view_financials',
  'dashboard:ageing': 'view_financials',
  'metalRate:today': 'daily',
  'metalRate:history': 'daily',
  'metalRate:save': 'edit_saved',
  'rateMaster:save': 'edit_saved',
  'tagStock:updateRows': 'edit_saved',
  // Putting a chip on a piece is part of tagging it; taking one off or swapping
  // it changes what a stock count will find (the swap is checked in guard()).
  'tagStock:linkRfid': 'daily',
  'tagStock:unlinkRfid': 'edit_saved',
  'audit:list': 'view_financials',
  'audit:facets': 'view_financials',
  'followups:list': 'daily',
  'followups:summary': 'daily',
  'followups:markDone': 'daily',
  'followups:templates': 'manage_settings',
  'followups:buildMessage': 'daily',
  'approvals:list': 'view_financials',
  'purchase:forPrint': 'view_financials',
  'purchase:save': 'view_financials',
  'purchaseReturn:list': 'view_financials',
  'purchaseReturn:page': 'view_financials',
  'purchaseReturn:read': 'view_financials',
  'purchaseReturn:quote': 'view_financials',
  'purchaseReturn:save': 'view_financials',
  'purchaseReturn:reconcile': 'manage_settings',
  'purchaseReturn:reconcilePlan': 'manage_settings',
  'reports:oldGold': 'view_financials',
  'reports:outstandingList': 'view_financials',
  'reports:outstanding': 'view_financials',
  'reports:gstRegister': 'view_financials',
  'reports:gstReturn': 'view_financials',
  'taxExport:tallyConfig': 'view_financials',
  'taxExport:tally': 'view_financials',
  'taxExport:tallyCompanies': 'view_financials',
  'taxExport:tallySend': 'view_financials',
  'taxExport:gstr1Preview': 'view_financials',
  'taxExport:gstr1': 'view_financials',
  'reports:gstSummary': 'view_financials',
  'reports:hsnSummary': 'view_financials',
  'reports:tcsTds': 'view_financials',
  'reports:dashboard': 'view_financials',
  'reports:dashboardV2': 'view_financials',
  'reports:mis': 'view_financials',
  'reports:ledger': 'view_financials',
  'reports:metalLedger': 'view_financials',
  'reports:accountCumStock': 'view_financials',
  'reports:cashBook': 'view_financials',
  'reports:journal': 'view_financials',
  'reports:trialBalance': 'view_financials',
  'reports:profitAndLoss': 'view_financials',
  'reports:balanceSheet': 'view_financials',
  'reports:reconcile': 'view_financials',

  // Owner only — destroying a document cannot be undone.
  'sale:remove': 'permanent_delete',
  'urd:remove': 'permanent_delete',
  'purchase:remove': 'permanent_delete',
  'refinery:remove': 'permanent_delete',
  'order:remove': 'permanent_delete',
  'voucher:remove': 'permanent_delete',
  'party:remove': 'permanent_delete',
  'item:remove': 'permanent_delete',
  // Clearing an opening weight or a count correction rewrites the shop's stock
  // figure without a document behind it, so it is as final as the delete above.
  'looseItem:clearMovement': 'permanent_delete',
  'itemGroup:remove': 'permanent_delete',
  'itemType:remove': 'permanent_delete',
  'design:remove': 'permanent_delete',
  'gss:removeAccount': 'permanent_delete',
  'gss:removeScheme': 'permanent_delete',
  // Deleting these is as final as deleting a bill: each one carries money on a
  // khata, cash in the drawer or metal on the books, and a staff login could
  // otherwise delete a return, a karigar slip or a scheme instalment it had no
  // right to and leave no trace.
  'saleReturn:remove': 'permanent_delete',
  'purchaseReturn:remove': 'permanent_delete',
  'karagir:removeIssue': 'permanent_delete',
  'karagir:removeReceive': 'permanent_delete',
  'stockSettlement:remove': 'permanent_delete',
  'stockTransfer:remove': 'permanent_delete',
  'branch:remove': 'permanent_delete',
  'rateMaster:remove': 'permanent_delete',
  'gss:unreceive': 'permanent_delete',
  // A loan creation pays out shop money; releasing collateral is a custody
  // hand-off. Both require a manager even though ordinary collections do not.
  'goldLoans:create': 'irreversible_stock',
  'goldLoans:close': 'irreversible_stock',
  'staff:save': 'manage_settings',
  'staff:savePayroll': 'irreversible_stock',
  'staff:payPayroll': 'irreversible_stock',

  // Manager and above — these move metal irreversibly.
  'tagStock:remove': 'irreversible_stock',
  'refinery:save': 'irreversible_stock',

  // Owner only — shop-wide configuration and taking the whole database out.
  'company:save': 'manage_settings',
  'series:save': 'manage_settings',
  'account:save': 'manage_settings',
  'backup:create': 'restore_backup',
  'backup:inspect': 'restore_backup',
  'backup:restore': 'restore_backup',

  // Printing a document is a read of the saved record, so it needs only a
  // signed-in user — the counter prints a bill, it does not change one. Both
  // print channels are named here so a later edit cannot quietly raise or lower
  // what they need.
  'sale:forPrint': 'daily',
  'urd:forPrint': 'daily',

  // Google Drive moves the entire database off this machine — owner only.
  'gdrive:status': 'restore_backup',
  'gdrive:saveCredentials': 'restore_backup',
  'gdrive:connect': 'restore_backup',
  'gdrive:disconnect': 'restore_backup',
  'gdrive:setAutoDaily': 'restore_backup',
  'gdrive:backupNow': 'restore_backup',
  'gdrive:listBackups': 'restore_backup',
  'gdrive:openFolder': 'restore_backup',

  // Mobile view opens the books to the shop's Wi-Fi — owner only.
  'mobile:status': 'manage_settings',
  'mobile:qr': 'manage_settings',
  'mobile:setEnabled': 'manage_settings',
  'mobile:setPort': 'manage_settings',

  // ERP plan T05–T12: explicit registration for every sensitive new channel.
  // Unknown strings fall through to owner-only in auth.can().
  'approvals:decide': 'approve_request',
  'holds:place': 'irreversible_stock',
  'holds:release': 'irreversible_stock',
  'reservations:create': 'irreversible_stock',
  'memos:issue': 'irreversible_stock',
  'hallmark:dispatch': 'irreversible_stock',
  'closing:approve': 'approve_close',
  'closing:reopen': 'approve_close',
  'closing:match': 'approve_close',
  'catalogue:saveCategory': 'manage_settings',
  'catalogue:commitCsv': 'manage_settings',
  'catalogue:mergeItems': 'manage_settings',
  'catalogue:saveAlias': 'manage_settings',
  'approvals:request': 'daily',
  'holds:sweep': 'irreversible_stock',
  'reservations:set': 'irreversible_stock',
  'memos:close': 'irreversible_stock',
  'sellerGoods:issue': 'irreversible_stock',
  'sellerGoods:returnItems': 'irreversible_stock',
  'catalogue:removeAlias': 'manage_settings',
}

/**
 * Who did it comes from the signed-in session, never from the page: a renderer
 * that sent actor: 'user' left an audit trail that named nobody, and let
 * anyone approve their own request by typing a different name.
 */
const READ_ONLY_IDENTITY_SKIP = new Set(['audit:list', 'followups:list', 'followups:summary'])
function stampIdentity(channel, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || PUBLIC_CHANNELS.has(channel) || READ_ONLY_IDENTITY_SKIP.has(channel)) return payload
  const who = session.get()?.username || ''
  const out = { ...payload, actor: who }
  if (channel === 'approvals:request') out.requester = who
  if (channel === 'approvals:decide') out.reviewer = who
  return out
}

/** Channels usable before signing in. */
const PUBLIC_CHANNELS = new Set(['auth:login', 'auth:status', 'auth:logout', 'auth:permissions', 'app:edition'])

/**
 * Settings a signed-in user may change for themselves. Every other key is shop
 * configuration — including the UPI destination, bill language and tag printer —
 * and was writable by any staff login through settings:set, which also let
 * them switch on the owner-only phone view by writing its key directly.
 */
const PERSONAL_SETTINGS = new Set(['theme', 'scale_port'])

function prepareGstr1(period) {
  const { json, problems } = buildGstr1(db.get(), api.reports, period)
  const contents = JSON.stringify(json, null, 2)
  const review = createHash('sha256').update(contents).update(JSON.stringify(problems)).digest('hex')
  return { json, contents, problems, review }
}

async function chooseExportFile(title, defaultPath, extension) {
  const options = { title, defaultPath, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] }
  const { canceled, filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
  return canceled ? undefined : filePath
}

async function saveExportFiles(files) {
  // Stage all files beside their destinations before replacing either output.
  const staged = []
  let saved = 0
  try {
    for (const { destination, contents } of files) {
      const dir = await fs.promises.mkdtemp(path.join(path.dirname(destination), '.parivar-export-'))
      const source = path.join(dir, 'export')
      staged.push({ source, destination, dir })
      await fs.promises.writeFile(source, contents, 'utf8')
    }
    for (const { source, destination } of staged) {
      await fs.promises.rename(source, destination)
      saved++
    }
  } catch (error) {
    if (saved) throw new Error(`Saved ${path.basename(staged[0].destination)}. Could not save the second file. Try the export again. ${error.message}`)
    throw error
  } finally {
    await Promise.allSettled(staged.map(async ({ source, dir }) => {
      await fs.promises.rm(source, { force: true })
      await fs.promises.rmdir(dir)
    }))
  }
}

function prepareTally(options) {
  const prepared = buildTallyExport(db.get(), options)
  if (!prepared.documents.length && !prepared.openings.length) throw new Error('There is nothing to send to Tally for these dates.')
  return prepared
}

let tallySending = false
const taxExport = {
  tallyConfig: () => ({ ...tallyConfig(db.get()), connection: tallyConnection(db.get()) }),
  tallyCompanies: ({ connection } = {}) => openCompanies(tallyConnection(db.get(), connection)),
  tallySend: async (options) => {
    if (tallySending) throw new Error('Already sending to Tally. Wait for it to finish.')
    tallySending = true
    try {
      return await sendToTally(tallyConnection(db.get(), options.connection), prepareTally(options))
    } finally {
      tallySending = false
    }
  },
  tally: async (options) => {
    const { masters, vouchers, documents } = prepareTally(options)
    const mastersPath = await chooseExportFile('Save Tally ledgers', `tally-masters-${options.from}_${options.to}.xml`, 'xml')
    if (!mastersPath) return { saved: false }
    const vouchersPath = await chooseExportFile('Save Tally vouchers',
      path.join(path.dirname(mastersPath), `tally-vouchers-${options.from}_${options.to}.xml`), 'xml')
    if (!vouchersPath) return { saved: false }
    const normalized = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file)
    if (normalized(mastersPath) === normalized(vouchersPath)) throw new Error('Choose different files for ledgers and vouchers.')
    await saveExportFiles([{ destination: mastersPath, contents: masters }, { destination: vouchersPath, contents: vouchers }])
    return { saved: true, count: documents.length }
  },
  gstr1Preview: (period) => {
    const { problems, review } = prepareGstr1(period)
    return { problems, review }
  },
  gstr1: async (period) => {
    const { json, contents, problems, review } = prepareGstr1(period)
    if (review !== period.review) throw new Error('The GST report changed. Review the filing month again before saving.')
    if (problems.some(problem => problem.blocking)) throw new Error('Fix the items marked Fix before saving.')
    const destination = await chooseExportFile('Save GSTR-1 JSON', `GSTR1_${json.gstin}_${json.fp}.json`, 'json')
    if (!destination) return { saved: false }
    await saveExportFiles([{ destination, contents }])
    return { saved: true }
  },
}

function guard(channel, payload) {
  if (!['auth:status', 'auth:login', 'auth:logout', 'auth:changePassword', 'app:edition'].includes(channel) && auth.status().defaultPassword) {
    throw new Error('Please sign in as admin and change the default password before continuing')
  }
  if (PUBLIC_CHANNELS.has(channel)) return
  if ((channel === 'party:balance' || channel === 'customer:summary') && (payload?.id || payload?.party_id) && require('./db.cjs').get().prepare("SELECT party_type FROM party WHERE id=?").get(payload.id || payload.party_id)?.party_type === 'SUPPLIER') { session.require('view_financials'); return }
  if (channel === 'reports:register' && payload?.book && payload.book !== 'SALES') { session.require('view_financials'); return }
  if (channel.startsWith('gdrive:')) { session.require('restore_backup'); return }
  if (channel === 'tagStock:saveBatch' && payload?.rows?.some(r => r.id)) { session.require('edit_saved'); return }
  if (channel === 'tagStock:linkRfid' && payload?.replace) { session.require('edit_saved'); return }
  if (channel === 'branch:save' && payload?.id) { session.require('edit_saved'); return }
  if (channel === 'stockSettlement:save' && payload?.id) { session.require('edit_saved'); return }
  if (['sale:save', 'purchase:save', 'urd:save', 'saleReturn:save', 'purchaseReturn:save'].includes(channel) && payload?.head?.id || channel === 'voucher:save' && payload?.id) {
    session.require('edit_saved'); return
  }
  if (channel === 'settings:set' && String(payload?.key || '').startsWith('wa_')) throw new Error('WhatsApp settings are reserved')
  if (channel === 'settings:set' && !PERSONAL_SETTINGS.has(payload?.key)) {
    session.require('manage_settings')
    if (payload.key === 'tally_ledger_map') {
      const mapping = JSON.parse(payload.value)
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
          Object.values(mapping).some(value => typeof value !== 'string')) {
        throw new Error('Enter valid Tally ledger names.')
      }
      validateTallyMap(tallyConfig(db.get(), mapping).ledgerMap)
    }
    if (payload.key === 'tally_connection') tallyConnection(db.get(), JSON.parse(payload.value))
    return
  }
  session.require(CHANNEL_PERMISSION[channel] ?? 'daily')
}

/**
 * Expose every api.<group>.<method> as an IPC channel named "group:method".
 * Errors are returned as { ok:false, error } rather than thrown across the bridge.
 */
function registerIpc() {
  const answers = createAnswers({ db })
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, payload, as) => {
    const maintenanceReads = new Set(['auth:status', 'auth:permissions', 'backup:status', 'gdrive:status', 'mobile:status'])
    if (backups.maintenanceActive() && !maintenanceReads.has(channel)) throw new Error('Restore in progress — try again in a minute')
    if (!['auth:status', 'auth:login', 'auth:logout', 'auth:changePassword', 'app:edition'].includes(channel) && auth.status().defaultPassword) {
      throw new Error('Please sign in as admin and change the default password before continuing')
    }
    return fn(event, payload, as)
  })
  for (const [group, methods] of Object.entries({ ...api, auth, gdrive, mobile, dashboard, waBroadcast, photo, followups, preorders, taxExport, rawPrint })) {
    for (const [name, fn] of Object.entries(methods)) {
      const answer = async (payload) => {
        try {
          guard(`${group}:${name}`, payload)
          // Some groups (Google Drive) are async; await covers both cases.
          const channel = `${group}:${name}`
          const stamped = stampIdentity(channel, payload ?? {})
          if (channel === 'party:save' && !['owner','manager'].includes(session.get()?.role)) delete stamped.whatsapp_offers
          let data
          const editIds = { 'sale:save': payload?.head?.id, 'purchase:save': payload?.head?.id,
            'urd:save': payload?.head?.id, 'saleReturn:save': payload?.head?.id,
            'purchaseReturn:save': payload?.head?.id, 'voucher:save': payload?.id,
            'stockSettlement:save': payload?.id }
          const isRate = channel === 'rateMaster:save' || channel === 'rateMaster:remove'
          const editId = editIds[channel]
          if (editId || isRate) {
            const database = db.get()
            data = database.transaction(() => {
              const entity = isRate ? 'rate_master' : group
              const snapshot = () => {
                if (isRate) return channel === 'rateMaster:remove'
                  ? database.prepare('SELECT * FROM rate_master WHERE id=?').get(payload.id)
                  : database.prepare('SELECT * FROM rate_master WHERE kind=? AND scope=? AND ref_id=?').get(payload.kind, payload.scope, payload.ref_id)
                if (channel === 'sale:save') {
                  const head = database.prepare('SELECT * FROM sale WHERE id=?').get(editId)
                  return { ...head, line_total: database.prepare('SELECT COALESCE(SUM(item_total),0) AS total FROM sale_item WHERE sale_id=?').get(editId).total, payment_total: database.prepare('SELECT COALESCE(SUM(amount),0) AS total FROM sale_payment WHERE sale_id=?').get(editId).total, lines: database.prepare('SELECT * FROM sale_item WHERE sale_id=? ORDER BY line_no').all(editId), payments: database.prepare('SELECT * FROM sale_payment WHERE sale_id=? ORDER BY line_no').all(editId) }
                }
                if (group === 'voucher') return database.prepare('SELECT * FROM voucher WHERE id=?').get(editId)
                return api[group].read({ id: editId })
              }
              const before = snapshot()
              const result = fn(stamped)
              const after = snapshot()
              require('./audit.cjs').recordStrict(database, { actor: session.get().username, operation: channel.endsWith(':remove') ? 'remove' : 'save', entity, entity_id: editId || (channel.endsWith(':remove') ? payload.id : result), before, after })
              return result
            })()
          } else data = await fn(stamped)
          if (channel === 'settings:all') delete data.wa_token
          if (!['owner','manager'].includes(session.get()?.role) && ['looseItem:ledger', 'looseStock:ledger'].includes(channel)) data = require('./movement-redaction.cjs')(data)
          if (!['owner','manager'].includes(session.get()?.role) && ['purchase:list', 'purchase:page', 'purchase:read'].includes(channel)) data = require('./purchase-redaction.cjs')(data)
          if (!['owner','manager'].includes(session.get()?.role) && channel === 'reports:dayBook') data = { range: data.range, sales: data.sales, sales_return: data.sales_return, stock: data.stock, metals: data.metals, urdMetals: data.urdMetals, looseItems: data.looseItems }
          if (!['owner','manager'].includes(session.get()?.role) && ['party:list', 'party:read'].includes(channel)) {
            const clean = p => p?.party_type === 'SUPPLIER' ? Object.fromEntries(Object.entries(p).filter(([k]) => !['balance', 'opening_balance', 'opening_dr_cr'].includes(k))) : p
            data = Array.isArray(data) ? data.map(clean) : clean(data)
          }
          if (!['owner','manager'].includes(session.get()?.role) && ['reports:stock', 'branch:stock', 'tagStock:page', 'tagStock:list', 'tagStock:findByTag', 'tagStock:exact', 'tagStock:searchPaged', 'inventory:stock', 'inventory:exactLookup'].includes(channel)) data = require('./stock-redaction.cjs')(data)
          return { ok: true, data }
        } catch (err) {
          console.error(`[ipc] ${group}:${name}`, err.message)
          return { ok: false, error: err.message || String(err) }
        }
      }
      // The window asks for text: copying a big answer across as objects took
      // longer than working it out.
      handle(`${group}:${name}`, async (_evt, payload, as) => {
        if (as !== 'text') return answer(payload)
        const channel = `${group}:${name}`
        try { guard(channel, payload) } catch { return JSON.stringify(await answer(payload)) }
        const place = answers.ask(session.get(), channel, payload)
        if (place.text) return place.text
        const reply = await answer(payload), text = JSON.stringify(reply)
        if (reply.ok) place.put(text)
        return text
      })
    }
  }

  // ── Printing ──────────────────────────────────────────────────────────
  handle('print:html', async (_evt, { html, silent = false }) => {
    session.require('daily')
    // Sized like the sheet itself. Chromium lays the print out from the document,
    // not the window, but a too-small hidden window has been seen to clip what
    // Windows drivers receive; an A4-shaped one removes that variable.
    const w = new BrowserWindow({
      show: false, width: 900, height: 1200,
      webPreferences: { sandbox: true, contextIsolation: true },
    })
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      // Print only once every embedded image has decoded and the fonts are in.
      // A fixed pause fired the print while the logo was still loading, and a
      // sheet laid out around a half-loaded header printed short.
      await w.webContents.executeJavaScript(`(async () => {
        try { await document.fonts.ready } catch {}
        await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
      })()`).catch(() => {})
      await new Promise((r) => setTimeout(r, 100))
      const opts = { silent, printBackground: true, margins: { marginType: 'none' } }
      // A sheet that declares A4 is sent as A4. Left to the driver, a printer
      // whose default paper is Letter (18 mm shorter) lays the page out for that
      // and the bottom of the bill never prints. Receipts and tags declare their
      // own size or none, and keep the printer's setting.
      if (/@page\s*\{[^}]*size:\s*A4/i.test(html)) opts.pageSize = 'A4'
      // A custom label roll names its page in millimetres. Handing the driver
      // that exact size is what lets any make of label printer feed one row per
      // label, rather than laying it out on whatever paper the driver defaults to.
      const labelPage = !opts.pageSize && /<meta name="label-page" content="([\d.]+) ([\d.]+)">/.exec(html)
      if (labelPage) {
        const [wMm, hMm] = [Number(labelPage[1]), Number(labelPage[2])]
        if (wMm >= 10 && wMm <= 300 && hMm >= 8 && hMm <= 400) {
          opts.pageSize = { width: Math.round(wMm * 1000), height: Math.round(hMm * 1000) }
        }
      }
      const ok = await new Promise((resolve) => {
        w.webContents.print(opts, (success, reason) => {
          if (!success && reason && reason !== 'cancelled') console.error('[print]', reason)
          resolve(success)
        })
      })
      return { ok }
    } finally {
      w.destroy()
    }
  })

  /**
   * A bill's HTML turned into a PDF, in memory.
   *
   * Every bill carries its shop logo as a data URL and lays out from web fonts,
   * so the capture waits for the images to decode and the fonts to settle. A
   * short fixed pause fired the save while the header was still half drawn, and
   * the sheet landed with a blank logo.
   */
  async function renderPdf(html) {
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      await w.webContents.executeJavaScript(`(async () => {
        try { await document.fonts.ready } catch {}
        await Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
      })()`).catch(() => {})
      await new Promise((r) => setTimeout(r, 120))
      const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' })
      if (!pdf || pdf.length < 1024) throw new Error('The bill PDF was empty')
      return pdf
    } finally {
      w.destroy()
    }
  }

  handle('print:pdf', async (_evt, { html, suggestedName = 'document.pdf' }) => {
    session.require('daily')
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: suggestedName,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (canceled || !filePath) return { ok: false, cancelled: true }

    const pdf = await renderPdf(html)
    fs.writeFileSync(filePath, pdf)
    shell.showItemInFolder(filePath)
    return { ok: true, filePath }
  })

  /**
   * The same PDF the PDF button saves, written into the shop's own bills folder
   * with no dialog, so it can go straight onto the clipboard for WhatsApp. It
   * only reads a bill and writes a file — no book is touched either way.
   */
  handle('print:pdfFile', async (_evt, { html, fileName }) => {
    session.require('daily')
    fs.mkdirSync(shareDir(), { recursive: true })
    const filePath = sharePath(fileName)
    const pdf = await renderPdf(html)
    fs.writeFileSync(filePath, pdf)
    if (!fs.statSync(filePath).size) return { ok: false, error: 'The bill PDF was empty' }
    return { ok: true, filePath }
  })

  /** Put a file this app wrote in front of the user, in Explorer. */
  handle('file:reveal', async (_evt, { filePath } = {}) => {
    session.require('daily')
    const target = path.resolve(String(filePath || ''))
    // Refuse anything outside the shared-bills folder: the renderer must not be
    // able to ask Explorer to open an arbitrary path on the machine.
    if (!target.startsWith(path.resolve(shareDir()) + path.sep)) {
      return { ok: false, error: 'That file is not one of the app’s own' }
    }
    if (!fs.existsSync(target)) return { ok: false, error: 'The file is no longer there' }
    shell.showItemInFolder(target)
    return { ok: true }
  })

  // ── Export / backup ───────────────────────────────────────────────────
  handle('file:saveText', async (_evt, { content, suggestedName, filters }) => {
    session.require('daily')
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: suggestedName,
      filters: filters || [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (canceled || !filePath) return { ok: false, cancelled: true }
    fs.writeFileSync(filePath, content, 'utf8')
    shell.showItemInFolder(filePath)
    return { ok: true, filePath }
  })

  handle('backup:status', async () => {
    session.require('restore_backup')
    const noticePath = path.join(app.getPath('userData'), 'data', 'restore-recovery-notice.txt')
    let recoveryNotice = ''
    try { recoveryNotice = fs.readFileSync(noticePath, 'utf8'); fs.unlinkSync(noticePath) } catch (e) { if (e.code !== 'ENOENT') throw e }
    return { ...backupScheduler.status(), recoveryNotice }
  })

  handle('backup:create', async () => {
    session.require('restore_backup')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `parivar-backup-${stamp}.db`,
      filters: [{ name: 'SQLite database', extensions: ['db'] }],
    })
    if (canceled || !filePath) return { ok: false, cancelled: true }
    await backups.exclusive(() => backups.snapshot(db.get(), filePath))
    backupScheduler?.markManualBackup?.(filePath)
    shell.showItemInFolder(filePath)
    return { ok: true, filePath }
  })

  /** What is in the file the owner picked, and what is in the live shop today. */
  handle('backup:inspect', async () => {
    session.require('restore_backup')
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose a backup to restore',
      properties: ['openFile'],
      filters: [{ name: 'SQLite database', extensions: ['db'] }],
    })
    if (canceled || !filePaths?.length) return { ok: false, cancelled: true }
    return {
      ok: true,
      backup: backups.inspect(filePaths[0]),
      current: backups.summarise(db.get()),
    }
  })

  /**
   * Replace the live database with a backup, then restart — the only way to be
   * sure nothing is still holding rows from the database that was swapped out.
   */
  handle('backup:restore', async (_e, { filePath } = {}) => {
    session.require('restore_backup')
    if (!filePath) throw new Error('No backup file was chosen.')
    const { safety } = await backups.restore({
      filePath, dataDir: path.join(app.getPath('userData'), 'data'), db,
      onSuccess: () => { session.clear(); mobileTokens.clear(); backups.holdUntilRestart() },
    })
    // Let the reply reach the screen before the window disappears.
    setTimeout(() => { app.relaunch(); app.exit(0) }, 600)
    return { ok: true, safety }
  })

  /** What "Clear all entries" would delete, for the owner to see first. */
  handle('backup:current', async () => {
    session.require('restore_backup')
    return { ok: true, current: backups.summarise(db.get()) }
  })

  /**
   * Delete every entry and keep the setup — a practice run or a bad start
   * wiped before the real books begin. Owner only, needs the word typed back,
   * and copies the database aside first. Restarts, like a restore, so no
   * screen keeps showing rows that are gone.
   */
  handle('backup:clearEntries', async (_e, { confirm } = {}) => {
    session.require('restore_backup')
    if (String(confirm || '').trim().toUpperCase() !== 'DELETE') {
      throw new Error('Type DELETE to confirm.')
    }
    const { safety } = await backups.clearEntries({
      dataDir: path.join(app.getPath('userData'), 'data'), db,
      onSuccess: () => { session.clear(); mobileTokens.clear(); backups.holdUntilRestart() },
    })
    setTimeout(() => { app.relaunch(); app.exit(0) }, 600)
    return { ok: true, safety }
  })

  // ── Messaging ─────────────────────────────────────────────────────────
  // These only hand a URL to the OS default handler. The app never contacts
  // WhatsApp/SMS/mail itself, holds no credentials, and sends nothing on its
  // own — the user still presses send in whichever app opens.
  handle('send:whatsapp', async (_evt, { mobile, text }) => {
    const p = phoneE164(mobile)
    if (!p) return { ok: false, error: 'No mobile number on this record' }
    await shell.openExternal(`https://wa.me/${p}?text=${encodeURIComponent(text || '')}`)
    return { ok: true }
  })

  /**
   * Share a bill as a WhatsApp message with its PDF attached.
   *
   * wa.me can only carry text, so this opens the installed WhatsApp app through
   * whatsapp:// and puts the PDF on the clipboard first — Ctrl+V in the chat, or
   * the paperclip, then attaches the bill. The clipboard is set BEFORE WhatsApp
   * opens so the file is already waiting when the shopkeeper goes looking.
   *
   * As with the text-only buttons, the app sends nothing by itself and holds no
   * credentials: the shopkeeper still presses send in WhatsApp. `attached` says
   * whether the file made it onto the clipboard, so the screen can offer the
   * folder instead of leaving the shopkeeper hunting for a file that is not there.
   */
  handle('send:whatsappFile', async (_evt, { mobile, text, filePath }) => {
    const p = phoneE164(mobile)
    if (!p) return { ok: false, error: 'No mobile number on this record' }
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: 'The bill PDF could not be found' }
    }

    const clip = await clipFile.setFileOnClipboard(filePath)
    const body = encodeURIComponent(text || '')
    let openedInApp = false
    try {
      await shell.openExternal(`whatsapp://send?phone=${p}&text=${body}`)
      openedInApp = true
    } catch {
      // No WhatsApp app installed — the web page can still carry the message.
    }
    if (!openedInApp) await shell.openExternal(`https://wa.me/${p}?text=${body}`)

    // The PDF is already on the clipboard. Wait for either the desktop app or
    // the WhatsApp Web tab to become a foreground window, then paste the file.
    // A successful whatsapp:// open does not prove the desktop app exists.
    let pasted = false
    if (clip.ok && process.platform === 'win32') {
      pasted = await new Promise((resolve) => {
        const script = "$ws = New-Object -ComObject WScript.Shell; $until = (Get-Date).AddSeconds(20); do { $target = Get-Process WhatsApp,chrome,msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match 'WhatsApp' } | Select-Object -First 1; if ($target -and $ws.AppActivate($target.Id)) { Start-Sleep -Milliseconds 600; $active = Get-Process -Id $target.Id -ErrorAction SilentlyContinue; if ($active -and $active.MainWindowTitle -match 'WhatsApp') { $ws.SendKeys('^v'); exit 0 } }; Start-Sleep -Milliseconds 500 } while ((Get-Date) -lt $until); exit 1"
        execFile('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
          { windowsHide: true, timeout: 25000 }, (error) => resolve(!error))
      })
    }

    return {
      ok: true, filePath, inApp: openedInApp,
      attached: pasted || clip.ok, pasted, attachError: pasted || clip.ok ? undefined : clip.error,
    }
  })

  handle('send:sms', async (_evt, { mobile, text }) => {
    const d = digits(mobile)
    if (!d) return { ok: false, error: 'No mobile number on this record' }
    await shell.openExternal(`sms:${d}?body=${encodeURIComponent(text || '')}`)
    return { ok: true }
  })

  handle('send:email', async (_evt, { email, subject, text }) => {
    if (!email) return { ok: false, error: 'No email address on this record' }
    await shell.openExternal(
      `mailto:${email}?subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(text || '')}`
    )
    return { ok: true }
  })

  handle('app:edition', () => ({ edition: require('../package.json').edition === 'pro' ? 'pro' : 'free' }))
  handle('app:info', () => ({
    version: app.getVersion(),
    edition: require('../package.json').edition === 'pro' ? 'pro' : 'free',
    dataDir: path.join(app.getPath('userData'), 'data'),
  }))
}

module.exports = { guard, registerIpc }
