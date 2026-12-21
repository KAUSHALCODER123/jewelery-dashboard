// Backup, restore, clear, crash, eviction: the times a shop's file is swapped or reopened.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Database = require('better-sqlite3')
const { start, stock, bill, today, PASSWORD } = require('./helper.cjs')
const { addShop, resetOwner } = require('../admin.cjs')

let s, a
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
before(async () => { s = await start({ shops: ['alpha', 'beta'] }); a = s.browser(); await a.login('alpha') })
after(() => s.stop())

async function takeBackup(b) {
  const r = await b.raw('backup:create')
  const [ref] = JSON.parse(decodeURI(r.headers.get('x-downloads')))
  return Buffer.from(await (await b.get(`/download/${ref}`)).arrayBuffer())
}
async function untilOpen(b) { for (let i = 0; i < 50; i++) { try { return await b.call('company:read') } catch (e) { if (e.status === 401) throw e; await wait(100) } } }

test('backup, change, restore: the old books come back and the owner’s password stays', async () => {
  const [t1, t2] = await stock(a, 'K', 2)
  await a.call('sale:save', bill(t1))
  let file = await takeBackup(a)
  await a.call('sale:save', bill(t2))
  // The worst file someone could restore: its owner login is still admin/admin.
  const tmp = path.join(s.dataDir, 'weak.db'); require('node:fs').writeFileSync(tmp, file)
  const { hashPassword } = require('../desktop-host.cjs').auth
  const weak = new Database(tmp); weak.prepare("UPDATE app_user SET salt='s', password_hash=? WHERE username='admin'").run(hashPassword('admin', 's')); weak.pragma('journal_mode=DELETE'); weak.close()
  file = require('node:fs').readFileSync(tmp)

  const ref = await a.upload('old.db', file)
  const seen = await a.call('backup:inspect', {}, { 'x-file': ref })
  assert.equal(seen.backup.counts.sales, 1); assert.equal(seen.current.counts.sales, 2)
  assert.doesNotMatch(JSON.stringify(seen), /shops/, 'no server paths')
  assert.equal((await a.call('backup:restore', { filePath: seen.backup.filePath })).ok, true)
  await wait(900)
  await assert.rejects(s.browser().login('alpha', 'admin', 'admin'), /Wrong shop code/)
  await untilOpen(a)
  assert.equal((await a.call('sale:list', { from: today(), to: today() })).length, 1)
})

test('clearing entries keeps the other shop, the logins and the setup', async () => {
  const b = s.browser(); await b.login('beta')
  await b.call('sale:save', bill((await stock(b, 'Z', 1))[0]))
  await a.call('counter:send', { title: 'x', html: '<p>x</p>' })
  assert.equal((await a.call('backup:clearEntries', { confirm: 'DELETE' })).ok, true)
  await wait(900); await untilOpen(a)
  assert.equal((await a.call('sale:list', { from: today(), to: today() })).length, 0)
  assert.equal((await a.call('counter:list')).length, 0)
  assert.equal((await a.call('company:read')).name, 'alpha Jewellers')
  assert.equal((await b.call('sale:list', { from: today(), to: today() })).length, 1)
})

test('a crashed shop reopens on the next tap with every saved bill, and the version moves on', async () => {
  const before = await a.raw('company:read')
  const [t] = await stock(a, 'C', 1)
  const { id } = await a.call('sale:save', bill(t))
  await s.app.pool.open.get(s.shops.alpha.id).worker.terminate()
  const next = await a.raw('sale:read', { id })
  assert.equal(next.data.id, id)
  assert.ok(Number(next.headers.get('x-version').split('.')[0]) > Number(before.headers.get('x-version').split('.')[0]))
})

test('an idle shop is closed and opens again, never twice at once', async () => {
  const id = s.shops.alpha.id
  void s.app.pool.close(id)
  const all = await Promise.all(Array.from({ length: 20 }, () => a.call('company:read')))
  assert.ok(all.every((c) => c.name === 'alpha Jewellers'))
  assert.equal(s.app.pool.open.has(id), true)
})

test('a desktop backup can become a cloud shop, and a locked-out owner let back in', async () => {
  const file = path.join(s.dataDir, 'desktop.db')
  require('node:fs').writeFileSync(file, await takeBackup(a))
  const made = await addShop({ dataDir: s.dataDir, code: 'moved', name: 'Moved', importFile: file })
  const m = s.browser(); await m.login('moved', 'admin', made.password)
  assert.equal((await m.call('company:read')).name, 'alpha Jewellers')
  const again = await resetOwner({ dataDir: s.dataDir, code: 'moved' })
  await assert.rejects(m.call('company:read'), (e) => e.status === 401)
  await m.login('moved', 'admin', again.password)
  await assert.rejects(addShop({ dataDir: s.dataDir, code: 'MOVED', name: 'x' }), /already taken/)
  require('node:fs').writeFileSync(file, 'not a database at all, just text that is long enough to be read')
  await assert.rejects(addShop({ dataDir: s.dataDir, code: 'broken', name: 'x', importFile: file }))
  assert.equal(s.app.control.anyShop('broken'), undefined)
})

test('photos are re-encoded, whatever the page sends', async () => {
  const sharp = require('sharp')
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#caa' } }).png().toBuffer()
  const [t] = await stock(a, 'P', 1)
  const id = await a.call('photo:add', { ownerType: 'tag', ownerId: t.id, source: 'file' }, { 'x-file': await a.upload('ring.png', png) })
  const url = await a.call('photo:get', { id })
  const meta = await sharp(Buffer.from(url.split(',')[1], 'base64')).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1280, 640])
  await assert.rejects(a.call('photo:add', { ownerType: 'tag', ownerId: t.id, source: 'camera', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAA=' }), /image/)
})

test('GST and Tally files come back as downloads', async () => {
  await a.call('sale:save', bill((await stock(a, 'T', 1))[0]))
  const r = await a.raw('taxExport:tally', { from: today(), to: today() })
  assert.equal(r.ok, true, r.error)
  const files = JSON.parse(decodeURI(r.headers.get('x-downloads')))
  assert.equal(files.length, 2)
  assert.match(await (await a.get(`/download/${files[1]}`)).text(), /<ENVELOPE>/)
})
