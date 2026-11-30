const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-stock-profile-')))
app.whenReady().then(() => {
  let pass = 0, fail = 0
  const check = (name, fn) => { try { fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.error('FAIL', name, e.message) } }
  try {
    const db = require('../electron/db.cjs'); db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-stock-')))
    const sql = db.get(), api = require('../electron/api.cjs'), g = api.itemGroup.list().find(x => x.name === '22K Gold')
    const party = api.party.save({ party_type: 'CUSTOMER', name: 'Buyer', metals: [] })
    const item = api.item.save({ name: 'Ring', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
    const [tag] = api.tagStock.saveBatch({ itemId: item, rows: [{ gross_wt: 10, purity: 91.6, entry_date: '2026-07-21' }] })
    require('../electron/availability.cjs').placeHold(sql, { tag_id: tag, kind: 'RESERVATION', source_type: 'RESERVATION', source_id: 1, actor: 'test' })
    check('failed tag delete rolls back opening stock', () => { assert.throws(() => api.tagStock.remove({ id: tag })); assert.equal(sql.prepare("SELECT count(*) n FROM loose_stock WHERE doc_type='OPENING' AND doc_id=?").get(tag).n, 1); assert.ok(sql.prepare('SELECT id FROM tag_stock WHERE id=?').get(tag)) })
    const order = api.order.save({ head: { prefix: 'NO', order_date: '2026-07-21', party_id: party, party_name: 'Buyer', advance_amount: 100 }, items: [{ item_id: item, item_name: 'Ring', gross_wt: 20, net_wt: 20, purity: 100, rate_per_gm: 100 }], urds: [{ item_name: 'Old Gold', gross_wt: 5, net_wt: 5, purity: 100, rate: 100 }] })
    const before = sql.prepare('SELECT count(*) n FROM sale').get().n
    sql.exec("CREATE TEMP TRIGGER p5_fail BEFORE UPDATE OF status ON order_booking BEGIN SELECT RAISE(ABORT, 'injected'); END")
    check('failed conversion rolls back sale and metal', () => { assert.throws(() => api.order.toInvoice({ id: order.id, bill_date: '2026-07-22' })); assert.equal(sql.prepare('SELECT count(*) n FROM sale').get().n, before); assert.equal(sql.prepare("SELECT count(*) n FROM loose_stock WHERE doc_type='ORDER' AND doc_id=?").get(order.id).n, 1); assert.notEqual(api.order.read({ id: order.id }).status, 'DELIVERED') })
    sql.exec('DROP TRIGGER p5_fail')
    check('retry creates exactly one sale', () => { api.order.toInvoice({ id: order.id, bill_date: '2026-07-22' }); assert.equal(sql.prepare('SELECT count(*) n FROM sale').get().n, before + 1); assert.throws(() => api.order.toInvoice({ id: order.id })) })
    check('delivered order cannot be saved or have status changed', () => { const o = api.order.read({ id: order.id }); const snapshot = () => JSON.stringify({ ledger: sql.prepare("SELECT * FROM ledger_entry WHERE doc_type='ORDER' AND doc_id=?").all(order.id), metal: sql.prepare("SELECT * FROM metal_entry WHERE doc_type='ORDER' AND doc_id=?").all(order.id), stock: sql.prepare("SELECT * FROM loose_stock WHERE doc_type='ORDER' AND doc_id=?").all(order.id) }); const beforeRows = snapshot(); assert.throws(() => api.order.save({ head: o, items: o.items, urds: o.urds })); assert.throws(() => api.order.setStatus({ id: order.id, status: 'BOOKED' })); assert.equal(snapshot(), beforeRows); assert.equal(api.order.read({ id: order.id }).sale_id, o.sale_id) })
    const legacy = api.order.save({ head: { prefix: 'NO', order_date: '2026-07-21', party_id: party, party_name: 'Buyer', advance_amount: 50 }, items: [{ item_id: item, item_name: 'Ring', gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 100 }], urds: [] })
    sql.prepare("UPDATE order_booking SET status = 'DELIVERED', sale_id = NULL WHERE id = ?").run(legacy.id)
    check('legacy DELIVERED order with null sale_id refuses save, status change, and conversion', () => {
      const lo = api.order.read({ id: legacy.id })
      assert.equal(lo.status, 'DELIVERED'); assert.equal(lo.sale_id, null)
      const salesBefore = sql.prepare('SELECT count(*) n FROM sale').get().n
      const ledgerBefore = JSON.stringify(sql.prepare("SELECT * FROM ledger_entry WHERE doc_type='ORDER' AND doc_id=?").all(legacy.id))
      assert.throws(() => api.order.save({ head: { ...lo, remark: 'edited' }, items: lo.items, urds: lo.urds }), /This order is already delivered and cannot be changed\./)
      assert.throws(() => api.order.setStatus({ id: legacy.id, status: 'RECEIVED' }), /This order is already delivered and cannot be changed\./)
      assert.throws(() => api.order.toInvoice({ id: legacy.id, bill_date: '2026-07-22' }), /already been invoiced/i)
      const after = api.order.read({ id: legacy.id })
      assert.equal(after.status, 'DELIVERED'); assert.equal(after.sale_id, null)
      assert.equal(sql.prepare('SELECT count(*) n FROM sale').get().n, salesBefore)
      assert.equal(JSON.stringify(sql.prepare("SELECT * FROM ledger_entry WHERE doc_type='ORDER' AND doc_id=?").all(legacy.id)), ledgerBefore)
    })
  } catch (e) { fail++; console.error(e.stack) }
  console.log(`${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0)
})
