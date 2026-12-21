import React, { useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import { Empty, Field, Input, Loading, Modal, Segmented, Select, useAction, useAsync } from '../lib/ui'
import { dmy, money, todayISO } from '../lib/format'
import { Rows } from '../lib/rows'

const currentMonth = () => todayISO().slice(0, 7)
const STATUS = [
  { value: 'PRESENT', label: 'Present', cls: 'badge-ok' },
  { value: 'ABSENT', label: 'Absent', cls: 'badge-danger' },
  { value: 'HALF_DAY', label: 'Half day', cls: 'badge-warn' },
  { value: 'PAID_LEAVE', label: 'Paid leave', cls: 'badge-info' },
  { value: 'WEEKLY_OFF', label: 'Weekly off', cls: 'badge-mute' },
]
const n = (v: any) => Number(v) || 0

export default function StaffPayroll() {
  const [tab, setTab] = useState<'attendance'|'payroll'|'staff'>('attendance')
  return <div>
    <div className="tabs">
      <button className="tab" aria-selected={tab === 'attendance'} onClick={() => setTab('attendance')}>Attendance</button>
      <button className="tab" aria-selected={tab === 'payroll'} onClick={() => setTab('payroll')}>Salary & Payroll</button>
      <button className="tab" aria-selected={tab === 'staff'} onClick={() => setTab('staff')}>Staff Master</button>
    </div>
    {tab === 'attendance' ? <Attendance /> : tab === 'payroll' ? <Payroll /> : <StaffMaster />}
  </div>
}

function Attendance() {
  const [date, setDate] = useState(todayISO())
  const list = useAsync(() => window.api.staff.attendanceDay({ date }), [date])
  const run = useAction(); const rows = list.data || []
  const counts = useMemo(() => Object.fromEntries(STATUS.map(s => [s.value, rows.filter((r: any) => r.attendance_status === s.value).length])), [rows])
  const mark = async (employee_id: number, status: string) => {
    const ok = await run(() => window.api.staff.markAttendance({ employee_id, date, status }), 'Attendance updated')
    if (ok) list.reload()
  }
  const markAll = async () => {
    for (const row of rows.filter((r: any) => !r.attendance_status))
      await window.api.staff.markAttendance({ employee_id: row.id, date, status: 'PRESENT' })
    list.reload()
  }
  return <div>
    <div className="toolbar"><Field label="Attendance date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field><span className="spacer" /><button className="btn btn-primary" onClick={() => run(markAll, 'Unmarked staff marked present')} disabled={!rows.some((r: any) => !r.attendance_status)}><Icon.check /> Mark remaining present</button></div>
    <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(5,minmax(0,1fr))' }}>{STATUS.map(s => <div className="stat" key={s.value}><div className="stat-label">{s.label}</div><div className="stat-value num">{counts[s.value] || 0}</div></div>)}</div>
    <div className="card"><div className="card-head"><div><div className="card-title">Daily attendance · {dmy(date)}</div><div className="small muted">Sundays default to weekly off. Paid payroll locks that month’s attendance.</div></div></div><div className="card-body flush">
      {list.loading ? <Loading /> : !rows.length ? <Empty icon={Icon.users} title="No staff employed on this date" /> : <div className="table-wrap"><table className="data"><thead><tr><th>Staff</th><th>Designation</th><th>Attendance</th><th className="r">Monthly salary</th></tr></thead><tbody><Rows of={rows}>{(r: any) => <tr key={r.id}><td><div className="strong">{r.name}</div><div className="mono small muted">{r.staff_code}</div></td><td>{r.designation || '—'}</td><td><div className="attendance-options">{STATUS.map(s => <button key={s.value} className={`badge ${s.cls}`} data-selected={r.attendance_status === s.value} onClick={() => mark(r.id, s.value)}>{s.label}</button>)}</div></td><td className="r num">₹{money(r.monthly_salary)}</td></tr>}</Rows></tbody></table></div>}
    </div></div>
  </div>
}

function Payroll() {
  const [month, setMonth] = useState(currentMonth())
  const preview = useAsync(() => window.api.staff.payrollPreview({ month }), [month])
  const [editing, setEditing] = useState<any>(null)
  const rows = preview.data || []
  const totals = useMemo(() => ({ net: rows.reduce((s: number, r: any) => s + n(r.net_salary), 0), paid: rows.filter((r: any) => r.payroll_status === 'PAID').reduce((s: number, r: any) => s + n(r.net_salary), 0), missing: rows.reduce((s: number, r: any) => s + n(r.missing_days), 0) }), [rows])
  return <div>
    <div className="toolbar"><Field label="Salary month"><Input type="month" value={month} onChange={e => setMonth(e.target.value)} /></Field><span className="spacer" /><span className="small muted">Salary uses calendar-day rate; paid leave and weekly off remain payable.</span></div>
    <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(4,minmax(0,1fr))' }}><div className="stat"><div className="stat-label">Staff</div><div className="stat-value num">{rows.length}</div></div><div className="stat"><div className="stat-label">Payroll Total</div><div className="stat-value num">₹{money(totals.net)}</div></div><div className="stat"><div className="stat-label">Paid</div><div className="stat-value num gold">₹{money(totals.paid)}</div></div><div className="stat"><div className="stat-label">Attendance Missing</div><div className="stat-value num" style={{ color: totals.missing ? 'var(--danger)' : 'var(--ok)' }}>{totals.missing}</div></div></div>
    <div className="card"><div className="card-head"><div><div className="card-title">Monthly payroll</div><div className="small muted">Open a row to review additions, deductions and payment.</div></div></div><div className="card-body flush">{preview.loading ? <Loading /> : !rows.length ? <Empty icon={Icon.users} title="No staff in this month" /> : <div className="table-wrap"><table className="data"><thead><tr><th>Staff</th><th className="r">Present</th><th className="r">Leave / Off</th><th className="r">Absent</th><th className="r">Half days</th><th className="r">Missing</th><th className="r">Earned</th><th className="r">Net salary</th><th>Status</th><th></th></tr></thead><tbody><Rows of={rows}>{(r: any) => <tr key={r.id} className="clickable" onClick={() => setEditing(r)}><td><div className="strong">{r.name || r.employee_name}</div><div className="small muted mono">{r.staff_code}</div></td><td className="r num">{r.present_days}</td><td className="r num">{n(r.paid_leave_days) + n(r.weekly_off_days)}</td><td className="r num">{r.absent_days}</td><td className="r num">{r.half_days}</td><td className="r num" style={{ color: r.missing_days ? 'var(--danger)' : undefined }}>{r.missing_days}</td><td className="r num">₹{money(r.earned_salary)}</td><td className="r num strong">₹{money(r.net_salary)}</td><td><span className={`badge ${r.payroll_status === 'PAID' ? 'badge-ok' : r.payroll_status === 'DRAFT' ? 'badge-gold' : 'badge-mute'}`}>{r.payroll_status === 'NOT_SAVED' ? 'Review' : r.payroll_status}</span></td><td className="r"><Icon.chevronRight /></td></tr>}</Rows></tbody></table></div>}</div></div>
    {editing && <PayrollModal row={editing} month={month} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); preview.reload() }} />}
  </div>
}

