const { get, nextDocNo } = require('./db.cjs')
const calc = require('./calc.cjs')
const audit = require('./audit.cjs')
const doclock = require('./doclock.cjs')

const num = calc.num
const today = () => new Date().toISOString().slice(0, 10)
const iso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))
const monthOk = (v) => /^\d{4}-\d{2}$/.test(String(v || ''))

function monthBounds(month) {
  if (!monthOk(month)) throw new Error('Enter a valid payroll month')
  const [year, mon] = month.split('-').map(Number)
  const days = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  return { start: `${month}-01`, end: `${month}-${String(days).padStart(2, '0')}`, days }
}
function eachDay(start, end) {
  const out = []
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1))
    out.push(d.toISOString().slice(0, 10))
  return out
}
const sunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0

module.exports = function makeStaffApi({ voucher, accountIdByName }) {
  function attendanceSummary(employee, month) {
    const db = get()
    const b = monthBounds(month)
    const from = employee.joining_date > b.start ? employee.joining_date : b.start
    const to = employee.leaving_date && employee.leaving_date < b.end ? employee.leaving_date : b.end
    if (from > to) return null
    const rows = db.prepare(`SELECT * FROM staff_attendance WHERE employee_id=? AND attendance_date BETWEEN ? AND ?`)
      .all(employee.id, from, to)
    const byDate = new Map(rows.map(r => [r.attendance_date, r]))
    const counts = { present_days: 0, paid_leave_days: 0, weekly_off_days: 0, absent_days: 0, half_days: 0, missing_days: 0 }
    const dates = eachDay(from, to)
    for (const date of dates) {
      const status = byDate.get(date)?.status || (sunday(date) ? 'WEEKLY_OFF' : '')
      if (status === 'PRESENT') counts.present_days++
      else if (status === 'PAID_LEAVE') counts.paid_leave_days++
      else if (status === 'WEEKLY_OFF') counts.weekly_off_days++
      else if (status === 'ABSENT') counts.absent_days++
      else if (status === 'HALF_DAY') counts.half_days++
      else counts.missing_days++
    }
    const daily = num(employee.monthly_salary) / b.days
    const unpaid = counts.absent_days + counts.half_days * 0.5 + counts.missing_days
    return { ...counts, eligible_days: dates.length, earned_salary: calc.r2(Math.max(0, daily * (dates.length - unpaid))) }
  }

  const api = {
    list: ({ active } = {}) => {
      if (active === undefined || active === 'ALL')
        return get().prepare(`SELECT * FROM staff_employee ORDER BY active DESC,name`).all()
      return get().prepare(`SELECT * FROM staff_employee WHERE active=? ORDER BY name`).all(Number(active))
    },

    save: (p) => {
      const db = get()
      if (!String(p.name || '').trim()) throw new Error('Staff name is required')
      if (!iso(p.joining_date)) throw new Error('Enter a valid joining date')
      if (p.leaving_date && (!iso(p.leaving_date) || p.leaving_date < p.joining_date)) throw new Error('Leaving date cannot be before joining date')
      if (num(p.monthly_salary) < 0) throw new Error('Monthly salary cannot be negative')
      const tx = db.transaction(() => {
        const before = p.id ? db.prepare(`SELECT * FROM staff_employee WHERE id=?`).get(p.id) : null
        if (p.id && !before) throw new Error('Staff member not found')
        const row = {
          id: p.id || null, staff_code: before?.staff_code || nextDocNo('STAFF', 'STF'),
          name: String(p.name).trim(), mobile: p.mobile || '', designation: p.designation || '',
          joining_date: p.joining_date, leaving_date: p.leaving_date || null,
          monthly_salary: calc.r2(p.monthly_salary), payment_type: p.payment_type || 'Cash',
          bank_name: p.bank_name || '', account_ref: p.account_ref || '', emergency_contact: p.emergency_contact || '',
          address: p.address || '', notes: p.notes || '', active: p.active === false || p.active === 0 ? 0 : 1,
          created_by: p.actor || '',
        }
        let id = row.id
        if (id) db.prepare(`UPDATE staff_employee SET name=@name,mobile=@mobile,designation=@designation,
          joining_date=@joining_date,leaving_date=@leaving_date,monthly_salary=@monthly_salary,
          payment_type=@payment_type,bank_name=@bank_name,account_ref=@account_ref,
          emergency_contact=@emergency_contact,address=@address,notes=@notes,active=@active,
          updated_at=datetime('now','localtime') WHERE id=@id`).run(row)
        else id = db.prepare(`INSERT INTO staff_employee
          (staff_code,name,mobile,designation,joining_date,leaving_date,monthly_salary,payment_type,
           bank_name,account_ref,emergency_contact,address,notes,active,created_by)
          VALUES (@staff_code,@name,@mobile,@designation,@joining_date,@leaving_date,@monthly_salary,
           @payment_type,@bank_name,@account_ref,@emergency_contact,@address,@notes,@active,@created_by)`).run(row).lastInsertRowid
        audit.record(db, { actor: p.actor, operation: before ? 'UPDATE' : 'CREATE', entity: 'STAFF', entity_id: id,
          business_date: today(), before, after: { staff_code: row.staff_code, name: row.name, designation: row.designation, monthly_salary: row.monthly_salary, active: row.active } })
        return { id, staff_code: row.staff_code }
      })
      return tx()
    },

    attendanceDay: ({ date = today() } = {}) => {
      if (!iso(date)) throw new Error('Enter a valid attendance date')
      return get().prepare(`SELECT e.*,a.status attendance_status,a.check_in,a.check_out,a.note attendance_note
        FROM staff_employee e LEFT JOIN staff_attendance a ON a.employee_id=e.id AND a.attendance_date=@date
        WHERE e.joining_date<=@date AND (e.leaving_date IS NULL OR e.leaving_date>=@date)
        ORDER BY e.active DESC,e.name`).all({ date }).map(r => ({ ...r, attendance_status: r.attendance_status || (sunday(date) ? 'WEEKLY_OFF' : '') }))
    },

    markAttendance: (p) => {
      const db = get(); const date = p.date || today()
      if (!iso(date)) throw new Error('Enter a valid attendance date')
      if (!['PRESENT','ABSENT','HALF_DAY','PAID_LEAVE','WEEKLY_OFF'].includes(p.status)) throw new Error('Choose a valid attendance status')
      const employee = db.prepare(`SELECT * FROM staff_employee WHERE id=?`).get(p.employee_id)
      if (!employee) throw new Error('Staff member not found')
      if (date < employee.joining_date || (employee.leaving_date && date > employee.leaving_date)) throw new Error('Date is outside this staff member’s employment period')
      if (db.prepare(`SELECT 1 FROM staff_payroll WHERE employee_id=? AND payroll_month=? AND status='PAID'`).get(employee.id, date.slice(0, 7)))
        throw new Error('Payroll for this month is already paid; attendance is locked')
      doclock.assertOpen(date)
      const before = db.prepare(`SELECT * FROM staff_attendance WHERE employee_id=? AND attendance_date=?`).get(employee.id, date)
      db.prepare(`INSERT INTO staff_attendance (employee_id,attendance_date,status,check_in,check_out,note,marked_by)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(employee_id,attendance_date) DO UPDATE SET
        status=excluded.status,check_in=excluded.check_in,check_out=excluded.check_out,note=excluded.note,
        marked_by=excluded.marked_by,updated_at=datetime('now','localtime')`).run(employee.id, date, p.status, p.check_in || '', p.check_out || '', p.note || '', p.actor || '')
      audit.record(db, { actor: p.actor, operation: before ? 'UPDATE_ATTENDANCE' : 'MARK_ATTENDANCE', entity: 'STAFF', entity_id: employee.id,
        business_date: date, before, after: { date, status: p.status, check_in: p.check_in || '', check_out: p.check_out || '' } })
      return true
    },

    payrollPreview: ({ month } = {}) => {
      const db = get(); const b = monthBounds(month)
      const employees = db.prepare(`SELECT * FROM staff_employee WHERE joining_date<=@end AND (leaving_date IS NULL OR leaving_date>=@start) ORDER BY name`).all(b)
      return employees.map(e => {
        const summary = attendanceSummary(e, month)
        const saved = db.prepare(`SELECT * FROM staff_payroll WHERE employee_id=? AND payroll_month=?`).get(e.id, month)
        if (saved?.status === 'PAID') return { ...e, ...saved, id: e.id, employee_id: e.id, payroll_id: saved.id, payroll_status: 'PAID' }
        const overtime = num(saved?.overtime_amount), bonus = num(saved?.bonus_amount), deduction = num(saved?.deduction_amount)
        return { ...e, ...summary, payroll_id: saved?.id || null, payroll_status: saved?.status || 'NOT_SAVED',
          overtime_amount: overtime, bonus_amount: bonus, deduction_amount: deduction,
          net_salary: calc.r2(num(summary?.earned_salary) + overtime + bonus - deduction), note: saved?.note || '' }
      })
    },

    savePayroll: (p) => {
      const db = get(); monthBounds(p.month)
      const existing = db.prepare(`SELECT * FROM staff_payroll WHERE employee_id=? AND payroll_month=?`).get(p.employee_id, p.month)
      if (existing?.status === 'PAID') throw new Error('Paid payroll cannot be changed')
      const employee = db.prepare(`SELECT * FROM staff_employee WHERE id=?`).get(p.employee_id)
      if (!employee) throw new Error('Staff member not found')
      const s = attendanceSummary(employee, p.month)
      if (!s) throw new Error('Staff member was not employed in this month')
      const overtime = Math.max(0, calc.r2(p.overtime_amount)), bonus = Math.max(0, calc.r2(p.bonus_amount)), deduction = Math.max(0, calc.r2(p.deduction_amount))
      const net = calc.r2(s.earned_salary + overtime + bonus - deduction)
      if (net < 0) throw new Error('Deductions cannot exceed salary and additions')
      db.prepare(`INSERT INTO staff_payroll
        (employee_id,payroll_month,staff_code,employee_name,monthly_salary,eligible_days,present_days,
         paid_leave_days,weekly_off_days,absent_days,half_days,missing_days,earned_salary,overtime_amount,
         bonus_amount,deduction_amount,net_salary,payment_type,bank_name,ref_no,note,status,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'DRAFT',?)
        ON CONFLICT(employee_id,payroll_month) DO UPDATE SET monthly_salary=excluded.monthly_salary,
         eligible_days=excluded.eligible_days,present_days=excluded.present_days,paid_leave_days=excluded.paid_leave_days,
         weekly_off_days=excluded.weekly_off_days,absent_days=excluded.absent_days,half_days=excluded.half_days,
         missing_days=excluded.missing_days,earned_salary=excluded.earned_salary,overtime_amount=excluded.overtime_amount,
         bonus_amount=excluded.bonus_amount,deduction_amount=excluded.deduction_amount,net_salary=excluded.net_salary,
         payment_type=excluded.payment_type,bank_name=excluded.bank_name,ref_no=excluded.ref_no,note=excluded.note,
         updated_at=datetime('now','localtime')`).run(employee.id, p.month, employee.staff_code, employee.name,
          employee.monthly_salary, s.eligible_days, s.present_days, s.paid_leave_days, s.weekly_off_days,
          s.absent_days, s.half_days, s.missing_days, s.earned_salary, overtime, bonus, deduction, net,
          p.payment_type || employee.payment_type || 'Cash', p.bank_name || employee.bank_name || '',
          p.ref_no || '', p.note || '', p.actor || '')
      const row = db.prepare(`SELECT * FROM staff_payroll WHERE employee_id=? AND payroll_month=?`).get(employee.id, p.month)
      audit.record(db, { actor: p.actor, operation: 'SAVE_PAYROLL', entity: 'STAFF_PAYROLL', entity_id: row.id, business_date: `${p.month}-01`, after: row })
      return row
    },

    payPayroll: (p) => {
      const db = get(); const payDate = p.paid_date || today()
      if (!iso(payDate)) throw new Error('Enter a valid payment date')
      doclock.assertOpen(payDate)
      const tx = db.transaction(() => {
        let row = db.prepare(`SELECT * FROM staff_payroll WHERE id=?`).get(p.id)
        if (!row) throw new Error('Payroll draft not found')
        if (row.status === 'PAID') throw new Error('Salary is already paid')
        const employee = db.prepare(`SELECT * FROM staff_employee WHERE id=?`).get(row.employee_id)
        const current = attendanceSummary(employee, row.payroll_month)
        if (current.missing_days) throw new Error(`${current.missing_days} attendance day(s) are still unmarked`)
        // Refresh the attendance-derived part at payment time while preserving
        // the reviewed bonus, overtime and deduction values.
        const net = calc.r2(current.earned_salary + num(row.overtime_amount) + num(row.bonus_amount) - num(row.deduction_amount))
        if (!(net > 0)) throw new Error('Net salary must be greater than zero')
        const paid = voucher.save({ kind: 'PAYMENT', voucher_date: payDate,
          account_id: accountIdByName(db, 'Staff Salary'), amount: net,
          payment_type: p.payment_type || row.payment_type || employee.payment_type || 'Cash',
          bank_name: p.bank_name || row.bank_name || employee.bank_name || '', ref_no: p.ref_no || row.ref_no || '',
          narration: `Salary ${row.payroll_month} · ${employee.name} (${employee.staff_code})` })
        db.prepare(`UPDATE staff_payroll SET eligible_days=?,present_days=?,paid_leave_days=?,weekly_off_days=?,
          absent_days=?,half_days=?,missing_days=0,earned_salary=?,net_salary=?,payment_type=?,bank_name=?,ref_no=?,
          status='PAID',paid_date=?,voucher_id=?,updated_at=datetime('now','localtime') WHERE id=?`).run(
          current.eligible_days, current.present_days, current.paid_leave_days, current.weekly_off_days,
          current.absent_days, current.half_days, current.earned_salary, net,
          p.payment_type || row.payment_type || employee.payment_type || 'Cash', p.bank_name || row.bank_name || '',
          p.ref_no || row.ref_no || '', payDate, paid.id, row.id)
        row = db.prepare(`SELECT * FROM staff_payroll WHERE id=?`).get(row.id)
        audit.record(db, { actor: p.actor, operation: 'PAY', entity: 'STAFF_PAYROLL', entity_id: row.id, business_date: payDate,
          after: { employee_id: employee.id, payroll_month: row.payroll_month, net_salary: net, voucher_id: paid.id } })
        return row
      })
      return tx()
    },
  }
  return api
}
