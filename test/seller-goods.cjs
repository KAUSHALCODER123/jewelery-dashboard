/**
 * Sellers' Goods: pieces given to another jeweller to sell from their shop.
 * What sells is billed to that seller, the rest comes back.
 *    npx electron ./test/seller-goods.cjs
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

let pass = 0
let fail = 0
function check(label, actual, expected) {
  if (String(actual) === String(expected)) { pass++; console.log(`  PASS  ${label} = ${actual}`) }
  else { fail++; console.log(`  FAIL  ${label}: got ${actual}, expected ${expected}`) }
}
function throws(label, fn, re) {
  try { fn(); fail++; console.log(`  FAIL  ${label}: did not throw`) }
  catch (e) {
    if (re.test(e.message)) { pass++; console.log(`  PASS  ${label} — ${e.message}`) }
    else { fail++; console.log(`  FAIL  ${label}: threw "${e.message}", expected ${re}`) }
  }
}
const section = (s) => console.log(`\n── ${s}`)
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-seller-'))
  const dbmod = require('../electron/db.cjs')
  dbmod.open(tmp)
  const db = dbmod.get()
  const api = require('../electron/api.cjs')
  const { seed } = require('./demo-data.cjs')
  try {
    const S = seed(api)
    const today = S.dates.today
    const [a, b, c, d] = api.tagStock.list({ status: 'IN_STOCK' })
    const tagRow = (t) => db.prepare('SELECT * FROM tag_stock WHERE id=?').get(t.id)
    const saleable = (t) => require('../electron/availability.cjs').availability(db, tagRow(t)).saleable
    const line = (t) => ({ tag: t.tag, tag_stock_id: t.id, item_id: t.item_id, item_name: t.item_name, qty: t.qty,
      gross_wt: t.gross_wt, purity: t.purity, stone_wt: t.stone_wt, net_wt: t.net_wt, rate_per_gm: 6000, mkg_per_gm: 200 })
    const bill = (party_id, tags, head = {}) => api.sale.save({
      head: { prefix: 'Service', bill_date: today, party_id, party_name: party_id ? 'Party' : 'Walk-in', gst_pct: 3,
        payment_mode: 'Cash', state: 'Maharashtra', ...head },
      items: tags.map(line),
    })
    const seller = api.party.save({ party_type: 'CUSTOMER', name: 'Mehta Jewellers', mobile: '9800000001' })
    const other = api.party.save({ party_type: 'CUSTOMER', name: 'Shah Jewellers' })
    const inStock = () => db.prepare(`SELECT COUNT(*) n FROM tag_stock WHERE status='IN_STOCK'`).get().n
    const before = inStock()

    section('Give goods')
    throws('seller required', () => api.sellerGoods.issue({ tag_ids: [a.id] }), /seller/i)
    throws('pieces required', () => api.sellerGoods.issue({ party_id: seller, tag_ids: [] }), /piece/i)
    throws('return date not before issue', () => api.sellerGoods.issue({ party_id: seller, tag_ids: [a.id], due_date: '2000-01-01' }), /return date/i)
    const s1 = api.sellerGoods.issue({ party_id: seller, tag_ids: [a.id, b.id, c.id, a.id], issue_date: today })
    check('duplicate scan is one piece', s1.items.length, 3)
    check('slip number', /^SG-\d+$/.test(s1.slip_no), true)
    check('all out', s1.items.every((i) => i.status === 'OUT'), true)
    check('still the shop\'s stock', inStock(), before)
    check('not saleable', saleable(a), false)
    throws('cannot be given twice', () => api.sellerGoods.issue({ party_id: other, tag_ids: [d.id, a.id] }), /already on hold/)
    check('refused slip holds nothing', saleable(d), true)
    throws('cannot go on a memo', () => api.memos.issue({ direction: 'OUT', tag_id: a.id, counterparty: 'X' }), /already on hold/)
    throws('tag cannot be deleted', () => api.tagStock.remove({ id: a.id }), /SG-/)
    throws('seller cannot be deleted', () => api.party.remove({ id: seller }), /goods/i)

    section('Only that seller can be billed')
    throws('walk-in refused', () => bill(null, [a]), /Mehta Jewellers/)
    throws('another party refused', () => bill(other, [a]), /Mehta Jewellers/)
    const item = (t) => api.sellerGoods.read({ id: s1.id }).items.find((i) => i.tag_id === t.id)
    check('refused bill changes nothing', item(a).status, 'OUT')
    const sale = bill(seller, [a, b])
    check('billed piece is sold', item(a).status, 'SOLD')
    check('slip names the bill', item(a).bill_no, sale.bill_no)
    check('tag sold', tagRow(a).status, 'SOLD')
    check('unbilled piece still out', item(c).status, 'OUT')
    const sum = () => api.sellerGoods.summary().find((r) => r.party_id === seller)
    check('summary pieces out', sum().out_pcs, 1)
    check('summary pieces sold', sum().sold_pcs, 2)
    check('money due is the khata', sum().balance, api.party.balance({ id: seller }).balance)
    check('money is due', sum().balance > 0, true)
    throws('sold piece cannot be returned on the slip', () => api.sellerGoods.returnItems({ issue_id: s1.id, item_ids: [item(a).id] }), /sold/i)

    section('Changing the bill')
    bill(seller, [a], { id: sale.id, bill_no: sale.bill_no })
    check('piece taken off the bill is with the seller again', item(b).status, 'OUT')
    check('and held', saleable(b), false)
    check('piece kept on the bill stays sold', item(a).status, 'SOLD')
    throws('bill cannot move to another party', () => bill(other, [a], { id: sale.id, bill_no: sale.bill_no }), /Mehta Jewellers/)
    check('failed edit changes nothing', item(a).status, 'SOLD')
    api.sale.remove({ id: sale.id })
    check('deleted bill puts it back with the seller', item(a).status, 'OUT')
    check('bill link cleared', item(a).sale_id, null)
    check('held again', saleable(a), false)

    section('Returned')
    const count = api.stockCount.create({})
    const expected = api.stockCount.sheet({ session_id: count.id }).rows.map((r) => r.id)
    check('stock count does not expect goods with a seller', [a, b, c].some((t) => expected.includes(t.id)), false)
    check('stock count expects the rest', expected.length, before - 3)
    api.sellerGoods.returnItems({ issue_id: s1.id, item_ids: [item(b).id, item(c).id] })
    check('returned', item(b).status, 'RETURNED')
    check('on sale again', saleable(b), true)
    throws('cannot return twice', () => api.sellerGoods.returnItems({ issue_id: s1.id, item_ids: [item(b).id] }), /already returned/i)
    check('slip still open', api.sellerGoods.list({ status: 'OPEN' }).rows.length, 1)
    const s2 = api.sellerGoods.issue({ party_id: other, tag_ids: [b.id] })
    check('returned piece can go to someone else', s2.items[0].status, 'OUT')
    bill(seller, [a])
    check('settled slip is closed', api.sellerGoods.list({ status: 'OPEN' }).rows.map((r) => r.slip_no).join(), s2.slip_no)
    check('closed list', api.sellerGoods.list({ status: 'CLOSED' }).rows.map((r) => r.slip_no).join(), s1.slip_no)
    check('search by tag', api.sellerGoods.list({ status: 'ALL', search: c.tag }).rows.map((r) => r.slip_no).join(), s1.slip_no)

    section('Sold, then back on a sales return')
    const a1 = tagRow(a)
    const saleId = Number(a1.sold_doc.split(':')[1])
    const ret = api.saleReturn.save({
      head: { return_date: today, party_id: seller, party_name: 'Mehta Jewellers', against_sale_id: saleId, gst_pct: 3 },
      items: [{ ...line(a), sale_line_no: 1 }],
    })
    check('returned piece on the shelf', saleable(a), true)
    const s3 = api.sellerGoods.issue({ party_id: other, tag_ids: [a.id] })
    throws('return cannot be undone while the piece is with a seller', () => api.saleReturn.remove({ id: ret.id }), /Shah Jewellers/)
    bill(seller, [a], { id: saleId })
    check('re-saving the old bill leaves the new slip alone', api.sellerGoods.read({ id: s3.id }).items[0].status, 'OUT')

    section('Overdue')
    db.prepare(`UPDATE seller_issue SET issue_date='2020-01-01', due_date='2020-01-10' WHERE id=?`).run(s2.id)
    check('overdue slip', api.sellerGoods.read({ id: s2.id }).overdue, 1)
    check('overdue pieces', api.sellerGoods.summary().find((r) => r.party_id === other).overdue_pcs, 1)

    section('Housekeeping')
    check('no broken links', db.pragma('foreign_key_check').length, 0)
    await require('../electron/backup.cjs').clearEntries({ dataDir: tmp, db: dbmod })
    check('clear entries empties slips', db.prepare('SELECT COUNT(*) n FROM seller_issue_item').get().n, 0)
  } catch (e) { fail++; console.log('  FAIL  crashed:', e.stack) }
  console.log(`\n${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
