/**
 * The front desk: which shops exist and which browsers are signed in to them.
 * No books in here, only names, codes and hashed session tokens.
 */
const Database = require('better-sqlite3')
const crypto = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs')

const IDLE_MS = 12 * 3600e3 // a working day without a tap
const LONGEST_MS = 30 * 24 * 3600e3
const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex')
const cleanCode = (code) => String(code || '').trim().toLowerCase()

function openControl(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'shops'), { recursive: true })
  const db = new Database(path.join(dataDir, 'control.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.exec(`
    CREATE TABLE IF NOT EXISTS shop (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session (
      token_hash TEXT PRIMARY KEY, shop_id TEXT NOT NULL REFERENCES shop(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL, stamp TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_seen ON session(seen_at);`)
  const q = {
    find: db.prepare(`SELECT s.token_hash, s.shop_id, s.user_id, s.stamp, s.created_at, s.seen_at, p.code, p.name AS shop_name
      FROM session s JOIN shop p ON p.id = s.shop_id WHERE s.token_hash = ? AND p.active = 1`),
    seen: db.prepare('UPDATE session SET seen_at=? WHERE token_hash=?'),
    drop: db.prepare('DELETE FROM session WHERE token_hash=?'),
  }

  return {
    shopByCode: (code) => db.prepare('SELECT * FROM shop WHERE code=? AND active=1').get(cleanCode(code)),
    anyShop: (code) => db.prepare('SELECT * FROM shop WHERE code=?').get(cleanCode(code)),
    shops: () => db.prepare('SELECT * FROM shop ORDER BY created_at').all(),

    addShop({ code, name }) {
      const c = cleanCode(code)
      if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(c)) throw new Error('A shop code is 3 to 32 letters, digits or dashes')
      if (!String(name || '').trim()) throw new Error('Enter the shop name')
      if (db.prepare('SELECT 1 FROM shop WHERE code=?').get(c)) throw new Error(`The code "${c}" is already taken`)
      // The folder name is random, never the code, so a code can change hands later.
      const id = crypto.randomUUID()
      db.prepare('INSERT INTO shop (id, code, name, created_at) VALUES (?,?,?,?)').run(id, c, String(name).trim(), Date.now())
      return { id, code: c }
    },
    removeShop: (id) => db.prepare('DELETE FROM shop WHERE id=?').run(id),
    setActive(code, active) {
      const shop = db.prepare('SELECT * FROM shop WHERE code=?').get(cleanCode(code))
      if (!shop) throw new Error('No shop has that code')
      db.prepare('UPDATE shop SET active=? WHERE id=?').run(active ? 1 : 0, shop.id)
      if (!active) db.prepare('DELETE FROM session WHERE shop_id=?').run(shop.id)
    },

    signIn({ shopId, userId, stamp }) {
      const token = crypto.randomBytes(32).toString('base64url'), now = Date.now()
      db.prepare('DELETE FROM session WHERE seen_at < ? OR created_at < ?').run(now - IDLE_MS, now - LONGEST_MS)
      db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?)').run(hash(token), shopId, userId, stamp, now, now)
      return token
    },
    session(token) {
      if (!token) return null
      const s = q.find.get(hash(token)), now = Date.now()
      if (!s) return null
      if (now - s.seen_at > IDLE_MS || now - s.created_at > LONGEST_MS) { q.drop.run(s.token_hash); return null }
      if (now - s.seen_at > 5 * 60e3) q.seen.run(now, s.token_hash)
      return s
    },
    restamp: (s, stamp) => db.prepare('UPDATE session SET stamp=? WHERE token_hash=?').run(stamp, s.token_hash),
    signOut: (s) => q.drop.run(s.token_hash),
    close: () => db.close(),
  }
}

module.exports = { openControl, IDLE_MS, LONGEST_MS }
