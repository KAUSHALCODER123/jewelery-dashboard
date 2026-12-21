// Upgrade the CHECK without renaming the live parent table. Also repair the
// references rewritten by the earlier rename-first migration.
module.exports = function migrateItemMode(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='item'").get()?.sql
  if (!sql) return
  const oldName = 'item_old_stock_mode'
  const damaged = db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL").all()
    .some(r => r.sql.includes(oldName))
  const check = /stock_mode\s+IN\s*\(\s*'TAG'\s*,\s*'LOOSE_WT'\s*\)/i
  if (!damaged && !check.test(sql)) return
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(oldName)) {
    throw new Error('An unfinished item migration needs recovery; existing tables have been preserved.')
  }
  // A consistent SQLite snapshot includes committed WAL data.
  if (db.name && db.name !== ':memory:') {
    const backup = `${db.name}.before-item-mode-${Date.now()}.bak`
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  }
  const fk = db.pragma('foreign_keys', { simple: true })
  const legacy = db.pragma('legacy_alter_table', { simple: true })
  db.pragma('foreign_keys = OFF')
  try {
    db.transaction(() => {
      if (damaged) {
        // First rename without changing healthy references, then rename back
        // with propagation to repair references to the missing old name.
        db.pragma('legacy_alter_table = ON')
        db.exec('ALTER TABLE item RENAME TO item_old_stock_mode')
        db.pragma('legacy_alter_table = OFF')
        db.exec('ALTER TABLE item_old_stock_mode RENAME TO item')
      }
      const current = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='item'").get().sql
      if (check.test(current)) {
        const objects = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='item' AND type IN ('index','trigger') AND sql IS NOT NULL").all()
        const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='item'").get()?.seq || 0
        const cols = db.pragma('table_info(item)').map(c => `"${c.name.replace(/"/g, '""')}"`).join(',')
        const replacement = current.replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"item"|`item`|\[item\]|item)/i, 'CREATE TABLE item_mode_upgrade')
          .replace(check, "stock_mode IN ('TAG','LOOSE_WT','LOOSE_QTY_WT')")
        db.pragma('legacy_alter_table = ON')
        db.exec(replacement)
        db.exec(`INSERT INTO item_mode_upgrade (${cols}) SELECT ${cols} FROM item`)
        db.exec('DROP TABLE item; ALTER TABLE item_mode_upgrade RENAME TO item')
        for (const obj of objects) db.exec(obj.sql)
        db.prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='item'").run(sequence)
      }
      const bad = db.pragma('foreign_key_check').filter(r => r.parent === 'item' || r.parent === oldName)
      if (bad.length) throw new Error('Item reference validation failed; migration rolled back.')
    })()
  } finally {
    db.pragma(`legacy_alter_table = ${legacy ? 'ON' : 'OFF'}`)
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`)
  }
}
