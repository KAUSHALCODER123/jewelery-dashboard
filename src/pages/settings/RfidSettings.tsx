import React, { useState } from 'react'
import { Icon } from '../../lib/icons'
import { Check, Field, Input, Loading, useAction, useAsync } from '../../lib/ui'

/** The RFID switch, and a box to see what the shop's reader sends. */
export default function RfidSettings() {
  const run = useAction()
  const settings = useAsync(() => window.api.settings.all(), [])
  const linked = useAsync(async () => {
    const of = async (rfid: string) =>
      (await window.api.tagStock.page({ status: 'IN_STOCK', rfid, page: 1, pageSize: 10 })).total as number
    return { yes: await of('PRESENT'), no: await of('MISSING') }
  }, [])
  const [code, setCode] = useState('')
  const [seen, setSeen] = useState<{ code: string; valid: boolean; piece: any } | null>(null)

  if (settings.loading && !settings.data) return <Loading rows={3} />
  const on = settings.data?.rfid_enabled === '1'

  const toggle = async (v: boolean) => {
    const ok = await run(() => window.api.settings.set({ key: 'rfid_enabled', value: v ? '1' : '' }),
      v ? 'RFID is on' : 'RFID is off')
    if (ok !== undefined) settings.reload()
  }
  const test = async (raw: string) => {
    setCode('')
    if (!raw.trim()) return
    const r = await run(() => window.api.tagStock.rfidCheck({ code: raw }))
    if (r) setSeen(r)
  }

  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <span className="card-title">RFID</span>
          <span className="spacer" />
          <span className={`badge ${on ? 'badge-ok' : 'badge-mute'}`}>{on ? 'On' : 'Off'}</span>
        </div>
        <div className="card-body">
          <Check label="Use RFID in this shop" checked={on} onChange={toggle} />
          <p className="small muted">
            Barcodes and printed labels keep working exactly as before. With RFID on you can also link an RFID chip
            to each piece, sweep a whole tray in Stock Verification, and scan a chip anywhere a tag is scanned —
            billing, branch transfer, hallmarking, refining, reservations and sellers' goods.
          </p>
          {on && linked.data && (
            <p className="small" style={{ marginBottom: 0 }}>
              <b>{linked.data.yes}</b> of {linked.data.yes + linked.data.no} pieces in stock have a chip.
              {linked.data.no > 0 && <> To link the rest, open Tag &amp; Barcode, choose <b>No RFID yet</b>, tick the pieces and press <b>Link RFID</b>.</>}
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><span className="card-title">Test your reader</span></div>
        <div className="card-body">
          <Field label="Click here, then scan one chip"
            hint="Use a reader that types like a barcode scanner (keyboard mode), set to press Enter after each chip.">
            <Input className="mono" aria-label="Test RFID chip" value={code} placeholder="E2801160600002…"
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); test(e.currentTarget.value) } }} />
          </Field>
          {seen && (
            <div className={`notice ${seen.valid ? 'notice-info' : 'notice-warn'}`} style={{ marginTop: 10 }} role="status">
              {seen.valid ? <Icon.check /> : <Icon.alert />}
              <span>
                <span className="mono strong">{seen.code}</span>{' — '}
                {!seen.valid ? 'this does not look like an RFID chip number. Check the reader is in keyboard mode.'
                  : seen.piece ? <>linked to <b>{seen.piece.tag}</b> ({seen.piece.item_name})</>
                    : 'the reader works. This chip is not linked to any piece yet.'}
              </span>
            </div>
          )}
          <p className="small muted" style={{ marginBottom: 0 }}>
            Have a handheld that saves a file instead? Load the file in Stock Verification.
          </p>
        </div>
      </div>
    </>
  )
}
