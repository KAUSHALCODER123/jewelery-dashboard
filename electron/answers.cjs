/**
 * Answers the app has already worked out, kept until something changes.
 *
 * SQLite counts every row this connection writes and notices when any other
 * connection has written. While neither has moved, the same question from the
 * same person has the same answer, so it is handed back as the text it was sent
 * as: no query, no conversion. Nothing has to remember to clear it, so a new
 * screen or a new save cannot forget to.
 */
const { localISODate } = require('./calc.cjs')

/** Groups whose answers depend on more than the books: files, printers, the network, who is signed in. */
const OUTSIDE = /^(auth|app|backup|gdrive|mobile|waBroadcast|rawPrint|photo|taxExport|counter):/
const KEEP_MS = 60_000 // some answers also depend on the clock

function createAnswers({ db, limit = 48_000_000 }) {
  let live = null, moved, others, state = '', size = 0
  const kept = new Map()
  const clear = () => { kept.clear(); size = 0 }

  function now() {
    if (db.get() !== live) { // the file was reopened, for example by a restore
      live = db.get(); clear()
      moved = live.prepare('SELECT total_changes() AS n')
      others = live.prepare('PRAGMA data_version')
    }
    return `${moved.get().n}.${others.get().data_version}.${localISODate()}`
  }

  return {
    /** A place for one answer. `text` is set when it is already known. */
    ask(user, channel, payload) {
      if (OUTSIDE.test(channel)) return { put() {} }
      const before = now()
      if (before !== state) { clear(); state = before }
      const key = `${user?.id}:${user?.role} ${channel} ${JSON.stringify(payload ?? null)}`
      const have = kept.get(key)
      if (have && Date.now() - have.at < KEEP_MS) return { text: have.text, more: have.more, put() {} }
      return {
        put(text, more) {
          // Something was written while it was being worked out, perhaps by the call itself.
          if (now() !== before || state !== before || text.length > limit / 4) return
          size += text.length - (kept.get(key)?.text.length ?? 0)
          kept.delete(key); kept.set(key, { text, more, at: Date.now() })
          for (const [old, a] of kept) { if (size <= limit) break; kept.delete(old); size -= a.text.length }
        },
      }
    },
  }
}

module.exports = { createAnswers }
