/**
 * Lists of any length, in the real app: only the rows near the screen are drawn,
 * every row can still be reached, and an answer kept from before is never shown
 * after something has changed.
 *    npx vite build && npx electron ./test/long-lists.cjs
 */
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs'), os = require('node:os')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-long-'))
app.setPath('userData', temp)
process.env.NODE_ENV = 'production'
require('../electron/main.cjs')
const db = require('../electron/db.cjs'), { hashPassword } = require('../electron/auth.cjs')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const N = 5000, name = (i) => `Customer ${String(i).padStart(5, '0')}`

const step = (s) => process.env.VERBOSE && console.log('…', s)
async function main() {
  while (!BrowserWindow.getAllWindows()[0]) await wait(20)
  const win = BrowserWindow.getAllWindows()[0], js = (c) => win.webContents.executeJavaScript(c), errors = []
  win.webContents.on('console-message', (_e, level, m) => { if (level >= 3) errors.push(m) })
  const until = async (c) => { for (let i = 0; i < 300; i++) { if (await js(`!!(${c})`)) return; await wait(20) } throw new Error(`timed out: ${c}`) }
  win.webContents.setBackgroundThrottling(false)
  const live = db.get()
  live.prepare("UPDATE app_user SET salt='s', password_hash=? WHERE username='admin'").run(hashPassword('gold-shop-1', 's'))
  const add = live.prepare("INSERT INTO party (name, party_type, area) VALUES (?, 'CUSTOMER', ?)")
  // Every 50th has a long area, so rows and columns are not all one size.
  live.transaction(() => { for (let i = 0; i < N; i++) add.run(name(i), i % 50 ? 'Pune' : 'A long area name that widens its column') })()
  await until('window.api')
  await js("window.api.auth.login({ username: 'admin', password: 'gold-shop-1' }).then(() => location.reload())")
  await wait(300); await until("document.querySelector('.nav-item')")
  step('signed in')
  const go = (label) => js(`[...document.querySelectorAll('.nav-item')].find((b) => b.textContent.trim().startsWith('${label}')).click()`)
  await go('Customers'); await until("document.querySelectorAll('.content tbody tr').length > 20")

  await js(`window.list = {
    scroller: document.querySelector('.content'),
    async to(y) { this.scroller.scrollTop = y; await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))) },
    drawn: () => document.querySelectorAll('.content tbody tr:not(.rows-gap)').length,
    // The names a person can see right now, and whether any of the list's area is blank.
    seen() {
      const box = this.scroller.getBoundingClientRect(), rows = [...document.querySelectorAll('.content tbody tr:not(.rows-gap)')].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > box.top + 1 && b.top < box.bottom - 1 })
      const blank = [...document.querySelectorAll('.content tbody tr.rows-gap')].some((g) => { const b = g.getBoundingClientRect(); return b.height > 1 && b.bottom > box.top + 1 && b.top < box.bottom - 1 })
      return { blank, names: rows.map((r) => r.cells[0].textContent) }
    },
  }; 0`)
  assert.ok(await js('list.drawn()') < 150, 'a few rows are drawn, not five thousand')
  step('scrolling')
  const reached = new Set()
  const look = async (where) => {
    const s = await js('list.seen()')
    assert.equal(s.blank, false, `nothing blank on screen ${where}`)
    s.names.forEach((n, i) => { reached.add(n); if (i) assert.equal(Number(n.slice(9)), Number(s.names[i - 1].slice(9)) + 1, `rows in order ${where}`) })
    return s.names
  }
  const height = await js('list.scroller.scrollHeight')
  assert.ok(height > N * 40, 'the scroll bar is as long as the list')
  for (let y = 0; y < height + 2000; y += 600) { await js(`list.to(${y})`); await look(`at ${y}`) }
  assert.equal(reached.size, N, 'scrolling down passes every customer')
  assert.equal((await look('at the end')).at(-1), name(N - 1))
  for (const part of [0.5, 0.1, 0.9, 0.33]) { await js(`list.to(list.scroller.scrollHeight * ${part})`); await look(`after a jump to ${part}`) }
  await js('list.to(0)'); assert.equal((await look('back at the top'))[0], name(0))
  assert.ok(await js('list.drawn()') < 150)
  console.log(`PASS: ${N} customers, under 150 rows drawn, every one reached, never a blank patch`)

  await js(`[...document.querySelectorAll('.content tbody tr')].find((r) => r.textContent.includes('${name(3)}')).click()`)
  await until("document.querySelector('.modal')")
  assert.ok(await js(`[...document.querySelectorAll('.modal input')].some((i) => i.value === '${name(3)}')`), 'the row opens its own customer')
  await js("document.querySelector('.modal .btn').click()")

  // An answer is reused only while nothing has changed, by any route.
  const list = "window.api.party.list({ type: 'CUSTOMER' })", count = () => js(`${list}.then((r) => r.length)`)
  const timed = () => js(`(async () => { const t = performance.now(); await ${list}; return performance.now() - t })()`)
  await count(); const kept = await timed()
  const saved = await js("window.api.party.save({ name: 'AAA New', party_type: 'CUSTOMER' })")
  assert.equal(await count(), N + 1, 'a save shows at once')
  add.run('Written behind the window', ''); assert.equal(await count(), N + 2, 'so does a write from elsewhere in the app')
  const other = new (require('better-sqlite3'))(path.join(temp, 'data', 'parivar.db'))
  other.prepare("INSERT INTO party (name, party_type) VALUES ('From another program', 'CUSTOMER')").run(); other.close()
  assert.equal(await count(), N + 3, 'and a write from another connection')
  await js(`window.api.party.remove({ id: ${JSON.stringify(saved?.id ?? saved)} })`)
  assert.equal(await count(), N + 2)
  console.log(`PASS: a repeated question is answered from memory (${kept.toFixed(0)} ms for ${N} customers), and never after a change`)

  // What the owner was told is not handed to a salesman.
  await js("window.api.auth.addUser({ username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-pass-1' })")
  await js("window.api.reports.mis({}).then(() => window.api.reports.mis({}))")
  const refused = await js("window.api.auth.logout().then(() => window.api.reports.mis({})).then(() => 'answered', (e) => e.message)")
  assert.notEqual(refused, 'answered', 'signed out')
  const staff = await js("window.api.auth.login({ username: 'ravi', password: 'ravi-pass-1' }).then(() => window.api.reports.mis({})).then(() => 'answered', (e) => e.message)")
  assert.match(staff, /restricted/, 'a salesman')
  console.log('PASS: a kept answer never reaches someone who may not see it')
  assert.deepEqual(errors, [])
  app.exit(0)
}
app.whenReady().then(main).catch((e) => { console.error('FAIL', e); app.exit(1) })
