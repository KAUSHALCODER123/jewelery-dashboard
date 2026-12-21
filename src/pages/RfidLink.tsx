import React, { useRef, useState } from 'react'
import { Icon } from '../lib/icons'
import { Modal, useAction, useAsync } from '../lib/ui'
import { wt } from '../lib/format'
import { Rows } from '../lib/rows'

type Piece = { id: number; tag: string; item_name: string; net_wt: number; rfid: string }

/**
 * Put an RFID chip on each of the picked pieces: scan, and it moves to the next
 * piece without one. A piece that has a chip is passed over unless its Replace
 * button is pressed.
 */
export default function RfidLink({ pieces, onClose }: { pieces: Piece[]; onClose: () => void }) {
  const run = useAction()
  const perms = useAsync(() => window.api.auth.permissions(), [])
  const mayChange = perms.data?.edit_saved === true
  const [list, setList] = useState(pieces)
  const [replacing, setReplacing] = useState<number | null>(null)
  const [entry, setEntry] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // Scans are taken one at a time against what is linked now, not against the
  // last render: a reader can send the next chip before the screen has moved on.
  const live = useRef({ list, replacing })
  live.current = { list, replacing }
  const queue = useRef<Promise<void>>(Promise.resolve())
  const last = useRef('')

  const nextOf = (s: { list: Piece[]; replacing: number | null }) =>
    s.replacing != null ? s.list.find((p) => p.id === s.replacing) : s.list.find((p) => !p.rfid)
  const current = nextOf({ list, replacing })
  const update = (id: number, rfid: string) => {
    live.current = { list: live.current.list.map((p) => (p.id === id ? { ...p, rfid } : p)), replacing: null }
    setList(live.current.list)
    setReplacing(null)
  }

  const scan = (raw: string) => {
    setEntry('')
    const code = raw.trim().toUpperCase()
    if (!code) return
    queue.current = queue.current.then(async () => {
      // Readers send the same chip again while it is still in range.
      if (code === last.current) return
      const p = nextOf(live.current)
      if (!p) return
      const res = await run(() => window.api.tagStock.linkRfid({ id: p.id, code, replace: live.current.replacing === p.id }))
      if (res) { last.current = code; update(p.id, res.rfid) }
    })
  }
  const remove = async (p: Piece) => {
    const res = await run(() => window.api.tagStock.unlinkRfid({ id: p.id }), `RFID chip removed from ${p.tag}`)
    if (res) { last.current = ''; update(p.id, '') }
    input.current?.focus()
  }

  const done = list.filter((p) => p.rfid).length
  return (
    <Modal wide title="Link RFID chips" onClose={onClose}
      footer={<><span className="small muted">{done} of {list.length} linked</span><span className="spacer" />
        <button className="btn btn-primary" onClick={onClose}>Done</button></>}>
      <label className="label" htmlFor="rfid-link-entry">
        {current ? <>Scan the chip for <b className="mono">{current.tag}</b> · {current.item_name} · {wt(current.net_wt)} g</>
          : 'Every piece here has a chip'}
      </label>
      <input id="rfid-link-entry" ref={input} autoFocus className="input mono" style={{ height: 44, fontSize: 17 }}
        value={entry} disabled={!current} placeholder="Hold one chip near the reader"
        onChange={(e) => setEntry(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(e.currentTarget.value) } }} />
      <p className="small muted">Each chip is saved as you scan it. Keep other chips away from the reader while linking.</p>
      <div className="table-wrap" style={{ maxHeight: 340 }}>
        <table className="data">
          <thead><tr><th>Tag</th><th>Item</th><th className="r">Net Wt</th><th>RFID chip</th><th /></tr></thead>
          <tbody>
            <Rows of={list}>{(p) => (
              <tr key={p.id} className={p.id === current?.id ? 'selected' : ''}>
                <td className="mono strong">{p.tag}</td>
                <td>{p.item_name}</td>
                <td className="r num">{wt(p.net_wt)}</td>
                <td className="mono small">{p.rfid || <span className="badge badge-warn">Not linked</span>}</td>
                <td className="r">
                  {p.rfid && mayChange && (
                    <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                      <button className="btn btn-sm" onClick={() => {
                        last.current = ''; setReplacing(p.id)
                        setTimeout(() => input.current?.focus(), 0)
                      }}>Replace</button>
                      <button className="btn btn-sm" onClick={() => remove(p)}><Icon.close /> Remove</button>
                    </span>
                  )}
                </td>
              </tr>
            )}</Rows>
          </tbody>
        </table>
      </div>
    </Modal>
  )
}
