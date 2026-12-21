import { invoiceHtml, type InvoiceConfig } from '../print/invoice'
import { purchaseBillHtml } from '../print/purchase'
import { urdBillHtml } from '../print/urd'
import { receiptHtml } from '../print/receipt'
import { sellerSlipHtml } from '../print/sellerSlip'
import { withUpiQr } from '../print/upi'
import {
  configForKind, kindForSalePrefix, loadTemplateStore,
  type BillKind, type TemplateStore,
} from '../print/templates'

/**
 * The design the GST bill prints with.
 *
 * Kept as a named export because it answers "what does this shop's standard bill
 * look like" — but bills themselves go through the template store below, so a
 * shop that gives its purchase bill a different design does not see that
 * design on the service bill.
 */
export async function getInvoiceConfig(): Promise<InvoiceConfig> {
  return configForKind(await getTemplateStore(), 'service')
}

/**
 * Every saved template, with each kind of bill pointed at one.
 *
 * A shop upgrading from the old single shared design has no templates saved yet,
 * so its current layout is adopted for every kind — see loadTemplateStore.
 */
export async function getTemplateStore(): Promise<TemplateStore> {
  return loadTemplateStore(await window.api.settings.all())
}

/**
 * The design a particular bill prints with.
 *
 * This is what each builder below uses, so a purchase bill never picks up the
 * GST bill's wording and a sale bill never picks up the supplier's columns.
 */
async function printConfig(kind: BillKind) {
  const settings = await window.api.settings.all()
  return { cfg: configForKind(loadTemplateStore(settings), kind), settings }
}

export async function buildInvoice(saleId: number) {
  // The series decides which design: an estimate and a GST bill are both sales
  // bills, and the shop is entitled to print them differently.
  const data = await window.api.sale.forPrint({ id: saleId })
  if (!data) return null
  const { cfg, settings } = await printConfig(kindForSalePrefix(data.sale?.prefix))
  const html = await withUpiQr(invoiceHtml(data, cfg, settings), data, settings)
  return { data, cfg, html }
}

export async function printInvoice(saleId: number) {
  const b = await buildInvoice(saleId)
  if (!b) return
  await window.api.print.html({ html: b.html })
}

export async function pdfInvoice(saleId: number) {
  const b = await buildInvoice(saleId)
  if (!b) return
  await window.api.print.pdf({
    html: b.html,
    suggestedName: `${b.data.sale.bill_no}.pdf`,
  })
}

export async function printSellerSlip(id: number) {
  const [slip, company, settings] = await Promise.all([
    window.api.sellerGoods.read({ id }), window.api.company.read(), window.api.settings.all(),
  ])
  await window.api.print.html({ html: sellerSlipHtml({ company, slip }, settings) })
}

export async function printReceipt(id: number) {
  const data = await window.api.voucher.forPrint({ id })
  if (!data) return
  const settings = await window.api.settings.all()
  const html = await withUpiQr(receiptHtml(data, settings), data, settings)
  await window.api.print.html({ html })
}

/** The old gold purchase bill — its own template, as the shop assigns it. */
export async function buildUrdBill(id: number) {
  const data = await window.api.urd.forPrint({ id })
  if (!data) return null
  const { cfg, settings } = await printConfig('oldgold')
  return { data, cfg, html: urdBillHtml(data, cfg, settings) }
}

export async function printUrdBill(id: number) {
  const b = await buildUrdBill(id)
  if (!b) return
  await window.api.print.html({ html: b.html })
}

export async function pdfUrdBill(id: number) {
  const b = await buildUrdBill(id)
  if (!b) return
  await window.api.print.pdf({ html: b.html, suggestedName: `${b.data.bill.bill_no}.pdf` })
}