function PayrollModal({ row, month, onClose, onSaved }: { row: any; month: string; onClose: () => void; onSaved: () => void }) {
  const run = useAction(); const [overtime, setOvertime] = useState(n(row.overtime_amount)); const [bonus, setBonus] = useState(n(row.bonus_amount)); const [deduction, setDeduction] = useState(n(row.deduction_amount)); const [mode, setMode] = useState(row.payment_type || 'Cash'); const [ref, setRef] = useState(row.ref_no || ''); const [note, setNote] = useState(row.note || '')
  const net = n(row.earned_salary) + overtime + bonus - deduction
  const payload = () => ({ employee_id: row.employee_id || row.id, month, overtime_amount: overtime, bonus_amount: bonus, deduction_amount: deduction, payment_type: mode, ref_no: ref, note })
  const save = async () => { const res = await run(() => window.api.staff.savePayroll(payload()), 'Payroll draft saved'); if (res) onSaved() }
  const pay = async () => {
    const draft = await run(() => window.api.staff.savePayroll(payload()))
    if (!draft) return
    const paid = await run(() => window.api.staff.payPayroll({ id: draft.id, paid_date: todayISO(), payment_type: mode, ref_no: ref }), 'Salary paid and posted to accounts')
    if (paid) onSaved()
  }
  const paid = row.payroll_status === 'PAID'
  return <Modal title={`${row.name || row.employee_name} · ${month}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Close</button>{!paid && <button className="btn" onClick={save}><Icon.save /> Save draft</button>}{!paid && <button className="btn btn-primary" disabled={n(row.missing_days) > 0 || net <= 0} onClick={pay}><Icon.receipt /> Pay ₹{money(net)}</button>}</>}>
    <div className="loan-allocation"><div><span>Monthly salary</span><strong>₹{money(row.monthly_salary)}</strong></div><div><span>Earned salary</span><strong>₹{money(row.earned_salary)}</strong></div><div><span>Attendance missing</span><strong style={{ color: row.missing_days ? 'var(--danger)' : undefined }}>{row.missing_days} days</strong></div></div>
    <div className="form-grid cols-2" style={{ marginTop: 16 }}><Field label="Overtime"><Input disabled={paid} className="right" type="number" min="0" value={overtime || ''} onChange={e => setOvertime(n(e.target.value))} /></Field><Field label="Bonus / incentive"><Input disabled={paid} className="right" type="number" min="0" value={bonus || ''} onChange={e => setBonus(n(e.target.value))} /></Field><Field label="Deductions / advance recovery"><Input disabled={paid} className="right" type="number" min="0" value={deduction || ''} onChange={e => setDeduction(n(e.target.value))} /></Field><Field label="Payment mode"><Select disabled={paid} value={mode} onChange={setMode} options={['Cash','UPI','Bank','Cheque'].map(value => ({ value, label: value }))} /></Field><Field label="Reference"><Input disabled={paid} value={ref} onChange={e => setRef(e.target.value)} /></Field><Field label="Note"><Input disabled={paid} value={note} onChange={e => setNote(e.target.value)} /></Field></div>
    <div className="payroll-total"><span>Net salary</span><strong className="num">₹{money(net)}</strong></div>
    {row.missing_days > 0 && <div className="notice notice-warn" style={{ marginTop: 12 }}><Icon.alert /> Mark all attendance days before paying this salary.</div>}
  </Modal>
}

function StaffMaster() {
  const list = useAsync(() => window.api.staff.list({ active: 'ALL' }), [])
  const [editing, setEditing] = useState<any>(null)
  const rows = list.data || []
  return <div><div className="toolbar"><span className="small muted">Keep inactive staff for payroll history instead of deleting them.</span><span className="spacer" /><button className="btn btn-primary" onClick={() => setEditing({})}><Icon.plus /> Add Staff</button></div><div className="card"><div className="card-body flush">{list.loading ? <Loading /> : !rows.length ? <Empty icon={Icon.users} title="No staff added" /> : <div className="table-wrap"><table className="data"><thead><tr><th>Code</th><th>Name</th><th>Designation</th><th>Mobile</th><th>Joined</th><th className="r">Monthly salary</th><th>Status</th><th></th></tr></thead><tbody><Rows of={rows}>{(r: any) => <tr key={r.id} className="clickable" onClick={() => setEditing(r)}><td className="mono strong">{r.staff_code}</td><td className="strong">{r.name}</td><td>{r.designation || '—'}</td><td>{r.mobile || '—'}</td><td>{dmy(r.joining_date)}</td><td className="r num">₹{money(r.monthly_salary)}</td><td><span className={`badge ${r.active ? 'badge-ok' : 'badge-mute'}`}>{r.active ? 'Active' : 'Inactive'}</span></td><td className="r"><Icon.chevronRight /></td></tr>}</Rows></tbody></table></div>}</div></div>{editing && <StaffModal row={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload() }} />}</div>
}

function StaffModal({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: () => void }) {
  const run = useAction(); const [f, setF] = useState({ id: row.id, name: row.name || '', mobile: row.mobile || '', designation: row.designation || '', joining_date: row.joining_date || todayISO(), leaving_date: row.leaving_date || '', monthly_salary: n(row.monthly_salary), payment_type: row.payment_type || 'Cash', bank_name: row.bank_name || '', account_ref: row.account_ref || '', emergency_contact: row.emergency_contact || '', address: row.address || '', notes: row.notes || '', active: row.active === undefined ? true : !!row.active })
  const set = (k: string, v: any) => setF(x => ({ ...x, [k]: v }))
  const save = async () => { const res = await run(() => window.api.staff.save(f), row.id ? 'Staff record updated' : 'Staff member added'); if (res) onSaved() }
  return <Modal title={row.id ? `Edit ${row.staff_code}` : 'Add Staff'} onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!f.name || !f.joining_date} onClick={save}><Icon.save /> Save</button></>}><div className="form-grid cols-2"><Field label="Name" required><Input autoFocus value={f.name} onChange={e => set('name', e.target.value)} /></Field><Field label="Designation"><Input value={f.designation} onChange={e => set('designation', e.target.value)} placeholder="Salesperson, accountant…" /></Field><Field label="Mobile"><Input value={f.mobile} onChange={e => set('mobile', e.target.value)} /></Field><Field label="Emergency contact"><Input value={f.emergency_contact} onChange={e => set('emergency_contact', e.target.value)} /></Field><Field label="Joining date" required><Input type="date" value={f.joining_date} onChange={e => set('joining_date', e.target.value)} /></Field><Field label="Leaving date"><Input type="date" value={f.leaving_date} onChange={e => set('leaving_date', e.target.value)} /></Field><Field label="Monthly salary"><Input className="right" type="number" min="0" value={f.monthly_salary || ''} onChange={e => set('monthly_salary', n(e.target.value))} /></Field><Field label="Default payment"><Select value={f.payment_type} onChange={v => set('payment_type', v)} options={['Cash','UPI','Bank','Cheque'].map(value => ({ value, label: value }))} /></Field><Field label="Bank / UPI"><Input value={f.bank_name} onChange={e => set('bank_name', e.target.value)} /></Field><Field label="Account reference"><Input value={f.account_ref} onChange={e => set('account_ref', e.target.value)} /></Field><Field label="Address" className="span-2"><Input value={f.address} onChange={e => set('address', e.target.value)} /></Field><label className="check span-2"><input type="checkbox" checked={f.active} onChange={e => set('active', e.target.checked)} /> Active staff member</label></div></Modal>
}
