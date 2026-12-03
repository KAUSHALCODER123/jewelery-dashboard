import React, { createContext, useContext, useEffect, useState } from 'react'
import { useToast } from './ui'

export type ScaleUnit = 'g' | 'ct' | 'mg'
export type ScaleParity = 'none' | 'even' | 'odd'
export type ScaleMode = 'continuous' | 'on_request'
export type StableRule = 'status_flag' | 'n_equal'

export interface ScaleConfig {
  baudRate: 2400 | 4800 | 9600 | 19200
  dataBits: 7 | 8
  parity: ScaleParity
  stopBits: 1 | 2
  mode: ScaleMode
  requestCommand: string
  unit: ScaleUnit
  decimals: number
  stableRule: StableRule
  stableCount: number
}

export const DEFAULT_SCALE_CONFIG: ScaleConfig = {
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  mode: 'continuous',
  requestCommand: 'W',
  unit: 'g',
  decimals: 3,
  stableRule: 'status_flag',
  stableCount: 3,
}

export interface ParsedScaleReading {
  raw: string
  value: number
  rawValue: number
  unit: ScaleUnit
  status: 'STABLE' | 'UNSTABLE' | 'UNKNOWN'
  stable: boolean | null
}

export interface StableTrackerState {
  lastValue: number | null
  count: number
  stable: boolean
  value: number | null
}

