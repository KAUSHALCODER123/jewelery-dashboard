/** Decisive check on C1: does the Trading Account emit Opening Stock, and is gross profit right? */
const { app } = require('electron')
const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p-')))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 120_000).unref()
app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-'))
  require('../electron/db.cjs').open(tmp)
  const api = require('../electron/api.cjs')
  api.company.save({ name: 'C1', state: 'Maharashtra', fy_start: '2026-04-01', fy_end: '2027-03-31' })
  const g = api.itemGroup.list().find((x) => x.name === '24K Gold')
  const Ban = api.item.save({ name: 'Bangle', item_type_id: g.item_type_id, item_group_id: g.id,
    design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  const S = api.party.save({ party_type: 'SUPPLIER', name: 'Bullion', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const C = api.party.save({ party_type: 'CUSTOMER', name: 'Buyer', state: 'Maharashtra', opening_balance: 0, metals: [] })

  // April: buy 20 g of pure gold at 5000/g on the 995 basis, tag it at cost 5000/g.
  api.purchase.save({ head: { prefix: 'MI', invoice_date: '2026-04-15', party_id: S, party_name: 'Bullion',
      is_credit: 1, gst_pct: 0, paid_amount: 0, metal: 'Gold' },
    items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 20, stone_wt: 0, net_wt: 20,
      purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }] })
  api.looseStock.convert({ itemId: Ban, rows: [{ gross_wt: 20, purity: 100, purchase_rate: 5000 }], entry_date: '2026-04-15' })
  const tag = api.tagStock.list({ status: 'IN_STOCK' })[0]
  // September: sell the whole piece at 6000/g, GST 0.
  api.sale.save({ head: { prefix: 'COM', bill_date: '2026-09-10', party_id: C, party_name: 'Buyer',
      state: 'Maharashtra', is_credit: 1, payment_mode: 'Cash', gst_pct: 0, amount_received: 0 },
    items: [{ tag: tag.tag, tag_stock_id: tag.id, item_id: Ban, item_name: 'Bangle', hsn: '7113',
      qty: 0, gross_wt: 20, purity: 100, stone_wt: 0, net_wt: 20,
      rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }] })

  console.log('\n=== What the P&L for September actually contains ===')
  const pl = api.reports.profitAndLoss({ from: '2026-09-01', to: '2026-09-30' })
  console.log('trading.dr :', JSON.stringify(pl.trading.dr))
  console.log('trading.cr :', JSON.stringify(pl.trading.cr))
  console.log('grossProfit:', pl.grossProfit, ' netProfit:', pl.netProfit)
  console.log('Opening Stock line present?', pl.trading.dr.some((r) => r.name === 'Opening Stock') ? 'YES' : 'NO')

  console.log('\n=== Same, but the API is handed an openingStock value ===')
  const pl2 = api.reports.profitAndLoss({ from: '2026-09-01', to: '2026-09-30', openingStock: 100000 })
  console.log('trading.dr :', JSON.stringify(pl2.trading.dr))
  console.log('grossProfit:', pl2.grossProfit)

  console.log('\n=== Hand calculation ===')
  console.log('cost of the piece  : 20 g fine x 5000 = 100,000')
  console.log('revenue            : 20 g net  x 6000 = 120,000')
  console.log('closing stock      : 0 (all sold)')
  console.log('TRUE gross profit  : 120,000 - 0 - 100,000 (opening) - 0 (purchases) =', 120000 - 100000)

  console.log('\n=== Does the Balance Sheet depend on `from`? ===')
  const b1 = api.reports.balanceSheet({ from: '2026-04-01', to: '2026-09-30' })
  const b2 = api.reports.balanceSheet({ from: '2026-09-10', to: '2026-09-30' })
  console.log('from=Apr capital', b1.capital, 'assets', b1.assetTotal)
  console.log('from=Sep capital', b2.capital, 'assets', b2.assetTotal)
  console.log('=> same date, different balance sheet?', b1.capital !== b2.capital ? 'YES' : 'no (capital is the plug)')

  const t1 = api.reports.trialBalance({ from: '2026-04-01', to: '2026-09-30' })
  const t2 = api.reports.trialBalance({ from: '2026-09-10', to: '2026-09-30' })
  console.log('\ntrialBalance from=Apr difference:', t1.difference)
  console.log('trialBalance from=Sep difference:', t2.difference)
  console.log('=> foots on one window, not the other?', (Math.abs(t1.difference) < 0.005) !== (Math.abs(t2.difference) < 0.005) ? 'YES' : 'no')
  app.exit(0)
})
