/** Focused probes: card fee, TCS, weightwise pending, loose stock, paging. */
const { app } = require('electron')
const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 120_000).unref()
app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-p2-'))
  const dbm = require('../electron/db.cjs'); dbm.open(tmp)
  const api = require('../electron/api.cjs')
  const G = () => dbm.get()
  const SQL = (s, p) => (p === undefined ? G().prepare(s).all() : G().prepare(s).all(p))
  api.company.save({ name: 'P2', state: 'Maharashtra', fy_start: '2026-04-01', fy_end: '2027-03-31' })
  const grp = (n) => api.itemGroup.list().find((x) => x.name === n)
  const mk = (name, group, extra = {}) => {
    const g = grp(group)
    return api.item.save({ name, item_type_id: g.item_type_id, item_group_id: g.id, design_id: null,
      weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '', ...extra })
  }
  const Ring = mk('Ring', '22K Gold')
  const Bead = mk('Mani', 'Stone', { stock_mode: 'LOOSE_WT' })
  const C = api.party.save({ party_type: 'CUSTOMER', name: 'Cust', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const S = api.party.save({ party_type: 'SUPPLIER', name: 'Supp', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const D = '2026-07-21'

  try {
    api.tagStock.saveBatch({ itemId: Ring, rows: [
      { gross_wt: 20, purity: 91.6, purchase_rate: 5000, entry_date: D },
      { gross_wt: 10, purity: 91.6, purchase_rate: 5000, entry_date: D }] })
    const tags = api.tagStock.list({ status: 'IN_STOCK' })

    console.log('\n=== A. Other charges / TCS / card fee on a sale ===')
    api.sale.save({
      head: { prefix: 'COM', bill_date: D, party_id: C, party_name: 'Cust', state: 'Maharashtra',
        is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 0,
        tcs_pct: 1, other_amount: 500, card_charge_customer: 200, card_charge_shop: 100 },
      items: [{ tag: tags[0].tag, tag_stock_id: tags[0].id, item_id: Ring, item_name: 'Ring', hsn: '7113',
        qty: 0, gross_wt: 20, purity: 91.6, stone_wt: 0, net_wt: 20,
        rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
    })
    const s = SQL('SELECT bill_no, bill_amount, bill_discount, making_discount, loyalty_discount, gst_amount, other_amount, tcs_pct, tcs_amount, card_charge_customer, card_charge_shop, total_amount, amount_received, net_balance FROM sale')[0]
    console.log(JSON.stringify(s, null, 1))
    const reg = api.reports.register({ book: 'SALES', from: D, to: D })
    console.log('register row:', JSON.stringify(reg.rows[0]))
    console.log('=> taxable + gst =', reg.rows[0].taxable + reg.rows[0].gst_amount, ' total =', reg.rows[0].total)
    const tb = api.reports.trialBalance({ from: D, to: D })
    console.log('trial-balance other charges head:', JSON.stringify(tb.cr.filter(r => /Other|TCS|Card/i.test(r.name))))
    console.log('trial-balance expense heads:', JSON.stringify(tb.dr.filter(r => /Card/i.test(r.name))))
    const pl = api.reports.profitAndLoss({ from: D, to: D })
    console.log('P&L otherCharges line:', JSON.stringify(pl.trading.cr.filter(r => /Other/i.test(r.name))))

    console.log('\n=== B. GST-exempt bill in GSTR-1 / HSN ===')
    api.sale.save({
      head: { prefix: 'COM', bill_date: D, party_id: C, party_name: 'Cust', state: 'Maharashtra',
        is_credit: 1, payment_mode: 'Cash', gst_pct: 3, gst_not_required: 1, amount_received: 0 },
      items: [{ tag: tags[1].tag, tag_stock_id: tags[1].id, item_id: Ring, item_name: 'Ring', hsn: '7113',
        qty: 0, gross_wt: 10, purity: 91.6, stone_wt: 0, net_wt: 10,
        rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
    })
    const ex = SQL("SELECT bill_no, gst_not_required, gst_pct, gst_amount, total_amount FROM sale WHERE gst_not_required = 1")[0]
    console.log('exempt row:', JSON.stringify(ex))
    const g1 = api.reports.gstReturn({ direction: 'OUT', from: D, to: D })
    console.log('GSTR-1 rows:', g1.rows.length, 'taxable', g1.totals.taxable)
    const hsn = api.reports.hsnSummary({ from: D, to: D })
    console.log('HSN rows:', JSON.stringify(hsn.rows))
    const g3b = api.reports.gstSummary({ from: D, to: D })
    console.log('GSTR-3B output tax:', g3b.output_tax, ' input', g3b.input_tax)
    const regAll = api.reports.register({ book: 'SALES', from: D, to: D })
    console.log('register totals:', JSON.stringify(regAll.totals), ' (exempt bill included?)')

    console.log('\n=== C. Weightwise / metal-basis bill — is pending metal visible? ===')
    api.tagStock.saveBatch({ itemId: Ring, rows: [{ gross_wt: 20, purity: 91.6, purchase_rate: 5000, entry_date: D }] })
    const t3 = api.tagStock.list({ status: 'IN_STOCK' }).find((t) => !tags.some((x) => x.id === t.id))
    const ww = api.sale.save({
      head: { prefix: 'COM', bill_date: D, party_id: C, party_name: 'Cust', state: 'Maharashtra',
        is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 0, weightwise: 1 },
      items: [{ tag: t3.tag, tag_stock_id: t3.id, item_id: Ring, item_name: 'Ring', hsn: '7113',
        qty: 0, gross_wt: 20, purity: 91.6, stone_wt: 0, net_wt: 20,
        rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
      urds: [{ name: 'Old Gold', gross_wt: 5, net_wt: 5, purity: 80, rate: 4500 }],
      metals: [{ metal: 'Gold', balance_wt: 5, rate_per_gm: 6000 }],
    })
    const sm = SQL('SELECT bill_no, weightwise, bill_amount, total_amount, net_balance FROM sale WHERE weightwise = 1')
    console.log('weightwise sale:', JSON.stringify(sm))
    console.log('sale_metal:', JSON.stringify(SQL('SELECT * FROM sale_metal')))
    const mL = api.reports.metalLedger({ partyId: C, metal: 'Gold', from: '', to: D })
    console.log('customer gold khata after a metal-basis bill:', JSON.stringify({ dr: mL.drTotal, cr: mL.crTotal, closing: mL.closing, side: mL.closingSide }))
    const outW = api.reports.outstandingList({ basis: 'metal', metal: 'Gold' })
    console.log('outstanding by weight:', JSON.stringify(outW.debtors.map((d) => [d.name, d.balance])))
    console.log('=> is the 14.368 g still owed as metal listed ANYWHERE?')
    const led = api.reports.ledger({ partyId: C, from: '', to: D })
    console.log('customer MONEY ledger total:', led.closing, led.closingSide)

    console.log('\n=== D. Loose (bead) stock in the Stock Report ===')
    api.looseItem.adjust ? console.log('has adjust') : null
    try {
      api.looseStock.opening({ item_id: Bead, gross_wt: 500, rate: 35, entry_date: D, remark: 'beads' })
    } catch (e) { console.log('loose opening err', e.message) }
    const stLoose = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none' })
    console.log('loose lots:', JSON.stringify(stLoose.loose), 'totals:', JSON.stringify(stLoose.looseTotals))
    const stLooseMetal = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', metal: 'Gold' })
    console.log('with metal=Gold, loose excluded?', JSON.stringify(stLooseMetal.looseExcluded), stLooseMetal.loose.length)
    const stLoc = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', location: 'Tray 1' })
    console.log('with location filter, looseExcluded =', stLoc.looseExcluded, 'loose rows =', stLoc.loose.length)
    const dbk = api.reports.dayBook({ from: D, to: D })
    console.log('day book looseItems:', JSON.stringify(dbk.looseItems))

    console.log('\n=== E. Stock Report paging vs totals ===')
    const p1 = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', page: 1, pageSize: 1 })
    console.log('page1 rows', p1.rows.length, 'totals.count', p1.totals.count,
      'gross', p1.totals.gross_wt, 'cost', p1.totals.cost_value)
    const p2 = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', page: 2, pageSize: 1 })
    console.log('page2 rows', p2.rows.length, 'totals.count', p2.totals.count)
    console.log('=> totals.count equals rows on page:', p1.totals.count === p1.rows.length)

    console.log('\n=== F. Old Gold Report — byMonth vs the source filter ===')
    api.urd.save({ head: { prefix: 'O', bill_date: D, party_id: C, party_name: 'Cust', amount_given: '' },
      urds: [{ name: 'Old Gold', gross_wt: 3, net_wt: 3, purity: 80, rate: 4500 }] })
    const og = api.reports.oldGold({ from: D, to: D })
    console.log('rows', og.rows.length, 'byMonth', JSON.stringify(og.byMonth.map((m) => [m.month, m.lines, m.amount])))
    console.log('bySource.SALE lines', og.bySource.SALE.lines, 'bySource.URD lines', og.bySource.URD.lines)
    console.log('=> byMonth is built from ALL rows; the UI does not re-filter it by the source Segmented control')

    console.log('\n=== G. Day Book — which computed fields reach the screen? ===')
    const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'DayBook.tsx'), 'utf8')
    for (const f of ['sales_return', 'purchase_return', 'settlements', 'looseItems', 'receivedBy', 'metals', 'urdMetals']) {
      console.log(`   ${f.padEnd(16)} referenced in DayBook.tsx: ${page.includes(f)}`)
    }
    const daybookD = api.reports.dayBook({ from: D, to: D })
    console.log('   payload HAS them:', JSON.stringify({
      sales_return: daybookD.sales_return.amt, purchase_return: daybookD.purchase_return.amt,
      settlements: daybookD.settlements.amt }))
  } catch (e) { console.log('ERROR', e.stack) }
  app.exit(0)
})