function roundDecimals(n: number, decimals: number): number {
  const d = Math.max(0, Math.min(6, Math.trunc(Number(decimals) || 0)))
  const factor = Math.pow(10, d)
  const rounded = Math.round((n + Math.sign(n) * 1e-12) * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

export function parseScaleConfig(raw?: string | Record<string, any> | null): ScaleConfig {
  let obj: any = {}
  if (typeof raw === 'string' && raw.trim()) {
    try { obj = JSON.parse(raw) } catch { obj = {} }
  } else if (raw && typeof raw === 'object') {
    obj = raw
  }
  const baud = [2400, 4800, 9600, 19200].includes(Number(obj.baudRate))
    ? (Number(obj.baudRate) as ScaleConfig['baudRate'])
    : DEFAULT_SCALE_CONFIG.baudRate
  const dataBits = Number(obj.dataBits) === 7 ? 7 : 8
  const parity: ScaleParity = ['none', 'even', 'odd'].includes(obj.parity) ? obj.parity : 'none'
  const stopBits = Number(obj.stopBits) === 2 ? 2 : 1
  const mode: ScaleMode = obj.mode === 'on_request' ? 'on_request' : 'continuous'
  const requestCommand = typeof obj.requestCommand === 'string' && obj.requestCommand.trim()
    ? obj.requestCommand.trim().slice(0, 16)
    : DEFAULT_SCALE_CONFIG.requestCommand
  const unit: ScaleUnit = ['g', 'ct', 'mg'].includes(obj.unit) ? obj.unit : 'g'
  const decimals = Number.isFinite(Number(obj.decimals))
    ? Math.max(0, Math.min(6, Math.trunc(Number(obj.decimals))))
    : DEFAULT_SCALE_CONFIG.decimals
  const stableRule: StableRule = obj.stableRule === 'n_equal' ? 'n_equal' : 'status_flag'
  const stableCount = Number.isFinite(Number(obj.stableCount))
    ? Math.max(1, Math.min(20, Math.trunc(Number(obj.stableCount))))
    : DEFAULT_SCALE_CONFIG.stableCount

  return { baudRate: baud, dataBits, parity, stopBits, mode, requestCommand, unit, decimals, stableRule, stableCount }
}

function normalizeUnit(token?: string, fallback: ScaleUnit = 'g'): ScaleUnit {
  if (!token) return fallback
  const u = token.toLowerCase()
  if (u === 'g' || u === 'gm' || u === 'gms' || u === 'gr' || u === 'gram' || u === 'grams') return 'g'
  if (u === 'ct' || u === 'crt' || u === 'carat' || u === 'carats') return 'ct'
  if (u === 'mg' || u === 'mgs') return 'mg'
  return fallback
}

function toGrams(rawValue: number, unit: ScaleUnit): number {
  if (unit === 'ct') return rawValue * 0.2
  if (unit === 'mg') return rawValue * 0.001
  return rawValue
}

const REJECT_LINE_RE = /\b(err|error|ol|over|under|cal|zero|tare|version|ver|model|baud|hello)\b|^S\s+I\b/i

/**
 * Pure scale frame parser covering A&D, Essae, Citizen, Mettler, Ohaus, Wensar,
 * and plain numeric ASCII output over RS-232 / USB-serial.
 * Returns null for blank, overload, error, or unrecognized lines.
 */
export function parseScaleLine(line: string, cfg?: Partial<ScaleConfig>): ParsedScaleReading | null {
  if (typeof line !== 'string') return null
  const raw = line.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
  if (!raw || raw.length > 80) return null
  if (REJECT_LINE_RE.test(raw)) return null
  if (/[+-]{3,}|_{3,}/.test(raw)) return null

  const defaultUnit: ScaleUnit = cfg?.unit && ['g', 'ct', 'mg'].includes(cfg.unit) ? cfg.unit : 'g'
  const decimals = cfg?.decimals != null ? cfg.decimals : DEFAULT_SCALE_CONFIG.decimals

  // Extract structured prefix tokens separated by comma, colon, or spaces before the numeric payload.
  let rest = raw
  let status: 'STABLE' | 'UNSTABLE' | 'UNKNOWN' = 'UNKNOWN'

  // Handle common header prefixes like "ST,GS,", "US,NT,", "S S ", "S D ", "WT:", "W:"
  const prefixTokens: string[] = []
  while (true) {
    const m = rest.match(/^(STABLE|UNSTABLE|ST|US|GS|NT|NET|GROSS|WT|W|S|D|G|N)\s*[,:\s]\s*(.+)$/i)
    if (!m) break
    const tok = m[1].toUpperCase()
    prefixTokens.push(tok)
    rest = m[2].trim()
  }

  for (const tok of prefixTokens) {
    if (tok === 'ST' || tok === 'STABLE') status = 'STABLE'
    else if (tok === 'US' || tok === 'UNSTABLE' || tok === 'D') status = 'UNSTABLE'
    else if (tok === 'S' && status === 'UNKNOWN') status = 'STABLE'
  }
  // Mettler "S D" puts S then D -> D already overwrote status to UNSTABLE.
  // Mettler "S S" puts S then S -> status stays STABLE.

  const bodyMatch = rest.match(
    /^([+-])?\s*(\d+(?:\.\d+)?|\.\d+)\s*(g|gm|gms|gr|grams?|ct|crt|carats?|mg|mgs)?(?:\s+(STABLE|UNSTABLE|ST|US|S|D|\?))?$/i
  )
  if (!bodyMatch) return null

  const sign = bodyMatch[1] === '-' ? -1 : 1
  const numPart = Number(bodyMatch[2])
  if (!Number.isFinite(numPart)) return null

  const rawValue = Object.is(sign * numPart, -0) ? 0 : sign * numPart
  const unit = normalizeUnit(bodyMatch[3], defaultUnit)
  const trailingStatus = bodyMatch[4]?.toUpperCase()
  if (trailingStatus) {
    if (trailingStatus === 'ST' || trailingStatus === 'STABLE' || trailingStatus === 'S') status = 'STABLE'
    else if (trailingStatus === 'US' || trailingStatus === 'UNSTABLE' || trailingStatus === 'D' || trailingStatus === '?') status = 'UNSTABLE'
  }

  const grams = roundDecimals(toGrams(rawValue, unit), decimals)
  const stable = status === 'STABLE' ? true : status === 'UNSTABLE' ? false : null

  return { raw, value: grams, rawValue, unit, status, stable }
}

/**
 * Compute next stability state given a new parsed reading and scale config.
 * - `status_flag`: accepts STABLE frames; rejects UNSTABLE frames; in `on_request`
 *   mode also accepts flagless frames (since many scales omit ST on PRINT/reply).
 * - `n_equal`: requires N consecutive readings with the same converted value, and
 *   never accepts an explicit UNSTABLE (`US`) frame.
 */
export function nextStableState(
  prev: StableTrackerState,
  reading: ParsedScaleReading | null,
  cfg?: Partial<ScaleConfig>
): StableTrackerState {
  if (!reading) return prev
  const rule: StableRule = cfg?.stableRule === 'n_equal' ? 'n_equal' : 'status_flag'
  const mode: ScaleMode = cfg?.mode === 'on_request' ? 'on_request' : 'continuous'
  const needed = Math.max(1, Math.min(20, Math.trunc(Number(cfg?.stableCount) || DEFAULT_SCALE_CONFIG.stableCount)))

  if (reading.status === 'UNSTABLE') {
    return { lastValue: null, count: 0, stable: false, value: reading.value }
  }

  if (rule === 'status_flag') {
    const isStable = reading.status === 'STABLE' || (reading.status === 'UNKNOWN' && mode === 'on_request')
    return { lastValue: reading.value, count: isStable ? 1 : 0, stable: isStable, value: reading.value }
  }

  // n_equal
  const same = prev.lastValue !== null && prev.lastValue === reading.value
  const nextCount = same ? prev.count + 1 : 1
  return {
    lastValue: reading.value,
    count: nextCount,
    stable: nextCount >= needed,
    value: reading.value,
  }
}

export function validateTakeWeight(state: {
  connected: boolean
  stable: boolean
  value: number | null
}): { ok: true; weight: number } | { ok: false; reason: string } {
  if (!state.connected) return { ok: false, reason: 'Scale not connected' }
  if (!state.stable || state.value == null) return { ok: false, reason: 'Scale not stable' }
  if (state.value <= 0) return { ok: false, reason: 'Place item on scale (weight is zero or negative)' }
  return { ok: true, weight: state.value }
}

/* ─────────────────────────── Shared Web Serial store ─────────────────────────── */

export interface ScaleSnapshot {
  supported: boolean
  connected: boolean
  connecting: boolean
  value: number | null
  rawValue: number | null
  unit: ScaleUnit
  stable: boolean
  rawLine: string
  rawLines: string[]
  error: string | null
  config: ScaleConfig
  portLabel: string
}

type SerialPortLike = {
  open(opts: { baudRate: number; dataBits?: number; parity?: string; stopBits?: number }): Promise<void>
  close(): Promise<void>
  getInfo?(): { usbVendorId?: number; usbProductId?: number }
  readable?: { getReader(): { read(): Promise<{ value?: Uint8Array; done: boolean }>; cancel(): Promise<void>; releaseLock(): void } } | null
  writable?: { getWriter(): { write(data: Uint8Array): Promise<void>; releaseLock(): void } } | null
}

function getSerialApi(): {
  requestPort(): Promise<SerialPortLike>
  getPorts(): Promise<SerialPortLike[]>
  addEventListener?(ev: string, fn: (e: any) => void): void
  removeEventListener?(ev: string, fn: (e: any) => void): void
} | null {
  if (typeof navigator === 'undefined') return null
  return (navigator as any).serial || null
}

function formatPortLabel(port: SerialPortLike | null): string {
  if (!port?.getInfo) return ''
  try {
    const info = port.getInfo()
    if (info?.usbVendorId != null && info?.usbProductId != null) {
      const vid = info.usbVendorId.toString(16).padStart(4, '0')
      const pid = info.usbProductId.toString(16).padStart(4, '0')
      return `USB Serial (${vid}:${pid})`
    }
  } catch {}
  return 'Serial Port'
}

const initialSnapshot = (): ScaleSnapshot => ({
  supported: !!getSerialApi(),
  connected: false,
  connecting: false,
  value: null,
  rawValue: null,
  unit: DEFAULT_SCALE_CONFIG.unit,
  stable: false,
  rawLine: '',
  rawLines: [],
  error: null,
  config: DEFAULT_SCALE_CONFIG,
  portLabel: '',
})

let snap: ScaleSnapshot = initialSnapshot()
let tracker: StableTrackerState = { lastValue: null, count: 0, stable: false, value: null }
let activePort: SerialPortLike | null = null
let activeReader: { cancel(): Promise<void>; releaseLock(): void } | null = null
let readingLoopToken = 0
const listeners = new Set<() => void>()
const lineWaiters = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

function setSnap(patch: Partial<ScaleSnapshot>) {
  snap = { ...snap, ...patch }
  emit()
}

async function loadScaleConfigFromSettings(): Promise<ScaleConfig> {
  try {
    const all = await (window as any)?.api?.settings?.all?.()
    const cfg = parseScaleConfig(all?.scale_config)
    setSnap({ config: cfg })
    return cfg
  } catch {
    return snap.config
  }
}

async function cleanupPort() {
  readingLoopToken++
  const r = activeReader
  activeReader = null
  if (r) {
    try { await r.cancel() } catch {}
    try { r.releaseLock() } catch {}
  }
  const p = activePort
  activePort = null
  if (p) {
    try { await p.close() } catch {}
  }
  tracker = { lastValue: null, count: 0, stable: false, value: null }
}

function processIncomingLine(line: string) {
  const trimmed = line.replace(/[\r\n]+/g, '').trim()
  if (!trimmed) return
  const cfg = snap.config
  const parsed = parseScaleLine(trimmed, cfg)
  const rawLines = [...snap.rawLines.slice(-29), trimmed]
  if (!parsed) {
    setSnap({ rawLine: trimmed, rawLines })
    for (const w of lineWaiters) w()
    return
  }
  tracker = nextStableState(tracker, parsed, cfg)
  setSnap({
    rawLine: trimmed,
    rawLines,
    value: parsed.value,
    rawValue: parsed.rawValue,
    unit: parsed.unit,
    stable: tracker.stable,
    error: null,
  })
  for (const w of lineWaiters) w()
}

async function startReadLoop(port: SerialPortLike, token: number) {
  if (!port.readable) return
  const decoder = new TextDecoder()
  let buffer = ''
  while (token === readingLoopToken && activePort === port && port.readable) {
    const reader = port.readable.getReader()
    activeReader = reader
    try {
      while (token === readingLoopToken) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) {
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split(/\r\n|\n|\r/)
          buffer = parts.pop() ?? ''
          for (const part of parts) processIncomingLine(part)
        }
      }
      break
    } catch (err: any) {
      if (token === readingLoopToken) {
        await cleanupPort()
        setSnap({
          connected: false,
          stable: false,
          portLabel: '',
          error: err?.message || 'Weighing scale disconnected',
        })
      }
      break
    } finally {
      try { reader.releaseLock() } catch {}
      if (activeReader === reader) activeReader = null
    }
  }
}