/**
 * The supplier purchase bill — the shop's copy of what it bought.
 *
 * Built from the SAVED record only (`purchase.forPrint`), never from whatever
 * happens to be in the form, so an unsaved edit cannot be printed by accident.
 * Same template settings as the invoice, and the same `print.html` / `print.pdf`
 * channels: both open an OS dialog and neither writes to the database, so
 * cancelling leaves stock, payments and ledgers exactly as they were.
 */
export async function buildPurchaseBill(id: number) {
  const data = await window.api.purchase.forPrint({ id })
  if (!data) return null
  const { cfg, settings } = await printConfig('purchase')
  return { data, cfg, html: purchaseBillHtml(data, cfg, settings) }
}

export async function printPurchaseBill(id: number) {
  const b = await buildPurchaseBill(id)
  if (!b) return
  await window.api.print.html({ html: b.html })
}

export async function pdfPurchaseBill(id: number) {
  const b = await buildPurchaseBill(id)
  if (!b) return
  await window.api.print.pdf({
    html: b.html,
    suggestedName: `purchase-${b.data.bill.invoice_no}.pdf`,
  })
}

/* ────────────────────────── Sharing a bill on WhatsApp ──────────────────────
   Every bill type shares the same way: the bill is rendered once, saved as a
   PDF with no dialog, put on the clipboard, and WhatsApp is opened on the chat
   with the summary typed in. The shopkeeper attaches the paperclip (or presses
   Ctrl+V, which is already the file) and presses send.

   The PDF is what the PDF button writes — the same template, the same saved
   header, the same figures — so the customer can keep a copy that matches the
   register. Nothing is sent by the app itself, and no book is touched. */

const rupee = (v: any) => `Rs.${(Number(v) || 0).toFixed(2)}`

/** Plain-text bill summary for WhatsApp / SMS. */
export function billMessage(data: any) {
  const s = data.sale
  const c = data.company
  const n = (v: any) => (Number(v) || 0).toFixed(2)
  const lines = [
    `*${c?.name || 'Invoice'}*`,
    `Bill ${s.bill_no} — ${s.bill_date}`,
    '',
    ...(s.items || []).map((it: any) => `${it.item_name} — ${n(it.net_wt)}g — Rs.${n(it.total_amount)}`),
    '',
    `Bill Amount: Rs.${n(s.bill_amount)}`,
    ...(Number(s.gst_amount) ? [`GST: Rs.${n(s.gst_amount)}`] : []),
    `Total: Rs.${n(s.total_amount)}`,
    ...(Number(s.urd_amount) ? [`Less Old Gold: Rs.${n(s.urd_amount)}`] : []),
    ...(Number(s.amount_received) ? [`Received: Rs.${n(s.amount_received)}`] : []),
    `*Balance: Rs.${n(s.net_balance)}*`,
    '',
    'Thank you for your business.',
  ]
  return lines.join('\n')
}

/** The old gold bill, in the same shape as the sales summary. */
export function urdMessage(data: any) {
  const b = data.bill
  const c = data.company
  const n = (v: any) => (Number(v) || 0).toFixed(2)
  return [
    `*${c?.name || 'Parivar Jewellery'}*`,
    `Old Gold Bill ${b.bill_no} — ${b.bill_date}`,
    '',
    ...(b.urds || []).map(
      (u: any) => `${u.name} — ${n(u.gross_wt)}g — Rs.${n(u.amount)}`
    ),
    '',
    `Old Gold Value: Rs.${n(b.purchase_amount)}`,
    ...(Number(b.discount) ? [`Less Deduction: Rs.${n(b.discount)}`] : []),
    `Payable: Rs.${n(b.total_amount)}`,
    `Paid Now: Rs.${n(b.amount_given)}`,
    `*Balance Due: Rs.${n(b.net_balance)}*`,
  ].join('\n')
}

