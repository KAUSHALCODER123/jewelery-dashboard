/**
 * Weighing scale main-process wiring (Web Serial API, no native dependencies).
 *
 * Chromium's `navigator.serial` is exposed to the renderer, gated by Electron's
 * `select-serial-port`, `setPermissionCheckHandler`, and `setDevicePermissionHandler`
 * so only the app's own origin (dev http://localhost:5173 or prod file://) can
 * access serial ports.
 */
const { realpathSync } = require('node:fs')
const { fileURLToPath } = require('node:url')

const KNOWN_SERIAL_VIDS = [0x0403, 0x1a86, 0x067b, 0x10c4] // FTDI, CH340/CH341, PL2303, CP210x
const KNOWN_DRIVER_RE = /ftdi|ch340|ch341|pl2303|prolific|cp210|silicon\s*labs|usb[- ]?serial/i

function isAllowedSerialOrigin(origin, details = {}, opts = {}) {
  const isDev = opts.isDev ?? process.env.NODE_ENV === 'development'
  const raw = String(origin || '').trim()
  if (!raw || raw === 'null') return false

  const reqUrl = details?.requestingUrl ? String(details.requestingUrl).trim() : ''

  if (isDev && (raw === 'http://localhost:5173' || raw === 'http://localhost:5173/')) {
    if (reqUrl && !isDevUrl(reqUrl)) return false
    return true
  }

  if (raw === 'file://' || raw === 'file:///') {
    if (reqUrl && !reqUrl.startsWith('file:///')) return false
    return true
  }

  return false
}

function isDevUrl(url) {
  try { return new URL(url).origin === 'http://localhost:5173' }
  catch { return false }
}

function realFile(url) {
  try { return realpathSync.native(fileURLToPath(url)) }
  catch { return undefined }
}

function parseVendorProductCandidates(val) {
  if (val == null || val === '') return []
  if (typeof val === 'number' && Number.isFinite(val)) return [val]
  const s = String(val).trim().toLowerCase()
  if (!s) return []
  const out = []
  if (s.startsWith('0x')) {
    const h = parseInt(s.slice(2), 16)
    if (Number.isFinite(h)) out.push(h)
    return out
  }
  if (/^[0-9]+$/.test(s)) {
    const dec = Number(s)
    const hex = parseInt(s, 16)
    if (Number.isFinite(dec)) out.push(dec)
    if (Number.isFinite(hex) && hex !== dec) out.push(hex)
    return out
  }
  if (/^[0-9a-f]+$/.test(s)) {
    const hex = parseInt(s, 16)
    if (Number.isFinite(hex)) out.push(hex)
  }
  return out
}

function usbIdMatches(portVal, savedVal) {
  const a = parseVendorProductCandidates(portVal)
  const b = parseVendorProductCandidates(savedVal)
  if (!a.length || !b.length) return false
  return a.some((x) => b.includes(x))
}

function isKnownUsbSerial(port) {
  if (!port) return false
  if (KNOWN_SERIAL_VIDS.some((vid) => usbIdMatches(port.vendorId, vid))) return true
  const label = `${port.displayName || ''} ${port.portName || ''} ${port.usbDriverName || ''}`
  return KNOWN_DRIVER_RE.test(label)
}

function pickSerialPort(portList, savedPort) {
  if (!Array.isArray(portList) || portList.length === 0) return ''

  if (savedPort && typeof savedPort === 'object') {
    if (savedPort.portId) {
      const byId = portList.find((p) => p.portId === savedPort.portId)
      if (byId) return byId.portId
    }
    if (savedPort.vendorId != null && savedPort.productId != null) {
      const byUsb = portList.find(
        (p) =>
          usbIdMatches(p.vendorId, savedPort.vendorId) &&
          usbIdMatches(p.productId, savedPort.productId) &&
          (!savedPort.serialNumber || !p.serialNumber || p.serialNumber === savedPort.serialNumber)
      )
      if (byUsb) return byUsb.portId
    }
    if (savedPort.portName) {
      const byName = portList.find((p) => p.portName === savedPort.portName)
      if (byName) return byName.portId
    }
  }

  const known = portList.find(isKnownUsbSerial)
  if (known) return known.portId

  return portList[0].portId || ''
}

function readSavedPort(dbMod) {
  try {
    const db = dbMod.get()
    if (!db) return null
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'scale_port'`).get()
    if (!row?.value) return null
    return JSON.parse(row.value)
  } catch {
    return null
  }
}

let activeListener = null

function init({ session: sesArg, db: dbArg, isDev, appUrl, getAppContents } = {}) {
  const { session } = require('electron')
  const ses = sesArg || session.defaultSession
  const dbMod = dbArg || require('./db.cjs')
  const devFlag = isDev ?? process.env.NODE_ENV === 'development'
  const appFile = devFlag ? undefined : realFile(appUrl)
  let selectedPortId = ''
  const isAppFrame = (contents, details = {}) => {
    if (!contents || contents !== getAppContents() || details.isMainFrame === false) return false
    const url = details.requestingUrl || contents.getURL()
    // Chromium can report a Windows short path for media requests.
    return devFlag ? isDevUrl(url) : url === appUrl || (appFile != null && realFile(url) === appFile)
  }

  if (activeListener) {
    ses.off('select-serial-port', activeListener)
  }
  activeListener = (event, portList, contents, callback) => {
    event.preventDefault()
    if (!isAppFrame(contents)) return callback('')
    const saved = readSavedPort(dbMod)
    const picked = pickSerialPort(portList, saved)
    if (picked) selectedPortId = picked
    callback(picked)
  }
  ses.on('select-serial-port', activeListener)

  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (!isAppFrame(contents, details)) return false
    if (permission === 'serial') {
      return isAllowedSerialOrigin(requestingOrigin, details, { isDev: devFlag })
    }
    return permission === 'clipboard-sanitized-write' ||
      (permission === 'media' && details.mediaType === 'video')
  })

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const videoOnly = details.mediaTypes?.length && details.mediaTypes.every(type => type === 'video')
    callback(isAppFrame(contents, details) && (
      permission === 'serial' || permission === 'clipboard-sanitized-write' ||
      (permission === 'media' && Boolean(videoOnly))
    ))
  })

  ses.setDevicePermissionHandler((details) => {
    if (details?.deviceType === 'serial' && selectedPortId && details.device?.portId === selectedPortId) {
      return isAllowedSerialOrigin(details.origin, details, { isDev: devFlag })
    }
    return false
  })
}

module.exports = {
  KNOWN_SERIAL_VIDS,
  isAllowedSerialOrigin,
  pickSerialPort,
  init,
}
