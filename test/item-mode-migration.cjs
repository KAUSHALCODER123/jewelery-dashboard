const assert = require('node:assert/strict')
const Database = require('better-sqlite3')
const migrate = require('../electron/item-mode-migration.cjs')
for (const damaged of [false, true]) {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(`CREATE TABLE item(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, stock_mode TEXT CHECK(stock_mode IN ('TAG','LOOSE_WT')), extra TEXT);
    CREATE INDEX item_name ON item(name);
    CREATE TABLE child(id INTEGER PRIMARY KEY, item_id INTEGER REFERENCES item(id));
    INSERT INTO item VALUES(7,'Ring','TAG','keep'); INSERT INTO child VALUES(1,7);`)
  if (damaged) {
    db.pragma('foreign_keys = OFF')
    db.exec(`ALTER TABLE item RENAME TO item_old_stock_mode;
      CREATE TABLE item(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, stock_mode TEXT CHECK(stock_mode IN ('TAG','LOOSE_WT','LOOSE_QTY_WT')), extra TEXT);
      INSERT INTO item SELECT * FROM item_old_stock_mode; DROP TABLE item_old_stock_mode;`)
    db.pragma('foreign_keys = ON')
  }
  migrate(db)
  migrate(db)
  assert.equal(db.prepare('SELECT extra FROM item WHERE id=7').get().extra, 'keep')
  assert.equal(db.pragma('foreign_key_list(child)')[0].table, 'item')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  db.exec("INSERT INTO item(name,stock_mode) VALUES('Coin','LOOSE_QTY_WT'); INSERT INTO child VALUES(2,7)")
  assert.throws(() => db.exec('INSERT INTO child VALUES(3,999)'))
  assert.throws(() => db.exec("INSERT INTO item(name,stock_mode) VALUES('bad','INVALID')"))
  assert.equal(db.pragma('foreign_keys', {simple:true}), 1)
  db.close()
  console.log(`PASS ${damaged ? 'damaged database recovery' : 'old constraint upgrade'} and repeated startup`)
}
