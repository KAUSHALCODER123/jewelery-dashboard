/** Tag & Barcode shows when an item and a purchase were last labelled.
 * The owner asked for it so they can see at a glance which day stock went in.
 * Runs against a temporary database, never the shop's data.
 * PARIVAR_TEST_APP_DIR=release/win-unpacked/resources/app.asar checks the packaged app.
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
const appRoot = process.env.PARIVAR_TEST_APP_DIR || path.join(__dirname, '..')
const dist = process.env.PARIVAR_TEST_DIST_DIR || path.join(appRoot, 'dist')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-last-labelled-'))
app.setPath('userData', path.join(temp, 'profile'))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 90000).unref()

app.whenReady().then(async () => {
  require(path.join(appRoot, 'electron/db.cjs')).open(path.join(temp, 'data'))
  const api = require(path.join(appRoot, 'electron/api.cjs'))
  const { auth, bootstrap } = require(path.join(appRoot, 'electron/auth.cjs'))
  const { dashboard } = require(path.join(appRoot, 'electron/dashboard.cjs'))
  const { followups } = require(path.join(appRoot, 'electron/followups.cjs'))
  bootstrap()
  for (const [group, methods] of Object.entries({ ...api, auth, dashboard, followups })) {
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

  const g22 = api.itemGroup.list().find(g => g.name === '22K Gold')
  api.metalRate.save({ rates: [{ item_group_id: g22.id, rate_per_gm: 6000 }] })
  const gold = api.item.save({
    name: 'Gold ring', item_type_id: g22.item_type_id, item_group_id: g22.id, design_id: null,
    weight_mode: 'WEIGHT', stock_mode: 'TAG', uom: 'GRAM', hsn: '7113', image: '',
  })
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
  const waitFor = async code => {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const toast = await js("document.querySelector('.toast-error')?.textContent || ''")
    throw new Error(`Timed out: ${code}\n${[toast, ...errors].filter(Boolean).join('\n')}`)
  }
  const screenshot = async name => {
    await new Promise(resolve => setTimeout(resolve, 500))
    fs.writeFileSync(path.join(temp, name), (await win.webContents.capturePage()).toPNG())
  }

  await win.loadFile(path.join(dist, 'index.html'))
  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  await win.reload()
  await waitFor("document.querySelector('.nav-item')")
  await js(`window.test = {
    click(text) {
      const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text))
      if (!b) throw new Error('Missing button: ' + text)
      b.click()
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
    },
    badge() {
      return [...document.querySelectorAll('.badge')].map(b => b.textContent)
        .find(t => /labelled/i.test(t))
    }
  }; test.click('Tag & Barcode')`)
  await waitFor("document.body.textContent.includes('Where is this metal from?')")
  await js("test.click('From loose metal')")
  await js(`test.select('Choose an item', '${gold}')`)
  await waitFor("test.badge()")
  assert.equal(await js('test.badge()'), 'Never labelled')
  await js(`test.select('All loose metal', '${purchase.id}')`)
  await waitFor("test.total('Last labelled on')")
  assert.equal(await js("test.total('Last labelled on')"), 'Not yet')
  await screenshot('before.png')
  console.log('PASS: before any label — item "Never labelled", purchase "Not yet"')

  await js("test.gross('10')")
  await waitFor("test.total('These pieces (net)') === '10.000 g'")
  await js("test.click('Convert')")
  const d = new Date()
  const today = `${String(d.getDate()).padStart(2, '0')}/${d.toLocaleString('en', { month: 'short' })}/${d.getFullYear()}`
  await waitFor(`test.total('Last labelled on') === '${today}'`)
  await waitFor(`test.badge() === 'Last labelled ${today} · 1 pcs · 10.000 g'`)
  await screenshot('after.png')
  console.log(`PASS: after labelling — item and purchase both show ${today}`)

  assert.deepEqual(errors, [])
  console.log('PASS: no console errors')
  console.log('Screenshots:', temp)
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
