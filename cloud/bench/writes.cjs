/**
 * How long each save takes on a big shop, each one really written to disk.
 *   node cloud/bench/writes.cjs <COPY of a folder made by seed.cjs> [--sql]
 * It saves into the folder it is given, so give it a copy.
 */
process.env.APP_SECRET ||= 'bench'
const path = require('node:path')
const Database = require('better-sqlite3')
const sql = new Map()
if (process.argv.includes('--sql')) {
  const prepare = Database.prototype.prepare
  Database.prototype.prepare = function (text) {
    const t0 = performance.now(), s = prepare.call(this, text)
    const add = (ms, n) => { const e = sql.get(text) || { n: 0, ms: 0, prep: 0 }; e.n += n; if (n) e.ms += ms; else e.prep += ms; sql.set(text, e) }
    add(performance.now() - t0, 0)
    for (const m of ['get', 'all', 'run']) {
      const f = s[m]
      s[m] = function (...a) { const t = performance.now(); try { return f.apply(this, a) } finally { add(performance.now() - t, 1) } }
    }
    return s
  }
}
const { startShop, handlers, auth, db } = require('../desktop-host.cjs')
const t0 = performance.now()
startShop(path.resolve(process.argv[2]))
console.log(`open ${(performance.now() - t0).toFixed(0)} ms`)
const live = db.get()
const today = require('../../electron/calc.cjs').localISODate()
const call = async (channel, payload) => {
  const r = await handlers.get(channel)(null, payload)
  if (r?.ok === false) throw new Error(`${channel}: ${r.error}`)
  return r?.data
}
const tags = live.prepare("SELECT * FROM tag_stock WHERE status='IN_STOCK' ORDER BY id LIMIT 60").all()
const p = live.prepare("SELECT id, name FROM party WHERE party_type='CUSTOMER' LIMIT 1").get()
const made = []
const SAVES = {
  'sale:save': (i) => call('sale:save', {
    head: { prefix: 'Service', gst_not_required: 0, bill_date: today, party_id: p.id, party_name: p.name, gst_pct: 3, payment_mode: 'Cash', is_credit: i % 2, amount_received: 0, client_key: `bench-${Date.now()}-${i}` },
    items: [tags[i]].map((t) => ({ tag_stock_id: t.id, tag: t.tag, item_id: t.item_id, item_name: 'Ring', qty: 1, gross_wt: t.gross_wt, net_wt: t.net_wt, purity: t.purity, rate_per_gm: 7000, mkg_per_gm: 200 })),
    urds: [], metals: [], payments: [],
  }).then((r) => made.push(r?.id ?? r)),
  'sale:remove': (i) => call('sale:remove', { id: made[i] }),
  'voucher:save': () => call('voucher:save', { kind: 'RECEIPT', prefix: 'VR', voucher_date: today, party_id: p.id, amount: 500, payment_type: 'Cash', discount: 0, remark: '' }),
  'party:save': (i) => call('party:save', { name: `Bench ${Date.now()} ${i}`, party_type: 'CUSTOMER', mobile: String(8000000000 + i), city: 'Pune' }),
  'tagStock:saveBatch x20': () => call('tagStock:saveBatch', { itemId: tags[0].item_id, rows: Array.from({ length: 20 }, (_, k) => ({ gross_wt: 5 + k, purity: 91.6, qty: 1, mkg_per_gm: 200, purchase_rate: 6500, entry_date: today })) }),
}
auth.session.run({ id: 1, username: 'admin', name: 'Owner', role: 'owner' }, async () => {
  for (const [name, save] of Object.entries(SAVES)) {
    sql.clear()
    const ms = []
    for (let i = 0; i < 30; i++) { const t = performance.now(); await save(i); ms.push(performance.now() - t) }
    ms.sort((a, b) => a - b)
    console.log(`${ms[15].toFixed(2).padStart(8)}ms typical ${ms[28].toFixed(2).padStart(8)}ms slow  ${name}`)
    for (const [q, v] of [...sql].sort((a, b) => b[1].ms + b[1].prep - a[1].ms - a[1].prep).slice(0, 6)) console.log(`      ${(v.ms / 30).toFixed(2)}ms +prepare ${(v.prep / 30).toFixed(2)}ms ${(v.n / 30).toFixed(1)}x ${q.replace(/\s+/g, ' ').trim().slice(0, 200)}`)
  }
  db.close(); process.exit(0)
}).catch((e) => { console.error(e); process.exit(1) })
