import React, { useState } from 'react'
import { Icon } from '../lib/icons'
import { Autocomplete, Confirm, Empty, Field, Input, Modal, Segmented, useAction, useAsync, useDebounced } from '../lib/ui'
import { dmy, drcr, money, todayISO, wt } from '../lib/format'
import { Pagination } from '../lib/inventory'
import { printSellerSlip } from '../lib/printing'
import { Rows } from '../lib/rows'

/**
 * Sellers' Goods — pieces another jeweller takes to sell from their own shop.
 * What sells is billed to them; what does not comes back.
 */

type Party = { id: number; name: string; mobile?: string }
type Piece = { id: number; tag: string; item_name: string; net_wt: number; gross_wt: number; purity: number }
type Draft = { party: Party | null; name: string; mobile: string; pieces: Piece[]; due_date: string; remarks: string }

const blank = (party: Party | null = null): Draft => ({ party, name: '', mobile: '', pieces: [], due_date: '', remarks: '' })
const STATUS: Record<string, [string, string]> = {
  OUT: ['With seller', 'badge-gold'], SOLD: ['Sold', 'badge-info'], RETURNED: ['Returned', 'badge-ok'],
}
const fetchSellers = async (q: string): Promise<Party[]> =>
  ((await window.api.party.list({ type: 'ALL', search: q })) as any[])
    .filter((p) => p.party_type === 'CUSTOMER' || p.party_type === 'SUPPLIER').slice(0, 20)
const findPieces = async (search: string): Promise<Piece[]> =>
  (await window.api.tagStock.page({ search, status: 'IN_STOCK', availability: 'AVAILABLE', page: 1, pageSize: 20 })).rows

