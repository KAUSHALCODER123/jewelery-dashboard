const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-returns-profile-')))
app.whenReady().then(() => {
  let pass = 0, fail = 0
  const check = (name, fn) => { try { fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.error('FAIL', name, e.message) } }
  try {
    const db = require('../electron/db.cjs'); db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-returns-')))
    const api = require('../electron/api.cjs'), g = api.itemGroup.list().find(x => x.name === '22K Gold')
    const party = api.party.save({ party_type: 'CUSTOMER', name: 'Return customer', metals: [] })
    const item = api.item.save({ name: 'Ring', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
    const [tagId] = api.tagStock.saveBatch({ itemId: item, rows: [{ gross_wt: 10, purity: 91.6, entry_date: '2026-07-21' }] })
    const tag = db.get().prepare('SELECT * FROM tag_stock WHERE id=?').get(tagId)
    const line = { item_id: item, item_name: 'Ring', qty: 0, gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 100, mkg_per_gm: 0 }
    const sale = lines => api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0 }, items: lines })
    const tagged = { ...line, tag: tag.tag, tag_stock_id: tagId }
    const a = sale([tagged]), b = sale([line])
    const ret = (bill, lines, extra = {}) => api.saleReturn.save({ head: { return_date: '2026-07-22', party_id: party, party_name: 'Return customer', against_sale_id: bill?.id ?? null, gst_pct: 0, ...extra }, items: lines })
    check('wrong bill tag refused', () => assert.throws(() => ret(b, [tagged])))
    check('above sold value refused', () => assert.throws(() => ret(a, [{ ...tagged, rate_per_gm: 101 }])))
    const half = { ...line, gross_wt: 5, net_wt: 5 }
    let first
    check('first partial return', () => { first = ret(b, [half]) })
    check('editing existing partial return', () => ret(b, [half], { id: first.id, return_no: first.return_no }))
    check('second partial return', () => ret(b, [half]))
    check('loose double return refused', () => assert.throws(() => ret(b, [half])))
    check('another customer cannot return the tag', () => assert.throws(() => ret(a, [tagged], { party_id: null, refund_amount: 1000 })))
    const c = sale([{ ...line, qty: 10 }])
    check('partial quantity and weight returned', () => ret(c, [{ ...line, qty: 6, gross_wt: 4, net_wt: 4 }]))
    check('quantity limit enforced independently', () => assert.throws(() => ret(c, [{ ...line, qty: 5, gross_wt: 1, net_wt: 1 }])))
    check('weight limit enforced independently', () => assert.throws(() => ret(c, [{ ...line, qty: 1, gross_wt: 7, net_wt: 7 }])))
    check('cannot unlink saved return', () => assert.throws(() => ret(null, [half], { id: first.id, return_no: first.return_no })))
    check('full return cannot be unlinked and returned again', () => { const d = sale([line]); const r = ret(d, [line]); assert.throws(() => ret(null, [line], { id: r.id, return_no: r.return_no })); assert.throws(() => ret(d, [line])); assert.equal(db.get().prepare("SELECT count(*) n FROM sale_return WHERE against_sale_id=?").get(d.id).n, 1) })
    check('cash refund cannot exceed credit', () => { const d = sale([line]); assert.throws(() => ret(d, [half], { refund_amount: 501 })) })
    check('discounted sale cannot be over-credited', () => { const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, bill_discount: 200 }, items: [line] }); assert.throws(() => ret(d, [line])) })
    const session = require('../electron/auth.cjs').session
    const unlinked = () => ret(null, [half])
    check('staff cannot save unlinked return even with forged role', () => { session.set({ username: 'staff', role: 'staff' }); assert.throws(() => ret(null, [half], { role: 'manager' })) })
    check('manager unlinked return is audited', () => { session.set({ username: 'manager', role: 'manager' }); const r = unlinked(); assert.equal(db.get().prepare("SELECT actor FROM audit_event WHERE entity='sale_return' AND entity_id=?").get(r.id).actor, 'manager') })
    check('unlinked return cannot carry a purchase lot', () => { const supplier = api.party.save({ name: 'Supplier', party_type: 'SUPPLIER' }); const purchase = api.purchase.save({ head: { prefix: 'MI', invoice_date: '2026-07-21', party_id: supplier, party_name: 'Supplier', is_credit: 1, gst_pct: 0, metal: 'Gold' }, items: [{ item_id: item, item_name: 'Ring', qty: 1, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 100 }] }); const before = api.purchase.tally({ id: purchase.id }).pending_net; const r = ret(null, [{ ...half, purchase_id: purchase.id }]); assert.equal(api.saleReturn.read({ id: r.id }).items[0].purchase_id, null); assert.equal(api.purchase.tally({ id: purchase.id }).pending_net, before) })
    check('linked return derives purity and fine', () => { const d = sale([line]); const r = ret(d, [{ ...half, purity: 100 }]); const saved = api.saleReturn.read({ id: r.id }).items[0]; assert.equal(saved.purity, 91.6); assert.equal(saved.final_wt, 4.58) })
    check('gross weight cannot exceed sale', () => { const d = sale([line]); assert.throws(() => ret(d, [{ ...half, gross_wt: 100 }])) })
    check('manager cannot reduce a returned sale line', () => { const date = new Date().toLocaleDateString('en-CA'); const d = api.sale.save({ head: { prefix: 'Service', bill_date: date, party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0 }, items: [line] }); ret(d, [half], { return_date: date }); const o = api.sale.read({ id: d.id }); assert.throws(() => api.sale.save({ head: o, items: [{ ...o.items[0], gross_wt: 4, net_wt: 4 }] }), /This bill has returns/); api.sale.save({ head: { ...o, salesman: 'Correction' }, items: o.items }) })
    check('sale with returns cannot be edited', () => { const o = api.sale.read({ id: b.id }); assert.throws(() => api.sale.save({ head: o, items: o.items })) })
    const sql = db.get()
    sql.prepare('UPDATE sale_item SET item_name=?, item_id=NULL WHERE sale_id=?').run('Changed item', c.id)
    check('changed original sale line refused', () => assert.throws(() => ret(c, [{ ...line, qty: 1, gross_wt: 1, net_wt: 1 }])))
  } catch (e) { fail++; console.error(e.stack) }
  console.log(`${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0)
})
