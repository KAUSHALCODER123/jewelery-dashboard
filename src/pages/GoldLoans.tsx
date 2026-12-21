import { PhotoStrip } from '../lib/photo'
import React, { useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import { Autocomplete, Empty, Field, Input, Loading, Modal, Segmented, Select, useAction, useAsync, useDebounced } from '../lib/ui'
import { dmy, money, todayISO } from '../lib/format'
import { ScaleButton, scaleWeightProps } from '../lib/scale'
import { Rows } from '../lib/rows'

const n = (v: any) => Number(v) || 0
const gm = (v: any) => `${n(v).toFixed(3)} g`
const addMonths = (date: string, months: number) => {
  const d = new Date(`${date}T12:00:00`); d.setMonth(d.getMonth() + months)
  return d.toISOString().slice(0, 10)
}
const blank = () => ({
  party_id: 0, party_name: '', mobile: '', address: '', loan_date: todayISO(), maturity_date: addMonths(todayISO(), 12),
  kyc_type: 'Aadhaar', kyc_ref: '', packet_no: '', locker_location: '', article_description: '', appraiser: '',
  gross_wt: 0, stone_wt: 0, net_wt: 0, purity: 91.6, market_rate: 0, principal: 0,
  annual_rate: 18, term_months: 12, payment_type: 'Cash', bank_name: '', ref_no: '', notes: '',
})

export default function GoldLoans() {
  const [filter, setFilter] = useState('ALL')
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 200)
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const list = useAsync(() => window.api.goldLoans.list({ search: q, status: filter, as_of: todayISO() }), [q, filter])
  const rows = list.data || []
  const stats = useMemo(() => ({
    active: rows.filter((r: any) => r.display_status !== 'CLOSED').length,
    principal: rows.reduce((s: number, r: any) => s + n(r.principal_due), 0),
    gold: rows.filter((r: any) => r.display_status !== 'CLOSED').reduce((s: number, r: any) => s + n(r.net_wt), 0),
    overdue: rows.filter((r: any) => r.display_status === 'OVERDUE').length,
  }), [rows])
  if (openId) return <LoanDetail id={openId} onBack={() => { setOpenId(null); list.reload() }} />
  return <div>
    <div className="toolbar">
      <Segmented value={filter} onChange={setFilter} options={[
        { value: 'ALL', label: 'All' }, { value: 'ACTIVE', label: 'Active' },
        { value: 'OVERDUE', label: 'Overdue' }, { value: 'CLOSED', label: 'Closed' },
      ]} />
      <div className="search-box"><Icon.search /><Input placeholder="Loan, customer, phone or packet…" value={search} onChange={e => setSearch(e.target.value)} /></div>
      <span className="spacer" /><button className="btn btn-primary" onClick={() => setCreating(true)}><Icon.plus /> New Gold Loan</button>
    </div>
    <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(4,minmax(0,1fr))' }}>
      <div className="stat"><div className="stat-label">Open Loans</div><div className="stat-value num">{stats.active}</div><div className="stat-meta">In this view</div></div>
      <div className="stat"><div className="stat-label">Principal Outstanding</div><div className="stat-value num">₹{money(stats.principal)}</div><div className="stat-meta">Interest shown per account</div></div>
      <div className="stat"><div className="stat-label">Gold in Custody</div><div className="stat-value num gold">{gm(stats.gold)}</div><div className="stat-meta">Customer property, not stock</div></div>
      <div className="stat"><div className="stat-label">Overdue</div><div className="stat-value num" style={{ color: stats.overdue ? 'var(--danger)' : undefined }}>{stats.overdue}</div><div className="stat-meta">Past maturity today</div></div>
    </div>
    <div className="card"><div className="card-head"><div><div className="card-title">Gold loan register</div><div className="small muted">Disbursements and repayments also appear in the cash and account books.</div></div></div>
      <div className="card-body flush">{list.loading ? <Loading /> : !rows.length ? <Empty icon={Icon.balance} title="No gold loans found" action={<button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>Create first loan</button>}>Pledged gold stays separate from saleable stock and is released only after full settlement.</Empty> :
        <div className="table-wrap"><table className="data"><thead><tr><th>Loan</th><th>Customer</th><th>Custody</th><th>Pledged gold</th><th className="r">Assessed</th><th className="r">Principal due</th><th className="r">Interest due</th><th>Maturity</th><th>Status</th><th></th></tr></thead>
          <tbody><Rows of={rows}>{(r: any) => <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}><td className="mono strong">{r.loan_no}</td><td><div className="strong">{r.party_name}</div><div className="small muted">{r.mobile || 'No phone'}</div></td><td><div className="strong">{r.packet_no}</div><div className="small muted">{r.locker_location || 'Location not set'}</div></td><td><span className="gold strong">{gm(r.net_wt)}</span><div className="small muted">{n(r.purity).toFixed(1)}% purity</div></td><td className="r num">₹{money(r.assessed_value)}</td><td className="r num strong">₹{money(r.principal_due)}</td><td className="r num">₹{money(r.interest_due)}</td><td>{dmy(r.maturity_date)}</td><td><Status value={r.display_status} /></td><td className="r"><Icon.chevronRight /></td></tr>}</Rows></tbody></table></div>}
      </div>
    </div>
    {creating && <CreateLoan onClose={() => setCreating(false)} onSaved={() => { setCreating(false); list.reload() }} />}
  </div>
}

