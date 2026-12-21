import React, { useEffect, useState } from 'react'
import { Icon } from '../../lib/icons'
import { Field, Input, Select, useAction, useAsync } from '../../lib/ui'
import {
  DEFAULT_SCALE_CONFIG,
  parseScaleConfig,
  parseScaleLine,
  useScale,
  type ScaleConfig,
  type ScaleMode,
  type ScaleParity,
  type ScaleUnit,
  type StableRule,
} from '../../lib/scale'

export default function ScaleSettings() {
  const run = useAction()
  const scale = useScale()
  const perms = useAsync(() => window.api.auth.permissions(), [])
  const canConfigure = perms.data?.manage_settings === true

  const [cfg, setCfg] = useState<ScaleConfig>(DEFAULT_SCALE_CONFIG)
  const [loaded, setLoaded] = useState(false)
  const [sampleLine, setSampleLine] = useState('ST,GS,+  12.345 g')

  useEffect(() => {
    window.api.settings.all().then((all: any) => {
      setCfg(parseScaleConfig(all?.scale_config))
      setLoaded(true)
    }).catch(() => setLoaded(true))
  }, [])

  const save = () => run(async () => {
    const clean = parseScaleConfig(cfg)
    await window.api.settings.set({ key: 'scale_config', value: JSON.stringify(clean) })
    setCfg(clean)
    await scale.reloadConfig()
    return true
  }, 'Weighing scale settings saved')

  const sampleParsed = parseScaleLine(sampleLine, cfg)

  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <span className="card-title">Connection &amp; Live Reading</span>
          <span className="spacer" />
          {scale.connected ? (
            <span className={`badge ${scale.stable ? 'badge-ok' : 'badge-warn'}`}>
              {scale.stable ? 'Stable' : 'Waiting for stable'}
            </span>
          ) : (
            <span className="badge badge-mute">Disconnected</span>
          )}
        </div>
        <div className="card-body">
          {!scale.supported && (
            <div className="notice notice-warn" style={{ marginBottom: 12 }}>
              <Icon.alert /> Web Serial is not available in this window. Connect from the desktop app.
            </div>
          )}
          <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
            {!scale.connected ? (
              <>
                <button
                  className="btn btn-primary"
                  disabled={!scale.supported || scale.connecting}
                  onClick={() => scale.connect()}
                >
                  {scale.connecting ? 'Connecting…' : 'Connect Scale'}
                </button>
                <button
                  className="btn"
                  disabled={!scale.supported || scale.connecting}
                  onClick={() => scale.connect({ prompt: true })}
                  title="Ask Electron to re-scan and choose a serial port"
                >
                  Choose Port…
                </button>
              </>
            ) : (
              <>
                <button className="btn" onClick={() => scale.disconnect()}>Disconnect</button>
                {scale.config.mode === 'on_request' && (
                  <button className="btn" onClick={() => scale.requestReading()}>
                    Send “{scale.config.requestCommand || 'W'}”
                  </button>
                )}
              </>
            )}
            <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
              <div className="mono strong" style={{ fontSize: 22 }}>
                {scale.value != null ? `${scale.value.toFixed(scale.config.decimals)} g` : '—'}
              </div>
              <div className="small muted">
                {scale.portLabel || 'No port open'}
              </div>
            </div>
          </div>
          {scale.error && (
            <div className="notice notice-danger" style={{ marginTop: 10 }}>
              <Icon.alert /> {scale.error}
            </div>
          )}
          <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
            Any signed-in user can connect the scale on this computer. On billing, purchase, tagging, old gold, repairs, and gold loans screens, click the scale icon beside Gross Weight or press <kbd>F9</kbd> inside a focused weight field to take a stable reading.
          </p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <span className="card-title">Scale Configuration</span>
          <span className="spacer" />
          {canConfigure && (
            <button className="btn btn-primary btn-sm" disabled={!loaded} onClick={save}>
              <Icon.save /> Save Scale Settings
            </button>
          )}
        </div>
        <div className="card-body">
          {!canConfigure && (
            <p className="small muted" style={{ marginTop: 0 }}>
              Only the shop owner can edit scale configuration. Ask the owner if the baud rate, units, or stability mode needs to be changed.
            </p>
          )}
          <div className="form-grid cols-3">
            <Field label="Baud rate">
              <Select
                value={String(cfg.baudRate)}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, baudRate: Number(v) as ScaleConfig['baudRate'] })}
                options={[2400, 4800, 9600, 19200].map((b) => ({ value: String(b), label: String(b) }))}
              />
            </Field>
            <Field label="Data bits">
              <Select
                value={String(cfg.dataBits)}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, dataBits: Number(v) === 7 ? 7 : 8 })}
                options={[
                  { value: '8', label: '8 bits (standard)' },
                  { value: '7', label: '7 bits' },
                ]}
              />
            </Field>
            <Field label="Parity">
              <Select
                value={cfg.parity}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, parity: v as ScaleParity })}
                options={[
                  { value: 'none', label: 'None (N)' },
                  { value: 'even', label: 'Even (E)' },
                  { value: 'odd', label: 'Odd (O)' },
                ]}
              />
            </Field>
            <Field label="Stop bits">
              <Select
                value={String(cfg.stopBits)}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, stopBits: Number(v) === 2 ? 2 : 1 })}
                options={[
                  { value: '1', label: '1 stop bit' },
                  { value: '2', label: '2 stop bits' },
                ]}
              />
            </Field>
            <Field label="Default scale unit" hint="Used if frame omits g / ct / mg; converted to grams">
              <Select
                value={cfg.unit}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, unit: v as ScaleUnit })}
                options={[
                  { value: 'g', label: 'Grams (g)' },
                  { value: 'ct', label: 'Carats (ct → ×0.2 g)' },
                  { value: 'mg', label: 'Milligrams (mg → ÷1000 g)' },
                ]}
              />
            </Field>
            <Field label="Decimals (grams)">
              <Select
                value={String(cfg.decimals)}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, decimals: Number(v) })}
                options={[2, 3, 4].map((d) => ({ value: String(d), label: `${d} decimal places` }))}
              />
            </Field>
            <Field label="Output mode">
              <Select
                value={cfg.mode}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, mode: v as ScaleMode })}
                options={[
                  { value: 'continuous', label: 'Continuous stream' },
                  { value: 'on_request', label: 'On request / PRINT command' },
                ]}
              />
            </Field>
            <Field label="Request command" hint="Sent as <cmd>\\r\\n when mode is On request">
              <Input
                value={cfg.requestCommand}
                disabled={!canConfigure || cfg.mode !== 'on_request'}
                placeholder="W, P, Q, SI…"
                onChange={(e) => setCfg({ ...cfg, requestCommand: e.target.value })}
              />
            </Field>
            <Field label="Stability check">
              <Select
                value={cfg.stableRule}
                disabled={!canConfigure}
                onChange={(v) => setCfg({ ...cfg, stableRule: v as StableRule })}
                options={[
                  { value: 'status_flag', label: 'Scale status flag (ST / S)' },
                  { value: 'n_equal', label: 'N identical readings in a row' },
                ]}
              />
            </Field>
            {cfg.stableRule === 'n_equal' && (
              <Field label="Consecutive equal readings (N)">
                <Input
                  type="number"
                  min="1"
                  max="10"
                  disabled={!canConfigure}
                  value={String(cfg.stableCount)}
                  onChange={(e) => setCfg({ ...cfg, stableCount: Math.max(1, Math.min(10, Number(e.target.value) || 3)) })}
                />
              </Field>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">Test Scale (Live Raw Lines)</span>
          <span className="hint" style={{ marginLeft: 'auto' }}>Last {scale.rawLines.length} lines from serial port</span>
        </div>
        <div className="card-body">
          <div
            className="mono small"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-sm)',
              padding: 10,
              minHeight: 96,
              maxHeight: 180,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              marginBottom: 12,
            }}
          >
            {scale.rawLines.length === 0 ? (
              <span className="muted">No lines received yet. Connect a scale to inspect raw frames here.</span>
            ) : (
              scale.rawLines.map((line, idx) => (
                <div key={idx}>{line}</div>
              ))
            )}
          </div>

          <div className="form-grid cols-2" style={{ alignItems: 'end' }}>
            <Field label="Sample frame parser check" hint="Paste any frame line from your scale manual to verify parsing">
              <Input className="mono" value={sampleLine} onChange={(e) => setSampleLine(e.target.value)} />
            </Field>
            <div className="small" style={{ paddingBottom: 6 }}>
              {sampleParsed ? (
                <span>
                  Parsed: <strong className="mono">{sampleParsed.value.toFixed(cfg.decimals)} g</strong>
                  {' · '}raw {sampleParsed.rawValue} {sampleParsed.unit}
                  {' · '}status <span className="mono">{sampleParsed.status}</span>
                </span>
              ) : (
                <span className="muted">Ignored / unrecognized frame</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
