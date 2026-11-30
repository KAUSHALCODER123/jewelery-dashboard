import React, { useEffect, useState } from 'react'
import { Modal } from './ui'
import { money } from './format'

type Rate = { item_group_id: number; group_name: string; metal: string; purity: number; rate_per_gm: number | null }
export type RateBoard = { date: string; rates: Rate[]; missing: boolean }

export function RateStrip({ promptOnly = false, onRates }: { promptOnly?: boolean; onRates?: (board: RateBoard) => void }) {
  const [board, setBoard] = useState<RateBoard | null>(null)
  const [editable, setEditable] = useState(false)
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<Record<number, string>>({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const refresh = async () => {
    const b = await window.api.metalRate.today(); setBoard(b); onRates?.(b); return b as RateBoard
  }
  useEffect(() => {
    let alive = true
    Promise.all([window.api.metalRate.today(), window.api.auth.permissions()]).then(([b, p]) => {
      if (!alive) return
      setBoard(b); onRates?.(b); setEditable(p.role === 'owner' || p.role === 'manager')
      if (promptOnly && (p.role === 'owner' || p.role === 'manager') && b.missing && localStorage.getItem('metal-rate-dismissed') !== b.date) setOpen(true)
    }).catch((e) => alive && setError(e.message)).finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (!open || !board) return
    let alive = true
    Promise.all(board.rates.map(async r => {
      const history = await window.api.metalRate.history({ item_group_id: r.item_group_id, days: 3650 })
      return [r.item_group_id, String(r.rate_per_gm ?? history[0]?.rate_per_gm ?? '')] as const
    })).then(rows => { if (alive) setValues(Object.fromEntries(rows)) }).catch(e => setError(e.message))
    return () => { alive = false }
  }, [open, board])
  const close = () => { if (board && promptOnly) localStorage.setItem('metal-rate-dismissed', board.date); setOpen(false) }
  const save = async () => {
    try {
      setError('')
      const rates = board!.rates.filter(r => values[r.item_group_id]?.trim()).map(r => ({ item_group_id: r.item_group_id, rate_per_gm: Number(values[r.item_group_id]) }))
      await window.api.metalRate.save({ rates }); await refresh(); close()
      window.dispatchEvent(new Event('metal-rates-changed'))
    } catch (e: any) { setError(e.message) }
  }
  useEffect(() => {
    const update = () => { refresh().catch(e => setError(e.message)) }
    window.addEventListener('metal-rates-changed', update); return () => window.removeEventListener('metal-rates-changed', update)
  }, [])
  return <>
    {!promptOnly && <div className="card" style={{ marginBottom: 14, padding: 12 }}>
      <strong>Today's rates</strong>{' '}
      {loading ? <span className="muted">Loading…</span> : error ? <span role="alert">{error}</span> : board?.rates.filter(r => r.rate_per_gm != null).map(r => <span key={r.item_group_id} style={{ marginLeft: 14 }}>{r.group_name}: ₹{money(r.rate_per_gm)} / g</span>)}
      {board?.missing && <div className="small" style={{ color: '#996600' }}>Today's rates are missing for some groups.</div>}
      {editable && <button className="btn btn-sm" onClick={() => setOpen(true)}>Update today's rates</button>}
    </div>}
    {open && board && <Modal title="Update today's rates" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={save}>Save</button></>}>
      <p className="small muted">Rates per gram. Leave a group blank if its rate is not known.</p>
      {error && <p role="alert">{error}</p>}
      {board.rates.map((r, i) => <label key={r.item_group_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>{r.group_name}
        <input type="number" min="0" max="1000000" step="any" value={values[r.item_group_id] ?? ''} onChange={e => setValues(v => ({ ...v, [r.item_group_id]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const inputs = e.currentTarget.closest('.modal-body')?.querySelectorAll('input'); if (inputs && inputs[i + 1]) inputs[i + 1].focus(); else void save() } }} />
      </label>)}
    </Modal>}
  </>
}
