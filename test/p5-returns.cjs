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
    const quote = (bill, lines, extra = {}) => api.saleReturn.quote({ head: { return_date: '2026-07-22', party_id: party, party_name: 'Return customer', against_sale_id: bill?.id ?? null, ...extra }, items: lines })
    // MF-2: value comes from the stored sale line; a typed higher rate is ignored.
    check('typed rate above sold value is ignored (credit = sold value)', () => { const q = quote(a, [{ ...tagged, rate_per_gm: 101 }]); assert.equal(q.goods_amount, 1000); assert.equal(q.total_amount, 1000) })
    check('partial tagged piece refused', () => assert.throws(() => quote(a, [{ ...tagged, gross_wt: 5, net_wt: 5 }]), /whole/))
    check('negative weight refused', () => assert.throws(() => quote(b, [{ ...line, gross_wt: -1, net_wt: -1 }]), /negative/))
    check('quote without a bill refused', () => assert.throws(() => quote(null, [line]), /original bill/))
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
    check('discounted sale: full return ₹800, half ₹400, typed values ignored', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, bill_discount: 200 }, items: [line] })
      assert.equal(quote(d, [line]).total_amount, 800)
      assert.equal(quote(d, [half]).total_amount, 400)
      const r = ret(d, [{ ...line, rate_per_gm: 999 }])
      assert.equal(api.saleReturn.read({ id: r.id }).total_amount, 800)
    })
    check('GST across partial returns never exceeds the bill', () => {
      const tiny = { ...line, rate_per_gm: 0.034 }
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 3 }, items: [tiny] })
      const billGst = api.sale.read({ id: d.id }).gst_amount
      const h = { ...tiny, gross_wt: 5, net_wt: 5 }
      ret(d, [h]); ret(d, [h])
      const got = db.get().prepare('SELECT SUM(gst_amount) g FROM sale_return WHERE against_sale_id=?').get(d.id).g
      assert.ok(got <= billGst + 1e-9, `returned GST ${got} > bill GST ${billGst}`)
    })
    check('unpaid credit bill: no cash refund, credit stays on khata', () => { const d = sale([line]); assert.equal(quote(d, [line]).max_refund, 0); assert.throws(() => ret(d, [line], { refund_amount: 100 }), /received that way/) })
    check('paid bill: refund up to cash received', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 1000 }, items: [line] })
      assert.equal(quote(d, [line]).max_refund, 1000); assert.ok(ret(d, [line], { refund_amount: 1000 }).id)
    })
    check('weightwise bill: metal back as fine, only making credited in rupees', () => {
      const w = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, weightwise: 1 }, metals: [{ metal: 'Gold', balance_wt: 0, rate_per_gm: 0 }], items: [{ ...line, rate_per_gm: 0, mkg_per_gm: 10 }] })
      const q = quote(w, [line]); assert.equal(q.goods_amount, 0); assert.equal(q.making_amount, 100); assert.equal(q.fine_back, 9.16)
    })
    const session = require('../electron/auth.cjs').session
    const unlinked = () => ret(null, [half])
    check('staff cannot save unlinked return even with forged role', () => { session.set({ username: 'staff', role: 'staff' }); assert.throws(() => ret(null, [half], { role: 'manager' })) })
    check('manager unlinked return is audited', () => { session.set({ username: 'manager', role: 'manager' }); const r = unlinked(); assert.equal(db.get().prepare("SELECT actor FROM audit_event WHERE entity='sale_return' AND entity_id=?").get(r.id).actor, 'manager') })
    check('unlinked return cannot carry a purchase lot', () => { const supplier = api.party.save({ name: 'Supplier', party_type: 'SUPPLIER' }); const purchase = api.purchase.save({ head: { prefix: 'MI', invoice_date: '2026-07-21', party_id: supplier, party_name: 'Supplier', is_credit: 1, gst_pct: 0, metal: 'Gold' }, items: [{ item_id: item, item_name: 'Ring', qty: 1, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 100 }] }); const before = api.purchase.tally({ id: purchase.id }).pending_net; const r = ret(null, [{ ...half, purchase_id: purchase.id }]); assert.equal(api.saleReturn.read({ id: r.id }).items[0].purchase_id, null); assert.equal(api.purchase.tally({ id: purchase.id }).pending_net, before) })
    check('linked return derives purity and fine', () => { const d = sale([line]); const r = ret(d, [{ ...half, purity: 100 }]); const saved = api.saleReturn.read({ id: r.id }).items[0]; assert.equal(saved.purity, 91.6); assert.equal(saved.final_wt, 4.58) })
    check('partial loose return: gross follows the sold line, typed gross ignored', () => { const d = sale([line]); const r = ret(d, [{ ...half, gross_wt: 100 }]); assert.equal(api.saleReturn.read({ id: r.id }).items[0].gross_wt, 5) })
    // ── Sol round 5.3 review, MUST-FIX 1–5 ──
    check('#3 making waiver applies to making only (₹1,000 metal + ₹100 making waived + ₹100 hallmark → ₹1,000)', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, making_discount: 100 }, items: [{ ...line, mkg_per_gm: 10, hallmark_charges: 100 }] })
      assert.equal(quote(d, [line]).total_amount, 1000)
    })
    check('#3 paise allocated cumulatively (₹0.01 line returned in two halves credits ₹0.01 in all)', () => {
      const d = sale([{ ...line, rate_per_gm: 0.001 }])
      ret(d, [half]); ret(d, [half])
      assert.equal(db.get().prepare('SELECT ROUND(SUM(total_amount),2) t FROM sale_return WHERE against_sale_id=?').get(d.id).t, 0.01)
    })
    check('#5 cash refund capped by the CASH leg (₹150 cash + ₹350 UPI → max ₹150)', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, bill_discount: 500, amount_received: 500 }, items: [line], payments: [{ mode: 'Cash', amount: 150 }, { mode: 'UPI', amount: 350 }] })
      assert.equal(quote(d, [line]).max_refund, 150)
      assert.throws(() => ret(d, [line], { refund_amount: 200 }), /received that way/)
      assert.ok(ret(d, [line], { refund_amount: 150 }).id)
    })
    check('#1 weightwise with 2 g cash-settled: ₹200 metal + ₹100 making + 3% GST = ₹309, khata back to zero', () => {
      const before = api.party.metalBalance({ id: party }).balance
      const w = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 3, weightwise: 1 }, metals: [{ metal: 'Gold', balance_wt: 2, rate_per_gm: 100 }], items: [{ ...line, purity: 100, rate_per_gm: 0, mkg_per_gm: 10 }] })
      const q = quote(w, [{ ...line, purity: 100 }])
      assert.equal(q.goods_amount, 200); assert.equal(q.making_amount, 100); assert.equal(q.total_amount, 309)
      ret(w, [{ ...line, purity: 100 }])
      assert.equal(api.party.metalBalance({ id: party }).balance, before)
    })
    check('#4 stock identity comes from the sold line (typed item ignored)', () => {
      const other = api.item.save({ name: 'Chain', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
      // Tagged piece sent with an unrelated item id: the saved row uses the sold line's item.
      const r = ret(a, [{ ...tagged, item_id: other, item_name: 'Chain' }])
      const saved = api.saleReturn.read({ id: r.id }).items[0]
      assert.equal(saved.item_id, item); assert.equal(saved.item_name, 'Ring')
    })
    // ── Sol round 5.4 review, MF-1..4 ──
    check('R54-2 percent making waiver credited once (₹1,000 + ₹100 making, 10% off → ₹1,090)', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, making_disc_pct: 10 }, items: [{ ...line, mkg_per_gm: 10 }] })
      assert.equal(api.sale.read({ id: d.id }).total_amount, 1090)
      assert.equal(quote(d, [line]).total_amount, 1090)
    })
    check('R54-2 three ₹0.01 lines with ₹0.01 discount credit ₹0.02 in all', () => {
      const it2 = api.item.save({ name: 'Bead A', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
      const it3 = api.item.save({ name: 'Bead B', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
      const t = (item_id, item_name) => ({ ...line, item_id, item_name, gross_wt: 1, net_wt: 1, rate_per_gm: 0.01 })
      const L = [t(item, 'Ring'), t(it2, 'Bead A'), t(it3, 'Bead B')]
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0, bill_discount: 0.01 }, items: L })
      assert.equal(quote(d, L).total_amount, 0.02)
    })
    check('R54-4 cash order advance counts as cash; UPI balance refundable to bank', () => {
      const date = new Date().toLocaleDateString('en-CA')
      const o = api.order.save({ head: { prefix: 'NO', order_date: date, party_id: party, party_name: 'Return customer', advance_amount: 100, advance_mode: 'Cash' }, items: [line], urds: [] })
      const inv = api.order.toInvoice({ id: o.id, bill_date: date })
      const sd = api.sale.read({ id: inv.id })
      api.sale.save({ head: { ...sd, is_credit: 0, payment_mode: 'UPI', amount_received: sd.total_amount }, items: sd.items, client_key: undefined })
      const q = quote({ id: inv.id }, [line])
      assert.equal(q.max_refund_cash, 100)
      assert.equal(q.max_refund_bank, Math.round((sd.total_amount - 100) * 100) / 100)
    })
    check('R54-4 walk-in UPI sale can be returned with a bank refund', () => {
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-07-21', party_id: null, party_name: '', is_credit: 0, payment_mode: 'UPI', gst_pct: 0, amount_received: 1000 }, items: [line] })
      const r = api.saleReturn.save({ head: { return_date: '2026-07-22', party_id: null, against_sale_id: d.id, refund_amount: 1000, refund_mode: 'Bank' }, items: [line] })
      assert.equal(api.saleReturn.read({ id: r.id }).refund_mode, 'Bank')
      assert.throws(() => api.saleReturn.save({ head: { return_date: '2026-07-22', party_id: null, against_sale_id: d.id, refund_amount: 1000, refund_mode: 'Cash' }, items: [line] }))
    })
    check('R54-3 one of two counted coins: weight follows the count, stock gets one coin', () => {
      const coin = api.item.save({ name: '22K Coin', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_QTY_WT', uom: 'PCS', hsn: '7113', image: '' })
      const supplier = api.party.save({ name: 'Coin supplier', party_type: 'SUPPLIER' })
      api.purchase.save({ head: { prefix: 'PUR', invoice_date: '2026-07-20', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 }, items: [{ item_id: coin, item_name: '22K Coin', qty: 4, gross_wt: 32, net_wt: 32, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }] })
      const bal = () => api.looseItem.balances().find(x => x.id === coin)
      const coins = { item_id: coin, item_name: '22K Coin', qty: 2, gross_wt: 16, net_wt: 16, purity: 91.6, rate_per_gm: 7000 }
      const d = sale([coins])
      assert.equal(bal().balance_qty, 2)
      const r = ret(d, [{ ...coins, qty: 1, gross_wt: 16, net_wt: 16 }])
      const back = api.saleReturn.read({ id: r.id }).items[0]
      assert.equal(back.qty, 1); assert.equal(back.net_wt, 8)
      assert.equal(bal().balance_qty, 3); assert.equal(bal().balance_wt, 24)
      assert.throws(() => ret(d, [{ ...coins, qty: 2 }]), /exceeds/)
      assert.throws(() => quote(d, [{ ...coins, qty: 0.5 }]), /whole pieces/)
    })
    check('R54-1 emptying the split payment on a bill with returns is refused', () => {
      const date = new Date().toLocaleDateString('en-CA')
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: date, party_id: party, party_name: 'Return customer', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 1000 }, items: [line], payments: [{ mode: 'Cash', amount: 150 }, { mode: 'UPI', amount: 850 }] })
      ret(d, [half], { return_date: date, refund_amount: 150 })
      const o = api.sale.read({ id: d.id })
      assert.throws(() => api.sale.save({ head: { ...o, payment_mode: 'UPI' }, items: o.items, payments: [] }), /returns/)
      const ok = api.sale.save({ head: { ...o, salesman: 'Ravi' }, items: o.items, payments: o.payments })
      assert.equal(api.sale.read({ id: ok.id }).salesman, 'Ravi')
    })
    check('#2 manager cannot change the money on a bill that has returns', () => {
      const date = new Date().toLocaleDateString('en-CA')
      const d = api.sale.save({ head: { prefix: 'Service', bill_date: date, party_id: party, party_name: 'Return customer', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 1000 }, items: [line] })
      ret(d, [half], { return_date: date, refund_amount: 500 })
      const o = api.sale.read({ id: d.id })
      assert.throws(() => api.sale.save({ head: { ...o, bill_discount: 800, amount_received: 200 }, items: o.items }), /returns/)
      assert.equal(api.sale.read({ id: api.sale.save({ head: { ...o, address: 'New address' }, items: o.items }).id }).address, 'New address')
    })
    check('manager cannot reduce a returned sale line', () => { const date = new Date().toLocaleDateString('en-CA'); const d = api.sale.save({ head: { prefix: 'Service', bill_date: date, party_id: party, party_name: 'Return customer', is_credit: 1, gst_pct: 0 }, items: [line] }); ret(d, [half], { return_date: date }); const o = api.sale.read({ id: d.id }); assert.throws(() => api.sale.save({ head: o, items: [{ ...o.items[0], gross_wt: 4, net_wt: 4 }] }), /This bill has returns/); api.sale.save({ head: { ...o, salesman: 'Correction' }, items: o.items }) })
    check('sale with returns cannot be edited', () => { const o = api.sale.read({ id: b.id }); assert.throws(() => api.sale.save({ head: o, items: o.items })) })
    const sql = db.get()
    sql.prepare('UPDATE sale_item SET item_name=?, item_id=NULL WHERE sale_id=?').run('Changed item', c.id)
    check('changed original sale line refused', () => assert.throws(() => ret(c, [{ ...line, qty: 1, gross_wt: 1, net_wt: 1 }])))
  } catch (e) { fail++; console.error(e.stack) }
  console.log(`${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0)
})
