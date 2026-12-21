/**
 * Runs the desktop app's own main process (electron/main.cjs) without Electron.
 *
 * The books, the permission gate, the audit trail and the staff redactions all
 * live behind main.cjs. The cloud does not copy any of it: this file stands in
 * for the `electron` module, lets main.cjs start up exactly as it does on a
 * shop's computer, and hands back the handlers it registered. A rule added to
 * the desktop app is therefore in force here the same day.
 *
 * What a server has no use for (Drive sign-in, the Wi-Fi phone view, raw label
 * printers, the serial scale, the Windows clipboard) is replaced by an inert
 * stand-in, so those modules are never even loaded.
 */
const Module = require('node:module')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')

const ROOT = path.join(__dirname, '..')
const desktop = (name) => path.join(ROOT, 'electron', name)

/** The files one call may read (picked by the user) or write (sent back as downloads). */
const files = new AsyncLocalStorage()

let userData = null
let startUp = null
let surface = null
const handlers = new Map()

const noop = () => {}
const inert = () => new Proxy(function () {}, {
  get: (_t, key) => (key === 'then' ? undefined : inert()), apply: () => inert(), construct: () => inert(),
})

const sealKey = () => {
  const secret = process.env.APP_SECRET
  return secret ? crypto.createHash('sha256').update(`parivar-seal:${secret}`).digest() : null
}

const electron = {
  app: {
    requestSingleInstanceLock: () => true,
    quit: noop, on: noop, relaunch: noop,
    // main.cjs does its whole start-up in here; startShop() below runs it.
    whenReady: () => ({ then: (fn) => { startUp = fn } }),
    exit: () => process.exit(0), // ends this shop's worker only
    getPath: () => userData,
    getVersion: () => require('../package.json').version,
  },
  BrowserWindow: class {
    static getAllWindows() { return [] }
    constructor() { return inert() }
  },
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  shell: { openExternal: async () => {}, showItemInFolder: noop },
  net: { isOnline: () => true },
  dialog: {
    // "Choose a file" is the file the user already uploaded with this call.
    showOpenDialog: async () => {
      const picked = files.getStore()?.inbox
      return picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] }
    },
    // "Save as" is this call's download folder.
    showSaveDialog: async (...args) => {
      const out = files.getStore()?.outbox
      if (!out) return { canceled: true }
      const name = path.basename(String(args.at(-1)?.defaultPath || 'download')).replace(/[^\w.\- ]+/g, '-')
      fs.mkdirSync(out, { recursive: true })
      return { canceled: false, filePath: path.join(out, name) }
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => !!sealKey(),
    encryptString: (text) => {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', sealKey(), iv)
      const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), body])
    },
    decryptString: (sealed) => {
      const d = crypto.createDecipheriv('aes-256-gcm', sealKey(), sealed.subarray(0, 12))
      d.setAuthTag(sealed.subarray(12, 28))
      return Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8')
    },
  },
  // preload.cjs is the list of what a page may call. Loading it here makes that
  // same list the server's allow-list.
  contextBridge: { exposeInMainWorld: (_name, api) => { surface = api } },
  ipcRenderer: { invoke: noop },
}

const STAND_INS = new Map([
  [desktop('gdrive.cjs'), { gdrive: { status: () => ({ connected: false, lastBackupAt: '' }) }, init: noop }],
  [desktop('mobile.cjs'), { mobile: {}, init: noop, stop: noop, _tokens: new Map() }],
  [desktop('scale.cjs'), { init: noop }],
  [desktop('raw-print.cjs'), { createRawPrint: () => ({}) }],
  [desktop('clipFile.cjs'), { stop: noop }],
])

const load = Module._load
let scheduler = null
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron
  // The desktop's copy is built for Electron; use the one built for this Node.
  if (request === 'better-sqlite3') return load.call(this, require.resolve('better-sqlite3'), module, false)
  if (request === './photo-encode.cjs') return load.call(this, path.join(__dirname, 'photo-encode.cjs'), module, false)
  if (request === './backup-scheduler.cjs' && !scheduler) {
    // The daily snapshot reads the whole file. A shop opens when somebody signs
    // in, so wait until they are past the first screens before starting it.
    const real = load.call(this, desktop('backup-scheduler.cjs'), module, false)
    scheduler = { ...real, createBackupScheduler: (options) => {
      const s = real.createBackupScheduler(options)
      // A backup the owner downloads leaves the server, so it is not the local copy.
      return { ...s, markManualBackup: noop, start: () => setTimeout(s.start, 3 * 60e3).unref() }
    } }
  }
  if (request === './backup-scheduler.cjs') return scheduler
  if (request.startsWith('./') && parent?.filename) {
    const standIn = STAND_INS.get(path.join(path.dirname(parent.filename), request))
    if (standIn) return standIn
  }
  return load.call(this, request, parent, isMain)
}

// Loaded up front so a spare worker has all of it in memory before a shop needs it.
const auth = require('../electron/auth.cjs')
const db = require('../electron/db.cjs')
require('../electron/main.cjs')
require('../electron/preload.cjs')

/** Never reachable from the cloud, whatever the page asks for. */
const DESKTOP_ONLY = new Set([
  // These need the shop's own computer. print / file / send are done by the browser.
  ...['print', 'file', 'send', 'gdrive', 'mobile', 'rawPrint'].flatMap((g) => Object.keys(surface[g]).map((m) => `${g}:${m}`)),
  // The owner types the Tally address, so running these here would let a shop
  // point our server at anything on its private network.
  'taxExport:tallyCompanies', 'taxExport:tallySend',
])
const channels = new Set()
for (const [group, methods] of Object.entries(surface)) {
  for (const method of Object.keys(methods)) {
    const channel = `${group}:${method}`
    if (!DESKTOP_ONLY.has(channel)) channels.add(channel)
  }
}

/** Open this worker's one shop. A worker never opens a second. */
function startShop(dir) {
  if (userData) throw new Error('This worker already belongs to a shop')
  userData = dir
  startUp()
}

module.exports = { startShop, handlers, channels, DESKTOP_ONLY, files, auth, db }
