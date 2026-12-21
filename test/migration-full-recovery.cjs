// Run the existing feature suite against the exact rename damage introduced
// by 1.30.1, rather than only testing a freshly created database.
const assert = require('node:assert/strict')
const database = require('../electron/db.cjs')
const originalOpen = database.open
let first = true
database.open = function(dir) {
  let db = originalOpen(dir)
  if (first) {
    first = false
    const create = db.prepare("SELECT sql FROM sqlite_master WHERE name='item'").get().sql
    db.pragma('foreign_keys = OFF')
    db.exec('ALTER TABLE item RENAME TO item_old_stock_mode')
    db.exec(create)
    db.exec('INSERT INTO item SELECT * FROM item_old_stock_mode; DROP TABLE item_old_stock_mode')
    db.pragma('foreign_keys = ON')
    database.close()
    db = originalOpen(dir)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE sql LIKE '%item_old_stock_mode%'").get().n, 0)
    console.log('PASS full database foreign-key recovery before feature suite')
  }
  return db
}
require('./full.cjs')
