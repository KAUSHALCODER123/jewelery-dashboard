/**
 * Re-verification against the CURRENT code base. Every Critical and headline High
 * from docs/REPORTS-AUDIT.md is re-tested numerically. Prints PASS/FAIL per item.
 * A FAIL here means the defect still exists; a PASS means it has been fixed.
 */
const { app } = require('electron')
const path = require('node:path'); const fs = require('node:fs'); const os = require('node:os')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p-')))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 180_000).unref()

let pass = 0, fail = 0
const stillBroken = []
const verdict = (id, title, broken, detail) => {
  if (broken) { fail++; stillBroken.push(`${id} — ${title}`); console.log(`  STILL BROKEN  ${id} ${title}\n                 ${detail}`) }
  else { pass++; console.log(`  fixed         ${id} ${title}`) }
}
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)

const D0 = '2026-04-15', D1 = '2026-07-20', D2 = '2026-07-21', D3 = '2026-07-22', P3 = '2026-07-26'

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reval-'))
  const dbm = require('../electron/db.cjs'); dbm.open(tmp)
  const api = require('../electron/api.cjs')
  const SQL = (s, ...p) => dbm.get().prepare(s).all(...p)

  api.company.save({ name: 'Reval', state: 'Maharashtra', fy_start: '2026-04-01', fy_end: '2027-03-31' })
  const grp = (n) => api.itemGroup.list().find((x) => x.name === n)
  const mk = (name, g) => { const k = grp(g); return api.item.save({ name, item_type_id: k.item_type_id, item_group_id: k.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' }) }
  const Ring = mk('Ring', '22K Gold'), Ban = mk('Bangle', '24K Gold'), Ank = mk('Anklet', 'Silver')
  const A = api.party.save({ party_type: 'CUSTOMER', name: 'Asha', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const B = api.party.save({ party_type: 'CUSTOMER', name: 'Bhavesh', state: 'Gujarat', opening_balance: 0, metals: [] })
  const S = api.party.save({ party_type: 'SUPPLIER', name: 'Bullion Co', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const R = api.party.save({ party_type: 'REFINERY', name: 'The Refinery', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const rentAcc = api.account.save({ name: 'Rent', acc_type: 'Expense', acc_group: 'Indirect Expense', opening_balance: 0, opening_dr_cr: 'Dr' })
  const rent = api.account.list().find((a) => a.name === 'Rent')

  try {
    // ── fixtures ──
    api.purchase.save({ head: { prefix: 'MI', invoice_date: D0, party_id: S, party_name: 'Bullion Co', is_credit: 1, gst_pct: 0, paid_amount: 0, metal: 'Gold' },
      items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 20, stone_wt: 0, net_wt: 20, purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }] })
    api.looseStock.convert({ itemId: Ban, rows: [{ gross_wt: 20, purity: 100, purchase_rate: 5000 }], entry_date: D0 })
    api.tagStock.saveBatch({ itemId: Ring, rows: [{ gross_wt: 12, purity: 91.6, purchase_rate: 5000, entry_date: D1 }, { gross_wt: 5, purity: 91.6, purchase_rate: 0, entry_date: D1 }] })
    api.tagStock.saveBatch({ itemId: Ank, rows: [{ gross_wt: 100, purity: 92.5, purchase_rate: 60, entry_date: D1 }] })
    const tags = api.tagStock.list({ status: 'IN_STOCK' })
    const r12 = tags.find((t) => t.item_id === Ring && t.final_wt === 10.992)
    const r5 = tags.find((t) => t.item_id === Ring && t.final_wt === 4.58)
    const ban = tags.find((t) => t.item_id === Ban)
    const ank = tags.find((t) => t.item_id === Ank)

    // (a) D2 cash sale 116,802 to Asha  (18 net x 6000 + 300 mkg = 113,400 + 3% = 116,802)
    api.sale.save({ head: { prefix: 'COM', bill_date: D2, party_id: A, party_name: 'Asha', state: 'Maharashtra', is_credit: 0, payment_mode: 'Cash', gst_pct: 3, amount_received: 116802 },
      items: [{ tag: r12.tag, tag_stock_id: r12.id, item_id: Ring, item_name: 'Ring', hsn: '7113', qty: 0, gross_wt: 12, purity: 91.6, stone_wt: 0, net_wt: 12, rate_per_gm: 6000, mkg_per_gm: 300, hallmark_charges: 0 }] })
    // (b) D2 credit sale to Gujarat customer + URD
    api.sale.save({ head: { prefix: 'COM', bill_date: D2, party_id: B, party_name: 'Bhavesh', state: 'Gujarat', is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 0 },
      items: [{ tag: ban.tag, tag_stock_id: ban.id, item_id: Ban, item_name: 'Bangle', hsn: '7113', qty: 0, gross_wt: 20, purity: 100, stone_wt: 0, net_wt: 10, rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
      urds: [{ name: 'Old Gold', gross_wt: 4, net_wt: 4, purity: 75, rate: 4000 }] })
    // (c) D2 old gold bill, 10,000 paid of 18,000
    api.urd.save({ head: { prefix: 'O', bill_date: D2, party_id: A, party_name: 'Asha', amount_given: 10000 }, urds: [{ name: 'Old Gold', gross_wt: 5, net_wt: 5, purity: 80, rate: 4500 }] })
    // (d) D2 sales return of the D1 sale of r5
    api.sale.save({ head: { prefix: 'COM', bill_date: D1, party_id: A, party_name: 'Asha', state: 'Maharashtra', is_credit: 0, payment_mode: 'Cash', gst_pct: 3, amount_received: 50000 },
      items: [{ tag: r5.tag, tag_stock_id: r5.id, item_id: Ring, item_name: 'Ring', hsn: '7113', qty: 0, gross_wt: 5, purity: 91.6, stone_wt: 0, net_wt: 5, rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }] })
    api.saleReturn.save({ head: { prefix: 'SR', return_date: D2, party_id: A, party_name: 'Asha', gst_pct: 3, refund_amount: 0 },
      items: [{ tag: r5.tag, tag_stock_id: r5.id, item_id: Ring, item_name: 'Ring', qty: 0, gross_wt: 5, stone_wt: 0, net_wt: 5, purity: 91.6, rate_per_gm: 6000, mkg_per_gm: 0 }] })
    api.voucher.save({ kind: 'RECEIPT', voucher_date: D2, party_id: A, party_name: 'Asha', amount: 5000, payment_type: 'UPI', narration: 'part' })
    api.voucher.save({ kind: 'PAYMENT', voucher_date: D2, account_id: rent.id, amount: 2000, payment_type: 'Cash', narration: 'rent' })
    // (e) inward GST purchase, a purchase return, a refinery job with GST, a metal settlement
    api.purchase.save({ head: { prefix: 'MI', invoice_date: P3, party_id: S, party_name: 'Bullion Co', is_credit: 1, gst_pct: 3, paid_amount: 0, metal: 'Gold' },
      items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 10, stone_wt: 0, net_wt: 10, purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }] })
    const pRow = SQL('SELECT id FROM purchase WHERE invoice_date = ?', P3)[0]
    api.purchaseReturn.save({ head: { prefix: 'PR', return_date: P3, party_id: S, party_name: 'Bullion Co', metal: 'Gold', against_purchase_id: pRow.id, against_invoice_no: '', gst_pct: 3, received_amount: 0 },
      items: [{ item_id: null, item_name: 'Fine Bar', qty: 0, gross_wt: 2, stone_wt: 0, net_wt: 2, purity: 100, rate_per_gm: 5000 }] })
    api.refinery.save({ head: { prefix: 'MO', invoice_date: P3, party_id: R, party_name: 'The Refinery', is_credit: 1, gst_pct: 18, paid_amount: 0 },
      items: [{ item_name: 'Refine', qty: 0, gross_wt: 5, stone_wt: 0, net_wt: 5, purity: 100, rate_per_gm: 100, gross_wastage: 0 }] })
    api.stockSettlement.save({ prefix: 'SO', settle_date: D2, party_id: A, party_name: 'Asha', metal: 'Gold', direction: 'IN', fine_wt: 1, rate_per_gm: 6000, making_amount: 0, gst_pct: 3, paid_amount: 0, narration: 'settle' })
    // (f) a gold saving scheme, one instalment received
    const sch = api.gss.saveScheme({ name: 'Sch', scheme_type: 'Weight Wise', period_unit: 'Months', total_periods: 12, paying_periods: 11, monthly_weight: 1, bonus_weight: 1 })
    const mem = api.party.save({ party_type: 'CUSTOMER', name: 'Member', state: 'Maharashtra', opening_balance: 0, metals: [] })
    const acc = api.gss.assign({ scheme_id: sch, party_id: mem, start_date: D1 })
    const rc = SQL('SELECT * FROM gss_receipt WHERE gss_id = ? ORDER BY due_date', acc.id)
    api.gss.receive({ receipt_id: rc[0].id, received_date: D2, weight: 1, rate: 6000 })

    /* ── C1 opening stock ── */
    head('C1 — Trading Account Opening Stock')
    const pl = api.reports.profitAndLoss({ from: '2026-07-01', to: D3 })
    const os = pl.trading.dr.find((r) => r.name === 'Opening Stock')
    console.log(`       trading.dr = ${JSON.stringify(pl.trading.dr)}`)
    console.log(`       grossProfit = ${pl.grossProfit}`)
    // Stock on hand the day before 2026-07-01. The rings and the anklet were only
    // TAGGED on 2026-07-20, i.e. inside the period, so they are not opening stock —
    // the only piece on the shelf beforehand is the April bangle: 20 g fine @ 5,000.
    verdict('C1', 'Opening Stock derived as-of the day before `from`',
      !os || Math.abs(os.amount - 100000) > 1,
      `Opening Stock = ${os ? os.amount : 'ABSENT'} (expected 100,000 = the April bangle, the only piece on the shelf on 2026-06-30)`)

    /* ── C2 as-on vs period ── */
    head('C2 — Balance Sheet / Trial Balance independent of `from`')
    const bsA = api.reports.balanceSheet({ from: D0, to: D3 })
    const bsB = api.reports.balanceSheet({ from: D2, to: D3 })
    const gstA = bsA.liabilities.find((r) => r.name === 'GST Payable')?.amount ?? 0
    const gstB = bsB.liabilities.find((r) => r.name === 'GST Payable')?.amount ?? 0
    console.log(`       GST Payable: from=${D0} -> ${gstA}   from=${D2} -> ${gstB}`)
    verdict('C2', 'as-on statements do not change with `from`',
      Math.abs(gstA - gstB) > 0.005,
      `GST Payable moves from ${gstA} to ${gstB} purely by changing the window start, on the same as-on date ${D3}`)
    const tbA = api.reports.trialBalance({ from: D0, to: D3 })
    const tbB = api.reports.trialBalance({ from: D2, to: D3 })
    console.log(`       TB difference: from=${D0} -> ${tbA.difference}   from=${D2} -> ${tbB.difference}`)
    verdict('C2b', 'Trial Balance does not foot-or-not depending on `from`',
      Math.abs(tbA.difference) < 0.005 !== Math.abs(tbB.difference) < 0.005,
      `difference is ${tbA.difference} for one window and ${tbB.difference} for the other`)

    /* ── C3 / C4 GST ── */
    head('C3 / C4 — GST return completeness')
    const g1 = api.reports.gstReturn({ direction: 'OUT', from: D2, to: D3 })
    const g3 = api.reports.gstSummary({ from: D2, to: D3 })
    console.log(`       GSTR-1 tax ${g1.totals.gst}   GSTR-3B output ${g3.output_tax}`)
    // The invariant that matters: the two screens a shop files from must agree.
    // GSTR-3B already nets credit notes off, so no return is added back here.
    verdict('C3', 'GSTR-1 output tax equals GSTR-3B output tax',
      Math.abs(g1.totals.gst - g3.output_tax) > 0.02,
      `GSTR-1 ${g1.totals.gst} vs GSTR-3B ${g3.output_tax} — returns and/or settlements are not reflected in one of them`)
    const sretGst = SQL('SELECT COALESCE(SUM(gst_amount),0) v FROM sale_return WHERE return_date BETWEEN ? AND ?', D2, D3)[0].v
    const settleGst = SQL("SELECT COALESCE(SUM(gst_amount),0) v FROM stock_settlement WHERE settle_date BETWEEN ? AND ? AND direction='IN'", D2, D3)[0].v
    console.log(`       (reference: return GST ${sretGst}, settlement GST ${settleGst}, GSTR-1 documents ${g1.rows.length})`)

    const g2 = api.reports.gstReturn({ direction: 'IN', from: D0, to: D3 })
    const g3f = api.reports.gstSummary({ from: D0, to: D3 })
    const refGst = SQL('SELECT COALESCE(SUM(gst_amount),0) v FROM refinery WHERE invoice_date BETWEEN ? AND ?', D0, D3)[0].v
    const pret = SQL('SELECT COALESCE(SUM(gst_amount),0) v FROM purchase_return WHERE return_date BETWEEN ? AND ?', D0, D3)[0].v
    console.log(`       GSTR-2 tax ${g2.totals.gst}   GSTR-3B input ${g3f.input_tax}   refinery GST ${refGst}   purchase-return GST ${pret}`)
    verdict('C4', 'GSTR-2 input tax equals GSTR-3B input tax',
      Math.abs(g2.totals.gst - g3f.input_tax) > 0.02,
      `GSTR-2 ${g2.totals.gst} vs GSTR-3B ${g3f.input_tax}`)

    /* ── C5 MIS ── */
    head('C5 — MIS nets sales returns')
    const mis = api.reports.mis({ from: D1, to: D3, days: 90 })
    const ip = mis.itemProfit || []
    const retBill = ip.find((r) => r.bill_no && String(r.bill_no).startsWith('SR'))
    console.log(`       itemProfit rows: ${ip.length}, one on a sales-return bill? ${!!retBill}`)
    // The returned piece's tag went back to IN_STOCK, so it now sits in nonMoving
    // as dead stock AND may still be booked as a sale in the profit views.
    const retTag = SQL('SELECT si.tag FROM sale_return_item si JOIN sale_return r ON r.id = si.return_id WHERE r.return_date BETWEEN ? AND ? LIMIT 1', D2, D3)[0]
    const inNonMoving = retTag && mis.nonMoving.some((r) => r.tag === retTag.tag)
    const revForRetTag = retTag ? ip.filter((r) => r.tag === retTag.tag).reduce((s, r) => s + r.revenue, 0) : 0
    const stillPriced = retTag && SQL(`SELECT COUNT(*) c FROM sale_item WHERE tag = ?`, retTag.tag)[0].c
    console.log(`       returned tag ${retTag && retTag.tag}: still on ${stillPriced} sale line(s), MIS revenue for it ${revForRetTag}, listed in nonMoving? ${!!inNonMoving}`)
    verdict('C5', 'a returned sale is excluded from MIS revenue',
      !!retBill || (revForRetTag === 0 && !inNonMoving),
      `the returned piece (${retTag && retTag.tag}) is still booked with revenue ${revForRetTag} and ${inNonMoving ? 'also' : 'not'} listed as non-moving stock`)
    const misSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'api.cjs'), 'utf8')
    const misBody = misSrc.slice(misSrc.indexOf('  mis: ({'), misSrc.indexOf('  /** Party ledger in the two-column'))
    verdict('C5b', '`mis` references sale_return at all',
      !/sale_return/.test(misBody), 'the mis() body contains no sale_return reference at all')

    /* ── H1 Day Book returns ── */
    head('H1 — Day Book shows returns')
    const day = api.reports.dayBook({ from: D2, to: D2 })
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'DayBook.tsx'), 'utf8')
    const rendered = /sales_return/.test(src) && /purchase_return/.test(src) && /settlements/.test(src)
    verdict('H1', 'Day Book renders sales/purchase returns and settlements',
      !rendered || day.sales_return.amt === 0,
      `source references returns=${rendered}, payload sales_return.amt=${day.sales_return.amt}`)

    /* ── H3 / H21 metal outstanding + as-on ── */
    head('H3 / H21 — metal outstanding and as-on dates')
    const outM = api.reports.outstandingList({ basis: 'metal', metal: 'Gold' })
    console.log(`       gold debtors by weight: ${JSON.stringify(outM.debtors.map((d) => [d.name, d.balance]))}`)
    verdict('H3', 'a fully-paid cash sale leaves no metal receivable',
      outM.debtors.some((d) => d.name === 'Asha'),
      `Asha paid her bills in full yet shows ${(outM.debtors.find((d) => d.name === 'Asha') || {}).balance} g`)
    const outMoney = api.reports.outstandingList({ basis: 'money' })
    const debtorTotal = outMoney.debtors.reduce((s, d) => s + d.balance, 0)
    const tbDebtor = (tbA.dr.find((r) => r.name === 'Sundry Debtors') || {}).amount || 0
    console.log(`       Outstanding money debtors ${debtorTotal}   Trial Balance Sundry Debtors ${tbDebtor}`)
    const asOnOK = api.reports.outstandingList({ basis: 'money', as_of: '2020-01-01' })
    verdict('H21', 'Outstanding can be struck as on an earlier date',
      !asOnOK || asOnOK.debtorTotal === debtorTotal,
      `as_of=2020-01-01 returns the same total (${asOnOK && asOnOK.debtorTotal}) as today (${debtorTotal}) — the parameter is ignored or absent`)

    /* ── H4 journal footing ── */
    head('H4 — Journal foots')
    const jr = api.reports.journal({ from: D0, to: D3 })
    console.log(`       Journal Dr ${jr.totalDebit}  Cr ${jr.totalCredit}  diff ${(jr.totalDebit - jr.totalCredit).toFixed(2)}`)
    verdict('H4', 'Journal debit total equals credit total',
      Math.abs(jr.totalDebit - jr.totalCredit) > 0.005,
      `out by ${(jr.totalDebit - jr.totalCredit).toFixed(2)} with no balancing line`)

    /* ── H5 is_urd on outflows ── */
    head('H5 — URD metal can leave the safe')
    const isUrdWriters = /is_urd[\s\S]{0,200}direction.*OUT|OUT[\s\S]{0,120}is_urd/.test(fs.readFileSync(path.join(__dirname, '..', 'electron', 'api.cjs'), 'utf8'))
    const urdClose = api.reports.oldGold({ from: D0, to: D3 }).stock.fine_on_hand
    const urdIn = SQL("SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt END),0) a, COALESCE(SUM(CASE WHEN direction='OUT' THEN fine_wt END),0) b FROM loose_stock WHERE is_urd=1")[0]
    console.log(`       loose_stock is_urd=1: in ${urdIn.a}  out ${urdIn.b}  (report says on hand ${urdClose})`)
    verdict('H5', 'URD stock has outflow rows so it can fall',
      Math.abs(urdIn.b) < 0.0005,
      `no is_urd=1 OUT rows exist at all — URD gold can only ever rise`)

    /* ── H12 trial balance difference surfaced ── */
    head('H12 — Trial Balance plug magnitude is shown')
    const tbSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'AccountBooks.tsx'), 'utf8')
    verdict('H12', 'the raw Dr/Cr difference is surfaced on screen',
      !/difference/.test(tbSrc),
      `AccountBooks.tsx never reads the API's \`difference\`; it prints drTotal/crTotal which are both max(dr,cr)`)

    /* ── H13 closing stock as-of ── */
    head('H13 — closing stock is as-of `to`')
    const bsOld = api.reports.balanceSheet({ from: '2020-01-01', to: '2020-01-31' })
    const oldStock = bsOld.assets.find((r) => r.name.startsWith('Closing Stock'))?.amount ?? 0
    const bsNow = api.reports.balanceSheet({ from: D0, to: D3 })
    const nowStock = bsNow.assets.find((r) => r.name.startsWith('Closing Stock'))?.amount ?? 0
    console.log(`       closing stock as-on 2020-01-31 = ${oldStock}   as-on ${D3} = ${nowStock}`)
    verdict('H13', 'a historical balance sheet does not report today\'s shelf',
      Math.abs(oldStock - nowStock) < 0.005 && nowStock > 0,
      `both dates report the same ${nowStock} — stock is read from current inventory, not reconstructed as-of`)

    /* ── H20 khata footing ── */
    head('H20 — printed khata foots on a Cr balance')
    const sup = api.party.save({ party_type: 'SUPPLIER', name: 'Cr Only Supplier', state: 'Maharashtra', opening_balance: 20000, opening_dr_cr: 'Cr', metals: [] })
    const led = api.reports.ledger({ partyId: sup, from: '', to: D3 })
    console.log(`       Dr rows ${led.debits.length} (total ${led.drTotal})   Cr rows ${led.credits.length} (total ${led.crTotal})   grandTotal ${led.grandTotal}   side ${led.closingSide}`)
    verdict('H20', 'the Dr side carries the balancing figure when the balance is Cr',
      led.drTotal === 0 && led.grandTotal > 0,
      `Dr column has ${led.drTotal} across ${led.debits.length} rows but the screen prints grandTotal ${led.grandTotal} in BOTH feet`)

    /* ── H23 scheme grams ── */
    head('H23 — scheme grams are tracked somewhere')
    const schMetal = SQL("SELECT COALESCE(SUM(fine_in+fine_out),0) v FROM metal_entry WHERE party_id = ?", mem.id)[0].v
    const schLoose = SQL("SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) v FROM loose_stock WHERE doc_no LIKE 'GR%'")[0].v
    const gssWeight = SQL('SELECT COALESCE(SUM(gss_weight),0) v FROM sale WHERE gss_id IS NOT NULL')[0].v
    console.log(`       member metal_entry ${schMetal}   scheme loose_stock ${schLoose}   sale.gss_weight ${gssWeight}`)
    verdict('H23', 'weight-scheme grams post to a physical or party ledger',
      Math.abs(schMetal) < 0.0005 && Math.abs(schLoose) < 0.0005 && Math.abs(gssWeight) < 0.0005,
      'no metal_entry, no loose_stock and no redeemed grams anywhere — scheme metal exists only as a number on gss_receipt')

    /* ── H22 karagir guard ── */
    head('H22 — karagir issue requires a karagir')
    let karOk = true, karMsg = ''
    try { api.karagir.issue({ issue_date: D2, net_wt: 5, purity: 100, item_name: 'Job', description: 'x' }) }
    catch (e) { karOk = false; karMsg = e.message }
    console.log(`       karagir.issue with no karagir_id -> ${karOk ? 'ACCEPTED' : 'refused: ' + karMsg}`)
    verdict('H22', 'karagir.issue refuses a document with no karagir',
      karOk, 'accepted, so metal can leave stock into a metal_entry with party_id NULL')

    /* ── M5 / M2 / M1 / H10 / H6 / H9 / H11 source markers ── */
    head('remaining source-level markers')
    const gsr = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'GstReports.tsx'), 'utf8')
    const s3b = gsr.slice(gsr.indexOf('function Summary3B'), gsr.indexOf('function Hsn'))
    const tds = gsr.slice(gsr.indexOf('function TcsTds'))
    verdict('M5', 'GSTR-3B has print/export', !/ReportActions/.test(s3b), 'Summary3B renders no ReportActions')
    verdict('M5b', 'TCS / TDS has print/export', !/ReportActions/.test(tds), 'TcsTds renders no ReportActions')

    const lg = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'Ledger.tsx'), 'utf8')
    verdict('M2', 'Ledger has Print', !/PrintButton|ReportActions/.test(lg), 'Ledger uses a bare exportCsv button, not ReportActions')
    verdict('M2b', 'Ledger has Excel/Word export', !/exportTable|ExportButton/.test(lg), 'CSV only')

    const mis2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'MisReports.tsx'), 'utf8')
    const mi = mis2.indexOf('function Mis')
    const misBody = mis2.slice(mi, mis2.indexOf('function SchemeReports'))
    const earlyReturn = misBody.indexOf('rep.loading')
    const toolbarAt = misBody.indexOf('className="toolbar"')
    verdict('H10', 'MIS keeps its toolbar while loading',
      earlyReturn >= 0 && earlyReturn < toolbarAt,
      `rep.loading handled at char ${earlyReturn}, toolbar at ${toolbarAt}`)

    const ogr = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'OldGoldReport.tsx'), 'utf8')
    verdict('M1', 'Month-by-Month is re-filtered by source',
      !/const byMonth[\s\S]{0,400}rows\.reduce/.test(ogr), 'byMonth is not derived from the filtered rows')

    const chg = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'Changeover.tsx'), 'utf8')
    verdict('H6', 'Changeover debounces the typed figures', !/useDebounced/.test(chg), 'no useDebounced — every keystroke re-runs reconcile and remounts the table')

    const misSch = mis2.slice(mis2.indexOf('function SchemeReports'))
    verdict('H9', 'Scheme Reports has a date filter', !/type="date"/.test(misSch), 'no date input on the scheme tab')

    verdict('H11', 'MIS formats weights as weights', !/typeof c === 'number' \? money\(c\)/.test(mis2), 'every numeric cell still goes through money()')

    const stk = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'StockReport.tsx'), 'utf8')
    verdict('M8', 'Value at Cost includes stones/diamonds',
      !/stone_amount[\s\S]{0,80}cost_value|cost_value[\s\S]{0,80}stone_amount/.test(stk.slice(stk.indexOf('Value at Cost') - 900, stk.indexOf('Value at Cost') + 400)),
      'Value at Cost is still metal-only (final_wt x purchase_rate) with StoneAmt/DiamondAmt shown beside it')

    const reg = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'Registers.tsx'), 'utf8')
    verdict('M3', 'Cash Book account list is not hard-coded',
      !/value: 'Cash Account'/.test(reg), 'still hard-coded to Cash Account / Bank Account')

    console.log(`\n${'='.repeat(64)}\n  ${pass} fixed · ${fail} still broken`)
    if (stillBroken.length) { console.log('\n  STILL BROKEN:'); stillBroken.forEach((d) => console.log('   - ' + d)) }
    console.log('='.repeat(64))
    fs.writeFileSync(path.join(__dirname, 'audit-reval.json'), JSON.stringify({ fixed: pass, broken: fail, stillBroken }, null, 2))
  } catch (e) { console.log('\nHARNESS ERROR', e.stack) }
  app.exit(0)
})
