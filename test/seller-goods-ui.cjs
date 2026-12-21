/**
 * Sellers' Goods on screen: give pieces by scanning, print the slip, take one
 * back, bill the rest. Needs a build: npm run test:seller-goods
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

setTimeout(() => { console.error('TIMEOUT after 90s'); process.exit(1) }, 90_000).unref()
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-seller-ui-'))
  require('../electron/db.cjs').open(tmp)
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  bootstrap()
  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  const { dashboard } = require('../electron/dashboard.cjs')
  const { followups } = require('../electron/followups.cjs')
  for (const [g, ms] of Object.entries({ ...api, auth, dashboard, followups }))
    for (const [n, fn] of Object.entries(ms))
      ipcMain.handle(`${g}:${n}`, (_e, p) => {
        try { return { ok: true, data: fn(p ?? {}) } } catch (e) { return { ok: false, error: e.message } }
      })
  const printed = []
  ipcMain.handle('app:info', () => ({ version: '1.0.0', dataDir: tmp }))
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))
  ipcMain.handle('backup:status', () => ({}))
  ipcMain.handle('photo:list', () => [])
  ipcMain.handle('print:html', (_e, p) => { printed.push(p.html); return { ok: true } })

  const { seed } = require('./demo-data.cjs')
  seed(api)
  // Today's rates for every group: the bill must open with them, and the daily
  // rate prompt stays out of the way.
  api.metalRate.save({ rates: api.metalRate.today().rates.map((r) => ({ item_group_id: r.item_group_id, rate_per_gm: 6000 })) })
  const [a, b, c] = api.tagStock.list({ status: 'IN_STOCK' })

  const w = new BrowserWindow({ show: false, width: 1440, height: 900,
    webPreferences: { preload: path.join(__dirname, '..', 'electron', 'preload.cjs'), contextIsolation: true, sandbox: false } })
  const errors = []
  w.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2 && !/Content-Security-Policy/.test(msg)) errors.push(msg.slice(0, 200))
  })
  await w.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  await wait(1500)
  const js = (code) => w.webContents.executeJavaScript(`(async () => {
    const pause = (ms = 400) => new Promise(r => setTimeout(r, ms))
    const root = () => document.querySelector('.modal') || document
    const click = async (text) => { const el = [...root().querySelectorAll('button')].find(x => x.textContent.trim().startsWith(text)); if (!el) throw new Error('Missing ' + text); if (el.disabled) throw new Error('Disabled ' + text); el.click(); await pause() }
    const nav = async (text) => { [...document.querySelectorAll('.nav-item')].find(x => x.textContent.includes(text)).click(); await pause(700) }
    const type = async (sel, v) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); await pause(50); return el }
    const scan = async (tag) => { const el = await type('input[aria-label="Scan tag"]', tag); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await pause() }
    ${code}
  })()`)
  const shot = async (name) => {
    if (!process.env.SHOTS) return
    // A hidden window hands back its previous frame and stalls animations.
    await w.webContents.insertCSS('*{animation:none!important;transition:none!important}')
    await wait(300); await w.webContents.capturePage(); await wait(300)
    fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), (await w.webContents.capturePage()).toPNG())
  }

  await js(`await nav("Sellers' Goods"); await click('Give Goods')
    await type('.modal input[placeholder="Shop or seller name…"]', 'Mehta Jewellers')
    await scan(${JSON.stringify(a.tag)}); await scan(${JSON.stringify(b.tag)}); await scan(${JSON.stringify(c.tag)}); await scan(${JSON.stringify(a.tag)})`)
  assert.equal(await js(`return document.querySelectorAll('.modal tbody tr').length`), 3, 'three pieces, the repeat refused')
  await shot('give')
  await js(`await click('Save & Print Slip'); await pause(600)`)
  assert.equal(printed.length, 1, 'slip printed')
  for (const t of [a, b, c]) assert.ok(printed[0].includes(t.tag), `slip lists ${t.tag}`)
  assert.ok(printed[0].includes('Mehta Jewellers') && printed[0].includes('SG-1'))
  if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'slip.html'), printed[0])
  await shot('page')

  // A held piece is refused as it is scanned, not when the whole slip is saved.
  const refused = await js(`await click('Give more'); await scan(${JSON.stringify(a.tag)})
    const n = document.querySelectorAll('.modal tbody tr').length, said = document.body.textContent.includes('is on hold')
    await click('Cancel'); return { n, said }`)
  assert.deepEqual(refused, { n: 0, said: true })

  await js(`await click('Return / Sold'); document.querySelector('input[aria-label="Select ${c.tag}"]').click(); await pause()`)
  await shot('slip')
  await js(`await click('Returned (1)'); await click('Returned'); await pause(500)`)
  assert.deepEqual(api.sellerGoods.read({ id: 1 }).items.map((i) => i.status), ['OUT', 'OUT', 'RETURNED'])

  const bill = await js(`document.querySelector('input[aria-label="Select all"]').click(); await pause(); await click('Sold — Make Bill (2)'); await pause(1200)
    return { tags: [...document.querySelectorAll('input[data-tag-row]')].map(x => x.value).filter(Boolean), customer: document.querySelector('input[placeholder="Type a name to search…"]').value }`)
  assert.deepEqual(bill, { tags: [a.tag, b.tag], customer: 'Mehta Jewellers' })
  await shot('bill')
  assert.equal(api.sellerGoods.summary()[0].out_pcs, 2, 'opening the bill sells nothing')
  const rated = await js(`const heads = document.querySelector('input[data-tag-row]').closest('table').querySelectorAll('thead th')
    const at = [...heads].findIndex(h => h.textContent.trim() === 'Rate/10Gm')
    return [0, 1].map(i => document.querySelector('input[data-tag-row="' + i + '"]').closest('tr').children[at].querySelector('input').value)`)
  assert.ok(rated.every((v) => Number(v) > 0), `lines open with today's rate: ${rated}`)
  await wait(400)
  await js(`await pause(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })); await pause(1200)`)
  assert.deepEqual(api.sellerGoods.read({ id: 1 }).items.map((i) => i.status), ['SOLD', 'SOLD', 'RETURNED'], 'saved bill settles the slip')
  await js(`await nav("Sellers' Goods"); await click('All'); await pause()`)
  await shot('settled')
  const row = api.sellerGoods.summary()[0]
  assert.equal(row.out_pcs, 0); assert.ok(row.balance > 0, 'the bill is due from the seller')
  assert.deepEqual(errors, [])
  console.log("PASS: give by scanning, print slip, refuse a held piece, return one, bill the rest")
  process.exit(0)
}).catch((e) => { console.error(e); process.exit(1) })
