import QRCode from 'qrcode'

export const validUpiVpa = (vpa: string) => /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(vpa)

export function upiLink({ vpa, name, amount, note, ref }: { vpa: string; name: string; amount?: number; note?: string; ref?: string }) {
  const fields: [string, string][] = [['pa', vpa], ['pn', name]]
  if (Number.isFinite(amount) && Number(amount) > 0) fields.push(['am', Number(amount).toFixed(2)])
  fields.push(['cu', 'INR'])
  if (note) fields.push(['tn', note])
  if (ref) fields.push(['tr', ref])
  return 'upi://pay?' + fields.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
}

export function upiQrSvg(link: string): Promise<string> {
  return QRCode.toString(link, { type: 'svg', margin: 1 })
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>\"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

/** Append a payment block only for a configured, unpaid bill. */
export async function withUpiQr(html: string, data: any, settings: any): Promise<string> {
  const vpa = String(settings?.upi_vpa || '').trim()
  const mode = settings?.upi_qr_on
  const sale = data?.sale || {}
  const estimate = String(sale.prefix || '').toUpperCase() === 'ESM'
  const balance = Number(sale.net_balance)
  const name = String(settings?.upi_payee_name || data?.company?.name || '').trim()
  if (!validUpiVpa(vpa) || !name || !Number.isFinite(balance) || balance <= 0 ||
      !(mode === 'invoice_estimate' || (mode === 'invoice' && !estimate))) return html
  const link = upiLink({ vpa, name, amount: estimate ? undefined : balance, note: `Bill ${sale.bill_no || ''}`, ref: String(sale.bill_no || '') })
  const svg = await upiQrSvg(link)
  return html + `<div style="text-align:center;break-inside:avoid;font:11px Arial,sans-serif"><div style="width:28mm;margin:auto">${svg}</div><div>Scan to pay ₹${balance.toFixed(2)} with any UPI app</div><div>${esc(vpa)}</div></div>`
}
