import React, { useState } from 'react'
import { Check, Field, Input, Loading, useAction, useAsync } from '../../lib/ui'
import { validUpiVpa } from '../../print/upi'

const defaults = {
  upi_vpa: '', upi_payee_name: '', upi_qr_on: 'none',
  print_language: 'en', print_bilingual: '1',
  tag_print_mode: 'driver', tspl_printer: '', tspl_dpi: '203',
  tspl_width_mm: '100', tspl_height_mm: '15', tspl_gap_mm: '2',
  tspl_offset_x_mm: '0', tspl_offset_y_mm: '0', tspl_code: '128', tspl_density: '8',
}
const presets = [
  { title: 'Dumbbell 95×12', width: '95', height: '12' },
  { title: 'Dumbbell 100×15', width: '100', height: '15' },
  { title: 'Rectangle 50×25', width: '50', height: '25' },
]
const measurements = [
  ['tspl_width_mm', 'Width (mm)', 25, 110, 0.01],
  ['tspl_height_mm', 'Height (mm)', 12, 100, 0.01],
  ['tspl_gap_mm', 'Gap (mm)', 0, 20, 0.01],
  ['tspl_offset_x_mm', 'Horizontal offset (mm)', -10, 10, 0.01],
  ['tspl_offset_y_mm', 'Vertical offset (mm)', -10, 10, 0.01],
  ['tspl_density', 'Density', 0, 15, 1],
] as const

export default function PrintPaySettings({ companyName }: { companyName: string }) {
  const settings = useAsync(() => window.api.settings.all(), [])
  if (settings.loading) return <Loading rows={2} />
  if (!settings.data) return null
  return <PrintPayForm companyName={companyName} settings={settings.data} />
}

function PrintPayForm({ companyName, settings }: { companyName: string; settings: Record<string, string> }) {
  const [form, setForm] = useState({ ...defaults, ...settings })
  const [busy, setBusy] = useState(false)
  const run = useAction()
  const tspl = form.tag_print_mode === 'tspl'
  const printers = useAsync(() => tspl ? window.api.rawPrint.printers() : Promise.resolve([]), [tspl])
  const change = (key: keyof typeof defaults, value: string) => setForm(prev => ({ ...prev, [key]: value }))
  const job = Object.fromEntries(Object.keys(defaults).filter(key => key.startsWith('tspl_')).map(key => [key, form[key]]))

  const validate = () => {
    if (!form.tspl_printer) throw new Error('Select a tag printer')
    for (const [key, label, min, max, step] of measurements) {
      const n = Number(form[key])
      if (!form[key].trim() || !Number.isFinite(n) || n < min || n > max || (step === 1 && !Number.isInteger(n))) {
        throw new Error(`Enter ${label.toLowerCase()} between ${min} and ${max}`)
      }
    }
  }
  const save = async () => {
    setBusy(true)
    try {
      await run(async () => {
        const vpa = form.upi_vpa.trim()
        if (vpa && !validUpiVpa(vpa)) throw new Error('Enter a valid UPI ID, such as shop@bank')
        if (tspl) validate()
        const values = Object.fromEntries(Object.keys(defaults).map(key => [key, form[key]]))
        return window.api.settings.savePrint({ ...values, upi_vpa: vpa, upi_payee_name: form.upi_payee_name.trim() })
      }, 'Print settings saved')
    } finally { setBusy(false) }
  }
  const testTag = async () => {
    setBusy(true)
    try {
      await run(async () => {
        validate()
        await window.api.rawPrint.testTag(job)
        return true
      }, 'Test tag sent to the printer')
    } finally { setBusy(false) }
  }

  return <div className="card" style={{ marginBottom: 14 }}>
    <div className="card-head"><span className="card-title">Payments and printing</span><span className="spacer" />
      <button className="btn btn-sm" disabled={busy} onClick={save}>Save print settings</button></div>
    <div className="card-body">
      <div className="section-title">UPI on printed bills</div>
      <div className="form-grid cols-2">
        <Field label="UPI ID"><Input value={form.upi_vpa} onChange={e => change('upi_vpa', e.target.value)} placeholder="shop@bank" /></Field>
        <Field label="Payee name" hint={`Leave blank to use ${companyName || 'the company name'}`}>
          <Input value={form.upi_payee_name} onChange={e => change('upi_payee_name', e.target.value)} /></Field>
        <Field label="Show payment QR on">
          <select value={form.upi_qr_on} onChange={e => change('upi_qr_on', e.target.value)}>
            <option value="none">None</option><option value="invoice">Invoices and receipts</option>
            <option value="invoice_estimate">Invoices, estimates and receipts</option>
          </select>
        </Field>
      </div>
      <div className="section-title" style={{ marginTop: 12 }}>Bill language</div>
      <div className="form-grid cols-2">
        <Field label="Print language">
          <select value={form.print_language} onChange={e => change('print_language', e.target.value)}>
            <option value="en">English</option><option value="hi">Hindi</option>
            <option value="gu">Gujarati</option><option value="mr">Marathi</option>
          </select>
        </Field>
        {form.print_language !== 'en' && <Check label="Print English below local text" checked={form.print_bilingual !== '0'}
          onChange={value => change('print_bilingual', value ? '1' : '0')} />}
      </div>
      <div className="section-title" style={{ marginTop: 12 }}>Tag printer</div>
      <div className="form-grid cols-2">
        <Field label="Tag print mode">
          <select value={form.tag_print_mode} onChange={e => change('tag_print_mode', e.target.value)}>
            <option value="driver">Windows print dialog</option><option value="tspl">Direct TSPL</option>
          </select>
        </Field>
        {tspl && <>
          <Field label="Installed tag printer">
            <div className="row">
              <select value={form.tspl_printer} onChange={e => change('tspl_printer', e.target.value)}>
                <option value="">Select a printer</option>
                {form.tspl_printer && !printers.data?.includes(form.tspl_printer) &&
                  <option value={form.tspl_printer}>{form.tspl_printer} (saved)</option>}
                {(printers.data || []).map(name => <option key={name}>{name}</option>)}
              </select>
              <button className="btn btn-sm" disabled={printers.loading} onClick={printers.reload}>Refresh</button>
            </div>
          </Field>
          <Field label="Tag size preset" className="span-2">
            <div className="row wrap">{presets.map(({ title, width, height }) =>
              <button key={title} className="btn btn-sm"
                onClick={() => setForm(prev => ({ ...prev, tspl_width_mm: width, tspl_height_mm: height }))}>{title}</button>)}</div>
          </Field>
          <Field label="Printer resolution">
            <select value={form.tspl_dpi} onChange={e => change('tspl_dpi', e.target.value)}>
              <option value="203">203 dpi</option><option value="300">300 dpi</option>
            </select>
          </Field>
          <Field label="Tag code">
            <select value={form.tspl_code} onChange={e => change('tspl_code', e.target.value)}>
              <option value="128">Code 128</option><option value="QR">QR</option>
            </select>
          </Field>
          {measurements.map(([key, label, min, max, step]) => <Field key={key} label={label}>
            <Input type="number" value={form[key]} min={min} max={max} step={step} onChange={e => change(key, e.target.value)} />
          </Field>)}
          <div><button className="btn" disabled={busy} onClick={testTag}>Print test tag</button></div>
        </>}
      </div>
    </div>
  </div>
}
