import React, { useState } from 'react'
import { Check, Field, Input, Loading, Modal, Select, useAction, useAsync, useToast } from '../lib/ui'

type Dates = { from: string; to: string }
type Preview = Awaited<ReturnType<typeof window.api.taxExport.gstr1Preview>>

export function TallyExportButton(dates: Dates) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="btn btn-sm" onClick={() => setOpen(true)}>Send to Tally</button>
    {open && <TallyExportDialog dates={dates} close={() => setOpen(false)} />}
  </>
}

type SendResult = Awaited<ReturnType<typeof window.api.taxExport.tallySend>>

function TallyExportDialog({ dates, close }: { dates: Dates; close: () => void }) {
  const config = useAsync(() => window.api.taxExport.tallyConfig(), [])
  const permissions = useAsync(() => window.api.auth.permissions(), [])
  const [range, setRange] = useState(dates)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [connectionEdits, setConnectionEdits] = useState<Partial<TallyConnection>>({})
  const [companies, setCompanies] = useState<string[]>()
  const [openingBalances, setOpeningBalances] = useState(false)
  const [busy, setBusy] = useState<'' | 'saving' | 'checking' | 'sending'>('')
  const [result, setResult] = useState<SendResult>()
  const run = useAction()
  const { push } = useToast()
  const ledgerMap = { ...config.data?.ledgerMap, ...edits }
  const connection = { host: '', port: '', company: '', ...config.data?.connection, ...connectionEdits }
  const options = { ...range, ledgerMap, connection, openingBalances }
  const invalid = !!busy || !config.data || !range.from || !range.to || range.from > range.to
  async function during(state: typeof busy, work: () => Promise<void>) {
    setBusy(state)
    try { await work() } finally { setBusy('') }
  }
  const saveSettings = () => during('saving', async () => {
    await run(async () => {
      await window.api.settings.set({ key: 'tally_ledger_map', value: JSON.stringify(ledgerMap) })
      await window.api.settings.set({ key: 'tally_connection', value: JSON.stringify(connection) })
    }, 'Tally settings saved')
  })
  const checkConnection = () => during('checking', async () => {
    setCompanies(undefined)
    const open = await run(() => window.api.taxExport.tallyCompanies({ connection }))
    if (!open) return
    setCompanies(open)
    if (open.length === 1) setConnectionEdits(e => ({ ...e, company: open[0] }))
  })
  const send = () => during('sending', async () => {
    setResult(undefined)
    const sent = await run(() => window.api.taxExport.tallySend(options))
    if (!sent) return
    setResult(sent)
    if (!sent.stopped && !sent.failed.length) push('ok', `Sent ${sent.sent} vouchers to ${sent.company}`)
  })
  const saveFiles = () => during('saving', async () => {
    const saved = await run(() => window.api.taxExport.tally(options))
    if (saved?.saved) {
      push('ok', `Saved ledgers and ${saved.count} Tally vouchers`)
      close()
    }
  })
  return <Modal title="Send to Tally" wide onClose={() => { if (!busy) close() }} footer={
    <>
      {permissions.data?.manage_settings && <button className="btn" disabled={!!busy || !config.data}
        onClick={saveSettings}>Save settings</button>}
      <span className="spacer" />
      <button className="btn" onClick={saveFiles} disabled={invalid}>Save XML files</button>
      {!window.api.cloud && <button className="btn btn-primary" onClick={send} disabled={invalid}>
        {busy === 'sending' ? 'Sending…' : 'Send now'}</button>}
    </>
  }>
    <div className="form-grid cols-2">
      <Field label="From"><Input type="date" aria-label="Tally export from" value={range.from} max={range.to}
        onChange={e => setRange({ ...range, from: e.target.value })} /></Field>
      <Field label="To"><Input type="date" aria-label="Tally export to" value={range.to} min={range.from}
        onChange={e => setRange({ ...range, to: e.target.value })} /></Field>
    </div>
    <p className="hint">Sends every money entry for these dates: sales, purchases, returns, old gold, receipts,
      payments, orders, saving schemes, karagir labour and refining. Gold weights and stock stay here.
      {window.api.cloud && 'Save the two files, then import them in Tally on the shop computer. '}You can send the same dates again: Tally updates those vouchers. If you delete a bill here after sending it,
      delete it in Tally too.</p>
    {config.loading && <Loading rows={4} />}
    {config.error && <p role="alert">{config.error}</p>}
    {config.data && <>
      <div className="form-grid cols-2" style={{ marginTop: 12 }}>
        <Field label="Company in Tally" hint={companies && !companies.length ? 'No company is open in Tally.' : undefined}>
          {companies?.length
            ? <Select aria-label="Company in Tally" placeholder="Choose the company"
                value={companies.includes(connection.company) ? connection.company : ''}
                options={companies.map(name => ({ value: name, label: name }))}
                onChange={company => setConnectionEdits({ ...connectionEdits, company })} />
            : <Input aria-label="Company in Tally" value={connection.company}
                onChange={e => setConnectionEdits({ ...connectionEdits, company: e.target.value })} />}
        </Field>
        {!window.api.cloud && <Field label="Tally on this computer or network">
          <button className="btn" disabled={!!busy} onClick={checkConnection}>
            {busy === 'checking' ? 'Checking…' : 'Find open companies'}</button>
        </Field>}
      </div>
      <Check checked={openingBalances} onChange={setOpeningBalances}
        label="Also set opening balances. Replaces the ones in Tally, so use it only the first time." />
      {!window.api.cloud && <details style={{ marginTop: 12 }}>
        <summary>Tally is on another computer</summary>
        <div className="form-grid cols-2" style={{ marginTop: 12 }}>
          <Field label="Computer address"><Input aria-label="Tally computer address" value={connection.host}
            onChange={e => setConnectionEdits({ ...connectionEdits, host: e.target.value })} /></Field>
          <Field label="Port"><Input aria-label="Tally port" inputMode="numeric" value={connection.port}
            onChange={e => setConnectionEdits({ ...connectionEdits, port: e.target.value })} /></Field>
        </div>
      </details>}
      <details style={{ marginTop: 12 }}>
        <summary>Ledger names</summary>
        <div className="form-grid cols-2" style={{ marginTop: 12 }}>
          {config.data.fields.map(({ id, label }) => <Field key={id} label={label}>
            <Input aria-label={label} value={ledgerMap[id]} placeholder={label}
              onChange={e => setEdits({ ...edits, [id]: e.target.value })} />
          </Field>)}
        </div>
      </details>
    </>}
    {result && <div role="status" style={{ marginTop: 12 }}>
      <strong>Sent {result.sent} of {result.total} vouchers to {result.company}.</strong>
      {result.stopped && <p role="alert">Stopped partway. {result.stopped} Then send the same dates again.</p>}
      {!!result.failed.length && <>
        <p>Tally refused these. Fix them and send again:</p>
        <ul aria-label="Refused by Tally">
          {result.failed.map((f, i) => <li key={i}><strong>{f.document}</strong> {f.message}</li>)}
        </ul>
      </>}
    </div>}
  </Modal>
}

