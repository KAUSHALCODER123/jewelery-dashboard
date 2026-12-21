/** What the desktop app did through Windows, done by the browser on this device. */
import { call } from './api'

/**
 * Where this device's bills come out: its own printer, or the counter's. The
 * "station" is the counter computer, which also prints what everyone else sends.
 */
export type PrintMode = 'here' | 'counter' | 'station'
const KEY = 'parivar-print-mode'
export const printMode = (): PrintMode => (localStorage.getItem(KEY) as PrintMode) || 'here'
export const setPrintMode = (mode: PrintMode) => localStorage.setItem(KEY, mode)

const titleOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').title

/** Print on this device. Resolves once the print window has closed. */
export async function printHere(html: string, title?: string) {
  const frame = document.createElement('iframe')
  // The document may show pictures and open the print window. It may not run code.
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals')
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:1200px;border:0'
  frame.srcdoc = html
  const pageTitle = document.title
  try {
    await new Promise<void>((done) => { frame.onload = () => done(); document.body.append(frame) })
    const doc = frame.contentDocument!
    // Printing before the logo has decoded lays the header out around nothing.
    await doc.fonts?.ready.catch(() => {})
    await Promise.all([...doc.images].map((i) => i.decode().catch(() => {})))
    if (title) { doc.title = title; document.title = title } // the name "Save as PDF" suggests
    const closed = new Promise<void>((done) => frame.contentWindow!.addEventListener('afterprint', () => done()))
    frame.contentWindow!.focus()
    frame.contentWindow!.print()
    // Some tablets never say the window closed.
    await Promise.race([closed, new Promise((r) => setTimeout(r, 1500))])
    return { ok: true }
  } finally {
    document.title = pageTitle
    window.setTimeout(() => frame.remove(), 60_000)
  }
}

export async function print({ html, title, here }: { html: string; title?: string; here?: boolean }) {
  if (here || printMode() !== 'counter') return printHere(html, title)
  await call('counter:send', { title: title || titleOf(html), html })
  window.dispatchEvent(new Event('parivar-sent-to-counter'))
  return { ok: true }
}

export function saveText({ content, suggestedName }: { content: string; suggestedName: string }) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url; a.download = suggestedName
  document.body.append(a); a.click(); a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return { ok: true, filePath: suggestedName }
}

/** The same rule as electron/phone.cjs: a bare 10-digit number is Indian. */
function phone(raw?: string) {
  const d = String(raw || '').replace(/\D/g, '').replace(/^0+/, '')
  return d.length === 10 ? `91${d}` : d
}
function open(url: string) {
  // With "noopener" the browser returns null even when it worked, so cut the tie by hand.
  const w = window.open(url, '_blank')
  if (!w) return { ok: false, error: 'The browser blocked the new window. Allow pop-ups for this site and try again.' }
  w.opener = null
  return { ok: true }
}
export function whatsapp({ mobile, text }: { mobile?: string; text?: string }) {
  const p = phone(mobile)
  if (!p) return { ok: false, error: 'No mobile number on this record' }
  return open(`https://wa.me/${p}?text=${encodeURIComponent(text || '')}`)
}
export function sms({ mobile, text }: { mobile?: string; text?: string }) {
  const p = phone(mobile)
  if (!p) return { ok: false, error: 'No mobile number on this record' }
  location.href = `sms:${p}?body=${encodeURIComponent(text || '')}`
  return { ok: true }
}
export function email(p: { email?: string; subject?: string; text?: string }) {
  if (!p.email) return { ok: false, error: 'No email address on this record' }
  location.href = `mailto:${p.email}?subject=${encodeURIComponent(p.subject || '')}&body=${encodeURIComponent(p.text || '')}`
  return { ok: true }
}
