import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '../lib/icons'
import { useAsync, useLive, useToast } from '../lib/ui'
import { printHere, printMode, setPrintMode, type PrintMode } from './device'

const MODES: { value: PrintMode; label: string; hint: string }[] = [
  { value: 'here', label: 'Print on this device', hint: 'Bills open this device’s own print window.' },
  { value: 'counter', label: 'Send to the counter', hint: 'For tablets. Bills print on the counter computer.' },
  { value: 'station', label: 'This is the counter computer', hint: 'Prints its own bills and every bill the tablets send. Keep this page open.' },
]
const STATE = { WAITING: 'Waiting', PRINTING: 'Printing', PRINTED: 'Printed' }

/** The top-bar printer button: where this device prints, and what was sent to the counter. */
export default function CounterPrinting() {
  const { push } = useToast()
  const [mode, setMode] = useState(printMode)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const busy = useRef(false)

  // The counter: take jobs one at a time until none are waiting.
  const drain = useCallback(async () => {
    if (busy.current || printMode() !== 'station') return
    busy.current = true
    try {
      for (;;) {
        const job = await window.api.counter.take({ station: navigator.userAgent.slice(0, 60) })
        if (!job) break
        push('info', `Printing ${job.title} from ${job.sent_by}`)
        await printHere(job.html)
        await window.api.counter.done({ id: job.id })
      }
    } catch { /* offline: the timer below tries again */ } finally { busy.current = false }
  }, [push])

  useLive(drain)
  useEffect(() => {
    if (mode !== 'station') return
    void drain()
    const timer = window.setInterval(drain, 20_000)
    return () => window.clearInterval(timer)
  }, [mode, drain])

  useEffect(() => {
    const sent = () => push('ok', 'Sent to the counter printer')
    const outside = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('parivar-sent-to-counter', sent)
    document.addEventListener('mousedown', outside)
    return () => { window.removeEventListener('parivar-sent-to-counter', sent); document.removeEventListener('mousedown', outside) }
  }, [push])

  const label = MODES.find((m) => m.value === mode)!.label
  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Printing: ${label}`} title={label}
        aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon.print />{mode !== 'here' && <span className="print-dot" />}
      </button>
      {open && <div className="menu-pop print-pop">
        <fieldset>
          <legend className="small strong">Where bills print</legend>
          {MODES.map((m) => (
            <label key={m.value} className="print-mode">
              <input type="radio" name="print-mode" checked={mode === m.value}
                onChange={() => { setPrintMode(m.value); setMode(m.value) }} />
              <span><span className="small strong">{m.label}</span><span className="small muted">{m.hint}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="sep" />
        <Jobs />
      </div>}
    </div>
  )
}

function Jobs() {
  const { push } = useToast()
  const jobs = useAsync(() => window.api.counter.list(), [])
  useLive(jobs.reload)
  if (!jobs.data) return <p className="small muted print-empty">{jobs.error || 'Loading…'}</p>
  if (!jobs.data.length) return <p className="small muted print-empty">No bills have been sent to the counter yet.</p>
  return <ul className="print-jobs" aria-label="Sent to the counter">
    {jobs.data.map((j) => <li key={j.id}>
      <span className="grow"><span className="small strong">{j.title}</span>
        <span className="small muted">{j.sent_by} · {j.sent_at.slice(11, 16)}</span></span>
      <span className={`badge ${j.stuck ? 'badge-warn' : j.state === 'PRINTED' ? 'badge-ok' : 'badge-mute'}`}>{j.stuck ? 'Check printer' : STATE[j.state]}</span>
      {j.state !== 'WAITING' && !!j.can_print && <button className="btn btn-sm" onClick={() =>
        window.api.counter.again({ id: j.id }).catch((e: any) => push('error', e.message))}>Print again</button>}
    </li>)}
  </ul>
}