/** The supplier's purchase bill, the shop's own copy of what it bought. */
export function purchaseMessage(data: any) {
  const b = data.bill
  const c = data.company
  const d = data.derived || {}
  // Material Out is metal going back to the supplier, not a second purchase, so
  // the summary lists only what came in.
  const lines: any[] = (b.items || []).filter((l: any) => (l.direction || 'IN') === 'IN')
  return [
    `*${c?.name || 'Parivar Jewellery'}*`,
    `Purchase Bill ${b.invoice_no} — ${b.invoice_date}`,
    // The party record is the authority on who this was: a purchase saved from
    // a picked supplier keeps the name on the party row.
    `Supplier: ${b.party_name || data.party?.name || '—'}`,
    '',
    ...lines.map(
      (l: any) => `${l.item_name} — ${Number(l.net_wt || 0).toFixed(3)}g — ${rupee(l.amount)}`
    ),
    '',
    ...(d.in_fine_wt ? [`Fine Received: ${Number(d.in_fine_wt).toFixed(3)}g`] : []),
    ...(d.out_fine_wt ? [`Fine Returned: ${Number(d.out_fine_wt).toFixed(3)}g`] : []),
    `Bill Amount: ${rupee(b.bill_amount)}`,
    ...(Number(b.paid_amount) ? [`Less Paid: ${rupee(b.paid_amount)}`] : []),
    `*Balance Payable: ${rupee(b.net_balance)}*`,
  ].join('\n')
}

/** Phone to send a bill to, preferring the number written on the bill itself. */
function mobileFor(onBill: any, party: any) {
  return onBill?.mobile || party?.whatsapp || party?.mobile || ''
}

/**
 * Render a bill to PDF, put it on the clipboard and open WhatsApp on the chat.
 *
 * Returns what happened so the screen can say the useful thing: the file name
 * that was sent, whether the clipboard took it, and where to look if it did not.
 */
export async function shareBillOnWhatsApp(o: {
  html: string; fileName: string; mobile?: string; text: string
}) {
  const pdf = await window.api.print.pdfFile({ html: o.html, fileName: o.fileName })
  if (!pdf?.ok || !pdf.filePath) throw new Error(pdf?.error || 'Could not prepare the bill PDF')
  const res = await window.api.send.whatsappFile({
    mobile: o.mobile, text: o.text, filePath: pdf.filePath,
  })
  if (!res?.ok) throw new Error(res?.error || 'Could not open WhatsApp')
  return { filePath: pdf.filePath, fileName: o.fileName, attached: !!res.attached, pasted: !!res.pasted, attachError: res.attachError }
}

/** Share a sales bill / estimate with its PDF. */
export async function shareInvoice(saleId: number) {
  const b = await buildInvoice(saleId)
  if (!b) throw new Error('That bill could not be read')
  const s = b.data.sale
  return shareBillOnWhatsApp({
    html: b.html,
    // bill_no already carries the series ("Service1"), the same as the PDF button.
    fileName: `${s.bill_no}.pdf`,
    mobile: mobileFor({ mobile: s.mobile }, b.data.party),
    text: billMessage(b.data),
  })
}

/** Share an old gold purchase bill with its PDF. */
export async function shareUrdBill(id: number) {
  const b = await buildUrdBill(id)
  if (!b) throw new Error('That old gold bill could not be read')
  return shareBillOnWhatsApp({
    html: b.html,
    fileName: `old-gold-${b.data.bill.bill_no}.pdf`,
    mobile: mobileFor(b.data.bill, b.data.party),
    text: urdMessage(b.data),
  })
}

/** Share a supplier purchase bill with its PDF. */
export async function sharePurchaseBill(id: number) {
  const b = await buildPurchaseBill(id)
  if (!b) throw new Error('That purchase bill could not be read')
  return shareBillOnWhatsApp({
    html: b.html,
    fileName: `purchase-${b.data.bill.invoice_no}.pdf`,
    // A purchase head carries no mobile of its own — the supplier's number is
    // the only place to send it to.
    mobile: mobileFor(null, b.data.party),
    text: purchaseMessage(b.data),
  })
}
