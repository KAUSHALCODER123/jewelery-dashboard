/**
 * The hosted app in real browser windows: two tablets and a counter computer,
 * signed in to one shop through the real server.
 *   npm run build:cloud && node cloud/test/browser.cjs [folder for screenshots]
 * Node runs the server; the project's Electron supplies the browser windows.
 */
const path = require('node:path'), fs = require('node:fs')

if (!process.versions.electron) {
  const { spawn } = require('node:child_process')
  const { start, stock, PASSWORD } = require('./helper.cjs')
  ;(async () => {
    const s = await start({ shops: ['alpha', 'beta'], siteDir: path.join(__dirname, '../../dist-cloud') })
    const owner = s.browser(); await owner.login('alpha')
    for (const name of ['ravi', 'sita']) await owner.call('auth:addUser', { username: name, name, role: 'staff', password: `${name}-pass-1` })
    await stock(owner, 'M', 4)
    const other = s.browser(); await other.login('beta')
    const code = await new Promise((done) => spawn(require('../../node_modules/electron'), [__filename, ...process.argv.slice(2)],
      { stdio: 'inherit', env: { ...process.env, SITE: s.url, OWNER_PASSWORD: PASSWORD } }).on('exit', done))
    const bills = await owner.call('sale:page', { page: 1, pageSize: 50 })
    const others = await other.call('sale:page', { page: 1, pageSize: 50 })
    const count = (r) => (r.rows || r.items || r).length
    console.log(`bills in alpha: ${count(bills)}, in beta: ${count(others)}`)
    await s.stop()
    process.exit(code || (count(bills) === 3 && count(others) === 0 ? 0 : 1))
  })().catch((e) => { console.error(e); process.exit(1) })
  return
}

const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
app.setPath('userData', fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'parivar-browser-')))
const url = process.env.SITE, shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('.cjs'))
const PAGE = `window.t = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  set(el, v) { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) },
  click(text, root = document) { const b = [...root.querySelectorAll('button, .nav-item')].find((x) => x.textContent.trim().startsWith(text)); if (!b) throw new Error('no button: ' + text); b.click() },
}
// Stand in for the printer: note what would be printed instead of opening a dialog.
window.printed = []
new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.tagName === 'IFRAME') n.addEventListener('load', () => {
  n.contentWindow.print = () => { window.printed.push(n.contentDocument.body.innerText); n.contentWindow.dispatchEvent(new Event('afterprint')) }
}) }).observe(document.body, { childList: true })`
const errors = []

async function device(name, width, height) {
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, webPreferences: { partition: `persist:${name}`, offscreen: true, backgroundThrottling: false } })
  win.webContents.on('console-message', (_e, level, m) => { if (level >= 3 && !/status of 401/.test(m)) errors.push(`${name}: ${m}`) })
  const js = async (code) => { const r = await win.webContents.executeJavaScript(`(async () => { try { return { ok: ${/^\s*(await|return)/.test(code) ? `await (async () => { ${code} })()` : `(${code})`} } } catch (e) { return { bad: String(e.stack || e) } } })()`); if (r.bad) throw new Error(`${name}: ${r.bad}`); return r.ok }
  const until = async (code, ms = 8000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (await js(`!!(${code})`)) return Date.now() - t0; await new Promise((r) => setTimeout(r, 15)) }
    throw new Error(`${name}: timed out on ${code}\n${await js('document.body.innerText.slice(0, 900)')}`)
  }
  const shot = async (label) => { if (!shots) return; await new Promise((r) => setTimeout(r, 500)); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${label}.png`), (await win.webContents.capturePage()).toPNG()) }
  const load = async () => { await win.loadURL(url); await js(`await (async () => { ${PAGE} })()`) }
  const signIn = async (user, password, shop = 'alpha') => {
    await load(); await until("document.querySelector('input[type=password]')")
    await js(`await t.wait(50); const [s, u, p] = document.querySelectorAll('.login-card input'); t.set(s, '${shop}'); t.set(u, '${user}'); t.set(p, '${password}'); await t.wait(30); document.querySelector('.login-card button[type=submit], .login-card .btn-primary').click()`)
  }
  const printing = (mode) => js(`document.querySelector('[aria-label^="Printing"]').click(); await t.wait(100); [...document.querySelectorAll('.print-mode')].find((l) => l.textContent.includes('${mode}')).querySelector('input').click(); await t.wait(100); document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`.replace(/^/, 'await 0; '))
  const nav = (label) => js(`await 0; t.click('${label}')`)
  const wide = () => js("(() => { const c = document.querySelector('.content'); return Math.max(document.documentElement.scrollWidth - innerWidth, c.scrollWidth - c.clientWidth) })()")
  return { win, js, until, shot, load, signIn, printing, nav, wide }
}
const sell = async (d, tag) => {
  await d.nav('Sales Invoice'); await d.until("[...document.querySelectorAll('.content button')].some((b) => b.textContent.includes('New Bill')) || document.querySelector('input[data-tag-row]')")
  await d.js("await 0; if (!document.querySelector('input[data-tag-row]')) t.click('New Bill')")
  await d.until("document.querySelector('input[data-tag-row=\"0\"]')")
  await d.js(`await t.wait(300); const b = document.querySelector('input[data-tag-row="0"]'); b.focus(); t.set(b, '${tag}'); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  await d.until("document.querySelector('input[data-tag-row=\"1\"]')")
  await d.js(`await 0; const table = document.querySelector('.grid-edit'); const c = [...table.querySelectorAll('thead th')].findIndex((h) => h.textContent.trim() === 'Rate/10Gm'); t.set(table.querySelector('tbody tr').cells[c].querySelector('input'), '70000'); await t.wait(200)`)
}
const save = (d) => d.js("await 0; [...document.querySelectorAll('.content button')].find((b) => /Save & Print/.test(b.textContent)).click()")

