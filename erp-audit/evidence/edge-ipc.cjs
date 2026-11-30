/**
 * Agent 04 (EDGE-) — Scenario 13: Real electron/main.cjs IPC guard() & direct channel boundary tests
 *
 * Hooks electron.ipcMain.handle and mocks BrowserWindow/dialog/shell before requiring
 * electron/main.cjs on a throwaway temp userData directory so we invoke the EXACT
 * registered IPC handlers, guard(), stampIdentity(), and direct handlers from main.cjs!
 */
const electron = require('electron')
const { app, ipcMain } = electron
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-ipc-user-'))
app.setPath('userData', tmpUserData)
process.on('unhandledRejection', (err) => { console.error('UNHANDLED:', err); app.exit(1) })

const handlers = new Map()
const origHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, fn) => {
  handlers.set(channel, fn)
  return origHandle(channel, fn)
}

// Prevent main.cjs from opening a visible BrowserWindow or calling external OS apps
const Module = require('node:module')
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  const loaded = origLoad.apply(this, arguments)
  if (request === 'electron') {
    const fakeBW = function () {
      return {
        once: () => {},
        show: () => {},
        setMenuBarVisibility: () => {},
        loadURL: async () => {},
        loadFile: async () => {},
        destroy: () => {},
        webContents: {
          setWindowOpenHandler: () => {},
          executeJavaScript: async () => {},
          print: (_opts, cb) => cb(true),
          printToPDF: async () => Buffer.alloc(2048, 0x25),
        },
      }
    }
    fakeBW.getAllWindows = () => []
    return {
      ...loaded,
      BrowserWindow: fakeBW,
      shell: { openExternal: async () => {}, showItemInFolder: () => {} },
      dialog: {
        showSaveDialog: async () => ({ canceled: true }),
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      },
    }
  }
  return loaded
}

// Require the real main.cjs so it registers all IPC handlers on ready
require('../../electron/main.cjs')

