/**
 * Two people editing one bill.
 *
 * Every save replaces the whole document, so without a check the second person
 * to press Save silently wipes out the first one's change. Reading a document
 * hands the page a stamp of its stored rows; saving hands it back, and a save
 * whose stamp no longer matches the rows is refused.
 */
const crypto = require('node:crypto')

/** group → [table holding the document, ...[line table, its foreign key]] */
const DOCS = {
  sale: ['sale', ['sale_item', 'sale_id'], ['sale_urd', 'sale_id'], ['sale_payment', 'sale_id'], ['sale_metal', 'sale_id']],
  purchase: ['purchase', ['purchase_item', 'purchase_id']],
  urd: ['urd_bill', ['sale_urd', 'urd_bill_id']],
  order: ['order_booking', ['order_item', 'order_id'], ['order_urd', 'order_id']],
  saleReturn: ['sale_return', ['sale_return_item', 'return_id']],
  purchaseReturn: ['purchase_return', ['purchase_return_item', 'return_id']],
  stockSettlement: ['stock_settlement'],
  party: ['party'],
}

function stamp(db, group, id) {
  const [table, ...lines] = DOCS[group]
  const head = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id)
  if (!head) return ''
  const rows = lines.map(([t, key]) => db.prepare(`SELECT * FROM ${t} WHERE ${key}=? ORDER BY id`).all(id))
  return crypto.createHash('sha1').update(JSON.stringify([head, rows])).digest('base64url')
}

/** The saved document a call is about, or null when it is not about one. */
function docOf(channel, payload, result) {
  const [group, method] = channel.split(':')
  if (!DOCS[group] || !['read', 'save'].includes(method)) return null
  const id = payload?.head?.id ?? payload?.id ?? (method === 'save' ? result?.id ?? result : null)
  return Number.isSafeInteger(Number(id)) && Number(id) > 0 ? { group, id: Number(id) } : null
}

module.exports = { stamp, docOf, DOCS }
