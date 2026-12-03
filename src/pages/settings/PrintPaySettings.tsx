import React, { useEffect, useState } from 'react'
import { Field, Input, useAction } from '../../lib/ui'
import { validUpiVpa } from '../../print/upi'

export default function PrintPaySettings({ companyName }: { companyName: string }) {
  const [vpa, setVpa] = useState('')
  const [name, setName] = useState('')
  const [mode, setMode] = useState('none')
  const run = useAction()
  useEffect(() => { window.api.settings.all().then((s: any) => {
    setVpa(s.upi_vpa || ''); setName(s.upi_payee_name || ''); setMode(s.upi_qr_on || 'none')
  }) }, [])
  const save = () => run(async () => {
    if (vpa.trim() && !validUpiVpa(vpa.trim())) throw new Error('Enter a valid UPI ID, such as shop@bank')
    for (const [key, value] of Object.entries({ upi_vpa: vpa.trim(), upi_payee_name: name.trim(), upi_qr_on: mode }))
      await window.api.settings.set({ key, value })
    return true
  }, 'Payment settings saved')
  return <div className="card" style={{ marginBottom: 14 }}>
    <div className="card-head"><span className="card-title">UPI on printed bills</span><span className="spacer" /><button className="btn btn-sm" onClick={save}>Save</button></div>
    <div className="card-body"><div className="form-grid cols-2">
      <Field label="UPI ID"><Input value={vpa} onChange={e => setVpa(e.target.value)} placeholder="shop@bank" /></Field>
      <Field label="Payee name" hint={`Leave blank to use ${companyName || 'the company name'}`}><Input value={name} onChange={e => setName(e.target.value)} /></Field>
      <Field label="Show QR on"><select value={mode} onChange={e => setMode(e.target.value)}><option value="none">None</option><option value="invoice">Invoices</option><option value="invoice_estimate">Invoices and estimates</option></select></Field>
    </div></div>
  </div>
}
