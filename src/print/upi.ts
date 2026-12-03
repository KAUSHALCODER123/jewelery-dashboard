import QRCode from 'qrcode'
import { printLanguage, type PrintSettings } from './lang'

export const validUpiVpa = (vpa: string) => /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(vpa)
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, char =>
  '%' + char.charCodeAt(0).toString(16).toUpperCase())

export function upiLink({ vpa, name, amount, note, ref }: { vpa: string; name: string; amount?: number; note?: string; ref?: string }) {
  const fields: [string, string][] = [['pa', vpa], ['pn', name]]
  const fixed = Number(amount).toFixed(2)
  if (Number.isFinite(amount) && Number(fixed) > 0) fields.push(['am', fixed])
  fields.push(['cu', 'INR'])
  if (note) fields.push(['tn', note])
  if (ref) fields.push(['tr', ref])
  return 'upi://pay?' + fields.map(([k, v]) => `${k}=${encode(v)}`).join('&')
}

export function upiQrSvg(link: string): Promise<string> {
  return QRCode.toString(link, { type: 'svg', margin: 1 })
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>\"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

type UpiSettings = PrintSettings & { upi_vpa?: string; upi_payee_name?: string; upi_qr_on?: string }

/** Sales fix the amount due. Estimates and receipts use an open-amount QR. */
export async function withUpiQr(html: string, data: any, settings: UpiSettings): Promise<string> {
  const vpa = String(settings?.upi_vpa || '').trim()
  const mode = settings?.upi_qr_on
  const sale = data?.sale || {}
  const receipt = data?.receipt
  const estimate = String(sale.prefix || '').toUpperCase() === 'ESM'
  const balance = Number(sale.net_balance)
  const name = settings?.upi_payee_name?.trim() || String(data?.company?.name || '').trim()
  if (!validUpiVpa(vpa) || !name || !(mode === 'invoice_estimate' || (mode === 'invoice' && !estimate))) return html
  if (receipt ? !(Number(receipt.amount) > 0) : !Number.isFinite(balance) || balance < 0.005 || !sale.bill_no) return html
  const amount = !receipt && !estimate ? balance : undefined
  const link = upiLink({ vpa, name, amount, ...(!receipt && {
    note: `Bill ${sale.bill_no}`,
    ref: String(sale.bill_no),
  }) })
  const svg = await upiQrSvg(link)
  const { label } = printLanguage(settings)
  const caption = receipt ? label('Scan with any UPI app for future payments')
    : amount ? label('Scan to pay {amount} with any UPI app', { amount: `₹${amount.toFixed(2)}` })
    : label('Scan to pay with any UPI app')
  const block = `<div style="text-align:center;break-inside:avoid;font-size:11px"><div style="width:28mm;margin:auto">${svg}</div><div>${caption}</div><div>${esc(vpa)}</div></div>`
  // Keep the QR inside the A4 sheet, including custom layouts. Thermal bills
  // and receipts flow directly on the page and have no sheet wrapper.
  if (html.includes('<div class="sheet">') && html.endsWith('</div>')) {
    return html.slice(0, -6) + block + '</div>'
  }
  return html + block
}
