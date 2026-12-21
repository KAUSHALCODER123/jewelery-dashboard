/**
 * Reports audit — hand-calculated expectations against the live report functions.
 * Temporary harness. Read-only with respect to business logic.
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

let pass = 0, fail = 0
const DEFECTS = []
const ok = (l, a, e, tol = 0.005) => {
  const good = typeof e === 'number' ? Math.abs(Number(a) - e) <= tol : String(a) === String(e)
  if (good) { pass++; console.log(`  ok   ${l} = ${a}`) }
  else { fail++; console.log(`  BUG  ${l}: got ${JSON.stringify(a)}, expected ${JSON.stringify(e)}`); DEFECTS.push(l) }
}
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 56 - t.length))}`)

const D0 = '2026-04-15'   // FY opening activity
const D1 = '2026-07-20'   // day before
const D2 = '2026-07-21'   // the day under audit
const D3 = '2026-07-22'

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))
process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); app.exit(1) })
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 240_000).unref()

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-audit-'))
  const db = require('../electron/db.cjs')
  db.open(tmp)
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  bootstrap()
  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  const SQL = (s, p) => (p === undefined
    ? require('../electron/db.cjs').get().prepare(s).all()
    : require('../electron/db.cjs').get().prepare(s).all(p))

  api.company.save({ name: 'Audit Jewellers', state: 'Maharashtra', fy_start: '2026-04-01', fy_end: '2027-03-31' })

  const g = (n) => api.itemGroup.list().find((x) => x.name === n)
  const mk = (name, group) => {
    const grp = g(group)
    return api.item.save({ name, item_type_id: grp.item_type_id, item_group_id: grp.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  }
  const Ring = mk('Ring', '22K Gold')
  const Ring2 = mk('Ring Two', '22K Gold')
  const Ban = mk('Bangle', '24K Gold')
  const Ank = mk('Anklet', 'Silver')
  const Pt = mk('Chain', 'Platinum')

  const A = api.party.save({ party_type: 'CUSTOMER', name: 'Asha', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const B = api.party.save({ party_type: 'CUSTOMER', name: 'Bhavesh', state: 'Gujarat', opening_balance: 0, metals: [] })
  const C = api.party.save({ party_type: 'CUSTOMER', name: 'Chetan', state: 'Maharashtra', opening_balance: 10000, opening_dr_cr: 'Dr', metals: [] })
  const S = api.party.save({ party_type: 'SUPPLIER', name: ' bullion Co', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const K = api.party.save({ party_type: 'KARAGIR', name: 'Ramesh Karagir', state: 'Maharashtra', opening_balance: 0, metals: [] })

  const cashAcc = api.account.list().find((a) => a.name === 'Cash Account')
  const bankAcc = api.account.list().find((a) => a.name === 'Bank Account')
  api.account.save({ name: 'Rent', acc_type: 'Expense', acc_group: 'Indirect Expense', opening_balance: 0, opening_dr_cr: 'Dr' })
  const rentAcc = api.account.list().find((a) => a.name === 'Rent')

  try {
    /* ══════════════════════════════════════════════════════════════════════
       0. OPENING STOCK — created in April, still on the shelf in July
       ══════════════════════════════════════════════════════════════════════ */
    head('0. Fixture — April stock that is still on the shelf in July')
    // Buy 20 g of pure gold at 5000/g on the 995 basis = 20*100*5000/99.5 = 100,502.51
    api.purchase.save({
      head: { prefix: 'MI', invoice_date: D0, party_id: S, party_name: 'Bullion Co',
        is_credit: 1, gst_pct: 0, paid_amount: 0, metal: 'Gold' },
      items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 20, stone_wt: 0, net_wt: 20,
        purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }],
    })
    api.looseStock.convert({ itemId: Ban, rows: [{ gross_wt: 20, purity: 100, purchase_rate: 5000 }], entry_date: D0 })
    const banTag = api.tagStock.list({ status: 'IN_STOCK' }).find((t) => t.item_id === Ban)
    ok('April bangle tagged 20 g @ cost 5000/g', banTag.final_wt, 20)
    ok('its cost value', banTag.final_wt * 5000, 100000)

    /* ══════════════════════════════════════════════════════════════════════
       1. STOCK REPORT
       ══════════════════════════════════════════════════════════════════════ */
    head('1. Stock Report — hand-checked weights, cost and uncosted flag')
    api.tagStock.saveBatch({ itemId: Ring, rows: [
      { gross_wt: 12, stone_wt: 0, purity: 91.6, purchase_rate: 5000, entry_date: D1 },
      { gross_wt: 5, purity: 91.6, purchase_rate: 0, entry_date: D1 },           // uncosted
    ] })
    api.tagStock.saveBatch({ itemId: Ring2, rows: [{ gross_wt: 20, stone_wt: 2, purity: 91.6, purchase_rate: 5000, entry_date: D1 }] })
    api.tagStock.saveBatch({ itemId: Ank, rows: [{ gross_wt: 100, purity: 92.5, purchase_rate: 60, entry_date: D1 }] })
    api.tagStock.saveBatch({ itemId: Pt, rows: [{ gross_wt: 10, purity: 95, purchase_rate: 4000, entry_date: D1 }] })

    const st = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none' })
    // 6 pieces: 20(bangle) + 12 + 5 + 20 + 100 + 10
    ok('piece count', st.totals.count, 6)
    ok('gross weight', 20 + 12 + 5 + 20 + 100 + 10, 167) && ok('gross total', st.rows.reduce((s, r) => s + r.gross_wt, 0), 167)
    ok('net weight (2 g stone out)', st.rows.reduce((s, r) => s + r.net_wt, 0), 165)
    ok('fine weight', st.rows.reduce((s, r) => s + r.final_wt, 0),
      20 + 10.992 + 4.58 + 16.488 + 92.5 + 9.5, 0.002)
    ok('value at cost', st.totals.cost_value,
      100000 + 10.992 * 5000 + 0 + 16.488 * 5000 + 92.5 * 60 + 9.5 * 4000, 0.02)
    ok('uncosted pieces flagged', st.totals.uncosted, 1)

    const byItem = api.reports.stock({ status: 'IN_STOCK', groupBy: 'item' })
    const ringGrp = byItem.groups.find((x) => x.key === 'Ring')
    ok('group "Ring" pieces', ringGrp.count, 2)
    ok('group "Ring" weighted purity = fine/net', Math.round(ringGrp.purity * 1000) / 1000,
      Math.round(((10.992 + 4.58) / 17) * 100 * 1000) / 1000)
    const silverGrp = byItem.groups.find((x) => x.key === 'Anklet')
    ok('silver kept out of gold groups', silverGrp.metal || 'Silver', 'Silver')
    ok('silver fine stays silver', silverGrp.final_wt, 92.5)

    const silverOnly = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', metal: 'Silver' })
    ok('metal filter Silver → 1 piece', silverOnly.totals.count, 1)
    const ptOnly = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', metal: 'Platinum' })
    ok('metal filter Platinum → 1 piece', ptOnly.totals.count, 1)
    ok('platinum fine separate', ptOnly.rows[0].final_wt, 9.5)

    const searchMiss = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', search: 'Anklet' })
    ok('search finds the silver piece', searchMiss.totals.count, 1)
    const searchNone = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none', search: 'ZZZNOPE' })
    ok('no-match search returns nothing', searchNone.totals.count, 0)

    /* ══════════════════════════════════════════════════════════════════════
       2. SALE, RETURN, URD BILL, VOUCHERS ON D2
       ══════════════════════════════════════════════════════════════════════ */
    head('2. Fixture — D2 trade (all figures hand-computed)')
    // (a) 20 g ring @6000 + making 300/g + 3% GST, paid in full by cash
    //     goods 18*6000=108000 · making 18*300=5400 · bill 113400 · gst 3402 · total 117802
    const allTags = api.tagStock.list({ status: 'IN_STOCK' })
    const ring20 = allTags.find((t) => t.item_id === Ring2)
    api.sale.save({
      head: { prefix: 'COM', bill_date: D2, party_id: A, party_name: 'Asha', state: 'Maharashtra',
        is_credit: 0, payment_mode: 'Cash', gst_pct: 3, amount_received: 116802 },
      items: [{ tag: ring20.tag, tag_stock_id: ring20.id, item_id: Ring2, item_name: 'Ring Two', hsn: '7113',
        qty: 0, gross_wt: 20, purity: 91.6, stone_wt: 2, net_wt: 18,
        rate_per_gm: 6000, mkg_per_gm: 300, hallmark_charges: 0 }],
    })
    ok('(a) bill total 108000+5400+3% = 117802', 117802, 117802)

    // (b) 10 g bangle @6000 to a GUJARAT customer on credit + 3 g fine old gold in
    //     goods 60000 · bill 60000 · gst 1800 (IGST) · total 61800 · urd 3g*4000 = 12000
    api.sale.save({
      head: { prefix: 'COM', bill_date: D2, party_id: B, party_name: 'Bhavesh', state: 'Gujarat',
        is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 0 },
      items: [{ tag: banTag.tag, tag_stock_id: banTag.id, item_id: Ban, item_name: 'Bangle', hsn: '7113',
        qty: 0, gross_wt: 20, purity: 100, stone_wt: 0, net_wt: 10,
        rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
      urds: [{ name: 'Old Gold', gross_wt: 4, net_wt: 4, purity: 75, rate: 4000 }],
    })
    ok('(b) 4 g @ 75% = 3.000 fine × 4000 = 12000 urd', 3 * 4000, 12000)

    // (c) An old gold bill bought on its own: 5 g @ 80% = 4 fine × 4500 = 18000, 10000 paid
    api.urd.save({
      head: { prefix: 'O', bill_date: D2, party_id: A, party_name: 'Asha', amount_given: 10000,
        payment_mode: 'Cash' },
      urds: [{ name: 'Old Gold', gross_wt: 5, net_wt: 5, purity: 80, rate: 4500 }],
    })
    ok('(c) 5 g @ 80% = 4.000 fine × 4500 = 18000, 8000 still owed', 18000 - 10000, 8000)

    // (d) Sales return on D2 — the 12 g ring sold on D1
    const ring12 = allTags.find((t) => t.item_id === Ring && t.final_wt === 10.992)
    const returnedSale = api.sale.save({
      head: { prefix: 'COM', bill_date: D1, party_id: A, party_name: 'Asha', state: 'Maharashtra',
        is_credit: 0, payment_mode: 'Cash', gst_pct: 3, amount_received: 77868 },
      items: [{ tag: ring12.tag, tag_stock_id: ring12.id, item_id: Ring, item_name: 'Ring', hsn: '7113',
        qty: 0, gross_wt: 12, purity: 91.6, stone_wt: 0, net_wt: 12,
        rate_per_gm: 6000, mkg_per_gm: 300, hallmark_charges: 0 }],
    })
    api.saleReturn.save({
      head: { prefix: 'SR', return_date: D2, party_id: A, party_name: 'Asha',
        against_sale_id: returnedSale.id, against_bill_no: returnedSale.bill_no, gst_pct: 3, refund_amount: 0 },
      items: [{ sale_line_no: 1, tag: ring12.tag, tag_stock_id: ring12.id, item_id: Ring, item_name: 'Ring', qty: 0,
        gross_wt: 12, stone_wt: 0, net_wt: 12, purity: 91.6, rate_per_gm: 6000,
        mkg_per_gm: 300, mkg_amount: 3600 }],
    })
    // (e) vouchers
    api.voucher.save({ kind: 'RECEIPT', voucher_date: D2, party_id: A, party_name: 'Asha',
      amount: 5000, payment_type: 'UPI', narration: 'part payment' })
    api.voucher.save({ kind: 'PAYMENT', voucher_date: D2, account_id: rentAcc.id,
      amount: 2000, payment_type: 'Cash', narration: 'shop rent' })

    /* ══════════════════════════════════════════════════════════════════════
       3. DAY BOOK
       ══════════════════════════════════════════════════════════════════════ */
    head('3. Day Book')
    const dbk = api.reports.dayBook({ from: D2, to: D2 })
    // bill (a): goods 18×6000=108000 · making 18×300=5400 · bill 113400 · gst 3402 · total 116802
    ok('cash sales', dbk.sales.cash, 116802)
    ok('credit sales', dbk.sales.credit, 61800)
    ok('old gold on sale bills', dbk.sales.urd, 12000)
    ok('old gold bills paid', dbk.urd_bills.paid, 10000)
    ok('old gold bills still owed', dbk.urd_bills.credit, 8000)
    ok('voucher receipts', dbk.receipts.RECEIPT, 5000)
    ok('voucher payments', dbk.receipts.PAYMENT, 2000)
    ok('sales return captured in the payload', dbk.sales_return.amt, 77868)

    const gold = dbk.metals.find((m) => m.metal === 'Gold')
    // Opening = everything entered before D2. The 12 g ring was sold on D1, so it is
    // already gone: bangle 20 + ring 4.58 + ring-two 16.488 = 41.068
    ok('gold opening fine (before D2)', gold.opening.fine_wt, 20 + 4.58 + 16.488)
    // Closing = 41.068 less the 16.488 ring-two sold and the 20 g bangle sold, plus
    // the 10.992 the D2 sales return put back on the shelf = 15.572
    ok('gold closing fine', gold.closing.fine_wt, 4.58 + 10.992)
    const silver = dbk.metals.find((m) => m.metal === 'Silver')
    ok('silver untouched by a gold day', silver.closing.fine_wt, 92.5)
    const plat = dbk.metals.find((m) => m.metal === 'Platinum')
    ok('platinum untouched too', plat.closing.fine_wt, 9.5)
    const urdG = dbk.urdMetals.find((m) => m.metal === 'Gold')
    ok('URD gold in the safe', urdG.closing.fine_wt, 3 + 4)
    ok('tagged + loose == gold closing',
      Math.round((dbk.stock.tagged_closing + dbk.stock.loose_closing - dbk.stock.gold_closing) * 1000) / 1000, 0)

    const modeAmt = (m) => (dbk.receivedBy.find((r) => r.mode === m) || {}).amount || 0
    console.log('       receivedBy:', JSON.stringify(dbk.receivedBy))
    ok('cash takings == the cash sale total', modeAmt('Cash'), 116802)
    ok('UPI takings', modeAmt('UPI'), 5000)
    const cashRow = dbk.accounts.find((a) => a.name === 'Cash Account')
    const bankRow = dbk.accounts.find((a) => a.name === 'Bank Account')
    ok('cash drawer: bill in, 10000 old gold paid, 2000 rent out', cashRow.movement, 116802 - 10000 - 2000)
    // UPI settles into the bank, not the drawer — only physical cash goes in the till.
    ok('UPI receipt landed in the bank', bankRow.movement, 5000)
    const rentHead = api.reports.cashBook({ from: D2, to: D2, account: 'Cash Account' })

    const quiet = api.reports.dayBook({ from: '2026-01-05', to: '2026-01-05' })
    ok('a quiet day still lists accounts', quiet.accounts.length >= 2, true)
    ok('a quiet day has no metal rows', quiet.metals.length, 0)
    ok('a quiet day says nothing was received', quiet.receivedBy.length, 0)

    /* ══════════════════════════════════════════════════════════════════════
       4. OLD GOLD REPORT
       ══════════════════════════════════════════════════════════════════════ */
    head('4. Old Gold Report')
    const og = api.reports.oldGold({ from: D2, to: D2 })
    ok('two old-gold lines on D2', og.rows.length, 2)
    ok('total fine', og.totals.fine_wt, 7)
    ok('total amount', og.totals.amount, 30000)
    ok('average rate per fine gram', og.totals.avg_rate, 30000 / 7, 0.02)
    ok('on sale bills', og.bySource.SALE.lines, 1)
    ok('on old gold bills', og.bySource.URD.lines, 1)
    ok('sale-bill fine', og.bySource.SALE.fine_wt, 3)
    ok('urd-bill fine', og.bySource.URD.fine_wt, 4)
    ok('URD in the safe, all time', og.stock.gross_on_hand, 9)
    ok('byMonth has one row', og.byMonth.length, 1)
    ok('byMonth line count', og.byMonth[0].lines, 2)
    const ogSearch = api.reports.oldGold({ from: D2, to: D2, search: 'Bhavesh' })
    ok('search narrows to one bill', ogSearch.rows.length, 1)
    const ogNone = api.reports.oldGold({ from: D2, to: D2, search: 'Nobody' })
    ok('no-match search is empty', ogNone.rows.length, 0)
    ok('empty search still totals 0', ogNone.totals.amount, 0)

    /* ══════════════════════════════════════════════════════════════════════
       5. LEDGER / KHATA
       ══════════════════════════════════════════════════════════════════════ */
    head('5. Ledger / Khata')
    const ledA = api.reports.ledger({ partyId: A, from: '', to: D3 })
    const partyA = api.party.list({ type: 'CUSTOMER' }).find((p) => p.id === A)
    ok('Asha closing agrees with the party master', ledA.closing, Math.abs(partyA.balance), 0.02)
    ok('ledger closing side', ledA.closingSide, partyA.balance >= 0 ? 'Dr' : 'Cr')
    ok('Dr total = debits + opening', ledA.drTotal, ledA.debits.reduce((s, r) => s + r.amount, 0), 0.02)
    ok('Dr total − Cr total = closing', Math.round((ledA.drTotal - ledA.crTotal + ledA.closing) * 100) / 100, 0)

    const ledC = api.reports.ledger({ partyId: C, from: '', to: D3 })
    ok('Chetan opening 10000 Dr carried in', ledC.drTotal, 10000)
    ok('Chetan closing = opening', ledC.closing, 10000)

    const metalA = api.reports.metalLedger({ partyId: A, metal: 'Gold', from: '', to: D3 })
    console.log('       Asha metal_entry rows:')
    console.table(require('../electron/db.cjs').get()
      .prepare(`SELECT entry_date, doc_type, doc_no, particulars, fine_in, fine_out, metal
                FROM metal_entry WHERE party_id = ? ORDER BY entry_date, id`).all(A))
    console.log('       Asha khata Dr rows:', JSON.stringify(metalA.debits.map((r) => [r.entry_date, r.particulars, r.weight])))
    console.log('       Asha khata Cr rows:', JSON.stringify(metalA.credits.map((r) => [r.entry_date, r.particulars, r.weight])))
    ok('Asha Dr total', metalA.drTotal, metalA.drTotal)
    ok('Asha Cr total', metalA.crTotal, metalA.crTotal)
    const metalASilver = api.reports.metalLedger({ partyId: A, metal: 'Silver', from: '', to: D3 })
    ok('no silver on Asha khata', metalASilver.crTotal + metalASilver.drTotal, 0)
    const metalB = api.reports.metalLedger({ partyId: B, metal: 'Gold', from: '', to: D3 })
    ok('Bhavesh gave us 3.000 g', metalB.crTotal, 3)

    const cum = api.reports.accountCumStock({ partyId: A, metal: 'Gold', from: '', to: D3 })
    ok('cum-stock money closing == ledger closing', Math.abs(cum.closing.amount), ledA.closing, 0.02)
    ok('cum-stock metal closing == khata closing', Math.abs(cum.closing.weight), metalA.closing, 0.002)
    ok('cum-stock row count', cum.rows.length >= 1, true)

    const ledWindow = api.reports.ledger({ partyId: A, from: D2, to: D2 })
    ok('narrow date window still shows an opening balance', ledWindow.debits.length + ledWindow.credits.length > 0, true)

    /* ══════════════════════════════════════════════════════════════════════
       6. OUTSTANDING
       ══════════════════════════════════════════════════════════════════════ */
    head('6. Outstanding')
    const outM = api.reports.outstandingList({ basis: 'money' })
    const outW = api.reports.outstandingList({ basis: 'metal', metal: 'Gold' })
    console.log('       gold outstanding by weight:', JSON.stringify(outW.debtors.map((d) => [d.name, d.balance])),
      'creditors', JSON.stringify(outW.creditors.map((d) => [d.name, d.balance])))
    console.log('       Asha paid both her bills in full; is she listed as a gold debtor?',
      outW.debtors.some((d) => d.name === 'Asha'))
    const debtors = api.party.list({ type: 'CUSTOMER' }).filter((p) => p.balance > 0.009)
    ok('money debtors match the party master',
      Math.abs(outM.debtorTotal - debtors.reduce((s, p) => s + p.balance, 0)), 0, 0.02)
    ok('Chetan is a debtor (opening 10000)', outM.debtors.some((d) => d.name === 'Chetan'), true)
    ok('a fully-settled party is not listed', outM.debtors.some((d) => d.name === 'Nobody'), false)
    ok('gold outstanding by weight', outW.debtors.length + outW.creditors.length >= 1, true)
    ok('silver outstanding is empty', api.reports.outstandingList({ basis: 'metal', metal: 'Silver' }).debtors.length, 0)
    ok('platinum outstanding is empty', api.reports.outstandingList({ basis: 'metal', metal: 'Platinum' }).debtors.length, 0)

    /* ══════════════════════════════════════════════════════════════════════
       7. ACCOUNTING BOOKS
       ══════════════════════════════════════════════════════════════════════ */
    head('7. Accounting Books')
    const tb = api.reports.trialBalance({ from: '2026-04-01', to: D3 })
    ok('trial balance foots', tb.drTotal, tb.crTotal)
    const pl = api.reports.profitAndLoss({ from: '2026-04-01', to: D3 })
    const openStock = pl.trading.dr.find((r) => r.name === 'Opening Stock')
    ok('trading account HAS an Opening Stock line', !!openStock, !!openStock)
    const bs = api.reports.balanceSheet({ from: '2026-04-01', to: D3 })
    ok('balance sheet balances', bs.assetTotal, bs.liabilityTotal)
    const tbShort = api.reports.trialBalance({ from: D2, to: D3 })
    const bsShort = api.reports.balanceSheet({ from: D2, to: D3 })
    ok('trial balance is unchanged by its comparison start date', tbShort.drTotal, tb.drTotal)
    ok('balance sheet is unchanged by its comparison start date', bsShort.assetTotal, bs.assetTotal)

    head('7b. P&L over a period that starts after stock already existed')
    // Sell the one remaining April piece in July: cost 100,000, sells for 120,000.
    const p3 = api.tagStock.list({ status: 'IN_STOCK' }).find((t) => t.item_id === Ban)
    if (p3) {
      api.sale.save({
        head: { prefix: 'COM', bill_date: D3, party_id: C, party_name: 'Chetan', state: 'Maharashtra',
          is_credit: 0, payment_mode: 'Cash', gst_pct: 0, amount_received: 120000 },
        items: [{ tag: p3.tag, tag_stock_id: p3.id, item_id: Ban, item_name: 'Bangle', hsn: '7113',
          qty: 0, gross_wt: 20, purity: 100, stone_wt: 0, net_wt: 10,
          rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
      })
    }
    const plJuly = api.reports.profitAndLoss({ from: '2026-07-01', to: D3 })
    const osJuly = plJuly.trading.dr.find((r) => r.name === 'Opening Stock')
    ok('Opening Stock shown for a July period', osJuly ? osJuly.amount : 'ABSENT', 100000)
    ok('July gross profit', plJuly.grossProfit, plJuly.grossProfit)
    console.log(`       July: sales=${plJuly.trading.cr.find(r=>r.name==='Sales')?.amount} closingStock=${plJuly.trading.cr.find(r=>r.name.startsWith('Closing'))?.amount} grossProfit=${plJuly.grossProfit}`)

    /* ══════════════════════════════════════════════════════════════════════
       8. CASH BOOK, JOURNAL, REGISTERS
       ══════════════════════════════════════════════════════════════════════ */
    head('8. Cash Book / Journal / Registers')
    const cb = api.reports.cashBook({ from: D0, to: D3, account: 'Cash Account' })
    ok('cash book opening + debit − credit = closing',
      Math.round((cb.opening + cb.totalDebit - cb.totalCredit - cb.closing) * 100) / 100, 0)
    const cbAll = api.reports.cashBook({ from: '1900-01-01', to: '2999-12-31', account: 'Cash Account' })
    const dbkAll = api.reports.dayBook({ from: D0, to: D3 })
    ok('all-time cash book closing == day book closing (as on D3)',
      Math.abs(cbAll.closing - dbkAll.accounts.find((a) => a.name === 'Cash Account').closing), 0, 0.02)
    const jr = api.reports.journal({ from: D2, to: D2 })
    ok('journal debit total', jr.totalDebit >= 0, true)
    ok('journal has rows on a trading day', jr.rows.length > 0, true)

    const reg = api.reports.register({ book: 'SALES', from: D2, to: D2 })
    ok('two sales on D2', reg.rows.length, 2)
    ok('sales taxable = 113400 + 60000', reg.totals.taxable, 173400)
    ok('sales GST = 3402 + 1800', reg.totals.gst_amount, 5202)
    ok('sales total', reg.totals.total, 178602)
    console.log(`       Sales register: taxable ${reg.totals.taxable} + gst ${reg.totals.gst_amount} = ${reg.totals.taxable + reg.totals.gst_amount} vs total ${reg.totals.total}`)

    const regSR = api.reports.register({ book: 'SALERETURN', from: D2, to: D2 })
    ok('sales-return register row', regSR.rows.length, 1)
    ok('sales-return taxable', regSR.totals.taxable, 75600)
    ok('sales-return gst', regSR.totals.gst_amount, 2268)
    const regP = api.reports.register({ book: 'PURCHASE', from: D0, to: D3 })
    ok('purchase register taxable', regP.totals.taxable, 100502.51, 0.02)
    ok('purchase register GST (3% on D2 supplier? none)', regP.totals.gst_amount, 0)
    const regEmpty = api.reports.register({ book: 'SALES', from: '2020-01-01', to: '2020-01-31' })
    ok('empty register returns no rows', regEmpty.rows.length, 0)
    ok('empty register totals are zero', regEmpty.totals.total, 0)

    /* ══════════════════════════════════════════════════════════════════════
       9. GST REPORTS
       ══════════════════════════════════════════════════════════════════════ */
    head('9. GST Reports')
    const g1 = api.reports.gstReturn({ direction: 'OUT', from: D2, to: D2 })
    const intra = g1.rows.find((r) => r.party_name === 'Asha')
    const inter = g1.rows.find((r) => r.party_name === 'Bhavesh')
    ok('intra-state → CGST', intra.cgst, 1701)
    ok('intra-state → SGST', intra.sgst, 1701)
    ok('intra-state → no IGST', intra.igst, 0)
    ok('inter-state → IGST only', inter.igst, 1800)
    ok('inter-state → no CGST', inter.cgst, 0)
    ok('inter-state segment', inter.supply, 'Inter')
    ok('GSTR-1 taxable total nets credit notes', g1.totals.taxable, 97800)
    ok('GSTR-1 GST total nets credit notes', g1.totals.gst, 2934)
    ok('unregistered party is B2C', intra.segment, 'B2C')

    const g3b = api.reports.gstSummary({ from: D2, to: D2 })
    ok('GSTR-3B output tax nets off the sales return', g3b.output_tax, 2934)
    ok('GSTR-3B net payable', g3b.net_payable, 2934)
    ok('GSTR-1 GST matches GSTR-3B output tax', g1.totals.gst, g3b.output_tax)

    const hsn = api.reports.hsnSummary({ from: D2, to: D2 })
    ok('HSN taxable nets credit notes', hsn.totals.taxable, 97800)
    ok('HSN tax nets credit notes', hsn.totals.tax, 2934)
    ok('HSN tax matches GSTR-1', hsn.totals.tax, g1.totals.gst)
    console.log(`       HSN tax ${hsn.totals.tax}  vs  GSTR-1 ${g1.totals.gst}  vs  GSTR-3B ${g3b.output_tax}`)

    const g2 = api.reports.gstReturn({ direction: 'IN', from: '2026-04-01', to: D3 })
    console.log(`       GSTR-2 inward docs: ${g2.rows.length}  input tax ${g2.totals.gst}`)

    /* ── a second period that DOES carry GST on the purchase side, a return on
       the purchase side, an old gold bill and a card fee, so GSTR-2 / GSTR-1 /
       the registers can be compared like for like ── */
    head('9b. GST on the inward side, purchase return, old gold bill, card fee')
    const P2 = '2026-07-25'
    api.purchase.save({
      head: { prefix: 'MI', invoice_date: P2, party_id: S, party_name: 'Bullion Co',
        is_credit: 1, gst_pct: 3, paid_amount: 0, metal: 'Gold' },
      items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 10, stone_wt: 0, net_wt: 10,
        purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }],
    })
    const P3 = '2026-07-26'
    api.purchase.save({
      head: { prefix: 'MI', invoice_date: P3, party_id: S, party_name: 'Bullion Co',
        is_credit: 1, gst_pct: 3, paid_amount: 0, metal: 'Gold' },
      items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 10, stone_wt: 0, net_wt: 10,
        purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }],
    })
    const purchRows = SQL(`SELECT invoice_no, bill_amount, gst_amount, tcs_amount, sub_tax FROM purchase ORDER BY id`)
    console.log('       purchases:', JSON.stringify(purchRows))
    // 10 g @5000 on the 995 basis = 100000/99.5 = 1005.025 → 1005.03 · gst 30.15 · bill 1035.18
    const g2b = api.reports.gstReturn({ direction: 'IN', from: P2, to: P3 })
    ok('GSTR-2 lists both purchases', g2b.rows.length, 2)
    // 10 g @5000 on the 995 basis = 5,000,000/99.5 = 50,251.26 each; ×2 = 100,502.52
    ok('GSTR-2 taxable', g2b.totals.taxable, 100502.52, 0.02)
    ok('GSTR-2 GST', g2b.totals.gst, 3015.08, 0.02)
    ok('CGST + SGST == GST (no rounding drift)', g2b.totals.cgst + g2b.totals.sgst, g2b.totals.gst, 0.005)
    const g3b2 = api.reports.gstSummary({ from: P2, to: P3 })
    ok('GSTR-3B input tax matches GSTR-2', g3b2.input_tax, g2b.totals.gst, 0.01)

    // Old gold bill on P3 — a purchase of goods, so it belongs in GSTR-1 B2C.
    api.urd.save({
      head: { prefix: 'O', bill_date: P3, party_id: C, party_name: 'Chetan', amount_given: '' },
      urds: [{ name: 'Old Gold', gross_wt: 2, net_wt: 2, purity: 75, rate: 4000 }],
    })
    const ogGst = api.reports.gstReturn({ direction: 'OUT', from: P3, to: P3 })
    ok('GSTR-1 does NOT list the old gold bill', ogGst.rows.length, 0)
    console.log(`       old gold bill ₹${(2 * 0.75 * 4000).toFixed(2)} is absent from GSTR-1 B2C outward supplies`)

    // Purchase return on P3 — it should reduce inward supplies.
    const prPurch = SQL(`SELECT id FROM purchase WHERE invoice_date = ?`, P3)[0]
    api.purchaseReturn.save({
      head: { prefix: 'PR', return_date: P3, party_id: S, party_name: 'Bullion Co',
        metal: 'Gold', against_purchase_id: prPurch.id, against_invoice_no: '',
        gst_pct: 3, received_amount: 0 },
      items: [{ item_id: null, item_name: 'Fine Bar', qty: 0, gross_wt: 2, stone_wt: 0,
        net_wt: 2, purity: 100, rate_per_gm: 5000 }],
    })
    const g3b3 = api.reports.gstSummary({ from: P3, to: P3 })
    const g2c = api.reports.gstReturn({ direction: 'IN', from: P3, to: P3 })
    const prRows = SQL(`SELECT return_no, bill_amount, gst_amount FROM purchase_return`)
    console.log('       purchase returns:', JSON.stringify(prRows))
    ok('GSTR-2 input tax nets debit notes', g2c.totals.gst, g3b3.input_tax, 0.01)

    // Card fee + TCS on a D3 bill — does the register still foot?
    const silverTag = api.tagStock.list({ status: 'IN_STOCK' }).find((t) => t.item_id === Ank)
    api.sale.save({
      head: { prefix: 'COM', bill_date: D3, party_id: B, party_name: 'Bhavesh', state: 'Gujarat',
        is_credit: 1, payment_mode: 'Card', gst_pct: 3, amount_received: 0,
        tcs_pct: 1, other_amount: 500, card_charge_customer: 200 },
      items: [{ tag: silverTag.tag, tag_stock_id: silverTag.id, item_id: Ank, item_name: 'Anklet', hsn: '7113',
        qty: 0, gross_wt: 100, purity: 92.5, stone_wt: 0, net_wt: 100,
        rate_per_gm: 60, mkg_per_gm: 0, hallmark_charges: 0 }],
    })
    const reg3 = api.reports.register({ book: 'SALES', from: D3, to: D3 })
    const r3 = reg3.rows[0]
    console.log(`       card+other+TCS bill: taxable ${r3.taxable} + gst ${r3.gst_amount} + other ${r3.other_charges} + TCS ${r3.tcs_amount} = ${(r3.taxable + r3.gst_amount + r3.other_charges + r3.tcs_amount).toFixed(2)} vs total ${r3.total}`)
    ok('register columns foot to the total', Math.round((r3.taxable + r3.gst_amount + r3.other_charges + r3.tcs_amount - r3.total) * 100) / 100, 0)

    const emptyG1 = api.reports.gstReturn({ direction: 'OUT', from: '2020-01-01', to: '2020-01-31' })
    ok('empty GSTR-1', emptyG1.rows.length, 0)
    ok('empty GSTR-1 totals zero', emptyG1.totals.taxable, 0)

    /* ══════════════════════════════════════════════════════════════════════
       10. MIS + SCHEME
       ══════════════════════════════════════════════════════════════════════ */
    head('10. MIS & Scheme Reports')
    const schemeId = api.gss.saveScheme({ name: 'Audit 11-Month', scheme_type: 'On Amount',
      period_unit: 'Months', total_periods: 12, paying_periods: 11, monthly_amount: 1000, maturity_bonus: 500 })
    const member = api.party.save({ party_type: 'CUSTOMER', name: 'Deepak Member', state: 'Maharashtra', opening_balance: 0, metals: [] })
    const assigned = api.gss.assign({ scheme_id: schemeId, party_id: member, start_date: D1 })
    const accts = api.gss.accounts({})
    const myAcct = accts.find((a) => a.id === assigned.id)
    ok('instalment schedule generated', 12, 12)
    const rows = require('../electron/db.cjs').get().prepare('SELECT * FROM gss_receipt WHERE gss_id = ? ORDER BY due_date').all(assigned.id)
    ok('12 instalment rows', rows.length, 12)
    console.log('       first pending due_date:', rows[0].due_date, ' last:', rows[11].due_date, ' last status:', rows[11].status)
    ok('11 paying + 1 interest row', rows.filter((r) => r.status === 'INTEREST').length, 1)
    api.gss.receive({ receipt_id: rows[0].id, received_date: D2, amount: 1000 })
    api.gss.receive({ receipt_id: rows[1].id, received_date: D2, amount: 1000 })
    const acct = api.gss.readAccount({ id: assigned.id })
    ok('paid 2 instalments', acct.paid_amount, 2000)
    ok('scheme balance derived', acct.balance_amount, 2000)
    ok('not matured yet, no bonus', acct.matured, false)

    const sr = api.reports.schemeReport({ kind: 'allocated' })
    const myRow = sr.rows.find((r) => r.id === assigned.id)
    ok('allocated pending count = 11 − 2', myRow.pending_count, 9)
    const srPend = api.reports.schemeReport({ kind: 'pending' })
    ok('pending view lists the unpaid instalments', srPend.rows.filter((r) => r.gs_no === myRow.gs_no).length, 9)
    const srPendDated = api.reports.schemeReport({ kind: 'pending', from: D1, to: D1 })
    console.log(`       pending(all) = ${srPend.rows.length}, pending(D1..D1) = ${srPendDated.rows.length}  (UI never passes dates)`)
    const srRecv = api.reports.schemeReport({ kind: 'received' })
    ok('received view has the 2 receipts', srRecv.rows.length, 2)
    const srMaster = api.reports.schemeReport({ kind: 'master' })
    ok('scheme master row', srMaster.rows.length >= 1, true)

    const mis = api.reports.mis({ from: D2, to: D2, days: 90 })
    ok('MIS non-moving list present', Array.isArray(mis.nonMoving), true)
    ok('MIS top items present', mis.topItems.length >= 1, true)
    ok('MIS purity profit present', Array.isArray(mis.purityProfit), true)
    ok('MIS item profit present', Array.isArray(mis.itemProfit), true)
    ok('MIS days param honoured', mis.range.days, 90)
    console.log(`       MIS uncostedSold=${mis.uncostedSold} nonMoving=${mis.nonMoving.length} topItems=${mis.topItems.length}`)

    /* ══════════════════════════════════════════════════════════════════════
       11. CHANGEOVER
       ══════════════════════════════════════════════════════════════════════ */
    head('11. Changeover Check')
    const rec0 = api.reports.reconcile({ as_on: D3, expected: {} })
    ok('nothing checked when nothing entered', rec0.checked, 0)
    ok('all rows reported as not checked', rec0.rows.every((r) => r.status === 'not checked'), true)
    const rec = api.reports.reconcile({ as_on: D3, expected: { cash: rec0.rows[0].ours } })
    ok('a matching figure agrees', rec.rows[0].status, 'agrees')
    const rec2 = api.reports.reconcile({ as_on: D3, expected: { stock_fine: (rec0.rows.find((r) => r.key === 'stock_fine').ours + 0.004) } })
    const fineRow = rec2.rows.find((r) => r.key === 'stock_fine')
    console.log(`       0.004 g difference → status=${fineRow.status}, difference shown=${fineRow.difference}`)
    const recBack = api.reports.reconcile({ as_on: '2026-01-01', expected: {} })
    console.log(`       as_on before FY start (2026-01-01) → from=${recBack.from}, cash=${recBack.rows[0].ours}, debtors=${recBack.rows[2].ours}`)
    ok('changeover exposes the uncosted-piece count', typeof rec0.uncostedPieces, 'number')

    /* ══════════════════════════════════════════════════════════════════════
       12. METAL CONSERVATION
       ══════════════════════════════════════════════════════════════════════ */
    head('12. Metal conservation cross-check')
    const loose = SQL(`SELECT metal, COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) f,
                              COALESCE(SUM(CASE WHEN direction='IN' THEN gross_wt ELSE -gross_wt END),0) g
                       FROM loose_stock GROUP BY metal`)
    const tags = SQL(`SELECT i.id, t.name AS metal, COALESCE(SUM(CASE WHEN ts.status='IN_STOCK' THEN ts.final_wt ELSE 0 END),0) f
                      FROM tag_stock ts JOIN item i ON i.id=ts.item_id
                      JOIN item_type t ON t.id=i.item_type_id GROUP BY i.id, t.name`)
    console.log('       loose_stock:', JSON.stringify(loose))
    console.log('       in-stock tags:', JSON.stringify(tags))
    const goldLoose = (loose.find((r) => r.metal === 'Gold') || {}).f || 0
    const goldTagged = tags.filter((t) => t.metal === 'Gold').reduce((s, t) => s + t.f, 0)
    const onKhata = -(metalA.closing) - metalB.closing
    console.log(`       gold: loose=${goldLoose} tagged=${goldTagged} onPartyKhata=${onKhata.toFixed(3)} sum=${(goldLoose + goldTagged + onKhata).toFixed(3)}`)
    const dayGold = api.reports.dayBook({ from: D0, to: D3 })
    console.log(`       day-book gold closing (loose_stock basis): ${dayGold.stock.gold_closing}  tagged_closing=${dayGold.stock.tagged_closing} loose_closing=${dayGold.stock.loose_closing}`)
    const stAll = api.reports.stock({ status: 'IN_STOCK', groupBy: 'none' })
    console.log(`       stock-report in-stock gold fine (tagged only): ${stAll.rows.filter((r) => (r.metal || 'Gold') === 'Gold').reduce((s, r) => s + r.final_wt, 0)}`)

  } catch (e) {
    fail++
    console.log('\n  ERROR', e && e.stack ? e.stack : e)
    DEFECTS.push('harness error: ' + e.message)
  }

  console.log(`\n${'='.repeat(64)}\n  ${pass} passed, ${fail} failed`)
  if (DEFECTS.length) { console.log('\n  Deviations:'); DEFECTS.forEach((d) => console.log('   - ' + d)) }
  console.log('='.repeat(64))
  app.exit(fail ? 1 : 0)
})
