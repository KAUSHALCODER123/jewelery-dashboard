/**
 * How long each question the app asks takes on a big shop.
 *   node bench/reads.cjs <folder made by seed.cjs> [--sql]
 * --sql also names the statements that cost the most.
 * --answers <file> saves every answer, to compare before and after a change:
 * a faster query must still say the same thing.
 */
process.env.APP_SECRET ||= 'bench'
const path = require('node:path')
const Database = require('better-sqlite3')
const sql = new Map()
if (process.argv.includes('--sql')) {
  const prepare = Database.prototype.prepare
  Database.prototype.prepare = function (text) {
    const s = prepare.call(this, text)
    for (const m of ['get', 'all', 'run']) {
      const f = s[m]
      s[m] = function (...a) { const t = performance.now(); try { return f.apply(this, a) } finally { const e = sql.get(text) || { n: 0, ms: 0 }; e.n++; e.ms += performance.now() - t; sql.set(text, e) } }
    }
    return s
  }
}
const { startShop, handlers, channels, auth, db } = require('../desktop-host.cjs')
startShop(path.resolve(process.argv[2]))
const live = db.get()
live.pragma('cache_size = -32000'); live.pragma('mmap_size = 268435456'); live.pragma('temp_store = MEMORY')
const one = (q) => live.prepare(q).get()
const party = one("SELECT party_id id FROM sale WHERE party_id IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1").id
const sale = one('SELECT id FROM sale ORDER BY id DESC LIMIT 1').id
const tag = one("SELECT tag, id, item_id FROM tag_stock WHERE status='IN_STOCK' ORDER BY id DESC LIMIT 1")
const iso = (n) => { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const year = { from: iso(300), to: iso(0) }, month = { from: iso(30), to: iso(0) }

const CALLS = [
  ['dashboard:summary'], ['dashboard:attention'], ['dashboard:leakage'], ['dashboard:ageing'], ['reports:dashboard'], ['reports:dashboardV2'], ['followups:summary'], ['followups:list', {}], ['followups:list', { window: 'week' }],
  ['company:read'], ['settings:all'], ['auth:permissions'], ['metalRate:today'], ['item:list'], ['item:page', { page: 1, pageSize: 50 }], ['itemGroup:list'],
  ['party:list', { type: 'CUSTOMER' }], ['party:list', { type: 'CUSTOMER', search: 'Customer 12' }], ['party:read', { id: party }], ['party:balance', { id: party }], ['party:metalBalance', { id: party }], ['party:loyaltyBalance', { id: party }], ['customer:summary', { party_id: party }],
  ['tagStock:page', { page: 1, pageSize: 50, status: 'IN_STOCK' }], ['tagStock:page', { page: 1, pageSize: 50, search: 'ITE' }], ['tagStock:list', { status: 'IN_STOCK' }], ['tagStock:facets'], ['tagStock:findByTag', { tag: tag.tag }], ['tagStock:exact', { tag: tag.tag }], ['tagStock:nextTag', { itemId: tag.item_id }], ['tagStock:searchPaged', { search: 'ITE', page: 1, pageSize: 50 }], ['tagStock:search', { q: 'ITE' }],
  ['sale:list', month], ['sale:list', year], ['sale:page', { page: 1, pageSize: 50 }], ['sale:read', { id: sale }], ['sale:forPrint', { id: sale }], ['series:peek', { docType: 'SALE', prefix: 'Service' }], ['locks:check', { kind: 'sale', id: sale }],
  ['purchase:list', year], ['purchase:openForTagging'], ['purchase:tally', {}], ['urd:list', year], ['order:list', {}], ['voucher:list', year], ['parked:list', { pageSize: 10 }], ['karagir:ledger', {}], ['gss:accounts', {}],
  ['reports:stock', {}], ['reports:ledger', { party_id: party, ...year }], ['reports:metalLedger', { party_id: party, ...year }], ['reports:outstanding', {}], ['reports:outstanding', { type: 'SUPPLIER' }], ['reports:outstandingList', { basis: 'money', metal: 'Gold' }], ['reports:dayBook', { from: iso(0), to: iso(0) }], ['reports:dayBook', month],
  ['reports:cashBook', year], ['reports:journal', year], ['reports:trialBalance', year], ['reports:trialBalance', month], ['reports:profitAndLoss', month], ['reports:balanceSheet', month], ['reports:gstSummary', month], ['reports:profitAndLoss', year], ['reports:balanceSheet', year], ['reports:register', { book: 'SALES', ...year }], ['reports:gstRegister', year], ['reports:gstReturn', { month: new Date().getMonth() + 1, year: new Date().getFullYear() }], ['reports:gstSummary', year], ['reports:hsnSummary', year], ['reports:tcsTds', year], ['reports:mis', year], ['reports:reorder'], ['reports:reconcile', year], ['reports:oldGold', year], ['reports:schemeReport', year], ['reports:accountCumStock', year], ['reports:metalOutstanding', {}],
  ['looseStock:summary', {}], ['looseItem:balances', {}], ['branch:list'], ['branch:stock', {}], ['audit:list', { page: 1 }], ['closing:list', {}], ['stockCount:list', {}], ['reservations:list', {}], ['sellerGoods:summary', {}], ['catalogue:unresolved'],
]

auth.session.run({ id: 1, username: 'admin', name: 'Owner', role: 'owner' }, async () => {
  const rows = [], answers = {}
  for (const [channel, payload] of CALLS) {
    if (!channels.has(channel)) { rows.push({ channel, ms: NaN, note: 'no such call' }); continue }
    sql.clear()
    let reply, ms = Infinity
    const runs = process.argv.includes('--sql') ? 1 : 3
    for (let i = 0; i < runs; i++) { const t = performance.now(); reply = await handlers.get(channel)(null, payload); ms = Math.min(ms, performance.now() - t) }
    answers[`${channel} ${JSON.stringify(payload ?? null)}`] = reply
    const kb = Buffer.byteLength(JSON.stringify(reply)) / 1024
    const top = [...sql].sort((a, b) => b[1].ms - a[1].ms).slice(0, 3).map(([q, v]) => `      ${v.ms.toFixed(1)}ms ${v.n}x ${q.replace(/\s+/g, ' ').trim().slice(0, 260)}`)
    rows.push({ channel, ms, kb, top, note: reply?.ok === false ? `ERROR ${reply.error}` : '', arg: payload ? JSON.stringify(payload).slice(0, 50) : '' })
  }
  rows.sort((a, b) => b.ms - a.ms)
  for (const r of rows) if (r.ms >= 5 || r.note || process.argv.includes('--all')) console.log(`${r.ms.toFixed(1).padStart(8)}ms ${r.kb?.toFixed(0).padStart(6)}KB  ${r.channel} ${r.arg ?? ''} ${r.note}${r.top?.length ? '\n' + r.top.join('\n') : ''}`)
  console.log(`total ${rows.reduce((s, r) => s + (r.ms || 0), 0).toFixed(0)}ms over ${rows.length} calls, ${rows.filter((r) => r.ms > 20).length} above 20ms`)
  const file = process.argv[process.argv.indexOf('--answers') + 1]
  if (process.argv.includes('--answers')) require('node:fs').writeFileSync(file, JSON.stringify(answers))
  db.close(); process.exit(0)
})