async function main() {
  const counter = await device('counter', 1366, 768), ravi = await device('ravi', 1280, 800), sita = await device('sita', 820, 1180)

  await counter.signIn('admin', process.env.OWNER_PASSWORD, 'beta-typo')
  await counter.until("document.querySelector('.login-error')")
  await counter.shot('1-login')
  await counter.signIn('admin', process.env.OWNER_PASSWORD)
  const first = await counter.until("document.querySelector('.nav-item')")
  await ravi.signIn('ravi', 'ravi-pass-1'); await sita.signIn('sita', 'sita-pass-1')
  for (const d of [ravi, sita]) await d.until("document.querySelector('.nav-item')")
  console.log(`PASS: a wrong shop code is refused; three devices are signed in (home ${first} ms after pressing Sign in)`)

  await counter.printing('This is the counter computer')
  await ravi.printing('Send to the counter'); await sita.printing('Send to the counter')
  await counter.nav('Sales Register'); await counter.until("document.querySelector('.content .page-enter')?.children.length")

  await Promise.all([sell(ravi, 'M1'), sell(sita, 'M2')])
  assert.ok(await ravi.wide() <= 0 && await sita.wide() <= 0, 'the bill fits the tablet’s width')
  assert.ok(await sita.js("document.querySelector('.sticky-actions').offsetHeight") < 70, 'the save buttons stay on one row')
  await ravi.shot('2-tablet-landscape-bill'); await sita.shot('3-tablet-portrait-bill')
  await Promise.all([save(ravi), save(sita)])
  const seen = await counter.until("window.printed.length === 2", 15000)
  const paper = await counter.js('window.printed')
  assert.ok(paper.some((p) => p.includes('M1')) && paper.some((p) => p.includes('M2')), 'each bill on its own paper')
  assert.equal(await ravi.js('window.printed.length'), 0, 'nothing printed on the tablet')
  await counter.until("document.querySelectorAll('.content tbody tr').length >= 2")
  await counter.shot('4-counter-shows-both')
  console.log(`PASS: two tablets sold at once; both bills came out at the counter ${seen} ms after Save, and its open bill list shows them`)

  await Promise.all([sell(ravi, 'M3'), sell(sita, 'M3')])
  await Promise.all([save(ravi), save(sita)])
  const refused = "[...document.querySelectorAll('.toast')].some((x) => /M3|sold|stock/i.test(x.textContent) && /error/.test(x.className))"
  await Promise.any([ravi.until(refused), sita.until(refused)])
  await counter.until('window.printed.length === 3')
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(await counter.js('window.printed.length'), 3, 'one bill, printed once')
  for (const d of [ravi, sita]) if (await d.js(refused)) await d.shot('5-second-salesman-is-told')
  console.log('PASS: the same piece sold on both tablets at once: one bill, one print, the other is told')

  // Every screen opens on a portrait tablet without spilling sideways, and quickly.
  await counter.load(); await counter.until("document.querySelector('.nav-item')")
  counter.win.setContentSize(820, 1180); await new Promise((r) => setTimeout(r, 2500))
  const names = await counter.js("[...document.querySelectorAll('.nav-item')].length"), slow = [], spill = []
  for (let i = 0; i < names; i++) {
    const r = await counter.js(`await 0; const n = document.querySelectorAll('.nav-item')[${i}]; const name = n.title || n.textContent.trim(); const t0 = performance.now(); n.click(); await t.wait(0); while ((!document.querySelector('.content .page-enter')?.children.length || document.querySelector('.content .skeleton')) && performance.now() - t0 < 5000) await new Promise(requestAnimationFrame); return { name, ms: Math.round(performance.now() - t0), over: Math.max(document.documentElement.scrollWidth - innerWidth, document.querySelector('.content').scrollWidth - document.querySelector('.content').clientWidth) }`)
    slow.push([r.ms, r.name]); if (r.over > 0) spill.push(`${r.name} +${r.over}px`)
  }
  slow.sort((a, b) => b[0] - a[0])
  assert.deepEqual(spill, [])
  await counter.nav('Dashboard'); await counter.shot('6-tablet-home')
  console.log(`PASS: ${names} screens fit a portrait tablet; middle ${slow[names >> 1][0]} ms, slowest ${slow.slice(0, 3).map((s) => s.join(' ms ')).join(', ')}`)
  assert.deepEqual(errors, [])
  app.exit(0)
}
app.whenReady().then(main).catch((e) => { console.error('FAIL', e, errors); app.exit(1) })
