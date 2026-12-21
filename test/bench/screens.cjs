/**
 * How long each screen of the real desktop app takes on a big shop: from the click
 * until the page has stopped changing.
 *   node cloud/bench/seed.cjs <folder> 12000 && npx vite build
 *   npx electron test/bench/screens.cjs <folder> [out.json]
 * Work on a copy of a shop's folder, never the live one: opening it runs upgrades.
 */
const T0 = performance.now()
const { app, BrowserWindow } = require('electron')
const path = require('node:path'), fs = require('node:fs')
const args = process.argv.slice(process.argv.findIndex((a) => a.endsWith('screens.cjs')) + 1)
app.setPath('userData', path.resolve(args[0]))
app.commandLine.appendSwitch('disable-renderer-backgrounding')
process.env.NODE_ENV = 'production'
const at = {}
app.whenReady().then(() => { at.electron = performance.now() - T0 })
app.on('browser-window-created', (_e, win) => { at.window = performance.now() - T0; win.once('ready-to-show', () => { at.shown = performance.now() - T0 }) })
require('../../electron/main.cjs')
at.required = performance.now() - T0
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const PAGE = `window.settle = (act, quiet = 350) => new Promise((done) => {
  const t0 = performance.now(); let last = t0
  // Counted to the frame that shows the change, so layout and painting are included.
  const seen = new MutationObserver(() => { last = performance.now(); requestAnimationFrame(() => setTimeout(() => { last = performance.now() }, 0)) }); seen.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
  act()
  const tick = () => { const now = performance.now(); const busy = document.querySelector('.content .skeleton, .content .spinner'); if ((now - last > quiet && !busy) || now - t0 > 20000) { seen.disconnect(); done(Math.round(last - t0)) } else setTimeout(tick, 20) }
  requestAnimationFrame(() => setTimeout(tick, 0))
}); 0`
;(async () => {
  while (!at.shown) { await wait(20); if (performance.now() - T0 > 30000) throw new Error('no window') }
  const win = BrowserWindow.getAllWindows()[0], js = (c) => win.webContents.executeJavaScript(c)
  win.webContents.setBackgroundThrottling(false)
  await js(PAGE)
  while (!await js("!!document.querySelector('input[type=password]')")) await wait(10)
  at.login = performance.now() - T0
  if (process.env.START) { console.log('START', Object.entries(at).map(([k, v]) => k + ' ' + (v | 0)).join(', ')); return app.exit(0) }
  const home = await js(`settle(() => { const set = (e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })) }; set(document.querySelector('input[type=password]'), 'gold-shop-1'); setTimeout(() => document.querySelector('.login-card .btn-primary').click(), 30) })`)
  const n = await js("document.querySelectorAll('.nav-item').length"), rows = []
  for (const round of [1, 2]) for (let i = 0; i < n; i++) {
    if (process.env.SKIP && (await js(`document.querySelectorAll('.nav-item')[${i}].textContent`)).includes(process.env.SKIP)) continue
    const r = await js(`(async () => { const b = document.querySelectorAll('.nav-item')[${i}]; const name = b.title || b.textContent.trim().replace(/F\\d+$/, ''); const ms = await settle(() => b.click()); return { name, ms, nodes: document.querySelectorAll('.content *').length } })()`)
    rows.push({ round, ...r }); if (process.env.VERBOSE) console.log(round, r.ms, r.nodes, r.name)
  }
  const first = rows.filter((r) => r.round === 1), again = rows.filter((r) => r.round === 2)
  console.log(`start: code loaded ${at.required | 0}, window ${at.window | 0}, shown ${at.shown | 0}, sign-in ready ${at.login | 0} ms; home after sign-in ${home} ms`)
  for (const r of [...first].sort((a, b) => b.ms - a.ms)) console.log(`${String(r.ms).padStart(6)} ${String(again.find((x) => x.name === r.name)?.ms).padStart(6)} ${String(r.nodes).padStart(7)}  ${r.name}`)
  const sum = (a) => a.reduce((s, r) => s + r.ms, 0)
  console.log(`total: first ${sum(first)}, again ${sum(again)} ms over ${n} screens`)
  if (args[1]) fs.writeFileSync(args[1], JSON.stringify({ at, home, rows }, null, 1))
  app.exit(0)
})().catch((e) => { console.error('FAIL', e); app.exit(1) })
