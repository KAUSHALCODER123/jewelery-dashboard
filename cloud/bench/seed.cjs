/**
 * A busy shop's year, made through the real save paths, for measuring speed.
 *   node bench/seed.cjs <folder> [bills]
 * The folder can then be opened like any shop's.
 */
process.env.APP_SECRET ||= 'bench'
const path = require('node:path'), fs = require('node:fs')
const { startShop, handlers, auth, db } = require('../desktop-host.cjs')

const dir = path.resolve(process.argv[2]), BILLS = Number(process.argv[3]) || 12000
fs.mkdirSync(dir, { recursive: true })
startShop(dir)
const live = db.get()
const call = async (channel, payload) => {
  const r = await handlers.get(channel)(null, payload)
  if (r && r.ok === false) throw new Error(`${channel}: ${r.error}`)
  return r?.data
}
const day = (i) => { const d = new Date(Date.now() - i * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

auth.session.run({ id: 1, username: 'admin', name: 'Owner', role: 'owner' }, async () => {
  const salt = 'bench'
  live.prepare('UPDATE app_user SET salt=?, password_hash=? WHERE id=1').run(salt, auth.hashPassword('gold-shop-1', salt))
  live.exec('BEGIN')
  const groups = (await call('itemGroup:list')).filter((g) => /22K|18K|Silver/.test(g.name))
  for (let i = 0; i < 60; i++) {
    const g = groups[i % groups.length]
    await call('item:save', { name: `Item ${i}`, item_type_id: g.item_type_id, item_group_id: g.id, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', design_id: null, image: '' })
  }
  const items = (await call('item:list')).filter((i) => /^Item /.test(i.name))
  for (let i = 0; i < 4000; i++) await call('party:save', { name: `Customer ${i}`, party_type: i % 20 ? 'CUSTOMER' : 'SUPPLIER', mobile: String(9000000000 + i), city: 'Pune' })
  const parties = live.prepare("SELECT id, name FROM party WHERE party_type='CUSTOMER'").all()
  const TAGS = BILLS + 8000
  for (let i = 0; i < TAGS; i += 200) {
    await call('tagStock:saveBatch', { itemId: items[(i / 200) % items.length].id, rows: Array.from({ length: Math.min(200, TAGS - i) }, (_, k) => ({ gross_wt: 5 + (k % 40), purity: 91.6, qty: 1, mkg_per_gm: 200, purchase_rate: 6500, entry_date: day(320 - Math.floor((i + k) / TAGS * 300)) })) })
  }
  const tags = live.prepare('SELECT * FROM tag_stock ORDER BY id LIMIT ?').all(BILLS)
  for (let i = 0; i < BILLS; i++) {
    const t = tags[i], p = parties[(i * 7) % parties.length], credit = i % 5 === 0
    await call('sale:save', {
      head: { prefix: i % 3 ? 'Service' : 'ESM', gst_not_required: i % 3 ? 0 : 1, bill_date: day(260 - Math.floor(i / BILLS * 260)), party_id: p.id, party_name: p.name, gst_pct: 3, payment_mode: ['Cash', 'UPI', 'Card'][i % 3], is_credit: credit ? 1 : 0, amount_received: 0, client_key: `seed-${i}` },
      items: [{ tag_stock_id: t.id, tag: t.tag, item_id: t.item_id, item_name: 'Ring', qty: 1, gross_wt: t.gross_wt, net_wt: t.net_wt, purity: t.purity, rate_per_gm: 7000, mkg_per_gm: 200 }],
      urds: [], metals: [], payments: [],
    })
    if (credit) await call('voucher:save', { kind: 'RECEIPT', prefix: 'VR', voucher_date: day(250 - Math.floor(i / BILLS * 250)), party_id: p.id, amount: 5000, payment_type: 'Cash', discount: 0, remark: '' })
  }
  live.exec('COMMIT')
  const n = (t) => live.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c
  console.log(`bills ${n('sale')}, tags ${n('tag_stock')}, parties ${n('party')}, ledger rows ${n('ledger_entry')}`)
  db.close()
  process.exit(0)
}).catch((e) => { console.error(e); process.exit(1) })