async function connectScale(opts?: { prompt?: boolean }): Promise<boolean> {
  const serial = getSerialApi()
  if (!serial) {
    setSnap({ supported: false, error: 'Web Serial is not supported in this environment.' })
    return false
  }
  if (snap.connecting) return false

  setSnap({ connecting: true, error: null })
  try {
    await cleanupPort()
    const cfg = await loadScaleConfigFromSettings()

    let port: SerialPortLike | null = null
    if (!opts?.prompt) {
      try {
        const granted = await serial.getPorts()
        if (granted?.length) port = granted[0]
      } catch {}
    }
    if (!port) {
      port = await serial.requestPort()
    }
    if (!port) {
      setSnap({ connecting: false, error: 'No serial port selected' })
      return false
    }

    await port.open({
      baudRate: cfg.baudRate,
      dataBits: cfg.dataBits,
      parity: cfg.parity,
      stopBits: cfg.stopBits,
    })

    // Remember selected USB VID/PID so main-process select-serial-port picks it automatically.
    try {
      const info = port.getInfo?.()
      if (info && (info.usbVendorId != null || info.usbProductId != null)) {
        await (window as any)?.api?.settings?.set?.({
          key: 'scale_port',
          value: JSON.stringify({
            vendorId: info.usbVendorId ?? null,
            productId: info.usbProductId ?? null,
          }),
        })
      }
    } catch {}

    activePort = port
    tracker = { lastValue: null, count: 0, stable: false, value: null }
    const token = ++readingLoopToken
    setSnap({
      supported: true,
      connected: true,
      connecting: false,
      stable: false,
      value: null,
      rawValue: null,
      error: null,
      portLabel: formatPortLabel(port),
    })

    void startReadLoop(port, token)
    return true
  } catch (err: any) {
    await cleanupPort()
    const msg =
      err?.name === 'NotFoundError'
        ? 'No weighing scale found. Check the USB/serial cable.'
        : err?.message || 'Could not connect to weighing scale'
    setSnap({ connected: false, connecting: false, stable: false, portLabel: '', error: msg })
    return false
  }
}

