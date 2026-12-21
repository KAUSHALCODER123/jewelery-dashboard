/**
 * Child worker for Scenario 7b (concurrent writers) & Scenario 8 (SIGKILL mid-save).
 * Invoked by edge-part2.cjs with throwaway DB dir.
 */
const { app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-worker-run-')))

const mode = process.env.EDGE_MODE
const dbDir = process.env.EDGE_DB_DIR
const readyFile = process.env.EDGE_READY_FILE
const goFile = process.env.EDGE_GO_FILE
const outFile = process.env.EDGE_OUT_FILE

function waitForGo(timeoutMs = 10000) {
  const start = Date.now()
  while (!fs.existsSync(goFile)) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for go signal')
  }
}

app.whenReady().then(() => {
  const dbMod = require('../../electron/db.cjs')
  const raw = dbMod.open(dbDir)
  const api = require('../../electron/api.cjs')
  const { session } = require('../../electron/auth.cjs')
  session.set({ id: 1, username: 'admin', name: 'Owner', role: 'owner' })

  if (mode === 'race_tag') {
    const tagId = Number(process.env.EDGE_TAG_ID)
    const tagCode = process.env.EDGE_TAG_CODE
    const itemId = Number(process.env.EDGE_ITEM_ID)
    const custId = Number(process.env.EDGE_CUST_ID)
    const workerId = process.env.EDGE_WORKER_ID
    fs.writeFileSync(readyFile, '1')
    waitForGo()
    let outcome
    try {
      const res = api.sale.save({
        head: {
          prefix: 'S', bill_date: '2026-07-10', party_id: custId, party_name: 'Race Cust',
          state: 'Maharashtra', is_credit: 1, gst_pct: 3, amount_received: 0,
        },
        items: [{
          tag: tagCode, tag_stock_id: tagId, item_id: itemId, item_name: 'Race Ring',
          hsn: '7113', gross_wt: 10, net_wt: 10, purity: 91.6, rate_per_gm: 6000, mkg_per_gm: 0,
        }],
      })
      outcome = { ok: true, workerId, res }
    } catch (e) {
      outcome = { ok: false, workerId, error: e.message, code: e.code || '' }
    }
    fs.writeFileSync(outFile, JSON.stringify(outcome))
    dbMod.close()
    app.exit(0)
    return
  }

  if (mode === 'race_loose') {
    const itemId = Number(process.env.EDGE_ITEM_ID)
    const custId = Number(process.env.EDGE_CUST_ID)
    const workerId = process.env.EDGE_WORKER_ID
    fs.writeFileSync(readyFile, '1')
    waitForGo()
    let outcome
    try {
      const res = api.sale.save({
        head: {
          prefix: 'S', bill_date: '2026-07-10', party_id: custId, party_name: 'Race Cust',
          state: 'Maharashtra', is_credit: 1, gst_pct: 3, amount_received: 0,
        },
        items: [{
          item_id: itemId, item_name: 'Race Mani', hsn: '7113',
          gross_wt: 8, net_wt: 8, purity: 0, rate_per_gm: 100, mkg_per_gm: 0,
        }],
      })
      outcome = { ok: true, workerId, res }
    } catch (e) {
      outcome = { ok: false, workerId, error: e.message, code: e.code || '' }
    }
    fs.writeFileSync(outFile, JSON.stringify(outcome))
    dbMod.close()
    app.exit(0)
    return
  }

  if (mode === 'sigkill_mid_tx') {
    const custId = Number(process.env.EDGE_CUST_ID)
    const itemId = Number(process.env.EDGE_ITEM_ID)
    // Start a real transaction writing 5,000 sale/ledger rows, signal ready mid-transaction, and wait to be killed with SIGKILL
    const tx = raw.transaction(() => {
      for (let i = 1; i <= 500; i++) {
        raw.prepare(
          `INSERT INTO voucher (kind, voucher_no, voucher_date, party_id, party_name, amount, payment_type)
           VALUES ('RECEIPT', ?, '2026-07-10', ?, 'Kill Cust', 100, 'Cash')`
        ).run(`KV${i}`, custId)
        raw.prepare(
          `INSERT INTO ledger_entry (entry_date, party_id, doc_type, doc_id, doc_no, particulars, credit)
           VALUES ('2026-07-10', ?, 'RECEIPT', ?, ?, 'Cash Account', 100)`
        ).run(custId, i, `KV${i}`)
      }
      fs.writeFileSync(readyFile, 'IN_TX')
      // Busy wait until killed by parent
      const end = Date.now() + 15000
      while (Date.now() < end) {}
    })
    tx()
    app.exit(0)
  }
})
