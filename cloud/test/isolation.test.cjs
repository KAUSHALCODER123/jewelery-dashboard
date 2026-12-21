// One shop must never see, change or reach another shop. Every test here signs in
// to two shops and tries to cross over.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const { start, stock, bill, PASSWORD } = require('./helper.cjs')

let s, a, b
before(async () => { s = await start(); a = s.browser(); b = s.browser(); await a.login('alpha'); await b.login('beta') })
after(() => s.stop())

test('the same ids in two shops are different bills', async () => {
  const [ta] = await stock(a, 'A', 1), [tb] = await stock(b, 'B', 1)
  const ra = await a.call('sale:save', bill(ta, { party_name: 'Alpha customer' }))
  const rb = await b.call('sale:save', bill(tb, { party_name: 'Beta customer' }))
  assert.equal(ra.id, rb.id, 'the test only means something if the ids collide')
  assert.equal((await a.call('sale:read', { id: ra.id })).party_name, 'Alpha customer')
  assert.equal((await b.call('sale:read', { id: rb.id })).party_name, 'Beta customer')
})

test('nothing saved in one shop appears in any list, report or search of the other', async () => {
  await a.call('party:save', { name: 'Zebra-Only-In-Alpha', party_type: 'CUSTOMER', mobile: '9000000001' })
  assert.match(JSON.stringify(await a.call('party:list', { type: 'ALL' })), /Zebra-Only/)
  const surface = require('../desktop-host.cjs').channels
  let answered = 0
  for (const channel of surface) {
    if (!/:(list|page|summary|search|searchPaged|facets|all|read|balances|dashboard|dayBook|stock|outstandingList|attention)$/.test(channel)) continue
    const r = await b.raw(channel, { type: 'ALL', id: 1, search: 'Zebra' })
    if (r.ok) answered++
    // The error text counts too: it must not name the other shop's customer.
    assert.doesNotMatch(JSON.stringify(r), /Zebra-Only-In-Alpha/, channel)
  }
  assert.ok(answered > 40, `only ${answered} reads answered`)
})

test('many calls from both shops at once each get their own shop back', async () => {
  const answers = await Promise.all(Array.from({ length: 200 }, (_, i) => (i % 2 ? b : a).call('company:read')))
  answers.forEach((c, i) => assert.equal(c.name, i % 2 ? 'beta Jewellers' : 'alpha Jewellers'))
})

test('naming another shop in the request changes nothing', async () => {
  const beta = s.shops.beta.id
  for (const headers of [{ 'x-shop': beta }, { 'x-shop-id': beta }, { host: 'beta.example.com' }]) {
    assert.equal((await a.call('company:read', { shop: 'beta', shop_id: beta }, headers)).name, 'alpha Jewellers')
  }
})

test('a password from one shop does not open the other', async () => {
  await a.call('auth:addUser', { username: 'ravi', name: 'Ravi', role: 'staff', password: 'ravi-pass-1' })
  await s.browser().login('alpha', 'ravi', 'ravi-pass-1')
  await assert.rejects(s.browser().login('beta', 'ravi', 'ravi-pass-1'), /Wrong shop code, username or password/)
})

test('one shop cannot use or download another shop’s files', async () => {
  const db = await a.raw('backup:create')
  assert.equal(db.data.ok, true, JSON.stringify(db))
  const [ref] = JSON.parse(decodeURI(db.headers.get('x-downloads')))
  assert.equal((await b.get(`/download/${ref}`)).status, 404)
  assert.equal((await s.browser().get(`/download/${ref}`)).status, 401)
  const mine = await a.get(`/download/${ref}`)
  assert.equal(mine.status, 200)
  const bytes = Buffer.from(await mine.arrayBuffer())
  assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3')
  const up = await a.upload('books.db', bytes)
  await assert.rejects(b.call('backup:inspect', {}, { 'x-file': up }), /Choose the file again/)
  assert.equal((await a.call('backup:inspect', {}, { 'x-file': up })).backup.company, 'alpha Jewellers')
})

test('no request can name a path on the server', async () => {
  const other = path.join(s.dataDir, 'shops', s.shops.beta.id, 'data', 'parivar.db')
  const id = 'a'.repeat(32)
  for (const bad of [other, '../../data/parivar.db', `${id}/../../data/parivar.db`, `${id}/..`, '/etc/passwd', '', null]) {
    await assert.rejects(a.call('backup:restore', { filePath: bad }), /Choose the file again/)
    await assert.rejects(a.call('waBroadcast:start', { clientKey: 'x', imagePath: bad, message: 'x', recipients: [{ id: 1, phone: '+919000000001' }] }), /Choose the file again/)
  }
  for (const url of ['/../cloud/control.cjs', '/%2e%2e/package.json', `/download/${id}/..%2f..%2fdata%2fparivar.db`, `/download/${id}/%2e%2e`, '/cloud.html/../../control.db']) {
    assert.equal((await a.get(url)).status, 404, url)
  }
  const res = await a.post(`/upload?name=${encodeURIComponent('../../../data/parivar.db')}`, 'x')
  assert.match((await res.json()).ref, /^[a-f0-9]{32}\/parivar\.db$/)
  assert.ok(fs.statSync(path.join(s.dataDir, 'shops', s.shops.alpha.id, 'data', 'parivar.db')).size > 1000)
})

test('a stopped shop is closed at once, even to someone already signed in', async () => {
  s.app.control.setActive('beta', false)
  await assert.rejects(b.call('company:read'), (e) => e.status === 401)
  await assert.rejects(s.browser().login('beta'), /Wrong shop code/)
  s.app.control.setActive('beta', true)
  await b.login('beta', 'admin', PASSWORD)
})