async function disconnectScale(): Promise<void> {
  await cleanupPort()
  setSnap({
    connected: false,
    connecting: false,
    stable: false,
    value: null,
    rawValue: null,
    error: null,
    portLabel: '',
  })
}

async function requestScaleReading(): Promise<void> {
  if (!activePort?.writable) return
  const cmd = (snap.config.requestCommand || 'W').trim() || 'W'
  const bytes = new TextEncoder().encode(`${cmd}\r\n`)
  const writer = activePort.writable.getWriter()
  try {
    await writer.write(bytes)
  } finally {
    writer.releaseLock()
  }
}

async function takeStableWeightAsync(): Promise<{ ok: true; weight: number } | { ok: false; reason: string }> {
  if (!snap.connected) return { ok: false, reason: 'Scale not connected' }
  if (snap.config.mode === 'on_request') {
    const beforeCount = snap.rawLines.length
    try {
      await requestScaleReading()
      await new Promise<void>((resolve) => {
        if (snap.rawLines.length > beforeCount) { resolve(); return }
        const timer = setTimeout(() => { lineWaiters.delete(onLine); resolve() }, 900)
        const onLine = () => {
          clearTimeout(timer)
          lineWaiters.delete(onLine)
          resolve()
        }
        lineWaiters.add(onLine)
      })
    } catch (err: any) {
      return { ok: false, reason: err?.message || 'Could not request weight from scale' }
    }
  }
  return validateTakeWeight({ connected: snap.connected, stable: snap.stable, value: snap.value })
}

