/**
 * The shortcuts that keep the app fast must give the same answers as the long
 * way round, and must still be in use. Nothing here depends on the clock.
 *   npx electron test/speed.cjs
 */
const { app } = require('electron')
const path = require('node:path'), fs = require('node:fs'), os = require('node:os')
const assert = require('node:assert')
const root = path.join(__dirname, '..')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-speed-'))
  const dbmod = require(path.join(root, 'electron/db.cjs'))
  const api = require(path.join(root, 'electron/api.cjs'))
  dbmod.open(dir)
  const db = dbmod.get()
  let n = 0
  const check = (name, fn) => { fn(); n++; console.log('  ✓', name) }

  const group = api.itemGroup.list().find((g) => /22K/.test(g.name))
  const item = (name, tag_prefix) => api.item.save({ name, tag_prefix, item_type_id: group.item_type_id, item_group_id: group.id, design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  const piece = (extra = {}) => ({ gross_wt: 10, purity: 91.6, qty: 1, purchase_rate: 6000, entry_date: '2026-01-05', ...extra })
  const tagOf = (id) => db.prepare('SELECT tag FROM tag_stock WHERE id=?').get(id).tag
  /** The highest number after a prefix, by reading every tag. */
  const next = (prefix) => {
    const used = db.prepare('SELECT tag FROM tag_stock').all().map((r) => r.tag)
      .filter((t) => t.toUpperCase().startsWith(prefix.toUpperCase()) && /^[0-9]+$/.test(t.slice(prefix.length)))
      .map((t) => Number(t.slice(prefix.length)))
    return prefix + String(Math.max(0, ...used) + 1).padStart(5, '0')
  }

  const ring = item('Ring', 'RIN'), ring22 = item('Ring 22', 'RIN-22K'), chain = item('Chain', 'CHN')
  check('the first tag of an item is number 1', () => assert.equal(api.tagStock.nextTag({ itemId: ring }), 'RIN00001'))
  check('a batch numbers its pieces in order', () => {
    const ids = api.tagStock.saveBatch({ itemId: ring, rows: [piece(), piece(), piece()] })
    assert.deepEqual(ids.map(tagOf), ['RIN00001', 'RIN00002', 'RIN00003'])
  })
  check('typed tags count: lower case, no zeros, longer numbers; other prefixes do not', () => {
    api.tagStock.saveBatch({ itemId: ring, rows: [piece({ tag: 'rin41' }), piece({ tag: 'RIN-900' }), piece({ tag: 'RINX77' }), piece({ tag: 'RIN' }), piece({ tag: 'RIN12A' })] })
    api.tagStock.saveBatch({ itemId: ring22, rows: [piece(), piece({ tag: 'RIN-22K500' })] })
    for (const [id, prefix] of [[ring, 'RIN'], [ring22, 'RIN-22K'], [chain, 'CHN']]) assert.equal(api.tagStock.nextTag({ itemId: id }), next(prefix))
    assert.equal(api.tagStock.nextTag({ itemId: ring }), 'RIN00042')
    api.tagStock.saveBatch({ itemId: ring, rows: [piece({ tag: 'RIN100000' })] })
    assert.equal(api.tagStock.nextTag({ itemId: ring }), 'RIN100001')
  })
  check('an old prefix that ends in a digit still numbers correctly', () => {
    db.prepare("UPDATE item SET tag_prefix='G2' WHERE id=?").run(chain)
    api.tagStock.saveBatch({ itemId: chain, rows: [piece(), piece()] })
    assert.equal(api.tagStock.nextTag({ itemId: chain }), 'G200003')
  })

  const plan = (sql, ...args) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(' | ')
  check('the next tag is one index entry, not a walk or a sort', () => {
    const p = plan(`SELECT ${dbmod.TAG_NUMBER} n FROM tag_stock WHERE ${dbmod.TAG_PREFIX} = ? COLLATE NOCASE ORDER BY ${dbmod.TAG_NUMBER} DESC LIMIT 1`, 'RIN')
    assert.match(p, /SEARCH tag_stock USING (COVERING )?INDEX idx_stock_serial/); assert.doesNotMatch(p, /TEMP B-TREE/)
  })
  check('the pieces a bill sold are found by index', () =>
    assert.match(plan("UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE sold_doc = ?", 'SALE:1'), /USING INDEX idx_stock_sold_doc/))

  check('the same SQL reuses its statement, and a changed one does not leak', () => {
    const sql = 'SELECT COUNT(*) c FROM item'
    assert.equal(db.prepare(sql), db.prepare(sql))
    const count = db.prepare(sql).get().c
    assert.equal(db.prepare(sql).pluck().get(), count)
    assert.deepEqual(db.prepare(sql).raw().get(), [count])
    assert.deepEqual([...db.prepare(sql).iterate()], [{ c: count }])
    assert.deepEqual(db.prepare(sql).get(), { c: count })
  })
  check('a kept statement sees a column added after it was prepared', () => {
    db.exec('CREATE TABLE speed_t (a); INSERT INTO speed_t VALUES (1)')
    assert.deepEqual(db.prepare('SELECT * FROM speed_t').get(), { a: 1 })
    db.exec('ALTER TABLE speed_t ADD COLUMN b DEFAULT 2')
    assert.deepEqual(db.prepare('SELECT * FROM speed_t').get(), { a: 1, b: 2 })
    db.exec('DROP TABLE speed_t')
  })
  check('reopening the books forgets the old file\'s statements', () => {
    const before = db.prepare('SELECT 1 one')
    dbmod.close(); dbmod.open(dir)
    assert.notEqual(dbmod.get().prepare('SELECT 1 one'), before)
    assert.equal(api.tagStock.nextTag({ itemId: ring }), 'RIN100001')
  })

  dbmod.close()
  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`\n${n} speed checks passed`)
  app.exit(0)
}).catch((e) => { console.error('FAIL', e); app.exit(1) })
