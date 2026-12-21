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
const days = (month) => {
  const [y, m] = month.split('-').map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-staff-profile-')))
app.whenReady().then(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-staff-'))
  const dbmod = require('../electron/db.cjs'); const db = dbmod.open(root)
  const api = require('../electron/api.cjs')
  try {
    const saved = api.staff.save({ name: 'Asha Patil', mobile: '9876543210', designation: 'Salesperson', joining_date: '2026-01-01', monthly_salary: 31000, payment_type: 'Cash', actor: 'owner' })
    check('staff code', saved.staff_code, 'STF1')
    check('staff persists', api.staff.list({ active: 1 }).length, 1)

    for (const date of days('2026-01')) {
      if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) continue
      const status = date === '2026-01-05' ? 'ABSENT' : date === '2026-01-06' ? 'HALF_DAY' : date === '2026-01-07' ? 'PAID_LEAVE' : 'PRESENT'
      api.staff.markAttendance({ employee_id: saved.id, date, status, actor: 'manager' })
    }
    const day = api.staff.attendanceDay({ date: '2026-01-04' })[0]
    check('Sunday defaults to weekly off', day.attendance_status, 'WEEKLY_OFF')
    const p = api.staff.payrollPreview({ month: '2026-01' })[0]
    check('present days', p.present_days, 24)
    check('paid leave', p.paid_leave_days, 1)
    check('weekly offs', p.weekly_off_days, 4)
    check('absence', p.absent_days, 1)
    check('half day', p.half_days, 1)
    check('no missing attendance', p.missing_days, 0)
    check('earned salary', p.earned_salary, 29500)

    const draft = api.staff.savePayroll({ employee_id: saved.id, month: '2026-01', overtime_amount: 500, bonus_amount: 1000, deduction_amount: 200, payment_type: 'Cash', actor: 'owner' })
    check('net salary', draft.net_salary, 30800)
    const paid = api.staff.payPayroll({ id: draft.id, paid_date: '2026-02-01', actor: 'owner' })
    check('payroll paid', paid.status, 'PAID')
    check('salary voucher', db.prepare(`SELECT amount FROM voucher WHERE id=?`).get(paid.voucher_id).amount, 30800)
    check('salary expense posted', db.prepare(`SELECT SUM(l.debit-l.credit) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name='Staff Salary'`).get().v, 30800)
    check('cash reduced', db.prepare(`SELECT SUM(l.debit-l.credit) v FROM ledger_entry l JOIN account a ON a.id=l.account_id WHERE a.name='Cash Account'`).get().v, -30800)
    refuses('paid month attendance locked', () => api.staff.markAttendance({ employee_id: saved.id, date: '2026-01-05', status: 'PRESENT' }), /already paid/)
    refuses('paid payroll cannot change', () => api.staff.savePayroll({ employee_id: saved.id, month: '2026-01' }), /cannot be changed/)

    const incomplete = api.staff.save({ name: 'Zoya Khan', joining_date: '2026-02-01', monthly_salary: 28000 })
    const incompleteDraft = api.staff.savePayroll({ employee_id: incomplete.id, month: '2026-02' })
    refuses('incomplete attendance blocks salary', () => api.staff.payPayroll({ id: incompleteDraft.id, paid_date: '2026-03-01' }), /attendance day/)

    db.prepare(`INSERT INTO closing_session (business_date,status) VALUES ('2026-02-02','LOCKED')`).run()
    refuses('closed day blocks attendance', () => api.staff.markAttendance({ employee_id: saved.id, date: '2026-02-02', status: 'PRESENT' }), /closed in Daily Closing/)
    check('audit trail written', db.prepare(`SELECT COUNT(*) n FROM audit_event WHERE entity IN ('STAFF','STAFF_PAYROLL')`).get().n >= 32, true)
    dbmod.close(); dbmod.open(root)
    check('payroll survives restart', api.staff.payrollPreview({ month: '2026-01' })[0].payroll_status, 'PAID')
  } catch (e) { fail++; console.error(e.stack || e) }
  console.log(`\nStaff payroll: ${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
