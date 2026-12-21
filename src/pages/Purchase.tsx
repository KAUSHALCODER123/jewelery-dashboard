import React, { useEffect, useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import {
  Autocomplete, Check, Confirm, Empty, Field, Input, Loading, Modal, Segmented, Select,
  useAction, useAsync,
} from '../lib/ui'
import { Rate10Cell } from '../lib/grid'
import { pdfPurchaseBill, printPurchaseBill, sharePurchaseBill } from '../lib/printing'
import { ShareHint, useBillShare } from '../lib/share'
import { num, purchaseTotals } from '../lib/calc'
import { dmy, money, monthStartISO, todayISO, wt } from '../lib/format'
import { ScaleButton, scaleWeightProps } from '../lib/scale'
import { PrintLabels } from './TagStock'
import { Rows } from '../lib/rows'

const blankLine = () => ({
  // A loose item (mani, fuli) is priced by the gram at a flat rate and carries no
  // fine weight, so the line has to say which kind it is before the totals are
  // taken — see purchaseLine in lib/calc.
  direction: 'IN', item_id: null as number | null, is_loose: 0, is_counted_metal: 0,
  item_name: '',
  qty: '', gross_wt: '', black_beads: '', stone_wt: '', net_wt: '',
  purity: '', rate: '', wastage_pct: '', hallmark_charges: '', huid: '',
})

const blankHead = () => ({
  id: null as number | null,
  prefix: 'MI', invoice_no: '', manual_no: '', invoice_date: todayISO(),
  party_id: null as number | null, party_name: '', remark: '', state: 'Maharashtra',
  metal: 'Gold', is_credit: 1, gst_not_required: 0,
  gst_pct: 3, discount: 0, return_amount: 0, sub_tax: 0, tcs_pct: 0, paid_amount: 0,
  // Settled in fine metal rather than rupees — grams at a per-gram rate.
  paid_fine_wt: 0, paid_fine_rate: 0,
})

const METALS = ['Gold', 'Silver', 'Platinum']
const MIXED_ITEM_NAME = 'Mixed / Miscellaneous Metal'

export default function Purchase({ go }: { go?: (name: string, params?: any) => void } = {}) {
  const [mode, setMode] = useState<'list' | 'edit'>('list')
  const [editId, setEditId] = useState<number | null>(null)
  const permissions = useAsync(() => window.api.auth.permissions(), [])
  if (permissions.loading) return <Loading />
  if (!permissions.data?.view_financials) return <ReceivingList go={go} />

  if (mode === 'edit') {
    return <PurchaseForm id={editId} go={go} onDone={() => { setMode('list'); setEditId(null) }}
      // A freshly saved invoice stays open, now with its labels tally and the
      // "Make labels" button — the next thing the shop does with a purchase.
      onSaved={(id) => setEditId(id)} />
  }
  return <PurchaseList onNew={() => { setEditId(null); setMode('edit') }}
    onOpen={(id) => { setEditId(id); setMode('edit') }} go={go} />
}

function ReceivingList({ go }: { go?: (name: string, params?: any) => void }) {
  const [selected, setSelected] = useState<number | null>(null)
  const list = useAsync(() => window.api.purchase.list({}), [])
  const detail = useAsync(() => selected ? window.api.purchase.read({ id: selected }) : Promise.resolve(null), [selected])
  const tally = useAsync(() => selected ? window.api.purchase.tally({ id: selected }) : Promise.resolve(null), [selected])
  return <div className="card"><div className="card-head"><span className="card-title">Goods received</span></div>
    <div className="card-body">
      {selected && <button className="btn" onClick={() => setSelected(null)}>Back to purchases</button>}
      {selected ? <><h3>{detail.data?.invoice_no}</h3><table className="data"><thead><tr><th>Item</th><th>Direction</th><th>Pieces</th><th>Gross</th><th>Net</th><th>Fine</th></tr></thead><tbody>
        <Rows of={detail.data?.items || []}>{(item: any) => <tr key={item.id}><td>{item.item_name}</td><td>{item.direction}</td><td>{item.qty}</td><td>{wt(item.gross_wt)}</td><td>{wt(item.net_wt)}</td><td>{wt(item.fine_plus_wastage)}</td></tr>}</Rows>
      </tbody></table>
        {go && <button className="btn" onClick={() => go('tags', { purchaseId: selected })}>Make labels</button>}
        {!tally.loading && <PrintPurchaseLabels tags={tally.data?.tags} />}
      </> :
      <table className="data"><thead><tr><th>Invoice</th><th>Date</th><th>Supplier</th><th>Gross</th><th>Net</th><th>Fine</th></tr></thead><tbody>
        <Rows of={list.data || []}>{(row: any) => <tr key={row.id} className="clickable" onClick={() => setSelected(row.id)}><td>{row.invoice_no}</td><td>{dmy(row.invoice_date)}</td><td>{row.party_name}</td><td>{wt(row.in_gross_wt)}</td><td>{wt(row.in_net_wt)}</td><td>{wt(row.in_fine_wt)}</td></tr>}</Rows>
      </tbody></table>}
    </div></div>
}

function PrintPurchaseLabels({ tags }: { tags?: any[] }) {
  const [labelling, setLabelling] = useState<any[] | null>(null)
  const run = useAction()
  const ids = (tags || []).filter(t => t.status === 'IN_STOCK').map(t => t.id)
  if (!ids.length && !labelling) return null
  const open = async () => {
    const rows = await run(() => window.api.tagStock.list({ ids, status: 'IN_STOCK' }))
    if (rows?.length) setLabelling(rows)
  }
  return <>
    <button className="btn" onClick={open}><Icon.print /> Print labels</button>
    {labelling && <PrintLabels tags={labelling} onClose={() => setLabelling(null)} onPrinted={() => {}} />}
  </>
}

function PurchaseList({ onNew, onOpen, go }: {
  onNew: () => void; onOpen: (id: number) => void; go?: (name: string, params?: any) => void
}) {
  const run = useAction()
  const { share, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()
  const [from, setFrom] = useState(monthStartISO())
  const [to, setTo] = useState(todayISO())
  const [printing, setPrinting] = useState<number | null>(null)
  const [tallyAsk, setTallyAsk] = useState<any>(null)
  const list = useAsync(() => window.api.purchase.list({ from, to }), [from, to])
  const rows = list.data || []
  const total = rows.reduce((s: number, r: any) => s + num(r.bill_amount), 0)
  const sumW = (k: string) => rows.reduce((s: number, r: any) => s + num(r[k]), 0)

  /**
   * Print or PDF straight off a register row. These read the saved invoice and
   * open an OS dialog; nothing is written, so cancelling changes nothing.
   */
  const print = async (id: number, asPdf = false) => {
    setPrinting(id)
    await run(async () => {
      if (asPdf) await pdfPurchaseBill(id)
      else await printPurchaseBill(id)
    })
    setPrinting(null)
  }

  /**
   * Send this purchase bill to the supplier on WhatsApp. The bill's own PDF goes
   * with it, so the supplier gets the same sheet the shop printed — useful when
   * a supplier wants their copy by message instead of on paper.
   */
  const whatsapp = (id: number) => share(() => sharePurchaseBill(id))

  const markTallied = async () => {
    const row = tallyAsk
    setTallyAsk(null)
    if (!row) return
    const ok = await run(
      () => window.api.purchase.markTallied({ id: row.id, tallied: true }),
      `${row.invoice_no} marked tallied`
    )
    if (ok !== undefined) list.reload()
  }

  return (
    <div>
      <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />
      {tallyAsk && (
        <Confirm title={`Mark ${tallyAsk.invoice_no} tallied?`}
          message={`The recorded ${tallyAsk.tally.status === 'OVER' ? 'overage' : 'shortage'} of ${wt(Math.abs(tallyAsk.tally.pending_net))} g will be accepted. Bought and labelled weights remain unchanged for audit.`}
          onConfirm={markTallied} onCancel={() => setTallyAsk(null)} />
      )}
      <div className="toolbar">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} />
        <span className="muted">to</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} />
        <span className="spacer" />
        <button className="btn btn-primary" onClick={onNew}><Icon.plus /> New Purchase</button>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">Purchase Register</span>
          <span className="badge badge-gold" style={{ marginLeft: 'auto' }}>₹{money(total)}</span>
        </div>
        <div className="card-body flush">
          {list.loading ? <Loading /> : !rows.length ? (
            <Empty icon={Icon.cart} title="No purchases in this period"
              action={<button className="btn btn-primary btn-sm" onClick={onNew}>Record a purchase</button>}>
              Material bought from suppliers, with wastage and fine-weight tracking.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>Invoice</th><th>Date</th><th>Supplier</th><th>Mode</th>
                    <th className="r">Gross</th><th className="r">Net</th><th className="r">Fine</th>
                    <th>Labels</th>
                    <th className="r">Bill Amt</th><th className="r">Balance</th><th></th></tr>
                </thead>
                <tbody>
                  <Rows of={rows}>{(r: any) => (
                    <tr key={r.id} className="clickable" onClick={() => onOpen(r.id)}>
                      <td className="mono strong">{r.invoice_no}</td>
                      <td>{dmy(r.invoice_date)}</td>
                      <td>{r.party_name || '—'}<span className="muted small"> · {r.metal}</span></td>
                      <td><span className={`badge ${r.is_credit ? 'badge-warn' : 'badge-ok'}`}>
                        {r.is_credit ? 'Credit' : 'Cash'}</span></td>
                      <td className="r num">{wt(r.in_gross_wt)}</td>
                      <td className="r num">{wt(r.in_net_wt)}</td>
                      <td className="r num gold">{wt(r.in_fine_wt)}</td>
                      <td>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <TallyBadge t={r.tally} />
                          {(r.tally?.status === 'PENDING' || r.tally?.status === 'OVER') && (
                            <button className="btn btn-ghost btn-sm" title="Accept this final label difference"
                              onClick={(e) => { e.stopPropagation(); setTallyAsk(r) }}>
                              <Icon.check /> Mark tallied
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="r num strong">₹{money(r.bill_amount)}</td>
                      <td className="r num">{num(r.net_balance) > 0
                        ? <span className="danger">{money(r.net_balance)}</span>
                        : <span className="ok">Settled</span>}</td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        <button className="btn btn-ghost btn-icon btn-sm" disabled={printing === r.id}
                          title="Print this purchase bill"
                          onClick={() => print(r.id)}><Icon.print /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" disabled={printing === r.id}
                          title="Save this purchase bill as PDF"
                          onClick={() => print(r.id, true)}><Icon.download /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" disabled={printing === r.id}
                          title="Send this purchase bill to the supplier on WhatsApp, with its PDF attached"
                          onClick={() => whatsapp(r.id)}><Icon.whatsapp /></button>
                        {go && r.tally?.status === 'PENDING' && (
                          <button className="btn btn-ghost btn-icon btn-sm" title="Make labels from this purchase"
                            onClick={() => go('tags', { purchaseId: r.id })}><Icon.tag /></button>
                        )}
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={4} className="strong">Total</td>
                    <td className="r num strong">{wt(sumW('in_gross_wt'))}</td>
                    <td className="r num strong">{wt(sumW('in_net_wt'))}</td>
                    <td className="r num strong gold">{wt(sumW('in_fine_wt'))}</td>
                    <td></td>
                    <td className="r num strong">₹{money(total)}</td>
                    <td></td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * Purchase ↔ labels. Green when every gram bought has been tagged, amber while
 * some is still loose, red if more was tagged than was ever bought.
 */
function TallyBadge({ t }: { t: any }) {
  if (!t || t.status === 'NONE') return <span className="badge badge-mute">—</span>
  if (t.status === 'TALLIED') return <span className="badge badge-ok">Tallied · {t.tagged_pieces} pcs</span>
  if (t.status === 'PENDING') {
    return <span className="badge badge-warn">{wt(t.pending_net)} g to label</span>
  }
  return <span className="badge badge-danger">Over by {wt(Math.abs(t.pending_net))} g</span>
}

function PurchaseForm({ id, onDone, onSaved, go }: {
  id: number | null; onDone: () => void; onSaved?: (id: number) => void
  go?: (name: string, params?: any) => void
}) {
  const run = useAction()
  const { share, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()
  const [head, setHead] = useState<any>(blankHead())
  const [lines, setLines] = useState<any[]>([blankLine()])
  const [supplierQuery, setSupplierQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const [tallyAsk, setTallyAsk] = useState(false)
  const [dir, setDir] = useState<'IN' | 'OUT'>('IN')
  const [commonRate10, setCommonRate10] = useState('')
  const [newSupp, setNewSupp] = useState<any>(null)
  const items = useAsync(() => window.api.item.list(), [])
  // The tally only exists once the invoice is saved: what came in against the
  // pieces that were labelled out of it.
  const tally = useAsync(() => (id ? window.api.purchase.tally({ id }) : Promise.resolve(null)), [id])

  const pickSupplier = (p: any) => {
    setSupplierQuery(p.name)
    setHead((h: any) => ({ ...h, party_id: p.id, party_name: p.name, state: p.state || h.state }))
  }

  /**
   * What the screen held the moment the invoice was last read or saved.
   *
   * Print and PDF are built from the SAVED record, so a bill must never be able
   * to carry figures that are still only in the form. Rather than a flag that
   * every keystroke has to remember to set, this compares the fields that decide
   * the document against that snapshot — a cleared numeric box reads as 0, the
   * same as the 0 that was saved, and the trailing blank grid row is ignored.
   */
  const fingerprint = (h: any, ls: any[]) => JSON.stringify({
    h: [h.invoice_no, h.manual_no, h.invoice_date, h.party_id, h.party_name, h.remark, h.state,
      h.metal, !!h.is_credit, !!h.gst_not_required, num(h.gst_pct), num(h.discount), num(h.sub_tax),
      num(h.tcs_pct), num(h.paid_amount), num(h.paid_fine_wt), num(h.paid_fine_rate)],
    l: ls
      .filter((r) => r.item_name || num(r.gross_wt) > 0 || num(r.qty) > 0)
      .map((r) => [r.direction || 'IN', r.item_id ?? null, r.allocations || [], num(r.is_loose),
        num(r.is_counted_metal), r.item_name, num(r.qty),
        num(r.gross_wt), num(r.black_beads), num(r.stone_wt), num(r.net_wt), num(r.purity),
        num(r.rate), num(r.wastage_pct), num(r.hallmark_charges), r.huid || '']),
  })
  const [saved, setSaved] = useState('')
  const dirty = !!head.id && !!saved && saved !== fingerprint(head, lines)

  useEffect(() => {
    let alive = true
    if (id) {
      window.api.purchase.read({ id }).then((p: any) => {
        if (!alive || !p) return
        const h = { ...blankHead(), ...p }
        const ls = p.items?.length ? p.items : [blankLine()]
        setHead(h)
        setLines(ls)
        const rates = [...new Set(ls
          .filter((r: any) => r.item_name && num(r.rate) > 0)
          .map((r: any) => num(r.rate)))]
        setCommonRate10(rates.length === 1 ? String(num(rates[0]) * 10) : '')
        setSaved(fingerprint(h, ls))
        setSupplierQuery(p.party_name || '')
      })
    } else {
      setCommonRate10('')
      window.api.series.peek({ docType: 'PURCHASE', prefix: 'MI' })
        .then((n) => alive && setHead((h: any) => ({ ...h, invoice_no: n })))
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const computed = useMemo(() => purchaseTotals(head, lines), [head, lines])
  const t = computed.totals

  /** Rows are edited per direction, so map the visible index back to the full list. */
  const visible = computed.items
    .map((r: any, idx: number) => ({ ...r, __i: idx }))
    .filter((r: any) => (r.direction || 'IN') === dir)

  const setLine = (i: number, patch: any) => {
    setLines((rs) => {
      const next = rs.map((r, ix) => {
        if (ix !== i) return r
        const changed = { ...r, ...patch }
        if (patch.item_name && !num(changed.rate) && num(commonRate10) > 0) {
          changed.rate = num(commonRate10) / 10
        }
        return changed
      })
      // Keep exactly one trailing blank row on the direction being edited.
      const tail = next.filter((r) => (r.direction || 'IN') === dir)
      const last = tail[tail.length - 1]
      if (!last || last.item_name || num(last.gross_wt) > 0) {
        next.push({ ...blankLine(), direction: dir })
      }
      return next
    })
  }

  const applyCommonRate = () => {
    const rate10 = num(commonRate10)
    if (!(rate10 > 0)) return run(async () => { throw new Error('Enter the common Rate/10gm') })
    setLines((rs) => rs.map((r) =>
      (r.direction || 'IN') === dir && (r.item_name || num(r.gross_wt) > 0 || num(r.qty) > 0)
        ? { ...r, rate: rate10 / 10 }
        : r
    ))
    run(async () => true, `Rate applied to all ${dir === 'IN' ? 'Material In' : 'Material Out'} lines`)
  }

  const looseItems = (items.data || []).filter((it: any) => it.stock_mode === 'LOOSE_WT')
  const mixedLines = lines.map((line, index) => ({ line, index }))
    .filter(({ line }) => line.item_name === MIXED_ITEM_NAME && (line.direction || 'IN') === 'IN')
  const patchAllocation = (lineIndex: number, allocIndex: number, patch: any) => {
    setLines((rows) => rows.map((row, i) => i !== lineIndex ? row : ({
      ...row,
      allocations: (row.allocations || []).map((a: any, j: number) =>
        j === allocIndex ? { ...a, ...patch } : a),
    })))
  }
  const addAllocation = (lineIndex: number) => setLines((rows) => rows.map((row, i) =>
    i !== lineIndex ? row : { ...row, allocations: [...(row.allocations || []), { item_id: '', item_name: '', gross_wt: '' }] }))

  const markCurrentTallied = async (tallied: boolean) => {
    setTallyAsk(false)
    const ok = await run(
      () => window.api.purchase.markTallied({ id: head.id, tallied }),
      tallied ? 'Purchase marked tallied' : 'Tally adjustment removed'
    )
    if (ok !== undefined) tally.reload()
  }

  /**
   * A supplier often sends one assorted lot before the shop knows which rings,
   * fuli or other designs it will become. Book that lot against the purchase
   * without inventing an item master: its metal enters the normal loose pool,
   * and Tag & Barcode can later split it into any real tagged items.
   */
  const addMixedLine = () => {
    const blank = lines.findIndex((r) =>
      (r.direction || 'IN') === 'IN' && !r.item_name && !num(r.gross_wt) && !num(r.qty)
    )
    const i = blank >= 0 ? blank : lines.length
    if (blank < 0) {
      setLines((rs) => [...rs, {
        ...blankLine(), direction: 'IN', item_name: MIXED_ITEM_NAME,
      }])
    } else {
      setLine(i, {
        item_name: MIXED_ITEM_NAME, item_id: null,
        is_loose: 0, is_counted_metal: 0,
      })
    }
    setDir('IN')
  }

  // Make sure the tab being viewed always has a row to type into.
  useEffect(() => {
    setLines((rs) =>
      rs.some((r) => (r.direction || 'IN') === dir)
        ? rs
        : [...rs, { ...blankLine(), direction: dir }]
    )
  }, [dir])

  /**
   * Save, then either go straight to Tag & Barcode with this invoice preselected
   * (`thenLabels`), or stay on the saved invoice so its labels tally and the
   * "Make labels" button are right there. Only an edit of an already-saved
   * invoice goes back to the register, as before.
   */
  const save = async (thenLabels = false) => {
    setBusy(true)
    const res = await run(async () => {
      const filled = lines.filter((r) => r.item_name && num(r.gross_wt) > 0)
      if (!filled.length) throw new Error('Add at least one line')
      if (!head.party_id) throw new Error('Select a supplier')
      return window.api.purchase.save({ head, items: filled })
    }, 'Purchase saved')
    setBusy(false)
    if (!res) return
    if (thenLabels && go) go('tags', { purchaseId: res.id })
    else if (!head.id && onSaved) onSaved(res.id)
    else onDone()
  }

  const remove = async () => {
    setConfirmDel(false)
    const ok = await run(() => window.api.purchase.remove({ id: head.id }), 'Purchase deleted')
    if (ok !== undefined) onDone()
  }

  /**
   * Print or Save PDF from the invoice on screen.
   *
   * Both go to the SAVED record, so an invoice that has never been saved, or one
   * carrying edits the books have not seen, is refused here rather than printed
   * with figures that exist nowhere but this form. Nothing is written either way:
   * the print and PDF channels only open a dialog.
   */
  const print = async (asPdf = false) => {
    if (!head.id) {
      return run(async () => {
        throw new Error('Save this purchase first — a bill is printed from the saved record.')
      })
    }
    if (dirty) {
      return run(async () => {
        throw new Error('This purchase has unsaved changes. Save it before printing — the bill comes from the books.')
      })
    }
    setPrinting(true)
    await run(async () => {
      if (asPdf) await pdfPurchaseBill(head.id)
      else await printPurchaseBill(head.id)
    })
    setPrinting(false)
  }

  const shareHint = (
    <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />
  )

  const printTitle = !head.id
    ? 'Save this purchase first — a bill is printed from the saved record'
    : dirty
      ? 'This purchase has unsaved changes. Save it before printing.'
      : 'Print this purchase bill'

  /**
   * Share the same saved bill over WhatsApp, under the same rule as print: the
   * supplier must never be sent a PDF that exists nowhere but this form.
   */
  const whatsapp = async () => {
    if (!head.id) {
      return run(async () => {
        throw new Error('Save this purchase first — the bill sent to the supplier comes from the saved record.')
      })
    }
    if (dirty) {
      return run(async () => {
        throw new Error('This purchase has unsaved changes. Save it before sending — the bill comes from the books.')
      })
    }
    await share(() => sharePurchaseBill(head.id))
  }

  const shareTitle = !head.id
    ? 'Save this purchase first — the bill sent to the supplier comes from the saved record'
    : dirty
      ? 'This purchase has unsaved changes. Save it before sending.'
      : 'Send this purchase bill to the supplier on WhatsApp, with its PDF attached'

  return (
    <div>
      {shareHint}
      {tallyAsk && tally.data && (
        <Confirm title={`Mark ${head.invoice_no} tallied?`}
          message={`The recorded ${tally.data.status === 'OVER' ? 'overage' : 'shortage'} of ${wt(Math.abs(tally.data.pending_net))} g will be accepted. Original purchase and label weights stay unchanged.`}
          onConfirm={() => markCurrentTallied(true)} onCancel={() => setTallyAsk(false)} />
      )}
      <div className="toolbar">
        <button className="btn btn-ghost" onClick={onDone}><Icon.back /> Back</button>
        <span className="page-title">{head.id ? `Edit ${head.invoice_no}` : 'New Purchase'}</span>
        {dirty && <span className="badge badge-warn">Unsaved changes</span>}
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body">
          <div className="form-grid cols-4">
            <Field label="Supplier" required className="span-2">
              <div className="row" style={{ gap: 6 }}>
                <Autocomplete className="grow" value={supplierQuery} placeholder="Search supplier…"
                  onText={(s) => { setSupplierQuery(s); setHead({ ...head, party_name: s, party_id: null }) }}
                  onPick={pickSupplier}
                  fetch={(q) => window.api.party.list({ type: 'SUPPLIER', search: q })}
                  render={(p: any) => <span><b>{p.name}</b>{p.city ? <span className="muted"> · {p.city}</span> : null}</span>} />
                {/* Same escape hatch the billing screen gives the counter: a
                    supplier nobody has entered yet should not send you off to
                    Masters and lose the invoice you are half-way through. */}
                <button className="btn btn-icon" title="New supplier"
                  onClick={() => setNewSupp({ name: supplierQuery, mobile: '', city: '', gstin: '', address: '' })}>
                  <Icon.plus />
                </button>
              </div>
            </Field>
            <Field label="Invoice No"><Input readOnly className="mono" value={head.invoice_no} /></Field>
            <Field label="Invoice Date">
              <Input type="date" value={head.invoice_date}
                onChange={(e) => setHead({ ...head, invoice_date: e.target.value })} />
            </Field>
            <Field label="Manual No">
              <Input value={head.manual_no} onChange={(e) => setHead({ ...head, manual_no: e.target.value })} />
            </Field>
            <Field label="Metal">
              <Select value={head.metal} onChange={(v) => setHead({ ...head, metal: v })}
                options={METALS.map((m) => ({ value: m, label: m }))} />
            </Field>
            <Field label="Payment">
              <Segmented value={head.is_credit ? 'credit' : 'cash'}
                onChange={(v) => setHead({ ...head, is_credit: v === 'credit' ? 1 : 0 })}
                options={[{ value: 'cash', label: 'Cash' }, { value: 'credit', label: 'Credit' }]} />
            </Field>
            <Field label="Remark" className="span-2">
              <Input value={head.remark} onChange={(e) => setHead({ ...head, remark: e.target.value })} />
            </Field>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <Segmented value={dir} onChange={(v) => setDir(v as 'IN' | 'OUT')}
            options={[
              { value: 'IN', label: 'Material In' },
              { value: 'OUT', label: 'Material Out' },
            ]} />
          {t.is_exchange && <span className="badge badge-gold">Metal exchange</span>}
          {dir === 'IN' && (
            <button className="btn btn-sm" onClick={addMixedLine}
              title="Buy one assorted metal lot now and divide it into actual items later">
              <Icon.plus /> Mixed / Misc. Metal
            </button>
          )}
          <div className="row" style={{ gap: 6, marginLeft: 8 }}>
            <Input value={commonRate10} inputMode="decimal" placeholder="Common Rate/10gm"
              title="Enter one rate and apply it to every visible purchase line"
              style={{ width: 150 }}
              onChange={(e) => {
                const v = e.target.value
                if (v === '' || /^\d*\.?\d*$/.test(v)) setCommonRate10(v)
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') applyCommonRate() }} />
            <button className="btn btn-sm" onClick={applyCommonRate} disabled={!(num(commonRate10) > 0)}>
              Apply rate to all
            </button>
          </div>
          <span className="hint" style={{ marginLeft: 'auto' }}>
            {dir === 'IN'
              ? 'Goods received from the supplier'
              : 'Metal handed back to the supplier — deducted from the bill'}
          </span>
        </div>
        <div className="card-body flush">
          <div className="table-wrap" style={{ maxHeight: 320 }}>
            <table className="grid-edit">
              <thead>
                <tr>
                  <th style={{ width: 28 }}></th>
                  <th style={{ minWidth: 210 }}>Item</th>
                  <th style={{ width: 54, textAlign: 'right' }}>Qty</th>
                  <th style={{ width: 98, textAlign: 'right' }}>Gross Wt</th>
                  <th style={{ width: 74, textAlign: 'right' }}>Black B.</th>
                  <th style={{ width: 74, textAlign: 'right' }}>Stone Wt</th>
                  <th style={{ width: 80, textAlign: 'right' }}>Net Wt</th>
                  <th style={{ width: 66, textAlign: 'right' }}>Purity</th>
                  <th style={{ width: 72, textAlign: 'right' }}>Wastage%</th>
                  <th style={{ width: 88, textAlign: 'right' }}>Fine+Wst</th>
                  {/* Bullion is quoted per ten grams, so that is what gets typed.
                      The stored rate stays per gram — see Rate10Cell. */}
                  <th style={{ width: 92, textAlign: 'right' }}>Rate/10Gm</th>
                  <th style={{ width: 100, textAlign: 'right' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r: any) => {
                  const i = r.__i
                  return (
                  <tr key={i}>
                    <td className="cell-del"
                      onClick={() => setLines((rs) => {
                        const next = rs.filter((_, ix) => ix !== i)
                        return next.length ? next : [blankLine()]
                      })}>
                      <Icon.close width={13} height={13} />
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                      <input list="purchase-items" value={r.item_name} placeholder="Item name…"
                        style={{ minWidth: 0, flex: 1 }}
                        onChange={(e) => {
                          const name = e.target.value
                          const match = (items.data || []).find((x: any) => x.name === name)
                          const mixed = name === MIXED_ITEM_NAME
                          const loose = match?.stock_mode === 'LOOSE_WT'
                          const counted = match?.stock_mode === 'LOOSE_QTY_WT'
                          setLine(i, {
                            item_name: name,
                            item_id: match?.id ?? null,
                            is_loose: loose ? 1 : 0,
                            is_counted_metal: counted ? 1 : 0,
                            // Beads have no touch. Seeding the group's purity
                            // onto one would price it off a metal basis and put
                            // its grams on the supplier's gold khata.
                            purity: loose ? 0 : (mixed ? r.purity : (match?.group_purity ?? r.purity)),
                          })
                          // Seed the wastage from the Wastage Master, but never
                          // over a figure already agreed with the supplier.
                          if (match?.id && !loose && !num(r.wastage_pct)) {
                            window.api.rateMaster.resolve({ itemId: match.id }).then((m: any) => {
                              if (num(m?.wastage_pct) > 0) setLine(i, { wastage_pct: m.wastage_pct })
                            })
                          }
                        }} />
                      {r.is_loose ? (
                        <span className="badge badge-ok" title="Added to this item's loose weight balance">
                          Loose wt
                        </span>
                      ) : r.is_counted_metal ? (
                        <span className="badge badge-gold"
                          title="Added to loose metal and tracked by both quantity and weight">
                          Loose qty+wt
                        </span>
                      ) : !r.item_id && r.item_name === MIXED_ITEM_NAME ? (
                        <span className="badge badge-warn"
                          title="Added to the metal pool; divide it into actual items later in Tag & Barcode">
                          Mixed · tag later
                        </span>
                      ) : null}
                      </div>
                    </td>
                    <N v={r.qty} on={(v) => setLine(i, { qty: v })} />
                    <N v={r.gross_wt} on={(v) => setLine(i, { gross_wt: v, net_wt: '' })}
                      onScale={(g) => setLine(i, { gross_wt: String(g), net_wt: '' })} />
                    <N v={r.black_beads} on={(v) => setLine(i, { black_beads: v, net_wt: '' })} />
                    <N v={r.stone_wt} on={(v) => setLine(i, { stone_wt: v, net_wt: '' })} />
                    <N v={r.net_wt} on={(v) => setLine(i, { net_wt: v })} />
                    <N v={r.purity} on={(v) => setLine(i, { purity: v })} />
                    <N v={r.wastage_pct} on={(v) => setLine(i, { wastage_pct: v })} />
                    <td><input className="right" readOnly value={r.fine_plus_wastage ? wt(r.fine_plus_wastage) : ''} /></td>
                    <Rate10Cell v={r.rate} on={(v) => setLine(i, { rate: v })} />
                    <td><input className="right" readOnly style={{ fontWeight: 600 }}
                      value={r.amount ? money(r.amount) : ''} /></td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* the video's "Balance Wgt" settlement strip */}
          <div className="row wrap" style={{ gap: 22, padding: '12px 16px', borderTop: '1px solid var(--line-soft)' }}>
            <W label="In — Gross" v={t.in_gross_wt} />
            <W label="In — Net" v={t.in_net_wt} />
            <W label="In — Fine" v={t.in_fine_wt} gold />
            {t.is_exchange && <>
              <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line)' }} />
              <W label="Out — Gross" v={t.out_gross_wt} />
              <W label="Out — Net" v={t.out_net_wt} />
              <W label="Out — Fine" v={t.out_fine_wt} gold />
              <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line)' }} />
              <W label="Balance Fine" v={t.balance_fine_wt} bold />
            </>}
          </div>
          <datalist id="purchase-items">
            <option value={MIXED_ITEM_NAME} />
            {(items.data || []).map((i: any) => <option key={i.id} value={i.name} />)}
          </datalist>
          <div className="hint" style={{ padding: '0 16px 12px' }}>
            For an assorted jewellery lot, choose “Mixed / Misc. Metal”, enter its total
            weight, purity and rate, then divide it into actual items later under Tag &amp;
            Barcode → From loose metal. Mani, fuli and other items sold loose should still
            use their own item master and loose-stock badge.
          </div>
          {mixedLines.length > 0 && (
            <div style={{ padding: '12px 16px', borderTop: '1px solid var(--line-soft)' }}>
              <div className="strong" style={{ marginBottom: 8 }}>Split mixed metal into loose items</div>
              {mixedLines.map(({ line, index }) => {
                const allocations = line.allocations || []
                const used = allocations.reduce((s: number, a: any) => s + num(a.gross_wt), 0)
                const available = Math.max(0, num(line.net_wt || line.gross_wt) - used)
                return <div key={index} style={{ marginBottom: 12, padding: 12, background: 'var(--surface-2)', borderRadius: 'var(--radius)' }}>
                  <div className="row wrap" style={{ gap: 12, marginBottom: 8 }}>
                    <span>{line.item_name} · {wt(line.net_wt || line.gross_wt)} g total</span>
                    <span className="badge badge-gold">{wt(used)} g allocated</span>
                    <span className="badge badge-ok">{wt(available)} g remains for tagging</span>
                    <button className="btn btn-sm" onClick={() => addAllocation(index)}
                      disabled={!looseItems.length}><Icon.plus /> Add loose item</button>
                  </div>
                  {allocations.map((a: any, j: number) => <div key={j} className="row wrap" style={{ gap: 8, marginBottom: 6 }}>
                    <Select value={String(a.item_id || '')} onChange={(v) => {
                      const item = looseItems.find((it: any) => String(it.id) === String(v))
                      patchAllocation(index, j, { item_id: v ? Number(v) : '', item_name: item?.name || '' })
                    }} options={[{ value: '', label: 'Choose loose item…' }, ...looseItems.map((it: any) => ({ value: String(it.id), label: it.name }))]} />
                    <Input className="right" inputMode="decimal" placeholder="Weight (g)" value={a.gross_wt}
                      onChange={(e) => patchAllocation(index, j, { gross_wt: e.target.value })} style={{ width: 140 }} />
                    <span className="muted">g</span>
                    <button className="btn btn-ghost btn-sm" title="Remove allocation" onClick={() =>
                      setLines((rows) => rows.map((row, i) => i !== index ? row : ({
                        ...row, allocations: (row.allocations || []).filter((_: any, k: number) => k !== j),
                      })))}><Icon.close /></button>
                  </div>)}
                  {!looseItems.length && <div className="hint">Create the items first and set Stock mode to “Loose — by weight”.</div>}
                </div>
              })}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 360px', gap: 14, alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><span className="card-title">Adjustments</span></div>
          <div className="card-body">
            <div className="form-grid cols-3">
              <Field label="Discount (₹)"><Input className="right" value={head.discount || ''}
                onChange={(e) => setHead({ ...head, discount: e.target.value })} /></Field>
              <Field label="Material Returned (₹)" hint="From the Material Out lines">
                <Input className="right" readOnly value={money(t.return_amount)} />
              </Field>
              <Field label="Sub Tax (₹)"><Input className="right" value={head.sub_tax || ''}
                onChange={(e) => setHead({ ...head, sub_tax: e.target.value })} /></Field>
              <Field label="GST %"><Input className="right" value={head.gst_pct} disabled={!!head.gst_not_required}
                onChange={(e) => setHead({ ...head, gst_pct: e.target.value })} /></Field>
              <Field label="TCS %"><Input className="right" value={head.tcs_pct || ''}
                onChange={(e) => setHead({ ...head, tcs_pct: e.target.value })} /></Field>
              <Field label="Paid Amount (₹)"><Input className="right" value={head.paid_amount || ''}
                onChange={(e) => setHead({ ...head, paid_amount: e.target.value })} /></Field>
              {/* Settling in metal instead of money: the supplier is handed
                  fine grams at an agreed rate, and that value comes off the
                  balance the way cash does. The grams go OUT of the loose pool
                  and onto the supplier's gold khata. */}
              <Field label="Paid in Fine (g)" hint="Fine metal handed to the supplier">
                <Input className="right" inputMode="decimal" value={head.paid_fine_wt || ''}
                  onChange={(e) => setHead({ ...head, paid_fine_wt: e.target.value })} />
              </Field>
              <Field label="Fine Rate (₹/10 g)">
                <Input className="right" inputMode="decimal"
                  value={num(head.paid_fine_rate) ? String(Math.round(num(head.paid_fine_rate) * 1000) / 100) : ''}
                  onChange={(e) => setHead({ ...head, paid_fine_rate: num(e.target.value) / 10 })} />
              </Field>
              <Field label="Fine Value (₹)">
                <Input className="right" readOnly value={t.paid_fine_amount ? money(t.paid_fine_amount) : ''} />
              </Field>
              <div className="span-3">
                <Check label="GST not required" checked={!!head.gst_not_required}
                  onChange={(b) => setHead({ ...head, gst_not_required: b ? 1 : 0 })} />
              </div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><span className="card-title">Summary</span></div>
          <div className="card-body">
            <div className="totals">
              <div className="total-row"><span className="k">Purchase Amount</span><span className="v num">{money(t.purchase_amount)}</span></div>
              {t.discount > 0 && <div className="total-row"><span className="k">Discount</span><span className="v num">− {money(t.discount)}</span></div>}
              {t.return_amount > 0 && (
                <div className="total-row"><span className="k">
                  {t.is_exchange ? 'Material returned' : 'Return'}
                </span><span className="v num">− {money(t.return_amount)}</span></div>
              )}
              {t.gst_amount > 0 && <div className="total-row"><span className="k">GST @ {t.gst_pct}%</span><span className="v num">{money(t.gst_amount)}</span></div>}
              <div className="total-row grand"><span className="k">Bill Amount</span><span className="v num">₹{money(t.bill_amount)}</span></div>
              {t.paid_amount > 0 && <div className="total-row credit"><span className="k">Paid</span><span className="v num">− {money(t.paid_amount)}</span></div>}
              {t.paid_fine_amount > 0 && (
                <div className="total-row credit"><span className="k">Paid in fine ({wt(t.paid_fine_wt)} g)</span>
                  <span className="v num">− {money(t.paid_fine_amount)}</span></div>
              )}
              <div className="total-row grand debit"><span className="k">Balance</span><span className="v num">₹{money(t.net_balance)}</span></div>
            </div>
            <div className="divider" />
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Fine weight in</span>
              <span className="small strong num gold">{wt(t.total_fine_wt)} g</span>
            </div>
            {t.paid_fine_wt > 0 && <>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">Paid in fine</span>
                <span className="small num">− {wt(t.paid_fine_wt)} g</span>
              </div>
              <div className="total-row grand debit">
                <span className="k">{t.fine_due_wt < 0 ? 'Fine due from supplier' : 'Balance Fine'}</span>
                <span className="v num">{wt(Math.abs(t.fine_due_wt))} g</span>
              </div>
            </>}
          </div>
        </div>
      </div>

      {head.id && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="card-head">
            <span className="card-title">Labels Tally</span>
            {tally.data && <TallyBadge t={tally.data} />}
            <span className="hint" style={{ marginLeft: 'auto' }}>
              Net weight bought on this invoice against the tagged pieces made from it
            </span>
          </div>
          <div className="card-body">
            {tally.loading || !tally.data ? <Loading /> : (
              <>
                <div className="row wrap" style={{ gap: 22, marginBottom: 12 }}>
                  <W label="Bought — Gross" v={tally.data.bought_gross} />
                  <W label="Bought — Net" v={tally.data.bought_net} />
                  <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line)' }} />
                  <W label={`Labelled — ${tally.data.tagged_pieces} pcs`} v={tally.data.tagged_net} gold />
                  {tally.data.sold_loose_net > 0 && (
                    <W label={`Sold untagged — ${tally.data.sold_loose_lines} lines`} v={tally.data.sold_loose_net} />
                  )}
                  <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line)' }} />
                  <W label={tally.data.pending_net >= 0 ? 'Still to label (net)' : 'Over the purchase (net)'}
                    v={Math.abs(tally.data.pending_net)} bold />
                  {Math.abs(num(tally.data.tally_adjustment_net)) > 0.0005 && (
                    <W label="Accepted difference (audit)" v={Math.abs(tally.data.tally_adjustment_net)} />
                  )}
                  <span className="spacer" />
                  <PrintPurchaseLabels tags={tally.data.tags} />
                  {tally.data.status === 'PENDING' && go && (
                    <button className="btn btn-primary" style={{ alignSelf: 'center' }}
                      onClick={() => go('tags', { purchaseId: head.id })}>
                      <Icon.tag /> Make labels from this purchase
                    </button>
                  )}
                  {(tally.data.status === 'PENDING' || tally.data.status === 'OVER') && (
                    <button className="btn" style={{ alignSelf: 'center' }} onClick={() => setTallyAsk(true)}>
                      <Icon.check /> Mark tallied
                    </button>
                  )}
                  {Math.abs(num(tally.data.tally_adjustment_net)) > 0.0005 && (
                    <button className="btn btn-ghost" style={{ alignSelf: 'center' }}
                      onClick={() => markCurrentTallied(false)}>
                      Undo tally adjustment
                    </button>
                  )}
                </div>
                {tally.data.status === 'NONE' ? (
                  <p className="small muted" style={{ margin: 0 }}>
                    Nothing on this invoice needs a label — loose weight-wise items are sold by the gram.
                  </p>
                ) : tally.data.tags?.length ? (
                  <div className="table-wrap" style={{ maxHeight: 220 }}>
                    <table className="data">
                      <thead><tr><th>Tag</th><th>Item</th><th className="r">Gross</th>
                        <th className="r">Net</th><th className="r">Purity</th><th className="r">Fine</th>
                        <th>Status</th><th>Date</th></tr></thead>
                      <tbody>
                        <Rows of={tally.data.tags}>{(x: any) => (
                          <tr key={x.id}>
                            <td className="mono strong">{x.tag}</td>
                            <td>{x.item_name}</td>
                            <td className="r num">{wt(x.gross_wt)}</td>
                            <td className="r num">{wt(x.net_wt)}</td>
                            <td className="r num">{x.purity}</td>
                            <td className="r num gold">{wt(x.final_wt)}</td>
                            <td><span className={`badge ${x.status === 'IN_STOCK' ? 'badge-ok' : 'badge-mute'}`}>
                              {x.status === 'IN_STOCK' ? 'In stock' : x.status.toLowerCase()}</span></td>
                            <td>{dmy(x.entry_date)}</td>
                          </tr>
                        )}</Rows>
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="small muted" style={{ margin: 0 }}>
                    No labels made from this purchase yet. The metal is still in the loose pool —
                    it can be sold by weight as it is (pick this invoice under "From Purchase" on
                    the bill line), or tagged from Tag &amp; Barcode → From loose metal.
                  </p>
                )}
                {tally.data.loose_sales?.length > 0 && (
                  <div className="table-wrap" style={{ maxHeight: 180, marginTop: 10 }}>
                    <table className="data">
                      <thead><tr><th>Bill</th><th>Date</th><th>Customer</th><th>Item</th>
                        <th className="r">Gross</th><th className="r">Net</th><th className="r">Purity</th></tr></thead>
                      <tbody>
                        <Rows of={tally.data.loose_sales}>{(x: any) => (
                          <tr key={x.id}>
                            <td className="mono strong">{x.bill_no}</td>
                            <td>{dmy(x.bill_date)}</td>
                            <td>{x.party_name || <span className="muted">Counter</span>}</td>
                            <td>{x.item_name} <span className="badge badge-mute">untagged</span></td>
                            <td className="r num">{wt(x.gross_wt)}</td>
                            <td className="r num">{wt(x.net_wt)}</td>
                            <td className="r num">{x.purity}</td>
                          </tr>
                        )}</Rows>
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div className="sticky-actions">
        <span className="spacer" />
        {head.id && <>
          <button className="btn" onClick={() => print(false)} disabled={busy || printing}
            title={printTitle}><Icon.print /> Print</button>
          <button className="btn" onClick={() => print(true)} disabled={busy || printing}
            title={printTitle}><Icon.download /> PDF</button>
          <button className="btn" onClick={whatsapp} disabled={busy || printing || sharing}
            title={shareTitle}>
            {sharing ? <span className="spinner" /> : <Icon.whatsapp />} WhatsApp
          </button>
        </>}
        {head.id && <button className="btn btn-danger" onClick={() => setConfirmDel(true)}><Icon.trash /> Delete</button>}
        <button className="btn" onClick={onDone}>Cancel</button>
        {go && (
          <button className="btn" onClick={() => save(true)} disabled={busy} title="Save this invoice and open Tag & Barcode with it preselected">
            <Icon.tag /> Save &amp; Make Labels
          </button>
        )}
        <button className="btn btn-primary" onClick={() => save(false)} disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon.save />} Save Purchase
        </button>
      </div>

      {confirmDel && (
        <Confirm title="Delete this purchase?" message="Stock and ledger postings will be reversed."
          onConfirm={remove} onCancel={() => setConfirmDel(false)} />
      )}

      {newSupp && (
        <QuickSupplier draft={newSupp} onClose={() => setNewSupp(null)}
          onSaved={async (id) => {
            setNewSupp(null)
            pickSupplier(await window.api.party.read({ id }))
          }} />
      )}
    </div>
  )
}

/** Minimal inline supplier create, so an invoice never stalls on a missing master. */
function QuickSupplier({ draft, onClose, onSaved }: {
  draft: any; onClose: () => void; onSaved: (id: number) => void
}) {
  const [f, setF] = useState(draft)
  const run = useAction()
  const save = async () => {
    if (!f.name.trim()) return run(async () => { throw new Error('Name is required') })
    const id = await run(
      () => window.api.party.save({
        party_type: 'SUPPLIER', name: f.name, mobile: f.mobile, whatsapp: f.mobile,
        city: f.city, gstin: f.gstin, address: f.address, state: 'Maharashtra',
        opening_balance: 0, opening_dr_cr: 'Cr', metals: [],
      }),
      'Supplier created'
    )
    if (id) onSaved(Number(id))
  }
  return (
    <Modal title="New Supplier" onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save}><Icon.save /> Save &amp; use</button></>}>
      <div className="form-grid cols-2">
        <Field label="Name" required className="span-2">
          <Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Mobile"><Input value={f.mobile} inputMode="numeric"
          onChange={(e) => setF({ ...f, mobile: e.target.value })} /></Field>
        <Field label="City"><Input value={f.city}
          onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <Field label="GSTIN" className="span-2"><Input className="mono" value={f.gstin}
          onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} /></Field>
        <Field label="Address" className="span-2"><Input value={f.address}
          onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}

function W({ label, v, gold, bold }: { label: string; v: any; gold?: boolean; bold?: boolean }) {
  return (
    <div>
      <div className="small muted">{label}</div>
      <div className={`num ${gold ? 'gold strong' : ''} ${bold ? 'strong' : ''}`}
        style={{ fontSize: bold ? 16 : 14 }}>{wt(v)} g</div>
    </div>
  )
}

function N({ v, on, onScale }: { v: any; on: (v: string) => void; onScale?: (g: number) => void }) {
  if (onScale) {
    return (
      <td>
        <div className="row" style={{ gap: 2 }}>
          <input className="right" inputMode="decimal" value={v ?? ''}
            style={{ minWidth: 0, flex: 1 }}
            onChange={(e) => { const t = e.target.value; if (t === '' || /^\d*\.?\d*$/.test(t)) on(t) }}
            {...scaleWeightProps(onScale, (e) => e.target.select())} />
          <ScaleButton compact onWeight={onScale} />
        </div>
      </td>
    )
  }
  return (
    <td>
      <input className="right" inputMode="decimal" value={v ?? ''}
        onChange={(e) => { const t = e.target.value; if (t === '' || /^\d*\.?\d*$/.test(t)) on(t) }}
        onFocus={(e) => e.target.select()} />
    </td>
  )
}
