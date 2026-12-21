/**
 * RFID through the real screens: the switch, the reader test, linking chips,
 * sweeping a count, a handheld's file, and a chip scanned on a transfer.
 *    PARIVAR_TEST_DIST_DIR=<vite build> npx electron ./test/rfid-ui.cjs
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
const root = path.join(__dirname, '..')
const dist = process.env.PARIVAR_TEST_DIST_DIR || path.join(root, 'dist')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-rfid-ui-'))
const shots = process.env.RFID_SHOTS || temp
app.setPath('userData', path.join(temp, 'profile'))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 80000).unref()
const E = (n) => 'E2801160600002' + String(n).padStart(10, '0')

const main = async () => {
  const db = require('../electron/db.cjs')
  db.open(path.join(temp, 'data'))
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  const { dashboard } = require('../electron/dashboard.cjs')
  const { followups } = require('../electron/followups.cjs')
  bootstrap()
  for (const [group, methods] of Object.entries({ ...api, auth, dashboard, followups })) {
    for (const [name, fn] of Object.entries(methods)) {
      ipcMain.handle(`${group}:${name}`, async (_e, p) => {
        try { return { ok: true, data: await fn(p ?? {}) } } catch (e) { return { ok: false, error: e.message } }
      })
    }
  }
  ipcMain.handle('app:info', () => ({ version: 'test', dataDir: temp }))
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))
  ipcMain.handle('backup:status', () => ({}))
  const g = api.itemGroup.list().find((x) => x.name === '22K Gold')
  api.metalRate.save({ rates: [{ item_group_id: g.id, rate_per_gm: 6000 }] })
  const item = api.item.save({ name: 'Gold Ring', item_type_id: g.item_type_id, item_group_id: g.id, design_id: null,
    weight_mode: 'WEIGHT', stock_mode: 'TAG', uom: 'GRAM', hsn: '7113', image: '' })
  api.tagStock.saveBatch({ itemId: item, rows: Array.from({ length: 6 }, (_, i) => (
    { gross_wt: 5 + i, purity: 91.6, entry_date: '2026-12-22', location: 'Shop' })) })
  const pieces = api.tagStock.list({ status: 'IN_STOCK' })
  const T = pieces.map((p) => p.tag)
  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })

  const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: {
    preload: path.join(root, 'electron/preload.cjs'), contextIsolation: true, sandbox: false,
    backgroundThrottling: false, offscreen: true } })
  const errors = []
  win.webContents.on('console-message', (_e, level, m) => { if (level >= 2 && !/Content-Security-Policy/.test(m)) errors.push(m) })
  const js = (code) => win.webContents.executeJavaScript(code)
  const until = async (code) => {
    for (let i = 0; i < 100; i++) { if (await js(`!!(${code})`)) return; await new Promise((r) => setTimeout(r, 50)) }
    throw new Error(`Timed out: ${code}\n${await js("(document.querySelector('.toast-error')?.textContent || '') + document.querySelector('.content')?.innerText?.slice(0, 1500)")}\n${errors.join('\n')}`)
  }
  const has = (text) => until(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const shot = async (name) => {
    await new Promise((r) => setTimeout(r, 400))
    fs.writeFileSync(path.join(shots, name), (await win.webContents.capturePage()).toPNG())
  }
  await win.loadFile(path.join(dist, 'index.html'))
  await until("document.querySelector('.nav-item')")
  await js(`window.t = {
    click(text, within = document) {
      const b = [...within.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text))
      if (!b) throw new Error('Missing button: ' + text)
      b.click()
    },
    set(el, v) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v)
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    },
    // A keyboard-mode reader: the whole code and Enter, with no pause between codes.
    scan(sel, codes) {
      for (const c of codes) {
        const el = document.querySelector(sel)
        this.set(el, c)
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      }
    },
    option(text) { return [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.textContent.startsWith(text))) },
    check(tag) { [...document.querySelectorAll('.data tbody tr')].find(r => r.textContent.includes(tag)).querySelector('input[type=checkbox]').click() },
    stat(label) { return [...document.querySelectorAll('.stat')].find(s => s.querySelector('.stat-label').textContent === label)?.querySelector('.stat-value').textContent },
  }; 0`)
  const page = (label) => js(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes(${JSON.stringify(label)})).click()`)
  const COUNT = '.input.mono[style*="44px"]'

  // ── off: no trace of it ──
  await page('Tag & Barcode')
  await until(`document.body.innerText.includes('${T[0]}')`)
  assert.equal(await js("document.querySelector('.content').innerText.includes('RFID')"), false)

  // ── the switch and the reader test ──
  await page('Settings')
  await until("[...document.querySelectorAll('.tab')].some(b => b.textContent === 'RFID')")
  await js("t.click('RFID')")
  await has('Use RFID in this shop')
  await js("document.querySelector('.check input').click()")
  await has('0 of 6 pieces in stock have a chip')
  assert.equal(api.settings.all().rfid_enabled, '1')
  await js(`t.scan('[aria-label="Test RFID chip"]', ['${E(1)}'])`)
  await has('the reader works. This chip is not linked')
  await shot('rfid-settings.png')
  console.log('PASS: hidden while off; Settings switches it on and shows what the reader sends')

  // ── linking ──
  await page('Tag & Barcode')
  await until("t.option('No RFID yet')")
  await js(`['${T.slice(0, 4).join("','")}'].forEach(x => t.check(x))`)
  await js("t.click('Link RFID')")
  await until("document.querySelector('#rfid-link-entry')")
  // The reader repeats each chip before the next one is held up.
  await js(`t.scan('#rfid-link-entry', ['${E(1)}', '${E(1)}', '${E(1)}', '${E(2)}', '${E(2)}', '${E(3)}'])`)
  await has('3 of 4 linked')
  assert.deepEqual(pieces.map((p) => api.tagStock.findByTag({ tag: p.tag }).rfid), [E(1), E(2), E(3), '', '', ''])
  await js(`t.scan('#rfid-link-entry', ['${E(1)}'])`)
  await has(`This chip is already on ${T[0]}`)
  await shot('rfid-link.png')
  await js(`t.scan('#rfid-link-entry', ['${E(4)}'])`)
  await has('Every piece here has a chip')
  await until("[...document.querySelectorAll('.modal button')].some(b => b.textContent === 'Replace')")
  await js("t.click('Replace', document.querySelector('.modal'))")
  await has('Scan the chip for')
  await js(`t.scan('#rfid-link-entry', ['${E(10)}'])`)
  await has(E(10))
  await js("t.click('Done')")
  await until("document.querySelectorAll('.data .badge-ok[title^=E28]').length === 4")
  await js("t.set(t.option('No RFID yet'), 'MISSING')")
  await until("[...document.querySelectorAll('.data tbody tr')].length === 2")
  console.log('PASS: chips go on piece after piece, repeats are ignored, one can be replaced')

  // ── the count: 400 reads, a barcode, a pasted list, a handheld file ──
  await page('Stock Verification')
  await has('Start Count')
  await js("t.click('Start Count')")
  await has('Sweep the RFID reader over the tray')
  await until("t.stat('Missing') === '6'")
  await has('2 without RFID')
  await js(`t.scan('${COUNT}', Array.from({ length: 400 }, (_, i) => ['${E(10)}', '${E(2)}', '${E(99)}'][i % 3]))`)
  await until("t.stat('Found') === '2'")
  assert.equal(await js("t.stat('Not In This Count')"), '1')
  await js(`t.scan('${COUNT}', ['${T[4]}'])`)
  await until("t.stat('Found') === '3'")
  await has('1 new piece found')
  await shot('rfid-count.png')
  await js(`(() => {
    const dt = new DataTransfer(); dt.setData('text/plain', '${E(3)}\\n${E(2)}')
    document.querySelector('${COUNT}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })()`)
  await until("t.stat('Found') === '4'")
  await js(`(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['No,EPC,Count\\n1,${E(4)},12\\n2,${E(2)},40\\n'], 'tray.csv', { type: 'text/csv' }))
    const input = document.querySelector('[aria-label="Handheld file"]')
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await until("t.stat('Found') === '5'")
  await js("t.set(t.option('No RFID linked'), 'nochip')")
  await has('Showing 1 of 6')
  // Swept in the same breath as leaving the page: still saved.
  await js(`t.scan('${COUNT}', ['${T[5]}']); [...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('Tag & Barcode')).click()`)
  await until(`t.option('No RFID yet')`)
  await page('Stock Verification')
  await until("t.stat('Missing') === '0'")
  const scans = db.get().prepare('SELECT COUNT(*) n FROM stock_count_scan').get().n
  assert.equal(scans, 7)
  console.log('PASS: 400 reads, a barcode, a pasted list and a handheld file fill one count')

  // ── a chip on a branch transfer lists the piece's own tag ──
  api.branch.save({ name: 'Second Shop' })
  await page('Branches')
  await until("[...document.querySelectorAll('.content button')].some(b => /New Transfer|Transfer/.test(b.textContent.trim()))")
  await js("[...document.querySelectorAll('.content button')].find(b => /Transfer/.test(b.textContent)).click()")
  if (!(await js("!!document.querySelector('.modal')"))) await js("[...document.querySelectorAll('.content button')].filter(b => /New/.test(b.textContent)).pop().click()")
  await until("document.querySelector('.modal select option[value=\"Shop\"]')")
  await js("t.set(document.querySelector('.modal select'), 'Shop')")
  await until("!document.querySelector('.modal input.mono').disabled")
  await js(`t.scan('.modal input.mono', ['${E(2)}'])`)
  await until(`document.querySelector('.modal .badge-gold')?.textContent.includes('${T[1]}')`)
  console.log('PASS: a chip scanned on a transfer adds its piece')

  assert.deepEqual(errors, [])
  app.exit(0)
}
app.whenReady().then(main).catch((e) => { console.error('FAIL', e); app.exit(1) })
