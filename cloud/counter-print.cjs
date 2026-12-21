/**
 * Print at the counter: a tablet sends a finished bill here, and the computer
 * that has the printer takes it and prints it.
 *
 * One bill must come out of the printer once. Two browser windows on the
 * counter, or two counter computers, may ask at the same moment, so a job is
 * taken with a single UPDATE that only succeeds while it is still waiting. If a
 * window closes half way the job stays "printing" and is offered to a person to
 * print again; it is never repeated by itself, because a second copy of a bill
 * is a worse mistake than a late one.
 */
const MAX_HTML = 8 * 1024 * 1024

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cloud_print_job (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, html TEXT,
    sent_by TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    state TEXT NOT NULL DEFAULT 'WAITING' CHECK (state IN ('WAITING','PRINTING','PRINTED')),
    station TEXT, taken_at TEXT, printed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cloud_print_waiting ON cloud_print_job(id) WHERE state='WAITING';`)
}

const job = (db, id) => {
  const row = db.prepare('SELECT id, html FROM cloud_print_job WHERE id=?').get(id)
  if (!row) throw new Error('That print is no longer in the list')
  if (!row.html) throw new Error('That print is too old. Open the bill and print it again.')
  return row
}

const createCounterPrint = (get) => ({
  send: ({ title, html, actor }) => {
    if (typeof html !== 'string' || !html.trim()) throw new Error('There is nothing to print')
    if (html.length > MAX_HTML) throw new Error('This document is too large to send to the counter')
    const db = get()
    return db.transaction(() => {
      db.prepare("DELETE FROM cloud_print_job WHERE sent_at < datetime('now','localtime','-7 days')").run()
      db.prepare("UPDATE cloud_print_job SET html=NULL WHERE html IS NOT NULL AND sent_at < datetime('now','localtime','-2 days')").run()
      const id = Number(db.prepare('INSERT INTO cloud_print_job (title, html, sent_by) VALUES (?,?,?)')
        .run(String(title || 'Document').slice(0, 120), html, actor || '').lastInsertRowid)
      return { id }
    })()
  },
  /** Take the oldest waiting job, or null. Only one caller can ever get each job. */
  take: ({ station } = {}) => get().prepare(`UPDATE cloud_print_job
    SET state='PRINTING', station=?, taken_at=datetime('now','localtime')
    WHERE id=(SELECT id FROM cloud_print_job WHERE state='WAITING' AND html IS NOT NULL ORDER BY id LIMIT 1) AND state='WAITING'
    RETURNING id, title, html, sent_by`).get(String(station || '').slice(0, 60)) || null,
  done: ({ id }) => get().prepare("UPDATE cloud_print_job SET state='PRINTED', printed_at=datetime('now','localtime') WHERE id=? AND state='PRINTING'").run(id).changes === 1,
  again: ({ id }) => {
    const db = get()
    return db.prepare("UPDATE cloud_print_job SET state='WAITING', station=NULL, taken_at=NULL, printed_at=NULL WHERE id=? AND state<>'WAITING'").run(job(db, id).id).changes === 1
  },
  list: () => get().prepare(`SELECT id, title, sent_by, sent_at, state, station, printed_at, html IS NOT NULL AS can_print,
    state='PRINTING' AND taken_at < datetime('now','localtime','-2 minutes') AS stuck
    FROM cloud_print_job ORDER BY id DESC LIMIT 30`).all(),
})

module.exports = { setup, createCounterPrint }
