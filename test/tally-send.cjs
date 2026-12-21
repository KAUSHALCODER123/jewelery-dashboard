// Everything that moves money reaches Tally, over a stand-in for Tally's XML port.
const assert = require('node:assert/strict')
const { app } = require('electron')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { buildTallyExport, tallyConnection } = require('../electron/tax-export.cjs')
const { openCompanies, sendToTally } = require('../electron/tally-send.cjs')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-tally-send-'))
app.setPath('userData', path.join(temp, 'profile'))

// Keeps vouchers by REMOTEID and refuses unknown ledgers, as Tally does.
function fakeTally() {
  const state = { companies: ['Parivar &amp; Co', 'Other Shop'], vouchers: new Map(), ledgers: new Map(), refuse: '', dropAfter: Infinity, requests: 0 }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c)).on('end', () => {
      const xml = Buffer.concat(chunks).toString('utf8')
      if (++state.requests > state.dropAfter) { req.socket.destroy(); return }
      const reply = (created, altered, errors = []) => res.end(`<RESPONSE>${errors.map(e => `<LINEERROR>${e}</LINEERROR>`).join('')}<CREATED>${created}</CREATED><ALTERED>${altered}</ALTERED><ERRORS>${errors.length}</ERRORS><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>`)
      if (xml.includes('<TYPE>Collection</TYPE>')) {
        res.end(`<ENVELOPE>${state.companies.map(n => `<COMPANY NAME="${n}" RESERVEDNAME=""><NAME TYPE="String">${n}</NAME></COMPANY>`).join('')}</ENVELOPE>`)
        return
      }
      assert.match(xml, /<SVCURRENTCOMPANY>Parivar &amp; Co<\/SVCURRENTCOMPANY>/)
      if (xml.includes('<ID>All Masters</ID>')) {
        const found = [...xml.matchAll(/<LEDGER NAME="([^"]*)".*?<\/LEDGER>/g)]
        for (const [body, name] of found) state.ledgers.set(name, body)
        reply(found.length, 0)
        return
      }
      const id = /REMOTEID="([^"]*)"/.exec(xml)[1]
      const missing = [...xml.matchAll(/<LEDGERNAME>(.*?)<\/LEDGERNAME>/g)].map(m => m[1]).find(n => !state.ledgers.has(n))
      if (missing) return reply(0, 0, [`Ledger '${missing}' does not exist!`])
      if (id === state.refuse) return reply(0, 0, ['Voucher date is missing &amp; wrong'])
      const known = state.vouchers.has(id)
      state.vouchers.set(id, xml)
      reply(known ? 0 : 1, known ? 1 : 0)
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ state, server, port: server.address().port })))
}

