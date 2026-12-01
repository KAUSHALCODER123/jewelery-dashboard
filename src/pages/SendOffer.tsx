import React, { useEffect, useRef, useState } from 'react'
import { Field, Input, Loading, useAction, useAsync } from '../lib/ui'

export default function SendOffer({ role }: { role: string }) {
  const api = window.api.waBroadcast
  const run = useAction()
  const [image, setImage] = useState<WaImage | null>(null)
  const [message, setMessage] = useState('')
  const [audience, setAudience] = useState<WaAudience>('ALL')
  const [area, setArea] = useState('')
  const [ids, setIds] = useState<number[]>([])
  const [revision, setRevision] = useState(0)
  const [active, setActive] = useState<number | null>(null)
  const [status, setStatus] = useState<WaStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState(false)
  const lastCompleted = useRef<string>('')
  const settings = useAsync(() => api && (role === 'owner' || role === 'manager') ? api.settings() : Promise.resolve(null), [api, role])
  const customers = useAsync(() => api && audience === 'PICK' ? window.api.party.list({ type: 'CUSTOMER' }) : Promise.resolve([]), [api, audience, revision])
  const filter: WaFilter = { audience, ...(audience === 'AREA' ? { area } : {}), ...(audience === 'PICK' ? { partyIds: ids } : {}) }
  const preview = useAsync(() => api ? api.preview(filter) : Promise.resolve(null), [api, audience, area, ids, revision])
  const history = useAsync(() => api ? api.list() : Promise.resolve([]), [api, revision])
  useEffect(() => {
    if (!api || active == null) return
    let alive = true
    const poll = () => api.status({ broadcastId: active }).then(s => { if (alive) { setStatus(s); setStatusError('') } }).catch(e => { if (alive) setStatusError(e?.message || 'Could not load progress') })
    poll(); const timer = window.setInterval(poll, 2000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [api, active])
  useEffect(() => {
    if (status && status.status !== 'SENDING') {
      const key = `${status.id}:${status.status}:${status.sent}:${status.failed}:${status.pending}`
      if (lastCompleted.current !== key) { lastCompleted.current = key; setRevision(n => n + 1) }
    }
  }, [status])
  if (!api) return <div className="card card-body">WhatsApp offers are not available in this version</div>
  if (settings.loading) return <Loading rows={3} />
  if (settings.error) return <div className="card card-body" role="alert">{settings.error}</div>
  if (settings.data && !settings.data.configured) return <div className="card card-body">WhatsApp offers are not set up yet — ask your vendor to set them up in Settings</div>
  const changeConsent = async (value: 0 | 1) => {
    if (!window.confirm('Only tick customers who have agreed to receive offers')) return
    const result = await run(() => api.setConsent({ partyIds: ids, value }), 'Customer consent updated')
    if (result) setRevision(n => n + 1)
  }
  const send = async () => {
    if (!image || !preview.data?.count || !message.trim()) return
    if (!window.confirm(`Send to ${preview.data.count} customers? This costs about ₹0.86 each, charged by WhatsApp (approximate).`)) return
    setBusy(true)
    const result = await run(() => api.start({ ...filter, imagePath: image.path, message }))
    setBusy(false)
    if (result) { setActive(result.broadcastId); setStatus(null); setRevision(n => n + 1) }
  }
  const continueRun = async (retry: boolean) => {
    if (active == null) return
    setBusy(true)
    const result = await run(() => retry ? api.retryFailed({ broadcastId: active }) : api.resume({ broadcastId: active }))
    setBusy(false)
    if (result) { const next = await run(() => api.status({ broadcastId: result.broadcastId })); if (next) setStatus(next); setRevision(n => n + 1) }
  }
  return <div className="content-narrow">
    <div className="card" style={{ marginBottom: 14 }}><div className="card-head"><span className="card-title">Your offer</span></div><div className="card-body">
      <button className="btn" onClick={async () => { const picked = await run(() => api.pickImage()); if (picked) setImage(picked) }}>Choose photo</button>
      {image && <div><p>{image.name}</p><img src={image.dataUrl} alt="Selected offer" style={{ maxWidth: 240, maxHeight: 200 }} /></div>}
      <Field label="Offer message" hint={`${message.length} / 900 characters`}><textarea aria-label="Offer message" className="input" rows={4} maxLength={900} value={message} onChange={e => setMessage(e.target.value)} /></Field>
      <Field label="Who should get this?"><select aria-label="Who should get this?" className="input" value={audience} onChange={e => setAudience(e.target.value as WaAudience)}><option value="ALL">All who agreed</option><option value="AREA">Area</option><option value="BIRTHDAY_MONTH">Birthday this month</option><option value="ANNIV_MONTH">Anniversary this month</option><option value="PICK">Pick customers</option></select></Field>
      {audience === 'AREA' && <Field label="Area"><Input aria-label="Area" value={area} onChange={e => setArea(e.target.value)} /></Field>}
      {audience === 'PICK' && <div><p>Pick customers</p>{customers.loading ? <Loading rows={2} /> : customers.error ? <p role="alert">{customers.error}</p> : !customers.data?.length ? <p>No customers found.</p> : <div style={{ maxHeight: 240, overflow: 'auto' }}>{customers.data.map((c: any) => <label key={c.id} style={{ display: 'block' }}><input type="checkbox" checked={ids.includes(c.id)} onChange={e => setIds(e.target.checked ? [...ids, c.id] : ids.filter(id => id !== c.id))} /> {c.name} {c.mobile || c.whatsapp || ''} {c.whatsapp_offers ? '· agreed' : ''}</label>)}</div>}
        <div className="row"><button className="btn btn-sm" disabled={!ids.length} onClick={() => changeConsent(1)}>Tick consent</button><button className="btn btn-sm" disabled={!ids.length} onClick={() => changeConsent(0)}>Untick consent</button></div></div>}
      <div aria-live="polite">{preview.loading ? 'Counting customers…' : preview.error ? <span role="alert">{preview.error}</span> : preview.data && <p><strong>{preview.data.count} customers will get this</strong><br />{preview.data.skippedNoConsent} skipped without consent · {preview.data.skippedNoPhone} skipped without a phone number</p>}</div>
      <button className="btn btn-primary" disabled={busy || preview.loading || !!preview.error || !preview.data?.count || !image || !message.trim()} onClick={send}>Send</button>
    </div></div>
    {active != null && <div className="card" style={{ marginBottom: 14 }}><div className="card-head"><span className="card-title">Sending progress</span></div><div className="card-body" aria-live="polite">{statusError && <p role="alert">{statusError}</p>}{!status ? <p>Loading progress…</p> : <><p>Sent {status.sent} of {status.total} · {status.failed} failed · {status.pending} waiting · {status.status}</p>{status.error && <p role="alert">{status.error}</p>}<div className="row"><button className="btn" disabled={busy || !status.failed || status.status === 'SENDING'} onClick={() => continueRun(true)}>Retry failed</button><button className="btn" disabled={busy || !status.pending || status.status === 'SENDING'} onClick={() => continueRun(false)}>Continue</button></div><ul>{status.recipients.map((r, i) => <li key={i}>{r.name} · {r.phone} · {r.status}{r.error ? ` · ${r.error}` : ''}</li>)}</ul></>}</div></div>}
    <div className="card"><div className="card-head"><span className="card-title">Past offers</span></div><div className="card-body">{history.loading ? <Loading rows={2} /> : history.error ? <p role="alert">{history.error}</p> : !history.data?.length ? <p>No offers sent yet.</p> : history.data.map(h => <div key={h.id} style={{ marginBottom: 12 }}><strong>{h.created_at}</strong> · {h.sent} sent · {h.failed} failed · {h.status}<div>{h.message}</div><button className="btn btn-sm" onClick={() => { setStatus(null); setActive(h.id) }}>View progress</button></div>)}</div></div>
  </div>
}