export default function SellerGoods({ go }: { go: (n: string, p?: any) => void }) {
  const run = useAction()
  const [status, setStatus] = useState('OPEN')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [seller, setSeller] = useState<Party | null>(null)
  const q = useDebounced(search, 250)
  const sellers = useAsync(() => window.api.sellerGoods.summary(), [])
  const slips = useAsync(
    () => window.api.sellerGoods.list({ status, party_id: seller?.id, search: q, page }), [status, seller?.id, q, page])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const reload = () => { sellers.reload(); slips.reload() }

  const rows: any[] = sellers.data || []
  const slipRows: any[] = slips.data?.rows || []
  const error = sellers.error || slips.error

  return (
    <div className="content-narrow">
      {error && <div className="danger small" role="alert" style={{ marginBottom: 8 }}>{error} <button className="btn btn-sm" onClick={reload}>Retry</button></div>}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <span className="card-title">Sellers</span>
          <span className="spacer" />
          <button className="btn btn-primary btn-sm" onClick={() => setDraft(blank())}><Icon.plus /> Give Goods</button>
        </div>
        <div className="card-body">
          {!sellers.loading && !rows.length ? <Empty icon={Icon.users} title="No goods given to any seller yet" /> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Seller</th><th className="r">With them</th><th className="r">Net weight</th><th className="r">Overdue</th>
                  <th className="r">Sold</th><th className="r">Returned</th><th className="r">Money due</th><th></th></tr></thead>
                <tbody>
                  <Rows of={rows}>{(r) => {
                    const bal = drcr(r.balance)
                    const party = { id: r.party_id, name: r.party_name, mobile: r.mobile }
                    return (
                      <tr key={r.party_id}>
                        <td><span className="strong">{r.party_name}</span> <span className="muted small">{r.mobile}</span></td>
                        <td className="r num strong">{r.out_pcs} pcs</td>
                        <td className="r num">{r.metals.map((m: any) => <div key={m.metal}>{m.metal} {wt(m.net_wt)} g</div>)}</td>
                        <td className="r num">{r.overdue_pcs > 0 ? <span className="danger strong">{r.overdue_pcs}</span> : <span className="muted">—</span>}</td>
                        <td className="r num">{r.sold_pcs}</td>
                        <td className="r num">{r.returned_pcs}</td>
                        <td className="r num">₹{money(Math.abs(r.balance))}{r.balance ? ` ${bal.side}` : ''}</td>
                        <td className="r" style={{ whiteSpace: 'nowrap' }}>
                          <button className="btn btn-ghost btn-sm" onClick={() => { setSeller(party); setStatus('ALL'); setPage(1) }}>Slips</button>{' '}
                          <button className="btn btn-sm" onClick={() => setDraft(blank(party))}>Give more</button>
                        </td>
                      </tr>
                    )
                  }}</Rows>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><span className="card-title">Slips</span></div>
        <div className="card-body">
          <div className="toolbar" style={{ marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
            <Segmented value={status} onChange={(v) => { setStatus(v); setPage(1) }}
              options={[{ value: 'OPEN', label: 'Open' }, { value: 'CLOSED', label: 'Settled' }, { value: 'ALL', label: 'All' }]} />
            <div className="search-box" style={{ maxWidth: 300 }}>
              <Icon.search />
              <input className="input" placeholder="Search seller, slip, tag, item…" value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
            </div>
            {seller && <button className="btn btn-sm" onClick={() => { setSeller(null); setPage(1) }}>{seller.name} <Icon.close width={12} height={12} /></button>}
          </div>
          {!slips.loading && !slipRows.length ? <Empty icon={Icon.order} title="No slips" /> : (
            <>
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Slip</th><th>Date</th><th>Seller</th><th className="r">Given</th><th className="r">With them</th>
                    <th className="r">Sold</th><th className="r">Returned</th><th>Return by</th><th></th></tr></thead>
                  <tbody>
                    <Rows of={slipRows}>{(s) => (
                      <tr key={s.id}>
                        <td className="mono strong">{s.slip_no}</td>
                        <td>{dmy(s.issue_date)}</td>
                        <td>{s.party_name}</td>
                        <td className="r num">{s.pcs}</td>
                        <td className="r num strong">{s.out_pcs}</td>
                        <td className="r num">{s.sold_pcs}</td>
                        <td className="r num">{s.returned_pcs}</td>
                        <td>{s.due_date ? <span className={s.overdue ? 'danger strong' : ''}>{dmy(s.due_date)}{s.overdue ? ' · overdue' : ''}</span> : <span className="muted">—</span>}</td>
                        <td className="r"><button className="btn btn-sm" onClick={() => setOpenId(s.id)}>{s.out_pcs ? 'Return / Sold' : 'View'}</button></td>
                      </tr>
                    )}</Rows>
                  </tbody>
                </table>
              </div>
              <Pagination data={slips.data} onPage={setPage} disabled={slips.loading} />
            </>
          )}
        </div>
      </div>

      {draft && <GiveGoods draft={draft} setDraft={setDraft} onClose={() => setDraft(null)}
        onSaved={(id, print) => {
          setDraft(null); reload()
          if (print) run(() => printSellerSlip(id))
        }} />}
      {openId != null && <SlipModal id={openId} go={go} onClose={() => setOpenId(null)} onChanged={reload} />}
    </div>
  )
}

function GiveGoods({ draft, setDraft, onClose, onSaved }: {
  draft: Draft; setDraft: (d: Draft) => void; onClose: () => void; onSaved: (id: number, print: boolean) => void
}) {
  const run = useAction()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const q = useDebounced(text.trim(), 200)
  const found = useAsync(async () => (q.length > 1 ? findPieces(q) : []), [q])
  const { party, pieces } = draft
  const suggestions = text.trim().length > 1 ? (found.data || []).filter((p) => !pieces.some((x) => x.id === p.id)) : []
  const add = (p: Piece) => { setDraft({ ...draft, pieces: [...pieces, p] }); setText('') }

  // A scanner types the tag and presses Enter faster than any list can load, so
  // Enter looks the exact tag up rather than taking the top suggestion.
  const scan = () => run(async () => {
    const typed = text.trim()
    if (!typed) return
    const t: any = await window.api.tagStock.findByTag({ tag: typed })
    if (!t) throw new Error(`Tag ${typed} not found`)
    if (pieces.some((p) => p.id === t.id)) { setText(''); throw new Error(`Tag ${t.tag} is already on this slip`) }
    if (t.status !== 'IN_STOCK') throw new Error(`Tag ${t.tag} is ${String(t.status).toLowerCase().replace('_', ' ')}, not in stock`)
    if (!(await findPieces(t.tag)).some((p) => p.id === t.id)) throw new Error(`Tag ${t.tag} is on hold — with a seller, reserved, on a memo or at hallmarking`)
    add(t)
  })

  const save = async (print: boolean) => {
    if (busy) return
    setBusy(true)
    const slip = await run(async () => {
      let id = party?.id
      if (!id) {
        id = await window.api.party.save({ party_type: 'CUSTOMER', name: draft.name.trim(), mobile: draft.mobile.trim() })
        // Kept, so a slip that fails to save does not make the seller twice.
        setDraft({ ...draft, party: { id: id as number, name: draft.name.trim(), mobile: draft.mobile.trim() } })
      }
      return window.api.sellerGoods.issue({
        party_id: id, tag_ids: pieces.map((p) => p.id), issue_date: todayISO(), due_date: draft.due_date || null, remarks: draft.remarks,
      })
    }, 'Goods given')
    setBusy(false)
    if (slip) onSaved(slip.id, print)
  }
  const ready = !busy && pieces.length > 0 && !!(party || draft.name.trim())

  return (
    <Modal wide title="Give Goods to a Seller" onClose={onClose}
      footer={<>
        <span className="small muted">{pieces.length} pcs · net {wt(pieces.reduce((s, p) => s + Number(p.net_wt), 0))} g</span>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!ready} onClick={() => save(false)}><Icon.save /> Save</button>
        <button className="btn btn-primary" disabled={!ready} onClick={() => save(true)}><Icon.print /> Save &amp; Print Slip</button></>}>
      <div className="form-grid cols-2">
        <Field label="Seller" required hint={party ? undefined : 'Pick a saved party, or type a new name to save it with this slip'}>
          {party ? (
            <div className="row" style={{ gap: 8 }}>
              <span className="strong">{party.name}</span> <span className="muted small">{party.mobile}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft({ ...draft, party: null })}>Change</button>
            </div>
          ) : (
            <Autocomplete<Party> value={draft.name} onText={(name) => setDraft({ ...draft, name })} placeholder="Shop or seller name…"
              fetch={fetchSellers} onPick={(p) => setDraft({ ...draft, party: p, name: '' })}
              render={(p) => <>{p.name} <span className="muted">{p.mobile}</span></>} />
          )}
        </Field>
        {!party && <Field label="Mobile" hint="For a new seller">
          <Input value={draft.mobile} onChange={(e) => setDraft({ ...draft, mobile: e.target.value })} />
        </Field>}
        <Field label="Return by">
          <Input type="date" min={todayISO()} value={draft.due_date} onChange={(e) => setDraft({ ...draft, due_date: e.target.value })} />
        </Field>
        <Field label="Remarks">
          <Input value={draft.remarks} onChange={(e) => setDraft({ ...draft, remarks: e.target.value })} />
        </Field>
        <Field label="Pieces" required className="span-2" hint="Scan each tag, or type part of a tag or item name and pick">
          <Input value={text} placeholder="Scan tag…" aria-label="Scan tag" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan() } }} />
        </Field>
      </div>
      {suggestions.length > 0 && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          {suggestions.slice(0, 12).map((p) => (
            <button key={p.id} type="button" className="btn btn-sm" onClick={() => add(p)}>
              <span className="mono strong">{p.tag}</span> {p.item_name} · {wt(p.net_wt)} g
            </button>
          ))}
        </div>
      )}
      {pieces.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data">
            <thead><tr><th>#</th><th>Tag</th><th>Item</th><th className="r">Purity</th><th className="r">Gross</th><th className="r">Net</th><th></th></tr></thead>
            <tbody><Rows of={pieces}>{(p, i) => (
              <tr key={p.id}><td>{i + 1}</td><td className="mono strong">{p.tag}</td><td>{p.item_name}</td><td className="r num">{p.purity}</td>
                <td className="r num">{wt(p.gross_wt)}</td><td className="r num">{wt(p.net_wt)}</td>
                <td className="r"><button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove ${p.tag}`}
                  onClick={() => setDraft({ ...draft, pieces: pieces.filter((x) => x.id !== p.id) })}><Icon.close /></button></td></tr>
            )}</Rows></tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}

function SlipModal({ id, go, onClose, onChanged }: {
  id: number; go: (n: string, p?: any) => void; onClose: () => void; onChanged: () => void
}) {
  const run = useAction()
  const slip = useAsync(() => window.api.sellerGoods.read({ id }), [id])
  const [picked, setPicked] = useState<number[]>([])
  const [confirm, setConfirm] = useState(false)
  const s: any = slip.data
  const out: any[] = (s?.items || []).filter((i: any) => i.status === 'OUT')
  const chosen = out.filter((i) => picked.includes(i.id))

  const markReturned = async () => {
    setConfirm(false)
    const ok = await run(() => window.api.sellerGoods.returnItems({ issue_id: id, item_ids: chosen.map((i) => i.id) }), 'Pieces returned to stock')
    if (ok) { setPicked([]); slip.reload(); onChanged() }
  }

  if (confirm) {
    return <Confirm title="Pieces came back?" confirmLabel="Returned" danger={false}
      message={`${chosen.map((i) => i.tag).join(', ')} — back in the shop and on sale again.`}
      onCancel={() => setConfirm(false)} onConfirm={markReturned} />
  }
  return (
    <Modal wide title={s ? `${s.slip_no} · ${s.party_name}` : 'Slip'} onClose={onClose}
      footer={<>
        <button className="btn" disabled={!s} onClick={() => run(() => printSellerSlip(id))}><Icon.print /> Print Slip</button>
        <span className="spacer" />
        {out.length > 0 && <>
          <button className="btn" disabled={!chosen.length} onClick={() => setConfirm(true)}><Icon.back /> Returned ({chosen.length})</button>
          <button className="btn btn-primary" disabled={!chosen.length}
            onClick={() => go('sales.new', { partyId: s.party_id, tags: chosen.map((i) => i.tag) })}><Icon.invoice /> Sold — Make Bill ({chosen.length})</button>
        </>}</>}>
      {slip.error && <div className="danger small" role="alert">{slip.error}</div>}
      {s && <>
        <p className="small muted" style={{ marginTop: 0 }}>
          Given {dmy(s.issue_date)}{s.due_date && <> · return by <span className={s.overdue ? 'danger strong' : ''}>{dmy(s.due_date)}{s.overdue ? ' (overdue)' : ''}</span></>}
          {s.remarks && <> · {s.remarks}</>}
          {out.length > 0 && <> · Tick the pieces, then choose Returned or Sold. A piece counts as sold once its bill is saved.</>}
        </p>
        <div className="table-wrap">
          <table className="data">
            <thead><tr>
              <th>{out.length > 0 && <input type="checkbox" aria-label="Select all" checked={chosen.length === out.length}
                onChange={(e) => setPicked(e.target.checked ? out.map((i) => i.id) : [])} />}</th>
              <th>Tag</th><th>Item</th><th className="r">Purity</th><th className="r">Gross</th><th className="r">Net</th><th>Status</th><th>Bill</th></tr></thead>
            <tbody><Rows of={s.items}>{(i: any) => (
              <tr key={i.id}>
                <td>{i.status === 'OUT' && <input type="checkbox" aria-label={`Select ${i.tag}`} checked={picked.includes(i.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id))} />}</td>
                <td className="mono strong">{i.tag}</td><td>{i.item_name}</td><td className="r num">{i.purity}</td>
                <td className="r num">{wt(i.gross_wt)}</td><td className="r num">{wt(i.net_wt)}</td>
                <td><span className={`badge ${STATUS[i.status][1]}`}>{STATUS[i.status][0]}</span> {i.closed_date && <span className="small muted">{dmy(i.closed_date)}</span>}</td>
                <td>{i.sale_id && <button className="btn btn-ghost btn-sm" onClick={() => go('sales.new', { id: i.sale_id })}>{i.bill_no}</button>}</td>
              </tr>
            )}</Rows></tbody>
          </table>
        </div>
      </>}
    </Modal>
  )
}
