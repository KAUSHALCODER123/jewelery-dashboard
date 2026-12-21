// Sellers' Goods — pieces handed to another jeweller to sell from their own shop.
// One slip per hand-over. A piece out with a seller is still the shop's stock
// (IN_STOCK) under a SELLER hold, so nothing else can sell, reserve or melt it.
//
// SOLD is never typed: only a saved sales bill to the same seller sets it
// (settleOnSale), and editing the piece off that bill or deleting the bill puts
// it back to OUT (reopenForSale). So a sold piece always has its bill.
const { get } = require('./db.cjs')
const calc = require('./calc.cjs')
const holds = require('./availability.cjs')
const audit = require('./audit.cjs')
const { availableTag, endHold, likeOf, pageOf } = require('./custody.cjs')

const HOLD = 'SELLER'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const slipNo = (id) => `SG-${id}`
const OVERDUE = `(s.due_date IS NOT NULL AND s.due_date < date('now','localtime'))`

// The hold belongs to the slip line, so one piece of a slip can end on its own.
const hold = (db, line, actor) => holds.placeHold(db, {
  tag_id: line.tag_id, kind: HOLD, source_type: 'seller_issue', source_id: line.id, actor, reason: slipNo(line.issue_id) })

function issue({ party_id, tag_ids, issue_date, due_date, remarks, actor }) {
  const db = get()
  const date = issue_date || calc.localISODate()
  const due = due_date || null
  const tags = [...new Set((tag_ids || []).map(Number).filter(Boolean))]
  if (!DATE.test(date) || (due && !DATE.test(due))) throw new Error('Enter a valid date')
  if (due && due < date) throw new Error('The return date cannot be before the date the goods are given')
  const id = db.transaction(() => {
    const party = party_id && db.prepare(`SELECT id FROM party WHERE id=?`).get(party_id)
    if (!party) throw new Error('Choose the seller who is taking the goods')
    if (!tags.length) throw new Error('Scan at least one piece to give')
    holds.sweepExpired(db, actor)
    const issueId = db.prepare(`INSERT INTO seller_issue (party_id, issue_date, due_date, remarks) VALUES (?,?,?,?)`)
      .run(party.id, date, due, String(remarks || '').trim()).lastInsertRowid
    const ins = db.prepare(`INSERT INTO seller_issue_item (issue_id, tag_id, gross_wt, net_wt, purity, fine_wt)
      VALUES (?,?,?,?,?,?)`)
    for (const tagId of tags) {
      const t = availableTag(db, tagId)
      const line = ins.run(issueId, t.id, t.gross_wt, t.net_wt, t.purity, t.final_wt).lastInsertRowid
      hold(db, { id: line, tag_id: t.id, issue_id: issueId }, actor)
    }
    audit.record(db, { actor, operation: 'SELLER.ISSUE', entity: 'seller_issue', entity_id: issueId,
      business_date: date, after: { party_id: party.id, tag_ids: tags } })
    return issueId
  })()
  return read({ id })
}

function returnItems({ issue_id, item_ids, return_date, actor }) {
  const db = get()
  const date = return_date || calc.localISODate()
  if (!DATE.test(date)) throw new Error('Enter a valid date')
  const ids = [...new Set((item_ids || []).map(Number).filter(Boolean))]
  if (!ids.length) throw new Error('Choose the pieces that came back')
  db.transaction(() => {
    for (const id of ids) {
      const l = db.prepare(`SELECT x.*, ts.tag FROM seller_issue_item x JOIN tag_stock ts ON ts.id=x.tag_id
        WHERE x.id=? AND x.issue_id=?`).get(id, issue_id)
      if (!l) throw new Error('That piece is not on this slip')
      if (l.status !== 'OUT') throw new Error(`${l.tag} is already ${l.status.toLowerCase()}`)
      db.prepare(`UPDATE seller_issue_item SET status='RETURNED', closed_date=? WHERE id=?`).run(date, id)
      endHold(db, HOLD, id, false, actor, `${slipNo(issue_id)} returned`)
    }
    audit.record(db, { actor, operation: 'SELLER.RETURN', entity: 'seller_issue', entity_id: issue_id,
      business_date: date, after: { item_ids: ids } })
  })()
  return read({ id: issue_id })
}

/** The open slip line holding a piece, with who has it. */
function openLine(db, tagId) {
  return db.prepare(`SELECT x.*, s.party_id, p.name AS party_name FROM seller_issue_item x
    JOIN seller_issue s ON s.id=x.issue_id JOIN party p ON p.id=s.party_id
    WHERE x.tag_id=? AND x.status='OUT'`).get(tagId)
}

/** Inside a bill's save: a piece out with a seller may be billed to that seller only. */
function settleOnSale(db, { tag, party_id, sale_id, bill_date, actor }) {
  const l = openLine(db, tag.id)
  if (!l) return
  if (Number(party_id) !== l.party_id) {
    throw new Error(`Tag ${tag.tag} is with ${l.party_name} (slip ${slipNo(l.issue_id)}). ` +
      `Bill it to ${l.party_name}, or mark it returned in Sellers' Goods first.`)
  }
  db.prepare(`UPDATE seller_issue_item SET status='SOLD', sale_id=?, closed_date=? WHERE id=?`)
    .run(sale_id, bill_date, l.id)
  endHold(db, HOLD, l.id, true, actor, `${slipNo(l.issue_id)} sold`)
}

/**
 * Before a bill is rewritten or deleted: the pieces it still holds go back to
 * being out with the seller. A piece that has since come back on a sales return
 * is no longer this bill's, so its line stays SOLD.
 */
