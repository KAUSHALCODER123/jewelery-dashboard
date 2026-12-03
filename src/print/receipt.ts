import { money, dmy } from '../lib/format'
import { printLanguage, type PrintSettings } from './lang'

export function receiptHtml({ company, receipt }: any, settings?: PrintSettings) {
  const { css, label, title, value } = printLanguage(settings)
  const address = value(company?.address, company?.address_local)
  const row = (k: string, v: string) => `<div class="row"><b>${label(k)}</b><span>${v}</span></div>`
  return `<!doctype html>
<meta charset="utf-8">
<title>${title('Receipt')} ${value(receipt.voucher_no, '')}</title>
<style>
  @page { size:auto; margin:3mm; }
  body { font-family:"Segoe UI",Arial,sans-serif; font-size:12px; width:72mm; max-width:100%; margin:0; }
  header { text-align:center; margin-bottom:8px; }
  h1 { font-size:15px; margin:0 0 3px; }
  h2 { font-size:13px; margin:5px 0; }
  .row { display:flex; justify-content:space-between; gap:8px; padding:2px 0; }
  .row > span { text-align:right; overflow-wrap:anywhere; }
  .amount { border-top:1px dashed; margin-top:3px; }
  ${css}
</style>
<header>
  <h1>${value(company?.name || '', company?.name_local)}</h1>
  ${address ? `<div>${address}</div>` : ''}
  ${company?.phone ? `<div>${label('Phone')}: ${value(company.phone, '')}</div>` : ''}
  <h2>${label('RECEIPT')}</h2>
</header>
${row('Receipt No', value(receipt.voucher_no, ''))}
${row('Date', dmy(receipt.voucher_date))}
${row('Received From', value(receipt.party_name || receipt.account_name || '—', ''))}
${row('Payment Mode', label(receipt.payment_type || 'Cash'))}
${receipt.ref_no ? row('Reference', value(receipt.ref_no, '')) : ''}
${receipt.narration ? row('Remark', value(receipt.narration, '')) : ''}
<div class="amount">${row('Amount Received', `₹${money(receipt.amount)}`)}</div>`
}
