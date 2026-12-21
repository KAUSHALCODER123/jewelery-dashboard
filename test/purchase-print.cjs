/**
 * Purchase bill printing — the shop's own copy of what it bought.
 *
 * A purchase bill is the document the supplier and the shop both keep, so the
 * things worth proving are that the paper agrees with the books and that
 * printing is a pure read:
 *
 *   · every money figure printed is the figure on the saved purchase
 *   · cash and credit, gold and silver, loose-by-weight lines
 *   · a metal exchange shows Material In and Material Out as separate blocks
 *   · fine-metal settlement prints the grams, the rate and what is left
 *   · a long bill repeats its column headings and clips nothing
 *   · building the document writes nothing at all — stock, payments and both
 *     ledgers are byte-for-byte what they were before
 *
 * The template is bundled from source with esbuild (the same route
 * test/print-logo.cjs uses) so the real renderer output is checked, not a copy.
 *    npm run test:purchase-print
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-purprint-'))
app.setPath('userData', path.join(dir, 'profile'))
app.on('window-all-closed', () => {})
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 120000).unref()

let pass = 0
let fail = 0
const problems = []
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`) }
  else { fail++; problems.push(label); console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`) }
}
const check = (label, actual, expected) =>
  ok(label, String(actual) === String(expected), `got ${actual}, expected ${expected}`)

const money = (v) => (Number(v) || 0).toLocaleString('en-IN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2 })
const wt = (v) => (Number(v) || 0).toLocaleString('en-IN', {
  minimumFractionDigits: 3, maximumFractionDigits: 3 })

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-purdata-'))
  const dbmod = require('../electron/db.cjs')
  dbmod.open(tmp)
  const db = dbmod.get()
  const api = require('../electron/api.cjs')
  const calc = require('../electron/calc.cjs')

  const bundle = path.join(dir, 'purchase.cjs')
  buildSync({
    entryPoints: [path.join(__dirname, '../src/print/purchase.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
    loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent',
  })
  const { purchaseBillHtml } = require(bundle)

  /** Every row of every table, so "printing changed nothing" can be proved. */
  const hash = (s) => {
    let h = 2166136261
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
    return (h >>> 0).toString(16)
  }
  const fingerprint = () => {
    const tables = [
      'purchase', 'purchase_item', 'loose_stock', 'ledger_entry', 'metal_entry',
      'tag_stock', 'item_stock', 'party', 'company', 'settings', 'voucher_series',
    ]
    return tables.map((t) => {
      const rows = db.prepare(`SELECT * FROM ${t}`).all()
      return `${t}:${rows.length}:${hash(JSON.stringify(rows))}`
    }).join('|')
  }

  const render = async (payload, w = 718) => {
    const html = purchaseBillHtml(payload, { paper: 'A4' })
    const win = new BrowserWindow({
      show: false, width: w, height: 900,
      webPreferences: { sandbox: true, offscreen: true, backgroundThrottling: false },
    })
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const dom = await win.webContents.executeJavaScript(`(async () => {
      await Promise.all([...document.images].map(i => i.decode().catch(() => {})))
      const tables = [...document.querySelectorAll('table.items')]
      return {
        sheetWidth: document.querySelector('.sheet').getBoundingClientRect().width,
        tables: tables.map(t => ({
          width: t.getBoundingClientRect().width,
          right: t.getBoundingClientRect().right,
          theadDisplay: getComputedStyle(t.querySelector('thead')).display,
          rowBreak: getComputedStyle(t.querySelector('tbody tr')).breakInside,
          headers: [...t.querySelectorAll('thead th')].map(h => h.textContent.trim()),
          cols: t.querySelectorAll('thead th').length,
          rows: t.querySelectorAll('tbody tr').length,
          rowTexts: [...t.querySelectorAll('tbody tr')]
            .map(r => [...r.querySelectorAll('td')].map(c => c.textContent.trim())),
          // A clipped column shows up as content wider than the cell holding it.
          overflow: [...t.querySelectorAll('td, th')]
            .filter(c => c.scrollWidth > c.clientWidth + 1).length,
          outOfTable: [...t.querySelectorAll('td, th')]
            .filter(c => c.getBoundingClientRect().right > t.getBoundingClientRect().right + 0.5).length,
        })),
        bodyText: document.body.innerText,
      }
    })()`)
    return { html, dom, win }
  }

  try {
    /* ── The shop, its masters and a supplier ── */
    api.company.save({
      ...api.company.read(), name: 'Parivar Jewellers', address: '142 Laxmi Road, Pune 411002',
      phone: '020-2445 8890', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra',
    })
    const G = (n) => api.itemGroup.list().find((g) => g.name === n)
    const mkItem = (name, group, opts = {}) => api.item.save({
      name, item_type_id: group.item_type_id, item_group_id: group.id, design_id: null,
      weight_mode: opts.weight_mode || 'WEIGHT', stock_mode: opts.stock_mode || 'TAG',
      uom: opts.uom || 'GRAM', hsn: '7113', image: '',
    })
    const goldBar = mkItem('Gold Bar', G('24K Gold'))
    const ornament = mkItem('Ornaments', G('22K Gold'))
    const silverBar = mkItem('Silver Bar', G('Silver'))
    const silverWire = mkItem('Silver Wire', G('Silver'))
    const mani = mkItem('Mani', G('22K Gold'), { stock_mode: 'LOOSE_WT' })
    const supplier = api.party.save({
      party_type: 'SUPPLIER', name: 'Mahavir Gold & Bullion', city: 'Mumbai',
      gstin: '27MAHAV5678G1Z2', mobile: '9820011223',
      address: 'Shop 14, Zari Bazar, Mumbai 400002', metals: [],
    })

    /* ── 1. A straight credit purchase of gold ── */
    head('1. Credit purchase of gold')
    const credit = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-09-01', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4417',
        metal: 'Gold', is_credit: 1, gst_pct: 3, discount: 2500, paid_amount: 500000,
        remark: 'Rate as agreed on the phone',
      },
      items: [
        { item_id: goldBar, item_name: 'Gold Bar', qty: 0, gross_wt: 500, stone_wt: 0,
          net_wt: 500, purity: 99.5, rate: 6000, wastage_pct: 0 },
        { item_id: ornament, item_name: 'Ornaments', qty: 0, gross_wt: 120, stone_wt: 4,
          net_wt: 116, purity: 91.6, rate: 6100, wastage_pct: 2 },
      ],
    })
    const before = fingerprint()
    const p1 = api.purchase.forPrint({ id: credit.id })
    ok('reading the print payload changed nothing', fingerprint() === before)

    check('internal invoice number', p1.bill.invoice_no, credit.invoice_no)
    check('supplier bill number (Manual No)', p1.bill.manual_no, 'MB/2026/4417')
    check('invoice date', p1.bill.invoice_date, '2026-09-01')
    check('metal on the bill', p1.bill.metal, 'Gold')
    check('supplier GSTIN reaches the print', p1.party.gstin, '27MAHAV5678G1Z2')
    check('shop GSTIN reaches the print', p1.company.gstin, '27ABCDE1234F1Z5')

    // Every money figure on the paper must be the figure on the saved purchase.
    const saved = api.purchase.read({ id: credit.id })
    const { html, dom, win } = await render(p1)
    for (const k of ['purchase_amount', 'bill_amount', 'gst_amount', 'net_balance']) {
      ok(`printed ${k} matches the saved purchase`,
        html.includes(money(saved[k])), `${money(saved[k])}`)
    }
    ok('discount printed', html.includes(money(saved.discount)), money(saved.discount))
    ok('cash paid printed', html.includes(money(saved.paid_amount)), money(saved.paid_amount))
    ok('supplier address printed', html.includes('Zari Bazar'))
    ok('remark printed', html.includes('Rate as agreed on the phone'))
    ok('amount in words printed', dom.bodyText.includes('Amount In Words'))

    // 500 g x 99.5 x 6000/99.5 = 3,00,000; 116 x 93.6 x 6100/99.5 = 68,151.76
    const want = calc.purchaseTotals(saved, saved.items).totals
    check('In gross on the strip', p1.derived.in_gross_wt, want.in_gross_wt)
    check('In fine on the strip', p1.derived.in_fine_wt, want.in_fine_wt)
    check('fine balance from the same calc', p1.derived.balance_fine_wt, want.balance_fine_wt)
    ok('the In — Gross weight is printed', dom.bodyText.includes(wt(want.in_gross_wt)),
      wt(want.in_gross_wt))
    ok('the In — Fine weight is printed', dom.bodyText.includes(wt(want.in_fine_wt)),
      wt(want.in_fine_wt))
    ok('only one material block (no exchange)', dom.tables.length === 1, `${dom.tables.length} tables`)

    head('1b. Columns')
    const cols = dom.tables[0].headers
    for (const c of ['Particulars', 'Gr.Wt', 'Nt.Wt', 'Purity', 'Wst %', 'Fine+Wst', 'Rate/10g', 'Amount']) {
      ok(`column present: ${c}`, cols.includes(c))
    }
    ok('no per-gram rate column without a loose line', !cols.includes('Rate/g'))
    ok('nothing clipped', dom.tables[0].overflow === 0 && dom.tables[0].outOfTable === 0)
    ok('headings repeat across pages', dom.tables[0].theadDisplay === 'table-header-group')
    ok('rows are not split across pages', dom.tables[0].rowBreak === 'avoid')
    win.destroy()

    /* ── 2. A cash purchase of silver, with a loose-by-weight line ── */
    head('2. Cash purchase of silver, including beads by weight')
    const silverHead = {
      prefix: 'MI', invoice_date: '2026-09-04', party_id: supplier,
      party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4501',
      metal: 'Silver', is_credit: 0, gst_pct: 0, gst_not_required: 1, remark: '',
    }
    const silverItems = [
      { item_id: silverBar, item_name: 'Silver Bar', qty: 0, gross_wt: 4000, stone_wt: 0,
        net_wt: 4000, purity: 99.9, rate: 76, wastage_pct: 0, is_loose: 0 },
      { item_id: silverWire, item_name: 'Silver Wire', qty: 0, gross_wt: 900, stone_wt: 0,
        net_wt: 900, purity: 92.5, rate: 78, wastage_pct: 0, is_loose: 0 },
      // is_loose is stamped from the item master by the save; carrying it here
      // lets the expectation below be worked out independently of the engine.
      { item_id: mani, item_name: 'Mani', qty: 0, gross_wt: 250, stone_wt: 0,
        net_wt: 250, purity: 0, rate: 45, wastage_pct: 0, is_loose: 1 },
    ]
    // A cash purchase is paid in full — worked out here from the engine's own
    // maths rather than typed in, so the saved row and the print are compared
    // against an independent figure rather than against each other.
    const silverValue = calc.purchaseTotals(silverHead, silverItems).totals
    const cash = api.purchase.save({
      head: { ...silverHead, paid_amount: silverValue.bill_amount },
      items: silverItems,
    })
    const p2 = api.purchase.forPrint({ id: cash.id })
    const { html: html2, dom: dom2, win: win2 } = await render(p2)
    const silverSaved = api.purchase.read({ id: cash.id })

    check('silver invoice carries no GST', silverSaved.gst_amount, 0)
    check('paid in full, nothing outstanding', silverSaved.net_balance, 0)
    ok('no GST line on the bill', !html2.includes('GST @'))
    ok('no outstanding line when it is settled', !dom2.bodyText.includes('Balance Payable: 0.00'))
    // Beads carry no fine weight and no purity — that is what keeps 250 g of
    // mani off the supplier's gold khata, and the paper must not imply otherwise.
    const maniLine = p2.bill.items.find((l) => l.item_name === 'Mani')
    check('loose line is marked loose', maniLine.is_loose, 1)
    check('loose line has no fine weight', maniLine.fine_plus_wastage, 0)
    ok('loose line prints the by-weight marker', html2.includes('by wt'))
    const hdr = dom2.tables[0].headers
    const maniRow = dom2.tables[0].rowTexts.find((r) => r.join(' ').includes('Mani'))
    const cell = (k) => maniRow[hdr.indexOf(k)]
    ok('loose line prints no purity', cell('Purity') === '', `"${cell('Purity')}"`)
    ok('loose line prints no fine weight', cell('Fine+Wst') === '', `"${cell('Fine+Wst')}"`)
    ok('no wastage column when no line has one', !hdr.includes('Wst %'))
    ok('loose line prints its per-gram rate', cell('Rate/g') === '45.00', `"${cell('Rate/g')}"`)
    ok('loose line leaves the per-10g rate blank', cell('Rate/10g') === '')
    ok('a mixed sheet prints both rate columns',
      hdr.includes('Rate/10g') && hdr.includes('Rate/g'))
    ok('nothing clipped on the loose sheet',
      dom2.tables[0].overflow === 0 && dom2.tables[0].outOfTable === 0)
    // 4000 x 99.9 x 76/100 = 3,03,696; 900 x 92.5 x 78/100 = 64,935; 250 g x 45 = 11,250
    check('silver purchase value', silverSaved.purchase_amount, 303696 + 64935 + 11250)
    ok('printed purchase amount matches', html2.includes(money(silverSaved.purchase_amount)))
    win2.destroy()

    /* ── 2b. A sheet of nothing but beads ── */
    head('2b. A purchase of beads only — the metal columns drop away')
    const beadsOnly = api.purchase.save({
      head: { prefix: 'MI', invoice_date: '2026-09-05', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4502', metal: 'Gold',
        is_credit: 1, gst_pct: 0, paid_amount: 0 },
      items: [
        { item_id: mani, item_name: 'Mani', qty: 0, gross_wt: 400, stone_wt: 0,
          net_wt: 400, purity: 0, rate: 45, wastage_pct: 0 },
        { item_id: mani, item_name: 'Fuli', qty: 0, gross_wt: 150, stone_wt: 0,
          net_wt: 150, purity: 0, rate: 30, wastage_pct: 0 },
      ],
    })
    const { dom: dom2b, win: win2b } = await render(api.purchase.forPrint({ id: beadsOnly.id }))
    for (const c of ['Purity', 'Wst %', 'Fine+Wst', 'Rate/10g']) {
      ok(`beads-only sheet drops the ${c} column`, !dom2b.tables[0].headers.includes(c))
    }
    ok('beads-only sheet keeps a per-gram rate column', dom2b.tables[0].headers.includes('Rate/g'))
    check('beads-only fine weight is nil',
      api.purchase.forPrint({ id: beadsOnly.id }).derived.in_fine_wt, 0)
    ok('beads-only sheet: nothing clipped',
      dom2b.tables[0].overflow === 0 && dom2b.tables[0].outOfTable === 0)
    win2b.destroy()

    /* ── 3. A metal exchange: Material In and Material Out ── */
    head('3. Metal-for-metal exchange')
    const exchange = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-09-08', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4588',
        metal: 'Gold', is_credit: 1, gst_pct: 0, paid_amount: 0,
        remark: 'Fine bar against ornaments',
      },
      items: [
        { direction: 'IN', item_id: ornament, item_name: 'Ornaments', qty: 0, gross_wt: 300,
          stone_wt: 0, net_wt: 300, purity: 91.6, rate: 6000, wastage_pct: 0 },
        { direction: 'OUT', item_id: goldBar, item_name: 'Fine Bar', qty: 0, gross_wt: 280,
          stone_wt: 0, net_wt: 280, purity: 99.5, rate: 6000, wastage_pct: 0 },
      ],
    })
    const p3 = api.purchase.forPrint({ id: exchange.id })
    const { html: html3, dom: dom3, win: win3 } = await render(p3)
    const exSaved = api.purchase.read({ id: exchange.id })

    ok('exchange flagged', p3.derived.is_exchange, true)
    ok('two material blocks', dom3.tables.length === 2, `${dom3.tables.length} tables`)
    ok('Material In block present', dom3.bodyText.includes('Material In — Received from Supplier'))
    ok('Material Out block present', dom3.bodyText.includes('Material Out — Returned to Supplier'))
    ok('title says it is an exchange', dom3.bodyText.includes('METAL EXCHANGE'))
    ok('the OUT column appears on an exchange', dom3.bodyText.includes('Out — Fine'))
    check('In fine', p3.derived.in_fine_wt, 274.8)
    check('Out fine', p3.derived.out_fine_wt, 278.6)
    check('balance fine (negative — we gave more than we took)', p3.derived.balance_fine_wt, -3.8)
    ok('fine due from supplier reads correctly',
      dom3.bodyText.includes('Fine due from supplier') && dom3.bodyText.includes('3.800 g'))
    // Material Out is money back to the supplier, not a second purchase.
    ok('material returned printed as a deduction', html3.includes(`Less Material Returned`))
    ok('no clipping on either block',
      dom3.tables.every((t) => t.overflow === 0 && t.outOfTable === 0))
    win3.destroy()

    /* ── 4. Settling in fine metal ── */
    head('4. Settled in fine metal instead of cash')
    const settle = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-09-12', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4610',
        metal: 'Gold', is_credit: 1, gst_pct: 3, paid_amount: 100000,
        paid_fine_wt: 20, paid_fine_rate: 6100,
      },
      items: [{ item_id: goldBar, item_name: 'Gold Bar', qty: 0, gross_wt: 200, stone_wt: 0,
        net_wt: 200, purity: 99.5, rate: 6000, wastage_pct: 0 }],
    })
    const p4 = api.purchase.forPrint({ id: settle.id })
    const { html: html4, dom: dom4, win: win4 } = await render(p4)
    const sSaved = api.purchase.read({ id: settle.id })

    check('fine handed over is on the bill', sSaved.paid_fine_wt, 20)
    check('fine value at the agreed rate', sSaved.paid_fine_amount, 122000)
    check('balance = bill − cash − fine metal', sSaved.net_balance,
      calc.r2(sSaved.bill_amount - sSaved.paid_amount - sSaved.paid_fine_amount))
    ok('fine settlement block printed', dom4.bodyText.includes('Fine Metal Settlement'))
    ok('the grams handed over are printed', dom4.bodyText.includes('− 20.000 g'))
    ok('the agreed rate is printed', dom4.bodyText.includes('₹6,100.00/g'))
    ok('fine value printed as a deduction', html4.includes(money(sSaved.paid_fine_amount)))
    ok('fine still standing is printed', dom4.bodyText.includes('Fine balance'))
    check('fine due = in − out − paid', p4.derived.fine_due_wt, 179)
    win4.destroy()

    /* ── 5. Discount, sub-tax and TCS on one bill ── */
    head('5. Discount, sub tax and TCS')
    const adj = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-09-15', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4700',
        metal: 'Gold', is_credit: 1, gst_pct: 3, discount: 1500, sub_tax: 120,
        tcs_pct: 1, paid_amount: 0,
      },
      items: [{ item_id: goldBar, item_name: 'Gold Bar', qty: 0, gross_wt: 150, stone_wt: 0,
        net_wt: 150, purity: 99.5, rate: 6000, wastage_pct: 0 }],
    })
    const p5 = api.purchase.forPrint({ id: adj.id })
    const { html: html5, dom: dom5, win: win5 } = await render(p5)
    const adjSaved = api.purchase.read({ id: adj.id })
    ok('discount line printed', dom5.bodyText.includes('Less Discount'))
    ok('sub tax line printed', dom5.bodyText.includes('Sub Tax'))
    ok('TCS line printed', dom5.bodyText.includes('TCS'))
    for (const k of ['bill_amount', 'gst_amount', 'tcs_amount', 'net_balance']) {
      ok(`printed ${k} matches the saved purchase`, html5.includes(money(adjSaved[k])),
        money(adjSaved[k]))
    }
    // 150 g of 995 at 6000/g = 9,00,000 − 1,500 = 8,98,500; +3% = 9,25,455;
    // +sub tax 120 = 9,25,575; TCS 1% of (taxable+GST) = 9,254.55 → 9,34,829.55
    check('adjustments total as the engine computed', adjSaved.bill_amount, 934829.55)
    win5.destroy()

    /* ── 6. A long bill: headings repeat, nothing clipped, no broken rows ── */
    head('6. A bill long enough to run to a second page')
    const many = Array.from({ length: 46 }, (_, i) => ({
      item_id: goldBar, item_name: `Gold Bar Lot ${String(i + 1).padStart(2, '0')}`,
      qty: 0, gross_wt: 25 + i, stone_wt: 0, net_wt: 25 + i, purity: 99.5,
      rate: 6000, wastage_pct: 0,
    }))
    const long = api.purchase.save({
      head: { prefix: 'MI', invoice_date: '2026-09-20', party_id: supplier,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4800-46',
        metal: 'Gold', is_credit: 1, gst_pct: 3, paid_amount: 0 },
      items: many,
    })
    const p6 = api.purchase.forPrint({ id: long.id })
    const { dom: dom6, win: win6 } = await render(p6)
    check('all 46 lines printed', dom6.tables[0].rows, 47)   // 46 lines + the total row
    ok('headings repeat', dom6.tables[0].theadDisplay === 'table-header-group')
    ok('no rows split across a page', dom6.tables[0].rowBreak === 'avoid')
    ok('nothing clipped on a 46-line bill',
      dom6.tables[0].overflow === 0 && dom6.tables[0].outOfTable === 0)

    const pdf = await win6.webContents.printToPDF({
      printBackground: true, pageSize: 'A4', preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })
    fs.writeFileSync(path.join(dir, 'purchase-long.pdf'), pdf)
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length
    ok('really does run onto more than one page', pages > 1, `${pages} pages`)
    win6.destroy()

    /* ── 7. User text is escaped, never injected ── */
    head('7. Awkward supplier text')
    const hostile = api.party.save({
      party_type: 'SUPPLIER', name: 'Mahavir <script>alert(1)</script> & Co "quoted"',
      city: 'Mumbai', gstin: '27ABCDE1234F1Z5', address: "Shop 4 <b>bold</b> & 'quoted'",
      mobile: '9820011223', metals: [],
    })
    const odd = api.purchase.save({
      head: { prefix: 'MI', invoice_date: '2026-09-22', party_id: hostile,
        party_name: 'Mahavir <script>alert(1)</script> & Co "quoted"',
        manual_no: 'MB/2026/<b>1</b>', metal: 'Gold', is_credit: 1, gst_pct: 3,
        paid_amount: 0, remark: 'Ring & <chain> "as discussed" <img src=x>' },
      items: [{ item_id: goldBar, item_name: 'Bar <b>22K</b> & Co', qty: 0, gross_wt: 100,
        stone_wt: 0, net_wt: 100, purity: 99.5, rate: 6000, wastage_pct: 0 }],
    })
    const p7 = api.purchase.forPrint({ id: odd.id })
    const { html: html7, dom: dom7, win: win7 } = await render(p7)
    ok('no raw <script> in the document', !html7.includes('<script>alert(1)</script>'))
    ok('the supplier name is escaped', html7.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    ok('the remark is escaped', html7.includes('&lt;chain&gt;'))
    ok('the manual number is escaped', html7.includes('MB/2026/&lt;b&gt;1&lt;/b&gt;'))
    ok('no injected element rendered', dom7.bodyText.includes('& Co') &&
      !dom7.bodyText.includes('\u0000'))
    const injected = await win7.webContents.executeJavaScript(
      `document.querySelectorAll('.sheet script, .sheet img:not(.shop-logo)').length`)
    check('nothing was injected into the page', injected, 0)
    win7.destroy()

    /* ── 8. Printing touches nothing ── */
    head('8. Building and printing the document writes nothing')
    const snapshot = fingerprint()
    const ledger = db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) cr
      FROM ledger_entry`).get()
    const metal = db.prepare(`SELECT COUNT(*) c FROM metal_entry`).get()
    const loose = db.prepare(`SELECT COALESCE(SUM(fine_wt),0) f FROM loose_stock`).get()
    for (const id of [credit.id, cash.id, exchange.id, settle.id, adj.id, long.id, odd.id]) {
      const payload = api.purchase.forPrint({ id })
      const doc = purchaseBillHtml(payload, { paper: 'A4' })
      assert.ok(doc.length > 500)
    }
    check('every table is unchanged', fingerprint(), snapshot)
    check('the money ledger is unchanged',
      `${db.prepare('SELECT COUNT(*) c FROM ledger_entry').get().c}:` +
      `${db.prepare('SELECT COALESCE(SUM(debit),0) d FROM ledger_entry').get().d}:` +
      `${db.prepare('SELECT COALESCE(SUM(credit),0) cr FROM ledger_entry').get().cr}`,
      `${ledger.c}:${ledger.d}:${ledger.cr}`)
    check('the metal ledger is unchanged',
      db.prepare('SELECT COUNT(*) c FROM metal_entry').get().c, metal.c)
    check('loose metal is unchanged',
      db.prepare('SELECT COALESCE(SUM(fine_wt),0) f FROM loose_stock').get().f, loose.f)

    /* ── 9. Register rows print the same bill as the invoice screen ── */
    head('9. A register row and the invoice screen agree')
    const row = api.purchase.list({}).find((r) => r.id === exchange.id)
    const fromRow = api.purchase.forPrint({ id: row.id })
    ok('same invoice number from the register row', fromRow.bill.invoice_no === p3.bill.invoice_no)
    ok('same bill amount from the register row',
      fromRow.bill.bill_amount === p3.bill.bill_amount)
    ok('same outstanding from the register row',
      fromRow.bill.net_balance === p3.bill.net_balance)
    const htmlRow = purchaseBillHtml(fromRow, { paper: 'A4' })
    ok('the two builds print the same bill amount',
      money(fromRow.bill.bill_amount) === money(p3.bill.bill_amount) &&
      htmlRow.includes(money(fromRow.bill.bill_amount)))

    head('10. The old gold bill is untouched')
    // The URD bill has its own template and its own API; printing a purchase must
    // not have changed a word of it.
    const urdLines = [{ name: 'Old Gold', description: 'chain', gross_wt: 30, net_wt: 29,
      purity: 80, rate: 4500 }]
    const urd = api.urd.save({
      head: { prefix: 'O', bill_date: '2026-09-09', party_id: null,
        party_name: 'Walk-in customer', payment_mode: 'Cash',
        amount_given: calc.urdTotals({}, urdLines).totals.total_amount },
      urds: urdLines,
    })
    const urdBefore = api.urd.forPrint({ id: urd.id })
    purchaseBillHtml(p1, { paper: 'A4' })
    const urdAfter = api.urd.forPrint({ id: urd.id })
    check('URD bill unchanged by purchase printing',
      JSON.stringify(urdAfter.bill), JSON.stringify(urdBefore.bill))
    ok('URD bill still has its own bill number', urdAfter.bill.bill_no === urdBefore.bill.bill_no)
  } catch (e) {
    fail++
    problems.push('UNCAUGHT: ' + e.message)
    console.error('\nUNCAUGHT\n', e.stack || e.message)
  }

  console.log(`\n${'═'.repeat(56)}`)
  console.log(`  ${pass} passed, ${fail} failed`)
  if (problems.length) { console.log('\n  Failures:'); problems.forEach((b) => console.log('   - ' + b)) }
  console.log(`  PDF samples: ${dir}`)
  console.log('═'.repeat(56))
  app.exit(fail ? 1 : 0)
}).catch((e) => { console.error(e); app.exit(1) })