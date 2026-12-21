import React, { useEffect, useRef, useState } from 'react'
import { Field, Input, Loading, useAction, useAsync } from '../lib/ui'

const normalizeMessage = (value: string) => value.replace(/[\r\n\t]+/g, ' · ').replace(/ {4,}/g, ' ').trim()
const labels: Record<WaStatus['recipients'][number]['status'], string> = {
  PENDING: 'Not sent yet', SENDING: 'Sending', ACCEPTED: 'Accepted by WhatsApp', FAILED: 'Could not send',
  UNKNOWN: "May have been sent — Check with the customer or Meta's delivery status before resending", SKIPPED: 'Skipped',
  OPTED_OUT: 'Customer asked WhatsApp to stop offers',
}
const cost = 'WhatsApp (Meta) charges a small fee for each delivered offer; rates vary — check your Meta bill'

export default function SendOffer({ role: _role }: { role: string }) {
  const api = window.api.waBroadcast
  const run = useAction()
  const [image, setImage] = useState<WaImage | null>(null)
  const [message, setMessage] = useState('')
  const [audience, setAudience] = useState<WaAudience>('ALL')
  const [area, setArea] = useState('')
  const [ids, setIds] = useState<number[]>([])
  const [search, setSearch] = useState('')
  const [revision, setRevision] = useState(0)
  const [active, setActive] = useState<number | null>(null)
  const [status, setStatus] = useState<WaStatus | null>(null)
  const [selectedUnknown, setSelectedUnknown] = useState<number[]>([])
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const lastCompleted = useRef('')
  const ready = useAsync(() => api ? api.ready() : Promise.resolve(null), [api])
  const customers = useAsync(() => api ? window.api.party.list({ type: 'CUSTOMER' }) : Promise.resolve([]), [api, revision])
  const filter: WaFilter = { audience, ...(audience === 'AREA' ? { area } : {}), ...(audience === 'PICK' ? { partyIds: ids } : {}) }
  const offerSignature = JSON.stringify([audience, area, ids, search, message, image])
  const offerKey = useRef<{ signature: string; clientKey: string } | null>(null)
  if (offerKey.current && offerKey.current.signature !== offerSignature) offerKey.current = null
  const previewKey = JSON.stringify([offerSignature, revision])
  const preview = useAsync(async () => {
    try { return { key: previewKey, result: api ? await api.preview(filter) : null, error: '' } }
    catch (e: any) { return { key: previewKey, result: null, error: e?.message || 'Could not load customers' } }
  }, [api, previewKey])
  const currentPreview = preview.data?.key === previewKey ? preview.data.result : null
  const previewError = preview.data?.key === previewKey ? preview.data.error : ''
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
  if (ready.loading) return <Loading rows={3} />
  if (ready.error) return <div className="card card-body" role="alert">{ready.error}</div>
  if (ready.data && !ready.data.configured) return <div className="card card-body">WhatsApp offers are not set up yet — ask your vendor to set them up in Settings</div>
  const normalized = normalizeMessage(message)
  const areas = Array.from(new Set<string>((customers.data || []).map((c: any) => String(c.area || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
  const shownCustomers = (customers.data || []).filter((c: any) => `${c.name || ''} ${c.whatsapp || ''} ${c.mobile || ''}`.toLowerCase().includes(search.toLowerCase()))
  const changeConsent = async (value: 0 | 1) => {
    if (value === 1 && !window.confirm('Only record permission for customers who have agreed to receive offers')) return
    const result = await run(() => api.setConsent({ partyIds: ids, value }), 'Customer permission updated')
    if (result) setRevision(n => n + 1)
  }
  const send = async () => {
    if (sending.current || !image || !currentPreview?.count || !normalized || normalized.length > 900 || preview.loading || previewError) return
    sending.current = true
    const recipients = currentPreview.customers.map(c => ({ id: c.id, phone: c.phone }))
    if (!window.confirm(`Send to ${recipients.length} eligible customers? ${cost}`)) { sending.current = false; return }
    const clientKey = offerKey.current?.clientKey || crypto.randomUUID()
    offerKey.current = { signature: offerSignature, clientKey }
    setBusy(true)
    try {
      const result = await run(() => api.start({ imagePath: image.path, message, recipients, clientKey }))
      if (result) { setActive(result.broadcastId); setStatus(null); setSelectedUnknown([]); setRevision(n => n + 1) }
    } finally { setBusy(false); sending.current = false }
  }
  const continueRun = async (action: 'retry' | 'continue' | 'unknown') => {
    if (active == null || busy) return
    if (action === 'unknown' && (!selectedUnknown.length || !window.confirm("Check the customer's WhatsApp first — this may send a second copy"))) return
    setBusy(true)
    try {
      const result = await run(() => action === 'retry' ? api.retryFailed({ broadcastId: active }) : action === 'continue' ? api.resume({ broadcastId: active }) : api.resendUnknown({ broadcastId: active, recipientIds: selectedUnknown }))
      if (result) { const next = await run(() => api.status({ broadcastId: result.broadcastId })); if (next) setStatus(next); setSelectedUnknown([]); setRevision(n => n + 1) }
    } finally { setBusy(false) }
  }
  return <div className="content-narrow">
    <div className="card" style={{ marginBottom: 14 }}><div className="card-head"><span className="card-title">Your offer</span></div><div className="card-body">
      <button className="btn" onClick={async () => { const picked = await run(() => api.pickImage()); if (picked) setImage(picked) }}>Choose photo</button>
      {image && <div><p>{image.name}</p><img src={image.dataUrl} alt="Selected offer" style={{ maxWidth: 240, maxHeight: 200 }} /></div>}
      <Field label="Offer message" hint={`${normalized.length} / 900 characters`}><textarea aria-label="Offer message" className="input" rows={4} value={message} onChange={e => setMessage(e.target.value)} /></Field>
      {normalized.length > 900 && <p role="alert">Please shorten the message to 900 characters.</p>}
      <p>Example — the real message follows your approved WhatsApp template: Namaste &lt;first name&gt;, {normalized || '<message>'}</p>
      <Field label="Who should get this?"><select aria-label="Who should get this?" className="input" value={audience} onChange={e => setAudience(e.target.value as WaAudience)}><option value="ALL">All who agreed</option><option value="AREA">Area</option><option value="BIRTHDAY_MONTH">Birthday this month</option><option value="ANNIV_MONTH">Anniversary this month</option><option value="PICK">Pick customers</option></select></Field>
      {audience === 'AREA' && <Field label="Area"><select aria-label="Area" className="input" value={area} onChange={e => setArea(e.target.value)}><option value="">Choose an area</option>{areas.map(a => <option key={a} value={a}>{a}</option>)}</select></Field>}
      {audience === 'PICK' && <div><Field label="Search customers"><Input aria-label="Search customers" value={search} onChange={e => setSearch(e.target.value)} /></Field>{customers.loading ? <Loading rows={2} /> : customers.error ? <p role="alert">{customers.error}</p> : !shownCustomers.length ? <p>No customers found.</p> : <div style={{ maxHeight: 240, overflow: 'auto' }}>{shownCustomers.map((c: any) => <label key={c.id} style={{ display: 'block' }}><input type="checkbox" checked={ids.includes(c.id)} onChange={e => setIds(e.target.checked ? [...ids, c.id] : ids.filter(id => id !== c.id))} /> {c.name} · {c.whatsapp || c.mobile || 'No number'} {c.whatsapp_offers ? '· permission recorded' : ''}</label>)}</div>}
        <div className="row"><button className="btn btn-sm" disabled={!ids.length} onClick={() => changeConsent(1)}>Record permission</button><button className="btn btn-sm" disabled={!ids.length} onClick={() => changeConsent(0)}>Remove permission</button></div></div>}
      <p>If a customer replies STOP, open their record and remove permission</p>
      <div aria-live="polite">{previewError ? <span role="alert">{previewError}</span> : !currentPreview || preview.loading ? 'Counting eligible customers…' : <p><strong>{currentPreview.count} eligible customers</strong><br />{currentPreview.skippedNoConsent} skipped without permission · {currentPreview.skippedNoPhone} skipped without a phone number · {currentPreview.skippedDuplicate} duplicate numbers skipped</p>}</div>
      <p>{cost}</p><button className="btn" disabled={busy} onClick={() => { offerKey.current = null; setImage(null); setMessage(''); setAudience('ALL'); setArea(''); setIds([]); setSearch(''); setActive(null); setStatus(null); setSelectedUnknown([]); setRevision(n => n + 1) }}>New offer</button> <button className="btn btn-primary" disabled={busy || preview.loading || !!previewError || !currentPreview?.count || !image || !normalized || normalized.length > 900} onClick={send}>Send</button>
      <p>Sending pauses if the app is closed — open Past offers → View progress and press Continue</p>
    </div></div>
    {active != null && <div className="card" style={{ marginBottom: 14 }}><div className="card-head"><span className="card-title">Sending progress</span></div><div className="card-body" aria-live="polite">{statusError && <p role="alert">{statusError}</p>}{!status ? <p>Loading progress…</p> : <><p>Accepted {status.sent} · Could not send {status.failed} · May have been sent {status.unknown} · Skipped {status.skipped} · Not sent yet {status.pending}</p>{status.error && <p role="alert">{status.error}</p>}{status.status === 'ARCHIVED' ? <p>History from a restored backup — start a new offer</p> : <div className="row"><button className="btn" disabled={busy || !status.failed || status.status === 'SENDING'} onClick={() => continueRun('retry')}>Retry failed</button><button className="btn" disabled={busy || !status.pending || status.status === 'SENDING'} onClick={() => continueRun('continue')}>Continue</button><button className="btn" disabled={busy || !selectedUnknown.length || status.status === 'SENDING'} onClick={() => continueRun('unknown')}>Resend selected</button></div>}<ul>{status.recipients.map(r => <li key={r.id}>{r.status === 'UNKNOWN' && status.status !== 'ARCHIVED' && <input aria-label={`Select ${r.name} for resend`} type="checkbox" checked={selectedUnknown.includes(r.id)} onChange={e => setSelectedUnknown(e.target.checked ? [...selectedUnknown, r.id] : selectedUnknown.filter(id => id !== r.id))} />} {r.name} · {r.phone} · {labels[r.status]}{r.error ? ` · ${r.error}` : ''}{r.next ? ` · ${r.next}` : ''}</li>)}</ul></>}</div></div>}
    <div className="card"><div className="card-head"><span className="card-title">Past offers</span></div><div className="card-body">{history.loading ? <Loading rows={2} /> : history.error ? <p role="alert">{history.error}</p> : !history.data?.length ? <p>No offers sent yet.</p> : history.data.map(h => <div key={h.id} style={{ marginBottom: 12 }}><strong>{new Date(h.created_at).toLocaleString()}</strong> · {h.sent} accepted · {h.failed} could not send<div>{h.message}</div>{h.status === 'ARCHIVED' ? <p>History from a restored backup — start a new offer</p> : <button className="btn btn-sm" onClick={() => { setStatus(null); setSelectedUnknown([]); setActive(h.id) }}>View progress</button>}</div>)}</div></div>
  </div>
}
