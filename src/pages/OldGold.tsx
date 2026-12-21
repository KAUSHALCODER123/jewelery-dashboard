import React, { useEffect, useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import {
  Autocomplete, Confirm, Empty, Field, Input, Loading, Modal, Select, useAction, useAsync,
  useDebounced,
} from '../lib/ui'
import { dmy, money, monthStartISO, toCsv, todayISO, wt } from '../lib/format'
import { num, urdTotals } from '../lib/calc'
import { printUrdBill, pdfUrdBill, shareUrdBill } from '../lib/printing'
import { ShareHint, useBillShare } from '../lib/share'
import { QuickCustomer } from './SalesInvoice'
import { ScaleButton, scaleWeightProps } from '../lib/scale'
import { Rows } from '../lib/rows'

const PAY_MODES = ['Cash', 'UPI', 'Card', 'NEFT', 'Cheque', 'Bank']

/**
 * Old gold bought on its own — the customer sells old jewellery and buys
 * nothing against it. Each bill books the metal into URD stock and pays the
 * customer out of cash or bank; anything not paid on the spot sits on their
 * khata as a credit until a receipt voucher or their next purchase clears it.
 */
export default function OldGold({ billId, go }: { billId?: number; go?: (n: string, p?: any) => void }) {
  const [from, setFrom] = useState(monthStartISO())
  const [to, setTo] = useState(todayISO())
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 250)
  const [editing, setEditing] = useState<any>(null)
  const [confirmDel, setConfirmDel] = useState<any>(null)
  const run = useAction()
  const { share, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()

  /**
   * Send this old gold bill to the customer on WhatsApp, with the bill's own PDF
   * attached. The customer is the one who needs the paper: it is the receipt for
   * the metal they handed over and the figure they are owed.
   */
  const whatsapp = (id: number) => share(() => shareUrdBill(id))

  const list = useAsync(() => window.api.urd.list({ from, to, search: q }), [from, to, q])
  // Old gold exchanged on a sale bill lives on that bill, not on an old gold
  // bill, so it is read from the Old Gold Report and shown alongside, one row per bill.
  const onSales = useAsync(() => window.api.reports.oldGold({ from, to, search: q }), [from, to, q])
  const saleRows = useMemo(() => {
    const bySale = new Map<number, any>()
    for (const r of onSales.data?.rows || []) {
      if (r.source !== 'SALE' || !r.sale_id) continue
      const b = bySale.get(r.sale_id) || { sale_id: r.sale_id, bill_no: r.doc_no, bill_date: r.date,
        party_name: r.party_name, gross_wt: 0, net_wt: 0, amount: 0 }
      b.gross_wt += num(r.gross_wt); b.net_wt += num(r.net_wt); b.amount += num(r.amount)
      bySale.set(r.sale_id, b)
    }
    return [...bySale.values()].sort((a, b) => String(b.bill_date).localeCompare(String(a.bill_date)))
  }, [onSales.data])
  const saleSum = (k: string) => saleRows.reduce((s: number, r: any) => s + num(r[k]), 0)

  // Arriving from the Old Gold Report with a bill to open.
  useEffect(() => { if (billId) setEditing({ id: billId }) }, [billId])
  const rows = list.data || []
  const sum = (k: string) => rows.reduce((s: number, r: any) => s + num(r[k]), 0)
  // Show physical net weight for both agreed and calculated prices.
  const netWt = sum('net_wt')
  const value = sum('total_amount')
  const paid = sum('amount_given')
  const owed = sum('net_balance')

  const remove = async (id: number) => {
    setConfirmDel(null)
    await run(() => window.api.urd.remove({ id }), 'Old gold bill deleted')
    list.reload()
  }

  const exportCsv = async () => {
    const csv = toCsv(
      ['Bill No', 'Date', 'Customer', 'Gross Wt', 'Net Wt', 'Value', 'Paid', 'Balance', 'Paid By'],
      rows.map((r: any) => [
        r.bill_no, r.bill_date, r.party_name, r.gross_wt, r.net_wt,
        r.total_amount, r.amount_given, r.net_balance, r.payment_mode,
      ])
    )
    await window.api.file.saveText({ content: csv, suggestedName: 'old-gold-bills.csv' })
  }

  return (
    <div>
      <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />
      <div className="toolbar">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} />
        <span className="muted">to</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} />
        <div className="search-box">
          <Icon.search />
          <input className="input" placeholder="Bill no or customer…" value={search}
            onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="spacer" />
        {rows.length > 0 && (
          <button className="btn btn-sm" onClick={exportCsv}><Icon.download /> Export</button>
        )}
        <button className="btn btn-primary" onClick={() => setEditing({})}>
          <Icon.plus /> New Old Gold Bill
        </button>
      </div>

      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
        <div className="stat"><div className="stat-label">Bills</div><div className="stat-value num">{rows.length + saleRows.length}</div></div>
        <div className="stat"><div className="stat-label">Old Gold Taken In (net)</div><div className="stat-value num">{wt(netWt + saleSum('net_wt'))} g</div></div>
        <div className="stat"><div className="stat-label">Paid to Customers</div><div className="stat-value num">₹{money(paid)}</div></div>
        <div className="stat"><div className="stat-label">Still Owed</div>
          <div className="stat-value num" style={{ color: owed > 0 ? 'var(--danger)' : undefined }}>₹{money(owed)}</div></div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">Old Gold Bought</span>
          <span className="badge badge-gold" style={{ marginLeft: 'auto' }}>₹{money(value)}</span>
        </div>
        <div className="card-body flush">
          {list.loading ? <Loading rows={4} /> : !rows.length ? (
            <Empty icon={Icon.refine} title="No old gold bills in this period"
              action={<button className="btn btn-primary btn-sm" onClick={() => setEditing({})}>Create one</button>}>
              Old gold taken in on a sale bill is listed below, under Old Gold on Sale Bills.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Bill No</th><th>Date</th><th>Customer</th>
                    <th className="r">Gross Wt</th><th className="r">Net Wt</th>
                    <th className="r">Value</th><th className="r">Paid</th><th className="r">Balance</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <Rows of={rows}>{(r: any) => (
                    <tr key={r.id} className="clickable" onClick={() => setEditing({ id: r.id })}>
                      <td className="mono strong">{r.bill_no}</td>
                      <td>{dmy(r.bill_date)}</td>
                      <td>{r.party_name || <span className="muted">Cash customer</span>}</td>
                      <td className="r num">{wt(r.gross_wt)}</td>
                      <td className="r num">{wt(r.net_wt)}</td>
                      <td className="r num strong">₹{money(r.total_amount)}</td>
                      <td className="r num">{money(r.amount_given)}</td>
                      <td className="r num">{num(r.net_balance) > 0
                        ? <span className="danger strong">{money(r.net_balance)}</span>
                        : <span className="ok">Paid</span>}</td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        <button className="btn btn-ghost btn-icon btn-sm" title="Print"
                          onClick={() => printUrdBill(r.id)}><Icon.print /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" disabled={sharing}
                          title="Send this old gold bill on WhatsApp, with its PDF attached"
                          onClick={() => whatsapp(r.id)}><Icon.whatsapp /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" title="Delete"
                          onClick={() => setConfirmDel(r)}><Icon.trash /></button>
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>Total · {rows.length} bills</td>
                    <td className="r num">{wt(sum('gross_wt'))}</td>
                    <td className="r num">{wt(netWt)}</td>
                    <td className="r num">₹{money(value)}</td>
                    <td className="r num">₹{money(paid)}</td>
                    <td className="r num">₹{money(owed)}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">Old Gold on Sale Bills</span>
          <span className="badge badge-gold" style={{ marginLeft: 'auto' }}>₹{money(saleSum('amount'))}</span>
        </div>
        <div className="card-body flush">
          {onSales.loading ? <Loading rows={2} /> : !saleRows.length ? (
            <Empty icon={Icon.refine} title="No old gold on sale bills in this period">
              Old gold the customer gives against a purchase shows here once the sale bill is saved.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Bill No</th><th>Date</th><th>Customer</th>
                    <th className="r">Gross Wt</th><th className="r">Net Wt</th>
                    <th className="r">Value</th><th className="r">Adjusted In</th>
                  </tr>
                </thead>
                <tbody>
                  <Rows of={saleRows}>{(r: any) => (
                    <tr key={r.sale_id} className="clickable" title="Open the sale bill"
                      onClick={() => go?.('sales.new', { id: r.sale_id })}>
                      <td className="mono strong">{r.bill_no}</td>
                      <td>{dmy(r.bill_date)}</td>
                      <td>{r.party_name || <span className="muted">Cash customer</span>}</td>
                      <td className="r num">{wt(r.gross_wt)}</td>
                      <td className="r num">{wt(r.net_wt)}</td>
                      <td className="r num strong">₹{money(r.amount)}</td>
                      <td className="r"><span className="muted">Sale bill</span></td>
                    </tr>
                  )}</Rows>
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>Total · {saleRows.length} bills</td>
                    <td className="r num">{wt(saleSum('gross_wt'))}</td>
                    <td className="r num">{wt(saleSum('net_wt'))}</td>
                    <td className="r num">₹{money(saleSum('amount'))}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <UrdBillModal id={editing.id} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); list.reload() }} />
      )}
      {confirmDel && (
        <Confirm title={`Delete ${confirmDel.bill_no}?`}
          message="The old gold comes out of URD stock and the customer's khata and cash book are reversed. This cannot be undone."
          onConfirm={() => remove(confirmDel.id)} onCancel={() => setConfirmDel(null)} />
      )}
    </div>
  )
}

