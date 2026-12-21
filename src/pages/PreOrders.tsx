import React, { useEffect, useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import {
  Autocomplete, Confirm, Empty, Field, Input, Loading, Modal, Segmented,
  useAction, useAsync, useDebounced, useToast,
} from '../lib/ui'
import { dmy, money, num, todayISO, wt } from '../lib/format'
import { shareBillOnWhatsApp } from '../lib/printing'
import { ShareHint, useBillShare } from '../lib/share'
import { preorderSlipHtml } from '../print/preorder'
import { Rows } from '../lib/rows'

/**
 * Pre-orders: the customer books a piece, pays an advance, takes a demo bill
 * and comes back after the agreed number of days to be billed. Meanwhile the
 * salesman sends WhatsApp follow-ups from here, one click per message.
 */

type Stage = 'reminder' | 'ready' | 'due' | 'rate'
const STAGES: { value: Stage; label: string }[] = [
  { value: 'reminder', label: 'Reminder' },
  { value: 'ready', label: 'Order ready' },
  { value: 'due', label: 'Pick-up due' },
  { value: 'rate', label: 'Gold rate update' },
]
const stageLabel = (s: string) => STAGES.find((x) => x.value === s)?.label || s

const STATUS: Record<string, { label: string; cls: string }> = {
  BOOKED: { label: 'Booked', cls: 'badge-info' },
  ISSUED: { label: 'Booked', cls: 'badge-info' },
  RECEIVED: { label: 'Ready', cls: 'badge-gold' },
  DELIVERED: { label: 'Billed', cls: 'badge-ok' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-mute' },
}
const isOpen = (s: string) => !['DELIVERED', 'CANCELLED'].includes(s)

function PickupCell({ r }: { r: any }) {
  if (!r.delivery_date) return <span className="muted">—</span>
  const left = r.days_left
  const tail = !isOpen(r.status) ? ''
    : left < 0 ? ` · ${-left}d overdue` : left === 0 ? ' · today' : ` · ${left}d left`
  return <span className={r.overdue ? 'danger strong' : left === 0 && isOpen(r.status) ? 'strong' : ''}>{dmy(r.delivery_date)}{tail}</span>
}

export default function PreOrders({ go }: { go: (n: string, p?: any) => void }) {
  const [view, setView] = useState<{ mode: 'list' } | { mode: 'form'; id: number | null } | { mode: 'detail'; id: number }>({ mode: 'list' })
  if (view.mode === 'form') {
    return <PreOrderForm id={view.id} onCancel={() => setView(view.id ? { mode: 'detail', id: view.id } : { mode: 'list' })}
      onSaved={(id) => setView({ mode: 'detail', id })} />
  }
  if (view.mode === 'detail') {
    return <PreOrderDetail id={view.id} go={go} onBack={() => setView({ mode: 'list' })}
      onEdit={() => setView({ mode: 'form', id: view.id })} />
  }
  return <PreOrderList onNew={() => setView({ mode: 'form', id: null })} onOpen={(id) => setView({ mode: 'detail', id })} />
}

/* ───────────────────────────── List ───────────────────────────── */

function PreOrderList({ onNew, onOpen }: { onNew: () => void; onOpen: (id: number) => void }) {
  const [status, setStatus] = useState('OPEN')
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 250)
  const list = useAsync(() => window.api.preorders.list({ status, search: q }), [status, q])
  const rows: any[] = list.data || []
  const [follow, setFollow] = useState<number | null>(null)

  const open = rows.filter((r) => isOpen(r.status))
  const advanceHeld = open.reduce((s, r) => s + num(r.advance_amount), 0)
  const due = open.filter((r) => r.days_left != null && r.days_left <= 0).length

  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Segmented value={status} onChange={setStatus} options={[
          { value: 'OPEN', label: 'Open' }, { value: 'DUE', label: 'Due' },
          { value: 'DELIVERED', label: 'Billed' }, { value: 'CANCELLED', label: 'Cancelled' }, { value: 'ALL', label: 'All' },
        ]} />
        <div className="search-box" style={{ maxWidth: 280 }}>
          <Icon.search />
          <input className="input" placeholder="Search customer, mobile, number…" value={search}
            onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="spacer" />
        <button className="btn btn-primary" onClick={onNew}><Icon.plus /> New Pre-order</button>
      </div>

      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
        <div className="stat"><div className="stat-label">Open pre-orders</div><div className="stat-value num">{open.length}</div></div>
        <div className="stat"><div className="stat-label">Advance held</div><div className="stat-value num">₹{money(advanceHeld)}</div></div>
        <div className="stat"><div className="stat-label">Due today / overdue</div>
          <div className="stat-value num" style={{ color: due ? 'var(--danger)' : undefined }}>{due}</div></div>
      </div>

      <div className="card">
        <div className="card-body flush">
          {list.loading ? <Loading /> : list.error ? (
            <Empty icon={Icon.alert} title="Could not load pre-orders"
              action={<button className="btn btn-sm" onClick={list.reload}>Try again</button>}>{list.error}</Empty>
          ) : !rows.length ? (
            <Empty icon={Icon.bookmark} title="No pre-orders here"
              action={<button className="btn btn-primary btn-sm" onClick={onNew}>Book a pre-order</button>}>
              Take an advance, give the customer a demo bill, and bill them when they come back.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>No</th><th>Customer</th><th>Items</th><th>Booked</th><th>Pick-up</th>
                    <th className="r">Advance</th><th>Status</th><th>Follow-ups</th><th></th></tr>
                </thead>
                <tbody>
                  <Rows of={rows}>{(r) => (
                    <tr key={r.id} className="clickable" onClick={() => onOpen(r.id)}>
                      <td className="mono strong">{r.order_no}</td>
                      <td><div className="strong">{r.party_name}</div><div className="small muted mono">{r.mobile}</div></td>
                      <td>{r.items || <span className="muted">—</span>}</td>
                      <td>{dmy(r.order_date)}<div className="small muted">{r.days_since}d ago</div></td>
                      <td><PickupCell r={r} /></td>
                      <td className="r num">₹{money(r.advance_amount)}</td>
                      <td><span className={`badge ${STATUS[r.status]?.cls || 'badge-mute'}`}>{STATUS[r.status]?.label || r.status}</span></td>
                      <td className="small">{r.followup_count
                        ? <>{r.followup_count} sent<div className="muted">{stageLabel(r.last_followup_stage)} · {dmy(r.last_followup_at.slice(0, 10))}</div></>
                        : <span className="muted">None yet</span>}</td>
                      <td className="r" style={{ whiteSpace: 'nowrap' }}>
                        {isOpen(r.status) && (
                          <button className="btn btn-sm" disabled={!r.mobile}
                            onClick={(e) => { e.stopPropagation(); setFollow(r.id) }}>
                            <Icon.whatsapp width={14} height={14} /> Follow up
                          </button>
                        )}
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {follow && <FollowUpModal id={follow} onClose={() => setFollow(null)} onSent={() => { setFollow(null); list.reload() }} />}
    </div>
  )
}

/* ───────────────────────────── Follow-up ───────────────────────────── */

function FollowUpModal({ id, initialStage, onClose, onSent }: {
  id: number; initialStage?: Stage; onClose: () => void; onSent: () => void
}) {
  const run = useAction()
  const { push } = useToast()
  const [stage, setStage] = useState<Stage | undefined>(initialStage)
  const [lang, setLang] = useState<'en' | 'hi'>('en')
  const [msg, setMsg] = useState<{ stage: Stage; text: string; phone: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    window.api.preorders.message({ id, stage, lang })
      .then((m: any) => { if (alive) { setMsg(m); if (!stage) setStage(m.stage) } })
      .catch((e: any) => push('error', e?.message || 'Could not build the message'))
    return () => { alive = false }
  }, [id, stage, lang])

  const send = async () => {
    if (!msg?.phone || !stage) return
    setBusy(true)
    const res = await window.api.send.whatsapp({ mobile: msg.phone, text: msg.text })
    if (!res?.ok) { push('error', res?.error || 'Could not open WhatsApp'); setBusy(false); return }
    const ok = await run(() => window.api.preorders.logFollowup({ id, stage, message: msg.text }),
      'WhatsApp opened with the message — press Send there')
    setBusy(false)
    if (ok !== undefined) onSent()
  }

  return (
    <Modal title="WhatsApp follow-up" onClose={onClose}
      footer={<>
        <span className="small muted">Opens the customer's WhatsApp chat with this message ready</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !msg?.phone || !msg?.text.trim()} onClick={send}>
          <Icon.whatsapp width={15} height={15} /> Send on WhatsApp
        </button>
      </>}>
      <div className="col" style={{ gap: 12 }}>
        <Segmented value={stage || ''} onChange={(v) => setStage(v as Stage)} options={STAGES} />
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div><div className="small muted">To</div><div className="mono strong">{msg?.phone ? `+${msg.phone}` : 'No valid mobile'}</div></div>
          <Segmented value={lang} onChange={(v) => setLang(v as 'en' | 'hi')}
            options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]} />
        </div>
        <Field label="Message (edit before sending if you like)">
          <textarea className="textarea" rows={6} value={msg?.text || ''}
            onChange={(e) => msg && setMsg({ ...msg, text: e.target.value })} />
        </Field>
      </div>
    </Modal>
  )
}

/* ───────────────────────────── Detail ───────────────────────────── */

function PreOrderDetail({ id, go, onBack, onEdit }: {
  id: number; go: (n: string, p?: any) => void; onBack: () => void; onEdit: () => void
}) {
  const run = useAction()
  const po = useAsync(() => window.api.preorders.read({ id }), [id])
  const [follow, setFollow] = useState<Stage | null>(null)
  const [ask, setAsk] = useState<null | { title: string; message: string; label: string; danger?: boolean; go: () => Promise<void> }>(null)
  const { share, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()
  const o = po.data

  if (po.loading && !o) return <Loading rows={6} />
  if (!o) return <Empty icon={Icon.alert} title="Pre-order not found" action={<button className="btn btn-sm" onClick={onBack}>Back</button>} />

  const slip = async () => preorderSlipHtml(await window.api.company.read(), o)
  const printSlip = async () => run(async () => window.api.print.html({ html: await slip() }))
  const shareSlip = () => share(async () => shareBillOnWhatsApp({
    html: await slip(), fileName: `preorder-${o.order_no}.pdf`, mobile: o.customer.mobile,
    text: `Namaste ${o.customer.name}, here is your pre-order slip ${o.order_no}. Advance received: Rs. ${money(o.advance_amount)}. Pick-up date: ${dmy(o.delivery_date)}. Thank you!`,
  }))

  const setStatus = (status: 'RECEIVED' | 'CANCELLED' | 'BOOKED', label: string) => setAsk({
    title: status === 'RECEIVED' ? 'Piece is ready?' : status === 'CANCELLED' ? 'Cancel this pre-order?' : 'Move back to booked?',
    message: status === 'CANCELLED'
      ? 'The advance stays on the customer\'s account as a credit; refund it from Receipts & Payments if needed.'
      : status === 'RECEIVED' ? 'Marks it ready, so the next follow-up suggested is "Order ready".' : '',
    label, danger: status === 'CANCELLED',
    go: async () => { if (await run(() => window.api.preorders.setStatus({ id, status }), 'Updated') !== undefined) po.reload() },
  })

  const bill = () => setAsk({
    title: 'Customer is here — make the bill?',
    message: `A sales bill is created with the ₹${money(o.advance_amount)} advance already counted as paid. Adjust weight and rate on the bill to today's actuals before printing.`,
    label: 'Make bill',
    go: async () => {
      const res: any = await run(() => window.api.preorders.toInvoice({ id }), 'Bill created')
      if (res) go('sales.new', { id: res.id })
    },
  })

  const t = o.today_rate && o.booking_rate ? o.today_rate - o.booking_rate : 0

  return (
    <div>
      <div className="toolbar">
        <button className="btn btn-ghost" onClick={onBack}><Icon.back /> Back</button>
        <span className="page-title">Pre-order {o.order_no}</span>
        <span className={`badge ${STATUS[o.status]?.cls}`}>{STATUS[o.status]?.label}</span>
        {o.overdue && <span className="badge badge-danger">Overdue {-o.days_left}d</span>}
        <span className="spacer" />
        <button className="btn" onClick={printSlip}><Icon.print /> Print demo bill</button>
        <button className="btn" disabled={sharing || !o.customer.mobile} onClick={shareSlip}><Icon.whatsapp width={14} height={14} /> Send demo bill</button>
        {o.status === 'BOOKED' && <button className="btn" onClick={onEdit}><Icon.edit /> Edit</button>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 360px', gap: 14, alignItems: 'start' }}>
        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="card-head"><span className="card-title">Customer &amp; booking</span></div>
            <div className="card-body">
              <div className="form-grid cols-3">
                <Field label="Customer"><div className="strong">{o.customer.name}</div></Field>
                <Field label="Mobile"><div className="mono">{o.customer.mobile}</div></Field>
                <Field label="Address"><div>{o.customer.address || <span className="muted">—</span>}</div></Field>
                <Field label="Booked on"><div>{dmy(o.order_date)} <span className="muted">({o.days_since}d ago)</span></div></Field>
                <Field label="Period"><div>{o.period_days} days</div></Field>
                <Field label="Pick-up date"><div><PickupCell r={o} /></div></Field>
              </div>
              {o.remark && <p className="small" style={{ marginTop: 8 }}><b>Note:</b> {o.remark}</p>}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><span className="card-title">Items pre-booked</span></div>
            <div className="card-body flush">
              <table className="data">
                <thead><tr><th>Item</th><th className="r">Est. Wt</th><th className="r">Rate ₹/g</th><th className="r">Est. Amount</th></tr></thead>
                <tbody><Rows of={o.items}>{(l: any) => (
                  <tr key={l.id}><td>{l.item_name}</td><td className="r num">{num(l.gross_wt) ? wt(l.gross_wt) : '—'}</td>
                    <td className="r num">{num(l.rate_per_gm) ? money(l.rate_per_gm) : '—'}</td>
                    <td className="r num">{num(l.amount) ? money(l.amount) : '—'}</td></tr>
                )}</Rows></tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">WhatsApp follow-ups</span>
              <span className="badge badge-mute">{o.followup_count} sent</span>
            </div>
            <div className="card-body">
              {isOpen(o.status) && (
                <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
                  {STAGES.map((s) => (
                    <button key={s.value} className={`btn btn-sm${o.suggested_stage === s.value ? ' btn-primary' : ''}`}
                      disabled={!o.customer.mobile} onClick={() => setFollow(s.value)}
                      title={o.suggested_stage === s.value ? 'Suggested next message' : undefined}>
                      <Icon.whatsapp width={14} height={14} /> {s.label}
                    </button>
                  ))}
                </div>
              )}
              {!o.followups.length ? <div className="small muted">No follow-ups sent yet.</div> : (
                <div className="col" style={{ gap: 8 }}>
                  {o.followups.map((f: any) => (
                    <div key={f.id} style={{ borderLeft: '3px solid var(--gold, #c9a227)', paddingLeft: 10 }}>
                      <div className="small"><b>{stageLabel(f.stage)}</b> <span className="muted">· {f.sent_at} {f.actor ? `· by ${f.actor}` : ''}</span></div>
                      <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{f.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="card-head"><span className="card-title">Money</span></div>
            <div className="card-body">
              <div className="totals">
                <div className="total-row"><span className="k">Estimated value</span><span className="v num">₹{money(o.total_amount)}</span></div>
                <div className="total-row credit"><span className="k">Advance paid</span><span className="v num">− {money(o.advance_amount)}</span></div>
                <div className="total-row grand debit"><span className="k">Balance (est.)</span><span className="v num">₹{money(o.balance_amount)}</span></div>
              </div>
              <div className="divider" />
              <div className="small">
                <div className="row" style={{ justifyContent: 'space-between' }}><span className="muted">Rate on booking</span><span className="num">₹{money(o.booking_rate)}/g</span></div>
                <div className="row" style={{ justifyContent: 'space-between' }}><span className="muted">Today's rate{o.rate_group ? ` (${o.rate_group})` : ''}</span>
                  <span className="num">{o.today_rate ? `₹${money(o.today_rate)}/g` : '—'}</span></div>
                {t !== 0 && <div className={t > 0 ? 'danger' : 'ok'} style={{ textAlign: 'right' }}>{t > 0 ? '▲' : '▼'} ₹{money(Math.abs(t))}/g since booking</div>}
              </div>
            </div>
          </div>

          {isOpen(o.status) && (
            <div className="card">
              <div className="card-head"><span className="card-title">Next step</span></div>
              <div className="card-body col" style={{ gap: 8 }}>
                <button className="btn btn-primary" onClick={bill}><Icon.invoice /> Customer is here — make bill</button>
                {o.status !== 'RECEIVED'
                  ? <button className="btn" onClick={() => setStatus('RECEIVED', 'Mark ready')}><Icon.check /> Mark piece ready</button>
                  : <button className="btn" onClick={() => setStatus('BOOKED', 'Move back')}>Not ready yet</button>}
                <button className="btn btn-danger" onClick={() => setStatus('CANCELLED', 'Cancel pre-order')}>Cancel pre-order</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {follow && <FollowUpModal id={id} initialStage={follow} onClose={() => setFollow(null)} onSent={() => { setFollow(null); po.reload() }} />}
      {ask && <Confirm title={ask.title} message={ask.message} confirmLabel={ask.label} danger={!!ask.danger}
        onCancel={() => setAsk(null)} onConfirm={() => { const g = ask.go; setAsk(null); g() }} />}
      <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />
    </div>
  )
}

/* ───────────────────────────── Form ───────────────────────────── */

const blankItem = () => ({ item_name: '', gross_wt: '' })
const PERIODS = [5, 10, 15, 30]

function PreOrderForm({ id, onCancel, onSaved }: { id: number | null; onCancel: () => void; onSaved: (id: number) => void }) {
  const run = useAction()
  const [busy, setBusy] = useState(false)
  const [cust, setCust] = useState<{ id: number | null; name: string; mobile: string; address: string }>({ id: null, name: '', mobile: '', address: '' })
  const [f, setF] = useState({ order_date: todayISO(), period_days: '10', advance_amount: '', booking_rate: '', rate_group_id: null as number | null, remark: '' })
  const [items, setItems] = useState<any[]>([blankItem()])
  const [rateLabel, setRateLabel] = useState('')

  useEffect(() => {
    let alive = true
    if (id) {
      window.api.preorders.read({ id }).then((o: any) => {
        if (!alive || !o) return
        setCust({ id: o.customer.id, name: o.customer.name, mobile: o.customer.mobile, address: o.customer.address })
        setF({ order_date: o.order_date, period_days: String(o.period_days || 10), advance_amount: String(o.advance_amount || ''),
          booking_rate: String(o.booking_rate || ''), rate_group_id: o.rate_group_id, remark: o.remark || '' })
        setItems([...o.items.map((l: any) => ({ item_name: l.item_name, gross_wt: String(l.gross_wt || '') })), blankItem()])
        setRateLabel(o.rate_group || '')
      })
    } else {
      window.api.metalRate.today().then((r: any) => {
        const g = r?.rates?.find((x: any) => x.group_name === '22K Gold')
        if (alive && g) {
          setRateLabel(g.group_name)
          setF((p) => ({ ...p, rate_group_id: g.item_group_id, booking_rate: g.latest_rate ? String(g.latest_rate) : '' }))
        }
      }).catch(() => {})
    }
    return () => { alive = false }
  }, [id])

  const pickup = useMemo(() => {
    const d = Number(f.period_days)
    if (!f.order_date || !(d > 0)) return ''
    const dt = new Date(`${f.order_date}T00:00:00`)
    dt.setDate(dt.getDate() + d)
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
  }, [f.order_date, f.period_days])

  const filled = items.filter((l) => l.item_name.trim())
  const estimate = filled.reduce((s, l) => s + num(l.gross_wt) * num(f.booking_rate), 0)
  // Same rule the main process applies: 10 digits from 6-9, or +country code.
  const compact = cust.mobile.trim().replace(/[\s()-]/g, '')
  const mobileOk = /^[6-9]\d{9}$/.test(compact) || /^\+[1-9]\d{9,14}$/.test(compact)

  const setItem = (i: number, patch: any) => setItems((rs) => {
    const next = rs.map((r, ix) => (ix === i ? { ...r, ...patch } : r))
    if (next[next.length - 1].item_name.trim()) next.push(blankItem())
    return next
  })

  const save = async () => {
    setBusy(true)
    const res: any = await run(() => window.api.preorders.save({
      id, customer: cust, ...f, period_days: Number(f.period_days), advance_amount: num(f.advance_amount),
      booking_rate: num(f.booking_rate), items: filled,
    }), id ? 'Pre-order updated' : 'Pre-order booked')
    setBusy(false)
    if (res) onSaved(res.id)
  }

  return (
    <div>
      <div className="toolbar">
        <button className="btn btn-ghost" onClick={onCancel}><Icon.back /> Back</button>
        <span className="page-title">{id ? 'Edit pre-order' : 'New pre-order'}</span>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><span className="card-title">Customer</span>
          <span className="hint" style={{ marginLeft: 'auto' }}>Mobile is required — follow-ups go to it on WhatsApp</span></div>
        <div className="card-body">
          <div className="form-grid cols-3">
            <Field label="Name" required hint={cust.id ? 'Saved customer' : 'Search a saved customer or type a new name'}>
              <Autocomplete value={cust.name} placeholder="Customer name or mobile…"
                onText={(name) => setCust({ ...cust, name, id: null })}
                onPick={(p: any) => setCust({ id: p.id, name: p.name, mobile: p.mobile || p.whatsapp || '', address: p.address || '' })}
                fetch={(q) => window.api.party.list({ type: 'CUSTOMER', search: q }).then((r: any[]) => r.slice(0, 20))}
                render={(p: any) => <span><b>{p.name}</b>{p.mobile ? <span className="muted"> · {p.mobile}</span> : null}</span>} />
            </Field>
            <Field label="Mobile" required error={cust.mobile && !mobileOk ? 'Enter a 10-digit mobile number' : undefined}>
              <Input inputMode="tel" value={cust.mobile} placeholder="98765 43210"
                onChange={(e) => setCust({ ...cust, mobile: e.target.value })} />
            </Field>
            <Field label="Address">
              <Input value={cust.address} onChange={(e) => setCust({ ...cust, address: e.target.value })} />
            </Field>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><span className="card-title">What they are pre-booking</span></div>
        <div className="card-body flush">
          <table className="grid-edit">
            <thead><tr><th style={{ width: 28 }}></th><th>Item</th><th style={{ width: 130, textAlign: 'right' }}>Est. weight (g)</th>
              <th style={{ width: 140, textAlign: 'right' }}>Est. amount</th></tr></thead>
            <tbody>
              {items.map((l, i) => (
                <tr key={i}>
                  <td className="cell-del" onClick={() => setItems((rs) => (rs.length > 1 ? rs.filter((_, ix) => ix !== i) : [blankItem()]))}>
                    <Icon.close width={13} height={13} /></td>
                  <td><input aria-label={`Item ${i + 1}`} value={l.item_name} placeholder="e.g. 22K Gold Necklace"
                    onChange={(e) => setItem(i, { item_name: e.target.value })} /></td>
                  <td><input aria-label={`Weight ${i + 1}`} className="right" inputMode="decimal" value={l.gross_wt}
                    onChange={(e) => { const v = e.target.value; if (v === '' || /^\d*\.?\d*$/.test(v)) setItem(i, { gross_wt: v }) }} /></td>
                  <td><input className="right" readOnly value={num(l.gross_wt) && num(f.booking_rate) ? money(num(l.gross_wt) * num(f.booking_rate)) : ''} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head"><span className="card-title">Period &amp; advance</span></div>
        <div className="card-body">
          <div className="form-grid cols-3">
            <Field label="Booking date">
              <Input type="date" value={f.order_date} onChange={(e) => setF({ ...f, order_date: e.target.value })} />
            </Field>
            <Field label="Customer will come in (days)" required hint={pickup ? `Pick-up date: ${dmy(pickup)}` : undefined}>
              <div className="row" style={{ gap: 6 }}>
                <Input style={{ width: 80 }} inputMode="numeric" value={f.period_days}
                  onChange={(e) => /^\d*$/.test(e.target.value) && setF({ ...f, period_days: e.target.value })} />
                {PERIODS.map((d) => (
                  <button key={d} type="button" className={`btn btn-sm${Number(f.period_days) === d ? ' btn-primary' : ''}`}
                    onClick={() => setF({ ...f, period_days: String(d) })}>{d}d</button>
                ))}
              </div>
            </Field>
            <Field label={`Gold rate today ₹/g${rateLabel ? ` (${rateLabel})` : ''}`} hint="Kept for the estimate and the gold-rate follow-up">
              <Input className="right" inputMode="decimal" value={f.booking_rate}
                onChange={(e) => /^\d*\.?\d*$/.test(e.target.value) && setF({ ...f, booking_rate: e.target.value })} />
            </Field>
            <Field label="Advance paid now (₹)" hint="Goes into cash and the customer's account">
              <Input className="right" inputMode="decimal" value={f.advance_amount} placeholder="Amount received"
                onChange={(e) => /^\d*\.?\d*$/.test(e.target.value) && setF({ ...f, advance_amount: e.target.value })} />
            </Field>
            <Field label="Note" className="span-2">
              <Input value={f.remark} placeholder="Design, size, anything agreed…" onChange={(e) => setF({ ...f, remark: e.target.value })} />
            </Field>
          </div>
          <div className="divider" />
          <div className="row" style={{ gap: 24 }}>
            <span>Estimate <b className="num">₹{money(estimate)}</b></span>
            <span>Advance <b className="num">₹{money(num(f.advance_amount))}</b></span>
            <span>Balance <b className="num">₹{money(estimate - num(f.advance_amount))}</b></span>
          </div>
        </div>
      </div>

      <div className="sticky-actions">
        <span className="spacer" />
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !cust.name.trim() || !mobileOk || !filled.length || !(Number(f.period_days) > 0)} onClick={save}>
          {busy ? <span className="spinner" /> : <Icon.save />} {id ? 'Save changes' : 'Book pre-order'}
        </button>
      </div>
    </div>
  )
}
