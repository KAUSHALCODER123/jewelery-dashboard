const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { buildSync } = require('esbuild')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-cp-print-'))
app.setPath('userData', path.join(dir, 'profile'))
// Closing the font test window should leave the remaining API tests running.
app.on('window-all-closed', () => {})

function bundle(file) {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(__dirname, '../src', file)], bundle: true, platform: 'node',
    format: 'cjs', write: false, loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl' }, logLevel: 'silent',
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const invoice = {
  company: { name: 'Shop & Sons', address: 'Market Road', name_local: 'सोना & दुकान', address_local: 'बाज़ार रोड', phone: '123', state: 'Gujarat' },
  sale: { bill_no: 'S1', bill_date: '2026-01-02', prefix: 'Service', state: 'Gujarat', net_balance: 12.5,
    total_amount: 15.5, gst_pct: 3, gst_amount: 0.45, amount_received: 3,
    items: [{ item_name: 'Ring & stone', print_name_local: 'अंगूठी', gross_wt: 1.125, net_wt: 1.011, qty: 1, total_amount: 15.5 }],
    urds: [], metals: [] },
  party: {}, pending_balance: 0, amount_in_words: 'Fifteen rupees and fifty paise',
}
const settings = { upi_vpa: 'shop@bank', upi_qr_on: 'invoice' }
const cases = [
  ['UPI link encoding, amount omission and invoice gates', async () => {
    const { upiLink, upiQrSvg, withUpiQr } = bundle('print/upi.ts')
    const link = upiLink({ vpa: 'shop@bank', name: 'सोना & Sons', amount: 12.5, note: 'Bill A 1', ref: 'A&1' })
    assert.equal(link, 'upi://pay?pa=shop%40bank&pn=%E0%A4%B8%E0%A5%8B%E0%A4%A8%E0%A4%BE%20%26%20Sons&am=12.50&cu=INR&tn=Bill%20A%201&tr=A%261')
    assert.ok(!upiLink({ vpa: 'shop@bank', name: 'Shop', amount: 0 }).includes('am='))
    assert.match(upiLink({ vpa: 'shop@bank', name: "Rai's Shop (India)!" }), /pn=Rai%27s%20Shop%20%28India%29%21/)
    assert.match(await upiQrSvg(link), /<svg/)
    assert.match(await withUpiQr('bill', invoice, settings), /<svg/)
    assert.equal(await withUpiQr('bill', { ...invoice, sale: { ...invoice.sale, net_balance: 0 } }, settings), 'bill')
    assert.equal(await withUpiQr('bill', invoice, { ...settings, upi_vpa: '' }), 'bill')
  }],
  ['Estimate QR is opt-in, static and gives an amount-free instruction', async () => {
    const { withUpiQr, upiLink, upiQrSvg } = bundle('print/upi.ts')
    const estimate = { ...invoice, sale: { ...invoice.sale, prefix: 'ESM' } }
    assert.equal(await withUpiQr('bill', estimate, settings), 'bill')
    const html = await withUpiQr('bill', estimate, { ...settings, upi_qr_on: 'invoice_estimate' })
    assert.equal(await withUpiQr('bill', { ...estimate, sale: { ...estimate.sale, net_balance: 0 } },
      { ...settings, upi_qr_on: 'invoice_estimate' }), 'bill')
    assert.ok(html.includes(await upiQrSvg(upiLink({ vpa: 'shop@bank', name: invoice.company.name, note: 'Bill S1', ref: 'S1' }))))
    assert.match(html, /Scan to pay with any UPI app/)
    assert.doesNotMatch(html, /Scan to pay ₹/)
  }],
  ['Saved receipt prints a static QR and documents the payment already received', async () => {
    const { printReceipt } = bundle('lib/printing.ts')
    const { upiLink, upiQrSvg } = bundle('print/upi.ts')
    const output = []
    let receiptSettings = settings
    let received = 3
    global.window = { api: {
      settings: { all: async () => receiptSettings },
      voucher: { forPrint: async ({ id }) => id === 3 && ({
        company: invoice.company,
        receipt: { voucher_no: 'R3', voucher_date: '2026-01-02', party_name: 'A & B', amount: received, payment_type: 'Cash' },
      }) },
      print: { html: async ({ html }) => output.push(html) },
    } }
    await printReceipt(3)
    assert.match(output[0], /A &amp; B/)
    assert.match(output[0], /Amount Received/)
    assert.ok(output[0].includes(await upiQrSvg(upiLink({ vpa: 'shop@bank', name: invoice.company.name }))))
    receiptSettings = { ...settings, upi_qr_on: 'none' }
    await printReceipt(3)
    assert.doesNotMatch(output[1], /<svg/)
    receiptSettings = { ...settings, upi_vpa: '' }
    await printReceipt(3)
    assert.doesNotMatch(output[2], /<svg/)
    receiptSettings = { ...settings, print_language: 'mr' }
    await printReceipt(3)
    assert.match(output[3], /मिळालेली रक्कम<span class="print-en">Amount Received<\/span>/)
    received = 0
    await printReceipt(3)
    assert.doesNotMatch(output[4], /<svg/)
    await printReceipt(4)
    assert.equal(output.length, 5)
  }],
  ['Invoice and estimate entry points use the selected print language and QR policy', async () => {
    const { buildInvoice } = bundle('lib/printing.ts')
    const { upiLink, upiQrSvg } = bundle('print/upi.ts')
    let shop = { ...settings, print_language: 'hi', invoice_config: JSON.stringify({ paper: 'THERMAL', showLogo: false }) }
    let sale = invoice.sale
    global.window = { api: {
      settings: { all: async () => shop },
      sale: { forPrint: async () => ({ ...invoice, sale }) },
    } }
    const qr = amount => upiQrSvg(upiLink({ vpa: 'shop@bank', name: invoice.company.name,
      amount, note: 'Bill S1', ref: 'S1' }))
    const thermal = await buildInvoice(1)
    assert.match(thermal.html, /receipt-header/)
    assert.match(thermal.html, /बिल नं\./)
    assert.ok(thermal.html.includes(await qr(12.5)))
    shop = { ...shop, invoice_config: JSON.stringify({ paper: 'A4', showLogo: false }) }
    const full = await buildInvoice(1)
    assert.ok(full.html.includes(await qr(12.5)))
    assert.match(full.html, /shop@bank<\/div><\/div><\/div>$/)
    sale = { ...sale, prefix: 'ESM' }
    assert.doesNotMatch((await buildInvoice(1)).html, /<svg/)
    shop = { ...shop, upi_qr_on: 'invoice_estimate' }
    const estimate = await buildInvoice(1)
    assert.match(estimate.html, /अनुमान पत्र/)
    assert.ok(estimate.html.includes(await qr()))
  }],
  ['TSPL exact job, dots, escape, ASCII and QR', () => {
    const { buildTspl, mmToDots } = require('../electron/raw-print.cjs')
    assert.equal(mmToDots(10, 203), 80)
    assert.equal(mmToDots(10, 300), 118)
    const tag = { tag: 'T01', item_name: 'Ring "A" सोना', gross_wt: 1.125, net_wt: 1.011, purity: 91.6, huid: 'ABC123', size: '12' }
    const job = buildTspl([tag], {}, 2, 'Shop')
    assert.equal(job, [
      'SIZE 100 mm,15 mm', 'GAP 2 mm,0 mm', 'DIRECTION 1', 'DENSITY 8', 'CLS',
      'TEXT 8,4,"1",0,1,1,"T01 Ring \\["]A\\["]"',
      'TEXT 8,18,"1",0,1,1,"G:1.125 N:1.011 P:91.6%"',
      'TEXT 8,32,"1",0,1,1,"HUID:ABC123 Size:12"',
      'TEXT 8,46,"1",0,1,1,"Shop"',
      'BARCODE 28,60,"128",48,0,0,2,4,"T01"', 'PRINT 1,2', '',
    ].join('\r\n'))
    assert.match(buildTspl([tag], { tspl_code: 'QR' }), /QRCODE \d+,\d+,L,3,A,0,"T01"/)
    for (const [width, height] of [[95, 12], [100, 15], [50, 25]]) {
      for (const dpi of [203, 300]) {
        for (const code of ['128', 'QR']) {
          assert.match(buildTspl([{ ...tag, tag: 'RIN00001' }], {
            tspl_width_mm: width, tspl_height_mm: height, tspl_dpi: dpi, tspl_code: code,
          }, 1, 'Shop'), /PRINT 1,1/)
        }
      }
    }
  }],
  ['Fixed English invoice matches the pre-change bytes', () => {
    const { invoiceHtml } = bundle('print/invoice.ts')
    const html = invoiceHtml(invoice, { showLogo: false }, { print_language: 'en', print_bilingual: '1' })
    assert.equal(createHash('sha256').update(html).digest('hex'), '968664b1b3002dbe4df8cc0a480bfcc63b68ac50c044839a177f6af4e3dd1610')
  }],
  ['Chromium loads both regional fonts from the printed HTML while offline', async () => {
    const { invoiceHtml } = bundle('print/invoice.ts')
    const win = new BrowserWindow({ show: false, webPreferences: { partition: 'cp-print-fonts' } })
    try {
      win.webContents.session.enableNetworkEmulation({ offline: true })
      for (const [code, sample] of [['hi', 'बिल नं.'], ['gu', 'બિલ નં.'], ['mr', 'बिल क्र.']]) {
        const html = invoiceHtml(invoice, { showLogo: false }, { print_language: code })
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        const loaded = await win.webContents.executeJavaScript(`
          document.fonts.load('700 12px "Noto Print"', ${JSON.stringify(sample)})
            .then(faces => faces.map(face => face.status))
        `)
        assert.deepEqual(loaded, ['loaded'], code)
      }
    } finally {
      win.webContents.session.disableNetworkEmulation()
      win.destroy()
    }
  }],
  ['Every print label is available in all four languages and bills can be bilingual', () => {
    const { PRINT_LABELS } = bundle('print/lang.ts')
    assert.ok(Object.keys(PRINT_LABELS).length > 50)
    for (const [key, values] of Object.entries(PRINT_LABELS)) {
      for (const code of ['en', 'hi', 'gu', 'mr']) assert.ok(values[code]?.trim(), `${key}/${code}`)
    }
    const { invoiceHtml } = bundle('print/invoice.ts')
    const { purchaseBillHtml } = bundle('print/purchase.ts')
    const { urdBillHtml } = bundle('print/urd.ts')
    const bill = { company: invoice.company, bill: { items: [], urds: [] }, derived: { is_exchange: true } }
    for (const [html, en, local] of [
      [invoiceHtml(invoice, { showLogo: false }, { print_language: 'hi' }), 'Bill No', 'बिल नं.'],
      [invoiceHtml(invoice, { paper: 'THERMAL' }, { print_language: 'hi' }), 'Customer', 'ग्राहक'],
      [purchaseBillHtml(bill, undefined, { print_language: 'gu' }), 'PURCHASE BILL', 'ખરીદી બિલ'],
      [urdBillHtml(bill, undefined, { print_language: 'mr' }), 'Date', 'दिनांक'],
    ]) {
      assert.ok(html.includes(en), en)
      assert.ok(html.includes(local), local)
      assert.match(html, /class="print-en"/)
    }
    const mono = invoiceHtml(invoice, { showLogo: false }, { print_language: 'hi', print_bilingual: '0' })
    assert.match(mono, /सोना &amp; दुकान/)
    assert.match(mono, /अंगूठी/)
    assert.match(mono, /1\.011/)
    assert.doesNotMatch(mono, /Bill No|Ring &amp; stone/)
  }],
  ['Saved data, raw sender, print counts and IPC permissions', async () => {
    const db = require('../electron/db.cjs')
    db.open(path.join(dir, 'db'))
    const api = require('../electron/api.cjs')
    const { auth, bootstrap, session } = require('../electron/auth.cjs')
    const rawModule = require('../electron/raw-print.cjs')
    const jobs = []
    let failSend = true
    const raw = rawModule.createRawPrint({
      api, getPrinters: async () => [{ name: 'TSC test' }],
      send: async (printer, bytes) => {
        if (failSend) throw new Error('Spooler is offline')
        jobs.push({ printer, tspl: bytes.toString('ascii') })
      },
    })
    assert.deepEqual(await raw.printers(), ['TSC test'])
    assert.throws(() => api.settings.savePrint({ upi_vpa: 'invalid', tag_print_mode: 'tspl' }), /valid UPI/)
    api.settings.savePrint({ tag_print_mode: 'tspl', tspl_printer: 'TSC test' })
    api.company.save({ name: 'Shop', name_local: 'दुकान', address_local: 'बाज़ार रोड' })
    assert.equal(api.company.read().name_local, 'दुकान')
    assert.equal(api.company.read().address_local, 'बाज़ार रोड')
    const group = api.itemGroup.list().find(g => g.name === '22K Gold')
    api.itemGroup.save({ ...group, print_name_local: 'अंगूठी' })
    api.itemGroup.save({ id: group.id, name: group.name, purity: group.purity, item_type_id: group.item_type_id })
    const itemId = api.item.save({ name: 'Ring', item_group_id: group.id, item_type_id: group.item_type_id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
    api.tagStock.saveBatch({ itemId, rows: [{ gross_wt: 1, purity: 91.6, huid: 'ABC123' }] })
    const [tag] = api.tagStock.list({ itemId })
    const print = () => raw.tags({ tagIds: [tag.id, tag.id], copies: 2 })
    await assert.rejects(print, /Spooler is offline/)
    assert.equal(api.tagStock.list({ itemId })[0].label_print_count, 0)
    failSend = false
    assert.equal((await print()).marked, 1)
    assert.equal(api.tagStock.list({ itemId })[0].label_print_count, 2)
    assert.equal(jobs[0].printer, 'TSC test')
    assert.match(jobs[0].tspl, /Ring.*\r\n.*\r\n.*ABC123/)
    assert.match(jobs[0].tspl, /PRINT 1,2/)
    await raw.testTag({ tspl_printer: 'TSC test', tspl_code: 'QR' })
    assert.match(jobs[1].tspl, /QRCODE.*TEST001/)
    assert.equal(api.tagStock.list({ itemId })[0].label_print_count, 2)
    await assert.rejects(() => raw.tags({ tagIds: [999999] }), /no longer available/)
    await assert.rejects(() => raw.testTag({ tspl_printer: 'Unknown' }), /installed tag printer/)
    api.settings.savePrint({ tag_print_mode: 'driver' })
    await assert.rejects(print, /printing is off/)

    const partyId = api.party.save({ name: 'Customer', party_type: 'CUSTOMER' })
    const receipt = api.voucher.save({ kind: 'RECEIPT', party_id: partyId, party_name: 'Customer', amount: 10 })
    const payment = api.voucher.save({ kind: 'PAYMENT', party_id: partyId, party_name: 'Customer', amount: 3 })
    assert.equal(api.voucher.forPrint({ id: receipt.id }).receipt.amount, 10)
    assert.equal(api.voucher.forPrint({ id: payment.id }), null)
    const supplier = api.party.save({ name: 'Supplier', party_type: 'SUPPLIER' })
    const purchase = api.purchase.save({ head: { party_id: supplier, is_credit: 1, gst_pct: 0 },
      items: [{ item_id: itemId, item_name: 'Ring', gross_wt: 1, net_wt: 1, purity: 91.6, rate: 100 }] })
    assert.equal(api.purchase.forPrint({ id: purchase.id }).bill.items[0].print_name_local, 'अंगूठी')
    const ring = api.item.list().find(row => row.id === itemId)
    api.item.save({ ...ring, print_name_local: 'सोने की अंगूठी' })
    const { print_name_local, ...oldItemForm } = ring
    api.item.save(oldItemForm)
    assert.equal(api.purchase.forPrint({ id: purchase.id }).bill.items[0].print_name_local, 'सोने की अंगूठी')

    bootstrap()
    auth.login({ username: 'admin', password: 'admin' })
    auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
    const whenReady = app.whenReady
    const handle = ipcMain.handle
    const handlers = new Map()
    const createRawPrint = rawModule.createRawPrint
    app.whenReady = () => new Promise(() => {})
    ipcMain.handle = (channel, callback) => {
      handlers.set(channel, callback)
      if (process.env.CP_PRINT_UI_DIST) handle.call(ipcMain, channel, channel === 'backup:status' ? () => ({}) : callback)
    }
    rawModule.createRawPrint = () => raw
    let guard
    try {
      const main = require('../electron/main.cjs')
      guard = main.guard
      main.registerIpc()
    } finally {
      app.whenReady = whenReady
      ipcMain.handle = handle
      rawModule.createRawPrint = createRawPrint
    }
    const ownerOnly = ['settings:savePrint', 'rawPrint:printers', 'rawPrint:testTag']
    const daily = ['rawPrint:tags', 'voucher:forPrint']
    for (const channel of [...ownerOnly, ...daily]) assert.ok(handlers.has(channel), channel)
    for (const channel of ownerOnly) assert.doesNotThrow(() => guard(channel, {}))
    session.set({ username: 'cashier', role: 'staff' })
    for (const channel of ownerOnly) assert.throws(() => guard(channel, {}), /authorised role/)
    for (const channel of daily) assert.doesNotThrow(() => guard(channel, {}))
    for (const key of [
      'upi_vpa', 'upi_payee_name', 'upi_qr_on', 'print_language', 'print_bilingual', 'tag_print_mode',
      'tspl_printer', 'tspl_dpi', 'tspl_width_mm', 'tspl_height_mm', 'tspl_gap_mm', 'tspl_offset_x_mm',
      'tspl_offset_y_mm', 'tspl_code', 'tspl_density',
    ]) assert.throws(() => guard('settings:set', { key }), /authorised role/, key)
    const invoke = (channel, payload) => handlers.get(channel)(null, payload)
    assert.equal((await invoke('rawPrint:testTag', { tspl_printer: 'TSC test' })).ok, false)
    api.settings.savePrint({ tag_print_mode: 'tspl' })
    assert.equal((await invoke('rawPrint:tags', { tagIds: [tag.id], copies: 1 })).ok, true)
    assert.match(jobs.at(-1).tspl, /PRINT 1,1/)
    assert.equal(api.tagStock.list({ itemId })[0].label_print_count, 3)
    assert.equal((await invoke('voucher:forPrint', { id: receipt.id })).data.receipt.id, receipt.id)
    if (process.env.CP_PRINT_UI_DIST) {
      const win = new BrowserWindow({ show: false, webPreferences: {
        preload: path.join(__dirname, '../electron/preload.cjs'), contextIsolation: true,
      } })
      const script = js => win.webContents.executeJavaScript(js)
      const button = label => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`
      const waitFor = async js => {
        for (let attempt = 0; attempt < 50; attempt++) {
          if (await script(js)) return
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        assert.fail(`Timed out waiting for ${js}`)
      }
      const click = async label => {
        await waitFor(`Boolean(${button(label)})`)
        await script(`${button(label)}.click()`)
      }
      try {
        for (const role of ['staff', 'manager', 'owner']) {
          session.set({ username: role, name: role, role })
          await win.loadFile(path.join(process.env.CP_PRINT_UI_DIST, 'index.html'))
          await click('Settings')
          await waitFor(`Boolean(${button('Weighing Scale')})`)
          for (const label of ['Print & Pay', 'Follow-ups']) {
            assert.equal(await script(`[...document.querySelectorAll('.tab')].some(b => b.textContent.trim() === ${JSON.stringify(label)})`), role === 'owner', `${role}: ${label}`)
          }
          await click('Weighing Scale')
          await waitFor("document.body.textContent.includes('Connection & Live Reading')")
          if (role === 'owner') {
            await waitFor("document.body.textContent.includes('Save Scale Settings')")
            await click('Print & Pay')
            await waitFor("document.body.textContent.includes('UPI ID')")
            await script("[...document.querySelectorAll('.tab')].find(b => b.textContent.trim() === 'Follow-ups').click()")
            await waitFor("document.body.textContent.includes('Order Due / Overdue')")
          } else {
            assert.equal(await script("document.body.textContent.includes('Save Scale Settings')"), false)
          }
        }
      } finally { win.destroy() }
    }
    auth.logout()
    for (const channel of [...ownerOnly, ...daily]) assert.equal((await invoke(channel, {})).ok, false, channel)
  }],
]

app.whenReady().then(async () => {
  let failed = 0
  for (const [name, test] of cases) {
    try { await test(); console.log(`PASS: ${name}`) }
    catch (error) { failed++; console.error(`FAIL: ${name}`, error) }
  }
  console.log(`${cases.length - failed} passed, ${failed} failed`)
  app.exit(failed ? 1 : 0)
}).catch(error => { console.error(error); app.exit(1) })