app.whenReady().then(async () => {
  // Wait one tick for main.cjs app.whenReady().then(...) to finish registerIpc()
  await new Promise((r) => setTimeout(r, 150))

  const invoke = async (channel, payload) => {
    const fn = handlers.get(channel)
    if (!fn) throw new Error(`Channel not registered: ${channel}`)
    try {
      return await fn({}, payload)
    } catch (e) {
      return { thrown: true, error: e.message }
    }
  }

  // 1. Signed-out checks
  const outChecks = []
  for (const ch of ['sale:list', 'auth:list', 'settings:set', 'print:pdfFile', 'send:whatsapp', 'send:whatsappFile', 'file:reveal', 'backup:current']) {
    const r = await invoke(ch, ch === 'send:whatsapp' ? { mobile: '9876543210', text: 'hi' }
      : ch === 'send:whatsappFile' ? { mobile: '9876543210', text: 'hi', filePath: __filename }
      : ch === 'print:pdfFile' ? { html: '<h1>x</h1>', fileName: 'x.pdf' }
      : ch === 'file:reveal' ? { filePath: __filename }
      : {})
    outChecks.push({ ch, res: r })
  }

  // 2. Log in as admin (owner), create staff and manager, seed 1 bill + 1 tag
  await invoke('auth:login', { username: 'admin', password: 'admin' })
  const staffRes = await invoke('auth:addUser', { username: 'ipc_staff', name: 'IPC Staff', role: 'staff', password: 'pw123' })
  const mgrRes = await invoke('auth:addUser', { username: 'ipc_mgr', name: 'IPC Mgr', role: 'manager', password: 'pw123' })
  const g22 = (await invoke('itemGroup:list', {})).data.find((x) => x.name === '22K Gold')
  const itemId = (await invoke('item:save', { name: 'IPC Ring', item_type_id: g22.item_type_id, item_group_id: g22.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })).data
  const custId = (await invoke('party:save', { name: 'IPC Cust', party_type: 'CUSTOMER', state: 'Maharashtra' })).data
  const [tid] = (await invoke('tagStock:saveBatch', { itemId, rows: [{ gross_wt: 10, purity: 91.6, purchase_rate: 5500, entry_date: '2026-07-10' }] })).data
  const tag = (await invoke('tagStock:list', { ids: [tid] })).data[0]
  const saleRes = await invoke('sale:save', {
    head: { prefix: 'S', bill_date: '2026-07-10', party_id: custId, party_name: 'IPC Cust', state: 'Maharashtra', is_credit: 1, gst_pct: 3 },
    items: [{ tag: tag.tag, tag_stock_id: tid, item_id: itemId, item_name: 'IPC Ring', gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 6000 }],
  })
  const saleId = saleRes.data.id

  // 3. Switch to STAFF role and test restricted + unmapped channels!
  await invoke('auth:logout')
  await invoke('auth:login', { username: 'ipc_staff', password: 'pw123' })

  const staffDeniedExpected = [
    ['sale:remove', { id: saleId }],
    ['urd:remove', { id: 1 }],
    ['purchase:remove', { id: 1 }],
    ['voucher:remove', { id: 1 }],
    ['party:remove', { id: custId }],
    ['item:remove', { id: itemId }],
    ['tagStock:remove', { id: tid }],
    ['looseItem:clearMovement', { id: 1 }],
    ['company:save', { name: 'Hacked Shop' }],
    ['settings:set', { key: 'mobile_enabled', value: '1' }],
    ['settings:set', { key: 'loyalty_earn_pct', value: '50' }],
    ['auth:addUser', { username: 'evil', name: 'Evil', role: 'owner', password: 'evil' }],
    ['backup:current', {}],
    ['backup:restore', { filePath: 'x.db' }],
    ['backup:clearEntries', { confirm: 'DELETE' }],
    ['mobile:setEnabled', { enabled: true }],
    ['gdrive:status', {}],
    ['approvals:decide', { id: 1, decision: 'APPROVED' }],
    ['closing:approve', { id: 1 }],
    ['goldLoans:create', { party_id: custId }],
    ['staff:save', { name: 'X' }],
    ['holds:place', { tag_id: tid, kind: 'RESERVATION', reason: 'x' }],
  ]
  const deniedResults = []
  for (const [ch, p] of staffDeniedExpected) {
    const r = await invoke(ch, p)
    deniedResults.push({ ch, ok: r.ok ?? !r.thrown, error: r.error })
  }

  // Test staff calling channels that default to 'daily' or allow bypasses:
  // a) theme setting (allowed)
  const themeRes = await invoke('settings:set', { key: 'theme', value: 'dark' })
  // b) sale:save editing an existing TODAY bill (allowed via default 'daily'!), OR changing amount on an existing bill
  const todayStr = new Date().toISOString().slice(0, 10)
  const staffBill = await invoke('sale:save', {
    head: { prefix: 'S', bill_date: todayStr, party_id: custId, party_name: 'IPC Cust', state: 'Maharashtra', is_credit: 1, gst_pct: 3 },
    items: [{ item_id: itemId, item_name: 'IPC Ring', gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 6000 }],
  })
  const staffEditBill = await invoke('sale:save', {
    head: { id: staffBill.data.id, prefix: 'S', bill_date: todayStr, party_id: custId, party_name: 'IPC Cust', state: 'Maharashtra', is_credit: 1, gst_pct: 3, bill_discount: 5000 },
    items: [{ item_id: itemId, item_name: 'IPC Ring', gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 6000 }],
  })
  // c) tagStock:updateRows (not in CHANNEL_PERMISSION -> defaults to 'daily'!)
  const [tid2] = (await invoke('tagStock:saveBatch', { itemId, rows: [{ gross_wt: 10, purity: 91.6, purchase_rate: 5500, entry_date: todayStr }] })).data
  const staffUpdateTag = await invoke('tagStock:updateRows', { rows: [{ id: tid2, gross_wt: 2, purity: 50 }] })
  // d) approvals:request with forged requester='admin' -> check stampIdentity overwrites requester with 'ipc_staff'
  const appReq = await invoke('approvals:request', { operation: 'DISCOUNT', entity: 'SALE', payload: { x: 1 }, requester: 'admin', actor: 'admin' })
  // e) item:save (not in CHANNEL_PERMISSION -> defaults to 'daily')
  const staffItemEdit = await invoke('item:save', { id: itemId, name: 'IPC Ring Renamed', item_type_id: g22.item_type_id, item_group_id: g22.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  // f) rateMaster:save (not in CHANNEL_PERMISSION -> defaults to 'daily')
  const staffRateSave = await invoke('rateMaster:save', { kind: 'MAKING', scope: 'ITEM', ref_id: itemId, per_gram: 1, flat: 0 })

  const out = {
    registeredChannelCount: handlers.size,
    signedOut: outChecks,
    staffDeniedResults: deniedResults,
    staffAllowedUnexpectedly: {
      themeRes,
      staffEditBill,
      staffUpdateTag,
      approvalsRequestStamped: appReq,
      staffItemEdit,
      staffRateSave,
    },
  }
  fs.writeFileSync(path.join(__dirname, 'edge-ipc-results.json'), JSON.stringify(out, null, 2))
  console.log('=== EDGE-S13-IPC SUMMARY ===')
  console.log('Registered IPC channels:', handlers.size)
  console.log('Signed-out send:whatsapp:', JSON.stringify(outChecks.find((x) => x.ch === 'send:whatsapp')))
  console.log('Signed-out send:whatsappFile:', JSON.stringify(outChecks.find((x) => x.ch === 'send:whatsappFile')))
  console.log('Signed-out print:pdfFile:', JSON.stringify(outChecks.find((x) => x.ch === 'print:pdfFile')))
  console.log('Staff denied count:', deniedResults.filter((x) => !x.ok).length, '/', deniedResults.length)
  console.log('Staff unexpected allowed:', JSON.stringify({
    staffEditBillOk: staffEditBill.ok,
    staffUpdateTagOk: staffUpdateTag.ok,
    staffItemEditOk: staffItemEdit.ok,
    staffRateSaveOk: staffRateSave.ok,
    stampedRequester: appReq?.data?.requester,
  }))
  app.exit(0)
})
