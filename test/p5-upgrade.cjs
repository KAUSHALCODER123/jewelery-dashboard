const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app } = require('electron')

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'p5-upgrade-profile-')))

app.whenReady().then(() => {
  let pass = 0
  let fail = 0
  const check = (name, fn) => {
    try {
      fn()
      pass++
      console.log('PASS', name)
    } catch (e) {
      fail++
      console.error('FAIL', name, e.stack || e.message)
    }
  }

  const root = path.join(__dirname, '..')
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-upgrade-'))
  const oldDir = path.join(tmpBase, 'old')
  const dataDir = path.join(tmpBase, 'userdata')
  const nmLink = path.join(tmpBase, 'node_modules')
  fs.mkdirSync(oldDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  fs.symlinkSync(path.join(root, 'node_modules'), nmLink, 'junction')

  let currentDb = null
  try {
    for (const rel of ['schema.sql', 'db.cjs', 'item-mode-migration.cjs', 'calc.cjs']) {
      const content = execFileSync('git', ['show', `f34aed0:electron/${rel}`], { cwd: root })
      fs.writeFileSync(path.join(oldDir, rel), content)
    }

    const oldDb = require(path.join(oldDir, 'db.cjs'))
    const s0 = oldDb.open(dataDir)
    const oldCols = s0.prepare('PRAGMA table_info(sale)').all().map((c) => c.name)
    assert.equal(oldCols.includes('client_key'), false, 'v1.30.7 schema should not yet have sale.client_key')

    const grp = s0.prepare(`SELECT id, item_type_id, purity FROM item_group WHERE name = '22K Gold'`).get()
    assert.ok(grp, '22K Gold group seeded by v1.30.7')

    let oldSaleId
    s0.transaction(() => {
      const partyId = s0.prepare(
        `INSERT INTO party (party_type, name, mobile, state) VALUES ('CUSTOMER', 'Legacy Customer', '9876543210', 'Maharashtra')`
      ).run().lastInsertRowid
      const itemId = s0.prepare(
        `INSERT INTO item (name, item_type_id, item_group_id, weight_mode, uom, hsn) VALUES ('Legacy Ring', ?, ?, 'WEIGHT', 'GRAM', '7113')`
      ).run(grp.item_type_id, grp.id).lastInsertRowid
      const tagId = s0.prepare(
        `INSERT INTO tag_stock (tag, item_id, gross_wt, net_wt, purity, final_wt, qty, status, sold_doc, entry_date)
         VALUES ('LEG001', ?, 5, 5, 91.6, 4.58, 1, 'IN_STOCK', '', '2026-07-21')`
      ).run(itemId).lastInsertRowid
      oldSaleId = s0.prepare(
        `INSERT INTO sale (prefix, bill_no, bill_date, party_id, party_name, state, is_credit,
          goods_amount, bill_amount, gst_pct, gst_amount, total_amount, net_balance)
         VALUES ('Service', 'Service1', '2026-07-21', ?, 'Legacy Customer', 'Maharashtra', 1,
          30000, 30000, 3, 900, 30900, 30900)`
      ).run(partyId).lastInsertRowid
      s0.prepare(
        `INSERT INTO sale_item (sale_id, line_no, tag, tag_stock_id, item_id, item_name, hsn, qty,
          gross_wt, purity, net_wt, rate_per_gm, total_amount, item_total)
         VALUES (?, 1, 'LEG001', ?, ?, 'Legacy Ring', '7113', 1, 5, 91.6, 5, 6000, 30000, 30000)`
      ).run(oldSaleId, tagId, itemId)
      s0.prepare(`UPDATE tag_stock SET status = 'SOLD', sold_doc = ? WHERE id = ?`).run(`SALE:${oldSaleId}`, tagId)
    })()
    oldDb.close()

    currentDb = require('../electron/db.cjs')
    const sql1 = currentDb.open(dataDir)

    check('v1.30.7 upgrade adds sale.client_key and leaves old sale NULL', () => {
      const cols = sql1.prepare('PRAGMA table_info(sale)').all().map((c) => c.name)
      assert.ok(cols.includes('client_key'))
      const row = sql1.prepare('SELECT client_key FROM sale WHERE id = ?').get(oldSaleId)
      assert.ok(row)
      assert.equal(row.client_key, null)
    })

    check('unique partial index sale_client_key_unique exists', () => {
      const idx = sql1.prepare(
        `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sale' AND name = 'sale_client_key_unique'`
      ).get()
      assert.ok(idx, 'sale_client_key_unique index missing')
      assert.match(idx.sql, /WHERE client_key IS NOT NULL/i)
      const list = sql1.prepare('PRAGMA index_list(sale)').all().find((x) => x.name === 'sale_client_key_unique')
      assert.ok(list)
      assert.equal(list.unique, 1)
      assert.equal(list.partial, 1)
      const info = sql1.prepare('PRAGMA index_info(sale_client_key_unique)').all()
      assert.deepEqual(info.map((c) => c.name), ['client_key'])
    })

    currentDb.close()

    let sql2
    check('second open with current db.cjs is a no-op with no error', () => {
      sql2 = currentDb.open(dataDir)
      const cols = sql2.prepare('PRAGMA table_info(sale)').all().map((c) => c.name)
      assert.ok(cols.includes('client_key'))
      assert.equal(sql2.prepare('SELECT client_key FROM sale WHERE id = ?').get(oldSaleId).client_key, null)
    })

    check('two new sales with the same non-null client_key are refused at the DB level', () => {
      const ins = sql2.prepare(
        `INSERT INTO sale (prefix, bill_no, bill_date, client_key) VALUES ('Service', ?, '2026-07-22', ?)`
      )
      ins.run('Service100', 'dup-key-1')
      assert.throws(() => ins.run('Service101', 'dup-key-1'), /UNIQUE constraint failed: sale\.client_key/)
      // Multiple NULL client_keys remain permitted by the partial index.
      ins.run('Service102', null)
      ins.run('Service103', null)
    })

    check('editing the old sale keeps client_key NULL', () => {
      const api = require('../electron/api.cjs')
      const old = api.sale.read({ id: oldSaleId })
      assert.ok(old)
      api.sale.save({
        head: { ...old, manual_no: 'EDITED-LEGACY' },
        items: old.items,
        urds: old.urds,
        metals: old.metals,
        payments: old.payments,
      })
      const after = sql2.prepare('SELECT manual_no, client_key FROM sale WHERE id = ?').get(oldSaleId)
      assert.equal(after.manual_no, 'EDITED-LEGACY')
      assert.equal(after.client_key, null)
    })

    check('PRAGMA foreign_key_check and integrity_check are clean', () => {
      assert.deepEqual(sql2.pragma('foreign_key_check'), [])
      assert.deepEqual(sql2.pragma('integrity_check'), [{ integrity_check: 'ok' }])
    })
  } catch (e) {
    fail++
    console.error(e.stack || e.message)
  } finally {
    try { if (currentDb) currentDb.close() } catch {}
    try { fs.unlinkSync(nmLink) } catch {}
    try { fs.rmSync(tmpBase, { recursive: true, force: true }) } catch {}
  }

  console.log(`${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
