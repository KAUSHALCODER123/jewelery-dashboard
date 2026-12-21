/**
 * A barcode label laid out from a saved profile, for any label printer.
 *
 * The fixed sizes in barcode.ts were each tuned for one kind of stock. Shops run
 * every make of printer (TSC, Zebra, Godex, Argox, TVS, Honeywell…) on every size
 * of tag, and all of them come with a Windows driver. So the profile describes
 * only the STOCK — label size, how many across, gaps — and where this printer
 * really puts the print (offsets, rotation). The page is sent through the
 * printer's own driver at exactly that size, which is what makes it universal.
 */
// Only the encoder: the package's entry also loads its PNG/file renderers,
// which need Node's fs and break any bundle that is not the browser's.
import { create as createQr } from 'qrcode/lib/core/qrcode'
import { barcodeSvg, type LabelTag } from './barcode'

export type LabelImagePos = 'left' | 'right' | 'top'

export type LabelProfile = {
  /** 'roll': one row of labels per page (thermal roll). 'a4': a sheet of labels. */
  paper: 'roll' | 'a4'
  widthMm: number
  heightMm: number
  /** Labels across the roll or sheet. */
  cols: number
  gapXMm: number
  /** A4 only: space between rows. A roll's gap is found by the printer itself. */
  gapYMm: number
  /** A4 only: page margins before the first label. */
  marginTopMm: number
  marginLeftMm: number
  /**
   * How much of the label's width can carry print, from its left edge. Less than
   * the width on dumbbell and rat-tail tags, whose tail wraps round the piece.
   */
  printWidthMm: number
  /** Where this printer really lands the print: + moves it right / down on the paper. */
  offsetXMm: number
  offsetYMm: number
  /** For printers that feed the stock upside down. */
  rotate180: boolean
  code: '128' | 'QR' | 'none'
  barcodeHeightMm: number
  fontPt: number
  showTagText: boolean
  showItem: boolean
  showPurity: boolean
  showGross: boolean
  showNet: boolean
  showHuid: boolean
  showSize: boolean
  showShop: boolean
  /** data:image/png or data:image/jpeg URL, or '' for none. */
  image: string
  imagePos: LabelImagePos
  /** Width of the image for left/right, height for top. */
  imageMm: number
}

export const DEFAULT_LABEL_PROFILE: LabelProfile = {
  paper: 'roll', widthMm: 50, heightMm: 25, cols: 1, gapXMm: 2, gapYMm: 0,
  marginTopMm: 10, marginLeftMm: 5, printWidthMm: 50, offsetXMm: 0, offsetYMm: 0,
  rotate180: false, code: '128', barcodeHeightMm: 7, fontPt: 7,
  showTagText: true, showItem: true, showPurity: true, showGross: true, showNet: true,
  showHuid: false, showSize: false, showShop: false,
  image: '', imagePos: 'left', imageMm: 10,
}

/** Common stock, so most shops only pick one and print a test. */
export const LABEL_PRESETS: { title: string; profile: Partial<LabelProfile> }[] = [
  { title: 'Rectangle 50 × 25', profile: { paper: 'roll', widthMm: 50, heightMm: 25, cols: 1, printWidthMm: 50, barcodeHeightMm: 7, fontPt: 7 } },
  { title: 'Rectangle 38 × 25', profile: { paper: 'roll', widthMm: 38, heightMm: 25, cols: 1, printWidthMm: 38, barcodeHeightMm: 7, fontPt: 6 } },
  { title: '2-up 38 × 25 roll', profile: { paper: 'roll', widthMm: 38, heightMm: 25, cols: 2, gapXMm: 2, printWidthMm: 38, barcodeHeightMm: 7, fontPt: 6 } },
  { title: 'Dumbbell 95 × 12', profile: { paper: 'roll', widthMm: 95, heightMm: 12, cols: 1, printWidthMm: 30, barcodeHeightMm: 4, fontPt: 5.5 } },
  { title: 'Rat-tail 100 × 15', profile: { paper: 'roll', widthMm: 100, heightMm: 15, cols: 1, printWidthMm: 30, barcodeHeightMm: 5, fontPt: 6 } },
  { title: 'A4 sheet 65 (38 × 21)', profile: { paper: 'a4', widthMm: 38, heightMm: 21, cols: 5, gapXMm: 2, gapYMm: 0, marginTopMm: 11, marginLeftMm: 5, printWidthMm: 38, barcodeHeightMm: 6, fontPt: 5.5 } },
  { title: 'A4 sheet 24 (64 × 34)', profile: { paper: 'a4', widthMm: 64, heightMm: 34, cols: 3, gapXMm: 2, gapYMm: 1, marginTopMm: 13, marginLeftMm: 6, printWidthMm: 64, barcodeHeightMm: 9, fontPt: 7 } },
]

