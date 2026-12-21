/**
 * How long each screen of the hosted app takes in a real browser on a big shop,
 * from the click until the page has stopped changing.
 *   node cloud/bench/screens.cjs <folder made by seed.cjs> [built site folder]
 */
const path = require('node:path'), fs = require('node:fs'), os = require('node:os')
if (!process.versions.electron) {
  const { addShop } = require('../admin.cjs'), { createServer } = require('../server.cjs')
  process.env.APP_SECRET ||= 'bench'
  ;(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-bench-'))
    await addShop({ dataDir, code: 'big', name: 'Big', password: 'gold-shop-1', importFile: path.join(process.argv[2], 'data', 'parivar.db') })
    const app = createServer({ dataDir, siteDir: path.resolve(process.argv[3] || path.join(__dirname, '../../dist-cloud')), secureCookies: false })
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r))
    require('node:child_process').spawn(require('../../node_modules/electron'), [__filename], { stdio: 'inherit', env: { ...process.env, SITE: `http://127.0.0.1:${app.server.address().port}` } })
      .on('exit', async (code) => { await app.stop(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); process.exit(code) })
  })().catch((e) => { console.error(e); process.exit(1) })
  return
}
const { app, BrowserWindow } = require('electron')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-bench-page-')))
// Counted to the frame that shows the last change, so drawing is included.
const SETTLE = `window.settle = (act) => new Promise((done) => {
  const t0 = performance.now(); let last = t0
  const seen = new MutationObserver(() => requestAnimationFrame(() => setTimeout(() => { last = performance.now() }, 0)))
  seen.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true }); act()
  const tick = () => { const now = performance.now(); if (now - last > 300 && !document.querySelector('.content .skeleton') || now - t0 > 20000) { seen.disconnect(); done(Math.round(last - t0)) } else setTimeout(tick, 20) }
  requestAnimationFrame(() => setTimeout(tick, 0))
}); 0`
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { backgroundThrottling: false } }), js = (c) => win.webContents.executeJavaScript(c)
  await win.loadURL(process.env.SITE); await js(SETTLE)
  const home = await js(`settle(() => { const v = ['big', 'admin', 'gold-shop-1']; document.querySelectorAll('.login-card input').forEach((e, i) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v[i]); e.dispatchEvent(new Event('input', { bubbles: true })) }); setTimeout(() => document.querySelector('.login-card .btn-primary').click(), 30) })`)
  let t = Date.now(); await win.loadURL(process.env.SITE); await js(SETTLE); await js("settle(() => {})")
  const paint = await js("Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0)")
  await new Promise((r) => setTimeout(r, 2500))
  const n = await js("document.querySelectorAll('.nav-item').length"), rows = []
  for (const round of [1, 2]) for (let i = 0; i < n; i++) {
    const name = await js(`document.querySelectorAll('.nav-item')[${i}].textContent.replace(/F\\d$/, '').trim()`)
    if (process.env.SKIP && name.includes(process.env.SKIP)) continue
    rows.push({ round, name, ms: await js(`settle(() => document.querySelectorAll('.nav-item')[${i}].click())`) })
  }
  const of = (r) => rows.filter((x) => x.round === r), sum = (r) => of(r).reduce((s, x) => s + x.ms, 0)
  console.log(`home after sign-in ${home} ms; reload shows the page in ${paint} ms`)
  for (const a of of(1).sort((x, y) => y.ms - x.ms).slice(0, 14)) console.log(`${String(a.ms).padStart(6)} ${String(of(2).find((x) => x.name === a.name).ms).padStart(6)}  ${a.name}`)
  console.log(`total: first ${sum(1)}, again ${sum(2)} ms over ${of(1).length} screens`)
  setTimeout(() => app.exit(0), 200)
}).catch((e) => { console.error('FAIL', e); app.exit(1) })