export function Gstr1ExportButton({ to }: { to: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="btn btn-sm" onClick={() => setOpen(true)}>GSTR-1 file (JSON)</button>
    {open && <Gstr1ExportDialog initialMonth={to.slice(0, 7)} close={() => setOpen(false)} />}
  </>
}

function Gstr1ExportDialog({ initialMonth, close }: { initialMonth: string; close: () => void }) {
  const [filingMonth, setFilingMonth] = useState(initialMonth)
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const run = useAction()
  const { push } = useToast()
  const [year, month] = filingMonth.split('-').map(Number)
  const valid = Number.isInteger(month) && month >= 1 && month <= 12 &&
    filingMonth >= '2017-07' && filingMonth <= '9999-12'
  async function review() {
    setBusy(true)
    setPreview(undefined)
    try {
      setPreview(await run(() => window.api.taxExport.gstr1Preview({ month, year })))
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!preview) return
    setBusy(true)
    try {
      const result = await run(() => window.api.taxExport.gstr1({ month, year, review: preview.review }))
      if (result?.saved) {
        push('ok', 'GSTR-1 JSON file saved')
        close()
      }
    } finally {
      setBusy(false)
    }
  }
  return <Modal title="GSTR-1 file (JSON)" onClose={() => { if (!busy) close() }} footer={
    <>
      <button className="btn" disabled={busy || !valid} onClick={review}>Check for problems</button>
      <button className="btn btn-primary" disabled={busy || !preview || preview.problems.some(p => p.blocking)}
        onClick={save}>Save JSON</button>
    </>
  }>
    <Field label="Filing month"><Input type="month" aria-label="Filing month" min="2017-07" max="9999-12"
      disabled={busy} value={filingMonth} onChange={e => { setFilingMonth(e.target.value); setPreview(undefined) }} /></Field>
    {preview && (preview.problems.length ? <ul aria-label="Pre-flight problems">
      {preview.problems.map((p, i) => <li key={i}>
        <strong>{p.blocking ? 'Fix' : 'Review'}{p.document && ` · ${p.document}`}</strong> {p.message}
      </li>)}
    </ul> : <p role="status">No problems found for this month.</p>)}
  </Modal>
}
