/**
 * The app must actually start.
 *
 * Every other suite loads the database module and the API directly, or stubs the
 * IPC handlers. None of them run the real `main.cjs`, so nothing checked that
 * the file which boots the app can even be loaded — and a call in `whenReady()`
 * to a helper that lived inside `registerIpc()` was a ReferenceError that threw
 * before the window was created. The app silently did nothing. No suite noticed,
 * because the suites were all green.
 *
 * So this one boots main.cjs for real and waits for a window to exist. If a
 * startup step is missing, misspelled, or throws, this fails.
 *    npm run test:startup
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

// A profile of its own, so this never touches the shop's real books.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-startup-')))
app.on('window-all-closed', () => {})

let pass = 0, fail = 0
const problems = []
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`) }
  else { fail++; problems.push(label); console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`) }
}
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)

// Anything main.cjs throws must fail this run loudly rather than being swallowed.
const crashes = []
process.on('uncaughtException', (e) => { crashes.push(String(e && (e.stack || e.message))) })

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(fn, ms, step = 250) {
  const end = Date.now() + ms
  for (;;) {
    if (fn()) return true
    if (Date.now() > end) return false
    await wait(step)
  }
}

app.whenReady().then(async () => {
  try {
    head('1. main.cjs can be loaded')
    // This is the file that boots the app. Requiring it runs the real whenReady
    // chain — opening the database, bootstrapping the owner, registering IPC and
    // creating the window — which is the whole point of this test. Nothing is
    // opened beforehand, so a step that is missing or misspelled fails here.
    const mainPath = path.join(__dirname, '..', 'electron', 'main.cjs')
    require(mainPath)
    ok('main.cjs loaded', true)

    head('2. A window actually opens')
    // The one check every other suite skips. A step in whenReady() that throws
    // takes the whole app down silently — no window, no error on screen — and a
    // suite that only exercises the API and the UI in isolation never sees it.
    const opened = await until(() => BrowserWindow.getAllWindows().length > 0, 30000)
    ok('a window was created', opened, `${BrowserWindow.getAllWindows().length} window(s)`)
    if (!opened) {
      console.log('     Nothing opened. Startup threw before createWindow():')
      crashes.slice(0, 3).forEach((c) => console.log('     ' + c.split('\n').slice(0, 4).join('\n     ')))
    }

    const w = BrowserWindow.getAllWindows()[0]
    if (w) {
      const loaded = await until(() => !w.webContents.isLoading(), 20000)
      ok('it finished loading the app', loaded)
      const title = await w.webContents.executeJavaScript('document.title').catch(() => '')
      ok('and it is the Parivar app', /Parivar/i.test(title || ''), title)
    }

    head('3. Nothing threw on the way up')
    ok('no uncaught exception during startup', crashes.length === 0)
    crashes.slice(0, 3).forEach((c) => console.log('     ' + c.split('\n')[0]))

    head('4. The startup sweep is safe on a fresh install')
    // sweepSharedBills() runs before any window exists, so it has to tolerate a
    // folder that was never created.
    const bills = path.join(app.getPath('userData'), 'bills')
    ok('a fresh profile has no bills folder yet', !fs.existsSync(bills), bills)

    head('5. The bill-sharing channels are registered')
    // A channel that was never registered shows the shopkeeper as a button that
    // does nothing, so they are asked for by name rather than assumed present.
    const { ipcMain } = require('electron')
    for (const c of ['print:pdfFile', 'print:pdf', 'print:html', 'send:whatsappFile',
      'send:whatsapp', 'file:reveal', 'file:saveText', 'app:info']) {
      ok(`${c} is registered`, !!ipcMain._invokeHandlers?.has(c))
    }
  } catch (e) {
    fail++
    problems.push('UNCAUGHT: ' + e.message)
    console.error('\nUNCAUGHT\n', e.stack || e.message)
  }

  console.log(`\n${'═'.repeat(56)}`)
  console.log(`  ${pass} passed, ${fail} failed`)
  if (problems.length) { console.log('\n  Failures:'); problems.forEach((p) => console.log('   - ' + p)) }
  console.log('═'.repeat(56))
  app.exit(fail ? 1 : 0)
})
