/**
 * Stream C — Weighing scale tests.
 *
 * Parser + stability tests run under plain Node:
 *   node ./test/cp-scale.cjs
 *
 * Full suite (parser + Electron session permission handlers + select-serial-port + settings guard):
 *   npx electron ./test/cp-scale.cjs
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { buildSync } = require('esbuild')

let pass = 0
let fail = 0
const failures = []

function check(label, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  PASS  ${label}`)
  } else {
    fail++
    const msg = detail ? `${label} (${detail})` : label
    failures.push(msg)
    console.log(`  FAIL  ${msg}`)
  }
}

function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(label, ok, ok ? '' : `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
}

function bundleScaleModule() {
  const entry = path.join(__dirname, '..', 'src', 'lib', 'scale.tsx')
  const result = buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react'],
  })
  const mod = { exports: {} }
  const fakeReact = {
    createContext: () => ({ Provider: () => null }),
    useContext: () => null,
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
  const customRequire = (id) => (id === 'react' ? fakeReact : require(id))
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(mod, mod.exports, customRequire)
  return mod.exports
}

function runParserTests() {
  console.log('\n── 1. Scale line parser corpus ─────────────────────────')
  const scaleMod = bundleScaleModule()
  const { parseScaleLine, DEFAULT_SCALE_CONFIG, nextStableState, validateTakeWeight } = scaleMod

  const base = { ...DEFAULT_SCALE_CONFIG, unit: 'g', decimals: 3, stableRule: 'status_flag', stableCount: 3 }

  // A&D / Shimadzu / Wensar
  let r = parseScaleLine('ST,GS,+  12.345 g', base)
  eq('A&D stable gross value', r?.value, 12.345)
  eq('A&D stable flag', r?.stable, true)
  eq('A&D stable status', r?.status, 'STABLE')
  eq('A&D stable unit', r?.unit, 'g')

  r = parseScaleLine('ST,NT,+   5.000 g', base)
  eq('A&D stable net value', r?.value, 5)
  eq('A&D stable net flag', r?.stable, true)

  r = parseScaleLine('US,GS,+  12.340 g', base)
  eq('A&D unstable value', r?.value, 12.34)
  eq('A&D unstable flag', r?.stable, false)
  eq('A&D unstable status', r?.status, 'UNSTABLE')

  // Essae / Citizen / plain frames
  r = parseScaleLine('   12.345g', base)
  eq('Essae plain value', r?.value, 12.345)
  eq('Essae plain unit', r?.unit, 'g')
  eq('Essae plain status', r?.status, 'UNKNOWN')

  r = parseScaleLine('+0012.345', base)
  eq('Citizen zero-padded positive', r?.value, 12.345)
  eq('Citizen zero-padded default unit', r?.unit, 'g')

  r = parseScaleLine('WT:  8.750 g', base)
  eq('WT prefix frame', r?.value, 8.75)

  // Mettler Toledo / Ohaus
  r = parseScaleLine('S S     14.200 g', base)
  eq('Mettler S S value', r?.value, 14.2)
  eq('Mettler S S stable', r?.stable, true)

  r = parseScaleLine('S D     14.205 g', base)
  eq('Mettler S D value', r?.value, 14.205)
  eq('Mettler S D unstable', r?.stable, false)

  r = parseScaleLine('  14.205 g ?', base)
  eq('Ohaus ? unstable', r?.stable, false)

  // Unit conversions -> always output grams
  r = parseScaleLine('ST,GS,+  25.000 ct', base)
  eq('carat explicit unit -> grams', r?.value, 5)
  eq('carat rawValue', r?.rawValue, 25)
  eq('carat detected unit', r?.unit, 'ct')

  r = parseScaleLine('   12345 mg', base)
  eq('mg explicit unit -> grams', r?.value, 12.345)
  eq('mg detected unit', r?.unit, 'mg')

  r = parseScaleLine('+0010.000', { ...base, unit: 'ct' })
  eq('config unit ct when frame omits unit', r?.value, 2)

  r = parseScaleLine('12500', { ...base, unit: 'mg' })
  eq('config unit mg when frame omits unit', r?.value, 12.5)

  // Decimals rounding
  r = parseScaleLine('ST,GS,+  12.345 g', { ...base, decimals: 2 })
  eq('decimals=2 rounds 12.345 -> 12.35', r?.value, 12.35)

  r = parseScaleLine('ST,GS,+  12.344 g', { ...base, decimals: 2 })
  eq('decimals=2 rounds 12.344 -> 12.34', r?.value, 12.34)

  // Zero and negative
  r = parseScaleLine('ST,GS,+   0.000 g', base)
  eq('zero reading value', r?.value, 0)
  eq('zero reading stable', r?.stable, true)

  r = parseScaleLine('ST,GS,-   0.000 g', base)
  check('negative zero normalizes to +0', Object.is(r?.value, 0))

  r = parseScaleLine('ST,GS,-   1.250 g', base)
  eq('negative reading parsed', r?.value, -1.25)

  r = parseScaleLine('-0002.500', base)
  eq('plain negative reading parsed', r?.value, -2.5)

  // Garbage / overload / errors -> null
  for (const bad of [
    '',
    '   ',
    '\r\n',
    'HELLO',
    'ERR 01',
    'Error',
    'OL,GS,+9999999 g',
    'ST,GS,  -----',
    'ST,GS,++++++',
    'S I',
    '12.34.56',
    '12.345 oz',
    'MODEL 2024',
  ]) {
    eq(`garbage rejected: ${JSON.stringify(bad)}`, parseScaleLine(bad, base), null)
  }

  console.log('\n── 2. Stability rules & take-weight guard ──────────────')
  // status_flag continuous
  let st = { lastValue: null, count: 0, stable: false, value: null }
  st = nextStableState(st, parseScaleLine('US,GS,+  12.340 g', base), base)
  eq('status_flag unstable frame -> stable=false', st.stable, false)
  st = nextStableState(st, parseScaleLine('ST,GS,+  12.345 g', base), base)
  eq('status_flag ST frame -> stable=true', st.stable, true)
  eq('status_flag ST frame -> value=12.345', st.value, 12.345)

  // status_flag continuous rejects flagless frame; on_request accepts flagless frame
  st = { lastValue: null, count: 0, stable: false, value: null }
  st = nextStableState(st, parseScaleLine('   12.345g', base), { ...base, mode: 'continuous', stableRule: 'status_flag' })
  eq('status_flag continuous rejects flagless frame', st.stable, false)

  st = { lastValue: null, count: 0, stable: false, value: null }
  st = nextStableState(st, parseScaleLine('   12.345g', base), { ...base, mode: 'on_request', stableRule: 'status_flag' })
  eq('status_flag on_request accepts flagless frame', st.stable, true)

  // n_equal rule (N=3)
  const nCfg = { ...base, mode: 'continuous', stableRule: 'n_equal', stableCount: 3 }
  st = { lastValue: null, count: 0, stable: false, value: null }
  st = nextStableState(st, parseScaleLine('   12.345g', nCfg), nCfg)
  eq('n_equal 1/3 not stable', st.stable, false)
  st = nextStableState(st, parseScaleLine('   12.345g', nCfg), nCfg)
  eq('n_equal 2/3 not stable', st.stable, false)
  st = nextStableState(st, parseScaleLine('   12.345g', nCfg), nCfg)
  eq('n_equal 3/3 stable', st.stable, true)
  st = nextStableState(st, parseScaleLine('   12.346g', nCfg), nCfg)
  eq('n_equal value change resets stability', st.stable, false)

  // Explicit US overrides n_equal
  st = { lastValue: null, count: 0, stable: false, value: null }
  for (let k = 0; k < 4; k++) {
    st = nextStableState(st, parseScaleLine('US,GS,+  12.345 g', nCfg), nCfg)
  }
  eq('explicit US never becomes stable even with N equal', st.stable, false)

  // validateTakeWeight
  eq('unstable returns "Scale not stable"', validateTakeWeight({ connected: true, stable: false, value: 12.345 }), { ok: false, reason: 'Scale not stable' })
  eq('disconnected returns error', validateTakeWeight({ connected: false, stable: false, value: null }).ok, false)
  eq('zero reading refused on take', validateTakeWeight({ connected: true, stable: true, value: 0 }).ok, false)
  eq('negative reading refused on take', validateTakeWeight({ connected: true, stable: true, value: -0.5 }).ok, false)
  eq('stable positive reading accepted', validateTakeWeight({ connected: true, stable: true, value: 12.345 }), { ok: true, weight: 12.345 })

  // parseScaleConfig
  const { parseScaleConfig } = scaleMod
  eq('parseScaleConfig defaults on null', parseScaleConfig(null), DEFAULT_SCALE_CONFIG)
  eq('parseScaleConfig defaults on malformed json', parseScaleConfig('{bad'), DEFAULT_SCALE_CONFIG)
  const customCfg = parseScaleConfig(JSON.stringify({
    baudRate: 19200, dataBits: 7, parity: 'even', stopBits: 2,
    mode: 'on_request', requestCommand: 'SI', unit: 'ct', decimals: 2,
    stableRule: 'n_equal', stableCount: 5,
  }))
  eq('parseScaleConfig parses valid custom config', customCfg, {
    baudRate: 19200, dataBits: 7, parity: 'even', stopBits: 2,
    mode: 'on_request', requestCommand: 'SI', unit: 'ct', decimals: 2,
    stableRule: 'n_equal', stableCount: 5,
  })
  const clampedCfg = parseScaleConfig({ baudRate: 115200, parity: 'bad', unit: 'oz', decimals: 99, stableCount: 0 })
  eq('parseScaleConfig clamps invalid baudRate to 9600', clampedCfg.baudRate, 9600)
  eq('parseScaleConfig clamps invalid decimals to 6', clampedCfg.decimals, 6)
  eq('parseScaleConfig clamps invalid stableCount to 1', clampedCfg.stableCount, 1)
  eq('parseScaleConfig falls back unit oz -> g', clampedCfg.unit, 'g')
}

async function runElectronTests() {
  const { app, session, BrowserWindow, ipcMain } = require('electron')
  app.on('window-all-closed', () => {})
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-scale-profile-'))
  app.setPath('userData', userDir)

  await app.whenReady()
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-scale-db-'))
  const db = require('../electron/db.cjs')
  db.open(dbDir)
  const { auth, bootstrap, session: authSession } = require('../electron/auth.cjs')
  bootstrap()

  console.log('\n── 3. Main-process scale origin & port selection ───────')
  const scaleMain = require('../electron/scale.cjs')
  const { isAllowedSerialOrigin, pickSerialPort, init } = scaleMain

  // Origin checks
  check('prod allows file://', isAllowedSerialOrigin('file://', { requestingUrl: 'file:///C:/app/dist/index.html' }, { isDev: false }))
  check('prod allows file:///', isAllowedSerialOrigin('file:///', {}, { isDev: false }))
  check('prod rejects http://localhost:5173', !isAllowedSerialOrigin('http://localhost:5173', {}, { isDev: false }))
  check('prod rejects https://evil.com', !isAllowedSerialOrigin('https://evil.com', {}, { isDev: false }))
  check('prod rejects http://evil.com', !isAllowedSerialOrigin('http://evil.com', {}, { isDev: false }))
  check('prod rejects data:text/html', !isAllowedSerialOrigin('data:text/html,hi', {}, { isDev: false }))
  check('prod rejects null origin', !isAllowedSerialOrigin('null', {}, { isDev: false }))
  check('prod rejects empty origin', !isAllowedSerialOrigin('', {}, { isDev: false }))

  check('dev allows http://localhost:5173', isAllowedSerialOrigin('http://localhost:5173', {}, { isDev: true }))
  check('dev allows file://', isAllowedSerialOrigin('file://', {}, { isDev: true }))
  check('dev rejects http://localhost:5174', !isAllowedSerialOrigin('http://localhost:5174', {}, { isDev: true }))
  check('dev rejects https://evil.com', !isAllowedSerialOrigin('https://evil.com', {}, { isDev: true }))

  // Port picker checks
  const ports = [
    { portId: 'p1', portName: 'COM1', displayName: 'Communications Port (COM1)', vendorId: '', productId: '' },
    { portId: 'p2', portName: 'COM4', displayName: 'USB-SERIAL CH340 (COM4)', vendorId: '1a86', productId: '7523' },
    { portId: 'p3', portName: 'COM7', displayName: 'FT232R USB UART (COM7)', vendorId: '1027', productId: '24577' },
  ]
  eq('picks saved port by portId', pickSerialPort(ports, { portId: 'p1' }), 'p1')
  eq('picks saved port by hex/dec vendorId+productId', pickSerialPort(ports, { vendorId: 0x0403, productId: 0x6001 }), 'p3')
  eq('auto-picks first USB-serial adapter (CH340/FTDI) when none saved', pickSerialPort(ports, null), 'p2')
  eq('falls back to first port when no known USB chip', pickSerialPort([ports[0]], null), 'p1')
  eq('returns empty string for empty portList', pickSerialPort([], null), '')

  console.log('\n── 4. Electron session permission handlers ─────────────')
  // Spy on session permission handlers installed by scale.init()
  let capturedCheckHandler = null
  let capturedDeviceHandler = null
  let capturedRequestHandler = null
  const mediaChecks = []
  const appUrl = 'file:///app/dist/index.html'
  const mockContents = { getURL: () => appUrl }
  let appContents = mockContents
  const origSetPerm = session.defaultSession.setPermissionCheckHandler.bind(session.defaultSession)
  const origSetDev = session.defaultSession.setDevicePermissionHandler.bind(session.defaultSession)
  const origSetRequest = session.defaultSession.setPermissionRequestHandler.bind(session.defaultSession)
  session.defaultSession.setPermissionCheckHandler = (fn) => {
    capturedCheckHandler = fn
    return origSetPerm((contents, permission, origin, details) => {
      const allowed = fn(contents, permission, origin, details)
      if (permission === 'media') mediaChecks.push({ phase: 'check', appWindow: contents === appContents, origin, details, allowed })
      return allowed
    })
  }
  session.defaultSession.setDevicePermissionHandler = (fn) => {
    capturedDeviceHandler = fn
    return origSetDev(fn)
  }
  session.defaultSession.setPermissionRequestHandler = (fn) => {
    capturedRequestHandler = fn
    return origSetRequest((contents, permission, callback, details) => fn(contents, permission, allowed => {
      if (permission === 'media') mediaChecks.push({ phase: 'request', appWindow: contents === appContents, details, allowed })
      callback(allowed)
    }, details))
  }

  init({ isDev: false, appUrl, getAppContents: () => appContents })
  check('setPermissionCheckHandler registered', typeof capturedCheckHandler === 'function')
  check('setDevicePermissionHandler registered', typeof capturedDeviceHandler === 'function')

  if (capturedCheckHandler) {
    check('checkHandler allows serial for the app file', capturedCheckHandler(mockContents, 'serial', 'file://', { requestingUrl: appUrl, isMainFrame: true }) === true)
    check('checkHandler denies serial from another file', capturedCheckHandler(mockContents, 'serial', 'file://', { requestingUrl: 'file:///other.html', isMainFrame: true }) === false)
    check('checkHandler denies serial for https://evil.com', capturedCheckHandler(null, 'serial', 'https://evil.com', { requestingUrl: 'https://evil.com/', isMainFrame: true }) === false)
    check('checkHandler denies serial for http://localhost:5173 in prod', capturedCheckHandler(null, 'serial', 'http://localhost:5173', { requestingUrl: 'http://localhost:5173/', isMainFrame: true }) === false)
    for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read']) {
      check(`checkHandler denies ${permission} from other windows`, capturedCheckHandler(null, permission, 'file://', { isMainFrame: true }) === false)
    }
  }
  const permitted = (permission, mediaType, contents = mockContents) =>
    capturedCheckHandler(contents, permission, 'file://', { requestingUrl: appUrl, isMainFrame: true, mediaType })
  check('app video and copy checks allowed', permitted('media', 'video') && permitted('clipboard-sanitized-write'))
  check('app audio and unrelated checks denied', !permitted('media', 'audio') && !permitted('geolocation'))
  const requested = (permission, mediaTypes, contents = mockContents, isMainFrame = true) => {
    let allowed
    capturedRequestHandler(contents, permission, value => { allowed = value }, { requestingUrl: appUrl, mediaTypes, isMainFrame })
    return allowed
  }
  check('serial and camera requests coexist for the app', requested('serial') && requested('media', ['video']))
  check('audio, other windows and subframes cannot request camera', !requested('media', ['audio', 'video']) &&
    !requested('media', ['video'], {}) && !requested('media', ['video'], mockContents, false))
  if (capturedDeviceHandler) {
    check('deviceHandler does not pre-grant a port before selection', capturedDeviceHandler({ deviceType: 'serial', origin: 'file://', device: ports[1] }) === false)
    check('deviceHandler denies serial for evil origin', capturedDeviceHandler({ deviceType: 'serial', origin: 'https://evil.com', device: ports[1] }) === false)
    check('deviceHandler denies non-serial deviceType (usb)', capturedDeviceHandler({ deviceType: 'usb', origin: 'file://', device: {} }) === false)
  }

  // Test select-serial-port listener on session.defaultSession using saved scale_port in DB
  db.get().prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
    .run('scale_port', JSON.stringify({ portId: 'p3', vendorId: 1027, productId: 24577 }))
  let chosenPort = null
  const mockEvent = { preventDefaultCalled: false, preventDefault() { this.preventDefaultCalled = true } }
  session.defaultSession.emit('select-serial-port', mockEvent, ports, mockContents, (id) => { chosenPort = id })
  check('select-serial-port calls event.preventDefault()', mockEvent.preventDefaultCalled === true)
  eq('select-serial-port selects saved port from settings', chosenPort, 'p3')
  check('only the selected serial port is granted', capturedDeviceHandler({ deviceType: 'serial', origin: 'file://', device: ports[2] }) &&
    !capturedDeviceHandler({ deviceType: 'serial', origin: 'file://', device: ports[1] }))
  session.defaultSession.emit('select-serial-port', mockEvent, ports, {}, (id) => { chosenPort = id })
  eq('select-serial-port refuses a different window', chosenPort, '')

  // Real BrowserWindow check: file:// origin can call navigator.serial.getPorts(), data: origin cannot
  const tmpHtml = path.join(os.tmpdir(), `scale-origin-test-${Date.now()}.html`)
  fs.writeFileSync(tmpHtml, '<!doctype html><html><body>ok</body></html>', 'utf8')
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: false } })
  try {
    appContents = w.webContents
    init({ isDev: false, appUrl: require('node:url').pathToFileURL(tmpHtml).href, getAppContents: () => appContents })
    await w.loadFile(tmpHtml)
    const fileOk = await w.webContents.executeJavaScript(`(async () => {
      try { const p = await navigator.serial.getPorts(); return { ok: true, len: p.length } }
      catch (e) { return { ok: false, err: e.name + ':' + e.message } }
    })()`)
    check('BrowserWindow file:// origin permits navigator.serial.getPorts()', fileOk.ok === true, JSON.stringify(fileOk))
    const camera = await w.webContents.executeJavaScript(`(async () => {
      const tryMedia = async constraints => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraints)
          stream.getTracks().forEach(track => track.stop())
          return 'allowed'
        } catch (error) { return error.name }
      }
      return { video: await tryMedia({ video: true }), audio: await tryMedia({ audio: true }) }
    })()`)
    check('app obtains a video stream but cannot open audio', camera.video === 'allowed' && camera.audio === 'NotAllowedError', JSON.stringify({ camera, mediaChecks }))

    await w.loadURL('data:text/html,<html><body>untrusted</body></html>')
    const dataBlocked = await w.webContents.executeJavaScript(`(async () => {
      try { const p = await navigator.serial.getPorts(); return { ok: true, len: p.length } }
      catch (e) { return { ok: false, err: e.name + ':' + e.message } }
    })()`)
    check('BrowserWindow data: origin blocks navigator.serial.getPorts()', dataBlocked.ok === false, JSON.stringify(dataBlocked))
  } finally {
    w.destroy()
    try { fs.unlinkSync(tmpHtml) } catch {}
  }

  console.log('\n── 5. Renderer UI: ScaleButton, F9, stability & ScaleSettings ─')
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-scale-ui-'))
  const entryTsx = path.join(uiDir, 'harness.tsx')
  const rootDir = path.join(__dirname, '..').replace(/\\/g, '/')
  fs.writeFileSync(entryTsx, `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { ToastProvider } from '${rootDir}/src/lib/ui'
    import { ScaleProvider, ScaleButton, scaleWeightProps } from '${rootDir}/src/lib/scale'
    import ScaleSettings from '${rootDir}/src/pages/settings/ScaleSettings'

    function TestApp() {
      const [gross, setGross] = useState('')
      const [other, setOther] = useState('')
      return (
        <ToastProvider>
          <ScaleProvider>
            <div>
              <input id="gross" value={gross} onChange={(e) => setGross(e.target.value)}
                {...scaleWeightProps((g) => setGross(String(g)))} />
              <ScaleButton onWeight={(g) => setGross(String(g))} />
              <input id="other" value={other} onChange={(e) => setOther(e.target.value)} />
              <ScaleSettings />
            </div>
          </ScaleProvider>
        </ToastProvider>
      )
    }
    createRoot(document.getElementById('root')!).render(<TestApp />)
  `, 'utf8')

  const uiBundle = buildSync({
    entryPoints: [entryTsx],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    nodePaths: [path.join(__dirname, '..', 'node_modules')],
    loader: { '.jpeg': 'dataurl', '.png': 'dataurl' },
  }).outputFiles[0].text

  const htmlFile = path.join(uiDir, 'index.html')
  fs.writeFileSync(htmlFile, '<!doctype html><html><body><div id="root"></div></body></html>', 'utf8')
  const uiWin = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, nodeIntegration: false } })
  try {
    await uiWin.loadFile(htmlFile)
    await uiWin.webContents.executeJavaScript(`(() => {
      window.__savedSettings = {};
      window.__role = 'owner';
      window.api = {
        auth: {
          permissions: async () => window.__role === 'owner'
            ? { manage_settings: true, daily: true }
            : { manage_settings: false, daily: true },
        },
        settings: {
          all: async () => ({ ...window.__savedSettings }),
          set: async ({ key, value }) => { window.__savedSettings[key] = value; return { ok: true } },
        },
      };

      let controllerRef = null;
      const enc = new TextEncoder();
      window.__pushScaleLine = (line) => controllerRef.enqueue(enc.encode(line + '\\r\\n'));

      const fakePort = {
        getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
        open: async () => {},
        close: async () => {},
        readable: new ReadableStream({
          start(c) { controllerRef = c; },
        }),
        writable: { getWriter: () => ({ write: async () => {}, releaseLock: () => {} }) },
      };

      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: async () => [fakePort],
          requestPort: async () => fakePort,
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      });
    })()`)

    await uiWin.webContents.executeJavaScript(uiBundle)
    await new Promise((r) => setTimeout(r, 350))

    // 1. Connect via ScaleSettings button
    await uiWin.webContents.executeJavaScript(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Connect Scale'));
      btn.click();
    })()`)
    await new Promise((r) => setTimeout(r, 200))

    // 2. Push unstable frame -> ScaleButton click must NOT fill gross input, must toast "Scale not stable"
    await uiWin.webContents.executeJavaScript(`window.__pushScaleLine('US,GS,+  12.340 g')`)
    await new Promise((r) => setTimeout(r, 150))
    const unstableRes = await uiWin.webContents.executeJavaScript(`(async () => {
      document.querySelector('button[aria-label="Read weight from scale"]').click();
      await new Promise(r => setTimeout(r, 100));
      return {
        gross: document.getElementById('gross').value,
        toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | '),
      };
    })()`)
    eq('unstable reading leaves gross empty', unstableRes.gross, '')
    check('unstable click shows "Scale not stable"', /Scale not stable/.test(unstableRes.toast), unstableRes.toast)

    // 3. Push stable frame -> ScaleButton fills 12.345 without auto-saving anything
    await uiWin.webContents.executeJavaScript(`window.__pushScaleLine('ST,GS,+  12.345 g')`)
    await new Promise((r) => setTimeout(r, 150))
    const stableBtnRes = await uiWin.webContents.executeJavaScript(`(async () => {
      document.querySelector('button[aria-label="Read weight from scale"]').click();
      await new Promise(r => setTimeout(r, 100));
      return {
        gross: document.getElementById('gross').value,
        rawText: document.body.innerText,
      };
    })()`)
    eq('ScaleButton fills stable weight 12.345', stableBtnRes.gross, '12.345')
    check('ScaleSettings raw-line panel shows received frames', stableBtnRes.rawText.includes('US,GS,+  12.340 g') && stableBtnRes.rawText.includes('ST,GS,+  12.345 g'))

    // 4. Press F9 while #other (not data-scale-weight) is focused -> must stay empty; while #gross is focused -> fills updated weight 25.5
    await uiWin.webContents.executeJavaScript(`window.__pushScaleLine('ST,GS,+  25.500 g')`)
    await new Promise((r) => setTimeout(r, 150))
    const f9Res = await uiWin.webContents.executeJavaScript(`(async () => {
      const other = document.getElementById('other');
      other.focus();
      other.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true }));
      await new Promise(r => setTimeout(r, 80));
      const gross = document.getElementById('gross');
      gross.focus();
      gross.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true }));
      await new Promise(r => setTimeout(r, 80));
      return { other: other.value, gross: gross.value };
    })()`)
    eq('F9 on non-scale input does nothing', f9Res.other, '')
    eq('F9 on focused scale-weight input fills weight', f9Res.gross, '25.5')

    // 5. Owner can save scale_config from ScaleSettings
    const savedCfg = await uiWin.webContents.executeJavaScript(`(async () => {
      const saveBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Save Scale Settings'));
      saveBtn.click();
      await new Promise(r => setTimeout(r, 100));
      return window.__savedSettings.scale_config || null;
    })()`)
    check('ScaleSettings owner saves scale_config JSON', typeof savedCfg === 'string' && JSON.parse(savedCfg).baudRate === 9600)
  } finally {
    uiWin.destroy()
    try { fs.rmSync(uiDir, { recursive: true, force: true }) } catch {}
  }

  console.log('\n── 6. Settings permission guard for scale keys ─────────')
  const ready = app.whenReady
  app.whenReady = () => new Promise(() => {})
  const origHandle = ipcMain.handle
  ipcMain.handle = () => {}
  const { guard } = require('../electron/main.cjs')
  ipcMain.handle = origHandle
  app.whenReady = ready

  auth.login({ username: 'admin', password: 'admin' })
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  auth.addUser({ username: 'counter', name: 'Counter Staff', role: 'staff', password: 'password1' })

  authSession.set({ username: 'counter', role: 'staff' })
  let staffBlockedConfig = false
  try { guard('settings:set', { key: 'scale_config', value: '{}' }) } catch { staffBlockedConfig = true }
  check('staff cannot modify scale_config', staffBlockedConfig)

  let staffAllowedPort = true
  try { guard('settings:set', { key: 'scale_port', value: '{}' }) } catch { staffAllowedPort = false }
  check('staff can save selected scale_port on connect', staffAllowedPort)

  authSession.set({ username: 'admin', role: 'owner' })
  let ownerAllowedConfig = true
  try { guard('settings:set', { key: 'scale_config', value: '{}' }) } catch { ownerAllowedConfig = false }
  check('owner can modify scale_config', ownerAllowedConfig)
}

async function main() {
  runParserTests()
  if (process.versions.electron) {
    await runElectronTests()
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  if (failures.length) console.log('Failures:', failures)
  process.exitCode = fail ? 1 : 0
  if (process.versions.electron) {
    require('electron').app.exit(fail ? 1 : 0)
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  if (process.versions.electron) require('electron').app.exit(1)
})
