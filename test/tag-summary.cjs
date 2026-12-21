/** Regression for the WhatsApp report: All loose metal must show what is left
 * to label, including after conversion and when switching purchases/metals.
 * Runs against a temporary database, never the shop's data.
 * Point PARIVAR_TEST_DIST_DIR at a scratch Vite build, then run with Electron.
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
// Also run against release/win-unpacked/resources/app.asar to check packaging.
const appRoot = process.env.PARIVAR_TEST_APP_DIR || path.join(__dirname, '..')
const dist = process.env.PARIVAR_TEST_DIST_DIR || path.join(appRoot, 'dist')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-tag-summary-'))
app.setPath('userData', path.join(temp, 'profile'))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 90000).unref()

app.whenReady().then(async () => {
  require(path.join(appRoot, 'electron/db.cjs')).open(path.join(temp, 'data'))
  const api = require(path.join(appRoot, 'electron/api.cjs'))
  const { auth, bootstrap } = require(path.join(appRoot, 'electron/auth.cjs'))
  bootstrap()
  const rawJobs = []
  const rawPrint = require(path.join(appRoot, 'electron/raw-print.cjs')).createRawPrint({
    api, getPrinters: async () => [{ name: 'Test TSPL printer' }],
    send: async (_printer, bytes) => rawJobs.push(bytes.toString('ascii')),
  })
  const { dashboard } = require(path.join(appRoot, 'electron/dashboard.cjs'))
  const { followups } = require(path.join(appRoot, 'electron/followups.cjs'))
  for (const [group, methods] of Object.entries({ ...api, auth, dashboard, followups, rawPrint })) {
    for (const [name, fn] of Object.entries(methods)) {
      ipcMain.handle(`${group}:${name}`, async (_event, params) => {
        try { return { ok: true, data: await fn(params ?? {}) } }
        catch (e) { return { ok: false, error: e.message } }
      })
    }
  }
  ipcMain.handle('app:info', () => ({ version: 'test', dataDir: temp }))
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))
  ipcMain.handle('backup:status', () => ({}))
  const groups = api.itemGroup.list()
  api.metalRate.save({ rates: [{ item_group_id: groups.find(g => g.name === '22K Gold').id, rate_per_gm: 6000 }] })
  const makeItem = (name, group) => api.item.save({
    name, item_type_id: group.item_type_id, item_group_id: group.id, design_id: null,
    weight_mode: 'WEIGHT', stock_mode: 'TAG', uom: 'GRAM', hsn: '7113', image: '',
  })
  const gold = makeItem('Gold ring', groups.find(g => g.name === '22K Gold'))
  const silver = makeItem('Silver ring', groups.find(g => /silver/i.test(g.name)))
  api.looseStock.opening({ metal: 'Gold', fine_wt: 100 })
  api.looseStock.opening({ metal: 'Silver', fine_wt: 92.5 })
  const supplier = api.party.save({ name: 'Test supplier', party_type: 'SUPPLIER' })
  const purchase = api.purchase.save({
    head: { prefix: 'MI', invoice_date: '2026-09-21', party_id: supplier,
      party_name: 'Test supplier', is_credit: 1, gst_pct: 0, metal: 'Gold' },
    items: [{ item_id: gold, item_name: 'Gold ring', gross_wt: 50, net_wt: 50,
      purity: 91.6, rate: 6000, wastage_pct: 0 }],
  })
  const win = new BrowserWindow({ show: false, width: 1280, height: 900,
    webPreferences: { preload: path.join(appRoot, 'electron/preload.cjs'),
      contextIsolation: true, sandbox: false, backgroundThrottling: false, offscreen: true } })
  const errors = []
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/Content-Security-Policy/.test(message)) errors.push(message)
  })
  const js = code => win.webContents.executeJavaScript(code)
  const screenshot = async name => {
    // DOM changes precede Chromium's paint; let the transition finish before capture.
    await new Promise(resolve => setTimeout(resolve, 500))
    fs.writeFileSync(path.join(temp, name), (await win.webContents.capturePage()).toPNG())
  }
  const waitFor = async code => {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const error = await js("document.querySelector('.toast-error')?.textContent || ''")
    const modal = await js("document.querySelector('.modal')?.textContent || ''")
    throw new Error(`Timed out: ${code}\n${[error, modal, ...errors].filter(Boolean).join('\n')}`)
  }
  const printDirect = async () => {
    const selector = '[aria-label="Print labels"]'
    await waitFor(`document.querySelector('${selector}')?.textContent.includes('will print directly to Test TSPL printer')`)
    assert.equal(await js("!!document.querySelector('iframe[title=\"Label preview\"]')"), false)
    const clicked = await js(`(() => {
      const button = document.querySelector('${selector} .modal-foot .btn-primary')
      if (!button || button.disabled) return document.querySelector('${selector}')?.textContent || 'Modal missing'
      button.click()
      return true
    })()`)
    assert.equal(clicked, true)
    await waitFor(`!document.querySelector('${selector}') || !!document.querySelector('.toast-error')`)
    assert.equal(await js("document.querySelector('.toast-error')?.textContent || ''"), '')
  }
  await win.loadFile(path.join(dist, 'index.html'))
  await waitFor("document.querySelector('.login-brand img')?.naturalWidth > 0")
  await screenshot('login.png')
  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  await win.reload()
  await waitFor("document.querySelector('.nav-item')")
  await js(`window.test = {
    click(text) {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text))
      if (!button) throw new Error('Missing button: ' + text)
      button.click()
    },
    select(kind, value) {
      const el = [...document.querySelectorAll('select')].find(s =>
        [...s.options].some(o => o.textContent.includes(kind)))
      if (!el) throw new Error('Missing select: ' + kind)
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value)
      el.dispatchEvent(new Event('change', { bubbles: true }))
    },
    gross(value) {
      const el = document.querySelector('.grid-edit tbody input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    },
    total(label) {
      const el = [...document.querySelectorAll('.small.muted')].find(e => e.textContent === label)
      return el?.nextElementSibling?.textContent
    }
  }; test.click('Tag & Barcode')`)
  await waitFor("document.body.textContent.includes('Where is this metal from?')")
  await js("test.click('From loose metal')")
  await waitFor("test.total('Still to label') === '150.000 g'")
  await js(`test.select('Choose an item', '${gold}')`)
  await waitFor("document.querySelector('.grid-edit tbody input')")
  await js(`test.select('All loose metal', '${purchase.id}')`)
  await waitFor("test.total('Still to label (net)') === '50.000 g'")
  assert.equal(await js("test.total('Available to use')"), '150.000 g')
  await js("test.select('All loose metal', '')")
  await waitFor("test.total('Still to label') === '150.000 g'")
  await js("test.gross('10')")
  await waitFor("test.total('These pieces need') === '10.000 g'")
  assert.equal(await js("test.total('Left after')"), '140.000 g')
  await js("test.click('Convert')")
  await waitFor("test.total('Still to label') === '140.000 g'")
  assert.equal(api.purchase.tally({ id: purchase.id }).pending_net, 50)
  console.log('PASS: pooled summary, purchase switch, live preview and unlinked conversion')

  // "All purchases": one choice that labels against every open invoice at once.
  const allChoice = await js(`[...document.querySelectorAll('select option')]
    .find(o => o.textContent.startsWith('All purchases'))?.textContent`)
  assert.ok(/All purchases — 50\.000 g to label across 1 invoice$/.test(allChoice), allChoice)
  await js("test.select('All loose metal', 'ALL')")
  await waitFor("test.total('Still to label (net)') === '50.000 g'")
  assert.equal(await js("test.total('All 1 open purchase bought (net)')"), '50.000 g')
  await js("test.gross('20')")
  await waitFor("test.total('These pieces (net)') === '20.000 g'")
  await js("test.click('Convert')")
  await waitFor("test.total('Still to label (net)') === '30.000 g'")
  assert.equal(api.purchase.tally({ id: purchase.id }).tagged_pieces, 1)
  assert.equal(api.purchase.tally({ id: purchase.id }).pending_net, 30)
  console.log('PASS: "All purchases" books the piece to the open invoice and keeps the running total')

  await js(`test.select('All loose metal', '${purchase.id}')`)
  await waitFor("test.total('Still to label (net)') === '30.000 g'")
  await js("test.gross('30')")
  await waitFor("test.total('These pieces need') === '30.000 g'")
  await js("test.click('Convert')")
  await waitFor("test.total('Still to label (net)') === '0.000 g'")
  assert.equal(api.purchase.tally({ id: purchase.id }).status, 'TALLIED')
  assert.equal(await js("test.total('Available to use')"), '90.000 g')
  console.log('PASS: completed purchase stays selected and shows zero remaining')

  // The video's case: a few hundred mg left that will never become a piece.
  const residue = api.purchase.save({
    head: { prefix: 'MI', invoice_date: '2026-09-22', party_id: supplier,
      party_name: 'Test supplier', is_credit: 1, gst_pct: 0, metal: 'Gold' },
    items: [{ item_id: gold, item_name: 'Gold ring', gross_wt: 10, net_wt: 10,
      purity: 91.6, rate: 6000, wastage_pct: 0 }],
  })
  api.looseStock.convert({ itemId: gold, purchaseId: residue.id,
    rows: [{ gross_wt: 9.52, stone_wt: 0, purity: 91.6, qty: 1 }] })
  // Leave and come back so the screen re-reads the open purchases.
  await js("test.click('Dashboard')")
  await waitFor("!document.body.textContent.includes('Where is this metal from?')")
  await js("test.click('Tag & Barcode')")
  await waitFor("document.body.textContent.includes('Where is this metal from?')")
  await js("test.click('From loose metal')")
  await waitFor(`[...document.querySelectorAll('select option')].some(o => o.value === '${residue.id}')`)
  await js(`test.select('All loose metal', '${residue.id}')`)
  await waitFor(`[...document.querySelectorAll('.small.muted')].find(e => e.textContent === 'Still to label (net)')?.nextElementSibling?.textContent === '0.480 g'`)
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Mark tallied').click()`)
  await waitFor("document.querySelector('.modal')")
  await js(`[...document.querySelectorAll('.modal button')].find(b => b.textContent.trim() === 'Mark tallied').click()`)
  await waitFor(`document.body.textContent.includes('Tallied · 0.480 g accepted')`)
  assert.equal(api.purchase.tally({ id: residue.id }).status, 'TALLIED')
  assert.equal(api.purchase.openForTagging({ includeOver: true }).some(p => p.id === residue.id), false)
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo tally').click()`)
  await waitFor(`[...document.querySelectorAll('.small.muted')].find(e => e.textContent === 'Still to label (net)')?.nextElementSibling?.textContent === '0.480 g'`)
  api.purchase.markTallied({ id: residue.id, tallied: true })
  console.log('PASS: a 0.480 g leftover can be marked tallied (and undone) from the tag screen')

  await js("test.select('All loose metal', '')")
  // 90 g + the 10 g leftover invoice − the 9.520 g piece made from it.
  await waitFor("test.total('Still to label') === '90.480 g'")
  await screenshot('tags.png')
  await js(`test.select('Choose an item', '${silver}')`)
  await waitFor("test.total('Still to label') === '92.500 g'")
  await js("test.gross('10000')")
  await waitFor("document.querySelector('button[title=\"Not enough loose metal on hand\"]')?.disabled")
  await js("test.gross('0')")
  await js(`test.select('Choose an item', '${gold}')`)
  await waitFor("test.total('Still to label') === '90.480 g'")
  console.log('PASS: separate metal balances and insufficient-stock protection')
  await js("document.querySelector('.data tbody input[type=checkbox]').click()")
  await js("test.click('Print labels')")
  await waitFor("document.querySelector('iframe[title=\"Label preview\"]')?.contentDocument?.querySelector('.shop-logo')?.naturalWidth > 0")
  await screenshot('label-preview.png')
  await js("[...document.querySelectorAll('.modal label')].find(e => e.textContent.includes('Company logo')).click()")
  await waitFor("!document.querySelector('iframe[title=\"Label preview\"]').contentDocument.querySelector('.shop-logo')")
  await js("test.click('Cancel')")
  console.log('PASS: barcode-label preview shows company image and logo switch works')
  await js("document.querySelector('[aria-label=\"Toggle theme\"]').click()")
  await js("document.querySelector('[aria-label=\"Toggle sidebar\"]').click()")
  await waitFor("document.querySelector('.shell')?.dataset.collapsed === 'true'")
  assert.equal(await js("document.querySelector('.brand img').naturalWidth > 0"), true)
  await waitFor("document.documentElement.dataset.theme === 'dark'")
  await screenshot('dark-collapsed.png')
  api.settings.savePrint({ tag_print_mode: 'tspl', tspl_printer: 'Test TSPL printer' })
  await js("test.click('Print labels')")
  await printDirect()
  assert.equal(rawJobs.length, 1)
  assert.match(rawJobs[0], /PRINT 1,1/)
  console.log('PASS: Tag Stock sends labels to the configured TSPL printer')

  await js("document.querySelector('[aria-label=\"Toggle sidebar\"]').click()")
  await js("test.click('Purchase')")
  await waitFor("document.querySelector('.toolbar input[type=date]')")
  await js(`{
    const from = document.querySelector('.toolbar input[type=date]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(from, '2026-09-01')
    from.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  const purchaseNo = JSON.stringify(purchase.invoice_no)
  await waitFor(`[...document.querySelectorAll('.data tbody tr')].some(row => row.textContent.includes(${purchaseNo}))`)
  await js(`[...document.querySelectorAll('.data tbody tr')].find(row => row.textContent.includes(${purchaseNo})).click()`)
  await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Print labels')")
  await js("test.click('Print labels')")
  await printDirect()
  assert.equal(rawJobs.length, 2)
  const tags = api.purchase.tally({ id: purchase.id }).tags
  for (const { tag } of tags) assert.ok(rawJobs[1].includes(`"${tag}"`), tag)
  console.log('PASS: Purchase sends its linked tags to the same TSPL printer')

  api.settings.savePrint({ tag_print_mode: 'driver' })
  await js("test.click('Print labels')")
  await waitFor("document.querySelector('iframe[title=\"Label preview\"]')?.contentDocument?.querySelector('.shop-logo')?.naturalWidth > 0")
  await js("test.click('Cancel')")
  assert.equal(rawJobs.length, 2)
  console.log('PASS: Purchase opens the driver label preview in driver mode')

  await js("test.click('Settings')")
  await waitFor("[...document.querySelectorAll('.tab')].some(b => b.textContent === 'Print & Pay')")
  await js("test.click('Print & Pay')")
  await waitFor("document.body.textContent.includes('Payments and printing')")
  await js("test.select('Direct TSPL', 'tspl')")
  await waitFor("[...document.querySelectorAll('select option')].some(o => o.textContent === 'Test TSPL printer')")
  for (const [preset, width, height] of [['Dumbbell 95×12', 95, 12], ['Dumbbell 100×15', 100, 15], ['Rectangle 50×25', 50, 25]]) {
    await js(`test.click(${JSON.stringify(preset)})`)
    const size = await js(`['Width (mm)', 'Height (mm)'].map(label =>
      [...document.querySelectorAll('.field')].find(e => e.querySelector('.label')?.textContent.trim() === label)
        ?.querySelector('input')?.valueAsNumber)`)
    assert.deepEqual(size, [width, height])
  }
  await js("test.click('Print test tag')")
  await waitFor("[...document.querySelectorAll('.toast-ok')].some(t => t.textContent.includes('Test tag sent to the printer'))")
  assert.match(rawJobs[2], /^SIZE 50 mm,25 mm\r\n[\s\S]*TEST001/)
  assert.equal(api.settings.all().tag_print_mode, 'driver')
  await js("test.click('Save print settings')")
  await waitFor("[...document.querySelectorAll('.toast-ok')].some(t => t.textContent.includes('Print settings saved'))")
  assert.equal(api.settings.all().tspl_height_mm, '25')
  assert.equal(api.settings.all().tag_print_mode, 'tspl')
  console.log('PASS: Settings applies all three presets, sends a test tag with unsaved values and saves the selection')

  // Universal label setup: any printer through its Windows driver.
  const printed = []
  ipcMain.handle('print:html', (_e, { html }) => { printed.push(html); return { ok: true, data: { ok: true } } })
  await waitFor("document.body.textContent.includes('Barcode label setup — any printer')")
  await js("test.click('Rectangle 38 × 25')")
  assert.equal(await js(`[...document.querySelectorAll('.field')].find(e => e.querySelector('.label')?.textContent.trim() === 'Label width (mm)')
    ?.querySelector('input')?.value`), '38')
  await js(`(async () => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 20
    const g = c.getContext('2d'); g.fillStyle = '#c84'; g.fillRect(0, 0, 40, 20)
    const blob = await new Promise(r => c.toBlob(r, 'image/png'))
    const input = [...document.querySelectorAll('input[type=file]')].find(i => i.accept.includes('image/png') && i.closest('.card')?.textContent.includes('Barcode label setup'))
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'logo.png', { type: 'image/png' }))
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await waitFor("document.querySelector('img[alt=\"Label image\"]')?.naturalWidth === 40")
  await waitFor("document.querySelector('iframe[title=\"Label setup preview\"]')?.contentDocument?.querySelector('.lb .im')?.naturalWidth === 40")
  await js("test.click('Print test label')")
  for (let i = 0; i < 100 && !printed.length; i++) await new Promise(r => setTimeout(r, 50))
  assert.equal(printed.length, 1)
  assert.match(printed[0], /<meta name="label-page" content="38 25">/)
  assert.match(printed[0], /outline: 0\.2mm solid/)
  // the test print keeps the buttons disabled until it returns
  await waitFor("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save label setup')?.disabled === false")
  await js("test.click('Save label setup')")
  for (let i = 0; i < 300 && !api.settings.all().label_profile; i++) await new Promise(r => setTimeout(r, 50))
  assert.ok(api.settings.all().label_profile, 'label setup was saved: ' + await js("document.querySelector('.toast-error')?.textContent || ''"))
  const savedProfile = JSON.parse(api.settings.all().label_profile)
  assert.equal(savedProfile.widthMm, 38)
  // turned black and white by default, which always yields a PNG
  assert.match(savedProfile.image, /^data:image\/png;base64,/)
  assert.throws(() => api.settings.set({ key: 'label_profile', value: JSON.stringify({ image: 'data:text/html;base64,AAAA' }) }), /PNG or JPEG/)
  await js("[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Barcode label setup')).scrollIntoView()")
  await screenshot('label-setup.png')
  console.log('PASS: Label setup applies a preset, adds a black-and-white image, prints a test with outline and saves')

  api.settings.savePrint({ tag_print_mode: 'driver' })
  await js("test.click('Purchase')")
  await waitFor("document.querySelector('.toolbar input[type=date]')")
  await js(`{
    const from = document.querySelector('.toolbar input[type=date]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(from, '2026-09-01')
    from.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  await waitFor(`[...document.querySelectorAll('.data tbody tr')].some(row => row.textContent.includes(${purchaseNo}))`)
  await js(`[...document.querySelectorAll('.data tbody tr')].find(row => row.textContent.includes(${purchaseNo})).click()`)
  await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Print labels')")
  await js("test.click('Print labels')")
  await waitFor("document.querySelector('iframe[title=\"Label preview\"]')?.contentDocument?.querySelector('.lb .im')?.naturalWidth === 40")
  assert.equal(await js("[...document.querySelectorAll('.modal select')].find(s => [...s.options].some(o => o.value === 'custom'))?.value"), 'custom')
  await screenshot('label-print-custom.png')
  await js("document.querySelector('.modal-foot .btn-primary').click()")
  for (let i = 0; i < 100 && printed.length < 2; i++) await new Promise(r => setTimeout(r, 50))
  assert.equal(printed.length, 2)
  for (const { tag } of tags) assert.ok(printed[1].includes(tag), tag)
  assert.match(printed[1], /<meta name="label-page" content="38 25">/)
  console.log('PASS: Print labels starts on the saved label, shows its image and prints every tag at the label size')

  assert.deepEqual(errors, [])
  console.log('PASS: branding loads on login and collapsed/dark sidebar; no console errors')
  console.log('Screenshots: ' + temp)
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
