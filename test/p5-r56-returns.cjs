const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-r56-profile-')))

app.whenReady().then(() => {
  let pass = 0, fail = 0
  const check = (name, fn) => {
    try { fn(); pass++; console.log('PASS', name) }
    catch (e) { fail++; console.error('FAIL', name, e.message) }
  }

  try {
    const db = require('../electron/db.cjs')
    db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-r56-')))
    const api = require('../electron/api.cjs')
    const g = api.itemGroup.list().find(x => x.name === '22K Gold')
    const ring = api.item.save({
      name: 'Ring', item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
    })
    const coin9162 = api.item.save({
      name: '22K Coin 9162', item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_QTY_WT', uom: 'PCS', hsn: '7113', image: '',
    })
    const supplier = api.party.save({ name: 'Coin supplier', party_type: 'SUPPLIER' })
    const cust = api.party.save({ name: 'Named customer', party_type: 'CUSTOMER' })
    const D = '2026-08-10'

    // ── MF-1: Dual refund legs on a single linked return ──
    const [tagId] = api.tagStock.saveBatch({ itemId: ring, rows: [{ gross_wt: 5, purity: 91.6, entry_date: D }] })
    const tagRow = db.get().prepare('SELECT * FROM tag_stock WHERE id = ?').get(tagId)
    const walkInSplit = api.sale.save({
      head: { prefix: 'Service', bill_date: D, party_id: null, party_name: '', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 500 },
      items: [{ tag: tagRow.tag, tag_stock_id: tagId, item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 100, mkg_per_gm: 0 }],
      payments: [{ mode: 'Cash', amount: 150 }, { mode: 'UPI', amount: 350 }],
    })
    const acctBal = (name) => {
      const a = api.reports.dayBook({ from: D, to: D }).accounts.find(x => x.name === name)
      return a ? a.closing : 0
    }

    check('MF1: walk-in split tag can refund ₹150 Cash + ₹350 Bank on one return', () => {
      const cash0 = acctBal('Cash Account'), bank0 = acctBal('Bank Account')
      const r = api.saleReturn.save({
        head: { return_date: D, party_id: null, against_sale_id: walkInSplit.id, gst_pct: 0, refund_cash: 150, refund_bank: 350 },
        items: [{ tag: tagRow.tag, tag_stock_id: tagId, item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6 }],
      })
      const saved = api.saleReturn.read({ id: r.id })
      assert.equal(saved.refund_cash, 150)
      assert.equal(saved.refund_bank, 350)
      assert.equal(saved.refund_amount, 500)
      assert.equal(Math.round((acctBal('Cash Account') - cash0) * 100) / 100, -150)
      assert.equal(Math.round((acctBal('Bank Account') - bank0) * 100) / 100, -350)
      api.saleReturn.remove({ id: r.id })
      assert.equal(Math.round((acctBal('Cash Account') - cash0) * 100) / 100, 0)
      assert.equal(Math.round((acctBal('Bank Account') - bank0) * 100) / 100, 0)
    })

    check('MF1: over-capping cash or bank leg on split return is refused', () => {
      assert.throws(() => api.saleReturn.save({
        head: { return_date: D, party_id: null, against_sale_id: walkInSplit.id, gst_pct: 0, refund_cash: 151, refund_bank: 349 },
        items: [{ tag: tagRow.tag, tag_stock_id: tagId, item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6 }],
      }), /received that way/)
      assert.throws(() => api.saleReturn.save({
        head: { return_date: D, party_id: null, against_sale_id: walkInSplit.id, gst_pct: 0, refund_cash: 149, refund_bank: 351 },
        items: [{ tag: tagRow.tag, tag_stock_id: tagId, item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6 }],
      }), /received that way/)
    })

    check('MF1: partial return caps combined cash+bank at credit and tracks remaining per-leg caps', () => {
      const looseLine = { item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 100, mkg_per_gm: 0 }
      const s = api.sale.save({
        head: { prefix: 'Service', bill_date: D, party_id: cust, party_name: 'Named customer', is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 500 },
        items: [looseLine],
        payments: [{ mode: 'Cash', amount: 150 }, { mode: 'UPI', amount: 350 }],
      })
      const ret2g = { ...looseLine, gross_wt: 2, net_wt: 2 }
      assert.throws(() => api.saleReturn.save({
        head: { return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0, refund_cash: 150, refund_bank: 100 },
        items: [ret2g],
      }), /cannot be more than the return credit/)
      const r1 = api.saleReturn.save({
        head: { return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0, refund_cash: 100, refund_bank: 100 },
        items: [ret2g],
      })
      const q2 = api.saleReturn.quote({
        head: { return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0 },
        items: [{ ...looseLine, gross_wt: 3, net_wt: 3 }],
      })
      assert.equal(q2.max_refund_cash, 50)
      assert.equal(q2.max_refund_bank, 250)

      // Editing r1 restores old caps and applies new legs
      api.saleReturn.save({
        head: { id: r1.id, return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0, refund_cash: 50, refund_bank: 150 },
        items: [ret2g],
      })
      const q2Edit = api.saleReturn.quote({
        head: { return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0 },
        items: [{ ...looseLine, gross_wt: 3, net_wt: 3 }],
      })
      assert.equal(q2Edit.max_refund_cash, 100)
      assert.equal(q2Edit.max_refund_bank, 200)

      // Reversing r1 restores full original per-leg caps
      api.saleReturn.remove({ id: r1.id })
      const qFull = api.saleReturn.quote({
        head: { return_date: D, party_id: cust, against_sale_id: s.id, gst_pct: 0 },
        items: [looseLine],
      })
      assert.equal(qFull.max_refund_cash, 150)
      assert.equal(qFull.max_refund_bank, 350)
    })

    check('MF1: named cash-advance order converted via UPI refunds both ₹100 Cash and ₹400 Bank', () => {
      const ordLine = { item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 100, mkg_per_gm: 0 }
      const o = api.order.save({
        head: { prefix: 'NO', order_date: D, party_id: cust, party_name: 'Named customer', advance_amount: 100, advance_mode: 'Cash', gst_pct: 0 },
        items: [ordLine], urds: [],
      })
      const inv = api.order.toInvoice({ id: o.id, bill_date: D })
      const sd = api.sale.read({ id: inv.id })
      api.sale.save({ head: { ...sd, is_credit: 0, payment_mode: 'UPI', amount_received: sd.total_amount }, items: sd.items, client_key: undefined })
      const q = api.saleReturn.quote({
        head: { return_date: D, party_id: cust, against_sale_id: inv.id, gst_pct: 0 },
        items: [ordLine],
      })
      assert.equal(q.max_refund_cash, 100)
      assert.equal(q.max_refund_bank, Math.round((sd.total_amount - 100) * 100) / 100)
      const ret = api.saleReturn.save({
        head: { return_date: D, party_id: cust, against_sale_id: inv.id, gst_pct: 0, refund_cash: 100, refund_bank: q.max_refund_bank },
        items: [ordLine],
      })
      const saved = api.saleReturn.read({ id: ret.id })
      assert.equal(saved.refund_mode, 'Split')
      assert.equal(saved.refund_cash, 100)
      assert.equal(saved.refund_bank, q.max_refund_bank)
      api.saleReturn.remove({ id: ret.id })
    })

    // ── MF-2: Counted returns (customer cumulative fine + supplier count/weight & stock) ──
    const pur = api.purchase.save({
      head: { prefix: 'PUR', invoice_date: '2026-08-01', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
      items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 4, gross_wt: 32, net_wt: 32, purity: 91.62, rate: 7000, wastage_pct: 0, direction: 'IN' }],
    })
    const coinSale = api.sale.save({
      head: { prefix: 'Service', bill_date: D, party_id: cust, party_name: 'Named customer', is_credit: 1, gst_pct: 0 },
      items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 16, net_wt: 16, purity: 91.62, rate_per_gm: 7500 }],
    })

    check('MF2-customer: two successive 1-pc returns of 2x8g @ 91.62% both succeed and conserve 14.659 g fine', () => {
      const bal = () => api.looseItem.balances().find(x => x.id === coin9162)
      const r1 = api.saleReturn.save({
        head: { return_date: D, party_id: cust, against_sale_id: coinSale.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8 }],
      })
      const r2 = api.saleReturn.save({
        head: { return_date: D, party_id: cust, against_sale_id: coinSale.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8 }],
      })
      const f1 = api.saleReturn.read({ id: r1.id }).items[0].final_wt
      const f2 = api.saleReturn.read({ id: r2.id }).items[0].final_wt
      assert.equal(f1, 7.33)
      assert.equal(f2, 7.329)
      assert.equal(Math.round((f1 + f2) * 1000) / 1000, 14.659)
      assert.equal(bal().balance_qty, 4)
      assert.equal(bal().balance_wt, 32)
    })

    check('MF2-supplier: linked counted purchase return uses Pcs to normalize weights and does not double-deduct untagged fine', () => {
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      // Simulate the renderer sending qty=1 with stale gross_wt=16, net_wt=16 from a 2-pc purchase line
      const pur2 = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 16, net_wt: 16, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const mBefore = api.looseStock.summary({ metal: 'Gold' })
      const pr = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 16, net_wt: 16, purity: 91.6, rate_per_gm: 7000 }],
      })
      const saved = api.purchaseReturn.read({ id: pr.id })
      assert.equal(saved.items[0].qty, 1)
      assert.equal(saved.items[0].net_wt, 8)
      assert.equal(saved.items[0].gross_wt, 8)
      assert.equal(saved.goods_amount, Math.round(8 * 91.6 * 7000 / 99.5 * 100) / 100)
      const mAfter = api.looseStock.summary({ metal: 'Gold' })
      assert.equal(Math.round((mBefore.tagged_fine - mAfter.tagged_fine) * 1000) / 1000, 7.328)
      assert.equal(Math.round((mBefore.loose_fine - mAfter.loose_fine) * 1000) / 1000, 0)
      assert.equal(Math.round((mBefore.total_fine - mAfter.total_fine) * 1000) / 1000, 7.328)
      api.purchaseReturn.remove({ id: pr.id })
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).total_fine, mBefore.total_fine)
      assert.ok(m0)
    })

    check('MF2-supplier: two successive 1-pc returns of 2x8g @ 91.62% conserve 14.659 g fine across both buckets and metal khata', () => {
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const k0 = api.party.metalBalance({ id: supplier }).balance
      const pur3 = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 16, net_wt: 16, purity: 91.62, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const pr1 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur3.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 16, net_wt: 16, purity: 91.62, rate_per_gm: 7000 }],
      })
      const pr2 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur3.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 16, net_wt: 16, purity: 91.62, rate_per_gm: 7000 }],
      })
      const f1 = api.purchaseReturn.read({ id: pr1.id }).items[0].final_wt
      const f2 = api.purchaseReturn.read({ id: pr2.id }).items[0].final_wt
      assert.equal(f1, 7.33)
      assert.equal(f2, 7.329)
      const mAfter = api.looseStock.summary({ metal: 'Gold' })
      assert.equal(mAfter.tagged_fine, m0.tagged_fine)
      assert.equal(mAfter.loose_fine, m0.loose_fine)
      assert.equal(mAfter.total_fine, m0.total_fine)
      assert.equal(api.party.metalBalance({ id: supplier }).balance, k0)
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur3.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.62, rate_per_gm: 7000 }],
      }), /exceeds what remains/)
      api.purchaseReturn.remove({ id: pr2.id })
      assert.equal(Math.round((api.looseStock.summary({ metal: 'Gold' }).tagged_fine - m0.tagged_fine) * 1000) / 1000, 7.329)
    })

    // ── MF-3: Day Book keeps bank refunds out of Cash column ──
    check('MF3: Day Book separates cash refunds from bank refunds while keeping full credit note total', () => {
      const D3 = '2026-08-15'
      const l = { item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 100, mkg_per_gm: 0 }
      const sCash = api.sale.save({ head: { prefix: 'Service', bill_date: D3, party_id: null, is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 500 }, items: [{ ...l, gross_wt: 5, net_wt: 5 }] })
      const sUpi = api.sale.save({ head: { prefix: 'Service', bill_date: D3, party_id: null, is_credit: 0, payment_mode: 'UPI', gst_pct: 0, amount_received: 1000 }, items: [l] })
      const sSplit = api.sale.save({ head: { prefix: 'Service', bill_date: D3, party_id: null, is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 500 }, items: [{ ...l, gross_wt: 5, net_wt: 5 }], payments: [{ mode: 'Cash', amount: 150 }, { mode: 'UPI', amount: 350 }] })
      api.saleReturn.save({ head: { return_date: D3, party_id: null, against_sale_id: sCash.id, gst_pct: 0, refund_amount: 500, refund_mode: 'Cash' }, items: [{ ...l, gross_wt: 5, net_wt: 5 }] })
      const rBank = api.saleReturn.save({ head: { return_date: D3, party_id: null, against_sale_id: sUpi.id, gst_pct: 0, refund_amount: 1000, refund_mode: 'Bank' }, items: [l] })
      api.saleReturn.save({ head: { return_date: D3, party_id: null, against_sale_id: sSplit.id, gst_pct: 0, refund_cash: 150, refund_bank: 350 }, items: [{ ...l, gross_wt: 5, net_wt: 5 }] })

      const dbk = api.reports.dayBook({ from: D3, to: D3 })
      assert.equal(dbk.sales_return.amt, 2000)
      assert.equal(dbk.sales_return.refunded_cash, 650)
      assert.equal(dbk.sales_return.refunded_bank, 1350)
      assert.equal(dbk.sales_return.refunded, 2000)

      // Legacy row compatibility: refund_cash=0, refund_bank=0 with refund_mode='Bank', refund_amount=1000
      db.get().prepare(`UPDATE sale_return SET refund_cash = 0, refund_bank = 0 WHERE id = ?`).run(rBank.id)
      const legacyRead = api.saleReturn.read({ id: rBank.id })
      assert.equal(legacyRead.refund_cash, 0)
      assert.equal(legacyRead.refund_bank, 1000)
      const dbkLegacy = api.reports.dayBook({ from: D3, to: D3 })
      assert.equal(dbkLegacy.sales_return.refunded_cash, 650)
      assert.equal(dbkLegacy.sales_return.refunded_bank, 1350)
    })

    check('MF2-supplier: purchaseReturn.quote matches saved debit note (16.001 g -> 8.001 g then 8.000 g @ 91.6%, plus wastage_pct)', () => {
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const purOdd = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 16.001, net_wt: 16.001, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const q1 = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purOdd.id, gst_pct: 3 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 16.001, net_wt: 16.001, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(q1.lines[0].gross_wt, 8.001)
      assert.equal(q1.lines[0].net_wt, 8.001)
      assert.equal(q1.goods_amount, 51560.21)
      const r1 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purOdd.id, gst_pct: 3 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 16.001, net_wt: 16.001, purity: 91.6, rate_per_gm: 7000 }],
      })
      const s1 = api.purchaseReturn.read({ id: r1.id })
      assert.equal(s1.items[0].gross_wt, q1.lines[0].gross_wt)
      assert.equal(s1.items[0].net_wt, q1.lines[0].net_wt)
      assert.equal(s1.goods_amount, q1.goods_amount)
      assert.equal(s1.total_amount, q1.total_amount)

      const q2 = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purOdd.id, gst_pct: 3 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8.001, net_wt: 8.001, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(q2.lines[0].gross_wt, 8)
      assert.equal(q2.lines[0].net_wt, 8)
      assert.equal(q2.goods_amount, 51553.77)
      const r2 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purOdd.id, gst_pct: 3 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8.001, net_wt: 8.001, purity: 91.6, rate_per_gm: 7000 }],
      })
      const s2 = api.purchaseReturn.read({ id: r2.id })
      assert.equal(s2.items[0].gross_wt, 8)
      assert.equal(s2.items[0].net_wt, 8)
      assert.equal(s2.goods_amount, 51553.77)
      assert.equal(s2.total_amount, q2.total_amount)
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).total_fine, m0.total_fine)

      // Wastage % from original purchase is honored on quote & save even if caller omits it
      const purW = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 10, net_wt: 10, purity: 91.6, wastage_pct: 2, rate: 7000, direction: 'IN' }],
      })
      const qW = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purW.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(qW.lines[0].wastage_pct, 2)
      assert.equal(qW.goods_amount, Math.round(10 * 93.6 * 7000 / 99.5 * 100) / 100)
      const rW = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purW.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(api.purchaseReturn.read({ id: rW.id }).goods_amount, qW.goods_amount)

      // Unlinked counted purchase return requires non-zero weight
      assert.throws(() => api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 0, net_wt: 0, purity: 91.6, rate_per_gm: 7000 }],
      }), /enter both pieces and weight/)
    })

    check('MF2-supplier: historical 1pc/16g return with duplicate untagged deduction is flagged, requires owner reconcile, and then lets 2nd piece return cleanly', () => {
      const { session } = require('../electron/auth.cjs')
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const k0 = api.party.metalBalance({ id: supplier }).balance
      const purHist = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 16, net_wt: 16, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const histPur = api.purchase.read({ id: purHist.id })
      // Simulate pre-R5.6 (5a5aaf3) 1 pc / 16 g return + duplicate untagged loose_stock deduction
      const oldGoods = Math.round(16 * 91.6 * 7000 / 99.5 * 100) / 100
      const oldFine = 14.656
      const histId = db.get().prepare(
        `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
         against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
         VALUES ('PR', 'PR-HIST-1', '', '2026-08-06', ?, 'Coin supplier', 'Gold', ?, ?, 'Pre-R5.6 return', ?, 0, 0, ?, ?, 0)`
      ).run(supplier, purHist.id, histPur.invoice_no, oldGoods, oldGoods, oldGoods).lastInsertRowid
      db.get().prepare(
        `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
         purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
         VALUES (?, 1, ?, '22K Coin 9162', 1, 16, 0, 16, 91.6, ?, 7000, ?, NULL)`
      ).run(histId, coin9162, oldFine, oldGoods)
      db.get().prepare(
        `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
         VALUES (?, 16, 1, 7000, ?, 'PURRET', ?, 'PR-HIST-1', 'OUT', '2026-08-06')`
      ).run(coin9162, oldGoods, histId)
      db.get().prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
         VALUES ('Gold', 16, 16, ?, 'PURRET', ?, 'PR-HIST-1', 'OUT', 1, '2026-08-06')`
      ).run(oldFine, histId)
      db.get().prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
         VALUES ('Gold', 16, 16, ?, 'PURRET', ?, 'PR-HIST-1', 'OUT', 0, '2026-08-06')`
      ).run(oldFine, histId)
      db.get().prepare(
        `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, debit, credit)
         VALUES ('2026-08-06', ?, 'PURRET', ?, 'PR-HIST-1', 'Purchase Return', ?, 0)`
      ).run(supplier, histId, oldGoods)
      db.get().prepare(
        `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no, particulars, fine_in, fine_out)
         VALUES ('2026-08-06', ?, 'Gold', 'PURRET', ?, 'PR-HIST-1', 'Purchase Return', 0, ?)`
      ).run(supplier, histId, oldFine)

      const listRow = api.purchaseReturn.list({ from: '2026-08-01', to: '2026-08-31' }).find(x => x.id === histId)
      assert.equal(listRow.needs_reconcile, 1)
      assert.equal(api.purchaseReturn.read({ id: histId }).needs_reconcile, 1)

      // Attempting 2nd piece before reconcile produces clear owner-reconcile guidance
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purHist.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /Reconcile the earlier purchase return as owner/)

      // Non-owner cannot reconcile
      session.set({ username: 'mgr', role: 'manager' })
      assert.throws(() => api.purchaseReturn.reconcile({ id: histId }), /restricted to an authorised role/)

      // Closed Daily Closing date blocks reconcile until reopened
      session.set({ username: 'admin', role: 'owner' })
      db.get().prepare(
        `INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-06', 'LOCKED', 'admin')`
      ).run()
      assert.throws(() => api.purchaseReturn.reconcile({ id: histId }), /closed in Daily Closing/)
      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-06'`).run()

      // Owner reconcile fixes weights, clears duplicate untagged deduction, and audits
      const rec = api.purchaseReturn.reconcile({ id: histId })
      assert.equal(rec.needs_reconcile, 0)
      assert.equal(rec.after.needs_reconcile, 0)
      assert.equal(rec.after.items[0].gross_wt, 8)
      assert.equal(rec.after.items[0].net_wt, 8)
      assert.equal(rec.after.items[0].final_wt, 7.328)
      const untaggedAfter = db.get().prepare(
        `SELECT COUNT(*) c FROM loose_stock WHERE doc_type = 'PURRET' AND doc_id = ? AND is_tagged = 0`
      ).get(histId).c
      assert.equal(untaggedAfter, 0)
      const auditRow = db.get().prepare(
        `SELECT * FROM audit_event WHERE operation = 'reconcile' AND entity = 'purchase_return' AND entity_id = ?`
      ).get(histId)
      assert.ok(auditRow && auditRow.actor === 'admin')
      assert.equal(JSON.parse(auditRow.before_json).items[0].net_wt, 16)
      assert.equal(JSON.parse(auditRow.after_json).items[0].net_wt, 8)
      session.clear()

      // Now returning the 2nd piece succeeds and conserves everything cleanly
      const pr2 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purHist.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      const saved2 = api.purchaseReturn.read({ id: pr2.id })
      assert.equal(saved2.items[0].net_wt, 8)
      assert.equal(saved2.items[0].final_wt, 7.328)
      assert.equal(saved2.needs_reconcile, 0)
      const mAfter = api.looseStock.summary({ metal: 'Gold' })
      assert.equal(mAfter.tagged_fine, m0.tagged_fine)
      assert.equal(mAfter.loose_fine, m0.loose_fine)
      assert.equal(mAfter.total_fine, m0.total_fine)
      assert.equal(api.party.metalBalance({ id: supplier }).balance, k0)
    })

    check('MF2-supplier: coupled 2x (1pc/12g) historical returns on 3pc/24g purchase reconcile together to 8g/8g, respect closing lock on later date, and 3rd pc returns cleanly', () => {
      const { session } = require('../electron/auth.cjs')
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const k0 = api.party.metalBalance({ id: supplier }).balance
      const pur3x = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const pur3Row = api.purchase.read({ id: pur3x.id })
      const insertHist = (no, dt) => {
        const goods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100
        const fine = 10.992
        const rid = db.get().prepare(
          `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
           against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
           VALUES ('PR', ?, '', ?, ?, 'Coin supplier', 'Gold', ?, ?, 'Pre-R5.6', ?, 0, 0, ?, ?, 0)`
        ).run(no, dt, supplier, pur3x.id, pur3Row.invoice_no, goods, goods, goods).lastInsertRowid
        db.get().prepare(
          `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
           purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
           VALUES (?, 1, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, NULL)`
        ).run(rid, coin9162, fine, goods)
        db.get().prepare(
          `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
           VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, ?, 'OUT', ?)`
        ).run(coin9162, goods, rid, no, dt)
        for (const isTagged of [1, 0]) {
          db.get().prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
             VALUES ('Gold', 12, 12, ?, 'PURRET', ?, ?, 'OUT', ?, ?)`
          ).run(fine, rid, no, isTagged, dt)
        }
        db.get().prepare(
          `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, debit, credit)
           VALUES (?, ?, 'PURRET', ?, ?, 'Purchase Return', ?, 0)`
        ).run(dt, supplier, rid, no, goods)
        db.get().prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no, particulars, fine_in, fine_out)
           VALUES (?, ?, 'Gold', 'PURRET', ?, ?, 'Purchase Return', 0, ?)`
        ).run(dt, supplier, rid, no, fine)
        return rid
      }
      const histA = insertHist('PR-COUPLE-1', '2026-08-06')
      const histB = insertHist('PR-COUPLE-2', '2026-08-07')
      assert.equal(api.purchaseReturn.read({ id: histA }).needs_reconcile, 1)
      assert.equal(api.purchaseReturn.read({ id: histB }).needs_reconcile, 1)
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur3x.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /Reconcile the earlier purchase return as owner/)

      // Closing lock on histB's date blocks reconciling histA atomically
      session.set({ username: 'admin', role: 'owner' })
      db.get().prepare(`INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-07', 'LOCKED', 'admin')`).run()
      assert.throws(() => api.purchaseReturn.reconcile({ id: histA }), /closed in Daily Closing/)
      assert.equal(api.purchaseReturn.read({ id: histA }).items[0].net_wt, 12)
      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-07'`).run()

      // Owner reconcile fixes BOTH histA and histB to 8 g / ₹51,553.77 in one transaction
      const rec = api.purchaseReturn.reconcile({ id: histA })
      assert.equal(rec.needs_reconcile, 0)
      assert.deepEqual(rec.reconciled_ids, [histA, histB])
      for (const hid of [histA, histB]) {
        const rd = api.purchaseReturn.read({ id: hid })
        assert.equal(rd.needs_reconcile, 0)
        assert.equal(rd.items[0].gross_wt, 8)
        assert.equal(rd.items[0].net_wt, 8)
        assert.equal(rd.items[0].final_wt, 7.328)
        assert.equal(rd.goods_amount, 51553.77)
        assert.equal(db.get().prepare(`SELECT COUNT(*) c FROM loose_stock WHERE doc_type='PURRET' AND doc_id=? AND is_tagged=0`).get(hid).c, 0)
        assert.ok(db.get().prepare(`SELECT id FROM audit_event WHERE operation='reconcile' AND entity='purchase_return' AND entity_id=?`).get(hid))
      }
      session.clear()

      const pr3 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: pur3x.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      const rd3 = api.purchaseReturn.read({ id: pr3.id })
      assert.equal(rd3.items[0].net_wt, 8)
      assert.equal(rd3.goods_amount, 51553.77)
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).tagged_fine, m0.tagged_fine)
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).loose_fine, m0.loose_fine)
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).total_fine, m0.total_fine)
      assert.equal(api.party.metalBalance({ id: supplier }).balance, k0)
    })

    check('MF2-supplier: unlinked 4-decimal weights (8.0014 / 0.0013 / 8.0001) quote, save, and post identically at 3 decimals', () => {
      const line4 = { item_id: ring, item_name: 'Ring', qty: 0, gross_wt: 8.0014, stone_wt: 0.0013, net_wt: 8.0001, purity: 91.6, rate_per_gm: 7000 }
      const q = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_pct: 3 },
        items: [line4],
      })
      assert.equal(q.lines[0].gross_wt, 8.001)
      assert.equal(q.lines[0].stone_wt, 0.001)
      assert.equal(q.lines[0].net_wt, 8)
      assert.equal(q.goods_amount, 51553.77)
      const r = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_pct: 3 },
        items: [line4],
      })
      const saved = api.purchaseReturn.read({ id: r.id })
      assert.equal(saved.items[0].gross_wt, 8.001)
      assert.equal(saved.items[0].stone_wt, 0.001)
      assert.equal(saved.items[0].net_wt, 8)
      assert.equal(saved.goods_amount, q.goods_amount)
      assert.equal(saved.total_amount, q.total_amount)
      const ls = db.get().prepare(`SELECT gross_wt, net_wt, fine_wt FROM loose_stock WHERE doc_type = 'PURRET' AND doc_id = ?`).get(r.id)
      assert.equal(ls.gross_wt, 8.001)
      assert.equal(ls.net_wt, 8)
      assert.equal(ls.fine_wt, 7.328)
      api.purchaseReturn.remove({ id: r.id })
    })

    check('MF2-supplier: single flagged 1pc/12g return on 3pc/24g purchase blocks quote/save of 2nd pc until owner reconciles, while independent line stays untouched', () => {
      const { session } = require('../electron/auth.cjs')
      const coinOther = api.item.save({
        name: '22K Coin Other', item_type_id: g.item_type_id, item_group_id: g.id,
        design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_QTY_WT', uom: 'PCS', hsn: '7113', image: '',
      })
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const purMixed = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
          { item_id: coinOther, item_name: '22K Coin Other', qty: 2, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
        ],
      })
      const purRow = api.purchase.read({ id: purMixed.id })
      // Clean return on independent line coinOther (1 pc / 5 g) on a locked date
      const prOther = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: '2026-08-08', party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purMixed.id, gst_pct: 0 },
        items: [{ item_id: coinOther, item_name: '22K Coin Other', qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      })
      db.get().prepare(`INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-08', 'LOCKED', 'admin')`).run()

      // Historical 1 pc / 12 g return on coin9162 (non-zero remaining weight, still flagged)
      const oldGoods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100
      const oldFine = 10.992
      const histId = db.get().prepare(
        `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
         against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
         VALUES ('PR', 'PR-ONE-12G', '', '2026-08-06', ?, 'Coin supplier', 'Gold', ?, ?, 'Pre-R5.6', ?, 0, 0, ?, ?, 0)`
      ).run(supplier, purMixed.id, purRow.invoice_no, oldGoods, oldGoods, oldGoods).lastInsertRowid
      db.get().prepare(
        `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
         purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
         VALUES (?, 1, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, NULL)`
      ).run(histId, coin9162, oldFine, oldGoods)
      db.get().prepare(
        `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
         VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, 'PR-ONE-12G', 'OUT', '2026-08-06')`
      ).run(coin9162, oldGoods, histId)
      for (const isTagged of [1, 0]) {
        db.get().prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
           VALUES ('Gold', 12, 12, ?, 'PURRET', ?, 'PR-ONE-12G', 'OUT', ?, '2026-08-06')`
        ).run(oldFine, histId, isTagged)
      }
      db.get().prepare(
        `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, debit, credit)
         VALUES ('2026-08-06', ?, 'PURRET', ?, 'PR-ONE-12G', 'Purchase Return', ?, 0)`
      ).run(supplier, histId, oldGoods)
      db.get().prepare(
        `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no, particulars, fine_in, fine_out)
         VALUES ('2026-08-06', ?, 'Gold', 'PURRET', ?, 'PR-ONE-12G', 'Purchase Return', 0, ?)`
      ).run(supplier, histId, oldFine)

      // Both quote AND save on coin9162 MUST refuse instead of posting 4 g / ₹25,776.88
      for (const fn of [api.purchaseReturn.quote, api.purchaseReturn.save]) {
        assert.throws(() => fn({
          head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purMixed.id, gst_pct: 0 },
          items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
        }), /needs reconciliation first/)
      }
      // Payload _reconcile flag cannot bypass save guard
      assert.throws(() => api.purchaseReturn.save({
        _reconcile: true,
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purMixed.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /needs reconciliation first/)

      // Owner reconcile fixes histId without touching independent prOther (even though 2026-08-08 is locked)
      session.set({ username: 'admin', role: 'owner' })
      const rec = api.purchaseReturn.reconcile({ id: histId })
      assert.deepEqual(rec.reconciled_ids, [histId])
      assert.equal(rec.after.items[0].net_wt, 8)
      assert.equal(rec.after.goods_amount, 51553.77)
      session.clear()

      // Now 2nd piece quotes & saves at 8 g / ₹51,553.77 (not 4 g / ₹25,776.88)
      const q2 = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purMixed.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(q2.lines[0].net_wt, 8)
      assert.equal(q2.goods_amount, 51553.77)
      const pr2 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purMixed.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(api.purchaseReturn.read({ id: pr2.id }).goods_amount, 51553.77)
      assert.equal(prOther.id > 0, true)
      assert.ok(m0)
      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-08'`).run()
    })

    check('MF2-supplier: ambiguous NULL-line legacy return on purchase with two lines of same counted item blocks both lines until owner attributes & reconciles, scoping out locked sibling line', () => {
      const { session } = require('../electron/auth.cjs')
      const purDup = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
        ],
      })
      const purRow = api.purchase.read({ id: purDup.id })

      // Clean explicit return on line 2 (1 pc / 5 g) sitting on a locked date
      const prLine2 = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: '2026-08-12', party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 2, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      })
      db.get().prepare(`INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-12', 'LOCKED', 'admin')`).run()

      // Historical 1 pc / 12 g return with purchase_line_no = NULL + duplicate untagged deduction
      const oldGoods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100
      const oldFine = 10.992
      const dupHistId = db.get().prepare(
        `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
         against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
         VALUES ('PR', 'PR-DUP-ITEM', '', '2026-08-10', ?, 'Coin supplier', 'Gold', ?, ?, 'Pre-R5.6', ?, 0, 0, ?, ?, 0)`
      ).run(supplier, purDup.id, purRow.invoice_no, oldGoods, oldGoods, oldGoods).lastInsertRowid
      db.get().prepare(
        `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
         purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
         VALUES (?, 1, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, NULL)`
      ).run(dupHistId, coin9162, oldFine, oldGoods)
      db.get().prepare(
        `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
         VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, 'PR-DUP-ITEM', 'OUT', '2026-08-10')`
      ).run(coin9162, oldGoods, dupHistId)
      for (const isTagged of [1, 0]) {
        db.get().prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
           VALUES ('Gold', 12, 12, ?, 'PURRET', ?, 'PR-DUP-ITEM', 'OUT', ?, '2026-08-10')`
        ).run(oldFine, dupHistId, isTagged)
      }
      db.get().prepare(
        `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, debit, credit)
         VALUES ('2026-08-10', ?, 'PURRET', ?, 'PR-DUP-ITEM', 'Purchase Return', ?, 0)`
      ).run(supplier, dupHistId, oldGoods)
      db.get().prepare(
        `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no, particulars, fine_in, fine_out)
         VALUES ('2026-08-10', ?, 'Gold', 'PURRET', ?, 'PR-DUP-ITEM', 'Purchase Return', 0, ?)`
      ).run(supplier, dupHistId, oldFine)

      assert.equal(api.purchaseReturn.read({ id: dupHistId }).needs_reconcile, 1)

      // Both candidate lines (#1 and #2) must refuse quote, save, and _reconcile bypass until attributed & reconciled
      for (const pLineNo of [1, 2]) {
        for (const fn of [api.purchaseReturn.quote, api.purchaseReturn.save]) {
          assert.throws(() => fn({
            head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
            items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: pLineNo, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
          }), /matches multiple lines/)
        }
        assert.throws(() => api.purchaseReturn.save({
          _reconcile: true,
          head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
          items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: pLineNo, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
        }), /matches multiple lines/)
      }

      // Manager cannot view reconcilePlan or reconcile
      session.set({ username: 'mgr', role: 'manager' })
      assert.throws(() => api.purchaseReturn.reconcilePlan({ id: dupHistId }), /authorised role/)
      assert.throws(() => api.purchaseReturn.reconcile({ id: dupHistId, attributions: { 1: 1 } }), /authorised role/)

      // Owner reconcilePlan reports ambiguity; unattributed reconcile refuses cleanly
      session.set({ username: 'admin', role: 'owner' })
      const plan0 = api.purchaseReturn.reconcilePlan({ id: dupHistId })
      assert.equal(plan0.ambiguous_lines.length, 1)
      assert.deepEqual(plan0.ambiguous_lines[0].candidates.map((c) => c.purchase_line_no), [1, 2])
      assert.throws(() => api.purchaseReturn.reconcile({ id: dupHistId }), /matches multiple lines/)

      // Attributing dupHistId line 1 -> purchase line #1 excludes locked prLine2 (#2) from plan & rebuild
      const attrs = [{ return_id: dupHistId, line_no: 1, purchase_line_no: 1 }]
      const plan1 = api.purchaseReturn.reconcilePlan({ id: dupHistId, attributions: attrs })
      assert.equal(plan1.ambiguous_lines.length, 0)
      assert.deepEqual(plan1.affected.map((a) => a.id), [dupHistId])
      assert.equal(plan1.affected[0].is_locked, 0)

      const rec = api.purchaseReturn.reconcile({ id: dupHistId, attributions: attrs })
      assert.deepEqual(rec.reconciled_ids, [dupHistId])
      assert.equal(rec.needs_reconcile, 0)
      assert.equal(rec.before.items[0].purchase_line_no, null)
      assert.equal(rec.after.items[0].purchase_line_no, 1)
      assert.equal(rec.after.items[0].net_wt, 8)
      assert.equal(rec.after.goods_amount, 51553.77)

      const auditEv = db.get().prepare(
        `SELECT * FROM audit_event WHERE entity = 'purchase_return' AND entity_id = ? AND operation = 'reconcile' ORDER BY id DESC LIMIT 1`
      ).get(dupHistId)
      assert.ok(auditEv)
      assert.equal(JSON.parse(auditEv.before_json).items[0].purchase_line_no, null)
      assert.equal(JSON.parse(auditEv.after_json).items[0].purchase_line_no, 1)
      session.clear()

      // Remaining pieces on line #1 (2 pc -> 16 g) and line #2 (1 pc -> 5 g) both return accurately; excess refused
      const r1Rem = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 2, gross_wt: 16, net_wt: 16, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(api.purchaseReturn.read({ id: r1Rem.id }).items[0].net_wt, 16)
      const r2Rem = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 2, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(api.purchaseReturn.read({ id: r2Rem.id }).items[0].net_wt, 5)
      assert.equal(prLine2.id > 0, true)
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /exceeds what remains/)
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 2, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      }), /exceeds what remains/)

      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-12'`).run()
    })

    check('MF2-supplier: two NULL-line rows on same legacy debit note attributed to same purchase line #1 rebuild cumulatively (8 g + 8 g), leave locked sibling untouched, and allow 3rd pc', () => {
      const { session } = require('../electron/auth.cjs')
      const m0 = api.looseStock.summary({ metal: 'Gold' })
      const k0 = api.party.metalBalance({ id: supplier }).balance
      const purDup2 = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
        ],
      })
      const purRow = api.purchase.read({ id: purDup2.id })

      // Clean explicit return on line 2 (1 pc / 5 g) locked in Daily Closing
      const prSib = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: '2026-08-13', party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 2, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      })
      db.get().prepare(`INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-13', 'LOCKED', 'admin')`).run()

      // Historical debit note with TWO 1 pc / 12 g rows intended for line #1, both with purchase_line_no = NULL
      const rowGoods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100
      const totalOldGoods = Math.round(rowGoods * 2 * 100) / 100
      const rowFine = 10.992
      const sameHistId = db.get().prepare(
        `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
         against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
         VALUES ('PR', 'PR-SAME-LINE', '', '2026-08-10', ?, 'Coin supplier', 'Gold', ?, ?, 'Pre-R5.6', ?, 0, 0, ?, ?, 0)`
      ).run(supplier, purDup2.id, purRow.invoice_no, totalOldGoods, totalOldGoods, totalOldGoods).lastInsertRowid
      for (const lno of [1, 2]) {
        db.get().prepare(
          `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
           purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
           VALUES (?, ?, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, NULL)`
        ).run(sameHistId, lno, coin9162, rowFine, rowGoods)
        db.get().prepare(
          `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
           VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, 'PR-SAME-LINE', 'OUT', '2026-08-10')`
        ).run(coin9162, rowGoods, sameHistId)
        db.get().prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
           VALUES ('Gold', 12, 12, ?, 'PURRET', ?, 'PR-SAME-LINE', 'OUT', 1, '2026-08-10')`
        ).run(rowFine, sameHistId)
      }
      db.get().prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
         VALUES ('Gold', 24, 24, ?, 'PURRET', ?, 'PR-SAME-LINE', 'OUT', 0, '2026-08-10')`
      ).run(rowFine * 2, sameHistId)
      db.get().prepare(
        `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, debit, credit)
         VALUES ('2026-08-10', ?, 'PURRET', ?, 'PR-SAME-LINE', 'Purchase Return', ?, 0)`
      ).run(supplier, sameHistId, totalOldGoods)
      db.get().prepare(
        `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no, particulars, fine_in, fine_out)
         VALUES ('2026-08-10', ?, 'Gold', 'PURRET', ?, 'PR-SAME-LINE', 'Purchase Return', 0, ?)`
      ).run(supplier, sameHistId, rowFine * 2)

      assert.equal(api.purchaseReturn.read({ id: sameHistId }).needs_reconcile, 1)
      session.set({ username: 'admin', role: 'owner' })
      const planAmb = api.purchaseReturn.reconcilePlan({ id: sameHistId })
      assert.equal(planAmb.ambiguous_lines.length, 2)

      const attrs = [
        { return_id: sameHistId, line_no: 1, purchase_line_no: 1 },
        { return_id: sameHistId, line_no: 2, purchase_line_no: 1 },
      ]
      const planReady = api.purchaseReturn.reconcilePlan({ id: sameHistId, attributions: attrs })
      assert.equal(planReady.ambiguous_lines.length, 0)
      assert.equal(planReady.validation_error, '')
      assert.deepEqual(planReady.affected.map((a) => a.id), [sameHistId])
      assert.equal(planReady.affected[0].is_locked, 0)

      const rec = api.purchaseReturn.reconcile({ id: sameHistId, attributions: attrs })
      assert.equal(rec.needs_reconcile, 0)
      assert.deepEqual(rec.reconciled_ids, [sameHistId])
      assert.equal(rec.after.items.length, 2)
      for (const it of rec.after.items) {
        assert.equal(it.purchase_line_no, 1)
        assert.equal(it.gross_wt, 8)
        assert.equal(it.net_wt, 8)
        assert.equal(it.final_wt, 7.328)
        assert.equal(it.total_amount, 51553.77)
      }
      assert.equal(rec.after.goods_amount, 103107.54)
      assert.equal(db.get().prepare(`SELECT COUNT(*) c FROM loose_stock WHERE doc_type='PURRET' AND doc_id=? AND is_tagged=0`).get(sameHistId).c, 0)
      assert.equal(api.purchaseReturn.read({ id: prSib.id }).items[0].net_wt, 5)
      session.clear()

      // 3rd piece on #1 and 2nd piece on #2 both quote & save at exact residual weights (8 g and 5 g); excess refused
      const q3 = api.purchaseReturn.quote({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(q3.lines[0].net_wt, 8)
      assert.equal(q3.goods_amount, 51553.77)
      api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 2, qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purDup2.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /exceeds what remains/)
      assert.equal(api.looseStock.summary({ metal: 'Gold' }).total_fine, m0.total_fine)
      assert.equal(api.party.metalBalance({ id: supplier }).balance, k0)
      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-13'`).run()
    })

    check('MF2-supplier: anonymous cash-settled legacy debit note (received ₹77,330.65 vs ₹51,553.77) surfaces settlement workflow, respects closing lock, preserves received_amount, balances Trial Balance & Cash/Bank Book, and supports SUPPLIER attribution', () => {
      const { session } = require('../electron/auth.cjs')
      const cashAccId = db.get().prepare(`SELECT id FROM account WHERE name = 'Cash Account'`).get().id
      const bankAccId = db.get().prepare(`SELECT id FROM account WHERE name = 'Bank Account'`).get().id
      const purAnon = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-08-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
          { item_id: coin9162, item_name: '22K Coin 9162', qty: 2, gross_wt: 10, net_wt: 10, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' },
        ],
      })
      const purRow = api.purchase.read({ id: purAnon.id })
      const tbBaselineDiff = api.reports.trialBalance({ to: '2026-08-31' }).difference

      const insertAnonHist = (no, dt) => {
        const oldGoods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100 // 77330.65
        const oldFine = 10.992
        const rid = db.get().prepare(
          `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
           against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
           VALUES ('PR', ?, '', ?, NULL, '', 'Gold', ?, ?, 'Pre-R5.6 cash return', ?, 0, 0, ?, ?, ?)`
        ).run(no, dt, purAnon.id, purRow.invoice_no, oldGoods, oldGoods, oldGoods, oldGoods).lastInsertRowid
        db.get().prepare(
          `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
           purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
           VALUES (?, 1, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, NULL)`
        ).run(rid, coin9162, oldFine, oldGoods)
        db.get().prepare(
          `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
           VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, ?, 'OUT', ?)`
        ).run(coin9162, oldGoods, rid, no, dt)
        for (const isTagged of [1, 0]) {
          db.get().prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
             VALUES ('Gold', 12, 12, ?, 'PURRET', ?, ?, 'OUT', ?, ?)`
          ).run(oldFine, rid, no, isTagged, dt)
        }
        db.get().prepare(
          `INSERT INTO ledger_entry (entry_date, account_id, doc_type, doc_id, doc_no, particulars, debit, credit)
           VALUES (?, ?, 'PURRET', ?, ?, 'Purchase Return', ?, 0)`
        ).run(dt, cashAccId, rid, no, oldGoods)
        return rid
      }

      const anonBankId = insertAnonHist('PR-ANON-BANK', '2026-08-10')
      const attrsBank = [{ return_id: anonBankId, line_no: 1, purchase_line_no: 1 }]

      session.set({ username: 'admin', role: 'owner' })
      const planBank = api.purchaseReturn.reconcilePlan({ id: anonBankId, attributions: attrsBank })
      assert.equal(planBank.ambiguous_lines.length, 0)
      assert.equal(planBank.settlement_needed.length, 1)
      assert.equal(planBank.settlement_needed[0].received_amount, 77330.65)
      assert.equal(planBank.settlement_needed[0].corrected_total, 51553.77)
      assert.equal(planBank.settlement_needed[0].difference, 25776.88)
      assert.equal(planBank.settlement_needed[0].suggested_party_id, supplier)

      // Un-settled reconcile refuses atomically and preserves original note, cash ledger and stock
      assert.throws(() => api.purchaseReturn.reconcile({ id: anonBankId, attributions: attrsBank }), /Choose how to settle/)
      assert.equal(api.purchaseReturn.read({ id: anonBankId }).total_amount, 77330.65)
      assert.equal(api.purchaseReturn.read({ id: anonBankId }).received_amount, 77330.65)

      // Locked settlement_date refuses upfront and preserves everything
      db.get().prepare(`INSERT INTO closing_session (business_date, status, approved_by) VALUES ('2026-08-14', 'LOCKED', 'admin')`).run()
      const planLockedSettle = api.purchaseReturn.reconcilePlan({
        id: anonBankId, attributions: attrsBank,
        settlements: { return_id: anonBankId, mode: 'BANK', settlement_date: '2026-08-14' },
      })
      assert.equal(planLockedSettle.settlement_needed[0].settlement_date_locked, 1)
      assert.throws(() => api.purchaseReturn.reconcile({
        id: anonBankId, attributions: attrsBank,
        settlements: { return_id: anonBankId, mode: 'BANK', settlement_date: '2026-08-14' },
      }), /closed in Daily Closing/)
      assert.equal(api.purchaseReturn.read({ id: anonBankId }).total_amount, 77330.65)
      db.get().prepare(`DELETE FROM closing_session WHERE business_date = '2026-08-14'`).run()

      // Reopen settlement_date -> BANK refund succeeds, preserves received_amount = 77330.65, posts ₹25,776.88 Credit on Bank Account
      const recBank = api.purchaseReturn.reconcile({
        id: anonBankId, attributions: attrsBank,
        settlements: { return_id: anonBankId, mode: 'BANK', settlement_date: '2026-08-14' },
      })
      assert.equal(recBank.needs_reconcile, 0)
      assert.equal(recBank.after.party_id, null)
      assert.equal(recBank.after.received_amount, 77330.65)
      assert.equal(recBank.after.total_amount, 51553.77)
      assert.equal(recBank.after.items[0].net_wt, 8)
      assert.equal(recBank.after.items[0].purchase_line_no, 1)

      const bankEntries = db.get().prepare(
        `SELECT entry_date, account_id, particulars, debit, credit FROM ledger_entry WHERE doc_type = 'PURRET' AND doc_id = ? ORDER BY id`
      ).all(anonBankId)
      assert.equal(bankEntries.length, 2)
      assert.equal(bankEntries[0].account_id, cashAccId)
      assert.equal(bankEntries[0].debit, 77330.65)
      assert.equal(bankEntries[1].account_id, bankAccId)
      assert.equal(bankEntries[1].entry_date, '2026-08-14')
      assert.equal(bankEntries[1].credit, 25776.88)

      const auditBank = db.get().prepare(
        `SELECT * FROM audit_event WHERE entity = 'purchase_return' AND entity_id = ? AND operation = 'reconcile' ORDER BY id DESC LIMIT 1`
      ).get(anonBankId)
      assert.ok(auditBank)
      assert.equal(JSON.parse(auditBank.after_json).received_amount, 77330.65)
      assert.equal(JSON.parse(auditBank.after_json).settlement.mode, 'BANK')
      assert.equal(JSON.parse(auditBank.after_json).ledger_entries.length, 2)
      assert.equal(api.reports.trialBalance({ to: '2026-08-31' }).difference, tbBaselineDiff)

      const cashBk = api.reports.cashBook({ from: '2026-08-01', to: '2026-08-31', account: 'Cash Account' })
      const bankBk = api.reports.cashBook({ from: '2026-08-01', to: '2026-08-31', account: 'Bank Account' })
      assert.ok(cashBk.rows.some((r) => r.doc_no === 'PR-ANON-BANK' && r.debit === 77330.65))
      assert.ok(bankBk.rows.some((r) => r.doc_no === 'PR-ANON-BANK' && r.credit === 25776.88 && r.entry_date === '2026-08-14'))

      // Second anonymous return on #1 settled onto Supplier Khata -> preserves received_amount = 77330.65 and leaves ₹25,776.88 Cr on supplier
      const supBalBefore = api.party.balance({ id: supplier }).balance
      const anonSupId = insertAnonHist('PR-ANON-SUP', '2026-08-11')
      const attrsSup = [{ return_id: anonSupId, line_no: 1, purchase_line_no: 1 }]
      const recSup = api.purchaseReturn.reconcile({
        id: anonSupId, attributions: attrsSup,
        settlements: { return_id: anonSupId, mode: 'SUPPLIER', party_id: supplier },
      })
      assert.equal(recSup.needs_reconcile, 0)
      assert.equal(recSup.after.party_id, supplier)
      assert.equal(recSup.after.received_amount, 77330.65)
      assert.equal(recSup.after.total_amount, 51553.77)
      assert.equal(Math.round((api.party.balance({ id: supplier }).balance - supBalBefore) * 100) / 100, -25776.88)
      assert.equal(api.reports.trialBalance({ to: '2026-08-31' }).difference, tbBaselineDiff)
      session.clear()

      // 3rd piece on #1 now quotes & saves cleanly at 8 g / ₹51,553.77; 4th refused
      const prRem = api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purAnon.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      })
      assert.equal(api.purchaseReturn.read({ id: prRem.id }).items[0].net_wt, 8)
      assert.equal(api.purchaseReturn.read({ id: prRem.id }).goods_amount, 51553.77)
      assert.throws(() => api.purchaseReturn.save({
        head: { prefix: 'PR', return_date: D, party_id: supplier, party_name: 'Coin supplier', against_purchase_id: purAnon.id, gst_pct: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', purchase_line_no: 1, qty: 1, gross_wt: 8, net_wt: 8, purity: 91.6, rate_per_gm: 7000 }],
      }), /exceeds what remains/)

      // CASH mode settlement on another anonymous legacy return: Cash Book shows both +77330.65 & -25776.88 and Trial Balance foots
      session.set({ username: 'admin', role: 'owner' })
      const recCash = api.purchaseReturn.reconcile({
        id: anonBankId, attributions: attrsBank,
        settlements: { return_id: anonBankId, mode: 'CASH', settlement_date: '2026-08-15' },
      })
      assert.equal(recCash.after.received_amount, 77330.65)
      const cashBk2 = api.reports.cashBook({ from: '2026-08-01', to: '2026-08-31', account: 'Cash Account' })
      assert.ok(cashBk2.rows.some((r) => r.doc_no === 'PR-ANON-BANK' && r.debit === 77330.65))
      assert.ok(cashBk2.rows.some((r) => r.doc_no === 'PR-ANON-BANK' && r.credit === 25776.88 && r.entry_date === '2026-08-15'))
      assert.equal(api.reports.trialBalance({ to: '2026-08-31' }).difference, tbBaselineDiff)
      session.clear()
    })

    check('R511-01: locked settlement date cannot be replaced, edited, or deleted; coupled rebuild preserves closed leg and closing fingerprint intact', () => {
      const { session } = require('../electron/auth.cjs')
      const doclock = require('../electron/doclock.cjs')
      const cashAccId = db.get().prepare(`SELECT id FROM account WHERE name = 'Cash Account'`).get().id
      const purLock = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-09-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      const purRow = api.purchase.read({ id: purLock.id })

      const insertHist = (no, dt, recv, retWt) => {
        const goods = Math.round(retWt * 91.6 * 7000 / 99.5 * 100) / 100
        const fine = Math.round(retWt * 0.916 * 1000) / 1000
        const rid = db.get().prepare(
          `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
           against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
           VALUES ('PR', ?, '', ?, NULL, '', 'Gold', ?, ?, 'R511 lock probe', ?, 0, 0, ?, ?, ?)`
        ).run(no, dt, purLock.id, purRow.invoice_no, goods, goods, goods, recv).lastInsertRowid
        db.get().prepare(
          `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
           purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
           VALUES (?, 1, ?, '22K Coin 9162', 1, ?, 0, ?, 91.6, ?, 7000, ?, 1)`
        ).run(rid, coin9162, retWt, retWt, fine, goods)
        db.get().prepare(
          `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
           VALUES (?, ?, 1, 7000, ?, 'PURRET', ?, ?, 'OUT', ?)`
        ).run(coin9162, retWt, goods, rid, no, dt)
        for (const isTagged of [1, 0]) {
          db.get().prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
             VALUES ('Gold', ?, ?, ?, 'PURRET', ?, ?, 'OUT', ?, ?)`
          ).run(retWt, retWt, fine, rid, no, isTagged, dt)
        }
        db.get().prepare(
          `INSERT INTO ledger_entry (entry_date, account_id, doc_type, doc_id, doc_no, particulars, debit, credit)
           VALUES (?, ?, 'PURRET', ?, ?, 'Purchase Return', ?, 0)`
        ).run(dt, cashAccId, rid, no, goods)
        return rid
      }

      const ret1Id = insertHist('PR-R511-LOCK1', '2026-09-10', 77330.65, 12)
      session.set({ username: 'admin', role: 'owner' })
      const rec1 = api.purchaseReturn.reconcile({
        id: ret1Id,
        settlements: { return_id: ret1Id, mode: 'CASH', settlement_date: '2026-09-14' },
      })
      assert.equal(rec1.needs_reconcile, 0)
      const settleRowBefore = db.get().prepare(
        `SELECT * FROM ledger_entry WHERE doc_type = 'PURRET' AND doc_id = ? AND entry_date = '2026-09-14'`
      ).get(ret1Id)
      assert.ok(settleRowBefore)
      assert.equal(settleRowBefore.credit, 25776.88)

      // Approve Daily Closing on 2026-09-14 (settlement date) while 2026-09-10 (return_date) remains OPEN
      const clsOpen = api.closing.open({ business_date: '2026-09-14', actor: 'admin' })
      const clsExp = clsOpen.expected.expected
      api.closing.saveCounts({ session_id: clsOpen.id, counts: [{ denomination: 1, qty: Math.round(clsExp) }], actor: 'admin' })
      api.closing.submit({ id: clsOpen.id, actor: 'admin' })
      api.closing.approve({ id: clsOpen.id, actor: 'admin', note: 'Lock Sep 14' })
      const clsLockedBefore = api.closing.read({ id: clsOpen.id })
      assert.equal(clsLockedBefore.status, 'LOCKED')
      assert.equal(clsLockedBefore.stale, false)

      // Add a coupled un-reconciled return on 2026-09-16 on the same purchase line #1
      const ret2Id = insertHist('PR-R511-LOCK2', '2026-09-16', 51553.77, 12)
      const auditCountBefore = db.get().prepare(`SELECT COUNT(*) c FROM audit_event WHERE entity='purchase_return'`).get().c

      // 1. Coupled preview attempting to replace the locked 2026-09-14 Cash Refund with Bank on open 2026-09-15
      const planReplace = api.purchaseReturn.reconcilePlan({
        id: ret2Id,
        settlements: { return_id: ret1Id, mode: 'BANK', settlement_date: '2026-09-15' },
      })
      const sn1 = planReplace.settlement_needed.find((s) => s.return_id === ret1Id)
      assert.ok(sn1)
      assert.equal(sn1.existing_settlement_locked, 1)
      assert.equal(sn1.will_replace_locked_settlement, 1)
      assert.equal(sn1.settlement_date_locked, 1)
      assert.deepEqual(sn1.locked_settlement_dates, ['2026-09-14'])
      assert.equal(planReplace.affected.find((a) => a.id === ret1Id).has_locked_settlement, 1)

      // Execute must throw and leave note, ledger, audit, and closing completely untouched
      assert.throws(() => api.purchaseReturn.reconcile({
        id: ret2Id,
        settlements: { return_id: ret1Id, mode: 'BANK', settlement_date: '2026-09-15' },
      }), /closed in Daily Closing/)
      assert.equal(db.get().prepare(`SELECT COUNT(*) c FROM audit_event WHERE entity='purchase_return'`).get().c, auditCountBefore)
      assert.deepEqual(
        db.get().prepare(`SELECT * FROM ledger_entry WHERE id = ?`).get(settleRowBefore.id),
        settleRowBefore
      )
      assert.equal(api.closing.read({ id: clsOpen.id }).stale, false)
      assert.equal(api.closing.read({ id: clsOpen.id }).source_fingerprint, clsLockedBefore.source_fingerprint)

      // 2. Coupled rebuild that preserves the locked 2026-09-14 Cash Refund succeeds and leaves closing intact
      const planKeep = api.purchaseReturn.reconcilePlan({ id: ret2Id })
      const snKeep = planKeep.settlement_needed.find((s) => s.return_id === ret1Id)
      assert.equal(snKeep.existing_settlement_locked, 1)
      assert.equal(snKeep.preserving_existing_settlement, 1)
      assert.equal(snKeep.settlement_date_locked, 0)
      const rec2 = api.purchaseReturn.reconcile({ id: ret2Id })
      assert.equal(rec2.needs_reconcile, 0)
      assert.deepEqual(
        db.get().prepare(`SELECT * FROM ledger_entry WHERE id = ?`).get(settleRowBefore.id),
        settleRowBefore
      )
      const clsAfterKeep = api.closing.read({ id: clsOpen.id })
      assert.equal(clsAfterKeep.status, 'LOCKED')
      assert.equal(clsAfterKeep.stale, false)
      assert.equal(clsAfterKeep.source_fingerprint, clsLockedBefore.source_fingerprint)

      // 3. Delete and direct Edit on ret1 (open 2026-09-10 return_date, locked 2026-09-14 settlement) must refuse
      assert.equal(doclock.check({ kind: 'purchaseReturn', id: ret1Id }).editable, false)
      assert.throws(() => api.purchaseReturn.remove({ id: ret1Id }), /closed in Daily Closing/)
      const ret1Read = api.purchaseReturn.read({ id: ret1Id })
      assert.throws(() => api.purchaseReturn.save({ head: ret1Read, items: ret1Read.items }), /closed in Daily Closing/)
      assert.deepEqual(
        db.get().prepare(`SELECT * FROM ledger_entry WHERE id = ?`).get(settleRowBefore.id),
        settleRowBefore
      )
      assert.equal(api.closing.read({ id: clsOpen.id }).stale, false)
      session.clear()
    })

    check('R511-02: dated Cash/Bank reconcile settlement uses interim Settlement Payable / Receivable in Trial Balance & Balance Sheet with zero Capital / Opening Difference', () => {
      const { session } = require('../electron/auth.cjs')
      const cashAccId = db.get().prepare(`SELECT id FROM account WHERE name = 'Cash Account'`).get().id
      const tbBase = api.reports.trialBalance({ to: '2026-10-31' }).difference
      assert.equal(tbBase, 0)

      const purTB = api.purchase.save({
        head: { prefix: 'PUR', invoice_date: '2026-10-05', party_id: supplier, party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 },
        items: [{ item_id: coin9162, item_name: '22K Coin 9162', qty: 3, gross_wt: 24, net_wt: 24, purity: 91.6, rate: 7000, wastage_pct: 0, direction: 'IN' }],
      })
      assert.equal(api.reports.trialBalance({ to: '2026-10-31' }).difference, tbBase)
      const bsCapOct09 = api.reports.balanceSheet({ from: '2026-10-01', to: '2026-10-09' }).capital
      const purRow = api.purchase.read({ id: purTB.id })
      const seedAnon = (no, dt, receivedAmt) => {
        const oldGoods = Math.round(12 * 91.6 * 7000 / 99.5 * 100) / 100
        const oldFine = 10.992
        const rid = db.get().prepare(
          `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id, party_name, metal,
           against_purchase_id, against_invoice_no, reason, goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount)
           VALUES ('PR', ?, '', ?, NULL, '', 'Gold', ?, ?, 'R511 TB test', ?, 0, 0, ?, ?, ?)`
        ).run(no, dt, purTB.id, purRow.invoice_no, receivedAmt, receivedAmt, receivedAmt, receivedAmt).lastInsertRowid
        db.get().prepare(
          `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt, stone_wt, net_wt,
           purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
           VALUES (?, 1, ?, '22K Coin 9162', 1, 12, 0, 12, 91.6, ?, 7000, ?, 1)`
        ).run(rid, coin9162, oldFine, oldGoods)
        db.get().prepare(
          `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no, direction, entry_date)
           VALUES (?, 12, 1, 7000, ?, 'PURRET', ?, ?, 'OUT', ?)`
        ).run(coin9162, receivedAmt, rid, no, dt)
        for (const isTagged of [1, 0]) {
          db.get().prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date)
             VALUES ('Gold', 12, 12, ?, 'PURRET', ?, ?, 'OUT', ?, ?)`
          ).run(oldFine, rid, no, isTagged, dt)
        }
        db.get().prepare(
          `INSERT INTO ledger_entry (entry_date, account_id, doc_type, doc_id, doc_no, particulars, debit, credit)
           VALUES (?, ?, 'PURRET', ?, ?, 'Purchase Return', ?, 0)`
        ).run(dt, cashAccId, rid, no, receivedAmt)
        return rid
      }

      session.set({ username: 'admin', role: 'owner' })
      // Case A: Excess cash taken (77,330.65 received on Oct 10 vs 51,553.77 corrected -> 25,776.88 Cash Refund on Oct 14)
      const exId = seedAnon('PR-TB-EXCESS', '2026-10-10', 77330.65)
      api.purchaseReturn.reconcile({
        id: exId,
        settlements: { return_id: exId, mode: 'CASH', settlement_date: '2026-10-14' },
      })
      for (const asOn of ['2026-10-10', '2026-10-13']) {
        const tbMid = api.reports.trialBalance({ to: asOn })
        assert.equal(tbMid.difference, tbBase, `TB diff on ${asOn} before refund should equal baseline`)
        const payRow = tbMid.cr.find((r) => r.name === 'Purchase Return Settlement Payable')
        assert.ok(payRow, `Expected Purchase Return Settlement Payable on ${asOn}`)
        assert.equal(payRow.amount, 25776.88)
        const bsMid = api.reports.balanceSheet({ from: '2026-10-01', to: asOn })
        assert.equal(bsMid.liabilities.find((r) => r.name === 'Purchase Return Settlement Payable')?.amount, 25776.88)
      }
      for (const asOn of ['2026-10-14', '2026-10-31']) {
        const tbSettled = api.reports.trialBalance({ to: asOn })
        assert.equal(tbSettled.difference, tbBase)
        assert.equal(tbSettled.cr.find((r) => r.name === 'Purchase Return Settlement Payable'), undefined)
        const bsSettled = api.reports.balanceSheet({ from: '2026-10-01', to: asOn })
        assert.equal(bsSettled.liabilities.find((r) => r.name === 'Purchase Return Settlement Payable'), undefined)
      }

      // Case B: Shortfall (38,665.33 received on Oct 20 vs 51,553.77 corrected -> 12,888.44 Bank Receipt on Oct 24)
      const shId = seedAnon('PR-TB-SHORT', '2026-10-20', 38665.33)
      api.purchaseReturn.reconcile({
        id: shId,
        settlements: { return_id: shId, mode: 'BANK', settlement_date: '2026-10-24' },
      })
      for (const asOn of ['2026-10-20', '2026-10-23']) {
        const tbMid = api.reports.trialBalance({ to: asOn })
        assert.equal(tbMid.difference, tbBase, `TB diff on ${asOn} before receipt should equal baseline`)
        const recRow = tbMid.dr.find((r) => r.name === 'Purchase Return Settlement Receivable')
        assert.ok(recRow, `Expected Purchase Return Settlement Receivable on ${asOn}`)
        assert.equal(recRow.amount, 12888.44)
        const bsMid = api.reports.balanceSheet({ from: '2026-10-01', to: asOn })
        assert.equal(bsMid.assets.find((r) => r.name === 'Purchase Return Settlement Receivable')?.amount, 12888.44)
      }
      for (const asOn of ['2026-10-24', '2026-10-31']) {
        const tbSettled = api.reports.trialBalance({ to: asOn })
        assert.equal(tbSettled.difference, tbBase)
        assert.equal(tbSettled.dr.find((r) => r.name === 'Purchase Return Settlement Receivable'), undefined)
      }
      assert.equal(bsCapOct09, api.reports.balanceSheet({ from: '2026-10-01', to: '2026-10-09' }).capital)
      session.clear()
    })
  } catch (e) {
    fail++
    console.error(e && e.stack ? e.stack : e)
  }

  console.log(`${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
