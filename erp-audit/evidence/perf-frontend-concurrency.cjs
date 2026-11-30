/**
 * Concurrency (LAN Mobile + Counter UI blocking) & Frontend Render/Memory Benchmark
 *
 * Uses ONLY throwaway temp DB in os.tmpdir(). Never touches %APPDATA%.
 * Run: .\node_modules\electron\dist\electron.exe (via node cli.js with ELECTRON_RUN_AS_NODE unset)
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const http = require('node:http')

const LOG_PATH = path.join(__dirname, 'perf-frontend-concurrency.log')
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-perf-fe-'))
app.setPath('userData', path.join(TMP_ROOT, 'userdata'))

const lines = []
function log(s = '') {
  lines.push(s)
  console.log(s)
}
const nowMs = () => Number(process.hrtime.bigint()) / 1e6

function httpReq(port, reqPath, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
    }}, (res) => {
      let data = ''
      res.on('data', c => { data += c })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.byteLength(data), data }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function seedMediumDb(dbMod, dir) {
  fs.mkdirSync(dir, { recursive: true })
  const db = dbMod.open(dir)
  db.prepare(`UPDATE company SET name='Parivar Concurrency Test', state='Maharashtra' WHERE id=1`).run()
  const grp = db.prepare(`SELECT id, item_type_id, purity FROM item_group WHERE name='22K Gold'`).get()
  const itemId = db.prepare(`INSERT INTO item (name, item_type_id, item_group_id, weight_mode, stock_mode, uom, hsn, tag_prefix) VALUES ('Gold Ring', ?, ?, 'WEIGHT', 'TAG', 'GRAM', '7113', 'RIN')`).run(grp.item_type_id, grp.id).lastInsertRowid

  const custIds = []
  db.transaction(() => {
    const insP = db.prepare(`INSERT INTO party (party_type, name, mobile, state, area) VALUES ('CUSTOMER', ?, ?, 'Maharashtra', 'Deccan')`)
    for (let i = 1; i <= 2500; i++) {
      custIds.push(insP.run(`Customer ${i}`, `98000${String(i).padStart(5, '0')}`).lastInsertRowid)
    }
    const insT = db.prepare(`INSERT INTO tag_stock (tag, item_id, gross_wt, net_wt, purity, final_wt, purchase_rate, status, entry_date) VALUES (?, ?, 10, 10, 91.6, 9.16, 6400, ?, '2025-06-01')`)
    const insL = db.prepare(`INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no, direction, is_tagged, entry_date) VALUES ('Gold', 10, 10, 9.16, ?, ?, ?, ?, 1, ?)`)
    for (let i = 1; i <= 25000; i++) {
      const st = i <= 10000 ? 'SOLD' : 'IN_STOCK'
      const tid = insT.run(`RIN${String(i).padStart(6, '0')}`, itemId, st).lastInsertRowid
      insL.run('OPENING', tid, `RIN${i}`, 'IN', '2025-06-01')
    }
    const insS = db.prepare(`INSERT INTO sale (prefix, bill_no, bill_date, party_id, party_name, state, goods_amount, making_amount, bill_amount, gst_amount, total_amount, amount_received, net_balance) VALUES ('Service', ?, ?, ?, ?, 'Maharashtra', 72000, 5000, 77000, 2310, 79310, 79310, 0)`)
    const insSi = db.prepare(`INSERT INTO sale_item (sale_id, line_no, tag, tag_stock_id, item_id, item_name, hsn, qty, gross_wt, purity, net_wt, rate_per_gm, mkg_per_gm, mkg_amount, total_amount, item_total) VALUES (?, 1, ?, ?, ?, 'Gold Ring', '7113', 1, 10, 91.6, 10, 7200, 500, 5000, 72000, 79310)`)
    const insLe = db.prepare(`INSERT INTO ledger_entry (entry_date, party_id, account_id, doc_type, doc_id, doc_no, particulars, debit, credit) VALUES (?, ?, ?, 'SALE', ?, ?, ?, ?, ?)`)
    const cashId = db.prepare(`SELECT id FROM account WHERE name='Cash Account'`).get().id
    for (let i = 1; i <= 10000; i++) {
      const dt = `2025-${String(4 + (i % 9)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`
      const cid = custIds[i % custIds.length]
      const sid = insS.run(`Service${i}`, dt, cid, `Customer ${(i % custIds.length) + 1}`).lastInsertRowid
      insSi.run(sid, `RIN${String(i).padStart(6, '0')}`, i, itemId)
      insLe.run(dt, cid, null, sid, `Service${i}`, 'Sales Account', 79310, 0)
      insLe.run(dt, cid, null, sid, `Service${i}`, 'Cash Account', 0, 79310)
      insLe.run(dt, null, cashId, sid, `Service${i}`, `Customer`, 79310, 0)
    }
  })()
  return db
}

async function runTests() {
  const dbMod = require('../../electron/db.cjs')
  const { bootstrap } = require('../../electron/auth.cjs')
  const { mobile, start: startMobile, stop: stopMobile } = require('../../electron/mobile.cjs')
  const api = require('../../electron/api.cjs')

  log('=== 1. CONCURRENCY: LAN MOBILE + MAIN-PROCESS BLOCKING (25k tags / 10k bills / 2.5k parties) ===')
  const dbDir = path.join(TMP_ROOT, 'db')
  seedMediumDb(dbMod, dbDir)
  bootstrap() // creates admin/admin for mobile login test

  const port = 18765
  await startMobile(port)

  const loginRes = await httpReq(port, '/api/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  })
  const cookie = (loginRes.headers['set-cookie'] || [])[0]?.split(';')[0]
  log(`Mobile login status: ${loginRes.status}`)

  // Single-client mobile endpoint latencies
  for (const ep of ['/api/dashboard', '/api/stock', '/api/sales?from=2025-04-01&to=2026-03-31', '/api/parties?type=CUSTOMER', '/api/outstanding?basis=money', '/api/daybook?from=2025-10-15&to=2025-10-15']) {
    const t0 = nowMs()
    const r = await httpReq(port, ep, { cookie })
    log(`  Mobile GET ${ep.padEnd(46)} ${(nowMs() - t0).toFixed(2).padStart(8)} ms | ${(r.bytes / 1024).toFixed(1)} KB | status ${r.status}`)
  }

  // Simulate concurrent burst: 4 staff/owner phones hitting mobile endpoints while main process runs a heavy report (mis)
  let maxLag = 0
  let lastTick = nowMs()
  const lagTimer = setInterval(() => {
    const now = nowMs()
    const lag = now - lastTick - 10
    if (lag > maxLag) maxLag = lag
    lastTick = now
  }, 10)

  const tBurst0 = nowMs()
  const reqs = [
    httpReq(port, '/api/dashboard', { cookie }),
    httpReq(port, '/api/stock', { cookie }),
    httpReq(port, '/api/outstanding?basis=money', { cookie }),
    httpReq(port, '/api/parties?type=CUSTOMER', { cookie }),
  ]
  // Trigger synchronous heavy report right as requests hit the event loop
  await new Promise(r => setTimeout(r, 5))
  const tMis0 = nowMs()
  const misRes = api.reports.mis({ from: '2025-04-01', to: '2026-03-31', days: 90 })
  const misMs = nowMs() - tMis0
  const burstRes = await Promise.all(reqs)
  const burstTotalMs = nowMs() - tBurst0
  clearInterval(lagTimer)

  log(`  Concurrent burst (4 mobile GETs + desktop reports.mis on 10k sold / 15k unsold):`)
  log(`    reports.mis() synchronous block: ${misMs.toFixed(2)} ms (itemProfit=${misRes.itemProfit.length}, nonMoving=${misRes.nonMoving.length})`)
  log(`    All 4 mobile HTTP requests completed in: ${burstTotalMs.toFixed(2)} ms`)
  log(`    Max Node/Electron main-process event-loop freeze: ${maxLag.toFixed(2)} ms`)
  await stopMobile()
  dbMod.close()

  log('\n=== 2. FRONTEND RENDERING, DOM NODES, AND RENDERER MEMORY (Electron BrowserWindow) ===')
  const win = new BrowserWindow({
    show: false, width: 1280, height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body><div id="root"></div></body></html>`))

  // Measure real Chromium DOM construction & memory for rendering N table rows (like Parties / MisReports / Registers)
  for (const rowCount of [500, 5000, 20000]) {
    const res = await win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('root');
      root.innerHTML = '';
      const memBefore = performance.memory ? performance.memory.usedJSHeapSize : 0;
      const t0 = performance.now();
      const tbl = document.createElement('table');
      const tbody = document.createElement('tbody');
      const frag = document.createDocumentFragment();
      for (let i = 0; i < ${rowCount}; i++) {
        const tr = document.createElement('tr');
        for (let c = 0; c < 9; c++) {
          const td = document.createElement('td');
          td.textContent = c === 0 ? 'RIN' + i : c === 8 ? '1,23,456.00' : 'Cell ' + c;
          tr.appendChild(td);
        }
        frag.appendChild(tr);
      }
      tbody.appendChild(frag);
      tbl.appendChild(tbody);
      root.appendChild(tbl);
      // Force layout/style recalculation so browser frame time is measured
      const h = tbl.getBoundingClientRect().height;
      const elapsed = performance.now() - t0;
      const domNodes = document.querySelectorAll('*').length;
      const memAfter = performance.memory ? performance.memory.usedJSHeapSize : 0;
      return { elapsed: Number(elapsed.toFixed(2)), domNodes, height: Math.round(h), heapDeltaMB: Number(((memAfter - memBefore) / (1024*1024)).toFixed(2)), heapTotalMB: Number((memAfter / (1024*1024)).toFixed(2)) };
    })()`)
    log(`  DOM table render (${String(rowCount).padStart(5)} rows x 9 cols): ${res.elapsed} ms (incl layout) | ${res.domNodes} DOM nodes | JS heap ${res.heapTotalMB} MB (+${res.heapDeltaMB} MB)`)
  }

  // Measure the MisReports.tsx exportData()-per-cell bug on 2,000 rows vs cached outside loop!
  const misBugRes = await win.webContents.executeJavaScript(`(() => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      tag: 'RIN' + i, item_name: 'Gold Ring', group_name: '22K Gold',
      entry_date: '2025-06-01', age_days: 180, gross_wt: 10, final_wt: 9.16, purchase_rate: 6400, cost_value: 58624
    }));
    const d = { nonMoving: rows, dormant: rows.slice(0, 100), topItems: rows.slice(0, 20), topAreas: rows.slice(0, 20), purityProfit: rows.slice(0, 5), itemProfit: rows };
    const exportData = () => ({
      headers: ['Tag', 'Item', 'Group', 'Tagged On', 'Age (days)', 'Gross Wt', 'Fine Wt', 'Cost/Gm', 'Value at Cost'],
      rows: d.nonMoving.map(r => [r.tag, r.item_name, r.group_name, r.entry_date, r.age_days, r.gross_wt, r.final_wt, r.purchase_rate, r.cost_value]),
    });
    const t0 = performance.now();
    // Exact MisReports.tsx lines 178-184 pattern: calls exportData() per cell!
    let dummy = 0;
    const ed = exportData();
    for (let i = 0; i < ed.rows.length; i++) {
      for (let j = 0; j < ed.rows[i].length; j++) {
        dummy += exportData().headers[j].length;
      }
    }
    const bugMs = performance.now() - t0;

    const t1 = performance.now();
    const cached = exportData();
    for (let i = 0; i < cached.rows.length; i++) {
      for (let j = 0; j < cached.rows[i].length; j++) {
        dummy += cached.headers[j].length;
      }
    }
    const fixedMs = performance.now() - t1;
    return { bugMs: Number(bugMs.toFixed(2)), fixedMs: Number(fixedMs.toFixed(2)), dummy };
  })()`)
  log(`  MisReports.tsx exportData()-per-cell (2,000 rows x 9 cols): ${misBugRes.bugMs} ms vs cached once: ${misBugRes.fixedMs} ms`)

  const memInfo = await process.getProcessMemoryInfo()
  log(`  Electron main process private memory: ${(memInfo.private / 1024).toFixed(1)} MB | residentSet: ${(memInfo.residentSet / 1024).toFixed(1)} MB`)

  win.destroy()
}

app.whenReady().then(async () => {
  try {
    await runTests()
  } catch (e) {
    log(`ERROR: ${e.stack || e.message}`)
  } finally {
    fs.writeFileSync(LOG_PATH, lines.join('\n'), 'utf8')
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch {}
    app.quit()
  }
})
