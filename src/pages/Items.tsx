import { PhotoStrip } from '../lib/photo'
import React, { useState } from 'react'
import { Pagination, SavedViews } from '../lib/inventory'
import { Icon } from '../lib/icons'
import { Rows } from '../lib/rows'
import {
  Check, Confirm, Empty, Field, Input, Loading, Modal, Select,
  useAction, useAsync, useDebounced,
} from '../lib/ui'

const BLANK = {
  id: null as number | null,
  name: '',
  print_name_local: '',
  tag_prefix: '',
  item_type_id: '',
  item_group_id: '',
  design_id: '',
  weight_mode: 'WEIGHT',
  stock_mode: 'TAG',
  uom: 'GRAM',
  hsn: '7113',
  reorder_level: 0,
  image: '',
}

export default function Items() {
  const [search, setSearch] = useState('')
  const q = useDebounced(search, 250)
  const [page, setPage] = useState(1)
  const [filters, setFilters] = useState<Record<string,string>>({})
  const [editing, setEditing] = useState<any>(null)
  const [confirming, setConfirming] = useState<any>(null)
  const [masterOpen, setMasterOpen] = useState<null | 'item_type' | 'item_group' | 'design'>(null)
  const [stockFor, setStockFor] = useState<any>(null)

  const run = useAction()
  const items = useAsync(() => window.api.item.page({ search: q, ...filters, page }), [q, filters, page])
  const types = useAsync(() => window.api.itemType.list(), [])
  const groups = useAsync(() => window.api.itemGroup.list(), [])
  const designs = useAsync(() => window.api.design.list(), [])
  // Asked only while a delete is pending, so the dialog can name the blockers
  // instead of promising a delete the API is always going to refuse.
  const blockers = useAsync(
    () => (confirming ? window.api.item.blockers({ id: confirming.id }) : Promise.resolve(null)),
    [confirming?.id]
  )

  const reloadAll = () => { items.reload(); types.reload(); groups.reload(); designs.reload() }

  const save = async () => {
    if (!editing.name.trim()) return run(async () => { throw new Error('Item name is required') })
    if (!editing.item_type_id) return run(async () => { throw new Error('Item type is required') })
    if (!editing.item_group_id) return run(async () => { throw new Error('Item group is required') })
    const ok = await run(
      () => window.api.item.save({
        ...editing,
        item_type_id: Number(editing.item_type_id) || null,
        item_group_id: Number(editing.item_group_id) || null,
        design_id: Number(editing.design_id) || null,
        reorder_level: Number(editing.reorder_level) || 0,
      }),
      'Item saved'
    )
    if (ok !== undefined) { setEditing(null); items.reload() }
  }

  const remove = async () => {
    const ok = await run(() => window.api.item.remove({ id: confirming.id }), 'Item deleted')
    setConfirming(null)
    if (ok !== undefined) items.reload()
  }

  return (
    <div className="content-narrow">
      <div className="toolbar">
        <div className="search-box">
          <Icon.search />
          <input className="input" placeholder="Search items…" value={search}
            onChange={(e) => {setSearch(e.target.value);setPage(1)}} />
        </div>
        <span className="spacer" />
        <button className="btn" onClick={() => setMasterOpen('item_group')}>Item Groups</button>
        <button className="btn" onClick={() => setMasterOpen('item_type')}>Item Types</button>
        <button className="btn btn-primary" onClick={() => setEditing({ ...BLANK })}>
          <Icon.plus /> New Item
        </button>
      </div>

      <SavedViews scope="items" value={{search,filters}} onApply={v=>{setSearch(v.search||'');setFilters(v.filters||{});setPage(1)}} />
      <div className="toolbar">
        {([['item_type_id','Metal / type',types.data],['item_group_id','Group',groups.data],['design_id','Design',designs.data]] as const).map(([k,label,options])=><Select key={k} aria-label={label} value={filters[k]||''} onChange={v=>{setFilters({...filters,[k]:v});setPage(1)}} options={[{value:'',label:'All '+label.toLowerCase()},...(options||[]).map((o:any)=>({value:o.id,label:o.name}))]} />)}
        <Select aria-label="Stock mode" value={filters.stock_mode||''} onChange={v=>{setFilters({...filters,stock_mode:v});setPage(1)}} options={[{value:'',label:'All stock modes'},{value:'TAG',label:'Tagged pieces'},{value:'LOOSE_WT',label:'Loose by weight'},{value:'LOOSE_QTY_WT',label:'Loose — quantity + weight'}]} />
        <button className="btn btn-sm" onClick={()=>{setFilters({});setSearch('');setPage(1)}}>Clear filters</button>
      </div>
      {items.error && <div className="note" role="alert">{items.error} <button className="btn" onClick={items.reload}>Retry</button></div>}
      <Pagination data={items.data} onPage={setPage} disabled={items.loading} />
      <div className="card">
        <div className="card-body flush">
          {items.loading ? (
            <Loading />
          ) : !items.data?.rows?.length ? (
            <Empty icon={Icon.item} title={search || Object.values(filters).some(Boolean) ? "No items match these filters" : "No items yet"}
              action={<button className="btn btn-primary btn-sm" onClick={() => setEditing({ ...BLANK })}>Create an item</button>}>
              An item is the product type — Ring, Chain, Bangle. Tags and stock hang off it.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Item Name</th><th>Type</th><th>Group</th><th>Design</th>
                    <th>Mode</th><th>Stocked As</th><th>UOM</th>
                    <th className="r">In Stock</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  <Rows of={items.data.rows}>{(it: any) => (
                    <tr key={it.id}>
                      <td className="strong">{it.name}</td>
                      <td>{it.type_name || '—'}</td>
                      <td>{it.group_name || '—'}</td>
                      <td>{it.design_name || '—'}</td>
                      <td>
                        <span className="badge badge-mute">
                          {it.weight_mode === 'WEIGHT' ? 'Weight-wise' : 'Quantity-wise'}
                        </span>
                      </td>
                      <td>
                        <span className="badge badge-mute">
                          {it.stock_mode === 'LOOSE_QTY_WT' ? 'Loose (quantity + weight)' : it.stock_mode === 'LOOSE_WT' ? 'Loose (by weight)' : 'Tagged pieces'}
                        </span>
                      </td>
                      <td>{it.uom}</td>
                      {/* A tagged item is counted in pieces; a loose one only ever has
                          a weight, so a piece count there would always read 0. */}
                      <td className="r num">
                        {it.stock_mode === 'LOOSE_WT' || it.stock_mode === 'LOOSE_QTY_WT'
                          ? (
                            <button className="btn btn-ghost btn-sm" onClick={() => setStockFor(it)}
                              title="Weight ledger — opening, purchases, sales">
                              {Number(it.loose_wt) > 0 || Number(it.loose_qty) > 0
                                ? <span className="badge badge-ok">{Number(it.loose_wt).toFixed(3)} g{it.stock_mode === 'LOOSE_QTY_WT' ? ` · ${Number(it.loose_qty || 0)} pcs` : ''}</span>
                                : <span className="muted">0.000 g</span>}
                            </button>
                          )
                          : (it.in_stock_count > 0
                              ? <span className="badge badge-ok"
                                  title={`Gross ${Number(it.in_stock_gross).toFixed(3)} g · Net ${Number(it.in_stock_net).toFixed(3)} g`}>
                                  {it.in_stock_count} pcs · {Number(it.in_stock_net).toFixed(3)} g
                                </span>
                              : <span className="muted">0</span>)}
                      </td>
                      <td className="r">
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setEditing({
                          ...it,
                          item_type_id: it.item_type_id ?? '',
                          item_group_id: it.item_group_id ?? '',
                          design_id: it.design_id ?? '',
                          stock_mode: it.stock_mode || 'TAG',
                        })} aria-label="Edit"><Icon.edit /></button>
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setConfirming(it)} aria-label="Delete"><Icon.trash /></button>
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {stockFor && (
        <LooseStockModal item={stockFor} onClose={() => setStockFor(null)}
          onChanged={() => items.reload()} />
      )}

      {editing && (
        <Modal
          title={editing.id ? 'Edit Item' : 'New Item'}
          onClose={() => setEditing(null)}
          footer={<>
            <span className="spacer" />
            <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={save}><Icon.save /> Save</button>
          </>}
        >
          <div className="form-grid cols-2">
            <Field label="Item Name" required className="span-2">
              <Input autoFocus value={editing.name} placeholder="e.g. Ring"
                onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </Field>

            <Field label="Item name in local script" hint="Optional. Uses the group’s print name when blank.">
              <Input value={editing.print_name_local || ''} onChange={e => setEditing({ ...editing, print_name_local: e.target.value })} />
            </Field>

            <Field label="Item Type" required>
              <Select value={editing.item_type_id} placeholder="Select…"
                onChange={(v) => setEditing({ ...editing, item_type_id: v })}
                options={(types.data || []).map((t: any) => ({ value: t.id, label: t.name }))} />
            </Field>

            <Field label="Item Group" required hint="Sets the default purity">
              <Select value={editing.item_group_id} placeholder="Select…"
                onChange={(v) => setEditing({ ...editing, item_group_id: v })}
                options={(groups.data || []).map((g: any) => ({
                  value: g.id, label: `${g.name} · ${g.purity}%`,
                }))} />
            </Field>

            <Field label="Design">
              <Select value={editing.design_id} placeholder="None"
                onChange={(v) => setEditing({ ...editing, design_id: v })}
                options={(designs.data || []).map((d: any) => ({ value: d.id, label: d.name }))} />
            </Field>

            <Field label="Weight / Qty" required hint="How this item is counted">
              <Select value={editing.weight_mode}
                onChange={(v) => setEditing({ ...editing, weight_mode: v })}
                options={[
                  { value: 'WEIGHT', label: 'Weight-wise' },
                  { value: 'QTY', label: 'Quantity-wise' },
                ]} />
            </Field>

            <Field label="Stocked As" required
              hint="Mani, fuli and dori are bought and sold by weight out of one lot — no barcode per piece">
              <Select value={editing.stock_mode}
                onChange={(v) => setEditing({ ...editing, stock_mode: v })}
                options={[
                  { value: 'TAG', label: 'Tagged pieces (barcode each)' },
                  { value: 'LOOSE_WT', label: 'Loose — by weight (mani, fuli)' },
                  { value: 'LOOSE_QTY_WT', label: 'Loose — quantity + weight (nathni, coins)' },
                ]} />
            </Field>

            <Field label="UOM" required>
              <Select value={editing.uom} onChange={(v) => setEditing({ ...editing, uom: v })}
                options={['GRAM', 'CARAT', 'PCS', 'TOLA'].map((u) => ({ value: u, label: u }))} />
            </Field>

            <Field label="HSN Code" hint="Printed on the tax invoice">
              <Input value={editing.hsn}
                onChange={(e) => setEditing({ ...editing, hsn: e.target.value })} />
            </Field>

            <Field label="Reorder Level" hint="Alert when stock of this item falls below this many pieces. 0 = off.">
              <Input className="right" inputMode="decimal" value={editing.reorder_level ?? 0}
                onChange={(e) => setEditing({ ...editing, reorder_level: e.target.value })} />
            </Field>

            {editing.stock_mode === 'LOOSE_WT' || editing.stock_mode === 'LOOSE_QTY_WT' ? (
              <div className="span-2 hint">
                This item is not tagged. Weight comes in on a purchase and goes out on a
                bill. {editing.stock_mode === 'LOOSE_QTY_WT' ? 'Quantity and weight are both tracked.' : 'The balance is kept in grams.'}
              </div>
            ) : (
              <Field label="Tag prefix" className="span-2" hint="Up to 12 letters, digits or hyphens. Starts with a letter and must not end in a digit. Applies to new tags only; existing tags keep their number. Leave blank to use the item name.">
                <Input value={editing.tag_prefix || ''} maxLength={12}
                  placeholder={(editing.name || 'ITM').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM'}
                  onChange={(e) => setEditing({ ...editing, tag_prefix: e.target.value.toUpperCase() })} />
                <span className="hint">Example: {editing.tag_prefix || (editing.name || 'ITM').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM'}00001</span>
              </Field>
            )}
          </div>
          {editing.id && <PhotoStrip ownerType="item" ownerId={editing.id} />}
        </Modal>
      )}

      {masterOpen && (
        <MasterModal kind={masterOpen} onClose={() => { setMasterOpen(null); reloadAll() }} />
      )}

      {confirming && (
        <Confirm
          title="Delete item?"
          message={deleteMessage(confirming, blockers.data)}
          confirmLabel={isBlocked(confirming, blockers.data) ? 'Try anyway' : 'Delete'}
          onConfirm={remove}
          onCancel={() => setConfirming(null)}
        />
      )}
    </div>
  )
}

/**
 * What the delete dialog says. It used to name only stock tags, so a loose item
 * with weight against it looked safe to delete and then refused — now the API is
 * asked what is actually in the way, and the button says so before it is clicked.
 * The id is compared because the answer arrives a tick after the row is picked,
 * and until it does the dialog says nothing it cannot yet be sure of.
 */
function isBlocked(row: any, blockers: any) {
  return !!(blockers && blockers.id === row.id && blockers.blocked)
}

function deleteMessage(row: any, blockers: any) {
  if (isBlocked(row, blockers)) return blockers.message
  return `"${row.name}" will be removed. This cannot be undone.`
}

/* Inline master editor for item types / groups / designs. */
function MasterModal({ kind, onClose }: { kind: 'item_type' | 'item_group' | 'design'; onClose: () => void }) {
  const api = kind === 'item_type' ? window.api.itemType : kind === 'design' ? window.api.design : window.api.itemGroup
  const title = kind === 'item_type' ? 'Item Types' : kind === 'design' ? 'Designs' : 'Item Groups'
  const run = useAction()
  const list = useAsync(() => api.list(), [])
  const types = useAsync(() => window.api.itemType.list(), [])
  const blank = { name: '', purity: 91.6, item_type_id: '', print_name_local: '' }
  const [draft, setDraft] = useState<any>(blank)

  const add = async () => {
    if (!draft.name.trim()) return
    const payload =
      kind === 'item_group'
        ? { id: draft.id, name: draft.name, purity: Number(draft.purity) || 0,
          item_type_id: Number(draft.item_type_id) || null, print_name_local: draft.print_name_local }
        : { name: draft.name }
    const ok = await run(() => api.save(payload), `${title.slice(0, -1)} ${draft.id ? 'saved' : 'added'}`)
    if (ok !== undefined) { setDraft(blank); list.reload() }
  }

  return (
    <Modal title={title} onClose={onClose}
      footer={<><span className="spacer" /><button className="btn btn-primary" onClick={onClose}>Done</button></>}>
      <div className="row wrap" style={{ alignItems: 'flex-end', marginBottom: 14 }}>
        <Field label="Name" className="grow">
          <Input value={draft.name} placeholder={kind === 'item_group' ? 'e.g. 22K Gold' : 'e.g. Gold'}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && add()} />
        </Field>
        {kind === 'item_group' && (
          <>
            <Field label="Purity %" className="" >
              <Input className="right" style={{ width: 92 }} value={draft.purity}
                onChange={(e) => setDraft({ ...draft, purity: e.target.value })} />
            </Field>
            <Field label="Type">
              <Select value={draft.item_type_id} placeholder="—" className=""
                onChange={(v) => setDraft({ ...draft, item_type_id: v })}
                options={(types.data || []).map((t: any) => ({ value: t.id, label: t.name }))} />
            </Field>
            <Field label="Print name in local script" hint="Used on regional bills for this item group">
              <Input value={draft.print_name_local || ''} onChange={e => setDraft({ ...draft, print_name_local: e.target.value })} />
            </Field>
          </>
        )}
        {draft.id && <button className="btn" onClick={() => setDraft(blank)}>Cancel edit</button>}
        <button className="btn btn-primary" onClick={add}>{draft.id ? 'Save' : <><Icon.plus /> Add</>}</button>
      </div>

      <div className="table-wrap" style={{ border: '1px solid var(--line)', maxHeight: 320 }}>
        <table className="data">
          <thead>
            <tr><th>Name</th>{kind === 'item_group' && <><th className="r">Purity</th><th>Type</th></>}<th></th></tr>
          </thead>
          <tbody>
            <Rows of={list.data || []}>{(r: any) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                {kind === 'item_group' && <><td className="r num">{r.purity}%</td><td>{r.type_name || '—'}</td></>}
                <td className="r">
                  {kind === 'item_group' && <button className="btn btn-ghost btn-sm" onClick={() => setDraft(r)}>Edit</button>}
                  <button className="btn btn-ghost btn-icon btn-sm"
                    onClick={async () => {
                      await run(() => api.remove({ id: r.id }), 'Deleted')
                      list.reload()
                    }} aria-label="Delete"><Icon.trash /></button>
                </td>
              </tr>
            )}</Rows>
          </tbody>
        </table>
      </div>
    </Modal>
  )
}

/**
 * The weight ledger behind a loose item — every gram that came in or went out,
 * with the running balance. Opening weight and a physical-count correction are
 * entered here because there is no tag grid to hang them off, the way there is
 * for a piece.
 */
function LooseStockModal({ item, onClose, onChanged }: {
  item: any; onClose: () => void; onChanged: () => void
}) {
  const run = useAction()
  const rows = useAsync(() => window.api.looseItem.ledger({ item_id: item.id }), [item.id])
  const [opening, setOpening] = useState('')
  const [openingQty, setOpeningQty] = useState('')
  const [rate, setRate] = useState('')
  const [adjust, setAdjust] = useState('')
  const [adjustQty, setAdjustQty] = useState('')
  const [remark, setRemark] = useState('')
  const [clearing, setClearing] = useState<any>(null)

  const balance = rows.data?.length ? Number(rows.data[rows.data.length - 1].balance_wt) : 0
  const g = (v: any) => Number(v || 0).toFixed(3)

  const after = (ok: any) => { if (ok !== undefined) { rows.reload(); onChanged() } }
  const afterClear = (r: any) =>
    Math.round((balance - (r.direction === 'IN' ? Number(r.gross_wt) : -Number(r.gross_wt))) * 1000) / 1000

  const clearEntry = async () => {
    const ok = await run(() => window.api.looseItem.clearMovement({ id: clearing.id }), 'Entry cleared')
    setClearing(null)
    after(ok)
  }

  const saveOpening = async () => after(await run(
    () => window.api.looseItem.opening({
      item_id: item.id, gross_wt: Number(opening) || 0, qty: Number(openingQty) || 0, rate: Number(rate) || 0,
    }),
    'Opening weight saved'
  ))

  // A correction is signed: +5 found, -2 short. Zero is not a correction, and
  // the API refuses it rather than writing a movement that changes nothing.
  const saveAdjust = async () => {
    const ok = await run(
      () => window.api.looseItem.adjust({
        item_id: item.id, gross_wt: Number(adjust) || 0, qty: Number(adjustQty) || 0, remark,
      }),
      'Adjustment booked'
    )
    if (ok !== undefined) { setAdjust(''); setAdjustQty(''); setRemark('') }
    after(ok)
  }

  return (
    <>
    <Modal title={`${item.name} — weight ledger`} onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Close</button></>}>
      <div className="form-grid cols-2">
        <div className="span-2">
          <span className="muted">On hand </span>
          <span className="strong num">{g(balance)} g{item.stock_mode === 'LOOSE_QTY_WT' ? ` · ${rows.data?.length ? rows.data[rows.data.length - 1].balance_qty : 0} pcs` : ''}</span>
        </div>

        <Field label="Opening Weight" hint="Weight already in the shop before billing started. Re-entering replaces it.">
          <Input className="right" inputMode="decimal" value={opening}
            onChange={(e) => setOpening(e.target.value)} />
        </Field>
        {item.stock_mode === 'LOOSE_QTY_WT' && <Field label="Opening Quantity"><Input className="right" inputMode="numeric" value={openingQty} onChange={(e) => setOpeningQty(e.target.value)} /></Field>}
        <Field label="Opening Rate / g">
          <Input className="right" inputMode="decimal" value={rate}
            onChange={(e) => setRate(e.target.value)} />
        </Field>
        <div className="span-2">
          <button className="btn btn-sm" onClick={saveOpening}>Save opening</button>
        </div>

        <Field label="Correction (+/-)" hint="After a physical count. +5 found, -2 short.">
          <Input className="right" inputMode="decimal" value={adjust}
            onChange={(e) => setAdjust(e.target.value)} />
        </Field>
        {item.stock_mode === 'LOOSE_QTY_WT' && <Field label="Quantity correction (+/-)"><Input className="right" inputMode="numeric" value={adjustQty} onChange={(e) => setAdjustQty(e.target.value)} /></Field>}
        <Field label="Reason">
          <Input value={remark} placeholder="counted short"
            onChange={(e) => setRemark(e.target.value)} />
        </Field>
        <div className="span-2">
          <button className="btn btn-sm" onClick={saveAdjust}>Book correction</button>
        </div>
      </div>

      <div className="table-wrap" style={{ marginTop: 12 }}>
        {rows.loading ? <Loading /> : !rows.data?.length ? (
          <Empty icon={Icon.item} title="No movement yet">
            Weight arrives on a purchase and leaves on a bill.
          </Empty>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>Date</th><th>Document</th><th className="r">In</th>
                <th className="r">Out</th>{item.stock_mode === 'LOOSE_QTY_WT' && <th className="r">Qty balance</th>}<th className="r">Balance</th><th>Remark</th><th />
              </tr>
            </thead>
            <tbody>
              <Rows of={rows.data}>{(r: any) => (
                <tr key={r.id}>
                  <td>{r.entry_date}</td>
                  <td className="mono">{r.doc_no || r.doc_type}</td>
                  <td className="r num">{r.direction === 'IN' ? g(r.gross_wt) : ''}</td>
                  <td className="r num">{r.direction === 'OUT' ? g(r.gross_wt) : ''}</td>
                  {item.stock_mode === 'LOOSE_QTY_WT' && <td className="r num">{r.balance_qty}</td>}
                  <td className="r num strong">{g(r.balance_wt)}</td>
                  <td className="muted">{r.remark}</td>
                  {/* Only a hand-typed entry can go on its own. A document's row is
                      the bill's, and striking it out here would leave the bill and
                      the lot disagreeing — so that row offers nothing. */}
                  <td className="r">
                    {r.removable
                      ? <button className="btn btn-ghost btn-icon btn-sm"
                          aria-label={`Clear this ${r.doc_type === 'OPENING' ? 'opening weight' : 'correction'}`}
                          title={`Clear this ${r.doc_type === 'OPENING' ? 'opening weight' : 'correction'}`}
                          onClick={() => setClearing(r)}>
                          <Icon.trash />
                        </button>
                      : <span className="muted" title="Delete the document to remove this movement">—</span>}
                  </td>
                </tr>
              )}</Rows>
            </tbody>
          </table>
        )}
      </div>
    </Modal>

    {/* A sibling of the modal, not a child: an overlay nested inside one is
        clipped by it, so the confirm would render half off the ledger. */}
    {clearing && (
      <Confirm
        title="Clear this entry?"
        message={`${clearing.direction === 'IN' ? 'Adds' : 'Takes off'} ${g(clearing.gross_wt)} g from ${item.name}. The lot will then show ${g(afterClear(clearing))} g.`}
        confirmLabel="Clear entry"
        onConfirm={clearEntry}
        onCancel={() => setClearing(null)}
      />
    )}
    </>
  )
}
