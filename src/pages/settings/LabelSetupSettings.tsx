import React, { useMemo, useState } from 'react'
import { Check, Field, Loading, NumInput, Select, useAction, useAsync } from '../../lib/ui'
import {
  LABEL_PRESETS, barcodeWarning, customLabelHtml, heightWarning, normalizeLabelProfile, type LabelProfile,
} from '../../print/customLabel'

const SAMPLE_TAGS = [
  { tag: 'RIN00012', item_name: 'Ladies Ring', gross_wt: 5.12, net_wt: 4.98, purity: 91.6, huid: 'AB12CD', size: '14' },
  { tag: 'CHN00345', item_name: 'Gents Chain', gross_wt: 18.4, net_wt: 18.1, purity: 91.6, huid: 'XY98ZW', size: '22"' },
]

/**
 * A logo or picture for the label, shrunk to what a label can show. Thermal
 * printers have no greys — a photo comes out as a black smudge — so by default it
 * is turned into pure black and white here, where the result can be seen.
 */
function readLabelImage(file: File, mono: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg)$/.test(file.type)) return reject(new Error('Choose a PNG or JPEG picture'))
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read that picture.'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('That file is not a picture this app can print.'))
      img.onload = () => {
        const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
        const g = canvas.getContext('2d')!
        g.fillStyle = '#fff'
        g.fillRect(0, 0, canvas.width, canvas.height)
        g.drawImage(img, 0, 0, canvas.width, canvas.height)
        if (mono) {
          const data = g.getImageData(0, 0, canvas.width, canvas.height)
          const px = data.data
          for (let i = 0; i < px.length; i += 4) {
            const v = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2] < 150 ? 0 : 255
            px[i] = px[i + 1] = px[i + 2] = v
            px[i + 3] = 255
          }
          g.putImageData(data, 0, 0)
        }
        resolve(mono ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.9))
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

export default function LabelSetupSettings({ companyName }: { companyName: string }) {
  const settings = useAsync(() => window.api.settings.all(), [])
  if (settings.loading) return <Loading rows={2} />
  if (!settings.data) return null
  return <LabelSetupForm companyName={companyName} saved={settings.data.label_profile || ''} />
}