const blankLine = () => ({
  name: 'Old Gold', description: '', gross_wt: '', net_wt: '', purity: '', rate: '', entered_amount: '',
})

const blankHead = () => ({
  id: null as number | null, prefix: 'O', bill_no: '', manual_no: '',
  bill_date: todayISO(), party_id: null as number | null, party_name: '',
  address: '', mobile: '', by_hand: '', state: 'Maharashtra',
  payment_mode: 'Cash', discount: '', other_amount: '', amount_given: '', narration: '',
})

function UrdBillModal({ id: idIn, onClose, onSaved }: {
  id?: number; onClose: () => void; onSaved: () => void
}) {
  const run = useAction()
  const { share, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()
  // A bill that has just been saved has an id the parent does not know about, so
  // it is tracked here — the WhatsApp button can only send a saved record.
  const [id, setId] = useState<number | undefined>(idIn)
  const [head, setHead] = useState<any>(blankHead())
  const [lines, setLines] = useState<any[]>([blankLine()])
  const [custQuery, setCustQuery] = useState('')
  const [custBalance, setCustBalance] = useState<number | null>(null)
  const [newCust, setNewCust] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [showDetails, setShowDetails] = useState(false)

  const nextNo = useAsync(
    () => (id ? Promise.resolve('') : window.api.series.peek({ docType: 'URD', prefix: 'O' })), [id]
  )

  // Open an existing bill with its lines, or start blank.
  const loaded = useAsync(async () => {
    if (!id) return null
    const b = await window.api.urd.read({ id })
    if (!b) return null
    setHead({
      ...blankHead(), ...b,
      discount: b.discount || '', other_amount: b.other_amount || '',
      amount_given: b.amount_given,
    })
    setLines([...(b.urds || []).map((u: any) => ({
      name: u.name, description: u.description, gross_wt: u.gross_wt, net_wt: u.net_wt,
      purity: u.purity, rate: u.rate, entered_amount: u.entered_amount ?? '',
    })), blankLine()])
    setShowDetails((b.urds || []).some((u: any) => u.entered_amount == null || u.description || num(u.purity) > 0 || num(u.gross_wt) !== num(u.net_wt)))
    setCustQuery(b.party_name || '')
    if (b.party_id) {
      window.api.party.balance({ id: b.party_id }).then((r) => setCustBalance(r.balance))
    }
    return b
  }, [id])

  const setLine = (i: number, patch: any) =>
    setLines((rs) => {
      const next = rs.map((r, ix) => (ix === i ? { ...r, ...patch } : r))
      const last = next[next.length - 1]
      if (last && (num(last.gross_wt) > 0 || num(last.net_wt) > 0)) next.push(blankLine())
      return next
    })

  const computed = useMemo(() => urdTotals(head, lines), [head, lines])
  const t = computed.totals
  const preview = useMemo(() => lines.map((l) => {
    const c = urdTotals({}, [l])
    return c.urds[0] || { ...l, final_wt: 0, amount: 0 }
  }), [lines])

  const pickCustomer = async (p: any) => {
    setHead((h: any) => ({
      ...h, party_id: p.id, party_name: p.name,
      address: p.address || '', mobile: p.mobile || p.whatsapp || '', state: p.state || h.state,
    }))
    setCustQuery(p.name)
    const b = await window.api.party.balance({ id: p.id })
    setCustBalance(b.balance)
  }

  const save = async (andPrint = false) => {
    if (busy) return
    setBusy(true)
    try {
      const payload = {
        head: { ...head, party_name: head.party_id ? head.party_name : custQuery },
        urds: lines,
      }
      const res = await run(() => window.api.urd.save(payload), 'Old gold bill saved')
      if (!res) return
      if (andPrint) await printUrdBill(res.id)
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  /**
   * Save the bill, then send it. An old gold bill the shopkeeper has just typed
   * still exists nowhere else, so sharing always saves first and sends the
   * saved record — never the figures currently on screen.
   */
  const saveAndShare = async () => {
    if (busy) return
    setBusy(true)
    try {
      const payload = {
        head: { ...head, party_name: head.party_id ? head.party_name : custQuery },
        urds: lines,
      }
      const res = await run(() => window.api.urd.save(payload))
      if (!res?.id) {
        // run() has already shown why — most often the weights or the payable
        // did not agree, which is not something to send a bill around.
        return
      }
      // Remembered so the button turns into the plain "WhatsApp" one, rather
      // than saving a second bill if the shopkeeper presses it again.
      setId(res.id)
      await share(() => shareUrdBill(res.id))
    } finally {
      setBusy(false)
    }
  }

  const title = id
    ? `Old Gold Bill ${head.bill_no || ''}`
    : `New Old Gold Bill${nextNo.data ? ` · ${nextNo.data}` : ''}`

  /** The customer gets the same bill the shop printed, as a PDF on WhatsApp. */
  const whatsapp = () => share(() => shareUrdBill(id))

  return (
    <Modal wide title={title} onClose={onClose}
      footer={<>
        {id && <button className="btn" onClick={() => pdfUrdBill(id)}><Icon.download /> PDF</button>}
        {id ? (
          <button className="btn" onClick={whatsapp} disabled={busy || sharing}
            title="Open WhatsApp on this bill's chat, with the bill PDF ready to attach">
            {sharing ? <span className="spinner" /> : <Icon.whatsapp />} WhatsApp
          </button>
        ) : (
          // A bill that has never been saved is saved first, so the customer is
          // sent a real bill number rather than a draft.
          <button className="btn" onClick={saveAndShare} disabled={busy || sharing}
            title="Save this bill, then open WhatsApp with its PDF ready to attach">
            {sharing ? <span className="spinner" /> : <Icon.whatsapp />} Save &amp; WhatsApp
          </button>
        )}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={() => save(true)}><Icon.print /> Save &amp; Print</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => save(false)}><Icon.save /> Save</button>
      </>}>
      <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />
      {id && loaded.loading ? <Loading rows={6} /> : (
        <>
          <div className="form-grid cols-4">
            <Field label="Customer" className="span-2"
              hint={head.party_id
                ? (custBalance != null
                  ? `Khata: ₹${money(Math.abs(custBalance))} ${custBalance >= 0 ? 'Dr' : 'Cr'}`
                  : undefined)
                : 'Leave blank for a walk-in paid in full'}>
              <div className="row" style={{ gap: 6 }}>
                <Autocomplete className="grow" value={custQuery} placeholder="Type a name to search…"
                  onText={(s) => {
                    setCustQuery(s)
                    setHead((h: any) => ({ ...h, party_name: s, party_id: null }))
                    setCustBalance(null)
                  }}
                  onPick={pickCustomer}
                  fetch={(q) => window.api.party.list({ type: 'CUSTOMER', search: q })}
                  render={(p: any) => (
                    <span><b>{p.name}</b>
                      {p.mobile ? <span className="muted"> · {p.mobile}</span> : null}
                      {p.area ? <span className="muted"> · {p.area}</span> : null}
                    </span>
                  )} />
                <button className="btn btn-icon" title="New customer"
                  onClick={() => setNewCust({ name: custQuery, mobile: '', area: '', address: '' })}>
                  <Icon.plus />
                </button>
              </div>
            </Field>
            <Field label="Bill date">
              <Input type="date" value={head.bill_date}
                onChange={(e) => setHead({ ...head, bill_date: e.target.value })} />
            </Field>
            <Field label="Paid by">
              <Select value={head.payment_mode} onChange={(v) => setHead({ ...head, payment_mode: v })}
                options={PAY_MODES.map((m) => ({ value: m, label: m }))} />
            </Field>
            <Field label="Mobile">
              <Input value={head.mobile} inputMode="numeric"
                onChange={(e) => setHead({ ...head, mobile: e.target.value })} />
            </Field>
            <Field label="By hand" hint="Who brought it, if not the customer">
              <Input value={head.by_hand} onChange={(e) => setHead({ ...head, by_hand: e.target.value })} />
            </Field>
            <Field label="Manual no.">
              <Input value={head.manual_no} onChange={(e) => setHead({ ...head, manual_no: e.target.value })} />
            </Field>
            <Field label="Narration">
              <Input value={head.narration} placeholder="Broken chain, melted…"
                onChange={(e) => setHead({ ...head, narration: e.target.value })} />
            </Field>
          </div>

          <div className="row wrap" style={{ marginTop: 12, gap: 12 }}>
            <span className="strong">Items received from customer</span>
            <label className="row" style={{ gap: 6, marginLeft: 'auto' }}>
              <input type="checkbox" checked={showDetails} onChange={(e) => setShowDetails(e.target.checked)} />
              More item details
            </label>
          </div>
          <p className="muted">Enter the item name, weight in grams and agreed amount. Add each item on a separate row.</p>
          {showDetails && <p className="muted">Purity and rate are optional. Leave Amount blank to calculate it from net weight × purity % × rate/g. An entered amount overrides that calculation. Without purity, fine weight remains unrecorded.</p>}
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="grid-edit">
              <thead>
                <tr>
                  <th style={{ width: 28 }}></th>
                  <th style={{ minWidth: 130 }}>Item name</th>
                  {showDetails && <th style={{ minWidth: 150 }}>Description</th>}
                  <th style={{ width: 100, textAlign: 'right' }}>{showDetails ? 'Gross wt (g)' : 'Weight (g)'}</th>
                  {showDetails && <th style={{ width: 84, textAlign: 'right' }}>Net wt (g)</th>}
                  {showDetails && <th style={{ width: 76, textAlign: 'right' }}>Purity %</th>}
                  {showDetails && <th style={{ width: 88, textAlign: 'right' }}>Rate (₹/g)</th>}
                  <th style={{ width: 104, textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i}>
                    <td className="cell-del"
                      onClick={() => setLines((rs) => rs.length > 1 ? rs.filter((_, ix) => ix !== i) : rs)}>
                      <Icon.close width={13} height={13} />
                    </td>
                    <td><input aria-label={`Item ${i + 1} name`} placeholder="Chain, ring, bangle…" value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} /></td>
                    {showDetails && <td><input value={l.description}
                      onChange={(e) => setLine(i, { description: e.target.value })} /></td>}
                    <NumCell v={l.gross_wt} on={(v) => setLine(i, { gross_wt: v, net_wt: v })}
                      onScale={(g) => setLine(i, { gross_wt: String(g), net_wt: String(g) })} />
                    {showDetails && <NumCell v={l.net_wt} on={(v) => setLine(i, { net_wt: v })} />}
                    {showDetails && <NumCell v={l.purity} on={(v) => setLine(i, { purity: v })} />}
                    {showDetails && <NumCell v={l.rate} on={(v) => setLine(i, { rate: v })} />}
                    <NumCell label={`Item ${i + 1} amount`} v={l.entered_amount}
                      placeholder={preview[i]?.amount ? money(preview[i].amount) : 'Enter amount'}
                      on={(v) => setLine(i, { entered_amount: v })} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="row wrap" style={{ gap: 16, marginTop: 14, alignItems: 'flex-start' }}>
            <Field label="Deduction" hint="Melting loss, stones, etc.">
              <Input className="right" style={{ width: 110 }} value={head.discount}
                onChange={(e) => setHead({ ...head, discount: e.target.value })} />
            </Field>
            <Field label="Other amount">
              <Input className="right" style={{ width: 110 }} value={head.other_amount}
                onChange={(e) => setHead({ ...head, other_amount: e.target.value })} />
            </Field>
            <Field label="Paid now" hint="Blank = paid in full">
              <Input className="right" style={{ width: 130 }} value={head.amount_given}
                placeholder={money(t.total_amount)}
                onChange={(e) => setHead({ ...head, amount_given: e.target.value })} />
            </Field>
            <span className="spacer" style={{ marginLeft: 'auto' }} />
            <div style={{ minWidth: 260 }}>
              <div className="total-row"><span className="k">Net weight</span><span className="v num">{wt(t.total_net_wt)} g</span></div>
              <div className="total-row"><span className="k">Old gold value</span><span className="v num">₹{money(t.purchase_amount)}</span></div>
              {t.discount > 0 && <div className="total-row debit"><span className="k">Less deduction</span><span className="v num">− {money(t.discount)}</span></div>}
              {t.other_amount !== 0 && <div className="total-row"><span className="k">Other</span><span className="v num">{money(t.other_amount)}</span></div>}
              <div className="total-row grand"><span className="k">Payable to customer</span><span className="v num">₹{money(t.total_amount)}</span></div>
              <div className="total-row"><span className="k">Paid now</span><span className="v num">{money(t.amount_given)}</span></div>
              <div className={`total-row ${t.net_balance > 0 ? 'debit' : ''}`}>
                <span className="k">Balance on khata</span><span className="v num">₹{money(t.net_balance)}</span>
              </div>
            </div>
          </div>
        </>
      )}

      {newCust && (
        <QuickCustomer draft={newCust} onClose={() => setNewCust(null)}
          onSaved={(pid, name) => {
            setNewCust(null)
            setHead((h: any) => ({ ...h, party_id: pid, party_name: name }))
            setCustQuery(name)
            setCustBalance(0)
          }} />
      )}
    </Modal>
  )
}

function NumCell({ v, on, label, placeholder, onScale }: { v: any; on: (v: string) => void; label?: string; placeholder?: string; onScale?: (g: number) => void }) {
  if (onScale) {
    return (
      <td>
        <div className="row" style={{ gap: 2 }}>
          <input className="right" inputMode="decimal" value={v ?? ''} aria-label={label} placeholder={placeholder}
            style={{ minWidth: 0, flex: 1 }}
            onChange={(e) => {
              const t = e.target.value
              if (t !== '' && !/^\d*\.?\d*$/.test(t)) return
              on(t)
            }}
            {...scaleWeightProps(onScale, (e) => e.target.select())} />
          <ScaleButton compact onWeight={onScale} />
        </div>
      </td>
    )
  }
  return (
    <td>
      <input className="right" inputMode="decimal" value={v ?? ''} aria-label={label} placeholder={placeholder}
        onChange={(e) => {
          const t = e.target.value
          if (t !== '' && !/^\d*\.?\d*$/.test(t)) return
          on(t)
        }}
        onFocus={(e) => e.target.select()} />
    </td>
  )
}
