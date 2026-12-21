/** Custom label profiles (any printer): real Chromium layout and PDF page counts. */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-custom-label-'))
app.setPath('userData', path.join(dir, 'profile'))
app.on('window-all-closed', () => {})
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 60000).unref()

// 4 × 2 px black/white PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAAAAABawyK/AAAADElEQVR4nGNg+A+FABP2A/1SO5xNAAAAAElFTkSuQmCC'

app.whenReady().then(async () => {
  const bundle = path.join(dir, 'custom.cjs')
  buildSync({ entryPoints: [path.join(__dirname, '../src/print/customLabel.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
    loader: { '.png': 'dataurl' }, logLevel: 'silent' })
  const { customLabelHtml, normalizeLabelProfile, barcodeWarning, heightWarning, LABEL_PRESETS } = require(bundle)
  const tags = [
    { tag: 'RIN00012', item_name: 'Ladies Ring', gross_wt: 5.12, net_wt: 4.98, purity: 91.6, huid: 'AB12CD', size: '14' },
    { tag: 'CHN00345', item_name: 'Gents Chain', gross_wt: 18.4, net_wt: 18.1, purity: 91.6 },
    { tag: 'BNG00999', item_name: 'Bangle <b>', gross_wt: 30, net_wt: 29.5, purity: 75 },
  ]

  // Bad input never produces an unusable layout.
  const bad = normalizeLabelProfile('{"widthMm":-5,"cols":99,"image":"javascript:alert(1)","printWidthMm":900,"code":"X"}')
  assert.equal(bad.widthMm, 10); assert.equal(bad.cols, 10); assert.equal(bad.image, '')
  assert.equal(bad.printWidthMm, 10); assert.equal(bad.code, '128')
  assert.deepEqual(normalizeLabelProfile('not json'), normalizeLabelProfile({}))
  assert.ok(!customLabelHtml(tags, {}).includes('<b>Bangle <b>'), 'text is escaped')
  assert.ok(barcodeWarning(normalizeLabelProfile({ widthMm: 20, printWidthMm: 20 })), 'too-narrow barcode warns')
  assert.equal(barcodeWarning(normalizeLabelProfile({})), '', '50 mm label scans')
  assert.ok(heightWarning(normalizeLabelProfile({ widthMm: 95, heightMm: 12, image: PNG, imagePos: 'top', imageMm: 3, barcodeHeightMm: 3, fontPt: 5 })),
    'a setup taller than the label warns')
  console.log('PASS: profile is normalised, text escaped, narrow barcode warned')

  const cases = [
    { name: '50x25 image left', profile: { widthMm: 50, heightMm: 25, image: PNG, imagePos: 'left', imageMm: 10, showHuid: true }, pages: 3, perRow: 1 },
    { name: '2-up 38x25 QR', profile: { widthMm: 38, heightMm: 25, cols: 2, gapXMm: 2, code: 'QR' }, pages: 2, perRow: 2 },
    { name: 'dumbbell offset+rotate', profile: { widthMm: 95, heightMm: 12, printWidthMm: 30, offsetXMm: -3, rotate180: true, image: PNG, imagePos: 'left', imageMm: 5, barcodeHeightMm: 3, fontPt: 5, showItem: false }, pages: 3, perRow: 1 },
    { name: 'A4 65', profile: LABEL_PRESETS.find(p => p.title.startsWith('A4 sheet 65')).profile, pages: 1, perRow: 5 },
  ]
  for (const c of cases) {
    const p = normalizeLabelProfile(c.profile)
    assert.equal(heightWarning(p), '', c.name + ': fits, so no warning')
    const html = customLabelHtml(tags, p, { shopName: 'Parivar', outline: true })
    const w = new BrowserWindow({ show: false, width: 900, height: 900,
      webPreferences: { sandbox: true, offscreen: true, backgroundThrottling: false } })
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const info = await w.webContents.executeJavaScript(`(async () => {
      await Promise.all([...document.images].map(i => i.decode()))
      const mm = 96 / 25.4
      const labels = [...document.querySelectorAll('.lb:not(.blank)')]
      return labels.map(lb => {
        const r = lb.getBoundingClientRect(), pa = lb.querySelector('.pa').getBoundingClientRect()
        const kids = [...lb.querySelectorAll('.bc, .qr, .tx, .im')].map(e => e.getBoundingClientRect())
        const img = lb.querySelector('.im')
        return { w: r.width / mm, h: r.height / mm, paLeft: (pa.left - r.left) / mm, paW: pa.width / mm,
          code: !!lb.querySelector('.bc svg rect, .qr svg path'),
          imgOk: img ? img.naturalWidth === 4 && img.getBoundingClientRect().width > 0 : null,
          inside: kids.every(k => k.width > 0 && k.left >= pa.left - 0.5 && k.right <= pa.right + 0.5 && k.top >= r.top - 0.5 && k.bottom <= r.bottom + 0.5),
          rows: document.querySelectorAll('.row').length,
          transform: getComputedStyle(lb).transform }
      })
    })()`)
    assert.equal(info.length, tags.length, c.name + ': every tag printed')
    for (const l of info) {
      assert.ok(Math.abs(l.w - p.widthMm) < 0.3, c.name + ': label width')
      assert.ok(l.code, c.name + ': code drawn')
      assert.ok(l.inside, c.name + ': content within printable area')
      assert.ok(Math.abs(l.paW - p.printWidthMm) < 0.3, c.name + ': printable width')
      if (p.image) assert.equal(l.imgOk, true, c.name + ': image shown')
      if (p.rotate180) {
        assert.notEqual(l.transform, 'none', c.name + ': rotated')
        // drawn upright then turned: on the page it sits mirrored, and the
        // printer's upside-down feed turns it back to the offset on the label
        assert.ok(Math.abs(l.paLeft - (p.widthMm - p.offsetXMm - p.printWidthMm)) < 0.3, c.name + ': offset applied')
      } else assert.ok(Math.abs(l.paLeft - p.offsetXMm) < 0.3, c.name + ': offset applied')
    }
    const roll = p.paper === 'roll'
    const rowW = p.cols * p.widthMm + (p.cols - 1) * p.gapXMm
    const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 } })
    fs.writeFileSync(path.join(dir, c.name.replace(/\W+/g, '-') + '.pdf'), pdf)
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length
    assert.equal(pages, c.pages, `${c.name}: ${pages} pages, expected ${c.pages} — no blank labels fed`)
    if (roll) {
      const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(pdf.toString('latin1'))
      assert.ok(box && Math.abs(Number(box[1]) / 72 * 25.4 - rowW) < 1 && Math.abs(Number(box[2]) / 72 * 25.4 - p.heightMm) < 1,
        `${c.name}: page is exactly one row of labels`)
      assert.ok(html.includes(`<meta name="label-page" content="${rowW} ${p.heightMm}">`), c.name + ': page size passed to driver')
    }
    console.log(`PASS: ${c.name} — ${info.length} labels, ${pages} page(s), content inside the printable area`)
    w.destroy()
  }
  console.log('Custom label PDFs:', dir)
  app.exit(0)
}).catch((e) => { console.error(e?.stack || e?.message || String(e)); app.exit(1) })
