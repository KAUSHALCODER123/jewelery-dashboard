import { dmy, wt } from '../lib/format'
import { printLanguage, type PrintSettings } from './lang'

/** The slip (jangad) another jeweller signs for goods taken to sell. */
export function sellerSlipHtml({ company, slip }: any, settings?: PrintSettings) {
  const { css, label, title, value } = printLanguage(settings)
  const settled = slip.items.some((i: any) => i.status !== 'OUT')
  const status = (i: any) => i.status === 'SOLD' ? `Sold ${i.bill_no || ''}`.trim() : i.status === 'RETURNED' ? 'Returned' : 'With seller'
  // Gold and silver grams are never added together.
  const metals = [...new Set<string>(slip.items.map((i: any) => i.metal))]
  const total = (metal: string, key: string) =>
    wt(slip.items.filter((i: any) => i.metal === metal).reduce((s: number, i: any) => s + (Number(i[key]) || 0), 0))
  return `<!doctype html>
<meta charset="utf-8">
<title>${title('Goods Slip')} ${value(slip.slip_no, '')}</title>
<style>
  @page { size:A4; margin:12mm; }
  body { font-family:"Segoe UI",Arial,sans-serif; font-size:12px; margin:0; color:#111; }
  header { text-align:center; margin-bottom:10px; }
  h1 { font-size:19px; margin:0 0 3px; }
  h2 { font-size:14px; margin:8px 0 0; }
  .who { display:flex; justify-content:space-between; gap:20px; margin:10px 0; }
  table { width:100%; border-collapse:collapse; }
  th, td { border:1px solid #888; padding:5px 6px; text-align:left; }
  thead { display:table-header-group; } tr { break-inside:avoid; }
  .r { text-align:right; }
  .note { margin:12px 0; }
  .sign { display:flex; justify-content:space-between; margin-top:50px; break-inside:avoid; }
  .sign div { border-top:1px solid #111; padding-top:4px; width:40%; text-align:center; }
  ${css}
</style>
<header>
  <h1>${value(company?.name || '', company?.name_local)}</h1>
  ${company?.address ? `<div>${value(company.address, company.address_local)}</div>` : ''}
  ${company?.phone ? `<div>${label('Phone')}: ${value(company.phone, '')}</div>` : ''}
  <h2>${label('GOODS GIVEN FOR SALE OR RETURN')}</h2>
</header>
<div class="who">
  <div><b>${value(slip.party_name, '')}</b>
    ${slip.address ? `<div>${value(slip.address, '')}</div>` : ''}
    ${slip.mobile ? `<div>${value(slip.mobile, '')}</div>` : ''}
    ${slip.gstin ? `<div>GSTIN: ${value(slip.gstin, '')}</div>` : ''}</div>
  <div class="r"><div>${label('Slip No')}: <b>${value(slip.slip_no, '')}</b></div>
    <div>${label('Date')}: ${dmy(slip.issue_date)}</div>
    ${slip.due_date ? `<div>${label('Return by')}: <b>${dmy(slip.due_date)}</b></div>` : ''}</div>
</div>
<table>
  <thead><tr><th>#</th><th>${label('Tag')}</th><th>${label('Item')}</th><th>HUID</th>
    <th class="r">${label('Purity')}</th><th class="r">${label('Gross Wt')}</th><th class="r">${label('Net Wt')}</th>
    ${settled ? `<th>${label('Status')}</th>` : ''}</tr></thead>
  <tbody>${slip.items.map((i: any, n: number) => `<tr><td>${n + 1}</td><td>${value(i.tag, '')}</td>
    <td>${value(i.item_name, '')}</td><td>${value(i.huid || '', '')}</td><td class="r">${value(i.purity, '')}</td>
    <td class="r">${wt(i.gross_wt)}</td><td class="r">${wt(i.net_wt)}</td>
    ${settled ? `<td>${value(status(i), '')}</td>` : ''}</tr>`).join('')}
  ${metals.map((m) => `<tr><td colspan="5"><b>${value(m, '')} · ${slip.items.filter((i: any) => i.metal === m).length} pcs</b></td>
    <td class="r"><b>${total(m, 'gross_wt')}</b></td><td class="r"><b>${total(m, 'net_wt')}</b></td>
    ${settled ? '<td></td>' : ''}</tr>`).join('')}</tbody>
</table>
${slip.remarks ? `<div class="note">${value(slip.remarks, '')}</div>` : ''}
<div class="note">${label('Goods remain our property until billed. Unsold pieces must be returned in the same condition.')}</div>
<div class="sign"><div>${label('Received by')}</div><div>${label('For')} ${value(company?.name || '', company?.name_local)}</div></div>`
}
