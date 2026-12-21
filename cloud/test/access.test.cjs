// Who gets in, and what each role can reach over the internet.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { start, PASSWORD } = require('./helper.cjs')

let s, owner, staff
before(async () => {
  s = await start({ shops: ['alpha'] }); owner = s.browser(); staff = s.browser()
  await owner.login('alpha')
  await owner.call('auth:addUser', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-pass-1' })
  await staff.login('alpha', 'ravi', 'ravi-pass-1')
})
after(() => s.stop())

test('every call the page can make refuses someone who is not signed in', async () => {
  const { channels, DESKTOP_ONLY } = require('../desktop-host.cjs')
  assert.ok(channels.size > 200, `${channels.size} channels`)
  const nobody = s.browser()
  for (const channel of [...channels, ...DESKTOP_ONLY, 'counter:take', 'counter:list']) assert.equal((await nobody.raw(channel, {})).status, 401, channel)
  assert.equal((await nobody.get('/events')).status, 401)
  assert.equal((await nobody.post('/upload?name=a.db', 'x')).status, 401)
})

test('another website cannot use a signed-in browser', async () => {
  const res = await fetch(`${s.url}/rpc/company:read`, { method: 'POST', headers: { cookie: owner.cookie } })
  assert.equal(res.status, 403)
  const pre = await fetch(`${s.url}/rpc/company:read`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-headers': 'x-parivar' } })
  assert.equal(pre.headers.get('access-control-allow-origin'), null)
})

test('the session cookie cannot be read by scripts and is not stored in the clear', async () => {
  const res = await s.browser().post('/login', JSON.stringify({ shop: 'alpha', username: 'admin', password: PASSWORD }))
  const set = res.headers.get('set-cookie')
  assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Lax/)
  const Database = require('better-sqlite3'), db = new Database(`${s.dataDir}/control.db`, { readonly: true })
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM session').all()).includes(/=([\w-]+)/.exec(set)[1]))
  db.close()
})

test('staff limits from the desktop app hold here too', async () => {
  for (const [channel, payload] of [
    ['reports:profitAndLoss', {}], ['sale:remove', { id: 1 }], ['backup:create'], ['settings:set', { key: 'gst_pct', value: '0' }],
    ['auth:addUser', { username: 'x', name: 'x', role: 'owner', password: 'long-enough' }], ['company:save', { name: 'Mine now' }],
  ]) assert.equal((await staff.raw(channel, payload)).ok, false, channel)
  assert.equal((await owner.call('company:read')).name, 'alpha Jewellers')
})

test('what only a shop computer can do is refused, and never dials out', async () => {
  for (const channel of ['gdrive:connect', 'mobile:setEnabled', 'rawPrint:tags', 'taxExport:tallySend', 'taxExport:tallyCompanies', 'print:pdfFile', 'send:whatsappFile']) {
    assert.match((await owner.raw(channel, { connection: { host: '169.254.169.254', port: 80 } })).error, /desktop app/, channel)
  }
  for (const channel of ['inventory:stock', 'constructor:constructor', 'counter:constructor', 'counter:toString', '__proto__:x', 'sale:nope']) {
    const r = await owner.post(`/rpc/${channel}`)
    assert.ok(r.status === 404 || !(await r.json()).ok, channel)
  }
})

test('disabling, demoting or re-passwording a login works on its very next tap', async () => {
  const { id } = (await owner.call('auth:list')).find((u) => u.username === 'ravi')
  await owner.call('auth:setRole', { id, role: 'manager' })
  assert.equal((await staff.call('auth:permissions')).role, 'manager')
  await owner.call('auth:setActive', { id, active: false })
  assert.equal((await staff.raw('company:read')).status, 401)
  await owner.call('auth:setActive', { id, active: true })
  assert.equal((await staff.raw('company:read')).status, 200)
  await owner.call('auth:resetPassword', { id, newPassword: 'ravi-pass-2' })
  assert.equal((await staff.raw('company:read')).status, 401)
})

test('changing your password keeps this device and signs out the others', async () => {
  const other = s.browser(); await other.login('alpha')
  await owner.call('auth:changePassword', { currentPassword: PASSWORD, newPassword: 'gold-shop-2' })
  assert.equal((await owner.raw('company:read')).status, 200)
  assert.equal((await other.raw('company:read')).status, 401)
  await owner.call('auth:changePassword', { currentPassword: 'gold-shop-2', newPassword: PASSWORD })
})

test('passwords must be 8 characters, and signing out ends the session on the server', async () => {
  await assert.rejects(owner.call('auth:addUser', { username: 'z', name: 'Z', role: 'staff', password: '1234567' }), /at least 8/)
  const b = s.browser(); await b.login('alpha')
  const old = b.cookie
  await b.post('/logout'); b.cookie = old
  assert.equal((await b.raw('company:read')).status, 401)
})

test('two people’s overlapping calls keep their own identity', async () => {
  await owner.call('auth:addUser', { username: 'sita', name: 'Sita', role: 'staff', password: 'sita-pass-1' })
  const sita = s.browser(); await sita.login('alpha', 'sita', 'sita-pass-1')
  // backup:create waits on the disk, so the staff calls run in the middle of it.
  const [backup, ...who] = await Promise.all([owner.call('backup:create'), ...Array.from({ length: 30 }, () => sita.call('auth:status')), ...Array.from({ length: 10 }, () => sita.raw('backup:create'))])
  assert.equal(backup.ok, true)
  who.slice(0, 30).forEach((w) => assert.equal(w.user.username, 'sita'))
  who.slice(30).forEach((w) => assert.equal(w.ok, false))
})

test('guessing passwords is cut off', async () => {
  const b = s.browser()
  let last
  for (let i = 0; i < 12; i++) last = await b.login('no-such-shop', 'admin', `guess-${i}`).catch((e) => e)
  assert.equal(last.status, 429)
})
