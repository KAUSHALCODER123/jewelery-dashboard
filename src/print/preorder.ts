import { dmy, money, wt } from '../lib/format'

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/**
 * The demo bill a customer takes home when they pre-book: what they booked, the
 * estimate at the booking-day rate, the advance paid and the pick-up date. It
 * is plainly marked as not a tax invoice; the real bill is made on pick-up.
 */
export function preorderSlipHtml(company: any, o: any) {
  const items = (o.items || []).map((l: any, i: number) => `
    <tr><td>${i + 1}</td><td>${esc(l.item_name)}</td>
      <td class="r">${Number(l.gross_wt) ? wt(l.gross_wt) : '—'}</td>
      <td class="r">${Number(l.rate_per_gm) ? money(l.rate_per_gm) : '—'}</td>
      <td class="r">${Number(l.amount) ? money(l.amount) : '—'}</td></tr>`).join('')
  return `<!doctype html>
<meta charset="utf-8">
<title>Pre-order ${esc(o.order_no)}</title>
<style>
  @page { size: A5; margin: 8mm; }
  body { font-family: "Segoe UI", Arial, sans-serif; font-size: 12px; margin: 0; color: #000; }
  header { text-align: center; border-bottom: 1px solid #000; padding-bottom: 6px; }
  h1 { font-size: 18px; margin: 0; }
  h2 { font-size: 14px; margin: 8px 0 2px; letter-spacing: .5px; }
  .note { font-size: 10px; }
  .meta { display: flex; justify-content: space-between; gap: 12px; margin: 10px 0; }
  .meta div { line-height: 1.6; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { border: 1px solid #000; padding: 4px 6px; text-align: left; }
  .r { text-align: right; }
  .totals { margin-left: auto; width: 60%; margin-top: 8px; }
  .totals div { display: flex; justify-content: space-between; padding: 3px 0; }
  .totals .big { font-weight: 700; font-size: 14px; border-top: 1px solid #000; }
  .pick { margin-top: 12px; padding: 8px; border: 1px dashed #000; text-align: center; font-size: 13px; }
  .sign { display: flex; justify-content: space-between; margin-top: 36px; }
</style>
<header>
  <h1>${esc(company?.name || '')}</h1>
  ${company?.address ? `<div>${esc(company.address)}</div>` : ''}
  ${company?.phone ? `<div>Phone: ${esc(company.phone)}</div>` : ''}
  <h2>PRE-ORDER / ADVANCE RECEIPT</h2>
  <div class="note">Demo bill — not a tax invoice. The final bill is made on pick-up at that day's rate unless agreed otherwise.</div>
</header>
<div class="meta">
  <div>
    <b>Customer:</b> ${esc(o.customer?.name || o.party_name)}<br>
    <b>Mobile:</b> ${esc(o.customer?.mobile || '')}<br>
    ${o.customer?.address ? `<b>Address:</b> ${esc(o.customer.address)}` : ''}
  </div>
  <div style="text-align:right">
    <b>Pre-order No:</b> ${esc(o.order_no)}<br>
    <b>Booked on:</b> ${dmy(o.order_date)}<br>
    <b>Rate on booking:</b> ₹${money(o.booking_rate)}/g
  </div>
</div>
<table>
  <thead><tr><th>#</th><th>Item</th><th class="r">Est. Wt (g)</th><th class="r">Rate ₹/g</th><th class="r">Est. Amount ₹</th></tr></thead>
  <tbody>${items}</tbody>
</table>
<div class="totals">
  <div><span>Estimated value</span><span>₹${money(o.total_amount)}</span></div>
  <div><span>Advance paid</span><span>₹${money(o.advance_amount)}</span></div>
  <div class="big"><span>Balance (estimate)</span><span>₹${money(o.balance_amount)}</span></div>
</div>
<div class="pick">Please collect on or after <b>${dmy(o.delivery_date)}</b> (${Number(o.period_days) || 0} days). Bring this slip.</div>
${o.remark ? `<p><b>Note:</b> ${esc(o.remark)}</p>` : ''}
<div class="sign"><span>Customer signature</span><span>For ${esc(company?.name || '')}</span></div>`
}
