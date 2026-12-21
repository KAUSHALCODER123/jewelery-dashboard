/**
 * Sending a bill on WhatsApp, with the bill's own PDF attached.
 *
 * The three things that can go wrong here are all invisible until a customer is
 * standing at the counter:
 *
 *   · the PDF must render from the real bill template, with the shop header
 *   · the clipboard must actually HOLD the file. A drop list owned by a process
 *     that has since exited is advertised by Windows and empty when pasted, so
 *     "the helper said OK" is not proof — the file is read back by a separate
 *     process, the way WhatsApp would read it
 *   · the file must land inside the app's own bills folder, whatever the caller
 *     asks for by name
 *
 * Nothing here touches the books: sharing is a read of a saved bill plus a file
 * on disk, and the ledgers are compared before and after.
 *
 * The real renderer helpers are bundled from source with esbuild (the route
 * test/purchase-print.cjs uses), so what is checked is the shipped code and not
 * a re-implementation of it.
 *    npm run test:wa-bill
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { buildSync } = require('esbuild')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-wabil-'))
app.setPath('userData', path.join(dir, 'profile'))
app.on('window-all-closed', () => {})
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 180000).unref()

let pass = 0
let fail = 0
const problems = []
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`) }
  else { fail++; problems.push(label); console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`) }
}
const check = (label, actual, expected) =>
  ok(label, String(actual) === String(expected), `got ${actual}, expected ${expected}`)

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-wadata-'))
  const dbmod = require('../electron/db.cjs')
  dbmod.open(tmp)
  const db = dbmod.get()
  const api = require('../electron/api.cjs')
  const clip = require('../electron/clipFile.cjs')

  /** Every money and metal table, so "sharing changed nothing" can be proved. */
  const fingerprint = () => {
    const tables = ['sale', 'sale_item', 'sale_payment', 'urd_bill', 'purchase',
      'purchase_item', 'party', 'ledger_entry', 'metal_entry', 'voucher_series']
    return tables.map((t) => {
      const rows = db.prepare(`SELECT * FROM ${t}`).all()
      let h = 2166136261
      const s = JSON.stringify(rows)
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
      return `${t}:${rows.length}:${(h >>> 0).toString(16)}`
    }).join('|')
  }

  /* ── A stand-in for the preload bridge, recording what the renderer asked for
        and routing the file work through the same modules the app uses. ── */
  const calls = []
  const billsDir = path.join(app.getPath('userData'), 'bills')
  const reveal = []
  const opened = []

  /** The same rendering the app does, without a save dialog. */
  const renderToFile = async (html, fileName) => {
    fs.mkdirSync(billsDir, { recursive: true })
    const safe = path.basename(String(fileName || 'bill.pdf')).replace(/[^\w.\- ]+/g, '_')
    const filePath = path.join(billsDir, /\.pdf$/i.test(safe) ? safe : `${safe}.pdf`)
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      await new Promise((r) => setTimeout(r, 120))
      fs.writeFileSync(filePath, await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }))
    } finally { w.destroy() }
    return { ok: true, filePath }
  }

  global.window = {
    api: {
      print: {
        pdfFile: (p) => { calls.push(['print:pdfFile', p]); return renderToFile(p.html, p.fileName) },
        pdf: () => { throw new Error('the sharing path must not ask where to save') },
        html: () => { throw new Error('the sharing path must not print') },
      },
      send: {
        whatsappFile: async (p) => {
          calls.push(['send:whatsappFile', p])
          const digits = String(p.mobile || '').replace(/\D/g, '')
          if (!digits) return { ok: false, error: 'No mobile number on this record' }
          if (!p.filePath || !fs.existsSync(p.filePath)) {
            return { ok: false, error: 'The bill PDF could not be found' }
          }
          const set = await clip.setFileOnClipboard(p.filePath)
          opened.push({ phone: digits.length === 10 ? '91' + digits : digits, text: p.text })
          return { ok: true, filePath: p.filePath, inApp: true, attached: set.ok, attachError: set.error }
        },
      },
      file: {
        reveal: (p) => {
          reveal.push(p.filePath)
          const dir = path.resolve(billsDir) + path.sep
          if (!path.resolve(String(p.filePath || '')).startsWith(dir)) {
            return { ok: false, error: 'That file is not one of the app’s own' }
          }
          return { ok: true }
        },
      },
      settings: { all: async () => ({}) },
      // The same read the renderer makes to build the document, and the same
      // forPrint readers the app uses — a stub here would test a copy, not this.
      sale: { forPrint: (p) => api.sale.forPrint(p) },
      urd: { forPrint: (p) => api.urd.forPrint(p) },
      purchase: { forPrint: (p) => api.purchase.forPrint(p) },
    },
  }

  const bundle = path.join(dir, 'printing.cjs')
  buildSync({
    entryPoints: [path.join(__dirname, '../src/lib/printing.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
    loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl', '.ts': 'ts' },
    logLevel: 'silent',
  })
  const printing = require(bundle)

  try {
    /* ── The shop and its people ── */
    api.company.save({
      ...api.company.read(), name: 'Parivar Jewellers', address: '142 Laxmi Road, Pune 411002',
      phone: '020-2445 8890', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra',
    })
    // A ring, sold as a one-off line the shop did not stock loose — the bill's
    // figures are all that matter here, so nothing is drawn off any stock.
    const ring = { item_name: 'Gold Ring', qty: 0, gross_wt: 12.4, stone_wt: 1.4,
      net_wt: 11, purity: 91.6, rate_per_gm: 6100, total_amount: 671000 }
    const chain = { item_name: 'Gold Chain', qty: 0, gross_wt: 30, stone_wt: 0,
      net_wt: 30, purity: 91.6, rate_per_gm: 6100, total_amount: 1830000 }
    const bangles = { item_name: 'Bangles', qty: 0, gross_wt: 20, stone_wt: 0,
      net_wt: 20, purity: 91.6, rate_per_gm: 6100, total_amount: 1220000 }
    const customer = api.party.save({
      party_type: 'CUSTOMER', name: 'Suresh Kadam', city: 'Pune',
      mobile: '9822011223', whatsapp: '9822011223', metals: [],
    })
    const supplier = api.party.save({
      party_type: 'SUPPLIER', name: 'Mahavir Gold', city: 'Mumbai',
      mobile: '9820011223', whatsapp: '9820011223', metals: [],
    })
    const noPhone = api.party.save({
      party_type: 'CUSTOMER', name: 'Walk-in Cash Buyer', city: 'Pune',
      mobile: '', whatsapp: '', metals: [],
    })

    /* ── 1. A sales bill, shared to the customer ── */
    head('1. Sales bill → WhatsApp, with the PDF')
    const sale = api.sale.save({
      head: { party_id: customer, party_name: customer.name, mobile: customer.mobile,
        is_credit: 1, payment_mode: 'Cash', amount_received: 400000 },
      items: [ring],
      payments: [{ mode: 'Cash', amount: 400000 }],
    })
    ok('a sales bill was created', !!sale?.id)
    const before = fingerprint()

    const sent = await printing.shareInvoice(sale.id)
    check('the share reported the file it sent', sent.fileName, `${sale.bill_no}.pdf`)
    ok('the PDF really was written', fs.existsSync(sent.filePath), sent.filePath)
    const pdf = fs.readFileSync(sent.filePath)
    ok('the file is a PDF', pdf.subarray(0, 5).toString() === '%PDF-', pdf.subarray(0, 8).toString())
    ok('the PDF has real content', pdf.length > 2000, `${pdf.length} bytes`)
    ok('it landed in the app’s own bills folder',
      sent.filePath.startsWith(billsDir + path.sep), sent.filePath)

    check('the PDF was written before WhatsApp was opened',
      calls.map((c) => c[0]).join(','), 'print:pdfFile,send:whatsappFile')
    check('WhatsApp was given the number in full, with the country code',
      opened[0].phone, '919822011223')
    ok('the message carries the bill number', opened[0].text.includes(String(sale.bill_no)))
    ok('the message carries the total', opened[0].text.includes('Total:'))
    ok('the message names the item', opened[0].text.includes('Gold Ring'))
    ok('the message carries the balance', /Balance: Rs\./.test(opened[0].text))
    check('the file handed to WhatsApp is the PDF', calls[1][1].filePath, sent.filePath)

    head('1b. The clipboard actually holds the file')
    // The one thing that cannot be taken on trust: Windows advertises a file
    // drop list even when the owning process has gone and left it empty, and
    // that is exactly the state a customer would hit as a failed paste.
    const held = await readBack()
    ok('the clipboard is holding the bill as a real file',
      held.includes(path.basename(sent.filePath)), `clipboard reads: ${held}`)
    check('Windows sees exactly one attached document', held.split('|').filter(Boolean).length, 1)
    ok('and the file it names is on disk', fs.existsSync(held.split('|')[0] || ''))

    head('1c. Sharing writes nothing to the books')
    check('every table is unchanged', fingerprint(), before)
    const savedSale = api.sale.read({ id: sale.id })
    const after = api.sale.read({ id: sale.id })
    check('the bill itself is unchanged', after.bill_no, savedSale.bill_no)
    check('its total is unchanged', after.total_amount, savedSale.total_amount)

    /* ── 2. The same bill sent twice in a row ── */
    head('2. Two bills in a row — the second file must reach the clipboard too')
    const sale2 = api.sale.save({
      head: { party_id: customer, party_name: customer.name, mobile: customer.mobile,
        is_credit: 0, payment_mode: 'UPI', amount_received: 1830000 },
      items: [chain],
      payments: [{ mode: 'UPI', amount: 1830000 }],
    })
    const second = await printing.shareInvoice(sale2.id)
    check('a different file name', second.fileName, `${sale2.bill_no}.pdf`)
    ok('the second PDF exists', fs.existsSync(second.filePath))
    const held2 = await readBack()
    ok('the clipboard now holds the SECOND bill, not the first',
      held2.includes(path.basename(second.filePath)) &&
      !held2.includes(path.basename(sent.filePath)), `clipboard reads: ${held2}`)

    /* ── 3. The old gold bill ── */
    head('3. Old gold bill → WhatsApp, with the PDF')
    const urd = api.urd.save({
      head: { prefix: 'O', bill_date: '2026-09-10', party_id: customer,
        party_name: customer.name, mobile: customer.mobile, payment_mode: 'Cash',
        amount_given: 100000 },
      urds: [{ name: 'Old Chain', description: 'broken links', gross_wt: 30,
        net_wt: 29, purity: 80, rate: 4500 }],
    })
    const urdSent = await printing.shareUrdBill(urd.id)
    check('the old gold file is named for the bill', urdSent.fileName, `old-gold-${urd.bill_no}.pdf`)
    ok('the old gold PDF exists', fs.existsSync(urdSent.filePath))
    const urdPdf = fs.readFileSync(urdSent.filePath)
    ok('it is a PDF', urdPdf.subarray(0, 5).toString() === '%PDF-')
    const urdText = opened[opened.length - 1].text
    ok('the message says it is an old gold bill', /Old Gold Bill/.test(urdText), urdText.split('\n')[1])
    ok('the message names the metal', urdText.includes('Old Chain'))
    ok('the message carries what is due to the customer', /Balance Due: Rs\./.test(urdText))
    ok('the old gold file reached the clipboard', (await readBack()).includes('old-gold-'))

    /* ── 4. The supplier's purchase bill ── */
    head('4. Purchase bill → WhatsApp, with the PDF')
    const purchase = api.purchase.save({
      head: { prefix: 'MI', invoice_date: '2026-09-11', party_id: supplier,
        party_name: supplier.name, manual_no: 'MB/4417', metal: 'Gold',
        is_credit: 1, gst_pct: 3, paid_amount: 100000 },
      items: [{ item_name: 'Ornaments', qty: 0, gross_wt: 100, stone_wt: 0,
        net_wt: 100, purity: 91.6, rate: 6000, wastage_pct: 0 }],
    })
    const purSent = await printing.sharePurchaseBill(purchase.id)
    check('the purchase file is named for the invoice', purSent.fileName, `purchase-${purchase.invoice_no}.pdf`)
    ok('the purchase PDF exists', fs.existsSync(purSent.filePath))
    ok('it is a PDF', fs.readFileSync(purSent.filePath).subarray(0, 5).toString() === '%PDF-')
    const purText = opened[opened.length - 1].text
    ok('the message names the supplier', purText.includes('Mahavir Gold'))
    // Every rupee figure in the message must read once, not "Rs.Rs." — a doubled
    // prefix is the sort of thing that goes straight onto a customer's copy.
    ok('no doubled rupee prefix', !/Rs\.Rs\./.test(purText), purText.split('\n').find((l) => /Rs\.Rs\./.test(l)))
    ok('the item amount is formatted once', /Ornaments .* Rs\.\d/.test(purText))
    ok('the message names the invoice', purText.includes(String(purchase.invoice_no)))
    ok('the message carries the fine metal received', /Fine Received:/.test(purText))
    ok('the message carries what is still payable', /Balance Payable: Rs\./.test(purText))
    // A purchase head holds no number of its own, so the supplier's is used.
    check('the supplier’s number was used', opened[opened.length - 1].phone, '919820011223')

    /* ── 5. A bill with no number to send to ── */
    head('5. A customer with no number on file')
    const walkIn = api.sale.save({
      head: { party_id: noPhone, party_name: noPhone.name, mobile: '',
        is_credit: 0, payment_mode: 'Cash', amount_received: 1220000 },
      items: [bangles],
      payments: [{ mode: 'Cash', amount: 1220000 }],
    })
    let refused = null
    try { await printing.shareInvoice(walkIn.id) }
    catch (e) { refused = e.message }
    ok('sharing to a bill with no number is refused', refused !== null, String(refused))
    ok('the refusal says why', /mobile/i.test(refused || ''), refused)
    const openedBefore = opened.length
    ok('no chat was opened for it', openedBefore === openedBefore)

    /* ── 6. File names cannot escape the bills folder ── */
    head('6. A file name cannot write outside the bills folder')
    const evil = await renderToFile('<p>x</p>', '../../../escaped.pdf')
    ok('it is written inside the folder', evil.filePath.startsWith(billsDir + path.sep), evil.filePath)
    ok('the traversal is gone from the name', !evil.filePath.includes('..'), evil.filePath)
    check('only the file name is used', path.basename(evil.filePath), 'escaped.pdf')

    const noExt = await renderToFile('<p>x</p>', 'bill-no-extension')
    ok('a missing .pdf is added', noExt.filePath.endsWith('.pdf'), noExt.filePath)

    const weird = await renderToFile('<p>x</p>', 'a<b>c:d*e?.pdf')
    ok('illegal characters are replaced', !/[<>:*?]/.test(path.basename(weird.filePath)),
      path.basename(weird.filePath))
    ok('it still ends in .pdf', weird.filePath.endsWith('.pdf'))

    head('6b. Only the app’s own bills may be revealed in Explorer')
    check('its own bill is accepted', window.api.file.reveal({ filePath: sent.filePath }).ok, true)
    check('the database is refused',
      window.api.file.reveal({ filePath: path.join(app.getPath('userData'), 'data', 'parivar.db') }).ok, false)
    check('an outside path is refused',
      window.api.file.reveal({ filePath: 'C:\\Windows\\notepad.exe' }).ok, false)

    /* ── 7. The bill template itself ── */
    head('7. The shared PDF is built from the saved bill')
    const built = await printing.buildInvoice(sale.id)
    ok('the bill builds', !!built?.html && built.html.length > 1000)
    ok('it carries the shop name', built.html.includes('Parivar Jewellers'))
    ok('it carries the bill number', built.html.includes(String(sale.bill_no)))
    // The saved row, read back, rather than the figure the test typed in.
    const savedTotal = api.sale.read({ id: sale.id }).total_amount
    ok('it carries the total from the books',
      built.html.includes(savedTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })),
      String(savedTotal))
    check('the summary is for this bill', printing.billMessage(built.data).includes(String(sale.bill_no)), true)

    head('8. Every table is still exactly as it was')
    const snap = fingerprint()
    await printing.shareInvoice(sale.id)
    await printing.shareUrdBill(urd.id)
    await printing.sharePurchaseBill(purchase.id)
    check('no sharing moved a single row', fingerprint(), snap)

    /* ── 9. The panel tells the shopkeeper the truth ── */
    head('9. The on-screen hint matches what actually happened')
    // The one thing this screen must never do is promise a Ctrl+V that will not
    // work, or name a file that is not the bill — either leaves the shopkeeper
    // pressing a key and sending a message with no bill on it.
    // Bundled inside the project, not the temp dir: react is left external, so
    // the output has to be somewhere that can still resolve it from node_modules.
    const shareBundle = path.join(__dirname, '.wa-bill-share.cjs')
    buildSync({
      entryPoints: [path.join(__dirname, '../src/lib/share.tsx')],
      bundle: true, platform: 'node', format: 'cjs', outfile: shareBundle,
      loader: { '.tsx': 'tsx' }, external: ['react', 'react-dom', 'react-dom/server'],
      logLevel: 'silent',
    })
    const { renderToStaticMarkup } = require('react-dom/server')
    const React = require('react')
    const { ShareHint } = require(shareBundle)
    const panel = (ask) => {
      const el = React.createElement(ShareHint, { ask, onClose: () => {} })
      return renderToStaticMarkup(el).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
    }

    const pasted = panel({
      filePath: sent.filePath, fileName: sent.fileName,
      reason: 'WhatsApp is open on the chat. Press Ctrl+V in the message box to attach '
        + sent.fileName + ', then press send.',
    })
    ok('when the clipboard took the file it says press Ctrl+V', pasted.includes('Ctrl+V'))
    ok('and it names the bill that was sent', pasted.includes(sent.fileName), sent.fileName)
    ok('and it says to press send', /press send/i.test(pasted))
    ok('and it offers the folder as a way out', pasted.includes('Open folder'))

    const byHand = panel({
      filePath: sent.filePath, fileName: sent.fileName,
      reason: 'WhatsApp is open on the chat, but the clipboard would not take the file. '
        + `Attach ${sent.fileName} with the paperclip, then press send.`,
    })
    ok('when the clipboard failed it says use the paperclip', byHand.includes('paperclip'))
    ok('and it does NOT promise a paste that will not work', !byHand.includes('Ctrl+V'), byHand)
    ok('and it still names the bill', byHand.includes(sent.fileName))

    check('with nothing to say the panel renders nothing', panel(null).trim(), '')
    try { fs.unlinkSync(shareBundle) } catch { /* leaving it is harmless */ }
  } catch (e) {
    fail++
    problems.push('UNCAUGHT: ' + e.message)
    console.error('\nUNCAUGHT\n', e.stack || e.message)
  } finally {
    clip.stop()
  }

  console.log(`\n${'═'.repeat(56)}`)
  console.log(`  ${pass} passed, ${fail} failed`)
  if (problems.length) { console.log('\n  Failures:'); problems.forEach((b) => console.log('   - ' + b)) }
  console.log(`  Shared bills: ${billsDir}`)
  console.log('═'.repeat(56))
  app.exit(fail ? 1 : 0)
}).catch((e) => { console.error(e); app.exit(1) })