function reopenForSale(db, { sale_id, actor }) {
  const lines = db.prepare(`SELECT x.* FROM seller_issue_item x JOIN tag_stock ts ON ts.id=x.tag_id
    WHERE x.sale_id=? AND x.status='SOLD' AND ts.sold_doc=?`).all(sale_id, `SALE:${sale_id}`)
  for (const l of lines) {
    db.prepare(`UPDATE seller_issue_item SET status='OUT', sale_id=NULL, closed_date=NULL WHERE id=?`).run(l.id)
    hold(db, l, actor)
  }
}

/** The latest slip a piece was ever on — a tag with slip history cannot be deleted. */
const slipOf = (db, tagId) => {
  const l = db.prepare(`SELECT issue_id FROM seller_issue_item WHERE tag_id=? ORDER BY id DESC LIMIT 1`).get(tagId)
  return l ? slipNo(l.issue_id) : null
}

const HEAD = `SELECT s.*, p.name AS party_name, p.mobile, p.address, p.gstin,
    COUNT(x.id) AS pcs, SUM(x.status='OUT') AS out_pcs, SUM(x.status='SOLD') AS sold_pcs,
    SUM(x.status='RETURNED') AS returned_pcs,
    COALESCE(SUM(CASE WHEN x.status='OUT' THEN x.net_wt END),0) AS out_net,
    (${OVERDUE} AND SUM(x.status='OUT') > 0) AS overdue
  FROM seller_issue s JOIN party p ON p.id=s.party_id JOIN seller_issue_item x ON x.issue_id=s.id`
const withNo = (r) => ({ ...r, slip_no: slipNo(r.id), out_net: calc.r3(r.out_net) })

function read({ id }) {
  const db = get()
  const head = db.prepare(`${HEAD} WHERE s.id=? GROUP BY s.id`).get(id)
  if (!head) throw new Error('Slip not found')
  const items = db.prepare(`SELECT x.*, ts.tag, ts.huid, i.name AS item_name, COALESCE(ty.name,'Gold') AS metal, b.bill_no
    FROM seller_issue_item x JOIN tag_stock ts ON ts.id=x.tag_id JOIN item i ON i.id=ts.item_id
    LEFT JOIN item_type ty ON ty.id=i.item_type_id LEFT JOIN sale b ON b.id=x.sale_id
    WHERE x.issue_id=? ORDER BY x.id`).all(id)
  return { ...withNo(head), items }
}

function list({ status = 'OPEN', party_id, search, page, pageSize } = {}) {
  const db = get()
  const open = `EXISTS (SELECT 1 FROM seller_issue_item o WHERE o.issue_id=s.id AND o.status='OUT')`
  const clauses = []
  const args = {}
  if (status === 'OPEN') clauses.push(open)
  if (status === 'CLOSED') clauses.push(`NOT ${open}`)
  if (party_id) { clauses.push('s.party_id=@party_id'); args.party_id = Number(party_id) }
  if (String(search || '').trim()) {
    clauses.push(`(p.name LIKE @q ESCAPE '\\' OR p.mobile LIKE @q ESCAPE '\\' OR ('SG-' || s.id) LIKE @q ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM seller_issue_item y JOIN tag_stock ts ON ts.id=y.tag_id JOIN item i ON i.id=ts.item_id
        WHERE y.issue_id=s.id AND (ts.tag LIKE @q ESCAPE '\\' OR i.name LIKE @q ESCAPE '\\')))`)
    args.q = likeOf(search)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) n FROM seller_issue s JOIN party p ON p.id=s.party_id ${where}`).get(args).n
  const pg = pageOf({ total, page, pageSize })
  const rows = db.prepare(`${HEAD} ${where} GROUP BY s.id ORDER BY s.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...args, limit: pg.pageSize, offset: pg.offset }).map(withNo)
  return { rows, page: pg.page, pageSize: pg.pageSize, total }
}

/** One row per seller. Weight is per metal: grams of gold and silver do not add up. */
function summary() {
  const db = get()
  const rows = db.prepare(`SELECT s.party_id, p.name AS party_name, p.mobile,
      SUM(x.status='OUT') AS out_pcs, SUM(x.status='SOLD') AS sold_pcs, SUM(x.status='RETURNED') AS returned_pcs,
      SUM(x.status='OUT' AND ${OVERDUE}) AS overdue_pcs,
      ROUND(p.opening_balance * (CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)
        + COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entry l WHERE l.party_id=p.id),0), 2) AS balance
    FROM seller_issue_item x JOIN seller_issue s ON s.id=x.issue_id JOIN party p ON p.id=s.party_id
    GROUP BY s.party_id ORDER BY out_pcs DESC, p.name COLLATE NOCASE`).all()
  const metals = db.prepare(`SELECT s.party_id, COALESCE(ty.name,'Gold') AS metal, SUM(x.net_wt) AS net_wt
    FROM seller_issue_item x JOIN seller_issue s ON s.id=x.issue_id JOIN tag_stock ts ON ts.id=x.tag_id
    JOIN item i ON i.id=ts.item_id LEFT JOIN item_type ty ON ty.id=i.item_type_id
    WHERE x.status='OUT' GROUP BY s.party_id, metal ORDER BY metal`).all()
  return rows.map((r) => ({ ...r, metals: metals.filter((m) => m.party_id === r.party_id)
    .map((m) => ({ metal: m.metal, net_wt: calc.r3(m.net_wt) })) }))
}

module.exports = { HOLD, issue, returnItems, read, list, summary, openLine, settleOnSale, reopenForSale, slipOf, slipNo }
