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
  } catch (e) {
    fail++
    console.error(e && e.stack ? e.stack : e)
  }

  console.log(`${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