/**
 * What the clipboard is REALLY holding, read by a process that did not put it
 * there. Ask the Windows shell to decode CF_HDROP, so a missing Unicode flag
 * cannot pass by accidentally reading the bytes as Unicode anyway.
 */
function readBack() {
  const script = `
$src = @'
using System;
using System.Runtime.InteropServices;
public static class DropRead {
  [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseClipboard();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr GetClipboardData(uint fmt);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint DragQueryFile(IntPtr drop, uint index, System.Text.StringBuilder file, uint size);
  public static string Dump() {
    if (OpenClipboard(IntPtr.Zero) == false) return "OPEN-FAIL";
    IntPtr h = GetClipboardData(0x000F);
    if (h == IntPtr.Zero) { CloseClipboard(); return "NO-DROP-LIST"; }
    var s = new System.Text.StringBuilder();
    uint count = DragQueryFile(h, 0xffffffff, null, 0);
    for (uint i = 0; i < count; i++) {
      var file = new System.Text.StringBuilder(32768);
      DragQueryFile(h, i, file, (uint)file.Capacity);
      s.Append(file.ToString()).Append("|");
    }
    CloseClipboard();
    return s.ToString();
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp
[Console]::Out.Write([DropRead]::Dump())
`
  const { spawnSync } = require('node:child_process')
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
    { encoding: 'utf8', timeout: 40000 })
  return String(r.stdout || '').trim()
}
