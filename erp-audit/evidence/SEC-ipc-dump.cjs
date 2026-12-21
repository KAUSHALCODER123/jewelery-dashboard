/**
 * Dumps all registered IPC channels, guard permissions, preload coverage,
 * and verifies path/print isolation behaviors on a throwaway userData dir.
 */
const electron = require('electron')
const { app, ipcMain } = electron
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const repoRoot = path.resolve(__dirname, '..', '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-sec-ipc-'))
app.setPath('userData', tmp)
process.env.NODE_ENV = 'production'

const handlers = new Map()
const orig = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (ch, fn) => { handlers.set(ch, fn); return orig(ch, fn) }

require(path.join(repoRoot, 'electron', 'main.cjs'))

app.whenReady().then(async () => {
  try {
    await new Promise((r) => setTimeout(r, 300))

    const { api } = require(path.join(repoRoot, 'electron', 'api.cjs'))
    const { auth } = require(path.join(repoRoot, 'electron', 'auth.cjs'))
    const gdrive = require(path.join(repoRoot, 'electron', 'gdrive.cjs'))
    const mobile = require(path.join(repoRoot, 'electron', 'mobile.cjs'))
    const mainSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'main.cjs'), 'utf8')
    const preloadSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'preload.cjs'), 'utf8')

    const cpBlock = mainSrc.match(/const CHANNEL_PERMISSION = \{([\s\S]*?)\n\}/)[1]
    const cpMap = {}
    for (const m of cpBlock.matchAll(/'([^']+)':\s*'([^']+)'/g)) cpMap[m[1]] = m[2]

    const pubBlock = mainSrc.match(/const PUBLIC_CHANNELS = new Set\(\[([\s\S]*?)\]\)/)[1]
    const pubSet = new Set([...pubBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]))

    const preloadChs = new Set()
    for (const m of preloadSrc.matchAll(/['"]([a-zA-Z0-9]+:[a-zA-Z0-9]+)['"]/g)) preloadChs.add(m[1])
    for (const m of preloadSrc.matchAll(/group\(\s*'([^']+)'\s*,\s*\[([\s\S]*?)\]\s*\)/g)) {
      const grp = m[1]
      for (const mm of m[2].matchAll(/'([^']+)'/g)) preloadChs.add(`${grp}:${mm[1]}`)
    }

    const groups = { ...api, auth, gdrive, mobile }
    const rows = []
    for (const [ch] of handlers) {
      const [grp, met] = ch.split(':')
      const inGroup = Boolean(groups[grp] && Object.prototype.hasOwnProperty.call(groups[grp], met))
      const kind = inGroup ? (typeof groups[grp][met] === 'function' ? 'group_fn' : 'group_nonfn_' + typeof groups[grp][met]) : 'direct_main'
      let guardReq = 'NONE (direct handler)'
      if (inGroup) {
        if (pubSet.has(ch)) guardReq = 'PUBLIC (no auth)'
        else if (ch === 'settings:set') guardReq = 'theme -> daily | other -> manage_settings'
        else guardReq = cpMap[ch] ? cpMap[ch] : 'daily (DEFAULT)'
      }
      rows.push({ ch, kind, guardReq, explicit: Boolean(cpMap[ch]), inPreload: preloadChs.has(ch) })
    }

    // Sign in as admin to run authenticated direct-handler path/print checks
    await handlers.get('auth:login')({}, { username: 'admin', password: 'admin' })

    const fileReveal = handlers.get('file:reveal')
    const traversalTarget = path.join(tmp, 'data', 'parivar.db')
    const revealOutside = await fileReveal({}, { filePath: traversalTarget })
    const revealTraversal = await fileReveal({}, { filePath: path.join(tmp, 'bills', '..', 'data', 'parivar.db') })

    // Check print:pdfFile: 1) path traversal clamped by basename, 2) <script> executes inside print PDF renderer!
    const printPdfFile = handlers.get('print:pdfFile')
    const pdfRes = await printPdfFile({}, {
      html: '<html><body><h1 id="t">Before</h1><script>document.getElementById("t").textContent="JS_EXECUTED_IN_PRINT";</script></body></html>',
      fileName: '..\\..\\evil.pdf',
    })
    const pdfBytes = pdfRes.ok ? fs.readFileSync(pdfRes.filePath) : null
    const pdfContainsJsMarker = pdfBytes ? pdfBytes.includes(Buffer.from('JS_EXECUTED_IN_PRINT')) : false

    // Also test send:whatsappFile unauthenticated with arbitrary non-bills path (e.g. parivar.db!)
    await handlers.get('auth:logout')({})
    const clipFile = require(path.join(repoRoot, 'electron', 'clipFile.cjs'))
    const origClip = clipFile.setFileOnClipboard
    let clippedPath = null
    clipFile.setFileOnClipboard = async (p) => { clippedPath = p; return { ok: false, error: 'stubbed' } }
    const origOpenExt = electron.shell.openExternal
    electron.shell.openExternal = async () => true
    const waFilePre = await handlers.get('send:whatsappFile')({}, {
      mobile: '9876543210', text: 'db', filePath: traversalTarget,
    })
    clipFile.setFileOnClipboard = origClip
    electron.shell.openExternal = origOpenExt

    const out = {
      totalHandlers: rows.length,
      summary: {
        group_fn: rows.filter((r) => r.kind === 'group_fn').length,
        non_fn: rows.filter((r) => r.kind.startsWith('group_nonfn')).map((r) => r.ch),
        direct_main: rows.filter((r) => r.kind === 'direct_main').map((r) => r.ch),
        public: rows.filter((r) => r.guardReq.startsWith('PUBLIC')).map((r) => r.ch),
        explicit_cp: Object.keys(cpMap).length,
        default_daily: rows.filter((r) => r.guardReq === 'daily (DEFAULT)').length,
        not_in_preload: rows.filter((r) => !r.inPreload).map((r) => r.ch),
        in_preload_not_registered: [...preloadChs].filter((c) => !handlers.has(c)),
      },
      pathTests: {
        revealOutside,
        revealTraversal,
        pdfRes,
        pdfContainsJsMarker,
        waFilePre: { res: waFilePre, clippedPath },
      },
      channels: rows,
    }

    fs.writeFileSync(path.join(__dirname, 'SEC-ipc-inventory.json'), JSON.stringify(out, null, 2), 'utf8')
    console.log('SUMMARY:', JSON.stringify(out.summary, null, 2))
    console.log('PATH_TESTS:', JSON.stringify(out.pathTests, null, 2))
  } catch (err) {
    console.error('ERR:', err)
  }
  process.exit(0)
})
