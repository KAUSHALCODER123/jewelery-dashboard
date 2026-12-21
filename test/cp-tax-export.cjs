const assert = require('node:assert/strict')
const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')
const { buildTallyXml, buildTallyExport, buildGstr1 } = require('../electron/tax-export.cjs')
const voucher = { type: 'Sales', docType: 'sale', id: 7, date: '2026-07-21', number: 'S&1', party: 'A < B', entries: [
  { ledger: 'A < B', amount: -103.01, parent: 'Sundry Debtors' },
  { ledger: 'Sales Gold 3%', amount: 100, parent: 'Sales Accounts' },
  { ledger: 'Output CGST', amount: 1.50, parent: 'Duties & Taxes' },
  { ledger: 'Output SGST', amount: 1.50, parent: 'Duties & Taxes' },
] }
const result = buildTallyXml({ company: 'A & Co', vouchers: [voucher] })
assert.match(result.vouchers, /REMOTEID="parivar-sale-7"/)
assert.match(result.vouchers, /S&amp;1/)
assert.match(result.masters, /A &lt; B/)
assert.match(result.masters, /Duties &amp; Taxes/)
assert.match(result.vouchers, /<LEDGERNAME>Round Off<\/LEDGERNAME>/)
const amounts = [...result.vouchers.matchAll(/<AMOUNT>(-?\d+\.\d{2})<\/AMOUNT>/g)].map(m => Math.round(Number(m[1]) * 100))
assert.equal(amounts.reduce((a, b) => a + b, 0), 0)
assert.equal(buildTallyXml({ company: 'A & Co', vouchers: [voucher] }).vouchers, result.vouchers)
for (const entry of voucher.entries) assert.ok(result.masters.includes(`<NAME>${entry.ledger.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</NAME>`))
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [voucher, voucher] }), /Duplicate document identity/)
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [{ ...voucher, date: '2026-02-31' }] }), /Invalid voucher date/)
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [{ ...voucher, entries: voucher.entries.slice(0, 2) }] }), /does not balance/)
console.log('PASS: Tally XML escaping, stable identity, balanced voucher and masters')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-cp-tax-'))
app.setPath('userData', path.join(temp, 'profile'))
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs')
  const api = require('../electron/api.cjs')
  let pass = 1
  let fail = 0
  const check = (label, fn) => {
    try { fn(); pass++; console.log('PASS:', label) }
    catch (error) { fail++; console.error('FAIL:', label, error.stack) }
  }
  const checkAsync = async (label, fn) => {
    try { await fn(); pass++; console.log('PASS:', label) }
    catch (error) { fail++; console.error('FAIL:', label, error.stack) }
  }
  try {
    db.open(temp)
    const day = '2026-07-21'
    const range = { from: '2026-07-01', to: '2026-07-31' }
    const period = { month: 7, year: 2026 }
    api.company.save({ name: 'Parivar & Co', gstin: '27AAAAA0000A1Z2' })
    const party = (name, state, gstin = '', party_type = 'CUSTOMER') =>
      api.party.save({ name, state, gstin, party_type, metals: [] })
    const buyer = party('A & B Jewellers', 'Maharashtra', '27ABCDE1234F1Z0')
    const consumer = party('Gujarat Customer', 'Gujarat')
    const supplier = party('Bullion Co', 'Maharashtra', '27ZZZZZ9999Z1Z8', 'SUPPLIER')
    const group = api.itemGroup.list().find(g => g.name === '22K Gold')
    const itemId = api.item.save({ name: 'Ring', item_type_id: group.item_type_id,
      item_group_id: group.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
    function sell(party_id, state, weight, extra = {}) {
      const { head, rate = 5000, ...options } = extra
      return api.sale.save({
        head: { prefix: 'COM', bill_date: day, party_id, state, is_credit: 1,
          gst_pct: 3, payment_mode: 'Cash', ...head },
        items: [{ item_id: itemId, item_name: 'Ring', hsn: '7113', gross_wt: weight,
          net_wt: weight, purity: 100, rate_per_gm: rate, mkg_per_gm: 20 }],
        ...options,
      })
    }
    function returnSale(sale, party_id, weight) {
      return api.saleReturn.save({
        head: { return_date: day, against_sale_id: sale.id, party_id, refund_amount: 0 },
        items: [{ sale_line_no: api.sale.read({ id: sale.id }).items[0].line_no,
          item_id: itemId, item_name: 'Ring', gross_wt: weight, net_wt: weight, purity: 100 }],
      })
    }
    const sale = sell(buyer, 'Maharashtra', 10, {
      head: { bill_discount: 100, tcs_pct: 1, amount_received: 5000 },
      urds: [{ name: 'Old Gold', gross_wt: 1, net_wt: 1, purity: 100, rate: 1000 }],
      payments: [{ mode: 'Cash', amount: 2000 }, { mode: 'UPI', amount: 3000 }],
    })
    const large = sell(consumer, 'Gujarat', 25)
    const smallInter = sell(consumer, 'Gujarat', 3)
    const smallLocal = sell(null, 'Maharashtra', 1, { rate: 5000.34, head: { is_credit: 0, other_amount: 0.33 } })
    const credit = returnSale(sale, buyer, 2)
    returnSale(large, consumer, 2)
    returnSale(smallInter, consumer, 1)
    const voidSale = sell(buyer, 'Maharashtra', 1)
    const voidNote = returnSale(voidSale, buyer, 1)
    api.saleReturn.remove({ id: voidNote.id })
    api.sale.remove({ id: voidSale.id })

    const purchase = api.purchase.save({
      head: { invoice_date: day, party_id: supplier, state: 'Maharashtra', metal: 'Gold', is_credit: 1, gst_pct: 3, paid_amount: 800 },
      items: [{ item_name: 'Bar', gross_wt: 40, net_wt: 40, purity: 100, rate: 5000 }],
    })
    const debit = api.purchaseReturn.save({
      head: { return_date: day, party_id: supplier, against_purchase_id: purchase.id, gst_pct: 3, received_amount: 0 },
      items: [{ item_name: 'Bar', gross_wt: 4, net_wt: 4, purity: 100, rate_per_gm: 5000 }],
    })
    api.urd.save({ head: { bill_date: day, payment_mode: 'Cash' },
      urds: [{ name: 'Old Gold', gross_wt: 1, net_wt: 1, purity: 100, rate: 2000 }] })
    const receipt = api.voucher.save({ kind: 'RECEIPT', voucher_date: day, party_id: buyer, amount: 300, payment_type: 'Bank' })
    const expense = api.account.list().find(a => a.name === 'Shop Expenses')
    api.voucher.save({ kind: 'PAYMENT', voucher_date: day, account_id: expense.id, amount: 200, payment_type: 'Cash' })

    const paise = x => Math.round(x * 100)
    const total = (rows, fn) => rows.reduce((sum, r) => sum + paise(fn(r)), 0)
    let tally
    check('legacy invoice tax rows reprint as issued, while new invoices split odd paise exactly', () => {
      const { outputFiles } = buildSync({
        entryPoints: [path.join(__dirname, '../src/print/invoice.ts')], bundle: true, platform: 'node',
        format: 'cjs', write: false, loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl' }, logLevel: 'silent',
      })
      const mod = { exports: {} }
      new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
      const { invoiceHtml } = mod.exports
      for (const paper of ['A4', 'THERMAL']) {
        const payload = api.sale.forPrint({ id: smallLocal.id })
        const options = { paper, showLogo: false }
        const taxRows = html => html.match(/(?:[CIS]GST)[^<]*(?:<[^>]+>)+[^<]+/g) || []
        const current = invoiceHtml(payload, options)
        assert.match(current, /75\.31/)
        assert.match(current, /75\.30/)
        // Older databases contain no saved tax classification. The old exact
        // state comparison treated a code versus a state name as inter-state.
        const legacy = { ...payload, sale: { ...payload.sale, gst_intra: null, state: '27' } }
        const oldInter = invoiceHtml({ ...legacy, sale: { ...legacy.sale, state: 'Gujarat' } }, options)
        assert.deepEqual(taxRows(invoiceHtml(legacy, options)), taxRows(oldInter))
        assert.match(invoiceHtml(legacy, options), /IGST/)
        const oldLocal = invoiceHtml({ ...legacy, sale: { ...legacy.sale, state: 'Maharashtra' } }, options)
        assert.match(oldLocal, /CGST/)
        assert.doesNotMatch(oldLocal, /75\.30/)
      }
    })
    check('Tally maps all documents from saved postings', () => {
      tally = buildTallyExport(db.get(), range)
      const sales = tally.documents.find(v => v.docType === 'sale' && v.id === sale.id)
      const amount = name => sales.entries.find(e => e.ledger === name)?.amount
      assert.equal(amount('Cash'), -2000)
      assert.equal(amount('Bank'), -3000)
      assert.equal(amount('Old Gold Purchase (URD)'), -1000)
      assert.equal(amount('Making Charges'), 200)
      assert.equal(amount('Discount'), -100)
      assert.equal(amount('Output CGST'), 751.50)
      assert.equal(amount('Output SGST'), 751.50)
      assert.ok(amount('TCS') > 0)
      assert.match(tally.masters, /<NAME>A &amp; B Jewellers<\/NAME><PARENT>Sundry Debtors<\/PARENT>/)
      assert.match(tally.masters, /<NAME>Bullion Co<\/NAME><PARENT>Sundry Creditors<\/PARENT>/)
      assert.match(tally.masters, /<PARTYGSTIN>27ABCDE1234F1Z0<\/PARTYGSTIN>/)
      assert.match(tally.masters, /<NAME>Cash Sales<\/NAME>/)
      assert.equal(tally.documents.find(v => v.docType === 'sale' && v.id === smallLocal.id).party, 'Cash Sales')
      assert.equal(tally.documents.find(v => v.docType === 'sale-return' && v.id === credit.id).type, 'Credit Note')
      assert.equal(tally.documents.find(v => v.docType === 'purchase-return' && v.id === debit.id).type, 'Debit Note')
      assert.ok(tally.documents.some(v => v.type === 'Receipt'))
      assert.ok(tally.documents.some(v => v.type === 'Payment'))
      assert.ok(tally.documents.some(v => v.docType === 'urd'))
      for (const v of tally.documents) {
        assert.equal(total(v.entries, e => e.amount), 0, v.number)
      }
      const only = buildTallyExport(db.get(), { ...range, include: ['sales'], ledgerMap: { bank: 'Shop Bank' } })
      assert.equal(only.documents.length, 4)
      assert.match(only.vouchers, /<LEDGERNAME>Shop Bank<\/LEDGERNAME>/)
    })
    check('Tally nets to the same account balances as the trial balance', () => {
      const tb = api.reports.trialBalance(range)
      const balance = name => total(tb.cr.filter(r => r.name === name), r => r.amount) -
        total(tb.dr.filter(r => r.name === name), r => r.amount)
      const accounts = tally.documents.flatMap(v => v.entries)
      const net = (predicate) => total(accounts.filter(predicate), e => e.amount)
      const named = (...names) => net(e => names.includes(e.ledger))
      assert.equal(named('Cash'), balance('Cash Account'))
      assert.equal(named('Bank'), balance('Bank Account'))
      assert.equal(named('Sales Gold 3%', 'Making Charges'), balance('Sales Account'))
      assert.equal(named('Other Charges'), balance('Other Charges'))
      assert.equal(named('Purchase Gold'), balance('Purchase Account'))
      assert.equal(named('Old Gold Purchase (URD)'), balance('Old Gold Purchase'))
      assert.equal(named('Discount'), balance('Discount Allowed'))
      assert.equal(named('TCS'), balance('TCS Payable'))
      assert.equal(net(e => e.parent === 'Duties & Taxes' && e.ledger !== 'TCS'), balance('GST Payable'))
      assert.equal(net(e => e.parent === 'Sundry Debtors'), balance('Sundry Debtors'))
      assert.equal(net(e => e.parent === 'Sundry Creditors'), balance('Sundry Creditors'))
      assert.equal(named('Shop Expenses'), balance('Shop Expenses'))
      assert.equal(tb.difference, 0)
      console.log('Trial balance reconciliation', JSON.stringify({ dr: tb.drTotal, cr: tb.crTotal, difference: tb.difference }))
    })
    const ledgerAmounts = (docType, id, type) => {
      const document = tally.documents.find(v => v.docType === docType && v.id === id)
      assert.equal(document.type, type)
      assert.equal(total(document.entries, e => e.amount), 0)
      return Object.fromEntries(document.entries.map(e => [e.ledger, e.amount]))
    }
    check('inter-state sale posts IGST only', () => {
      const amounts = ledgerAmounts('sale', large.id, 'Sales')
      assert.equal(amounts['Output IGST'], api.sale.read({ id: large.id }).gst_amount)
      assert.equal(amounts['Output CGST'], undefined)
      assert.equal(amounts['Output SGST'], undefined)
    })
    check('credit note reverses both output GST legs', () => {
      const amounts = ledgerAmounts('sale-return', credit.id, 'Credit Note')
      assert.equal(paise(amounts['Output CGST']) + paise(amounts['Output SGST']), -paise(api.saleReturn.read({ id: credit.id }).gst_amount))
      assert.ok(amounts['Output CGST'] < 0 && amounts['Output SGST'] < 0)
    })
    check('purchase posts input CGST and SGST as debits', () => {
      const amounts = ledgerAmounts('purchase', purchase.id, 'Purchase')
      const savedTax = paise(api.purchase.read({ id: purchase.id }).gst_amount)
      assert.equal(paise(amounts['Input CGST']), -Math.ceil(savedTax / 2))
      assert.equal(paise(amounts['Input SGST']), -Math.floor(savedTax / 2))
      assert.equal(amounts['Input IGST'], undefined)
    })
    check('receipt debits bank and credits the customer', () => {
      const amounts = ledgerAmounts('receipt', receipt.id, 'Receipt')
      assert.deepEqual(amounts, { Bank: -300, 'A & B Jewellers': 300 })
    })
    check('successful invoice and credit-note deletes write cancellation audit rows', () => {
      assert.equal(api.sale.read({ id: voidSale.id }), null)
      assert.equal(api.saleReturn.read({ id: voidNote.id }), null)
      const audit = db.get().prepare("SELECT entity, business_date, before_json FROM audit_event WHERE operation='remove' ORDER BY id").all()
      assert.deepEqual(audit.map(r => [r.entity, r.business_date, JSON.parse(r.before_json).return_no || JSON.parse(r.before_json).bill_no]),
        [['sale_return', day, voidNote.return_no], ['sale', day, voidSale.bill_no]])
    })
    check('GSTR-1 classifies invoices, notes, HSN grams and cancelled numbers', () => {
      const { json, problems } = buildGstr1(db.get(), api.reports, period)
      assert.equal(json.fp, '072026')
      assert.equal(json.b2b[0].inv[0].inum, sale.bill_no)
      assert.equal(json.b2cl[0].inv[0].inum, large.bill_no)
      assert.deepEqual(json.b2cs.map(r => r.sply_ty).sort(), ['INTER', 'INTRA'])
      assert.equal(json.b2cs.find(r => r.sply_ty === 'INTER').txval, 10040)
      const oddTax = json.b2cs.find(r => r.sply_ty === 'INTRA')
      assert.equal(oddTax.camt, 75.31)
      assert.equal(oddTax.samt, 75.30)
      assert.equal(json.cdnr[0].nt[0].nt_num, credit.return_no)
      assert.equal(json.cdnur[0].typ, 'B2CL')
      assert.equal(json.hsn.hsn_b2b[0].hsn_sc, '7113')
      assert.equal(json.hsn.hsn_b2b[0].uqc, 'GMS')
      assert.equal(json.hsn.hsn_b2b[0].qty, 8)
      assert.equal(json.hsn.hsn_b2c[0].qty, 26)
      assert.deepEqual(json.doc_issue.doc_det.map(d => [d.doc_num, d.docs[0].totnum, d.docs[0].cancel, d.docs[0].net_issue]),
        [[1, 5, 1, 4], [5, 4, 1, 3]])
      assert.equal(problems.filter(p => p.code === 'cancelled').length, 2)

      const details = rows => rows.flatMap(r => r.itms.map(i => i.itm_det))
      const sales = [...details(json.b2b.flatMap(r => r.inv)), ...details(json.b2cl.flatMap(r => r.inv)), ...json.b2cs]
      const notes = details([...json.cdnr.flatMap(r => r.nt), ...json.cdnur])
      const report = api.reports.gstReturn({ direction: 'OUT', ...range }).totals
      const hsn = [...json.hsn.hsn_b2b, ...json.hsn.hsn_b2c]
      for (const [field, screen] of Object.entries({ txval: 'taxable', camt: 'cgst', samt: 'sgst', iamt: 'igst' })) {
        assert.equal(total(sales, r => r[field]) - total(notes, r => r[field]), paise(report[screen]), screen)
        assert.equal(total(hsn, r => r[field]), paise(report[screen]), `HSN ${screen}`)
      }
      assert.equal(total(hsn, r => r.camt + r.samt + r.iamt), paise(report.gst))
      const summary = api.reports.hsnSummary(range).totals
      assert.equal(total(hsn, r => r.txval), paise(summary.taxable))
      assert.equal(total(hsn, r => r.camt + r.samt + r.iamt), paise(summary.tax))
      console.log('GST reconciliation', JSON.stringify(report))
      if (process.env.CP_TAX_SHOW_SAMPLE) {
        console.log(tally.vouchers.match(/<VOUCHER VCHTYPE="Sales".*?<\/VOUCHER>/)[0])
        console.log(JSON.stringify(json))
      }
    })
    const { auth, bootstrap, session } = require('../electron/auth.cjs')
    bootstrap()
    auth.login({ username: 'admin', password: 'admin' })
    auth.changePassword({ currentPassword: 'admin', newPassword: 'test-only' })
    const ready = app.whenReady
    const ipcHandle = ipcMain.handle
    const handlers = new Map()
    app.whenReady = () => new Promise(() => {})
    ipcMain.handle = (channel, fn) => {
      handlers.set(channel, fn)
      ipcHandle.call(ipcMain, channel, fn)
    }
    try { require('../electron/main.cjs').registerIpc() }
    finally { app.whenReady = ready; ipcMain.handle = ipcHandle }
    const invoke = (channel, body = {}) => handlers.get(channel)({}, body)
    await checkAsync('IPC protects exports and keeps saved ledger settings owner-only', async () => {
      session.set({ username: 'staff', role: 'staff' })
      for (const name of ['tallyConfig', 'tally', 'tallyCompanies', 'tallySend', 'gstr1Preview', 'gstr1']) {
        const result = await invoke(`taxExport:${name}`)
        assert.equal(result.ok, false)
        assert.match(result.error, /restricted to an authorised role/)
      }
      session.set({ username: 'manager', role: 'manager' })
      assert.equal((await invoke('taxExport:tallyConfig')).ok, true)
      assert.equal((await invoke('taxExport:gstr1Preview', period)).ok, true)
      const mapping = { key: 'tally_ledger_map', value: '{"bank":"Business Bank"}' }
      assert.equal((await invoke('settings:set', mapping)).ok, false)
      const address = { key: 'tally_connection', value: '{"host":"127.0.0.1","port":9000}' }
      assert.equal((await invoke('settings:set', address)).ok, false)
      session.set({ username: 'admin', role: 'owner' })
      assert.equal((await invoke('settings:set', mapping)).ok, true)
      assert.equal((await invoke('taxExport:tallyConfig')).data.ledgerMap.bank, 'Business Bank')
      assert.match(buildTallyExport(db.get(), range).vouchers, /<LEDGERNAME>Business Bank<\/LEDGERNAME>/)
    })
    await checkAsync('IPC writes reviewed JSON and separate XML files through save dialogs', async () => {
      const dialogs = []
      const answers = []
      const saveDialog = dialog.showSaveDialog
      dialog.showSaveDialog = async options => {
        dialogs.push(options)
        const filePath = answers.shift()
        return filePath ? { filePath } : { canceled: true }
      }
      const masterPath = path.join(temp, 'masters.xml')
      const vouchersPath = path.join(temp, 'vouchers.xml')
      const jsonPath = path.join(temp, 'gstr1.json')
      try {
        answers.push(masterPath)
        assert.deepEqual((await invoke('taxExport:tally', range)).data, { saved: false })
        assert.equal(fs.existsSync(masterPath), false)
        answers.push(masterPath, vouchersPath)
        assert.equal((await invoke('taxExport:tally', range)).data.saved, true)
        assert.match(fs.readFileSync(masterPath, 'utf8'), /<ID>All Masters<\/ID>/)
        assert.match(fs.readFileSync(vouchersPath, 'utf8'), /<ID>Vouchers<\/ID>/)
        const { review } = (await invoke('taxExport:gstr1Preview', period)).data
        assert.equal((await invoke('taxExport:gstr1', { ...period, review: 'stale' })).ok, false)
        answers.push(jsonPath)
        assert.equal((await invoke('taxExport:gstr1', { ...period, review })).data.saved, true)
        assert.equal(JSON.parse(fs.readFileSync(jsonPath, 'utf8')).fp, '072026')
        assert.equal(dialogs.at(-1).defaultPath, 'GSTR1_27AAAAA0000A1Z2_072026.json')
      } finally { dialog.showSaveDialog = saveDialog }
    })
    if (process.env.CP_TAX_UI_DIST) {
      await checkAsync('GST Reports and Accounting Books open the export dialogs through the preload bridge', async () => {
        const win = new BrowserWindow({ show: false, webPreferences: {
          preload: path.join(__dirname, '../electron/preload.cjs'), contextIsolation: true,
        } })
        const script = js => win.webContents.executeJavaScript(js)
        const waitFor = async js => {
          for (let attempt = 0; attempt < 50; attempt++) {
            if (await script(js)) return
            await new Promise(resolve => setTimeout(resolve, 100))
          }
          throw new Error(`Timed out waiting for ${js}`)
        }
        const button = label => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`
        const click = async label => {
          await waitFor(`Boolean(${button(label)})`)
          await script(`${button(label)}.click()`)
        }
        try {
          await win.loadFile(path.join(process.env.CP_TAX_UI_DIST, 'index.html'))
          await click('GST Reports')
          await click('GSTR-1 file (JSON)')
          await click('Check for problems')
          await waitFor("document.querySelector('[role=dialog]').textContent.includes('No problems found')")
          await script("document.querySelector('[role=dialog] [aria-label=Close]').click()")
          await click('Send to Tally')
          await waitFor("document.querySelector('[role=dialog] input[aria-label=Bank]')?.value === 'Business Bank'")
          await script("document.querySelector('[role=dialog] [aria-label=Close]').click()")
          await click('Accounting Books')
          await click('Send to Tally')
          await waitFor("document.querySelector('[role=dialog] input[aria-label=Bank]')?.value === 'Business Bank'")
        } finally { win.destroy() }
      })
    }
    check('GSTR-1 pre-flight reports malformed GSTIN, state and HSN', () => {
      const invalid = party('Incomplete buyer', 'Unknown', '27ABCDE1234F1Z9')
      const bad = sell(invalid, 'Unknown', 1)
      db.get().prepare("UPDATE sale_item SET hsn='' WHERE sale_id=?").run(bad.id)
      const { problems } = buildGstr1(db.get(), api.reports, period)
      for (const code of ['buyer-gstin', 'state-code', 'hsn']) {
        assert.ok(problems.some(p => p.code === code && p.document === bad.bill_no && p.blocking), code)
      }
    })
    check('Stock settlements follow the GST reports and export on their actual side', () => {
      const day = '2026-08-01'
      const range = { from: day, to: day }
      const settle = (party_id, direction) => api.stockSettlement.save({
        settle_date: day, party_id, direction, metal: 'Silver', fine_wt: 10,
        rate_per_gm: 100, making_amount: 10, gst_pct: 3, paid_amount: 100,
      })
      const inward = settle(supplier, 'OUT')
      const outward = settle(buyer, 'IN')
      const voidSettlement = settle(buyer, 'IN')
      api.stockSettlement.remove({ id: voidSettlement.id })
      const tally = buildTallyExport(db.get(), range)
      assert.deepEqual(tally.documents.map(v => [v.number, v.type]),
        [[inward.settle_no, 'Purchase'], [outward.settle_no, 'Sales']])
      assert.match(tally.vouchers, /<LEDGERNAME>Sales Silver 3%<\/LEDGERNAME>/)
      assert.match(tally.vouchers, /<LEDGERNAME>Purchase Silver<\/LEDGERNAME>/)
      const { json, problems } = buildGstr1(db.get(), api.reports, { month: 8, year: 2026 })
      assert.equal(json.b2b[0].inv[0].inum, outward.settle_no)
      assert.equal(json.hsn.hsn_b2b[0].hsn_sc, '7106')
      assert.equal(json.hsn.hsn_b2b[0].qty, 10)
      assert.equal(json.doc_issue.doc_det[0].docs[0].cancel, 1)
      assert.ok(problems.some(p => p.code === 'cancelled' && p.document === voidSettlement.settle_no))
    })
    check('GST-free sale and return numbers do not enter the tax document counts', () => {
      const day = '2026-09-01'
      const makeEstimateReturn = () => {
        const sale = sell(buyer, '27', 1, { head: { bill_date: day, gst_not_required: 1 } })
        return api.saleReturn.save({
          head: { return_date: day, against_sale_id: sale.id, party_id: buyer, refund_amount: 0 },
          items: [{ sale_line_no: 1, item_id: itemId, gross_wt: 1, net_wt: 1 }],
        })
      }
      makeEstimateReturn()
      const removed = makeEstimateReturn()
      api.saleReturn.remove({ id: removed.id })
      const { json } = buildGstr1(db.get(), api.reports, { month: 9, year: 2026 })
      assert.deepEqual(json.doc_issue.doc_det, [])
    })
  } catch (error) {
    fail++
    console.error(error.stack)
  } finally {
    db.close()
    console.log(`${pass} passed, ${fail} failed`)
    app.exit(fail ? 1 : 0)
  }
})
