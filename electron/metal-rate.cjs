const { get } = require('./db.cjs')
const { localISODate } = require('./calc.cjs')
const { recordStrict } = require('./audit.cjs')

// Shared by the dashboard and the IPC group.
function ratesFor(db, date) {
  const rates = db.prepare(`SELECT g.id AS item_group_id, g.name AS group_name, g.purity,
    t.name AS metal, r.rate_per_gm FROM item_group g
    LEFT JOIN item_type t ON t.id=g.item_type_id
    LEFT JOIN metal_rate r ON r.item_group_id=g.id AND r.rate_date=? ORDER BY g.name`).all(date)
  return { date, rates, missing: rates.length === 0 || rates.some(r => r.rate_per_gm == null) }
}

const metalRate = {
  today: () => ratesFor(get(), localISODate()),
  history: ({ item_group_id, days = 30 } = {}) => {
    const n = Math.max(1, Math.min(3650, Math.trunc(Number(days)) || 30))
    const date = localISODate()
    return get().prepare(`SELECT rate_date, item_group_id, rate_per_gm FROM metal_rate
      WHERE item_group_id=? AND rate_date <= ? AND rate_date >= date(?, ?) ORDER BY rate_date DESC`)
      .all(item_group_id, date, date, `-${n - 1} days`)
  },
  save: ({ date = localISODate(), rates, actor } = {}) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error('Enter a valid rate date')
    if (!Array.isArray(rates) || !rates.length) throw new Error('Enter at least one rate')
    const db = get()
    return db.transaction(() => {
      const before = ratesFor(db, date)
      const put = db.prepare(`INSERT INTO metal_rate (item_group_id, rate_date, rate_per_gm) VALUES (?,?,?)
        ON CONFLICT(item_group_id, rate_date) DO UPDATE SET rate_per_gm=excluded.rate_per_gm`)
      const exists = db.prepare('SELECT id FROM item_group WHERE id=?')
      const seen = new Set()
      for (const r of rates) {
        const id = Number(r.item_group_id), value = Number(r.rate_per_gm)
        if (!Number.isInteger(id) || !exists.get(id) || seen.has(id)) throw new Error('Choose a valid item group')
        if (!Number.isFinite(value) || value <= 0 || value > 1000000) throw new Error('Rate must be greater than 0 and at most 10,00,000')
        seen.add(id); put.run(id, date, value)
      }
      const after = ratesFor(db, date)
      recordStrict(db, { actor, operation:'save', entity:'metal_rate', business_date:date, before, after })
      return after
    })()
  },
}
module.exports = { ratesFor, metalRate }
