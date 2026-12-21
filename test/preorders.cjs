/**
 * Pre-orders: book with a mandatory mobile and a period in days, take an
 * advance, send WhatsApp follow-ups (logged), then bill with the advance counted
 * once.
 *    npm run test:preorders
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

let pass = 0
let fail = 0
function check(label, actual, expected, tol = 0.005) {
  const ok = typeof expected === 'number'
    ? Math.abs(Number(actual) - expected) <= tol
    : String(actual) === String(expected)
  if (ok) { pass++; console.log(`  PASS  ${label} = ${actual}`) }
  else { fail++; console.log(`  FAIL  ${label}: got ${actual}, expected ${expected}`) }
}
const refuses = (label, fn, needle) => {
  try { fn(); fail++; console.log(`  FAIL  ${label}: was accepted`) }
  catch (e) { check(label, String(e.message).includes(needle), true) }
}
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 46 - t.length))}`)

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-po-'))
  const db = require('../electron/db.cjs')
  db.open(tmp)
  const api = require('../electron/api.cjs')
  const { metalRate } = require('../electron/metal-rate.cjs')
  const calc = require('../electron/calc.cjs')
  const { createPreorders } = require('../electron/preorders.cjs')
  const po = createPreorders(api)
  const today = calc.localISODate()
  const DAY = calc.localISODate(new Date(Date.now() - 6 * 86400000))
  const g22 = api.itemGroup.list().find((g) => g.name === '22K Gold')

  try {
    head('1. Validation')
    const base = {
      order_date: DAY, period_days: 10, advance_amount: 10000,
      customer: { name: 'Asha Patil', mobile: '98765 43210', address: 'Shivaji Nagar, Pune' },
      items: [{ item_name: 'Gold Necklace', gross_wt: 20 }],
    }
    refuses('mobile is required', () => po.save({ ...base, customer: { ...base.customer, mobile: '' } }), 'mobile')
    refuses('a bad mobile is refused', () => po.save({ ...base, customer: { ...base.customer, mobile: '12345' } }), 'mobile')
    refuses('period is required', () => po.save({ ...base, period_days: 0 }), 'period')
    refuses('an item is required', () => po.save({ ...base, items: [] }), 'item')

    head('2. Book with an advance')
    metalRate.save({ date: DAY, rates: [{ item_group_id: g22.id, rate_per_gm: 6000 }] })
    const res = po.save(base)
    const o = po.read({ id: res.id })
    check('numbered on the pre-order series', o.order_no.startsWith('PO'), true)
    check('pick-up date = booking + period', o.delivery_date, calc.localISODate(new Date(Date.parse(DAY) + 10 * 86400000)))
    check('booking-day rate kept', o.booking_rate, 6000)
    check('customer created with mobile', o.customer.mobile, '98765 43210')
    check('customer address kept', o.customer.address, 'Shivaji Nagar, Pune')
    check('advance recorded', o.advance_amount, 10000)
    check('estimate = 20g x 6000', o.total_amount, 120000)
    check('balance = estimate - advance', o.balance_amount, 110000)
    check('customer credited the advance', api.party.balance({ id: o.party_id }).balance, -10000)
    check('days since booking', o.days_since, 6)
    check('days left', o.days_left, 4)

    head('3. Same mobile reuses the customer')
    const res2 = po.save({ ...base, customer: { name: 'Asha', mobile: '9876543210' }, items: [{ item_name: 'Ring', gross_wt: 4 }] })
    check('same party', po.read({ id: res2.id }).party_id, o.party_id)
    check('both listed as open', po.list({}).length, 2)

    const offers = (id) => db.get().prepare('SELECT whatsapp_offers v FROM party WHERE id=?').get(id).v
    const consent = api.party.save({ party_type: 'CUSTOMER', name: 'Consent', mobile: '9000000001', whatsapp_offers: 1, metals: [] })
    const c1 = po.save({ ...base, advance_amount: 0, customer: { id: consent, name: 'Consent', mobile: '90000 00001' } })
    check('offer permission kept for the same number', offers(consent), 1)
    po.save({ ...base, id: c1.id, advance_amount: 0, customer: { id: consent, name: 'Consent', mobile: '9000000002' } })
    check('offer permission dropped when the number changes', offers(consent), 0)
    po.setStatus({ id: c1.id, status: 'CANCELLED' })

    head('4. Follow-up sequence')
    metalRate.save({ date: today, rates: [{ item_group_id: g22.id, rate_per_gm: 6250 }] })
    const rem = po.message({ id: res.id, stage: 'reminder' })
    check('reminder says how many days', rem.text.includes('6 days'), true)
    check('reminder names the item', rem.text.includes('Gold Necklace'), true)
    check('phone in wa.me form', rem.phone, '919876543210')
    const rate = po.message({ id: res.id, stage: 'rate' })
    check('rate message shows the rise', rate.text.includes('up by Rs. 250'), true)
    const hi = po.message({ id: res.id, stage: 'rate', lang: 'hi' })
    check('Hindi rate message', hi.text.includes('बढ़ गया'), true)
    check('suggested stage before pick-up date', po.read({ id: res.id }).suggested_stage, 'reminder')
    po.setStatus({ id: res.id, status: 'RECEIVED' })
    check('suggests "ready" once the piece is in', po.read({ id: res.id }).suggested_stage, 'ready')
    po.logFollowup({ id: res.id, stage: 'ready', message: 'Your order is ready', actor: 'tester' })
    po.logFollowup({ id: res.id, stage: 'rate', message: rate.text, actor: 'tester' })
    const after = po.read({ id: res.id })
    check('follow-ups logged', after.followup_count, 2)
    check('latest first', after.followups[0].stage, 'rate')
    refuses('empty message refused', () => po.logFollowup({ id: res.id, stage: 'ready', message: ' ' }), 'empty')

    head('5. Billing carries the advance once')
    const bill = po.toInvoice({ id: res.id, bill_date: today })
    const sale = api.sale.read({ id: bill.id })
    check('pre-order delivered', po.read({ id: res.id }).status, 'DELIVERED')
    check('advance shown as received', sale.amount_received, 10000)
    // The bill adds GST; the customer owes the bill less the advance (plus the
    // second, still-open pre-order's advance as a credit).
    check('customer owes bill - both advances',
      api.party.balance({ id: o.party_id }).balance,
      Number(sale.total_amount) - 10000 - 10000)
    check('no longer in the open list', po.list({}).length, 1)
    refuses('cannot bill twice', () => po.toInvoice({ id: res.id }), 'already')

    head('6. Ordinary orders are not pre-orders')
    refuses('a normal order is refused', () => {
      const n = api.order.save({ head: { prefix: 'NO', order_date: today, party_id: o.party_id, party_name: 'Asha', advance_amount: 0 }, items: [{ item_name: 'X', gross_wt: 1 }], urds: [] })
      po.setStatus({ id: n.id, status: 'CANCELLED' })
    }, 'not found')
  } catch (e) {
    fail++
    console.log('  ERROR', e && e.stack ? e.stack : e)
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
