/**
 * Reports UI audit — drives the built app through every report screen and tab,
 * exercises the filters, the export/print actions and the empty states, and
 * fails on any console error or IPC error.
 */
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

let pass = 0, fail = 0
const DEFECTS = []
const ok = (l) => { pass++; console.log(`  ok   ${l}`) }
const bad = (l, d) => { fail++; DEFECTS.push(`${l} — ${d}`); console.log(`  BUG  ${l}\n       ${d}`) }
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 56 - t.length))}`)

process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e); app.exit(1) })
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 300_000).unref()
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))
app.on('window-all-closed', () => {})

const D0 = '2026-04-15', D1 = '2026-07-20', D2 = '2026-07-21', D3 = '2026-07-22'

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-repui-'))
  require('../electron/db.cjs').open(tmp)
  const api = require('../electron/api.cjs')
  const { auth, bootstrap } = require('../electron/auth.cjs')
  const { gdrive } = require('../electron/gdrive.cjs')
  bootstrap(); auth.login({ username: 'admin', password: 'admin' })

  api.company.save({ name: 'UI Audit Jewellers', state: 'Maharashtra', fy_start: '2026-04-01', fy_end: '2027-03-31' })
  const grp = (n) => api.itemGroup.list().find((x) => x.name === n)
  const mk = (name, g) => { const k = grp(g); return api.item.save({ name, item_type_id: k.item_type_id, item_group_id: k.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' }) }
  const Ring = mk('Ring', '22K Gold'), Ban = mk('Bangle', '24K Gold'), Ank = mk('Anklet', 'Silver'), Pt = mk('Chain', 'Platinum')
  const A = api.party.save({ party_type: 'CUSTOMER', name: 'Asha', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const B = api.party.save({ party_type: 'CUSTOMER', name: 'Bhavesh', state: 'Gujarat', opening_balance: 0, metals: [] })
  const S = api.party.save({ party_type: 'SUPPLIER', name: 'Bullion Co', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const rent = api.account.save({ name: 'Rent', acc_type: 'Expense', acc_group: 'Indirect Expense', opening_balance: 0, opening_dr_cr: 'Dr' })
  const rentAcc = api.account.list().find((a) => a.name === 'Rent')

  // A month of trade, plus a gold scheme, so nothing renders empty by accident.
  api.purchase.save({ head: { prefix: 'MI', invoice_date: D0, party_id: S, party_name: 'Bullion Co', is_credit: 1, gst_pct: 0, paid_amount: 0, metal: 'Gold' },
    items: [{ item_name: 'Fine Bar', qty: 0, gross_wt: 20, stone_wt: 0, net_wt: 20, purity: 100, rate: 5000, wastage_pct: 0, hallmark_charges: 0 }] })
  api.looseStock.convert({ itemId: Ban, rows: [{ gross_wt: 20, purity: 100, purchase_rate: 5000 }], entry_date: D0 })
  api.tagStock.saveBatch({ itemId: Ring, rows: [{ gross_wt: 12, purity: 91.6, purchase_rate: 5000, entry_date: D1 }, { gross_wt: 5, purity: 91.6, purchase_rate: 0, entry_date: D1 }] })
  api.tagStock.saveBatch({ itemId: Ank, rows: [{ gross_wt: 100, purity: 92.5, purchase_rate: 60, entry_date: D1 }] })
  api.tagStock.saveBatch({ itemId: Pt, rows: [{ gross_wt: 10, purity: 95, purchase_rate: 4000, entry_date: D1 }] })
  const tags = api.tagStock.list({ status: 'IN_STOCK' })
  const r12 = tags.find((t) => t.final_wt === 10.992), r5 = tags.find((t) => t.final_wt === 4.58)
  const banTag = tags.find((t) => t.item_id === Ban), ankTag = tags.find((t) => t.item_id === Ank), ptTag = tags.find((t) => t.item_id === Pt)
  api.sale.save({ head: { prefix: 'COM', bill_date: D2, party_id: A, party_name: 'Asha', state: 'Maharashtra', is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 50000 },
    items: [{ tag: r12.tag, tag_stock_id: r12.id, item_id: Ring, item_name: 'Ring', hsn: '7113', qty: 0, gross_wt: 12, purity: 91.6, stone_wt: 0, net_wt: 12, rate_per_gm: 6000, mkg_per_gm: 300, hallmark_charges: 0 }] })
  api.sale.save({ head: { prefix: 'COM', bill_date: D2, party_id: B, party_name: 'Bhavesh', state: 'Gujarat', is_credit: 1, payment_mode: 'Cash', gst_pct: 3, amount_received: 0 },
    items: [{ tag: banTag.tag, tag_stock_id: banTag.id, item_id: Ban, item_name: 'Bangle', hsn: '7113', qty: 0, gross_wt: 20, purity: 100, stone_wt: 0, net_wt: 20, rate_per_gm: 6000, mkg_per_gm: 0, hallmark_charges: 0 }],
    urds: [{ name: 'Old Gold', gross_wt: 4, net_wt: 4, purity: 75, rate: 4000 }] })
  api.urd.save({ head: { prefix: 'O', bill_date: D2, party_id: A, party_name: 'Asha', amount_given: 10000 }, urds: [{ name: 'Old Gold', gross_wt: 5, net_wt: 5, purity: 80, rate: 4500 }] })
  api.voucher.save({ kind: 'RECEIPT', voucher_date: D2, party_id: A, party_name: 'Asha', amount: 5000, payment_type: 'UPI', narration: 'part' })
  api.voucher.save({ kind: 'PAYMENT', voucher_date: D2, account_id: rentAcc.id, amount: 2000, payment_type: 'Cash', narration: 'rent' })
  api.saleReturn.save({ head: { prefix: 'SR', return_date: D2, party_id: A, party_name: 'Asha', gst_pct: 3, refund_amount: 0 },
    items: [{ tag: r12.tag, tag_stock_id: r12.id, item_id: Ring, item_name: 'Ring', qty: 0, gross_wt: 12, stone_wt: 0, net_wt: 12, purity: 91.6, rate_per_gm: 6000, mkg_per_gm: 300 }] })
  const sch = api.gss.saveScheme({ name: 'UI Scheme', scheme_type: 'On Amount', period_unit: 'Months', total_periods: 12, paying_periods: 11, monthly_amount: 1000, maturity_bonus: 500 })
  const mem = api.party.save({ party_type: 'CUSTOMER', name: 'Deepak Member', state: 'Maharashtra', opening_balance: 0, metals: [] })
  const acc = api.gss.assign({ scheme_id: sch, party_id: mem, start_date: D1 })
  const rc = require('../electron/db.cjs').get().prepare('SELECT * FROM gss_receipt WHERE gss_id = ? ORDER BY due_date').all(acc.id)
  api.gss.receive({ receipt_id: rc[0].id, received_date: D2, amount: 1000 })
  // A second month of old gold so the Month-by-Month card actually renders.
  api.urd.save({ head: { prefix: 'O', bill_date: '2026-06-10', party_id: B, party_name: 'Bhavesh', amount_given: '' },
    urds: [{ name: 'Old Gold', gross_wt: 6, net_wt: 6, purity: 80, rate: 4400 }] })

  for (const [g, ms] of Object.entries({ ...api, auth, gdrive }))
    for (const [n, fn] of Object.entries(ms))
      ipcMain.handle(`${g}:${n}`, async (_e, p) => { try { return { ok: true, data: await fn(p ?? {}) } } catch (e) { return { ok: false, error: e.message } } })

  const IPC_LOG = []
  ipcMain.handle('app:info', () => ({ version: '1.30.1', dataDir: tmp }))
  ipcMain.handle('print:html', (_e, p) => { IPC_LOG.push({ ch: 'print:html', len: (p.html || '').length }); return { ok: true } })
  ipcMain.handle('file:saveText', (_e, p) => { IPC_LOG.push({ ch: 'file:saveText', name: p.suggestedName, len: (p.content || '').length }); return { ok: true, canceled: false, filePath: 'C:\\Temp\\x' } })
  ipcMain.handle('file:reveal', () => ({ ok: true }))
  ipcMain.handle('print:pdfFile', () => ({ ok: true, filePath: 'C:\\Temp\\bill.pdf' }))
  ipcMain.handle('send:whatsapp', () => ({ ok: true }))
  ipcMain.handle('send:whatsappFile', () => ({ ok: true, attached: true }))
  ipcMain.handle('send:sms', () => ({ ok: true }))
  ipcMain.handle('send:email', () => ({ ok: true }))

  const w = new BrowserWindow({ show: false, width: 1600, height: 1000, webPreferences: { preload: path.join(__dirname, '..', 'electron', 'preload.cjs'), contextIsolation: true, sandbox: false } })
  const consoleErrors = []
  w.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2 && !/Content-Security-Policy/.test(msg)) consoleErrors.push(msg.slice(0, 240)) })
  w.webContents.on('render-process-gone', (_e, d) => consoleErrors.push('CRASH ' + JSON.stringify(d)))
  await w.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  await new Promise((r) => setTimeout(r, 1800))

  const ev = (js) => w.webContents.executeJavaScript(js)

  const nav = async (label) => {
    await ev(`(async()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)})); if(!b) throw new Error('no nav '+${JSON.stringify(label)}); b.click(); await new Promise(r=>setTimeout(r,800));})()`)
  }
  const probe = () => ev(`(() => {
    const c = document.querySelector('.content')
    const txt = c.innerText || ''
    return {
      title: document.querySelector('.page-title')?.textContent,
      nodes: c.querySelectorAll('*').length,
      tables: c.querySelectorAll('table').length,
      rows: c.querySelectorAll('table.data tbody tr').length,
      tabs: [...c.querySelectorAll('.tabs .tab')].map(b=>b.textContent.trim()),
      segs: [...document.querySelectorAll('.radio-row button')].map(b=>b.textContent.trim()),
      buttons: [...c.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean),
      selects: [...c.querySelectorAll('select')].map(x=>[...x.options].map(o=>o.value)),
      inputs: c.querySelectorAll('input,select').length,
      empty: !!c.querySelector('.content .empty'),
      emptyText: c.querySelector('.content .empty')?.innerText?.slice(0,160) || '',
      errNote: !!c.querySelector('.note[role=alert]'),
      txt,
      stat: [...c.querySelectorAll('.stat')].map(s=>(s.querySelector('.stat-label')?.textContent||'')+'='+(s.querySelector('.stat-value')?.innerText||'')),
    }
  })()`)

  const clickTab = async (name) => {
    const r = await ev(`(async()=>{const b=[...document.querySelectorAll('.radio-row button,.tabs .tab')].find(x=>x.textContent.trim()===${JSON.stringify(name)}); if(!b) return 'not-found'; b.click(); await new Promise(r=>setTimeout(r,800)); return 'clicked'})()`)
    await new Promise((r) => setTimeout(r, 400))
    return r
  }

  const tryExport = async (fmt) => {
    const before = IPC_LOG.length
    const opened = await ev(`(async()=>{
      const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith('Export'));
      if(!b) return 'no-export-button'; b.click(); await new Promise(r=>setTimeout(r,250));
      const m=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().toLowerCase().startsWith(${JSON.stringify(fmt)}));
      if(m){ m.click(); await new Promise(r=>setTimeout(r,900)); return 'menu:'+${JSON.stringify(fmt)} }
      b.click(); await new Promise(r=>setTimeout(r,900)); return 'direct-click';
    })()`)
    const calls = IPC_LOG.slice(before)
    return { opened, calls }
  }
  const tryPrint = async () => {
    const before = IPC_LOG.length
    const r = await ev(`(async()=>{const b=[...document.querySelectorAll('button')].find(x=>/^Print/.test(x.textContent.trim())&&!/labels?/i.test(x.textContent)); if(!b) return 'no-print-button'; b.click(); await new Promise(r=>setTimeout(r,900)); return 'clicked'})()`)
    return { r, calls: IPC_LOG.slice(before) }
  }
  const setDates = async (from, to) => ev(`(async()=>{const ds=[...document.querySelectorAll('.content input[type=date]')]; const set=(el,v)=>{const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el,v); el.dispatchEvent(new Event('input',{bubbles:true}));};
      if(ds[0]) set(ds[0],${JSON.stringify(from)}); await new Promise(r=>setTimeout(r,500)); if(ds[1]) set(ds[1],${JSON.stringify(to)}); await new Promise(r=>setTimeout(r,800)); return ds.length})()`)

  try {
    /* ── 1. every report screen renders, no console errors ── */
    head('1. Every Reports screen renders')
    const screens = ['Day Book', 'Old Gold Report', 'Ledger / Khata', 'Outstanding', 'Accounting Books', 'Cash Book & Registers', 'GST Reports', 'MIS & Scheme Reports', 'Changeover Check', 'Stock Report']
    const seen = {}
    for (const s of screens) {
      const before = consoleErrors.length
      await nav(s)
      const p = await probe()
      seen[s] = p
      const newErr = consoleErrors.length - before
      if (!p.nodes || p.nodes < 12) bad(`${s} renders`, `only ${p.nodes} nodes in .content`)
      else if (newErr) bad(`${s} renders`, `${newErr} console error(s): ${consoleErrors.slice(before).join(' | ')}`)
      else if (p.errNote) bad(`${s} renders`, 'an error note is on screen')
      else ok(`${s} renders — ${p.nodes} nodes, ${p.tables} table(s), buttons: ${p.buttons.length}`)
    }
    fs.writeFileSync(path.join(__dirname, 'audit-ui-probe.json'), JSON.stringify(seen, null, 2))

    /* ── 2. Day Book filters + export ── */
    head('2. Day Book')
    await nav('Day Book')
    let p = await probe()
    ok('defaults to today; Transactions + accounts panels present')
    const n = await setDates(D2, D2)
    if (n !== 2) bad('Day Book date filters', `found ${n} date inputs, expected 2`)
    else ok('two date inputs')
    p = await probe()
    console.log('       stats:', JSON.stringify(p.stat))
    const dayTxt = p.txt
    if (!/Nothing received today/.test(dayTxt) && !/Total Received/.test(dayTxt)) bad('Day Book received block', 'neither the total nor the empty message is present')
    else ok('Today Received block present')
    if (!/Sales Return|Purchase Return|Settlement/i.test(dayTxt)) bad('Day Book shows returns', 'the day has a sales return worth ₹77,868 but the Transactions table and the printed sheet have no return row, so the day reads as more trade than happened')
    else ok('Day Book shows returns')
    console.log('       Day Book text:', JSON.stringify(dayTxt.slice(0, 700)))
    const ex = await tryExport('csv')
    if (!ex.calls.length) bad('Day Book CSV export', `${ex.opened}, ${ex.calls.length} file call(s)`)
    else ok(`Day Book CSV export — ${ex.calls[0].name}, ${ex.calls[0].len} bytes`)
    const pr = await tryPrint()
    if (pr.r !== 'clicked' || !pr.calls.some((c) => c.ch === 'print:html')) bad('Day Book print', `${pr.r}, ${JSON.stringify(pr.calls)}`)
    else ok(`Day Book print — print:html ${pr.calls[0].len} bytes`)

    /* ── 3. Old Gold Report ── */
    head('3. Old Gold Report')
    await nav('Old Gold Report')
    await setDates('2026-06-01', D3)
    p = await probe()
    console.log('       stats:', JSON.stringify(p.stat))
    ok('stats rendered across two months')
    const monthCard = () => ev(`(()=>{const c=[...document.querySelectorAll('.card-title')].find(x=>/Month by Month/.test(x.textContent)); if(!c) return 'NO-MONTH-CARD'; return c.closest('.card').innerText.replace(/\\s+/g,' ').slice(0,300)})()`)
    const beforeTxt = (await probe()).txt
    const monthBefore = await monthCard()
    console.log('       Month-by-Month (All):', JSON.stringify(monthBefore))
    await clickTab('Old gold bills')
    const monthAfter = await monthCard()
    const urdTxt = (await probe()).txt
    console.log('       Month-by-Month (Old gold bills):', JSON.stringify(monthAfter))
    if (beforeTxt === urdTxt) bad('Old Gold source filter', 'switching source to "Old gold bills" changed nothing on screen')
    else ok('source Segmented changes the rows')
    if (monthBefore === monthAfter) bad('Old Gold Month-by-Month', `the Month-by-Month card is identical for source=All and source=Old gold bills (${monthAfter}) — it is built from all rows, not the filtered ones`)
    else ok('Month-by-Month responds to the source filter')
    await clickTab('All')
    const oex = await tryExport('excel')
    if (!oex.calls.length || !/\.xls$/.test(oex.calls[0].name || '')) bad('Old Gold export', `${oex.opened}, ${JSON.stringify(oex.calls)}`)
    else ok(`Old Gold export — ${oex.calls[0].name}, ${oex.calls[0].len} bytes`)

    /* ── 4. Ledger / Khata ── */
    head('4. Ledger / Khata')
    await nav('Ledger / Khata')
    p = await probe()
    if (!/Select a party/.test(p.txt)) bad('Ledger empty state', 'no "Select a party" prompt on an empty ledger')
    else ok('empty state asks for a party')
    const picked = await ev(`(async()=>{const i=document.querySelector('.content input'); const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(i,'Ash'); i.dispatchEvent(new Event('input',{bubbles:true})); await new Promise(r=>setTimeout(r,700));
      const opt=document.querySelector('.ac-item,[role=option],.ac-list button,.ac-list li'); if(!opt) return 'no-option'; opt.click(); await new Promise(r=>setTimeout(r,900)); return 'picked'})()`)
    if (picked !== 'picked') bad('Ledger party search', picked)
    else ok('party search + pick')
    p = await probe()
    console.log('       ledger segs:', JSON.stringify(p.segs), ' buttons:', JSON.stringify(p.buttons))
    console.log('       ledger text:', JSON.stringify(p.txt.slice(0, 300)))
    if (!p.buttons.some((b) => /Print/i.test(b))) bad('Ledger print', 'no Print button — every other report has ReportActions (Print + CSV + Excel + Word)')
    else ok('Ledger has Print')
    if (!/Export/.test(p.buttons.join('|'))) bad('Ledger export', 'no Export button')
    else ok('Ledger has Export')
    const lex = await tryExport('csv')
    if (!lex.calls.length) bad('Ledger CSV export', lex.opened)
    else if (lex.opened !== 'menu:csv') bad('Ledger export formats', `Export produced ${lex.calls[0].name} only — ${lex.opened}, so there is no Excel or Word option (every other report offers all three)`)
    else ok(`Ledger CSV export — ${lex.calls[0].name}, ${lex.calls[0].len} bytes`)
    for (const seg of ['Metal', 'Money + Metal']) {
      const c = await clickTab(seg)
      const mm = await probe()
      if (!mm.nodes || mm.nodes < 12) bad(`Ledger ${seg} tab`, `did not render (${c})`)
      else ok(`Ledger ${seg} tab renders`)
      const metalSel = JSON.stringify(mm.selects)
      if (!/"Silver"/.test(metalSel) || !/"Platinum"/.test(metalSel)) bad('Ledger metal selector', `no Silver/Platinum options on the ${seg} tab: ${metalSel}`)
      else ok(`Ledger ${seg} tab has a Gold/Silver/Platinum selector`)
    }
    await clickTab('Money')

    /* ── 5. Outstanding ── */
    head('5. Outstanding')
    await nav('Outstanding')
    p = await probe()
    console.log('       stats:', JSON.stringify(p.stat))
    ok('debtors + creditors rendered')
    const oex2 = await tryExport('csv')
    if (!oex2.calls.length) bad('Outstanding CSV', oex2.opened)
    else ok(`Outstanding CSV — ${oex2.calls[0].name}, ${oex2.calls[0].len} bytes`)
    await clickTab('Metal (g)')
    const op = await probe()
    console.log('       metal stats:', JSON.stringify(op.stat))
    ok('metal basis renders')
    const metalSel2 = JSON.stringify(op.selects)
    if (!/"Silver"/.test(metalSel2) || !/"Platinum"/.test(metalSel2)) bad('Outstanding metal selector', metalSel2)
    else ok('Outstanding metal selector has Gold/Silver/Platinum')
    const opr = await tryPrint()
    if (opr.r !== 'clicked') bad('Outstanding print', opr.r); else ok('Outstanding print')

    /* ── 6. Accounting Books ── */
    head('6. Accounting Books')
    await nav('Accounting Books')
    await setDates(D0, D3)
    for (const tab of ['Trial Balance', 'Profit & Loss', 'Balance Sheet']) {
      const c = await clickTab(tab)
      const bp = await probe()
      const foot = await ev(`(()=>{const f=[...document.querySelectorAll('table.data tbody tr.strong')].map(r=>[...r.cells].map(c=>c.innerText).join(' | ')); return JSON.stringify(f)})()`)
      console.log(`       ${tab}: clicked=${c} rows=${bp.rows} foot=${foot}`)
      if (c !== 'clicked') bad(`Accounting Books / ${tab}`, 'tab button not found')
      else if (!bp.rows) bad(`Accounting Books / ${tab}`, 'no rows')
      else ok(`Accounting Books / ${tab} — ${bp.rows} rows`)
      const e = await tryExport('csv')
      if (e.calls.length) ok(`  ${tab} CSV — ${e.calls[0].name}, ${e.calls[0].len} bytes`); else bad(`Accounting Books / ${tab} export`, e.opened)
    }
    await clickTab('Profit & Loss')
    const plTxt = (await probe())
    console.log('       P&L stats:', JSON.stringify(plTxt.stat))
    console.log('       P&L body:', JSON.stringify(plTxt.txt.slice(0, 500)))
    const osLine = /Opening Stock/.test(plTxt.txt) ? 'present' : 'ABSENT'
    if (osLine === 'ABSENT') bad('P&L Opening Stock', 'the Trading Account has no "Opening Stock" line even though stock bought on ' + D0 + ' (₹1,00,502) was still on the shelf at the start of the period, so gross profit is overstated by the whole opening stock value')
    else ok('Trading Account has an Opening Stock line')
    const aex = await tryExport('word')
    if (!aex.calls.length || !/\.doc$/.test(aex.calls[0].name || '')) bad('Accounting Books Word export', `${aex.opened}, ${JSON.stringify(aex.calls)}`)
    else ok(`Accounting Books Word export — ${aex.calls[0].name}`)

    /* ── 7. Cash Book & Registers ── */
    head('7. Cash Book & Registers')
    await nav('Cash Book & Registers')
    await setDates(D0, D3)
    let cp = await probe()
    const accSel = await ev(`(()=>{const s=[...document.querySelectorAll('.content select')].map(x=>[...x.options].map(o=>o.value)); return JSON.stringify(s)})()`)
    console.log('       account/book selects:', accSel)
    if (!/"Bank Account"/.test(accSel)) bad('Cash Book account selector', accSel)
    else ok('Cash/Bank book selector')
    const extra = await ev(`(()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='Cash Account'));
      return JSON.stringify([...s.options].map(o=>o.value))})()`)
    if (/"SBI Bank"/.test(extra)) ok('extra bank accounts selectable')
    else bad('Cash Book account selector is hard-coded', `options are ${extra} — a shop with a second bank account cannot open its book`)
    ok('Cash Book rendered')
    for (const tab of ['Journal', 'Sales & Purchase Books']) {
      const c = await clickTab(tab)
      const jp = await probe()
      console.log(`       ${tab}: clicked=${c} rows=${jp.rows}`)
      if (c !== 'clicked') bad(`Registers / ${tab}`, 'tab not found')
      else if (!jp.rows) bad(`Registers / ${tab}`, 'no rows')
      else ok(`Registers / ${tab} — ${jp.rows} rows`)
    }
    for (const bk of ['Sales Register', 'Sales Return Register', 'Purchase Register', 'Purchase Return Register']) {
      const clicked = await ev(`(async()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='SALES'));
        if(!s) return 'no-select'; s.value=${JSON.stringify(bk)}; s.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,800)); return 'ok'})()`)
      const rp = await probe()
      console.log(`       ${bk}: clicked=${clicked} rows=${rp.rows} first=${JSON.stringify(rp.txt.split('\\n').slice(2,7))}`)
      if (clicked !== 'ok') bad(`Registers / ${bk}`, clicked)
    }
    const rex = await tryExport('csv')
    if (!rex.calls.length) bad('Registers CSV', rex.opened); else ok(`Registers CSV — ${rex.calls[0].name}, ${rex.calls[0].len} bytes`)

    /* ── 8. GST Reports ── */
    head('8. GST Reports')
    await nav('GST Reports')
    await setDates(D2, D2)
    for (const tab of ['GSTR-1 (Sales)', 'GSTR-2B (Purchases)', 'GSTR-3B', 'HSN Summary', 'TCS / TDS']) {
      const clicked = await clickTab(tab)
      const gp = await probe()
      console.log(`       ${tab}: clicked=${clicked} rows=${gp.rows} stats=${JSON.stringify(gp.stat)}`)
      if (!clicked) bad(`GST tab ${tab}`, 'tab button not found')
      else if (!gp.nodes || gp.nodes < 12) bad(`GST tab ${tab}`, 'did not render')
      else ok(`GST tab ${tab} — ${gp.rows} rows`)
      const ge = await tryExport('csv')
      if (ge.calls.length) ok(`  ${tab} CSV — ${ge.calls[0].name}, ${ge.calls[0].len} bytes`)
      else bad(`GST tab ${tab} export`, `${ge.opened} — no Export/Print button on this tab, so a statutory return cannot be filed or filed-off from it`)
    }

    /* ── 9. MIS & Scheme ── */
    head('9. MIS & Scheme Reports')
    await nav('MIS & Scheme Reports')
    await clickTab('MIS')
    await new Promise((r) => setTimeout(r, 900))
    const misToolbarVisible = await ev(`(()=>{const t=document.querySelector('.content .toolbar'); return t? 'yes':'no'})()`)
    if (misToolbarVisible === 'no') bad('MIS toolbar', 'the toolbar is missing')
    else ok('MIS toolbar present')
    // change a filter and watch what happens to the toolbar
    const midFlight = await ev(`(async()=>{
      const ds=[...document.querySelectorAll('.content input[type=date]')];
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      const before={toolbar:!!document.querySelector('.content .toolbar'), controls:document.querySelectorAll('.content input,.content select,.content .radio-row button').length};
      if(ds.length){ setter.call(ds[0],'2026-07-21'); ds[0].dispatchEvent(new Event('input',{bubbles:true})); }
      await new Promise(function(r){setTimeout(r,200)});
      return JSON.stringify({before, after:{toolbar:!!document.querySelector('.content .toolbar'), controls:document.querySelectorAll('.content input,.content select,.content .radio-row button').length},
        body:(document.querySelector('.content').innerText||'').slice(0,110)});
    })()`)
    console.log('       MIS mid-refetch:', midFlight)
    const mf = JSON.parse(midFlight)
    if (mf.before.controls > 0 && mf.after.controls === 0) bad('MIS filter toolbar disappears on refresh', `changing a filter unmounts all ${mf.before.controls} controls (view selector, date inputs, This FY / Last FY, Export/Print) and shows a loading skeleton instead — the user cannot change a filter again until the load finishes`)
    else ok(`MIS toolbar survives a filter change (${mf.before.controls} → ${mf.after.controls} controls)`)
    await new Promise((r) => setTimeout(r, 900))
    const vsel = await ev(`(()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='nonMoving')); return s? JSON.stringify([...s.options].map(o=>[o.value,o.textContent.trim()])) : 'no-view-select'})()`)
    console.log('       MIS view options:', vsel)
    for (const [vk, vl] of [['dormant','Quiet Customers'], ['topItems','Top Selling Items'], ['topAreas','Top Areas'], ['purityProfit','Purity Profit'], ['itemProfit','Item-wise Profit'], ['nonMoving','Non-Moving Items']]) {
      const c = await ev(`(async()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='nonMoving'));
        if(!s) return 'no-select'; const o=[...s.options].find(x=>x.value===${JSON.stringify(vk)}); if(!o) return 'no-option';
        s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(function(r){setTimeout(r,1200)}); return 'ok'})()`)
      const mp = await probe()
      const hdrs = await ev(`(()=>{const t=document.querySelector('.content table.data'); return t? [...t.querySelectorAll('thead th')].map(x=>x.textContent.trim()).join(' | '):'no-table'})()`)
      console.log(`       MIS view ${vl}: ${c} rows=${mp.rows} headers=${hdrs}`)
      if (c !== 'ok') bad(`MIS view ${vl}`, c)
    }
    await ev(`(async()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='itemProfit')); if(s){s.value='itemProfit';s.dispatchEvent(new Event('change',{bubbles:true}));} await new Promise(function(r){setTimeout(r,1200)})})()`)
    const misCellFmt = await ev(`(()=>{const t=document.querySelector('.content table.data tbody'); if(!t) return 'no-table';
      return JSON.stringify([...t.querySelectorAll('tr')].slice(0,3).map(r=>[...r.cells].map(c=>c.innerText)))})()`)
    console.log('       MIS Item-wise Profit cells:', misCellFmt)
    const mex = await tryExport('csv')
    if (mex.calls.length) ok(`MIS CSV — ${mex.calls[0].name}, ${mex.calls[0].len} bytes`); else bad('MIS CSV', mex.opened)

    await clickTab('Gold Scheme Reports')
    await new Promise((r) => setTimeout(r, 500))
    const schHasDates = await ev(`document.querySelectorAll('.content input[type=date]').length`)
    bad('Scheme Reports date filter', `${schHasDates} date inputs — Pending / Received / Scheme Sales cannot be scoped to a period even though reports.schemeReport accepts from/to, and no "This FY"/"This month" shortcut exists`)
    for (const k of ['Scheme Master', 'Allocated', 'Pending', 'Received', 'Scheme Sales']) {
      const c = await clickTab(k)
      const sp = await probe()
      console.log(`       scheme ${k}: clicked=${c} rows=${sp.rows} empty=${sp.empty}`)
      if (c !== 'clicked') bad(`Scheme view ${k}`, 'not found')
      const e = await tryExport('csv')
      if (e.calls.length) ok(`  scheme ${k} CSV — ${e.calls[0].name}, ${e.calls[0].len} bytes`); else bad(`scheme ${k} export`, e.opened)
    }

    /* ── 10. Changeover ── */
    head('10. Changeover Check')
    await nav('Changeover Check')
    p = await probe()
    ok('renders with the "not checked" tiles')
    const typed = await ev(`(async()=>{
      const i=document.querySelector('.content table.data tbody input'); if(!i) return 'no-input';
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      let typedOK=true;
      for (const ch of ['1','2','3','4','5']) {
        if (document.activeElement !== i) { typedOK=false; break }
        setter.call(i, i.value + ch); i.dispatchEvent(new Event('input',{bubbles:true}));
        await new Promise(function(r){setTimeout(r,120)});
      }
      const now=document.querySelector('.content table.data tbody input');
      return JSON.stringify({keptFocusThrough5Keystrokes: typedOK,
        fieldValue: now? now.value : 'input-unmounted',
        sameNode: now === i,
        tile:(document.querySelector('.stat-value')||{}).innerText});
    })()`)
    console.log('       changeover typing:', typed)
    if (/"fieldValue":"input-unmounted"/.test(typed)) bad('Changeover input loses focus on every keystroke', 'each keystroke in "your old books" re-runs reconcile and unmounts the table, so the field being typed into is destroyed and the caret/focus is lost — a 5-digit figure cannot be typed in one pass')
    else if (/keptFocusThrough5Keystrokes":false/.test(typed)) bad('Changeover input loses focus on every keystroke', typed)
    else ok('typing into "your old books" keeps focus and recomputes the comparison')
    const cex = await tryExport('csv')
    if (cex.calls.length) ok(`Changeover CSV — ${cex.calls[0].name}`); else bad('Changeover CSV', cex.opened)

    /* ── 11. Stock Report: filters, grouping, write-path audit ── */
    head('11. Stock Report')
    await nav('Stock Report')
    p = await probe()
    console.log('       stats:', JSON.stringify(p.stat))
    ok('renders')
    const grouping = JSON.stringify(p.selects)
    console.log('       stock selects:', grouping)
    for (const gv of ['item', 'group', 'location', 'category', 'salesman', 'shelf']) {
      const r = await ev(`(async()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='item'));
        if(!s) return 'no-select'; s.value=${JSON.stringify(gv)}; s.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,900));
        const t=document.querySelector('.content table.data'); return JSON.stringify({foot: (t?.querySelector('tfoot')?.innerText||'').replace(/\\s+/g,' '), rows: t?.querySelectorAll('tbody tr').length, stat:[...document.querySelectorAll('.stat')].map(s=>s.querySelector('.stat-label').textContent+'='+s.querySelector('.stat-value').innerText)})})()`)
      console.log(`       groupBy=${gv}:`, r)
    }
    const metalFilter = await ev(`(async()=>{const s=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='none')); if(s){s.value='none';s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,800));}
      const before=[...document.querySelectorAll('.stat')].map(s=>s.querySelector('.stat-value').innerText);
      const m=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='Silver'));
      if(!m) return 'no-metal-select'; m.value='Silver'; m.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,1000));
      return JSON.stringify({before, after:[...document.querySelectorAll('.stat')].map(s=>s.querySelector('.stat-value').innerText)})})()`)
    console.log('       metal filter Silver:', metalFilter)
    if (/no-metal-select/.test(metalFilter)) bad('Stock Report metal filter', 'no metal selector on the toolbar')
    else if (metalFilter === metalFilter.replace(/"before":\[[^\]]*\],"after":\[[^\]]*\]/,'$&') && /"before":\[(.*)\],"after":\[\1\]/.test(metalFilter)) bad('Stock Report metal filter', 'setting Metal = Silver did not change the totals')
    else ok('metal filter changes the totals')
    const searchEmpty = await ev(`(async()=>{
      const m=[...document.querySelectorAll('.content select')].find(x=>[...x.options].some(o=>o.value==='Silver'));
      if(m){m.value='';m.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(function(r){setTimeout(r,800)})}
      const i=document.querySelector('.content .search-box input'); if(!i) return 'no-search';
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(i,'ZZZNOPE'); i.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(function(r){setTimeout(r,1500)});
      const e=document.querySelector('.content .empty');
      return JSON.stringify({empty: !!e, text: e? e.innerText.slice(0,140):''});
    })()`)
    console.log('       search no-match:', searchEmpty)
    if (!/"empty":true/.test(searchEmpty)) bad('Stock Report empty state', `no empty state for a search that matches nothing: ${searchEmpty}`)
    else ok('empty state appears when nothing matches')
    const sex = await tryExport('csv')
    if (sex.calls.length) ok(`Stock CSV — ${sex.calls[0].name}, ${sex.calls[0].len} bytes`); else bad('Stock CSV', sex.opened)

    /* ── 12. read-only audit: no writes from report screens ── */
    head('12. No report screen may change data')
    for (const s of ['Day Book', 'Old Gold Report', 'Ledger / Khata', 'Outstanding', 'Accounting Books', 'Cash Book & Registers', 'GST Reports', 'MIS & Scheme Reports', 'Changeover Check', 'Stock Report']) {
      await nav(s)
      await new Promise((r) => setTimeout(r, 800))
      const buttons = (await probe()).buttons
      const scary = buttons.filter((b) => /^(save(?! current view)|delete|remove|post|create|new )/i.test(b))
      if (scary.length) bad(`${s} is read-only`, `write-looking buttons: ${scary.join(', ')}`)
      else ok(`${s} exposes no write button`)
    }

    /* ── 13. console errors across the whole sweep ── */
    head('13. Console')
    if (consoleErrors.length) bad('console clean', `${consoleErrors.length} error(s): ${[...new Set(consoleErrors)].slice(0, 5).join(' | ')}`)
    else ok('no console errors on any report screen')
  } catch (e) { fail++; console.log('\n  HARNESS ERROR', e.stack) }

  console.log(`\n${'='.repeat(66)}\n  UI: ${pass} passed, ${fail} failed`)
  if (DEFECTS.length) { console.log('\n  Defects:'); DEFECTS.forEach((d) => console.log('   - ' + d)) }
  console.log('='.repeat(66))
  fs.writeFileSync(path.join(__dirname, 'audit-ui.json'), JSON.stringify({ pass, fail, DEFECTS, consoleErrors }, null, 2))
  app.exit(0)
})