function Status({ value }: { value: string }) {
  return <span className={`badge ${value === 'OVERDUE' ? 'badge-danger' : value === 'CLOSED' ? 'badge-mute' : 'badge-ok'}`}>{value[0] + value.slice(1).toLowerCase()}</span>
}

function CreateLoan({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const run = useAction(); const [f, setF] = useState(blank)
  const set = (k: keyof ReturnType<typeof blank>, v: any) => setF(x => ({ ...x, [k]: v }))
  const assessed = n(f.net_wt) * n(f.purity) / 100 * n(f.market_rate)
  const ltv = assessed ? n(f.principal) * 100 / assessed : 0
  const save = async () => { const res = await run(() => window.api.goldLoans.create(f), 'Gold loan created and disbursed'); if (res) onSaved() }
  return <Modal wide title="Create Gold Loan" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={!f.party_id || !f.packet_no || !f.article_description || !f.kyc_ref || !f.principal}><Icon.save /> Create & disburse</button></>}>
    <div className="section-title">Borrower & KYC</div>
    <div className="form-grid cols-3">
      <Field label="Customer" required><Autocomplete<any> value={f.party_name} onText={v => setF(x => ({ ...x, party_name: v, party_id: 0 }))} onPick={p => setF(x => ({ ...x, party_id: p.id, party_name: p.name, mobile: p.mobile || p.whatsapp || '', address: p.address || '' }))} fetch={q => window.api.party.list({ type: 'CUSTOMER', search: q })} render={p => <><b>{p.name}</b><span className="muted"> · {p.mobile || p.area || 'Customer'}</span></>} placeholder="Search customer…" /></Field>
      <Field label="Mobile"><Input value={f.mobile} onChange={e => set('mobile', e.target.value)} /></Field>
      <Field label="KYC type" required><Select value={f.kyc_type} onChange={v => set('kyc_type', v)} options={['Aadhaar','PAN','Driving Licence','Voter ID','Passport'].map(value => ({ value, label: value }))} /></Field>
      <Field label="KYC reference" required hint="Store a masked/reference value, not a full Aadhaar number."><Input value={f.kyc_ref} onChange={e => set('kyc_ref', e.target.value)} placeholder="Last 4 digits / document ref" /></Field>
      <Field label="Loan date" required><Input type="date" value={f.loan_date} onChange={e => setF(x => ({ ...x, loan_date: e.target.value, maturity_date: addMonths(e.target.value, x.term_months) }))} /></Field>
      <Field label="Maturity date" required><Input type="date" value={f.maturity_date} onChange={e => set('maturity_date', e.target.value)} /></Field>
    </div>
    <div className="section-title" style={{ marginTop: 18 }}>Pledge & custody</div>
    <div className="form-grid cols-3">
      <Field label="Packet / seal no." required><Input value={f.packet_no} onChange={e => set('packet_no', e.target.value)} /></Field>
      <Field label="Locker location"><Input value={f.locker_location} onChange={e => set('locker_location', e.target.value)} placeholder="Locker / tray" /></Field>
      <Field label="Appraiser"><Input value={f.appraiser} onChange={e => set('appraiser', e.target.value)} /></Field>
      <Field label="Articles" required className="span-3"><Input value={f.article_description} onChange={e => set('article_description', e.target.value)} placeholder="2 bangles, 1 chain; identifying marks…" /></Field>
      <Field label="Gross weight (g)" required>
        <div className="row" style={{ gap: 6 }}>
          <Input className="right" type="number" min="0" step="0.001" value={f.gross_wt || ''}
            style={{ flex: 1 }}
            {...scaleWeightProps((gross) => setF(x => ({ ...x, gross_wt: gross, net_wt: Math.max(0, gross - n(x.stone_wt)) })))}
            onChange={e => { const gross = n(e.target.value); setF(x => ({ ...x, gross_wt: gross, net_wt: Math.max(0, gross - n(x.stone_wt)) })) }} />
          <ScaleButton onWeight={(gross) => setF(x => ({ ...x, gross_wt: gross, net_wt: Math.max(0, gross - n(x.stone_wt)) }))} />
        </div>
      </Field>
      <Field label="Stone/non-gold (g)"><Input className="right" type="number" min="0" step="0.001" value={f.stone_wt || ''} onChange={e => { const stone = n(e.target.value); setF(x => ({ ...x, stone_wt: stone, net_wt: Math.max(0, n(x.gross_wt) - stone) })) }} /></Field>
      <Field label="Net gold (g)" required><Input className="right" type="number" min="0" step="0.001" value={f.net_wt || ''} onChange={e => set('net_wt', n(e.target.value))} /></Field>
      <Field label="Purity %" required><Input className="right" type="number" min="0" max="100" step="0.1" value={f.purity || ''} onChange={e => set('purity', n(e.target.value))} /></Field>
      <Field label="24K market rate / g" required><Input className="right" type="number" min="0" value={f.market_rate || ''} onChange={e => set('market_rate', n(e.target.value))} /></Field>
      <Field label="Assessed gold value"><Input className="right" readOnly value={`₹${money(assessed)}`} /></Field>
    </div>
    <div className="section-title" style={{ marginTop: 18 }}>Loan terms & disbursement</div>
    <div className="form-grid cols-3">
      <Field label="Loan amount" required><Input className="right" type="number" min="0" value={f.principal || ''} onChange={e => set('principal', n(e.target.value))} /></Field>
      <Field label="LTV"><Input className="right" readOnly value={`${ltv.toFixed(1)}%`} /></Field>
      <Field label="Interest % p.a." required><Input className="right" type="number" min="0" step="0.01" value={f.annual_rate} onChange={e => set('annual_rate', n(e.target.value))} /></Field>
      <Field label="Term (months)"><Input className="right" type="number" min="1" value={f.term_months} onChange={e => { const m = Math.max(1, Math.trunc(n(e.target.value))); setF(x => ({ ...x, term_months: m, maturity_date: addMonths(x.loan_date, m) })) }} /></Field>
      <Field label="Pay through"><Select value={f.payment_type} onChange={v => set('payment_type', v)} options={['Cash','UPI','Bank','Cheque'].map(value => ({ value, label: value }))} /></Field>
      <Field label="Bank / reference"><Input value={f.ref_no} onChange={e => set('ref_no', e.target.value)} /></Field>
    </div>
    {ltv > 75 && <div className="notice notice-warn" style={{ marginTop: 14 }}><Icon.alert /> High LTV: only ₹{money(assessed - n(f.principal))} valuation buffer remains. Confirm the appraisal and shop policy.</div>}
  </Modal>
}

function LoanDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const loan = useAsync(() => window.api.goldLoans.read({ id, as_of: todayISO() }), [id])
  const [paying, setPaying] = useState(false); const [closing, setClosing] = useState(false)
  if (loan.loading || !loan.data) return <Loading />
  const r: any = loan.data
  return <div>
    <div className="toolbar"><button className="btn" onClick={onBack}><Icon.back /> Back to register</button><span className="spacer" />{r.status === 'ACTIVE' && <><button className="btn" disabled={r.total_due > .01} onClick={() => setClosing(true)}>Release pledged gold</button><button className="btn btn-primary" onClick={() => setPaying(true)}><Icon.receipt /> Receive repayment</button></>}</div>
    <div className="gold-loan-hero"><div><div className="row"><span className="mono strong" style={{ fontSize: 18 }}>{r.loan_no}</span><Status value={r.display_status} /></div><div className="muted">Opened {dmy(r.loan_date)} · matures {dmy(r.maturity_date)}</div></div><div className="gold-loan-due"><span>Total due today</span><strong className="num">₹{money(r.total_due)}</strong><small>₹{money(r.principal_due)} principal + ₹{money(r.interest_due)} interest</small></div></div>
    <div className="gold-loan-columns">
      <div className="card"><div className="card-head"><div className="card-title">Borrower & terms</div></div><div className="card-body detail-list"><Pair k="Customer" v={r.party_name} /><Pair k="Mobile" v={r.mobile || '—'} /><Pair k="KYC" v={`${r.kyc_type} · ${r.kyc_ref}`} /><Pair k="Original principal" v={`₹${money(r.principal)}`} /><Pair k="Interest" v={`${n(r.annual_rate).toFixed(2)}% p.a. · daily simple interest`} /><Pair k="Disbursed through" v={`${r.payment_type}${r.ref_no ? ` · ${r.ref_no}` : ''}`} /></div></div>
      <div className="card"><div className="card-head"><div className="card-title">Pledged articles in custody</div></div><div className="card-body detail-list"><Pair k="Packet / seal" v={r.packet_no} /><Pair k="Locker" v={r.locker_location || 'Not recorded'} /><Pair k="Articles" v={r.article_description} /><Pair k="Weights" v={`${gm(r.gross_wt)} gross · ${gm(r.net_wt)} net`} /><Pair k="Purity" v={`${n(r.purity).toFixed(1)}%`} /><Pair k="Assessed value / LTV" v={`₹${money(r.assessed_value)} · ${n(r.ltv_pct).toFixed(1)}%`} /></div></div>
    </div>
    <PhotoStrip ownerType="loan" ownerId={id} />
    <div className="card" style={{ marginTop: 16 }}><div className="card-head"><div className="card-title">Repayment history</div></div><div className="card-body flush">{!r.payments.length ? <Empty icon={Icon.receipt} title="No repayments yet">Interest is calculated through today when the first payment is received.</Empty> : <div className="table-wrap"><table className="data"><thead><tr><th>Receipt</th><th>Date</th><th className="r">Amount</th><th className="r">To interest</th><th className="r">To principal</th><th className="r">Principal left</th><th>Mode</th></tr></thead><tbody><Rows of={r.payments}>{(p: any) => <tr key={p.id}><td className="mono strong">{p.payment_no}</td><td>{dmy(p.payment_date)}</td><td className="r num strong">₹{money(p.amount)}</td><td className="r num">₹{money(p.interest_amount)}</td><td className="r num">₹{money(p.principal_amount)}</td><td className="r num">₹{money(p.principal_after)}</td><td>{p.payment_type}</td></tr>}</Rows></tbody></table></div>}</div></div>
    {paying && <Repayment loan={r} onClose={() => setPaying(false)} onSaved={() => { setPaying(false); loan.reload() }} />}
    {closing && <Release loan={r} onClose={() => setClosing(false)} onSaved={() => { setClosing(false); loan.reload() }} />}
  </div>
}

