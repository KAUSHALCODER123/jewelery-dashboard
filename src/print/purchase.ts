import { money, wt, dmy } from '../lib/format'
import { DEFAULT_INVOICE_CONFIG, type InvoiceConfig } from './invoice'
import { printLanguage, type PrintLanguage, type PrintSettings } from './lang'
import shopLogo from '../assets/parivar-jewellers.jpeg?inline'

const esc = (s: any) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

const n = (v: any) => Number(v) || 0
const isOut = (l: any) => (l.direction || 'IN') === 'OUT'
/** Only print a column that carries something — a sheet of beads has no purity. */
const some = (rows: any[], f: (l: any) => number) => rows.some((l) => n(f(l)) !== 0)

/**
 * One table of material lines.
 *
 * The columns are chosen per block from what the lines actually hold, so a
 * loose-by-weight line never prints a purity, a fine weight or a wastage
 * figure it does not have — those are exactly the columns that would otherwise
 * put beads on a metal basis and read as a real touch weight on paper.
 *
 * Rate is per gram in the stored record for BOTH kinds of line: metal is quoted
 * per ten grams at the counter and divided on the way in, a loose item is quoted
 * per gram outright. So a sheet that carries both prints two rate columns rather
 * than mislabelling one of them.
 */
function materialTable(titleHtml: string, rows: any[], { label, value }: PrintLanguage) {
  const hasQty = some(rows, (l) => n(l.qty))
  const hasPurity = some(rows, (l) => n(l.purity))
  const hasWastage = some(rows, (l) => n(l.wastage_pct))
  const hasFine = some(rows, (l) => n(l.fine_plus_wastage))
  const hasHallmark = some(rows, (l) => n(l.hallmark_amount))
  const hasLoose = rows.some((l) => n(l.is_loose))
  const hasMetal = rows.some((l) => !n(l.is_loose))

  const cols: { k: string; label: string; w: number; cls: string; cell: (l: any, i: number) => string }[] = [
    { k: 'no', label: 'NO', w: 22, cls: 'c', cell: (_l, i) => String(i + 1) },
    {
      k: 'name', label: 'Particulars', w: 0, cls: 'nm',
      cell: (l) => `${value(l.item_name || '', l.print_name_local)}${n(l.is_loose) ? ` <span class="tag">${label('by wt')}</span>` : ''}` +
        (l.huid ? ` <span class="tag">${esc(l.huid)}</span>` : ''),
    },
  ]
  if (hasQty) cols.push({ k: 'qty', label: 'Qty', w: 30, cls: 'r', cell: (l) => (n(l.qty) ? money(l.qty, 0) : '') })
  cols.push({ k: 'gross', label: 'Gr.Wt', w: 62, cls: 'r', cell: (l) => wt(l.gross_wt) })
  cols.push({ k: 'net', label: 'Nt.Wt', w: 62, cls: 'r', cell: (l) => wt(l.net_wt) })
  if (hasPurity) cols.push({ k: 'purity', label: 'Purity', w: 42, cls: 'r', cell: (l) => (n(l.purity) ? money(l.purity, 1) : '') })
  if (hasWastage) cols.push({ k: 'wastage', label: 'Wst %', w: 40, cls: 'r', cell: (l) => (n(l.wastage_pct) ? money(l.wastage_pct, 2) : '') })
  if (hasFine) cols.push({ k: 'fine', label: 'Fine+Wst', w: 58, cls: 'r', cell: (l) => (n(l.fine_plus_wastage) ? wt(l.fine_plus_wastage) : '') })
  if (hasMetal) cols.push({ k: 'rate10', label: 'Rate/10g', w: 62, cls: 'r', cell: (l) => (n(l.is_loose) ? '' : money(n(l.rate) * 10)) })
  if (hasLoose) cols.push({ k: 'rate1', label: 'Rate/g', w: 50, cls: 'r', cell: (l) => (n(l.is_loose) ? money(l.rate) : '') })
  if (hasHallmark) cols.push({ k: 'hallmark', label: 'Hallmark', w: 56, cls: 'r', cell: (l) => (n(l.hallmark_amount) ? money(l.hallmark_amount) : '') })
  cols.push({ k: 'amt', label: 'Amount', w: 76, cls: 'r', cell: (l) => money(l.amount) })

  const sum = (f: (l: any) => number) => rows.reduce((s, l) => s + n(f(l)), 0)
  const totalCells = cols.map((c) => {
    if (c.k === 'name') return `<td class="r">${label('Total')}</td>`
    if (c.k === 'qty') return `<td class="r">${hasQty ? money(sum((l) => l.qty), 0) : ''}</td>`
    if (c.k === 'gross') return `<td class="r">${wt(sum((l) => l.gross_wt))}</td>`
    if (c.k === 'net') return `<td class="r">${wt(sum((l) => l.net_wt))}</td>`
    if (c.k === 'fine') return `<td class="r">${hasFine ? wt(sum((l) => l.fine_plus_wastage)) : ''}</td>`
    if (c.k === 'hallmark') return `<td class="r">${hasHallmark ? money(sum((l) => l.hallmark_amount)) : ''}</td>`
    if (c.k === 'amt') return `<td class="r">${money(sum((l) => l.amount))}</td>`
    return '<td></td>'
  }).join('')

  return `<div class="block">
    <div class="block-title">${titleHtml}</div>
    <table class="items">
      <thead><tr>${cols.map((c) => `<th${c.w ? ` style="width:${c.w}px"` : ''}>${label(c.label)}</th>`).join('')}</tr></thead>
      <tbody>
        ${rows.map((l, i) => `<tr>${cols.map((c) => `<td class="${c.cls}">${c.cell(l, i)}</td>`).join('')}</tr>`).join('')}
        <tr class="tot-row">${totalCells}</tr>
      </tbody>
    </table>
  </div>`
}