function LabelSetupForm({ companyName, saved }: { companyName: string; saved: string }) {
  const [p, setP] = useState<LabelProfile>(() => normalizeLabelProfile(saved))
  const [mono, setMono] = useState(true)
  const [outline, setOutline] = useState(true)
  const [busy, setBusy] = useState(false)
  const run = useAction()
  const set = <K extends keyof LabelProfile>(key: K, value: LabelProfile[K]) => setP((prev) => ({ ...prev, [key]: value }))
  // What is laid out and saved is always the cleaned-up profile.
  const profile = useMemo(() => normalizeLabelProfile(p), [p])
  // Shown twice life size on screen: a 38 mm label is too small to judge otherwise.
  const html = useMemo(() => customLabelHtml(SAMPLE_TAGS, profile, { shopName: companyName, outline: true })
    .replace('<style>', `<style>@media screen { body { zoom: ${profile.paper === 'roll' ? 2 : 1}; } }`),
  [profile, companyName])
  const warnings = [barcodeWarning(profile), heightWarning(profile)].filter(Boolean)

  const save = async () => {
    setBusy(true)
    try {
      await run(() => window.api.settings.set({ key: 'label_profile', value: JSON.stringify(profile) }),
        'Label setup saved')
    } finally { setBusy(false) }
  }
  const test = async () => {
    setBusy(true)
    try {
      await run(() => window.api.print.html({
        html: customLabelHtml(SAMPLE_TAGS.slice(0, 1), profile, { shopName: companyName, outline }),
      }))
    } finally { setBusy(false) }
  }
  const pickImage = async (file?: File) => {
    if (!file) return
    const url = await run(() => readLabelImage(file, mono))
    if (url) setP((prev) => ({ ...prev, image: url }))
  }

  const num = (key: keyof LabelProfile, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <NumInput value={p[key]} placeholder="0" onValue={(n) => set(key, n as any)} />
    </Field>
  )

  return <div className="card" style={{ marginBottom: 14 }}>
    <div className="card-head">
      <span className="card-title">Barcode label setup — any printer</span>
      <span className="spacer" />
      <button className="btn btn-sm" disabled={busy} onClick={test}>Print test label</button>
      <button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>Save label setup</button>
    </div>
    <div className="card-body">
      <p className="small muted" style={{ marginTop: 0 }}>
        Works with any label printer installed in Windows — TSC, Zebra, Godex, Argox, TVS, Honeywell and others.
        Install the printer's Windows driver, pick your label below, print a test, and adjust the offsets until it
        sits right. In Tag &amp; Barcode, choose <b>My label (from Settings)</b> when printing.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1fr) minmax(280px, 1fr)', gap: 16, alignItems: 'start' }}>
        <div className="col" style={{ gap: 10 }}>
          <div className="section-title">1. Label stock</div>
          <div className="row wrap" style={{ gap: 6 }}>
            {LABEL_PRESETS.map(({ title, profile: preset }) =>
              <button key={title} className="btn btn-sm" onClick={() => setP((prev) => ({ ...prev, ...preset }))}>{title}</button>)}
          </div>
          <div className="form-grid cols-3">
            <Field label="Paper">
              <Select value={p.paper} onChange={(v) => set('paper', v as LabelProfile['paper'])}
                options={[{ value: 'roll', label: 'Label roll' }, { value: 'a4', label: 'A4 sheet' }]} />
            </Field>
            {num('widthMm', 'Label width (mm)')}
            {num('heightMm', 'Label height (mm)')}
            {num('cols', 'Labels across')}
            {num('gapXMm', 'Gap across (mm)')}
            {num('printWidthMm', 'Printable width (mm)', 'Less than the width on dumbbell / rat-tail tags')}
            {p.paper === 'a4' && <>
              {num('gapYMm', 'Gap down (mm)')}
              {num('marginTopMm', 'Top margin (mm)')}
              {num('marginLeftMm', 'Left margin (mm)')}
            </>}
          </div>

          <div className="section-title">2. Line it up with your printer</div>
          <div className="form-grid cols-3">
            {num('offsetXMm', 'Move right (mm)', 'Minus moves left')}
            {num('offsetYMm', 'Move down (mm)', 'Minus moves up')}
            <div style={{ alignSelf: 'end' }}>
              <Check label="Printer feeds upside down" checked={p.rotate180} onChange={(v) => set('rotate180', v)} />
            </div>
          </div>
          <Check label="Draw the label border on the test print" checked={outline} onChange={setOutline} />

          <div className="section-title">3. What prints</div>
          <div className="form-grid cols-3">
            <Field label="Code">
              <Select value={p.code} onChange={(v) => set('code', v as LabelProfile['code'])}
                options={[{ value: '128', label: 'Code 128' }, { value: 'QR', label: 'QR code' }, { value: 'none', label: 'None' }]} />
            </Field>
            {p.code === '128' && num('barcodeHeightMm', 'Barcode height (mm)')}
            {num('fontPt', 'Text size (pt)')}
          </div>
          {warnings.map((w) => <p key={w} className="small" style={{ color: 'var(--danger)', margin: 0 }}>{w}</p>)}
          <div className="row wrap" style={{ gap: 14 }}>
            <Check label="Tag number" checked={p.showTagText} onChange={(v) => set('showTagText', v)} />
            <Check label="Item name" checked={p.showItem} onChange={(v) => set('showItem', v)} />
            <Check label="Purity" checked={p.showPurity} onChange={(v) => set('showPurity', v)} />
            <Check label="Gross weight" checked={p.showGross} onChange={(v) => set('showGross', v)} />
            <Check label="Net weight" checked={p.showNet} onChange={(v) => set('showNet', v)} />
            <Check label="HUID" checked={p.showHuid} onChange={(v) => set('showHuid', v)} />
            <Check label="Size" checked={p.showSize} onChange={(v) => set('showSize', v)} />
            <Check label="Shop name" checked={p.showShop} onChange={(v) => set('showShop', v)} />
          </div>

          <div className="section-title">4. Image (logo, hallmark, etc.)</div>
          <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
            <label className="btn btn-sm">
              {p.image ? 'Change image' : 'Add image'}
              <input type="file" accept="image/png,image/jpeg" style={{ display: 'none' }}
                onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = '' }} />
            </label>
            {p.image && <button className="btn btn-sm" onClick={() => set('image', '')}>Remove image</button>}
            <Check label="Make it black & white (best for thermal printers)" checked={mono} onChange={setMono} />
          </div>
          {p.image && <div className="form-grid cols-3">
            <Field label="Image position">
              <Select value={p.imagePos} onChange={(v) => set('imagePos', v as LabelProfile['imagePos'])}
                options={[{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }, { value: 'top', label: 'Top' }]} />
            </Field>
            {num('imageMm', p.imagePos === 'top' ? 'Image height (mm)' : 'Image width (mm)')}
            <div style={{ alignSelf: 'end' }}>
              <img src={p.image} alt="Label image" style={{ maxHeight: 40, maxWidth: 120, border: '1px solid var(--line)' }} />
            </div>
          </div>}
        </div>

        <div>
          <div className="section-title">Preview</div>
          <iframe title="Label setup preview" srcDoc={html}
            style={{ width: '100%', height: 360, border: '1px solid var(--line)', borderRadius: 'var(--radius-sm)', background: '#fff' }} />
          <p className="small muted" style={{ marginTop: 8 }}>
            {profile.paper === 'roll' ? 'Shown at twice the real size. ' : ''}The outline shows the label's edge; a dashed line marks the end of the printable width.
            If the test print lands too far right, enter a minus number in <b>Move right</b>.
          </p>
        </div>
      </div>
    </div>
  </div>
}