const clamp = (v: any, min: number, max: number, fallback: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/**
 * A profile safe to lay out, whatever was stored or typed. Every number is held
 * to what a label printer can take, so a stray entry cannot produce a page the
 * driver rejects or a layout with negative room.
 */
export function normalizeLabelProfile(raw: any): LabelProfile {
  let src: any = raw
  if (typeof raw === 'string') {
    try { src = raw ? JSON.parse(raw) : {} } catch { src = {} }
  }
  const d = DEFAULT_LABEL_PROFILE
  const p = { ...d, ...(src && typeof src === 'object' ? src : {}) }
  const widthMm = clamp(p.widthMm, 10, 210, d.widthMm)
  const image = typeof p.image === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(p.image)
    ? p.image : ''
  return {
    paper: p.paper === 'a4' ? 'a4' : 'roll',
    widthMm,
    heightMm: clamp(p.heightMm, 8, 297, d.heightMm),
    cols: Math.round(clamp(p.cols, 1, 10, 1)),
    gapXMm: clamp(p.gapXMm, 0, 50, d.gapXMm),
    gapYMm: clamp(p.gapYMm, 0, 50, d.gapYMm),
    marginTopMm: clamp(p.marginTopMm, 0, 50, d.marginTopMm),
    marginLeftMm: clamp(p.marginLeftMm, 0, 50, d.marginLeftMm),
    printWidthMm: clamp(p.printWidthMm, 5, widthMm, widthMm),
    offsetXMm: clamp(p.offsetXMm, -20, 20, 0),
    offsetYMm: clamp(p.offsetYMm, -20, 20, 0),
    rotate180: !!p.rotate180,
    code: p.code === 'QR' || p.code === 'none' ? p.code : '128',
    barcodeHeightMm: clamp(p.barcodeHeightMm, 2, 60, d.barcodeHeightMm),
    fontPt: clamp(p.fontPt, 3, 24, d.fontPt),
    showTagText: !!p.showTagText, showItem: !!p.showItem, showPurity: !!p.showPurity,
    showGross: !!p.showGross, showNet: !!p.showNet, showHuid: !!p.showHuid,
    showSize: !!p.showSize, showShop: !!p.showShop,
    image,
    imagePos: p.imagePos === 'right' || p.imagePos === 'top' ? p.imagePos : 'left',
    imageMm: clamp(p.imageMm, 2, 100, d.imageMm),
  }
}

/** Code 128 (Set B) width of a value, in narrow-bar modules, quiet zones excluded. */
export const code128Modules = (value: string) => 11 * (value.length + 3) + 2

/** Width the barcode gets on this profile's label, in mm. */
export function barcodeAreaMm(p: LabelProfile): number {
  const side = p.image && p.imagePos !== 'top' ? p.imageMm + 1 : 0
  return Math.max(0, p.printWidthMm - 2 - side)
}

/**
 * Whether a Code 128 value is likely to scan on this label. A narrow bar under
 * two printer dots (0.25 mm at 203 dpi) is where cheap scanners start to miss.
 */
export function barcodeWarning(p: LabelProfile, sample = 'RIN00012'): string {
  if (p.code !== '128') return ''
  const bar = barcodeAreaMm(p) / code128Modules(sample)
  return bar < 0.25
    ? `The barcode's thinnest bar is ${bar.toFixed(2)} mm — under 0.25 mm many scanners miss it. Give it more width or a shorter tag number.`
    : ''
}

/**
 * Whether everything ticked fits the label's height. Lines that do not fit are
 * cut off at the label's edge, so the setup says so before a roll is wasted.
 */
export function heightWarning(p: LabelProfile): string {
  const lines = [p.showTagText || p.showPurity, p.showItem, p.showGross || p.showNet,
    p.showHuid || p.showSize, p.showShop].filter(Boolean).length
  const textMm = lines * p.fontPt * 0.3528 * 1.12
  const topImg = p.image && p.imagePos === 'top' ? p.imageMm + 0.5 : 0
  const room = p.heightMm - 0.6 - 2 - topImg
  const need = p.code === '128' ? p.barcodeHeightMm + 0.4 + textMm : textMm
  return need > room + 0.2
    ? `The ticked lines need about ${need.toFixed(1)} mm but the label has ${Math.max(0, room).toFixed(1)} mm — the bottom will be cut off. Untick a line, or make the text or barcode smaller.`
    : ''
}

const esc = (s: string) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

function qrSvg(value: string): string {
  const { modules } = createQr(value, { errorCorrectionLevel: 'M' })
  const n = modules.size
  let d = ''
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (modules.get(r, c)) d += `M${c} ${r}h1v1h-1z`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path d="${d}" fill="#000"/></svg>`
}

const wt3 = (n: any) => (Number(n) || 0).toFixed(3)

export type CustomLabelOptions = {
  copies?: number
  skip?: number
  shopName?: string
  /** Draw the label's edge and printable area — for lining up a new printer. */
  outline?: boolean
}

/** Build a printable page of labels from a profile. */
export function customLabelHtml(tags: LabelTag[], profileIn: Partial<LabelProfile> | string,
  opts: CustomLabelOptions = {}): string {
  const p = normalizeLabelProfile(profileIn)
  const copies = Math.max(1, Math.floor(Number(opts.copies) || 1))
  const skip = Math.max(0, Math.floor(Number(opts.skip) || 0))
  const outline = !!opts.outline

  const cells: (LabelTag | null)[] = []
  for (let i = 0; i < skip; i++) cells.push(null)
  for (const t of tags) for (let c = 0; c < copies; c++) cells.push(t)

  const rowW = p.cols * p.widthMm + (p.cols - 1) * p.gapXMm
  const roll = p.paper === 'roll'
  const pageW = roll ? rowW : 210
  const pageH = roll ? p.heightMm : 297
  const side = p.image && p.imagePos !== 'top'
  const top = p.image && p.imagePos === 'top'

  const label = (t: LabelTag | null) => {
    if (!t) return `<div class="lb blank"></div>`
    const purity = p.showPurity && t.purity ? `${Number(t.purity).toFixed(1)}%` : ''
    const lines = [
      [p.showTagText ? `<b>${esc(t.tag)}</b>` : '', purity ? esc(purity) : ''].filter(Boolean).join(' '),
      p.showItem && t.item_name ? esc(t.item_name) : '',
      [p.showGross ? `G ${wt3(t.gross_wt)}` : '', p.showNet ? `N ${wt3(t.net_wt)}` : ''].filter(Boolean).join(' '),
      [p.showHuid && t.huid ? `HUID ${esc(t.huid)}` : '', p.showSize && t.size ? `Size ${esc(t.size)}` : ''].filter(Boolean).join(' '),
      p.showShop && opts.shopName ? esc(opts.shopName) : '',
    ].filter(Boolean)
    const code = p.code === '128'
      ? `<div class="bc">${barcodeSvg(t.tag, { moduleWidth: 1, height: 20, showText: false })
          .replace('<svg ', '<svg preserveAspectRatio="none" ')}</div>`
      : p.code === 'QR' ? `<div class="qr">${qrSvg(t.tag)}</div>` : ''
    const text = `<div class="tx">${lines.map((l) => `<div>${l}</div>`).join('')}</div>`
    const body = p.code === 'QR'
      ? `<div class="qrrow">${code}${text}</div>`
      : `${code}${text}`
    const img = p.image ? `<img class="im" src="${p.image}" alt="">` : ''
    return `<div class="lb"><div class="pa">${top ? img : ''}<div class="mid">${
      side && p.imagePos === 'left' ? img : ''}<div class="main">${body}</div>${
      side && p.imagePos === 'right' ? img : ''}</div></div></div>`
  }

  const rows: string[] = []
  for (let i = 0; i < cells.length; i += p.cols) {
    const row = cells.slice(i, i + p.cols)
    while (row.length < p.cols) row.push(null)
    rows.push(`<div class="row">${row.map(label).join('')}</div>`)
  }

  // A roll row is drawn a hair shorter than its page: a box exactly the page's
  // height rounds, at 203 dpi, to a touch more than one page and Chromium adds
  // an empty page after it, which the printer feeds as a blank label.
  const rowH = roll ? Math.max(1, p.heightMm - 0.6) : p.heightMm
  // Square, as tall as the label allows but never more than about half the
  // width, so the tag number and weights beside it still read in full.
  const qrMm = Math.max(3, Math.min(p.heightMm - 2 - (top ? p.imageMm + 0.5 : 0),
    (p.printWidthMm - 2 - (side ? p.imageMm + 1 : 0)) * 0.45))

  return `<!doctype html>
<meta charset="utf-8"><meta name="label-page" content="${pageW} ${pageH}"><title>Barcode labels</title>
<style>
  @page { size: ${roll ? `${pageW}mm ${pageH}mm` : 'A4'}; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { ${roll ? '' : `padding: ${p.marginTopMm}mm 0 0 ${p.marginLeftMm}mm;`} }
  .row { display: flex; gap: ${p.gapXMm}mm; height: ${rowH}mm; width: ${rowW}mm;
         ${roll ? 'overflow: hidden;' : `margin-bottom: ${p.gapYMm}mm; break-inside: avoid;`} }
  ${roll ? '.row + .row { break-before: page; page-break-before: always; }' : ''}
  .lb { position: relative; flex: none; width: ${p.widthMm}mm; height: ${rowH}mm; overflow: hidden;
        ${outline ? 'outline: 0.2mm solid #000; outline-offset: -0.1mm;' : ''}
        ${p.rotate180 ? 'transform: rotate(180deg);' : ''} }
  .lb.blank { visibility: hidden; }
  /* Printable area, moved by the calibration offsets. They are measured on the
     label held upright, which is also the frame it is drawn in: a printer that
     feeds upside down turns the page back over, so they are never flipped. */
  .pa { position: absolute; left: ${p.offsetXMm}mm; top: ${p.offsetYMm}mm;
        width: ${p.printWidthMm}mm; height: ${rowH}mm; padding: 1mm;
        display: flex; flex-direction: column; gap: 0.5mm; overflow: hidden;
        ${outline && p.printWidthMm < p.widthMm ? 'border-right: 0.2mm dashed #000;' : ''} }
  .mid { flex: 1; min-height: 0; display: flex; gap: 1mm; align-items: center; }
  .main { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 0.4mm; }
  .im { flex: none; object-fit: contain; display: block;
        ${top ? `height: ${p.imageMm}mm; max-width: 100%; align-self: center;` : `width: ${p.imageMm}mm; max-height: 100%;`} }
  .bc { flex: none; line-height: 0; height: ${p.barcodeHeightMm}mm; }
  .bc svg { display: block; width: 100%; height: 100%; }
  .qrrow { display: flex; gap: 1mm; align-items: center; min-height: 0; }
  .qr { flex: none; width: ${qrMm}mm; height: ${qrMm}mm; max-height: 100%; line-height: 0; }
  .qr svg { width: 100%; height: 100%; display: block; }
  .tx { min-width: 0; font-size: ${p.fontPt}pt; line-height: 1.12; }
  .tx div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tx b { font-weight: 700; }
  @media screen { body { background: #f3f3f3; } .lb { background: #fff; }
    ${roll ? '.row { margin-bottom: 2mm; }' : '.sheet { background: #fff; width: 210mm; min-height: 297mm; }'} }
</style>
<div class="sheet">${rows.join('')}</div>`
}
