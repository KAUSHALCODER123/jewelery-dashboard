const assert = require('node:assert/strict')
const { app, ipcMain } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-staff-profile-')))
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs'); db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-staff-db-')))
  const { auth, bootstrap, session } = require('../electron/auth.cjs'); bootstrap()
  const ready = app.whenReady; app.whenReady = () => new Promise(() => {})
  const handlers = new Map(), handle = ipcMain.handle
  ipcMain.handle = (channel, fn) => handlers.set(channel, fn)
  require('../electron/main.cjs').registerIpc(); ipcMain.handle = handle; app.whenReady = ready
  const invoke = async (channel, payload) => { const r = await handlers.get(channel)({}, payload); if (!r.ok) throw new Error(r.error); return r.data }
  await invoke('auth:login', { username: 'admin', password: 'admin' })
  await invoke('auth:changePassword', { currentPassword: 'admin', newPassword: 'admin123' })
  session.set({ username: 'admin', role: 'owner' })
  const api = require('../electron/api.cjs')
  const group = api.itemGroup.list().find(x => x.name === '22K Gold')
  const item = api.item.save({ name: 'Stone ring', item_type_id: group.item_type_id, item_group_id: group.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  api.tagStock.saveBatch({ itemId: item, rows: [{ gross_wt: 10, stone_wt: 1, stone_rate: 500, diamond_wt: 1, diamond_rate: 1000, purity: 91.6, location: 'Shop' }, { gross_wt: 10, stone_wt: 1, stone_rate: 500, diamond_wt: 1, diamond_rate: 1000, purity: 91.6, location: 'Shop' }] })
  const tags = api.tagStock.list({ status: 'IN_STOCK' })
  const checkout = async (role, tag) => {
    session.set({ username: role === 'owner' ? 'admin' : 'staff', role })
    const stock = await invoke('tagStock:findByTag', { tag: tag.tag })
    if (role === 'staff') { assert.equal(stock.stone_rate, 500); assert.equal(stock.diamond_rate, 1000); assert.ok(!('purchase_rate' in stock)); assert.ok(!('cost' in stock)) }
    const result = await invoke('sale:save', { head: { prefix: 'Service', bill_date: new Date().toLocaleDateString('en-CA'), gst_pct: 3 }, items: [{ ...stock, tag_stock_id: stock.id, item_name: 'Stone ring', rate_per_gm: 6000 }] })
    return api.sale.read({ id: result.id })
  }
  const owner = await checkout('owner', tags[0]), staff = await checkout('staff', tags[1])
  assert.equal(staff.items[0].stone_amount, 500); assert.equal(staff.items[0].diamond_amount, 1000)
  assert.ok(staff.items[0].item_total > 1500); assert.ok(staff.gst_amount > 0)
  assert.equal(staff.items[0].item_total, owner.items[0].item_total); assert.equal(staff.gst_amount, owner.gst_amount)
  console.log('PASS staff and owner checkout totals and GST; costs redacted'); db.close(); app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })

