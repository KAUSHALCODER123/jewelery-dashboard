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
    const ret = (bill, lines, extra = {}) => api.saleReturn.save({ head: { return_date: '2026-07-22', party_id: party, party_name: 'Return customer', against_sale_id: bill.id, gst_pct: 0, ...extra }, items: lines })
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
    const sql = db.get()
    sql.prepare('UPDATE sale_item SET item_name=?, item_id=NULL WHERE sale_id=?').run('Changed item', c.id)
    check('changed original sale line refused', () => assert.throws(() => ret(c, [{ ...line, qty: 1, gross_wt: 1, net_wt: 1 }])))
  } catch (e) { fail++; console.error(e.stack) }
  console.log(`${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0)
})
