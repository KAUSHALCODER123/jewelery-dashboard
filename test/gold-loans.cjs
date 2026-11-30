const { app } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

let pass = 0, fail = 0
function check(label, actual, expected, tol = 0.01) {
  const ok = typeof expected === 'number' ? Math.abs(Number(actual) - expected) <= tol : String(actual) === String(expected)
  if (ok) { pass++; console.log(`  PASS  ${label} = ${actual}`) }
  else { fail++; console.log(`  FAIL  ${label}: got ${actual}, expected ${expected}`) }
}
function refuses(label, fn, pattern) {
  try { fn(); fail++; console.log(`  FAIL  ${label}: operation succeeded`) }
  catch (e) { const ok = pattern.test(e.message); ok ? pass++ : fail++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}: ${e.message}`) }
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-gold-loan-profile-')))
app.whenReady().then(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-gold-loan-'))
  const dbmod = require('../electron/db.cjs')
  const db = dbmod.open(root)
  const api = require('../electron/api.cjs')
  try {
    const customer = api.party.save({ party_type: 'CUSTOMER', name: 'Meera Shah', mobile: '9876543210', address: 'Pune', metals: [] })
    const created = api.goldLoans.create({
      party_id: customer, loan_date: '2026-01-01', maturity_date: '2027-01-01',
      kyc_type: 'Aadhaar', kyc_ref: 'XXXX-4210', packet_no: 'PKT-001', locker_location: 'Locker A / Tray 2',
      article_description: 'Two bangles and one chain', appraiser: 'Owner',
      gross_wt: 30, stone_wt: 2, net_wt: 28, purity: 91.6, market_rate: 8000,
      principal: 100000, annual_rate: 18, term_months: 12, payment_type: 'Cash', actor: 'owner',
    })
    check('loan number', created.loan_no, 'GL1')
    check('loan persisted', api.goldLoans.list({ as_of: '2026-01-01' }).length, 1)
    check('assessed value', api.goldLoans.read({ id: created.id, as_of: '2026-01-01' }).assessed_value, 205184)
    check('cash paid out', db.prepare(`SELECT SUM(amount) v FROM voucher WHERE kind='PAYMENT'`).get().v, 100000)
    check('loan asset debited', db.prepare(`SELECT SUM(l.debit-l.credit) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name='Gold Loans Receivable'`).get().v, 100000)

    refuses('cannot release before settlement', () => api.goldLoans.close({ id: created.id, closed_date: '2026-01-01', released_to: 'Meera Shah' }), /still due/)
    refuses('active packet cannot be reused', () => api.goldLoans.create({
      party_id: customer, loan_date: '2026-01-02', maturity_date: '2027-01-02', kyc_type: 'PAN', kyc_ref: 'ABCD1',
      packet_no: 'PKT-001', article_description: 'Ring', gross_wt: 10, stone_wt: 0, net_wt: 10,
      purity: 91.6, market_rate: 8000, principal: 50000, annual_rate: 18,
    }), /already attached/)

    const q1 = api.goldLoans.quote({ id: created.id, as_of: '2026-01-31' })
    check('30-day interest', q1.interest_due, 1479.45)
    const p1 = api.goldLoans.receive({ id: created.id, payment_date: '2026-01-31', amount: 10000, payment_type: 'UPI', actor: 'cashier' })
    check('interest cleared first', p1.interest_amount, 1479.45)
    check('first principal reduction', p1.principal_amount, 8520.55)
    check('principal after first payment', p1.principal_after, 91479.45)

    const q2 = api.goldLoans.quote({ id: created.id, as_of: '2026-03-02' })
    check('interest on reduced principal', q2.interest_due, 1353.39)
    const p2 = api.goldLoans.receive({ id: created.id, payment_date: '2026-03-02', amount: q2.total_due, payment_type: 'Cash', actor: 'owner' })
    check('principal fully repaid', p2.principal_after, 0)
    check('interest fully repaid', p2.interest_after, 0)

    check('loan asset settled', db.prepare(`SELECT SUM(l.debit-l.credit) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name='Gold Loans Receivable'`).get().v, 0)
    check('interest income credited', db.prepare(`SELECT SUM(l.credit-l.debit) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name='Gold Loan Interest'`).get().v, 2832.84)
    check('payment history retained', api.goldLoans.read({ id: created.id, as_of: '2026-03-02' }).payments.length, 2)

    api.goldLoans.close({ id: created.id, closed_date: '2026-03-02', released_to: 'Meera Shah', release_note: 'ID checked and signature taken', actor: 'owner' })
    const closed = api.goldLoans.read({ id: created.id, as_of: '2026-03-02' })
    check('loan closed', closed.status, 'CLOSED')
    check('release recipient retained', closed.released_to, 'Meera Shah')
    check('audit lifecycle', db.prepare(`SELECT COUNT(*) n FROM audit_event WHERE entity='GOLD_LOAN' AND entity_id=?`).get(created.id).n, 4)
    check('closed loan no longer overdue', api.goldLoans.list({ status: 'OVERDUE', as_of: '2028-01-01' }).length, 0)
    db.prepare(`INSERT INTO closing_session (business_date,status) VALUES ('2026-04-01','LOCKED')`).run()
    refuses('closed business day blocks disbursement', () => api.goldLoans.create({
      party_id: customer, loan_date: '2026-04-01', maturity_date: '2027-04-01', kyc_type: 'PAN', kyc_ref: 'ABCD1',
      packet_no: 'PKT-002', article_description: 'Ring', gross_wt: 10, stone_wt: 0, net_wt: 10,
      purity: 91.6, market_rate: 8000, principal: 50000, annual_rate: 18,
    }), /closed in Daily Closing/)
    dbmod.close()
    dbmod.open(root)
    check('loan survives database restart', api.goldLoans.read({ id: created.id, as_of: '2026-03-02' }).loan_no, 'GL1')
  } catch (e) {
    fail++; console.error(e.stack || e)
  }
  console.log(`\nGold loans: ${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
