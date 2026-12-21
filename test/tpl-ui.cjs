/**
 * The Bill Templates section on Settings → Invoice Design.
 *
 * The behaviour of the library itself is covered by test/templates.cjs. What is
 * checked here is the screen a shopkeeper actually uses, because that is where
 * a wrong assignment becomes a wrongly printed bill:
 *
 *   · the section is on the Invoice Design tab, with every bill type listed
 *   · a second template can be made, renamed and pointed at a bill type
 *   · every bill type is shown what title it would print — an estimate must
 *     never read TAX INVOICE
 *   · a template in use cannot be deleted by accident, and the last one cannot
 *     be deleted at all
 *   · saving stores the templates, and re-opening the tab reads them back
 *
 * The built app is driven, not a copy of it.
 *    npm run test:tpl-ui
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); process.exit(1) })
setTimeout(() => { console.error('TIMEOUT after 150s'); process.exit(1) }, 150_000).unref()

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-tplui-')))

let pass = 0, fail = 0
const problems = []
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`) }
  else { fail++; problems.push(label); console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`) }
}
const check = (label, actual, expected) =>
  ok(label, String(actual) === String(expected), `got ${actual}, expected ${expected}`)

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-tpluidata-'))
  const db = require('../electron/db.cjs')
  db.open(tmp)
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  bootstrap()
  auth.login({ username: 'admin', password: 'admin' })
  // The app asks for this before it shows any screen.
  auth.changePassword({ currentPassword: 'admin', newPassword: 'admin123' })
  ipcMain.handle('app:edition', () => ({ edition: 'pro' }))
  ipcMain.handle('app:info', () => ({ version: '1.0.0', dataDir: tmp }))
  ipcMain.handle('backup:status', () => ({}))

  const { dashboard } = require('../electron/dashboard.cjs')
  const { followups } = require('../electron/followups.cjs')
  for (const [g, ms] of Object.entries({ ...api, auth, dashboard, followups }))
    for (const [n, fn] of Object.entries(ms))
      ipcMain.handle(`${g}:${n}`, (_e, p) => {
        try { return { ok: true, data: fn(p ?? {}) } } catch (err) { return { ok: false, error: err.message } }
      })

  const errors = []
  const w = new BrowserWindow({
    show: false, width: 1500, height: 1000,
    webPreferences: { preload: path.join(__dirname, '../electron/preload.cjs'), contextIsolation: true, sandbox: false },
  })
  w.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2 && !/Content-Security-Policy/.test(msg)) errors.push(String(msg).slice(0, 300))
  })
  w.webContents.on('render-process-gone', (_e, d) => errors.push('CRASH ' + JSON.stringify(d)))
  await w.loadFile(path.join(__dirname, '../dist/index.html'))
  await new Promise((r) => setTimeout(r, 1200))

  const js = (code) => w.webContents.executeJavaScript(code, true)

  try {
    head('1. The section is on the Invoice Design tab')
    // The app opens on the Dashboard, so the Settings screen has to be reached
    // from the sidebar before its tabs exist.
    await js(`(() => {
      const nav = [...document.querySelectorAll('.nav-item')].find(b => /^Settings/i.test(b.textContent.trim()))
      if (!nav) throw new Error('no Settings item in the sidebar')
      nav.click()
    })()`)
    await new Promise((r) => setTimeout(r, 800))

    const tabs = await js(`[...document.querySelectorAll('.tab')].map(b => b.textContent.trim())`)
    if (!tabs.length) {
      const body = await js(`document.body.innerText.slice(0, 300)`)
      throw new Error('No tabs rendered on the Settings screen:\n' + body)
    }
    ok('the Invoice Design tab is there', tabs.some((t) => /Invoice Design/i.test(t)), tabs.join(' | '))
    await js(`[...document.querySelectorAll('.tab')].find(b => /Invoice Design/i.test(b.textContent)).click()`)
    await new Promise((r) => setTimeout(r, 700))

    const view = await js(`(() => {
      const text = document.querySelector('.content').innerText
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
        .map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim().split('\\n')[0]))
      return {
        hasSection: /Bill Templates/i.test(text),
        billTypes: rows.map(r => r[0]),
        hasNewButton: /New template/i.test(text),
        hasSave: /Save Templates/i.test(text),
        hasNameField: !!document.querySelector('input[maxlength="60"]'),
        rowsHaveSelect: rows.length > 0 && rows.every((_, i) =>
          !!document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')[i].querySelector('select')),
      }
    })()`)

    ok('the Bill Templates section is there', view.hasSection)
    ok('there is a button to make a new one', view.hasNewButton)
    ok('the save button says Save Templates', view.hasSave)
    ok('the name can be edited', view.hasNameField)
    ok('every bill type has a dropdown', view.rowsHaveSelect)
    for (const t of ['Service Bill', 'Estimate Bill', 'Old Gold Bill', 'Purchase Bill']) {
      ok(`${t} is listed`, view.billTypes.includes(t), view.billTypes.join(' | '))
    }

    head('1b. Every bill type shows the title it would print')
    const titles = await js(`(() => {
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
      return rows.map(tr => {
        const td = tr.querySelectorAll('td')
        return td.length >= 3 ? td[2].innerText.trim() : null
      })
    })()`)
    ok('a title is shown for each of the four', titles.every(Boolean), JSON.stringify(titles))
    ok('the service bill reads TAX INVOICE by default',
      /TAX INVOICE/.test(titles[0] || ''), titles[0])
    // Each bill type prints its own name without the shop setting it, so an
    // estimate can never go out reading TAX INVOICE.
    ok('no other bill type reads TAX INVOICE',
      titles.slice(1).every((t) => !/TAX INVOICE/i.test(t)), titles.slice(1).join(' | '))

    head('2. Making a second template')
    await js(`[...document.querySelectorAll('button')].find(b => /New template/i.test(b.textContent)).click()`)
    await new Promise((r) => setTimeout(r, 300))
    const two = await js(`(() => ({
      buttons: [...document.querySelectorAll('.card button')].map(b => b.innerText.trim().split('\\n')[0])
        .filter(t => /^Template|Default/.test(t)),
      selects: [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr select')].map(s => s.options[s.selectedIndex].text),
    }))()`)
    check('there are now two templates', two.buttons.length, 2)
    ok('the new one is open for editing', two.buttons.some((b) => /Template 2/.test(b)),
      two.buttons.join(' | '))
    check('and no bill type has moved to it yet', [...new Set(two.selects)].join(','), 'Default')

    head('3. Renaming it, then giving it to the estimate')
    await js(`(() => {
      const input = document.querySelector('input[maxlength="60"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'Estimate Sheet')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await new Promise((r) => setTimeout(r, 250))
    await js(`(() => {
      // Row 1 is the Estimate Bill; point it at the second template.
      const row = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')][1]
      const sel = row.querySelector('select')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
      setter.call(sel, sel.options[1].value)
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await new Promise((r) => setTimeout(r, 300))
    const assigned = await js(`(() => {
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
      return rows.map(tr => {
        const sel = tr.querySelector('select')
        return sel.options[sel.selectedIndex].text
      })
    })()`)
    check('the estimate now uses the new template', assigned[1], 'Estimate Sheet')
    check('the service bill is unchanged', assigned[0], 'Default')
    check('the old gold bill is unchanged', assigned[2], 'Default')
    check('the purchase bill is unchanged', assigned[3], 'Default')

    head('4. A title typed for the estimate shows on its row and in the preview')
    await js(`(() => {
      const input = [...document.querySelectorAll('.card input.input')].find(i => i.value === 'TAX INVOICE')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'QUOTATION')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await new Promise((r) => setTimeout(r, 400))
    const afterTitle = await js(`(() => {
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
      return {
        title: rows[1].querySelectorAll('td')[2].innerText.trim(),
        service: rows[0].querySelectorAll('td')[2].innerText.trim(),
        previewHasTitle: document.querySelector('iframe').srcdoc.includes('QUOTATION'),
      }
    })()`)
    ok('the estimate row now reads QUOTATION', /QUOTATION/.test(afterTitle.title), afterTitle.title)
    ok('the service bill still reads TAX INVOICE', /TAX INVOICE/.test(afterTitle.service), afterTitle.service)
    ok('the live preview shows the new title', afterTitle.previewHasTitle === true)

    head('5. Deleting')
    const delState = await js(`(() => {
      const btns = [...document.querySelectorAll('.card button')]
      const del = btns.find(b => /Delete/i.test(b.textContent))
      return { disabled: del ? del.disabled : null, text: del ? del.textContent.trim() : null }
    })()`)
    check('with two templates the delete button is available', delState.disabled, false)

    await js(`[...document.querySelectorAll('.card button')].find(b => /^Delete/i.test(b.textContent.trim())).click()`)
    await new Promise((r) => setTimeout(r, 300))
    const confirmText = await js(`(() => {
      const m = document.querySelector('.modal')
      return m ? m.innerText : null
    })()`)
    ok('it asks before deleting', !!confirmText && /Delete this template/i.test(confirmText))
    // The message has to name the cost, because deleting a template in use
    // silently re-points those bills somewhere else.
    ok('and it says which bill types would move',
      !!confirmText && /bill type/i.test(confirmText), confirmText?.split('\n').pop())

    await js(`(() => {
      const m = document.querySelector('.modal')
      ;[...m.querySelectorAll('button')].find(b => /^Delete template/i.test(b.textContent)).click()
    })()`)
    await new Promise((r) => setTimeout(r, 400))
    const afterDel = await js(`(() => {
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
      const sel = rows[1].querySelector('select')
      return {
        options: rows[0].querySelector('select').options.length,
        estimate: sel.options[sel.selectedIndex].text,
        title: rows[1].querySelectorAll('td')[2].innerText.trim(),
      }
    })()`)
    check('one template is left', afterDel.options, 1)
    // The estimate pointed at the deleted one, so it must have fallen back
    // rather than being left printing nothing.
    ok('the estimate fell back to a template that exists',
      afterDel.estimate === 'Default', afterDel.estimate)
    ok('and shows its own title again', /ESTIMATE/.test(afterDel.title), afterDel.title)

    const lastDel = await js(`(() => {
      const del = [...document.querySelectorAll('.card button')].find(b => /^Delete/i.test(b.textContent.trim()))
      return del ? del.disabled : null
    })()`)
    check('the last template cannot be deleted', lastDel, true)

    head('6. Saving, and reading it back')
    await js(`[...document.querySelectorAll('.sticky-actions button')].find(b => /Save Templates/i.test(b.textContent)).click()`)
    await new Promise((r) => setTimeout(r, 600))
    const saved = await js(`window.api.settings.all().then(s => ({
      hasTemplates: !!s.invoice_templates,
      count: s.invoice_templates ? JSON.parse(s.invoice_templates).templates.length : 0,
      assigned: s.invoice_templates ? JSON.parse(s.invoice_templates).assigned : null,
      legacy: !!s.invoice_config,
    }))`)
    ok('the templates were stored', saved.hasTemplates)
    check('one template is stored', saved.count, 1)
    check('every bill type points at it', [...new Set(Object.values(saved.assigned))].length, 1)
    // The old single-design key is kept in step, so a downgrade or an older
    // report still sees a real design rather than nothing.
    ok('the legacy design was kept in step', saved.legacy === true)

    head('7. Re-opening the tab shows what was saved')
    await js(`[...document.querySelectorAll('.tab')].find(b => /Shop Details|Company/i.test(b.textContent)).click()`)
    await new Promise((r) => setTimeout(r, 300))
    await js(`[...document.querySelectorAll('.tab')].find(b => /Invoice Design/i.test(b.textContent)).click()`)
    await new Promise((r) => setTimeout(r, 700))
    const reopened = await js(`(() => {
      const rows = [...document.querySelectorAll('table:has([aria-label^="Template for"]) tbody tr')]
      return {
        types: rows.length,
        title: rows[1] ? rows[1].querySelectorAll('td')[2].innerText.trim() : null,
        select: rows[1] ? (s => s.options[s.selectedIndex].text)(rows[1].querySelector('select')) : null,
      }
    })()`)
    check('all four bill types are back', reopened.types, 4)
    ok('the estimate title survived the round trip', /^ESTIMATE/.test(reopened.title), reopened.title)
    check('and its assignment', reopened.select, 'Default')

    check('no console errors on the whole screen', errors.length, 0)
    if (errors.length) errors.slice(0, 5).forEach((e) => console.log('     ' + e))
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
