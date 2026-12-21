/** Headless UI check: mounts the built app, visits every screen, reports console errors. */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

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
  // The app asks for this before it shows any screen.
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))

  const { dashboard } = require('../electron/dashboard.cjs')
  const { followups } = require('../electron/followups.cjs')
  for (const [g, ms] of Object.entries({ ...api, auth, dashboard, followups }))
    for (const [n, fn] of Object.entries(ms))
      ipcMain.handle(`${g}:${n}`, (_e, p) => {
        try { return { ok: true, data: fn(p ?? {}) } }
        catch (e) { return { ok: false, error: e.message } }
      })
  ipcMain.handle('app:info', () => ({ version: '1.0.0', dataDir: tmp }))
  ipcMain.handle('print:html', () => ({ ok: true }))
  ipcMain.handle('send:whatsapp', () => ({ ok: true }))
  ipcMain.handle('send:whatsappFile', () => ({ ok: true, attached: true }))
  ipcMain.handle('print:pdfFile', () => ({ ok: true, filePath: 'C:\\Temp\\bill.pdf' }))
  ipcMain.handle('file:reveal', () => ({ ok: true }))
  ipcMain.handle('send:sms', () => ({ ok: true }))
  ipcMain.handle('send:email', () => ({ ok: true }))

  // Minimal data so the screens have something to render.
  const groups = api.itemGroup.list()
  const g22 = groups.find((g) => g.name === '22K Gold')
  const itemId = api.item.save({
    name: 'Ring', item_type_id: g22.item_type_id, item_group_id: g22.id,
    design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
  })
  api.tagStock.saveBatch({ itemId, rows: [{ gross_wt: 12, purity: 91.6 }] })
  api.party.save({ party_type: 'CUSTOMER', name: 'Sandip Jain', opening_balance: 9500, opening_dr_cr: 'Dr', metals: [] })
  api.party.save({ party_type: 'SUPPLIER', name: 'Mahavir Gold', metals: [] })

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

  await w.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  await new Promise((r) => setTimeout(r, 1500))

  const assert = require('node:assert/strict')
  const result = await w.webContents.executeJavaScript(`(async () => {
    const wait = () => new Promise(r => setTimeout(r, 250))
    const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text)
    const type = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    button('Old Gold Purchase').click()
    await wait()
    button('New Old Gold Bill').click()
    await wait()
    const initialHeaders = [...document.querySelectorAll('.grid-edit th')].map(x => x.textContent)
    type(document.querySelector('[aria-label="Item 1 name"]'), 'Customer chain')
    await wait()
    type(document.querySelector('.grid-edit tbody tr td:nth-child(3) input'), '10.5')
    await wait()
    type(document.querySelector('[aria-label="Item 1 amount"]'), '45000.25')
    await wait()
    const preview = document.querySelector('.total-row.grand').textContent
    button('Save').click()
    await wait()
    await wait()
    const bills = await window.api.urd.list({})
    const bill = await window.api.urd.read({ id: bills[0].id })
    document.querySelector('tr.clickable').click()
    await wait()
    const reopened = document.querySelector('[aria-label="Item 1 amount"]').value
    document.querySelector('.modal input[type="checkbox"]').click()
    await wait()
    const detailsHeaders = [...document.querySelectorAll('.grid-edit th')].map(x => x.textContent)
    return { initialHeaders, preview, bill, reopened, detailsHeaders }
  })()`)
  assert.deepEqual(result.initialHeaders, ['', 'Item name', 'Weight (g)', 'Amount'])
  assert.match(result.preview, /45,000.25/)
  assert.equal(result.bill.purchase_amount, 45000.25)
  assert.equal(result.bill.urds[0].name, 'Customer chain')
  assert.equal(result.bill.urds[0].net_wt, 10.5)
  assert.equal(result.reopened, '45000.25')
  assert.ok(result.detailsHeaders.includes('Purity %'))
  assert.deepEqual(errors, [])
  console.log('PASS: simple old gold entry, preview, save, reopen and optional details')
  w.destroy()
  db.close()
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
