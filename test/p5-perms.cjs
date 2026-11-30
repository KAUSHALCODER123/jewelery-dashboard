const { app, ipcMain } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-profile-')))
app.whenReady().then(async () => {
  const database = require('../electron/db.cjs')
  database.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-db-')))
  const { auth, bootstrap, session } = require('../electron/auth.cjs')
  bootstrap()
  const ready = app.whenReady
  app.whenReady = () => new Promise(() => {})
  const handlers = new Map()
  const handle = ipcMain.handle
  ipcMain.handle = (channel, fn) => handlers.set(channel, fn)
  const { registerIpc, guard } = require('../electron/main.cjs')
  registerIpc()
  ipcMain.handle = handle; app.whenReady = ready
  let pass = 0, fail = 0
  const check = (label, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); ok ? pass++ : fail++ }
  const invoke = async (channel, payload = {}) => { try { return await handlers.get(channel)({}, payload) } catch (e) { return { ok: false, error: e.message } } }
  await invoke('auth:login', { username: 'admin', password: 'admin' })
  check('default blocks generated IPC', /default password/.test((await invoke('company:read')).error || ''))
  check('default blocks direct IPC', /default password/.test((await invoke('app:info')).error || ''))
  check('short password refused', !(await invoke('auth:changePassword', { currentPassword: 'admin', newPassword: '12345' })).ok)
  check('default changed', (await invoke('auth:changePassword', { currentPassword: 'admin', newPassword: 'admin123' })).ok)
  for (const role of ['manager', 'staff']) auth.addUser({ username: role, name: role, role, password: 'pass123' })
  const edits = ['sale:save','urd:save','purchase:save','saleReturn:save','purchaseReturn:save','voucher:save']
  const financials = ['reports:mis','reports:metalLedger','reports:ledger','reports:accountCumStock','reports:cashBook','reports:journal','reports:trialBalance','reports:profitAndLoss','reports:balanceSheet','reports:stock','reports:reconcile']
  const restricted = [...edits, 'rateMaster:save', 'tagStock:updateRows', ...financials]
  for (const role of ['staff', 'manager', 'owner']) {
    session.set({ username: role === 'owner' ? 'admin' : role, role })
    for (const channel of restricted) {
      const payload = channel === 'voucher:save' ? { id: 1 } : { head: { id: 1 } }
      const result = await invoke(channel, payload)
      const denied = /restricted to an authorised role/.test(result.error || '')
      check(`${role} ${channel}`, role === 'staff' ? denied : !denied)
    }
    for (const channel of [...handlers.keys()].filter(x => x.startsWith('gdrive:'))) {
      let denied = false
      try { guard(channel, {}) } catch (e) { denied = /restricted to an authorised role/.test(e.message) }
      check(`${role} ${channel}`, role === 'owner' ? !denied : denied)
    }
  }
  session.set({ username: 'staff', role: 'staff' })
  for (const [channel, payload, allowed] of [
    ['sale:save', {head:{}}, true], ['reports:dayBook', {}, true],
    ['reports:dayBook', {from:'2000-01-01'}, false],
    ['reports:register', {book:'SALES'}, true], ['reports:register', {book:'PURCHASE'}, false],
    ['tagStock:findByTag', {}, true],
  ]) {
    let allowedByGuard = true
    try { guard(channel, payload) } catch { allowedByGuard = false }
    check(`staff ${channel} ${JSON.stringify(payload)}`, allowedByGuard === allowed)
  }
  session.set({ username: 'staff', role: 'staff' })
  const request = await invoke('approvals:request', { action: 'edit', entity: 'sale' })
  const id = request.data.id
  session.set({ username: 'other', role: 'staff' })
  check('other staff cannot cancel', !(await invoke('approvals:cancel', { id })).ok)
  session.set({ username: 'staff', role: 'staff' })
  check('requester can cancel', (await invoke('approvals:cancel', { id })).ok)
  const request2 = await invoke('approvals:request', { action: 'edit', entity: 'sale' })
  session.set({ username: 'manager', role: 'manager' })
  check('manager can cancel', (await invoke('approvals:cancel', { id: request2.data.id })).ok)
  const rate = await invoke('rateMaster:save', {kind:'MAKING',scope:'ITEM',ref_id:1,per_gram:123})
  check('rate save audited', rate.ok && !!database.get().prepare("SELECT id FROM audit_event WHERE entity='rate_master'").get())
  session.set({ username: 'admin', role: 'owner' })
  const api = require('../electron/api.cjs')
  const party = api.party.save({ party_type: 'CUSTOMER', name: 'Sale Audit', state: 'Maharashtra', metals: [] })
  const group = api.itemGroup.list().find(x => x.name === '22K Gold')
  const item = api.item.save({ name: 'Audit Ring', item_type_id: group.item_type_id, item_group_id: group.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  api.tagStock.saveBatch({ itemId: item, rows: [{ gross_wt: 10, purity: 91.6, location: 'Shop' }] })
  const tag = api.tagStock.list({ status: 'IN_STOCK' })[0]
  const date = new Date(); const today = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
  const bill = { head: { prefix:'Service', bill_date:today, party_id:party, party_name:'Sale Audit', state:'Maharashtra', is_credit:1, gst_pct:3 }, items: [{ tag:tag.tag, tag_stock_id:tag.id, item_id:item, item_name:'Audit Ring', qty:0, gross_wt:10, net_wt:10, purity:91.6, rate_per_gm:6000 }], urds:[], metals:[], payments:[] }
  const created = await invoke('sale:save', bill)
  const edited = created.ok && await invoke('sale:save', { ...bill, head:{ ...bill.head, id:created.data.id, other_amount:100 } })
  const audit = database.get().prepare("SELECT * FROM audit_event WHERE entity='sale' ORDER BY id DESC").get()
  check('saved sale edit audited with before and after', edited && edited.ok && audit && audit.actor === 'admin' && JSON.parse(audit.before_json).total_amount !== JSON.parse(audit.after_json).total_amount)
  for (let i=0; i<5; i++) await invoke('auth:login', { username: 'staff', password: 'wrong' })
  check('throttle blocks correct password', /Too many attempts/.test((await invoke('auth:login', { username:'staff', password:'pass123' })).error || ''))
  console.log(`${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
  app.quit()
})
