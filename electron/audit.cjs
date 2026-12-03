// T05 — append-only application audit. Written inside the caller's
// transaction so a failed mutation leaves neither a posting nor a success audit.
const { get } = require('./db.cjs')

function recordStrict(db, { actor, operation, entity, entity_id, business_date, reason, before, after, correlation }, limit = false) {
    db.prepare(`INSERT INTO audit_event
      (actor, operation, entity, entity_id, business_date, event_time, reason, before_json, after_json, correlation_id)
      VALUES (?,?,?,?,?,datetime('now','localtime'),?,?,?,?)`).run(
      actor || '', operation || '', entity || '', entity_id == null ? null : Number(entity_id) || null,
      business_date || null, reason || '',
      before == null ? null : (limit ? JSON.stringify(before).slice(0, 8000) : JSON.stringify(before)),
      after == null ? null : (limit ? JSON.stringify(after).slice(0, 8000) : JSON.stringify(after)),
      correlation || null,
    )
}

function record(db, event) {
  try { recordStrict(db, event, true) } catch { /* legacy best-effort callers */ }
}

function list({ entity, entity_id, operation, actor, search, docNo, from, to, page, pageSize } = {}) {
  const db = get()
  const clauses = []
  const args = {}
  if (entity) { clauses.push('entity=@entity'); args.entity = entity }
  if (entity_id != null && entity_id !== '') { clauses.push('entity_id=@entity_id'); args.entity_id = Number(entity_id) }
  if (operation) { clauses.push('operation=@operation'); args.operation = operation }
  if (actor) { clauses.push('LOWER(actor)=LOWER(@actor)'); args.actor = String(actor).trim() }
  const q = String(search ?? docNo ?? '').trim()
  if (q) {
    args.qexact = q
    args.qlike = `%${q.replace(/[\\%_]/g, '\\$&')}%`
    clauses.push(`(CAST(entity_id AS TEXT)=@qexact OR entity LIKE @qlike ESCAPE '\\' OR operation LIKE @qlike ESCAPE '\\' OR actor LIKE @qlike ESCAPE '\\' OR reason LIKE @qlike ESCAPE '\\' OR COALESCE(before_json,'') LIKE @qlike ESCAPE '\\' OR COALESCE(after_json,'') LIKE @qlike ESCAPE '\\')`)
  }
  if (from) { clauses.push('date(event_time)>=@from'); args.from = from }
  if (to) { clauses.push('date(event_time)<=@to'); args.to = to }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) n FROM audit_event ${where}`).get(args).n
  const size = Math.max(10, Math.min(200, Math.trunc(Number(pageSize)) || 50))
  const pg = Math.max(1, Math.min(Math.max(1, Math.ceil(total / size)), Math.trunc(Number(page)) || 1))
  const rows = db.prepare(`SELECT * FROM audit_event ${where}
    ORDER BY id DESC LIMIT @limit OFFSET @offset`).all({ ...args, limit: size, offset: (pg - 1) * size })
  return { rows, page: pg, pageSize: size, total }
}

function facets() {
  const db = get()
  const actors = db.prepare(`SELECT DISTINCT actor FROM audit_event WHERE actor IS NOT NULL AND TRIM(actor) <> '' ORDER BY actor COLLATE NOCASE`).all().map(r => r.actor)
  const operations = db.prepare(`SELECT DISTINCT operation FROM audit_event WHERE operation IS NOT NULL AND TRIM(operation) <> '' ORDER BY operation COLLATE NOCASE`).all().map(r => r.operation)
  const entities = db.prepare(`SELECT DISTINCT entity FROM audit_event WHERE entity IS NOT NULL AND TRIM(entity) <> '' ORDER BY entity COLLATE NOCASE`).all().map(r => r.entity)
  return { actors, operations, entities }
}

module.exports = { record, recordStrict, list, facets }

