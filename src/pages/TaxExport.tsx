import React, { useState } from 'react'
import { Field, Input, Loading, Modal, useAction, useAsync, useToast } from '../lib/ui'

type Dates = { from: string; to: string }
type Preview = Awaited<ReturnType<typeof window.api.taxExport.gstr1Preview>>

export function TallyExportButton(dates: Dates) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="btn btn-sm" onClick={() => setOpen(true)}>Export for Tally</button>
    {open && <TallyExportDialog dates={dates} close={() => setOpen(false)} />}
  </>
}

function TallyExportDialog({ dates, close }: { dates: Dates; close: () => void }) {
  const config = useAsync(() => window.api.taxExport.tallyConfig(), [])
  const permissions = useAsync(() => window.api.auth.permissions(), [])
  const [range, setRange] = useState(dates)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const run = useAction()
  const { push } = useToast()
  const ledgerMap = { ...config.data?.ledgerMap, ...edits }
  async function saveMapping() {
    setBusy(true)
    try {
      await run(() => window.api.settings.set({ key: 'tally_ledger_map', value: JSON.stringify(ledgerMap) }),
        'Tally ledger names saved')
    } finally {
      setBusy(false)
    }
  }
  async function saveFiles() {
    setBusy(true)
    try {
      const result = await run(() => window.api.taxExport.tally({ ...range, ledgerMap }))
      if (result?.saved) {
        push('ok', `Saved ledgers and ${result.count} Tally vouchers`)
        close()
      }
    } finally {
      setBusy(false)
    }
  }
  return <Modal title="Export for Tally" wide onClose={() => { if (!busy) close() }} footer={
    <>
      {permissions.data?.manage_settings && <button className="btn" disabled={busy || !config.data}
        onClick={saveMapping}>Save ledger names</button>}
      <span className="spacer" />
      <button className="btn btn-primary" onClick={saveFiles}
        disabled={busy || !config.data || !range.from || !range.to || range.from > range.to}>Save XML files</button>
    </>
  }>
    <div className="form-grid cols-2">
      <Field label="From"><Input type="date" aria-label="Tally export from" value={range.from} max={range.to}
        onChange={e => setRange({ ...range, from: e.target.value })} /></Field>
      <Field label="To"><Input type="date" aria-label="Tally export to" value={range.to} min={range.from}
        onChange={e => setRange({ ...range, to: e.target.value })} /></Field>
    </div>
    <p className="hint">Import the ledgers file in Tally first, then the vouchers file. UPI goes to the Bank ledger.</p>
    {config.loading && <Loading rows={4} />}
    {config.error && <p role="alert">{config.error}</p>}
    {config.data && <details>
      <summary>Ledger names</summary>
      <div className="form-grid cols-2" style={{ marginTop: 12 }}>
        {config.data.fields.map(({ id, label }) => <Field key={id} label={label}>
          <Input aria-label={label} value={ledgerMap[id]} placeholder={label}
            onChange={e => setEdits({ ...edits, [id]: e.target.value })} />
        </Field>)}
      </div>
    </details>}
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