/* ─────────────────────────── Focused weight target & F9 ─────────────────────────── */

const weightCallbacks = new WeakMap<HTMLElement, (grams: number) => void>()

/**
 * Attach to any gross-weight <input> so pressing F9 while it is focused fills
 * the current stable weight into that field (and never auto-saves).
 */
export function scaleWeightProps(
  onWeight: (grams: number) => void,
  existingOnFocus?: React.FocusEventHandler<HTMLInputElement>
): {
  'data-scale-weight': 'true'
  onFocus: React.FocusEventHandler<HTMLInputElement>
} {
  return {
    'data-scale-weight': 'true',
    onFocus: (e) => {
      weightCallbacks.set(e.currentTarget, onWeight)
      existingOnFocus?.(e)
    },
  }
}

function applyWeightToElement(el: HTMLInputElement, grams: number) {
  const cb = weightCallbacks.get(el)
  if (cb) {
    cb(grams)
    return
  }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  if (setter) {
    setter.call(el, String(grams))
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

/* ─────────────────────────── Context & Hook ─────────────────────────── */

const ScaleCtx = createContext<ScaleSnapshot | null>(null)

export function ScaleProvider({ children }: { children: React.ReactNode }) {
  const { push } = useToast()
  const [state, setState] = useState<ScaleSnapshot>(() => snap)

  useEffect(() => {
    const onChange = () => setState(snap)
    listeners.add(onChange)
    setState(snap)
    void loadScaleConfigFromSettings()

    const serial = getSerialApi()
    const onHardwareDisconnect = () => {
      if (activePort) {
        void cleanupPort().then(() => {
          setSnap({ connected: false, stable: false, portLabel: '', error: 'Weighing scale disconnected' })
        })
      }
    }
    serial?.addEventListener?.('disconnect', onHardwareDisconnect)

    const onKeyDown = async (e: KeyboardEvent) => {
      if (e.key !== 'F9') return
      const active = document.activeElement as HTMLElement | null
      if (!active || active.tagName !== 'INPUT' || active.getAttribute('data-scale-weight') !== 'true') return
      const input = active as HTMLInputElement
      if (input.readOnly || input.disabled) return
      e.preventDefault()
      e.stopPropagation()

      if (!snap.connected) {
        const ok = await connectScale()
        if (!ok) {
          push('error', snap.error || 'Could not connect to weighing scale')
          return
        }
        if (snap.config.mode === 'continuous') {
          await new Promise((r) => setTimeout(r, 350))
        }
      }
      const res = await takeStableWeightAsync()
      if (!res.ok) {
        push('error', 'reason' in res ? res.reason : 'Scale not stable')
        return
      }
      if ('weight' in res) applyWeightToElement(input, res.weight)
    }
    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      listeners.delete(onChange)
      serial?.removeEventListener?.('disconnect', onHardwareDisconnect)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [push])

  return <ScaleCtx.Provider value={state}>{children}</ScaleCtx.Provider>
}

export function useScale() {
  const ctx = useContext(ScaleCtx)
  const [fallback, setFallback] = useState<ScaleSnapshot>(() => snap)

  useEffect(() => {
    if (ctx) return
    const onChange = () => setFallback(snap)
    listeners.add(onChange)
    setFallback(snap)
    return () => { listeners.delete(onChange) }
  }, [ctx])

  const s = ctx || fallback

  return {
    ...s,
    connect: connectScale,
    disconnect: disconnectScale,
    requestReading: requestScaleReading,
    takeWeight: () => validateTakeWeight({ connected: s.connected, stable: s.stable, value: s.value }),
    takeWeightAsync: takeStableWeightAsync,
    reloadConfig: loadScaleConfigFromSettings,
    clearError: () => setSnap({ error: null }),
  }
}

/* ─────────────────────────── <ScaleButton /> ─────────────────────────── */

function ScaleIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 19h14l-1.5-8h-11L5 19Z" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      <path d="M12 14v2" />
    </svg>
  )
}

export function ScaleButton({
  onWeight,
  disabled,
  compact = false,
  title,
}: {
  onWeight: (grams: number) => void
  disabled?: boolean
  compact?: boolean
  title?: string
}) {
  const scale = useScale()
  const { push } = useToast()

  const handleClick = async () => {
    if (!scale.connected) {
      const ok = await scale.connect()
      if (!ok) {
        push('error', snap.error || 'Could not connect to weighing scale')
        return
      }
      if (scale.config.mode === 'continuous') {
        await new Promise((r) => setTimeout(r, 350))
      }
    }
    const res = await scale.takeWeightAsync()
    if (!res.ok) {
      push('error', 'reason' in res ? res.reason : 'Scale not stable')
      return
    }
    if ('weight' in res) onWeight(res.weight)
  }

  const tip =
    title ||
    (scale.connected
      ? scale.stable && scale.value != null
        ? `Take stable weight: ${scale.value.toFixed(scale.config.decimals)} g (F9)`
        : 'Scale not stable yet (F9)'
      : 'Connect & read weighing scale (F9)')

  if (compact) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-icon btn-sm"
        disabled={disabled || scale.connecting}
        onClick={handleClick}
        title={tip}
        aria-label="Read weight from scale"
        style={{
          width: 24, height: 26, minWidth: 24, padding: 0, flexShrink: 0,
          color: scale.connected ? (scale.stable ? 'var(--ok)' : 'var(--warn)') : 'var(--text-3)',
        }}
      >
        <ScaleIcon size={14} />
      </button>
    )
  }

  return (
    <button
      type="button"
      className="btn btn-sm"
      disabled={disabled || scale.connecting}
      onClick={handleClick}
      title={tip}
      aria-label="Read weight from scale"
      style={{ flexShrink: 0 }}
    >
      <ScaleIcon size={15} />
      {scale.connecting
        ? 'Connecting…'
        : scale.connected
          ? scale.value != null
            ? `${scale.value.toFixed(scale.config.decimals)} g`
            : 'Scale'
          : 'Scale'}
    </button>
  )
}
