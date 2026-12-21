// Several salesmen on tablets, one shop, all at once.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { start, stock, bill, today } = require('./helper.cjs')

let s, owner, tablets
before(async () => {
  s = await start({ shops: ['alpha'] }); owner = s.browser(); await owner.login('alpha')
  tablets = []
  for (const name of ['ravi', 'sita', 'aman', 'neha']) {
    await owner.call('auth:addUser', { username: name, name, role: 'staff', password: `${name}-pass-1` })
    const t = s.browser(); await t.login('alpha', name, `${name}-pass-1`); tablets.push(t)
  }
})
after(() => s.stop())
const on = (i) => tablets[i % tablets.length]

test('40 bills at once from 4 tablets: every bill saved, every number different', async () => {
  const tags = await stock(owner, 'M', 40)
  const saved = await Promise.all(tags.map((t, i) => on(i).call('sale:save', bill(t))))
  assert.equal(new Set(saved.map((r) => r.bill_no)).size, 40)
  const numbers = saved.map((r) => Number(r.bill_no.replace(/\D/g, ''))).sort((x, y) => x - y)
  assert.equal(numbers.at(-1) - numbers[0], 39, 'and no number skipped')
  const books = await owner.call('reports:trialBalance', { from: today(), to: today() })
  assert.ok(books.drTotal > 0, 'the day has entries in the books')
  assert.ok(Math.abs(books.difference) < 0.01, `books are out by ${books.difference}`)
})

test('one piece sold on 8 screens at the same moment is sold once', async () => {
  const [tag] = await stock(owner, 'ONE', 1)
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => on(i).raw('sale:save', bill(tag))))
  assert.equal(results.filter((r) => r.ok).length, 1)
  results.filter((r) => !r.ok).forEach((r) => assert.match(r.error, /sold|stock|available/i))
  assert.equal((await owner.call('sale:list', { from: today(), to: today() })).filter((x) => x.id === results.find((r) => r.ok).data.id).length, 1)
})

test('a double tap makes one bill', async () => {
  const [tag] = await stock(owner, 'TAP', 1), same = bill(tag)
  const [x, y] = await Promise.all([on(0).call('sale:save', same), on(0).call('sale:save', same)])
  assert.equal(x.id, y.id)
})

test('a save repeated after a lost reply happens once, for every kind of entry', async () => {
  const party_id = await owner.call('party:save', { name: 'Retry', party_type: 'CUSTOMER' }).then((r) => r.id ?? r)
  const count = async () => (await owner.call('voucher:list', { from: today(), to: today(), kind: 'RECEIPT' })).length
  const was = await count()
  const receipt = { kind: 'RECEIPT', prefix: 'VR', voucher_date: today(), party_id, amount: 500, payment_type: 'Cash', discount: 0, remark: '' }
  const answers = await Promise.all([1, 2, 3].map(() => on(1).call('voucher:save', receipt, { 'x-request': 'same-request-id-1' })))
  assert.equal(new Set(answers.map((x) => JSON.stringify(x))).size, 1)
  assert.equal(await count(), was + 1)
  await on(1).call('voucher:save', receipt, { 'x-request': 'another-request-2' })
  assert.equal(await count(), was + 2, 'a second real receipt still goes in')
})

test('two people editing one order: the second is told, not silently overwritten', async () => {
  const party_id = await owner.call('party:save', { name: 'Order customer', party_type: 'CUSTOMER' }).then((r) => r.id ?? r)
  const made = await owner.call('order:save', { head: { prefix: 'NO', order_date: today(), party_id, party_name: 'Order customer', remark: 'first' }, items: [{ item_name: 'Ring', qty: 1, net_wt: 5, rate_per_gm: 7000 }], urds: [] })
  const id = made.id ?? made
  const x = await owner.raw('order:read', { id }), y = await owner.raw('order:read', { id })
  const base = (r) => ({ 'x-base': r.headers.get('x-doc').split(':')[2] })
  const edit = (r, remark) => ({ head: { ...r.data, remark }, items: r.data.items, urds: r.data.urds })
  const first = await owner.raw('order:save', edit(x, 'from the counter'), base(x))
  assert.equal(first.ok, true, first.error)
  const second = await owner.raw('order:save', edit(y, 'from a tablet'), base(y))
  assert.match(second.error, /Someone else changed this/)
  assert.equal((await owner.call('order:read', { id })).remark, 'from the counter')
  // Whoever just saved can keep editing without opening it again.
  assert.equal((await owner.raw('order:save', edit(x, 'again'), base(first))).ok, true)
})

test('a bill made on a tablet reaches the counter screen by itself', async () => {
  const stream = await owner.get('/events')
  const reader = stream.body.getReader(), decode = new TextDecoder()
  const next = async () => /data: (\S+)/.exec(decode.decode((await reader.read()).value))[1]
  const at = await next()
  const [tag] = await stock(owner, 'LIVE', 1)
  const saved = await on(0).raw('sale:save', bill(tag))
  let v = at
  while (v !== saved.headers.get('x-version')) v = await next()
  assert.notEqual(v, at)
  await reader.cancel()
})

test('answers may be reused only until something changes', async () => {
  const ask = () => owner.raw('party:list', { type: 'CUSTOMER' })
  const one = await ask(), two = await ask()
  assert.equal(one.headers.get('x-keep'), '1')
  assert.equal(one.headers.get('x-version'), two.headers.get('x-version'))
  const write = await on(2).raw('party:save', { name: 'New face', party_type: 'CUSTOMER' })
  assert.equal(write.headers.get('x-keep'), null, 'a save is never kept')
  assert.notEqual((await ask()).headers.get('x-version'), one.headers.get('x-version'))
})

test('two counter computers asking together print each bill once', async () => {
  for (let i = 0; i < 10; i++) await on(i).call('counter:send', { title: `Bill ${i}`, html: `<p>${i}</p>` })
  const station = async (b) => { const got = []; for (;;) { const j = await b.call('counter:take', { station: 'x' }); if (!j) return got; got.push(j); await b.call('counter:done', { id: j.id }) } }
  const all = (await Promise.all([station(owner), station(tablets[0]), station(owner)])).flat()
  assert.deepEqual(all.map((j) => j.title).sort(), Array.from({ length: 10 }, (_, i) => `Bill ${i}`))
  assert.ok(all.every((j) => j.sent_by))
  const list = await owner.call('counter:list')
  assert.ok(list.every((j) => j.state === 'PRINTED'))
  await owner.call('counter:again', { id: list[0].id })
  assert.equal((await owner.call('counter:take', {})).id, list[0].id)
})
