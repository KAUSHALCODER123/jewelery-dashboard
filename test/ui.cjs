/** Headless UI check: mounts the built app, visits every screen, reports console errors. */
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
const dist = process.env.PARIVAR_TEST_DIST_DIR || path.join(__dirname, '..', 'dist')

process.on('unhandledRejection', (e) => {
  console.error('UNHANDLED', e && (e.stack || e.message || e))
  process.exit(1)
})
// Watchdog: never let a stuck page hold the run open.
setTimeout(() => { console.error('TIMEOUT after 90s'); process.exit(1) }, 90_000).unref()

// Give each run its own Chromium profile — otherwise two test processes
// fight over the same cache directory and the slower one flakes.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-ui-'))
  const db = require('../electron/db.cjs')
  db.open(tmp)
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  bootstrap()
  auth.login({ username: 'admin', password: 'admin' })  // harness signs in as owner
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })

  const { dashboard } = require('../electron/dashboard.cjs')
  const { followups } = require('../electron/followups.cjs')
  const photo = require('../electron/photos.cjs')
  const thumbnailRequests = []
  const { waBroadcast } = require('../electron/wa-broadcast.cjs')
  const preorders = require('../electron/preorders.cjs').createPreorders(api)
  for (const [g, ms] of Object.entries({ ...api, auth, dashboard, followups, preorders, photo, waBroadcast }))
    for (const [n, fn] of Object.entries(ms))
      ipcMain.handle(`${g}:${n}`, async (_e, p) => {
        if (g === 'photo') thumbnailRequests.push({ method: n, payload: p })
        try { return { ok: true, data: await fn(p ?? {}) } }
        catch (e) { return { ok: false, error: e.message } }
      })
  ipcMain.handle('app:info', () => ({ version: '1.0.0', dataDir: tmp }))
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))
  ipcMain.handle('backup:status', () => ({}))
  const printed = []
  ipcMain.handle('print:html', (_e, { html }) => {
    printed.push(html)
    return { ok: true }
  })
  ipcMain.handle('send:whatsapp', () => ({ ok: true }))
  ipcMain.handle('send:whatsappFile', () => ({ ok: true, attached: true }))
  ipcMain.handle('print:pdfFile', () => ({ ok: true, filePath: 'C:\\Temp\\bill.pdf' }))
  ipcMain.handle('file:reveal', () => ({ ok: true }))
  ipcMain.handle('send:sms', () => ({ ok: true }))
  ipcMain.handle('send:email', () => ({ ok: true }))

  // Minimal data so the screens have something to render.
  const groups = api.itemGroup.list()
  const g22 = groups.find((g) => g.name === '22K Gold')
  api.metalRate.save({ rates: [{ item_group_id: g22.id, rate_per_gm: 6000 }] })
  const itemId = api.item.save({
    name: 'Ring', item_type_id: g22.item_type_id, item_group_id: g22.id,
    design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
  })
  const otherItem = api.item.save({
    name: 'Bangle', item_type_id: g22.item_type_id, item_group_id: g22.id,
    design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
  })
  const dataUrl = nativeImage.createFromBuffer(Buffer.alloc(16, 200), { width: 2, height: 2 }).toDataURL()
  for (const ownerId of [otherItem, itemId]) await photo.add({ ownerType: 'item', ownerId, source: 'camera', dataUrl })
  api.tagStock.saveBatch({ itemId, rows: [{ gross_wt: 12, purity: 91.6 }, { gross_wt: 12, purity: 91.6 }] })
  const partyId = api.party.save({ party_type: 'CUSTOMER', name: 'Sandip Jain', opening_balance: 9500, opening_dr_cr: 'Dr', metals: [] })
  api.party.save({ party_type: 'SUPPLIER', name: 'Mahavir Gold', metals: [] })
  api.settings.savePrint({ upi_vpa: 'shop@bank', upi_qr_on: 'invoice_estimate', print_language: 'hi' })
  const [saleTag, estimateTag] = api.tagStock.list({ itemId })
  const makeSale = (prefix, tag) => api.sale.save({
    head: { prefix, party_id: partyId, party_name: 'Sandip Jain', is_credit: 1, gst_pct: 0 },
    items: [{ tag: tag.tag, tag_stock_id: tag.id, item_id: itemId, item_name: 'Ring',
      gross_wt: 12, net_wt: 12, purity: 91.6, rate_per_gm: 100 }],
  })
  const sale = makeSale('COM', saleTag)
  const estimate = makeSale('ESM', estimateTag)
  const receipt = api.voucher.save({ kind: 'RECEIPT', party_id: partyId, party_name: 'Sandip Jain', amount: 100 })

  const w = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.cjs'),
      contextIsolation: true, sandbox: false,
    },
  })

  const errors = []
  w.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2 && !/Content-Security-Policy/.test(msg)) errors.push(msg.slice(0, 200))
  })
  w.webContents.on('render-process-gone', (_e, d) => errors.push('CRASH ' + JSON.stringify(d)))

  await w.loadFile(path.join(dist, 'index.html'))
  await new Promise((r) => setTimeout(r, 1500))

  // Discovered from the sidebar rather than hard-coded: a screen added to the
  // app without being added to a list here would otherwise never be rendered by
  // any test, and the suite would stay green while shipping it untouched.
  const screens = await w.webContents.executeJavaScript(`
    [...document.querySelectorAll('.nav-item')].map(b => b.textContent.trim())
      .filter(Boolean)
  `)
  if (!screens.length) throw new Error('No nav items found — did the app render?')

  const results = []
  for (const name of screens) {
    const before = errors.length
    const r = await w.webContents.executeJavaScript(`(async () => {
      const btn = [...document.querySelectorAll('.nav-item')]
        .find(b => b.textContent.trim().startsWith(${JSON.stringify(name)}))
      if (!btn) return { found: false }
      btn.click()
      await new Promise(r => setTimeout(r, 550))
      return {
        found: true,
        title: document.querySelector('.page-title')?.textContent,
        nodes: document.querySelector('.content')?.querySelectorAll('*').length ?? 0,
      }
    })()`)
    results.push({ screen: name, ...r, newErrors: errors.length - before })
  }

  console.log('SCREENS ' + JSON.stringify(results, null, 1))
  const clickWhenReady = async (expression) => {
    const clicked = await w.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 100; i++) {
        const target = ${expression}
        if (target) { target.click(); return true }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return false
    })()`)
    assert.ok(clicked, expression)
  }
  const nav = name => clickWhenReady(`[...document.querySelectorAll('.nav-item')]
    .find(button => button.textContent.trim().startsWith(${JSON.stringify(name)}))`)
  const salePrint = billNo => clickWhenReady(`[...document.querySelectorAll('.data tbody tr')]
    .find(row => row.firstElementChild.textContent === ${JSON.stringify(billNo)})?.querySelector('button[title="Print"]')`)
  const verifyPrint = async (testName, caption) => {
    for (let i = 0; !printed.length && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50))
    const html = printed.shift()
    assert.ok(html, `${testName} did not send HTML to print`)
    assert.match(html, /<svg/)
    assert.match(html, /shop@bank/)
    assert.match(html, caption)
    assert.match(html, /class="print-en"/)
    console.log(`PASS: ${testName} printed a bilingual UPI QR through the app`)
  }
  thumbnailRequests.length = 0
  await nav('Catalogue')
  const thumbnails = await w.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 100; i++) {
      const images = [...document.querySelectorAll('img[alt="Ring"], img[alt="Bangle"]')]
      if (images.length === 2 && images.every(img => img.naturalWidth)) return images.length
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return 0
  })()`)
  assert.equal(thumbnails, 2)
  assert.deepEqual(thumbnailRequests, [{ method: 'firstThumbs', payload: { ownerType: 'item', ownerIds: [otherItem, itemId] } }])
  console.log('PASS: Catalogue loads both photos through one thumbnail request')
  await nav('Sales Register')
  await salePrint(sale.bill_no)
  await verifyPrint('invoice', /Scan to pay ₹1,?200\.00 with any UPI app/)
  await salePrint(estimate.bill_no)
  await verifyPrint('estimate', /Scan to pay with any UPI app/)
  await nav('Receipts')
  await clickWhenReady(`document.querySelector('[aria-label="Print receipt ${receipt.voucher_no}"]')`)
  await verifyPrint('receipt', /Scan with any UPI app for future payments/)
  console.log('ERRORS ' + JSON.stringify(errors.slice(0, 10), null, 1))
  const failures = results.filter(r => !r.found || !r.nodes || r.newErrors).length
  console.log(`${results.length - failures + 4} passed, ${failures} failed`)
  process.exit(errors.length || failures ? 1 : 0)
})
