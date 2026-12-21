import React, { useEffect, useState } from 'react'
import { Icon } from '../lib/icons'
import {
  Autocomplete, Empty, Field, Input, Loading, Modal, Segmented, useAction, useAsync,
} from '../lib/ui'
import { dmy, money, monthStartISO, toCsv, todayISO, wt } from '../lib/format'
import { num } from '../lib/calc'
import { Rows } from '../lib/rows'

/**
 * Sales and purchase returns.
 *
 * A return is a new dated document, never an edit of the original bill — once a
 * bill is printed and reported, unwinding it by deletion falsifies history. The
 * original stays exactly as it was; the return reverses stock, money and metal on
 * the day the goods actually came back.
 */
export default function Returns({ saleId }: { saleId?: number } = {}) {
  const [kind, setKind] = useState<'SALE' | 'PURCHASE'>('SALE')
  const [from, setFrom] = useState(monthStartISO())
  const [to, setTo] = useState(todayISO())
  // Opened from a bill in the Sales Register: the return starts on that bill.
  const [editing, setEditing] = useState<any>(() => (saleId ? { kind: 'SALE', saleId } : null))
  const [reconcilingId, setReconcilingId] = useState<number | null>(null)
  const run = useAction()
  const isSale = kind === 'SALE'
  const perms = useAsync(() => window.api.auth.permissions(), [])
  const isOwner = perms.data?.role === 'owner'

  const list = useAsync(
    () => (isSale
      ? window.api.saleReturn.list({ from, to })
      : window.api.purchaseReturn.list({ from, to })),
    [kind, from, to]
  )
  const rows = list.data || []
  const total = rows.reduce((s: number, r: any) => s + num(r.total_amount), 0)

  const remove = async (id: number) => {
    await run(() => (isSale
      ? window.api.saleReturn.remove({ id })
      : window.api.purchaseReturn.remove({ id })), 'Return deleted')
    list.reload()
  }

  const exportCsv = async () => {
    const csv = toCsv(
      ['Return No', 'Date', 'Party', 'Against', 'Reason', 'Goods', 'GST', 'Total'],
      rows.map((r: any) => [
        r.return_no, r.return_date, r.party_name,
        isSale ? r.against_bill_no : r.against_invoice_no,
        r.reason, r.goods_amount, r.gst_amount, r.total_amount,
      ])
    )
    await window.api.file.saveText({
      content: csv, suggestedName: `${isSale ? 'sales' : 'purchase'}-returns.csv`,
    })
  }

  return (
    <div>
      <div className="toolbar">
        <Segmented value={kind} onChange={(v) => setKind(v as any)}
          options={[
            { value: 'SALE', label: 'Sales Returns' },
            { value: 'PURCHASE', label: 'Purchase Returns' },
          ]} />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} />
        <span className="muted">to</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} />
        <span className="spacer" />
        {rows.length > 0 && (
          <button className="btn btn-sm" onClick={exportCsv}><Icon.download /> Export</button>
        )}
        <button className="btn btn-primary" onClick={() => setEditing({ kind })}>
          <Icon.plus /> New {isSale ? 'Sales' : 'Purchase'} Return
        </button>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">
            {isSale ? 'Goods Back from Customers' : 'Goods Back to Suppliers'}
          </span>
          <span className="badge badge-gold" style={{ marginLeft: 'auto' }}>₹{money(total)}</span>
        </div>
        <div className="card-body flush">
          {list.loading ? <Loading rows={4} /> : !rows.length ? (
            <Empty icon={Icon.back} title="No returns in this period">
              A return reverses stock, money and metal without touching the original bill.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Return No</th><th>Date</th><th>Party</th><th>Against</th><th>Reason</th>
                    <th className="r">Goods</th><th className="r">GST</th><th className="r">Total</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  <Rows of={rows}>{(r: any) => (
                    <tr key={r.id}>
                      <td className="mono strong">
                        {r.return_no}
                        {!isSale && !!r.needs_reconcile && (
                          <span className="badge badge-warn" style={{ marginLeft: 6 }}
                            title="Historical counted return weight or stock posting needs owner reconciliation">
                            Needs reconcile
                          </span>
                        )}
                      </td>
                      <td>{dmy(r.return_date)}</td>
                      <td>{r.party_name || <span className="muted">—</span>}</td>
                      <td className="mono small">
                        {(isSale ? r.against_bill_no : r.against_invoice_no) || '—'}
                      </td>
                      <td className="small muted">{r.reason || '—'}</td>
                      <td className="r num">{money(r.goods_amount)}</td>
                      <td className="r num">{money(r.gst_amount)}</td>
                      <td className="r num strong">₹{money(r.total_amount)}</td>
                      <td className="r">
                        {!isSale && !!r.needs_reconcile && isOwner && (
                          <button className="btn btn-sm" style={{ marginRight: 6 }}
                            onClick={() => setReconcilingId(r.id)}>
                            Reconcile
                          </button>
                        )}
                        <button className="btn btn-ghost btn-icon btn-sm" aria-label="Delete"
                          onClick={() => remove(r.id)}><Icon.trash /></button>
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
                <tfoot>
                  <tr><td colSpan={7}>Total</td><td className="r num">₹{money(total)}</td><td></td></tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <ReturnModal kind={editing.kind} saleId={editing.saleId} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); list.reload() }} />
      )}
      {reconcilingId !== null && (
        <ReconcileModal id={reconcilingId} onClose={() => setReconcilingId(null)}
          onReconciled={() => { setReconcilingId(null); list.reload() }} />
      )}
    </div>
  )
}

