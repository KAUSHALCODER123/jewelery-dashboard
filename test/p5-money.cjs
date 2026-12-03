const assert = require('node:assert/strict')
const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
process.env.TZ = 'Asia/Kolkata'
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-user-')))
app.whenReady().then(() => {
  let failures = 0, passes = 0
  const check = (name, fn) => { try { fn(); console.log('PASS', name); passes++ } catch (e) { console.log('FAIL', name, e.message); failures++ } }
  const calc = require('../electron/calc.cjs')
  const db = require('../electron/db.cjs'); db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'p5-db-')))
  const api = require('../electron/api.cjs')
  const customer = api.party.save({ party_type: 'CUSTOMER', name: 'P5 customer', metals: [] })
  const line = { item_name: 'Gold ring', gross_wt: 1, net_wt: 1, purity: 91.6, rate_per_gm: 6000 }
  const sale = (extra = {}, item = line) => api.sale.save({ head: { prefix: 'Service', bill_date: '2026-09-01', party_id: customer, is_credit: 1, gst_pct: 3 }, items: [item], ...extra })
  check('local date at midnight boundary', () => assert.equal(calc.localISODate(new Date('2026-11-30T19:00:00Z')), '2026-12-01'))
  check('tax state comparison', () => { assert.equal(calc.isIntraState(' Maharashtra ', 'maharashtra'), true); assert.equal(calc.isIntraState('Goa', 'Maharashtra'), false) })
  check('sale refuses 916 purity', () => assert.throws(() => sale({ urds: [{ item_name: 'Old gold', gross_wt: 1, net_wt: 1, purity: 916, rate: 6000 }] }), /percentage/))
  for (const rate of [0, -1, 'bad', 1000001]) check(`refuses rate ${rate}`, () => assert.throws(() => sale({}, { ...line, rate_per_gm: rate }), /rate/i))
  check('making-only zero metal rate saves', () => assert.ok(sale({}, { ...line, rate_per_gm: 0, mkg_amount: 500 })))
  check('per-piece requires positive rate', () => assert.throws(() => sale({}, { ...line, gross_wt: 0, net_wt: 0, qty: 1, rate_per_gm: 0 }), /rate/i))
  check('per-piece with stone still requires a rate', () => assert.throws(() => sale({}, { ...line, gross_wt: 0, net_wt: 0, qty: 1, rate_per_gm: 0, stone_wt: 1, stone_rate: 500 }), /rate/i))
  check('zero-weight flat making service saves', () => assert.ok(sale({}, { ...line, gross_wt: 0, net_wt: 0, qty: 1, rate_per_gm: 0, mkg_amount: 500 })))
  check('zero-weight flat hallmark service saves', () => assert.ok(sale({}, { ...line, gross_wt: 0, net_wt: 0, qty: 1, rate_per_gm: 0, hallmark_charges: 500 })))
  check('negative cash settlement needs a rate', () => assert.throws(() => sale({ head: { prefix: 'Service', bill_date: '2026-09-01', party_id: customer, is_credit: 1, weightwise: 1 }, metals: [{ metal: 'Gold', balance_wt: -0.5, rate_per_gm: 0 }] }, { ...line, rate_per_gm: 0 }), /rate/i))
  check('order conversion accepts flat hallmark service', () => {
    const o = api.order.save({ head: { prefix: 'NO', order_date: '2026-09-01', party_id: customer }, items: [{ ...line, gross_wt: 0, net_wt: 0, qty: 1, rate_per_gm: 0, hallmark_charges: 500 }], urds: [] })
    assert.ok(api.order.toInvoice({ id: o.id, bill_date: '2026-09-01' }).id)
  })
  check('text old gold purity refused', () => assert.throws(() => sale({ urds: [{ gross_wt: 1, net_wt: 1, purity: 'abc' }] }), /purity/i))
  check('weightwise cash settlement needs a rate but metal debt does not', () => {
    const make = balance_wt => sale({ head: { prefix: 'Service', bill_date: '2026-09-01', party_id: customer, is_credit: 1, weightwise: 1 }, metals: [{ metal: 'Gold', balance_wt, rate_per_gm: 0 }] }, { ...line, rate_per_gm: 0 })
    assert.throws(() => make(0.5), /rate/i); assert.ok(make(0))
  })
  check('client key is idempotent and distinct keys create sales', () => {
    const create = key => api.sale.save({ head: { prefix: 'Service', bill_date: '2026-09-01', party_id: customer, is_credit: 1, client_key: key }, items: [line] })
    const a = create('p5-key-a'), b = create('p5-key-a'), c = create('p5-key-b')
    assert.equal(a.id, b.id); assert.notEqual(a.id, c.id)
    assert.equal(db.get().prepare("SELECT count(*) n FROM sale WHERE client_key IN ('p5-key-a','p5-key-b')").get().n, 2)
  })
  check('order conversion accepts zero metal rate with making', () => {
    const o = api.order.save({ head: { prefix: 'NO', order_date: '2026-09-01', party_id: customer }, items: [{ ...line, rate_per_gm: 0, mkg_per_gm: 50 }], urds: [] })
    assert.ok(api.order.toInvoice({ id: o.id, bill_date: '2026-09-01' }).id)
  })
  // B-13 is the owner's choice: off by default (old behaviour), refuses when on.
  check('default allows untagged sale without loose stock', () => assert.ok(sale()))
  db.get().prepare(`INSERT INTO settings (key, value) VALUES ('block_untagged_overdraw','1') ON CONFLICT(key) DO UPDATE SET value='1'`).run()
  check('refuses insufficient loose metal', () => assert.throws(() => sale(), /Only .* in stock/i))
  api.looseStock.opening({ metal: 'Gold', gross_wt: 100, net_wt: 100, fine_wt: 100, entry_date: '2026-09-01' })
  check('sale accepts 91.6 purity', () => sale({ urds: [{ item_name: 'Old gold', gross_wt: 1, net_wt: 1, purity: 91.6, rate: 6000 }] }))
  check('two lines cannot jointly overdraw', () => assert.throws(() => sale({ items: [{ ...line, gross_wt: 60, net_wt: 60 }, { ...line, gross_wt: 60, net_wt: 60 }] }), /Only .* in stock/))
  check('GST report and print agree and payment rows print', () => {
    const sold = api.sale.save({ head: { prefix: 'Service', bill_date: '2026-09-01', party_id: customer, state: 'Goa', is_credit: 1, gst_pct: 3, amount_received: 50000 },
      items: [{ ...line, gross_wt: 10, net_wt: 10, rate_per_gm: 5000 }], payments: [{ mode: 'Cash', amount: 20000 }, { mode: 'UPI', amount: 30000 }] })
    const data = api.sale.forPrint({ id: sold.id })
    assert.equal(data.sale.payments.length, 2)
    const row = api.reports.gstReturn({ direction: 'OUT', from: '2026-09-01', to: '2026-09-01' }).rows.find(r => r.doc_no === sold.bill_no)
    assert.ok(row); assert.equal(row.supply, 'Inter'); assert.equal(row.igst, data.sale.gst_amount)
    const { buildSync } = require('esbuild')
    const code = buildSync({ entryPoints: [path.join(__dirname, '../src/print/invoice.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl' } }).outputFiles[0].text
    const mod = { exports: {} }; new Function('module', 'exports', 'require', code)(mod, mod.exports, require)
    const html = mod.exports.invoiceHtml(data)
    assert.match(html, /By Cash: 20,000/); assert.match(html, /By UPI: 30,000/); assert.match(html, /IGST 3%:/); assert.doesNotMatch(html, /CGST 1.5%:/)
  })
  db.close(); console.log(`${passes} passed, ${failures} failed`); app.exit(failures ? 1 : 0)
}).catch(e => { console.error(e); app.exit(1) })