function Pair({ k, v }: { k: string; v: React.ReactNode }) { return <div><span>{k}</span><strong>{v}</strong></div> }

function Repayment({ loan, onClose, onSaved }: { loan: any; onClose: () => void; onSaved: () => void }) {
  const run = useAction(); const [date, setDate] = useState(todayISO()); const [amount, setAmount] = useState(loan.total_due)
  const [mode, setMode] = useState('Cash'); const [ref, setRef] = useState('')
  const quote = useAsync(() => window.api.goldLoans.quote({ id: loan.id, as_of: date }), [loan.id, date])
  const save = async () => { const res = await run(() => window.api.goldLoans.receive({ id: loan.id, payment_date: date, amount, payment_type: mode, ref_no: ref }), 'Repayment recorded'); if (res) onSaved() }
  return <Modal title={`Receive repayment · ${loan.loan_no}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!amount || amount > n(quote.data?.total_due) + .01} onClick={save}><Icon.save /> Receive ₹{money(amount)}</button></>}>
    <div className="form-grid cols-2"><Field label="Payment date" required><Input type="date" value={date} min={loan.last_interest_date} onChange={e => setDate(e.target.value)} /></Field><Field label="Amount" required><Input autoFocus className="right" type="number" min="0.01" max={quote.data?.total_due} value={amount || ''} onChange={e => setAmount(n(e.target.value))} /></Field><Field label="Received through"><Select value={mode} onChange={setMode} options={['Cash','UPI','Bank','Cheque'].map(value => ({ value, label: value }))} /></Field><Field label="Reference"><Input value={ref} onChange={e => setRef(e.target.value)} /></Field></div>
    <div className="loan-allocation"><div><span>Interest due</span><strong>₹{money(quote.data?.interest_due)}</strong></div><div><span>Principal due</span><strong>₹{money(quote.data?.principal_due)}</strong></div><div><span>Total due</span><strong>₹{money(quote.data?.total_due)}</strong></div></div>
    <div className="small muted" style={{ marginTop: 10 }}>Payments clear accrued interest first, then reduce principal. Interest is calculated daily at the recorded annual rate.</div>
  </Modal>
}

function Release({ loan, onClose, onSaved }: { loan: any; onClose: () => void; onSaved: () => void }) {
  const run = useAction(); const [to, setTo] = useState(loan.party_name); const [note, setNote] = useState('')
  const save = async () => { const ok = await run(() => window.api.goldLoans.close({ id: loan.id, closed_date: todayISO(), released_to: to, release_note: note }), 'Loan closed and pledge released'); if (ok) onSaved() }
  return <Modal title="Release pledged gold" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!to} onClick={save}><Icon.check /> Confirm hand-over</button></>}><div className="notice notice-warn"><Icon.alert /> Match the packet seal, verify the receiver’s identity, and obtain a signature before hand-over.</div><div className="form-grid cols-1" style={{ marginTop: 14 }}><Field label="Released to" required><Input value={to} onChange={e => setTo(e.target.value)} /></Field><Field label="Release note / witness"><Input value={note} onChange={e => setNote(e.target.value)} placeholder="ID checked, signature taken, witness…" /></Field></div></Modal>
}