/**
 * A4 purchase bill — the shop's copy of what it bought from a supplier.
 *
 * Same frame as the sales invoice and the old gold bill (shop head, party block,
 * a lined table, totals on the right, a signature strip) so every document that
 * comes off this counter looks like it came from the same place. What differs is
 * the content: material arrives by direction, so **Material In** and **Material
 * Out** are separate blocks and only the second, when it exists, means a
 * metal-for-metal exchange. The money reads from the supplier's side — what the
 * bill is worth, what was paid in cash, what was settled in fine metal, and what
 * is left on their khata.
 *
 * Every figure comes off the saved purchase (`api.purchase.forPrint`), including
 * the weights and the fine settlement the screen shows, so the paper cannot
 * disagree with the books.
 */
export function purchaseBillHtml(data: any, cfgIn?: Partial<InvoiceConfig>, settings?: PrintSettings) {
  const cfg: InvoiceConfig = { ...DEFAULT_INVOICE_CONFIG, ...(cfgIn || {}) }
  const { company: c, bill: b, party: p, pending_balance, amount_in_words } = data
  const language = printLanguage(settings)
  const { label, title, value, css } = language
  const address = value(c?.address, c?.address_local)
  const d = data.derived || {}
  const lines: any[] = b.items || []
  const ins = lines.filter((l) => !isOut(l))
  const outs = lines.filter(isOut)
  const metal = b.metal || 'Gold'

  const block = (heading: string, rows: any[]) => rows.length
    ? materialTable(`${label(heading)} (${label(metal)})`, rows, language) : ''

  // The metal strip is the video's "Balance Wgt" — what came in, what went back,
  // and what is left. The OUT columns only earn their place on an exchange.
  const wcell = (heading: string, value: any) =>
    `<div class="wcell"><span class="wk">${label(heading)}</span><span class="wv">${wt(value)}</span></div>`
  const weightStrip = `<div class="wstrip">
    ${wcell('In — Gross', d.in_gross_wt)}
    ${wcell('In — Net', d.in_net_wt)}
    ${wcell('In — Fine', d.in_fine_wt)}
    ${d.is_exchange ? wcell('Out — Gross', d.out_gross_wt) : ''}
    ${d.is_exchange ? wcell('Out — Net', d.out_net_wt) : ''}
    ${d.is_exchange ? wcell('Out — Fine', d.out_fine_wt) : ''}
    ${d.is_exchange ? wcell('Balance Fine', d.balance_fine_wt) : ''}
  </div>`

  const fineCell = (heading: string, value: string, cls = '') =>
    `<div class="frow ${cls}"><span>${label(heading)}</span><span class="num">${value}</span></div>`

  // Settling an invoice in metal rather than rupees: the grams handed over, the
  // rate agreed and what that came to, then the fine weight still standing
  // between the shop and the supplier.
  const fineBlock = (n(b.paid_fine_wt) > 0 || d.is_exchange)
    ? `<div class="fine">
        <div class="fine-title">${label('Fine Metal Settlement')} (${label(metal)})</div>
        ${fineCell('Fine received', `${wt(d.in_fine_wt)} g`)}
        ${d.is_exchange ? fineCell('Fine handed back', `− ${wt(d.out_fine_wt)} g`) : ''}
        ${n(b.paid_fine_wt) > 0 ? fineCell('Paid in fine metal', `− ${wt(b.paid_fine_wt)} g @ ₹${money(b.paid_fine_rate)}/g`) : ''}
        ${fineCell(n(d.fine_due_wt) < 0 ? 'Fine due from supplier' : 'Fine balance',
          `${wt(Math.abs(n(d.fine_due_wt)))} g`, 'fin')}
      </div>`
    : ''

  const line = (k: string, v: string, cls = '') =>
    `<tr class="${cls}"><td class="k">${k}</td><td class="v">${v}</td></tr>`

  const heading = `${label(cfg.title && cfg.title !== DEFAULT_INVOICE_CONFIG.title ? cfg.title : 'PURCHASE BILL')}${d.is_exchange ? ` — ${label('METAL EXCHANGE')}` : ''}`

  return `<!doctype html>
<meta charset="utf-8">
<title>${title('Purchase')} ${esc(b.invoice_no)}</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; font-size: 10.5px; color: #000;
    margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { border: 1px solid #000; }
  .hd { text-align: center; padding: 6px 8px 4px; break-inside: avoid; }
  .shop-logo { display: block; width: 32mm; max-width: 100%; height: auto;
    object-fit: contain; margin: 2mm auto; break-inside: avoid; }
  .co { font-size: 20px; font-weight: 700; letter-spacing: .3px; color: ${esc(cfg.accent)}; }
  .co-sub { font-size: 10px; margin-top: 1px; }
  .ti { font-weight: 700; text-decoration: underline; font-size: 12px; margin-top: 3px; }
  .meta { display: flex; border-top: 1px solid #000; border-bottom: 1px solid #000; }
  .meta > div { padding: 5px 8px; }
  .meta .l { flex: 1.7; border-right: 1px solid #000; }
  .meta .r2 { flex: 1; }
  .meta b { display: inline-block; min-width: 92px; }
  .block { break-inside: auto; }
  .block-title { font-weight: 700; font-size: 9.5px; padding: 3px 8px 2px;
    border-bottom: 1px solid #000; background: ${esc(cfg.accent)}22; }
  table.items { width: 100%; border-collapse: collapse; table-layout: fixed; }
  /* Repeats on every page, so page two of a long bill is still readable. */
  table.items thead { display: table-header-group; }
  table.items th { border-bottom: 1px solid #000; border-right: 1px solid #000;
    padding: 3px 3px; font-size: 9px; background: ${esc(cfg.accent)}22; }
  table.items td { border-right: 1px solid #000; padding: 3px 3px; white-space: nowrap; }
  /* Only the description may wrap: a weight broken across two lines reads as two
     weights, and a fixed table layout would clip it rather than shrink the cell. */
  table.items td.nm { white-space: normal; word-wrap: break-word; overflow-wrap: break-word; }
  table.items th:last-child, table.items td:last-child { border-right: 0; }
  table.items tr { break-inside: avoid; }
  .tot-row td { border-top: 1px solid #000; font-weight: 700; }
  .c { text-align: center; } .r { text-align: right; }
  .tag { color: #555; font-size: 8.5px; }
  .wstrip { display: flex; border-top: 1px solid #000; border-bottom: 1px solid #000; }
  .wcell { flex: 1; padding: 3px 8px; border-right: 1px solid #999; }
  .wcell:last-child { border-right: 0; }
  .wk { display: block; font-size: 8.5px; color: #555; }
  .wv { display: block; font-weight: 700; }
  .split { display: flex; border-top: 1px solid #000; }
  .split .left { flex: 1.35; border-right: 1px solid #000; padding: 5px 8px; }
  .split .right { flex: 1; }
  .words { margin-bottom: 6px; }
  .narr { font-size: 9.5px; color: #333; }
  .fine { margin-top: 6px; border: 1px solid #999; padding: 3px 6px; font-size: 9.5px; }
  .fine-title { font-weight: 700; font-size: 9px; margin-bottom: 2px; }
  .frow { display: flex; justify-content: space-between; gap: 8px; padding: 1px 0; }
  .frow.fin { border-top: 1px solid #999; font-weight: 700; margin-top: 2px; padding-top: 2px; }
  table.tot { width: 100%; border-collapse: collapse; }
  table.tot td { padding: 2.5px 8px; }
  table.tot td.k { text-align: right; }
  table.tot td.v { text-align: right; width: 96px; font-weight: 600; border-left: 1px solid #000; }
  table.tot tr.grand td { border-top: 1px solid #000; font-weight: 700; font-size: 11.5px; }
  table.tot tr.bal td { border-top: 1px solid #000; font-weight: 700; font-size: 12px;
    background: ${esc(cfg.accent)}33; }
  .note { padding: 4px 8px; border-top: 1px solid #000; font-size: 9.5px; text-align: center; }
  .sign { display: flex; border-top: 1px solid #000; font-size: 10px; break-inside: avoid; }
  .sign > div { padding: 6px 8px; flex: 1; }
  .sign .s1, .sign .s2 { border-right: 1px solid #000; }
  .sign .s3 { text-align: right; font-weight: 600; }
${css}</style>
<div class="sheet">
  <div class="hd">
    ${cfg.showLogo ? `<img class="shop-logo" src="${shopLogo}" alt="Parivar Jewellers">` : ''}
    <div class="co">${value(c?.name || 'Demo', c?.name_local)}</div>
    ${address ? `<div class="co-sub">${address}</div>` : ''}
    <div class="co-sub">${label('Contact No.')}: ${esc(c?.phone || '')} ${c?.gstin ? `&nbsp;&nbsp; ${label('GST No')}: ${esc(c.gstin)}` : ''}</div>
    <div class="ti">${heading}</div>
  </div>

  <div class="meta">
    <div class="l">
      <div><b>${label('Supplier')}</b>: ${esc(b.party_name || '—')}</div>
      <div><b>${label('Address')}</b>: ${esc(p?.address || '')}</div>
      <div><b>${label('Phone')}</b>: ${esc(p?.mobile || '')}</div>
      <div><b>${label('GST No')}</b>: ${esc(p?.gstin || '')}</div>
    </div>
    <div class="r2">
      <div><b>${label('Purchase Inv')}</b>: ${esc(b.invoice_no)}</div>
      <div><b>${label('Supplier Bill')}</b>: ${esc(b.manual_no || '—')}</div>
      <div><b>${label('Date')}</b>: ${dmy(b.invoice_date)}</div>
      <div><b>${label('Metal')}</b>: ${label(metal)}</div>
      <div><b>${label('Payment')}</b>: ${label(n(b.is_credit) ? 'CREDIT' : 'CASH')}</div>
    </div>
  </div>

  ${block('Material In — Received from Supplier', ins)}
  ${block('Material Out — Returned to Supplier', outs)}
  ${weightStrip}

  <div class="split">
    <div class="left">
      <div class="words"><b>${label('Amount In Words')}:</b> ${esc(amount_in_words)}</div>
      ${b.remark ? `<div class="narr"><b>${label('Remark')}:</b> ${esc(b.remark)}</div>` : ''}
      ${fineBlock}
      <div class="narr" style="margin-top:6px">
        ${label('Goods received as recorded above. Weight is at the purity stated; wastage is the allowance agreed with the supplier and is added to the touch, not levied on it.', {}, `Goods received as recorded above. Weight is at the purity stated; wastage is the
        allowance agreed with the supplier and is added to the touch, not levied on it.`)}
      </div>
    </div>
    <div class="right">
      <table class="tot">
        ${line(label('Purchase Amount') + ':', money(b.purchase_amount))}
        ${n(d.hallmark_total) > 0 ? line(label('Hallmark / Other Charges') + ':', money(d.hallmark_total)) : ''}
        ${n(b.discount) > 0 ? line(label('Less Discount') + ':', `− ${money(b.discount)}`) : ''}
        ${n(b.return_amount) > 0 ? line(label('Less Material Returned') + ':', `− ${money(b.return_amount)}`) : ''}
        ${n(b.gst_amount) > 0 ? line(`${label('GST')} @ ${money(b.gst_pct, 2)}%:`, money(b.gst_amount)) : ''}
        ${n(b.sub_tax) > 0 ? line(label('Sub Tax') + ':', money(b.sub_tax)) : ''}
        ${n(b.tcs_amount) > 0 ? line(label('TCS') + ':', money(b.tcs_amount)) : ''}
        ${line(label('Bill Amount') + ':', money(b.bill_amount), 'grand')}
        ${n(b.paid_amount) > 0 ? line(label('Less Cash Paid') + ':', `− ${money(b.paid_amount)}`) : ''}
        ${n(b.paid_fine_amount) > 0
          ? line(`${label('Less Paid in Fine')} (${wt(b.paid_fine_wt)} g):`, `− ${money(b.paid_fine_amount)}`)
          : ''}
        ${line(label('Balance Payable') + ':', money(b.net_balance), 'bal')}
      </table>
    </div>
  </div>

  ${cfg.footerNote ? `<div class="note">${esc(cfg.footerNote)}</div>` : ''}

  ${cfg.showSignature ? `<div class="sign">
    <div class="s1">${label('Supplier Sign')}</div>
    <div class="s2">${cfg.showPendingBalance && p
      ? `${label('Supplier Khata')}: ${money(Math.abs(pending_balance))} ${label(pending_balance >= 0 ? 'Dr' : 'Cr')}`
      : ''}</div>
    <div class="s3">${label('For')} ${value(c?.name || 'Demo', c?.name_local)}</div>
  </div>` : ''}
</div>`
}
