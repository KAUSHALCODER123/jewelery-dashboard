import React, { useEffect, useRef, useState } from 'react'
import { Modal } from './ui'
import { money } from './format'

type Rate = { item_group_id: number; group_name: string; metal: string; purity: number; rate_per_gm: number | null; latest_rate?: number | null }
export type RateBoard = { date: string; rates: Rate[]; missing: boolean }

export function RateStrip({ promptOnly = false, onRates }: { promptOnly?: boolean; onRates?: (board: RateBoard) => void }) {
  const [board, setBoard] = useState<RateBoard | null>(null)
  const [editable, setEditable] = useState(false)
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<Record<number, string>>({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [modalDate, setModalDate] = useState('')
  const [notice, setNotice] = useState('')
  const touched = useRef<Set<number>>(new Set())
  const modalDateRef = useRef('')
  const openRef = useRef(false)
  const editableRef = useRef(false)
  const refreshSequence = useRef(0)
  const mergeValues = (b: RateBoard) => setValues(previous => {
    const next = { ...previous }
    for (const r of b.rates) if (!touched.current.has(r.item_group_id)) next[r.item_group_id] = String(r.rate_per_gm ?? r.latest_rate ?? '')
    return next
  })
  const startModal = (b: RateBoard) => {
    touched.current = new Set(); setValues({}); setNotice('')
    modalDateRef.current = b.date; setModalDate(b.date); openRef.current = true; setOpen(true)
    mergeValues(b)
  }
  const acceptBoard = (b: RateBoard) => {
    setBoard(b); onRates?.(b)
    if (openRef.current) {
      if (modalDateRef.current !== b.date) {
        modalDateRef.current = b.date; setModalDate(b.date)
        setNotice('The date changed while this window was open. Rates have been refreshed for today; please review them before saving.')
      }
      mergeValues(b)
    } else if (promptOnly && editableRef.current && b.missing && localStorage.getItem('metal-rate-dismissed') !== b.date) startModal(b)
    return b
  }
  const refresh = async () => {
    const sequence = ++refreshSequence.current
    const b = await window.api.metalRate.today()
    return sequence === refreshSequence.current ? acceptBoard(b) : b
  }
  useEffect(() => {
    let alive = true
    Promise.all([window.api.metalRate.today(), window.api.auth.permissions()]).then(([b, p]) => {
      if (!alive) return
      editableRef.current = p.role === 'owner' || p.role === 'manager'
      setEditable(editableRef.current); acceptBoard(b)
    }).catch((e) => alive && setError(e.message)).finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [])
  const close = () => {
    if (modalDateRef.current && promptOnly) localStorage.setItem('metal-rate-dismissed', modalDateRef.current)
    openRef.current = false; setOpen(false)
  }
  const save = async () => {
    try {
      setError('')
      const openedFor = modalDateRef.current
      const current = await window.api.metalRate.today()
      if (current.date !== openedFor) { acceptBoard(current); return }
      const rates = current.rates.filter((r: Rate) => values[r.item_group_id]?.trim()).map((r: Rate) => ({ item_group_id: r.item_group_id, rate_per_gm: Number(values[r.item_group_id]) }))
      await window.api.metalRate.save({ date: openedFor, rates }); close(); await refresh()
      window.dispatchEvent(new Event('metal-rates-changed'))
    } catch (e: any) { setError(e.message) }
  }
  useEffect(() => {
    const update = () => { refresh().catch(e => setError(e.message)) }
    window.addEventListener('metal-rates-changed', update)
    window.addEventListener('focus', update)
    const timer = window.setInterval(update, 60000)
    return () => { window.removeEventListener('metal-rates-changed', update); window.removeEventListener('focus', update); window.clearInterval(timer) }
  }, [])
  return <>
    {!promptOnly && <div className="card" style={{ marginBottom: 14, padding: 12 }}>
      <strong>Today's rates</strong>{' '}
      {loading ? <span className="muted">Loading…</span> : error ? <span role="alert">{error}</span> : board?.rates.filter(r => r.rate_per_gm != null).map(r => <span key={r.item_group_id} style={{ marginLeft: 14 }}>{r.group_name}: ₹{money(r.rate_per_gm)} / g</span>)}
      {board?.missing && <div className="small" style={{ color: '#996600' }}>Today's rates have not been entered yet.</div>}
      {editable && <button className="btn btn-sm" onClick={() => board && startModal(board)}>Update today's rates</button>}
    </div>}
    {open && board && <Modal title="Update today's rates" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={save}>Save</button></>}>
      <p className="small muted">Date: {modalDate}</p>
      {notice && <p role="status">{notice}</p>}
      <p className="small muted">Rates per gram. Leave a group blank if its rate is not known.</p>
      {error && <p role="alert">{error}</p>}
      {board.rates.map((r, i) => <label key={r.item_group_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>{r.group_name}
        <input type="number" min="0" max="1000000" step="any" value={values[r.item_group_id] ?? ''} onChange={e => { touched.current.add(r.item_group_id); setValues(v => ({ ...v, [r.item_group_id]: e.target.value })) }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const inputs = e.currentTarget.closest('.modal-body')?.querySelectorAll('input'); if (inputs && inputs[i + 1]) inputs[i + 1].focus(); else void save() } }} />
      </label>)}
    </Modal>}
  </>
}