const blankLine = () => ({
  tag: '', tag_stock_id: null as number | null, item_id: null as number | null,
  item_name: '', qty: '', gross_wt: '', stone_wt: '', net_wt: '', purity: '', wastage_pct: '',
  rate_per_gm: '', mkg_per_gm: '',
  is_counted_metal: false, orig_qty: 0, orig_gross_wt: 0, orig_stone_wt: 0, orig_net_wt: 0,
})
const r3 = (v: number) => Math.round(v * 1000) / 1000

function ReturnModal({ kind, saleId, onClose, onSaved }: {
  kind: 'SALE' | 'PURCHASE'; saleId?: number; onClose: () => void; onSaved: () => void
}) {
  const isSale = kind === 'SALE'
  const [f, setF] = useState<any>({
    return_date: todayISO(), party_id: null, party_name: '', metal: 'Gold',
    against_sale_id: null, against_bill_no: '', against_purchase_id: null,
    against_invoice_no: '', reason: '', gst_pct: 3,
    refund_cash: '', refund_bank: '', refund_amount: '', received_amount: '',
  })
  const [lines, setLines] = useState<any[]>([blankLine()])
  const run = useAction()

  const setLine = (i: number, patch: any) =>
    setLines((rs) => {
      const next = rs.map((r, ix) => {
        if (ix !== i) return r
        const updated = { ...r, ...patch }
        if (patch.qty !== undefined && r.is_counted_metal && r.orig_qty > 0) {
          const k = Math.max(0, num(patch.qty)) / r.orig_qty
          updated.gross_wt = r3(r.orig_gross_wt * k)
          updated.stone_wt = r3(r.orig_stone_wt * k)
          updated.net_wt = r3(r.orig_net_wt * k)
        } else if (
          !r.is_counted_metal && !r.tag_stock_id &&
          patch.net_wt === undefined &&
          (patch.gross_wt !== undefined || patch.stone_wt !== undefined)
        ) {
          updated.net_wt = updated.gross_wt === '' && updated.stone_wt === ''
            ? ''
            : r3(Math.max(0, num(updated.gross_wt) - num(updated.stone_wt)))
        }
        return updated
      })
      const last = next[next.length - 1]
      if (last && (last.item_name || num(last.gross_wt) > 0)) next.push(blankLine())
      return next
    })

  /** Pull the lines straight off the original bill so nothing is retyped. */
  const pullBill = async (bill: any) => {
    const s = isSale
      ? await window.api.sale.read({ id: bill.id })
      : await window.api.purchase.read({ id: bill.id })
    if (!s) return
    const srcItems = isSale
      ? (s.items || [])
      : (s.items || []).filter((l: any) => l.direction !== 'OUT')
    setF((x: any) => ({
      ...x,
      party_id: s.party_id, party_name: s.party_name,
      gst_pct: s.gst_pct ?? 3,
      refund_cash: '', refund_bank: '', refund_amount: '', received_amount: '',
      ...(isSale
        ? { against_sale_id: s.id, against_bill_no: s.bill_no }
        : { against_purchase_id: s.id, against_invoice_no: s.invoice_no, metal: s.metal || x.metal || 'Gold' }),
    }))
    setLines([
      ...srcItems.map((l: any) => ({
        tag: l.tag || '', tag_stock_id: l.tag_stock_id ?? null, item_id: l.item_id ?? null,
        item_name: l.item_name, qty: l.qty, gross_wt: l.gross_wt, stone_wt: l.stone_wt,
        net_wt: l.net_wt, purity: l.purity, wastage_pct: l.wastage_pct ?? 0,
        rate_per_gm: l.rate_per_gm ?? l.rate ?? 0, mkg_per_gm: l.mkg_per_gm ?? 0,
        is_counted_metal: Boolean(l.is_counted_metal),
        orig_qty: num(l.qty), orig_gross_wt: num(l.gross_wt),
        orig_stone_wt: num(l.stone_wt), orig_net_wt: num(l.net_wt),
        // The bill line this row came from — two lines of the same item can then
        // come back separately, each against its own price.
        ...(isSale ? { sale_line_no: l.line_no } : { purchase_line_no: l.line_no }),
      })),
      blankLine(),
    ])
  }

  useEffect(() => {
    if (saleId && isSale) pullBill({ id: saleId })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleId])

  const filled = lines.filter((l) => num(l.gross_wt) > 0 || num(l.qty) > 0)

  // Linked sales returns and all purchase returns are valued by the server
  // (discounts, GST, weightwise metal, cumulative counted weights, purity & rate basis)
  // so the screen shows exactly what save will post.
  const linked = isSale && !!f.against_sale_id
  const linkedPurchase = !isSale && !!f.against_purchase_id
  const serverQuoted = linked || !isSale
  const [quoteState, setQuoteState] = useState<{ key: string; data: any; err: string }>({
    key: '', data: null, err: '',
  })
  const quoteKey = serverQuoted
    ? JSON.stringify([kind, f.against_sale_id, f.against_purchase_id, f.party_id, f.metal, f.gst_pct, f.id ?? null, filled])
    : ''
  useEffect(() => {
    if (!serverQuoted || !filled.length) {
      setQuoteState({ key: '', data: null, err: '' })
      return
    }
    const targetKey = quoteKey
    let live = true
    const t = setTimeout(() => {
      const req = isSale
        ? window.api.saleReturn.quote({ head: f, items: filled })
        : window.api.purchaseReturn.quote({ head: f, items: filled })
      req
        .then((q: any) => { if (live) setQuoteState({ key: targetKey, data: q, err: '' }) })
        .catch((e: any) => { if (live) setQuoteState({ key: targetKey, data: null, err: e?.message || String(e) }) })
    }, 250)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey])
  const quoteFresh = serverQuoted && filled.length > 0 && quoteState.key === quoteKey
  const quote = quoteFresh ? quoteState.data : null
  const quoteErr = quoteFresh ? quoteState.err : ''
  const canSave = !serverQuoted || !filled.length || (quoteFresh && !!quote && !quoteErr)
  const quoteFor = new Map<any, any>(quote ? filled.map((l, k) => [l, quote.lines[k]]) : [])

  const localGoods = filled.reduce((s, l) => s + num(l.net_wt || l.gross_wt) * num(l.rate_per_gm), 0)
  const localMaking = isSale
    ? filled.reduce((s, l) => s + num(l.net_wt || l.gross_wt) * num(l.mkg_per_gm), 0)
    : 0
  const goods = serverQuoted ? num(quote?.goods_amount) : localGoods
  const making = serverQuoted ? num(quote?.making_amount) : localMaking
  const billAmt = goods + making
  const gst = serverQuoted ? num(quote?.gst_amount) : billAmt * (num(f.gst_pct) / 100)
  const totalAmt = serverQuoted ? num(quote?.total_amount) : billAmt + gst

  const save = async () => {
    if (!f.party_id && !(isSale && f.against_sale_id)) return run(async () => { throw new Error('Select a party') })
    if (!filled.length) return run(async () => { throw new Error('Add at least one line') })
    if (!canSave) return run(async () => { throw new Error(quoteErr || 'Waiting for the return value from the server') })
    const payload = { head: f, items: filled }
    const ok = await run(() => (isSale
      ? window.api.saleReturn.save(payload)
      : window.api.purchaseReturn.save(payload)), 'Return saved')
    if (ok !== undefined) onSaved()
  }

  return (
    <Modal wide title={isSale ? 'New Sales Return' : 'New Purchase Return'} onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save}
          disabled={filled.length > 0 && !canSave}
          title={filled.length > 0 && !canSave ? (quoteErr || 'Waiting for the return value from the server') : undefined}>
          <Icon.save /> Save Return</button></>}>
      <p className="small muted" style={{ marginBottom: 12 }}>
        The original bill is not changed. This creates a separate document dated when the
        goods came back, and reverses stock, money and metal from that day.
      </p>

      <div className="form-grid cols-3">
        <Field label={isSale ? 'Against bill (optional)' : 'Against invoice (optional)'}
          className="span-2" hint="Pick the original to pull its lines in — or leave blank and enter them by hand.">
          <Autocomplete value={isSale ? f.against_bill_no : f.against_invoice_no}
            placeholder="Search bill number or party…"
            onText={(t) => setF(isSale ? { ...f, against_bill_no: t } : { ...f, against_invoice_no: t })}
            onPick={pullBill}
            fetch={(q) => (isSale
              ? window.api.sale.list({ search: q })
              : window.api.purchase.list({ search: q }))}
            render={(b: any) => (
              <span><b>{b.bill_no || b.invoice_no}</b>
                <span className="muted"> · {b.party_name} · ₹{money(b.total_amount ?? b.bill_amount)}</span>
              </span>
            )} />
        </Field>
        <Field label="Return date">
          <Input type="date" value={f.return_date}
            onChange={(e) => setF({ ...f, return_date: e.target.value })} />
        </Field>

        <Field label="Party" required className="span-2">
          <Autocomplete value={f.party_name} placeholder="Customer or supplier…"
            onText={(t) => setF({ ...f, party_name: t, party_id: null })}
            onPick={(p: any) => setF({ ...f, party_id: p.id, party_name: p.name })}
            fetch={(q) => window.api.party.list({
              type: isSale ? 'CUSTOMER' : 'SUPPLIER', search: q,
            })}
            render={(p: any) => <span><b>{p.name}</b><span className="muted"> · {p.mobile || p.area || ''}</span></span>} />
        </Field>
        <Field label="Reason">
          <Input value={f.reason} placeholder="Wrong size, short purity…"
            onChange={(e) => setF({ ...f, reason: e.target.value })} />
        </Field>
      </div>

      <div className="table-wrap" style={{ marginTop: 12 }}>
        <table className="grid-edit">
          <thead>
            <tr>
              <th style={{ width: 28 }}></th>
              <th style={{ minWidth: 140 }}>Item</th>
              <th style={{ width: 56, textAlign: 'right' }} title="Pieces — for coins and other counted items">Pcs</th>
              <th style={{ width: 78, textAlign: 'right' }}>Gross Wt</th>
              <th style={{ width: 78, textAlign: 'right' }}>Stone</th>
              <th style={{ width: 78, textAlign: 'right' }}>Net Wt</th>
              <th style={{ width: 72, textAlign: 'right' }}>Purity %</th>
              <th style={{ width: 88, textAlign: 'right' }}>Rate (₹/g)</th>
              {isSale && <th style={{ width: 82, textAlign: 'right' }}>Mkg/Gm</th>}
              <th style={{ width: 100, textAlign: 'right' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const net = num(l.net_wt) || Math.max(0, num(l.gross_wt) - num(l.stone_wt))
              const q = quoteFor.get(l)
              const amt = serverQuoted
                ? (q ? num(q.goods) + num(q.making) : 0)
                : net * num(l.rate_per_gm) + (isSale ? net * num(l.mkg_per_gm) : 0)
              const tagLocked = !!l.tag_stock_id
              const countedLocked = (linked || linkedPurchase) && !!l.is_counted_metal && l.orig_qty > 0
              const wtReadOnly = tagLocked || countedLocked
              const wtTitle = countedLocked
                ? 'Calculated from piece count'
                : tagLocked ? 'Tagged piece comes back whole' : undefined
              const normWt = (field: 'gross_wt' | 'stone_wt' | 'net_wt') => {
                if (wtReadOnly || l[field] === '' || l[field] == null) return
                setLine(i, { [field]: r3(Math.max(0, num(l[field]))) })
              }
              return (
                <tr key={i}>
                  <td className="cell-del"
                    onClick={() => setLines((rs) => rs.length > 1 ? rs.filter((_, ix) => ix !== i) : rs)}>
                    <Icon.close width={13} height={13} />
                  </td>
                  <td><input value={l.item_name}
                    onChange={(e) => setLine(i, { item_name: e.target.value })} /></td>
                  <td><input className="right" value={l.qty ?? ''} readOnly={tagLocked}
                    title={tagLocked ? 'Tagged piece comes back whole' : 'Pieces coming back (coins and other counted items)'}
                    onChange={(e) => setLine(i, { qty: e.target.value })} /></td>
                  <td><input className="right" readOnly={wtReadOnly} title={wtTitle}
                    value={(linked || linkedPurchase) && q && l.is_counted_metal ? q.gross_wt : l.gross_wt}
                    onBlur={() => normWt('gross_wt')}
                    onChange={(e) => setLine(i, { gross_wt: e.target.value })} /></td>
                  <td><input className="right" readOnly={wtReadOnly} title={wtTitle}
                    value={(linked || linkedPurchase) && q && l.is_counted_metal ? (q.stone_wt ?? l.stone_wt) : l.stone_wt}
                    onBlur={() => normWt('stone_wt')}
                    onChange={(e) => setLine(i, { stone_wt: e.target.value })} /></td>
                  <td><input className="right" readOnly={wtReadOnly} title={wtTitle}
                    value={(linked || linkedPurchase) && q && l.is_counted_metal ? q.net_wt : l.net_wt}
                    onBlur={() => normWt('net_wt')}
                    onChange={(e) => setLine(i, { net_wt: e.target.value })} /></td>
                  <td><input className="right" readOnly={countedLocked}
                    title={countedLocked ? 'Taken from the original bill' : undefined}
                    value={(linked || linkedPurchase) && q && l.is_counted_metal ? q.purity : l.purity}
                    onChange={(e) => setLine(i, { purity: e.target.value })} /></td>
                  <td><input className="right" value={l.rate_per_gm} readOnly={linked}
                    title={linked ? 'Taken from the original bill' : undefined}
                    onChange={(e) => setLine(i, { rate_per_gm: e.target.value })} /></td>
                  {isSale && (
                    <td><input className="right" value={l.mkg_per_gm} readOnly={linked}
                      title={linked ? 'Taken from the original bill' : undefined}
                      onChange={(e) => setLine(i, { mkg_per_gm: e.target.value })} /></td>
                  )}
                  <td><input className="right" readOnly style={{ fontWeight: 600 }}
                    value={amt ? money(amt) : ''} /></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="row wrap" style={{ gap: 16, marginTop: 14, alignItems: 'flex-end' }}>
        <Field label="GST %">
          <Input className="right" style={{ width: 80 }} value={linked ? (quote?.gst_pct ?? '') : f.gst_pct}
            readOnly={linked} onChange={(e) => setF({ ...f, gst_pct: e.target.value })} />
        </Field>
        {isSale ? (
          <>
            <Field label="Cash refund"
              hint={linked && quote
                ? `Up to ₹${money(quote.max_refund_cash)} (cash received on this bill).`
                : 'Cash paid back from the drawer.'}>
              <Input className="right" style={{ width: 120 }}
                value={f.refund_cash}
                onChange={(e) => setF({ ...f, refund_cash: e.target.value })} />
            </Field>
            <Field label="Bank / UPI refund"
              hint={linked && quote
                ? `Up to ₹${money(quote.max_refund_bank)} (bank/UPI received on this bill).`
                : 'Refund sent by UPI, card, or bank transfer.'}>
              <Input className="right" style={{ width: 120 }}
                value={f.refund_bank}
                onChange={(e) => setF({ ...f, refund_bank: e.target.value })} />
            </Field>
          </>
        ) : (
          <Field label="Cash taken back"
            hint="Leave blank to adjust against the khata instead.">
            <Input className="right" style={{ width: 120 }}
              value={f.received_amount}
              onChange={(e) => setF({ ...f, received_amount: e.target.value })} />
          </Field>
        )}
        <span className="spacer" style={{ marginLeft: 'auto' }} />
        <div className="right">
          <div className="small muted">Goods ₹{money(goods)}{isSale && making > 0 ? ` · Making ₹${money(making)}` : ''}</div>
          <div className="small muted">GST ₹{money(gst)}</div>
          {linked && quote && quote.fine_back > 0 && goods === 0 && (
            <div className="small muted">Metal back to khata {wt(quote.fine_back)} g fine</div>
          )}
          {!isSale && quote && quote.fine_out > 0 && (
            <div className="small muted">Metal out {wt(quote.fine_out)} g fine ({quote.metal})</div>
          )}
          {isSale && (
            <div className="small muted">
              {f.party_id
                ? 'Unrefunded credit stays on the customer\'s khata.'
                : 'Walk-in return: refund in full across cash and/or bank.'}
            </div>
          )}
          {serverQuoted && quoteErr && <div className="small" style={{ color: 'var(--danger, #b42318)' }}>{quoteErr}</div>}
          <div className="strong" style={{ fontSize: 16 }}>
            {isSale ? 'Credit to customer' : 'Debit to supplier'} ₹{money(totalAmt)}
          </div>
        </div>
      </div>
    </Modal>
  )
}

type SettlementDraft = {
  mode: '' | 'SUPPLIER' | 'CASH' | 'BANK'
  party_id: number | null
  party_name: string
  settlement_date: string
}

function ReconcileModal({ id, onClose, onReconciled }: {
  id: number; onClose: () => void; onReconciled: () => void
}) {
  const [picks, setPicks] = useState<Record<string, number>>({})
  const [ambiguousCatalog, setAmbiguousCatalog] = useState<Record<string, any>>({})
  const [settlements, setSettlements] = useState<Record<number, SettlementDraft>>({})
  const [planState, setPlanState] = useState<{ key: string; data: any; err: string }>({
    key: '', data: null, err: '',
  })
  const run = useAction()

  const attributions = Object.entries(picks)
    .filter(([, pLineNo]) => pLineNo > 0)
    .map(([key, pLineNo]) => {
      const [rid, lno] = key.split(':')
      return { return_id: Number(rid), line_no: Number(lno), purchase_line_no: pLineNo }
    })

  const settlementPayload = Object.entries(settlements)
    .filter(([, s]) => s.mode !== '')
    .map(([rid, s]) => ({
      return_id: Number(rid),
      mode: s.mode,
      party_id: s.mode === 'SUPPLIER' ? s.party_id : null,
      settlement_date: s.mode === 'CASH' || s.mode === 'BANK' ? s.settlement_date : '',
    }))

  const planKey = JSON.stringify({ id, attributions, settlementPayload })
  useEffect(() => {
    const targetKey = planKey
    let live = true
    window.api.purchaseReturn.reconcilePlan({ id, attributions, settlements: settlementPayload })
      .then((res: any) => {
        if (!live) return
        setPlanState({ key: targetKey, data: res, err: '' })
        setAmbiguousCatalog((prev) => {
          const next = { ...prev }
          for (const a of (res.ambiguous_lines || [])) {
            next[`${a.return_id}:${a.line_no}`] = a
          }
          return next
        })
        if ((res.settlement_needed || []).length > 0) {
          setSettlements((prev) => {
            let changed = false
            const next = { ...prev }
            for (const s of res.settlement_needed) {
              if (!next[s.return_id]) {
                changed = true
                next[s.return_id] = {
                  mode: s.existing_settlement?.mode || '',
                  party_id: s.suggested_party_id || null,
                  party_name: s.suggested_party_name || '',
                  settlement_date: s.existing_settlement?.settlement_date || todayISO(),
                }
              }
            }
            return changed ? next : prev
          })
        }
      })
      .catch((e: any) => {
        if (live) setPlanState((prev) => ({ key: targetKey, data: prev.data, err: e?.message || String(e) }))
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey])

  const planFresh = planState.key === planKey
  const plan = planState.data
  const err = planState.err
  const allAmbiguous = Object.values(ambiguousCatalog)
  const unresolvedCount = (plan?.ambiguous_lines || []).length
  const lockedAffected = (plan?.affected || []).filter((a: any) => !!a.is_locked)
  const neededSettlements = plan?.settlement_needed || []
  const lockedSettlements = neededSettlements.filter((s: any) => !!s.settlement_date_locked)
  const allSettled = neededSettlements.every((s: any) => {
    const c = settlements[s.return_id]
    if (!c || !c.mode) return false
    if (c.mode === 'SUPPLIER') return Number(c.party_id) > 0
    return /^\d{4}-\d{2}-\d{2}$/.test(String(c.settlement_date || ''))
  })
  const canConfirm = planFresh && !!plan && !err && !plan.validation_error &&
    unresolvedCount === 0 && lockedAffected.length === 0 && lockedSettlements.length === 0 && allSettled

  const patchSettlement = (returnId: number, patch: Partial<SettlementDraft>) => {
    setSettlements((prev) => ({
      ...prev,
      [returnId]: {
        mode: '',
        party_id: null,
        party_name: '',
        settlement_date: todayISO(),
        ...prev[returnId],
        ...patch,
      },
    }))
  }

  const confirm = async () => {
    if (!canConfirm) return
    const res = await run(
      () => window.api.purchaseReturn.reconcile({ id, attributions, settlements: settlementPayload }),
      'Purchase return reconciled'
    )
    if (res !== undefined) onReconciled()
  }

  return (
    <Modal title={`Reconcile ${plan?.return_no || 'Purchase Return'}`} onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!canConfirm} onClick={confirm}>
          Reconcile &amp; Rebuild
        </button></>}>
      {!plan && !err ? <Loading rows={3} /> : !plan && err ? (
        <div className="small" style={{ color: 'var(--danger, #b42318)' }}>{err}</div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          <p className="small muted" style={{ margin: 0 }}>
            This rebuilds the affected historical return sequence in return order and removes any duplicate
            untagged pool deduction without touching unrelated purchase lines.
          </p>

          {!planFresh && (
            <div className="small muted">Updating preview for current selection…</div>
          )}

          {allAmbiguous.length > 0 && (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="strong small">Assign original purchase line</div>
              {allAmbiguous.map((a: any) => {
                const k = `${a.return_id}:${a.line_no}`
                return (
                  <Field key={k} label={`${a.return_no} (${dmy(a.return_date)}) · line ${a.line_no}: ${a.item_name} (${a.qty} pc, ${wt(a.net_wt)} g)`}>
                    <select className="input" value={picks[k] || ''}
                      onChange={(e) => setPicks((prev) => ({ ...prev, [k]: Number(e.target.value) || 0 }))}>
                      <option value="">Select original purchase line…</option>
                      {(a.candidates || []).map((c: any) => (
                        <option key={c.purchase_line_no} value={c.purchase_line_no}>
                          Line #{c.purchase_line_no} · {c.item_name} · {c.qty} pc · {wt(c.net_wt)} g @ {c.purity}% (₹{money(c.rate)}/g)
                        </option>
                      ))}
                    </select>
                  </Field>
                )
              })}
            </div>
          )}

          <div>
            <div className="strong small" style={{ marginBottom: 6 }}>
              Debit notes rebuilt ({(plan.affected || []).length})
            </div>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>Return No</th><th>Date</th><th>Status</th></tr>
                </thead>
                <tbody>
                  <Rows of={plan.affected || []}>{(a: any) => (
                    <tr key={a.id}>
                      <td className="mono strong">{a.return_no}</td>
                      <td>{dmy(a.return_date)}</td>
                      <td>
                        {a.is_locked
                          ? <span className="badge badge-warn">Closed in Daily Closing</span>
                          : a.has_locked_settlement
                            ? <span className="badge badge-warn">Settlement closed ({(a.locked_settlement_dates || []).map(dmy).join(', ')})</span>
                            : a.needs_reconcile
                              ? <span className="badge badge-warn">Needs reconcile</span>
                              : <span className="muted small">Coupled · Open</span>}
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
              </table>
            </div>
          </div>

          {neededSettlements.length > 0 && (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="strong small">Settle cash difference on return without supplier account</div>
              {neededSettlements.map((s: any) => {
                const draft = settlements[s.return_id] || {
                  mode: '', party_id: s.suggested_party_id || null,
                  party_name: s.suggested_party_name || '', settlement_date: todayISO(),
                }
                const excess = s.difference > 0
                return (
                  <div key={s.return_id} style={{ border: '1px solid var(--border, #e2e2e2)', borderRadius: 8, padding: 10, display: 'grid', gap: 10 }}>
                    <div className="small">
                      <span className="mono strong">{s.return_no}</span>: original cash taken back{' '}
                      <b>₹{money(s.received_amount)}</b> vs corrected total <b>₹{money(s.corrected_total)}</b>.{' '}
                      Record how the <b>₹{money(Math.abs(s.difference))}</b> {excess ? 'excess cash taken' : 'shortfall'} is settled
                      (the ₹{money(s.received_amount)} cash taken back stays preserved on the note):
                    </div>
                    <Segmented
                      value={draft.mode}
                      onChange={(v) => patchSettlement(s.return_id, { mode: v as SettlementDraft['mode'] })}
                      options={[
                        { value: 'SUPPLIER', label: 'Supplier Khata' },
                        { value: 'CASH', label: excess ? 'Cash Refund' : 'Cash Receipt' },
                        { value: 'BANK', label: excess ? 'Bank / UPI Refund' : 'Bank / UPI Receipt' },
                      ]}
                    />
                    {draft.mode === 'SUPPLIER' && (
                      <Field label="Supplier account" required>
                        <Autocomplete value={draft.party_name} placeholder="Select supplier…"
                          onText={(t) => patchSettlement(s.return_id, { party_name: t, party_id: null })}
                          onPick={(p: any) => patchSettlement(s.return_id, { party_id: p.id, party_name: p.name })}
                          fetch={(q) => window.api.party.list({ type: 'SUPPLIER', search: q })}
                          render={(p: any) => <span><b>{p.name}</b><span className="muted"> · {p.mobile || p.area || ''}</span></span>} />
                      </Field>
                    )}
                    {(draft.mode === 'CASH' || draft.mode === 'BANK') && (
                      <Field label="Settlement date"
                        hint={excess ? 'Date the difference is paid back to the supplier.' : 'Date the balance is received.'}>
                        <Input type="date" value={draft.settlement_date} style={{ width: 170 }}
                          onChange={(e) => patchSettlement(s.return_id, { settlement_date: e.target.value })} />
                      </Field>
                    )}
                    {!!s.existing_settlement_locked && !!s.preserving_existing_settlement && !s.settlement_date_locked && (
                      <div className="small muted">
                        Existing settlement on {dmy(s.existing_settlement_date)} is closed in Daily Closing and will be kept intact. Reopen {dmy(s.existing_settlement_date)} first to change it.
                      </div>
                    )}
                    {!!s.settlement_date_locked && (
                      <div className="small" style={{ color: 'var(--danger, #b42318)' }}>
                        {s.will_replace_locked_settlement
                          ? `Existing settlement on ${dmy(s.existing_settlement_date || (s.locked_settlement_dates || [])[0])} is closed in Daily Closing. Keep it intact or reopen that closing first.`
                          : 'Settlement date is closed in Daily Closing. Pick an open date or reopen it first.'}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {(err || plan.validation_error) && (
            <div className="small" style={{ color: 'var(--danger, #b42318)' }}>{err || plan.validation_error}</div>
          )}
          {lockedAffected.length > 0 && (
            <div className="small" style={{ color: 'var(--danger, #b42318)' }}>
              Reopen the closed Daily Closing date(s) first before reconciling.
            </div>
          )}
          {unresolvedCount > 0 && (
            <div className="small muted">
              Select the original purchase line for each listed return row to continue.
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