app.whenReady().then(async () => {
  const db = require('../electron/db.cjs')
  const api = require('../electron/api.cjs')
  let pass = 0
  let fail = 0
  const check = async (label, fn) => {
    try { await fn(); pass++; console.log('PASS:', label) }
    catch (error) { fail++; console.error('FAIL:', label, error.stack) }
  }
  const { state, server, port } = await fakeTally()
  try {
    db.open(temp)
    const day = '2026-07-21'
    const later = '2026-08-05'
    const range = { from: '2026-07-01', to: '2026-08-31' }
    api.company.save({ name: 'Parivar & Co', gstin: '27AAAAA0000A1Z2' })
    const party = (name, party_type, extra = {}) =>
      api.party.save({ name, state: 'Maharashtra', gstin: '', party_type, metals: [], ...extra })
    const customer = party('Asha', 'CUSTOMER', { opening_balance: 1500, opening_dr_cr: 'Dr' })
    const karagir = party('Ramesh Karagir', 'KARAGIR')
    const refiner = party('City Refinery', 'REFINERY', { opening_balance: 700, opening_dr_cr: 'Cr' })
    const cash = api.account.list().find(a => a.name === 'Cash Account')
    api.account.save({ ...cash, opening_balance: 50000, opening_dr_cr: 'Dr' })

    const order = api.order.save({
      head: { order_date: day, party_id: customer, party_name: 'Asha', advance_amount: 2000 },
      items: [{ item_name: 'Bangle', qty: 1, gross_wt: 10, net_wt: 10, purity: 100, rate_per_gm: 5000 }],
      urds: [{ item_name: 'Old Gold', gross_wt: 2, net_wt: 2, purity: 100, rate: 4000 }],
    })
    const openOrder = api.order.save({
      head: { order_date: day, party_id: customer, party_name: 'Asha', advance_amount: 0 },
      items: [{ item_name: 'Ring', qty: 1, gross_wt: 3, net_wt: 3, purity: 100, rate_per_gm: 5000 }],
      urds: [{ item_name: 'Old Gold', gross_wt: 1, net_wt: 1, purity: 100, rate: 4000 }],
    })
    api.order.toInvoice({ id: order.id, bill_date: later })
    const labour = api.karagir.receive({ receive_date: day, karagir_id: karagir, karagir_name: 'Ramesh Karagir',
      gross_wt: 10, net_wt: 10, purity: 100, labour_amount: 1000, discount: 100, tds_pct: 1, paid_amount: 400 })
    const refining = api.refinery.save({
      head: { invoice_date: day, party_id: refiner, party_name: 'City Refinery', gst_pct: 18, paid_amount: 50 },
      items: [{ item_name: 'Scrap', gross_wt: 5, net_wt: 5, purity: 90, rate_per_gm: 20 }],
    })
    const scheme = api.gss.saveScheme({ code: 'S1', name: 'Swarna', scheme_type: 'On Amount', total_periods: 12,
      paying_periods: 11, bonus_periods: 1, monthly_amount: 1000, maturity_bonus: 1000 })
    const member = api.gss.assign({ scheme_id: scheme?.id ?? scheme, party_id: customer, start_date: day })
    const first = db.get().prepare("SELECT id FROM gss_receipt WHERE gss_id=? ORDER BY id").get(member.id).id
    api.gss.receive({ receipt_id: first, received_date: day, payment_type: 'UPI' })

    const paise = x => Math.round(x * 100)
    const tally = buildTallyExport(db.get(), range)
    const amounts = (docType, id) => tally.documents
      .find(v => v.docType === docType && v.id === id).entries
      .reduce((sum, e) => ({ ...sum, [e.ledger]: (sum[e.ledger] || 0) + e.amount }), {})

    await check('orders, schemes, karagir labour and refining become balanced vouchers', () => {
      assert.deepEqual(amounts('order-advance', order.id), { Asha: 2000, Cash: -2000 })
      assert.deepEqual(amounts('scheme-receipt', first), { 'Gold Saving Scheme': 1000, Bank: -1000 })
      assert.deepEqual(amounts('karagir-labour', labour.id),
        { 'Ramesh Karagir': 491, Cash: 400, 'Karagir Labour': -900, 'TDS Payable': 9 })
      const r = amounts('refining', refining.id)
      const saved = db.get().prepare('SELECT * FROM refinery WHERE id=?').get(refining.id)
      assert.ok(saved.gst_amount > 0 && saved.bill_amount > 0)
      assert.equal(paise(r['Refining Charges']), -paise(saved.bill_amount - saved.gst_amount))
      assert.equal(paise(r['Input CGST'] + r['Input SGST']), -paise(saved.gst_amount))
      assert.deepEqual(amounts('order-old-gold', openOrder.id), { 'Old Gold on Open Orders': 4000, 'Old Gold Purchase (URD)': -4000 })
      assert.deepEqual(amounts('order-old-gold-billed', order.id), { 'Old Gold on Open Orders': -8000, 'Old Gold Purchase (URD)': 8000 })
      for (const v of tally.documents) assert.equal(v.entries.reduce((s, e) => s + paise(e.amount), 0), 0, v.number)
    })
    await check('every money posting in the ledger belongs to an exported document', () => {
      const posted = db.get().prepare('SELECT DISTINCT doc_type FROM ledger_entry').all().map(r => r.doc_type).sort()
      assert.deepEqual(posted, ['GSS', 'KARAGIR_RECEIVE', 'ORDER', 'REFINERY', 'SALE'])
      const booked = db.get().prepare(`SELECT ROUND(SUM(credit-debit)*100) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name IN ('Cash Account','Bank Account')`).get().v
      const sent = tally.documents.flatMap(v => v.entries).filter(e => ['Cash', 'Bank'].includes(e.ledger)).reduce((s, e) => s + paise(e.amount), 0)
      assert.equal(sent, booked)
    })
    await check('Tally ends on the same balances as the trial balance, openings included', () => {
      const withOpenings = buildTallyExport(db.get(), { ...range, openingBalances: true })
      const net = new Map()
      const put = e => net.set(e.ledger, (net.get(e.ledger) || 0) + paise(e.amount))
      withOpenings.openings.forEach(put)
      withOpenings.documents.flatMap(v => v.entries).forEach(put)
      const tb = api.reports.trialBalance({ to: range.to })
      const book = name => tb.cr.filter(r => r.name === name).reduce((s, r) => s + paise(r.amount), 0) -
        tb.dr.filter(r => r.name === name).reduce((s, r) => s + paise(r.amount), 0)
      for (const [ledger, name] of [['Cash', 'Cash Account'], ['Bank', 'Bank Account'], ['Asha', 'Sundry Debtors'],
        ['Gold Saving Scheme', 'Gold Saving Scheme'], ['Old Gold on Open Orders', 'Old Gold on Open Orders'],
        ['Old Gold Purchase (URD)', 'Old Gold Purchase'], ['Karagir Labour', 'Karagir Labour'],
        ['TDS Payable', 'TDS Payable'], ['Refining Charges', 'Refining Charges']]) {
        const expected = ledger === 'Asha' ? book('Sundry Debtors') : book(name)
        assert.equal(net.get(ledger) || 0, expected, ledger)
      }
      assert.match(withOpenings.masters, /<LEDGER NAME="Asha".*?<OPENINGBALANCE>-1500\.00<\/OPENINGBALANCE>/)
      assert.match(withOpenings.masters, /<OPENINGBALANCE>700\.00<\/OPENINGBALANCE>/)
      assert.match(withOpenings.masters, /<LEDGER NAME="Cash".*?<OPENINGBALANCE>-50000\.00<\/OPENINGBALANCE>/)
      assert.doesNotMatch(tally.masters, /OPENINGBALANCE/)
    })

    const connection = tallyConnection(db.get(), { port })
    await check('the connection uses saved settings and rejects a bad address', () => {
      assert.deepEqual(tallyConnection(db.get()), { host: '127.0.0.1', port: 9000, company: 'Parivar & Co' })
      for (const bad of [{ host: 'http://x/' }, { host: 'a b' }, { port: 0 }, { port: '90x' }]) {
        assert.throws(() => tallyConnection(db.get(), bad), /Tally/)
      }
    })
    await check('open companies are listed and the wrong company is refused before anything is sent', async () => {
      assert.deepEqual(await openCompanies(connection), ['Parivar & Co', 'Other Shop'])
      await assert.rejects(sendToTally(connection, buildTallyExport(db.get(), { ...range, connection: { company: 'Nope' } })), /not open in Tally/)
      assert.equal(state.vouchers.size + state.ledgers.size, 0)
    })
    await check('sending twice updates the same vouchers', async () => {
      for (let i = 0; i < 2; i++) {
        const result = await sendToTally(connection, tally)
        assert.deepEqual(result, { company: 'Parivar & Co', total: tally.documents.length, sent: tally.documents.length, failed: [], stopped: '' })
      }
      assert.equal(state.vouchers.size, tally.documents.length)
    })
    await check('a refused voucher is named and the others still go', async () => {
      state.refuse = `parivar-refining-${refining.id}`
      const result = await sendToTally(connection, tally)
      state.refuse = ''
      assert.equal(result.sent, tally.documents.length - 1)
      assert.equal(result.failed.length, 1)
      assert.ok(result.failed[0].document.includes(refining.invoice_no))
      assert.equal(result.failed[0].message, 'Voucher date is missing & wrong')
    })
    await check('losing Tally partway reports how many arrived', async () => {
      state.requests = 0
      state.dropAfter = 4 // company check, ledgers, two vouchers
      const result = await sendToTally(connection, tally)
      state.dropAfter = Infinity
      assert.equal(result.sent, 2)
      assert.match(result.stopped, /did not answer/)
    })
    await check('Tally not running gives a plain instruction', async () => {
      await new Promise(resolve => server.close(resolve))
      await assert.rejects(sendToTally(connection, tally), /did not answer .*Connectivity/)
    })
  } catch (error) {
    fail++
    console.error(error.stack)
  } finally {
    server.close()
    db.close()
    console.log(`${pass} passed, ${fail} failed`)
    app.exit(fail ? 1 : 0)
  }
})
