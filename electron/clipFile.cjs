const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { spawn } = require('node:child_process')

/**
 * A file on the Windows clipboard, for sending a bill as a WhatsApp attachment.
 *
 * Windows has no clipboard API for Node, and the usual workaround — run a short
 * script, let it set the drop list, exit — does not work: the CF_HDROP block
 * belongs to the process that created it, so the moment that process dies the
 * drop list is advertised but empty. Explorer and WhatsApp then refuse to paste
 * anything. So the script is kept ALIVE (electron/clip-file.ps1) for as long as
 * the app runs, and handed one path per line. After that the clipboard is
 * genuinely a file, and Ctrl+V in a WhatsApp chat attaches the bill.
 *
 * The process is started on first use rather than at launch: it costs about a
 * second to come up (it compiles its P/Invoke at start) and a shop that never
 * shares a bill should never wait for it.
 */

const SOURCE = path.join(__dirname, 'clip-file.ps1')
const START_TIMEOUT = 25000   // a cold Windows PowerShell plus Add-Type
const REPLY_TIMEOUT = 20000

let proc = null
let starting = null
let script = null
/** Requests waiting for their "OK", oldest first — the helper answers in order. */
const waiting = []

const isWindows = process.platform === 'win32'

/**
 * The helper has to run as a real file, so in a packaged app it is copied out of
 * the asar archive first — PowerShell cannot read a path inside one. Written once
 * per launch into a temp folder, and cleared on the way out.
 */
function scriptPath() {
  if (script) return script
  const dir = path.join(os.tmpdir(), 'parivar-clip')
  fs.mkdirSync(dir, { recursive: true })
  script = path.join(dir, 'clip-file.ps1')
  fs.writeFileSync(script, fs.readFileSync(SOURCE, 'utf8'), 'utf8')
  return script
}

/** A request still unanswered, so one wedged clipboard cannot hang the caller. */
function timedOut(entry) {
  const i = waiting.indexOf(entry)
  if (i < 0) return
  waiting.splice(i, 1)
  clearTimeout(entry.timer)
  entry.resolve({ ok: false, error: 'Windows did not accept the file for sharing' })
}

function start() {
  if (proc) return
  if (!isWindows) return
  if (!fs.existsSync(SOURCE)) return

  const child = spawn(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath()],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  proc = child

  let ready = false
  const fail = (why) => {
    if (proc !== child) return
    proc = null
    starting = null
    child.kill()
    const entries = waiting.splice(0, waiting.length)
    for (const e of entries) { clearTimeout(e.timer); e.resolve({ ok: false, error: why }) }
  }

  // Read line by line, not by chunk: several bills can be sent in quick
  // succession, and two replies arriving in one read must not be mistaken for
  // one. Leftover text is carried into the next read.
  let carry = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    carry += String(chunk)
    let nl
    while ((nl = carry.indexOf('\n')) >= 0) {
      const line = carry.slice(0, nl).trim()
      carry = carry.slice(nl + 1)
      if (!line) continue
      if (line === 'READY') {
        ready = true
        if (starting) { clearTimeout(starting); starting = null }
        continue
      }
      const entry = waiting.shift()
      if (!entry) continue
      clearTimeout(entry.timer)
      entry.resolve(line === 'OK'
        ? { ok: true }
        : { ok: false, error: line.replace(/^(Failed:\s*)/i, '') })
    }
  })

  // Add-Type failing (a stripped-down Windows, no .NET compiler) shows up as
  // noise on stderr rather than as a reply, so it has to fail the requests too.
  let noise = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d) => {
    noise = (noise + String(d)).slice(-2000)
    console.error('[clipboard helper]', String(d).trim())
  })
  child.on('error', () => fail('Could not start the Windows clipboard helper'))
  child.on('exit', (code) => {
    if (!ready) {
      // Say WHY it would not start, if it told us — otherwise the shopkeeper is
      // left with a silent failure and no idea what to do about it.
      const why = /Add-Type|csc|compiler|not recognized/i.test(noise)
        ? 'This Windows cannot run the clipboard helper (no C# compiler available)'
        : 'Could not start the Windows clipboard helper'
      return fail(why)
    }
    fail(`The Windows clipboard helper stopped (code ${code})`)
  })

  starting = setTimeout(() => fail('The clipboard helper took too long to start'), START_TIMEOUT)
}

function stop() {
  if (proc) {
    const child = proc
    proc = null
    try { child.stdin.write('QUIT\n'); child.stdin.end() } catch { /* already gone */ }
    setTimeout(() => { try { child.kill() } catch { /* already gone */ } }, 1500).unref?.()
  }
  const entries = waiting.splice(0, waiting.length)
  for (const e of entries) { clearTimeout(e.timer); e.resolve({ ok: false, error: 'Clipboard helper stopped' }) }
  // The copied-out script is only ever needed while the app is running.
  if (script) {
    try { fs.unlinkSync(script) } catch { /* Windows may still be holding it */ }
    script = null
  }
}

/**
 * Put one file on the clipboard as a drop list, so the next Ctrl+V pastes it.
 * Resolves `{ ok }` rather than throwing: a clipboard that will not take the file
 * is a reason to offer the folder instead, not a reason to fail the whole send.
 */
function setFileOnClipboard(filePath) {
  return new Promise((resolve) => {
    if (!isWindows) {
      resolve({ ok: false, error: 'Attaching a file is only supported on Windows' })
      return
    }
    if (!filePath || !fs.existsSync(filePath)) {
      resolve({ ok: false, error: 'The bill PDF could not be found' })
      return
    }
    const entry = { resolve, timer: null }
    entry.timer = setTimeout(() => timedOut(entry), REPLY_TIMEOUT)
    waiting.push(entry)
    start()
    if (!proc) {
      timedOut(entry)
      return
    }
    try {
      proc.stdin.write(`${path.resolve(filePath)}\n`)
    } catch {
      timedOut(entry)
    }
  })
}

module.exports = { setFileOnClipboard, stop, isWindows }
