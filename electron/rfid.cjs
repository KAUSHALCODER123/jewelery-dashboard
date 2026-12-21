/**
 * RFID chips, alongside the barcode. A chip carries its own number, so each one
 * is linked to a piece (tag_stock.rfid) and from then on finds that piece
 * wherever its tag number would. Off until the owner switches it on in
 * Settings; while it is off a chip number resolves to nothing.
 *
 * Readers either type the number like a barcode scanner or save a file, so all
 * that ever arrives here is text.
 */
const { get } = require('./db.cjs')
const audit = require('./audit.cjs')

const MAX_TEXT = 5 * 1024 * 1024
// UHF chips send 24 hex digits, the cheap card readers 8 to 10 decimals. Asking
// for a digit keeps headings and names in a handheld's file from passing.
const CHIP = /^(?=.*\d)[0-9A-Z]{6,64}$/
// "E2 80 11 60 …" — bytes or words split up by the reader. Evenly split and
// long, so a date and time never looks like one.
const SPLIT_UP = /^(?:[0-9A-F]{2}(?:[ :-][0-9A-F]{2}){7,}|[0-9A-F]{4}(?:[ :-][0-9A-F]{4}){3,})$/

const enabled = (db) => db.prepare(`SELECT value FROM settings WHERE key='rfid_enabled'`).get()?.value === '1'

function normalize(raw) {
  const s = String(raw ?? '').replace(/^\uFEFF/, '').trim().replace(/^"(.*)"$/, '$1').trim().toUpperCase()
  return SPLIT_UP.test(s) ? s.replace(/[ :-]/g, '') : s
}

/** The tag number a scan stands for: itself, or the piece its chip is linked to. */
function toTag(db, code) {
  const raw = String(code ?? '').trim()
  if (!raw || !enabled(db)) return raw
  if (db.prepare(`SELECT 1 FROM tag_stock WHERE tag = ? COLLATE NOCASE`).get(raw)) return raw
  return holder(db, normalize(raw))?.tag ?? raw
}

const holder = (db, chip) => chip
  ? db.prepare(`SELECT ts.id, ts.tag, ts.status, ts.location, ts.net_wt, i.name AS item_name
      FROM tag_stock ts JOIN item i ON i.id = ts.item_id WHERE ts.rfid = ? AND ts.rfid <> ''`).get(chip)
  : undefined

/**
 * Every code in what a reader sent: one per line, several on a line, or a
 * handheld's CSV where the chip number sits beside a count, a time and a signal
 * strength. `skipped` counts lines with nothing usable on them.
 */
function parseCodes(text) {
  const s = String(text ?? '')
  if (s.length > MAX_TEXT) throw new Error('That file is too large to be a list of tags')
  const codes = []
  let skipped = 0
  let column = -1
  const lines = s.split(/\r\n|\r|\n/)
  let first = true
  for (const line of lines) {
    const cells = line.split(/[,;\t|]/).map(normalize)
    if (!cells.some(Boolean)) continue
    if (first) {
      first = false
      column = [/^(EPC|UII)/, /RFID/, /^(TAG|BARCODE)/].reduce((at, re) => at >= 0 ? at
        : cells.findIndex((c) => re.test(c) && !/\d/.test(c)), -1)
      if (column >= 0) continue
    }
    if (column >= 0) {
      if (cells[column]) codes.push(cells[column])
      else skipped++
    } else if (cells.filter(Boolean).length === 1) {
      codes.push(...cells.find(Boolean).split(/\s+/))
    } else {
      const chip = cells.filter((c) => CHIP.test(c))
      // A list of codes on one line, or one code among other columns: long hex
      // numbers are chips, and failing that the first cell that could be a tag.
      const hex = chip.filter((c) => /^[0-9A-F]{16,}$/.test(c))
      if (hex.length) codes.push(...hex)
      else if (chip.length) codes.push(chip[0])
      else skipped++
    }
  }
  return { codes, skipped }
}

/** What the Settings test box shows for a chip. Works with RFID still off. */
function check({ code } = {}) {
  const chip = normalize(code)
  return { code: chip, valid: CHIP.test(chip), piece: holder(get(), chip) ?? null }
}

function piece(db, id) {
  const p = db.prepare(`SELECT id, tag, status, rfid FROM tag_stock WHERE id = ?`).get(id)
  if (!p) throw new Error('That piece no longer exists')
  return p
}

function link({ id, code, replace = false, actor }) {
  const db = get()
  return db.transaction(() => {
    if (!enabled(db)) throw new Error('RFID is off. Switch it on in Settings → RFID first.')
    const p = piece(db, id)
    if (p.status !== 'IN_STOCK') throw new Error(`${p.tag} is not in stock, so an RFID chip cannot be linked to it`)
    const chip = normalize(code)
    if (db.prepare(`SELECT 1 FROM tag_stock WHERE tag = ? COLLATE NOCASE`).get(chip)) {
      throw new Error(`${chip} is a barcode tag number. Scan the RFID chip instead.`)
    }
    if (!CHIP.test(chip)) throw new Error('That does not look like an RFID chip number. Scan the chip again.')
    if (p.rfid === chip) return { id: p.id, tag: p.tag, rfid: chip }
    const other = holder(db, chip)
    if (other && !['SOLD', 'MELTED'].includes(other.status)) throw new Error(`This chip is already on ${other.tag}`)
    if (p.rfid && !replace) throw new Error(`${p.tag} already has an RFID chip`)
    const set = db.prepare(`UPDATE tag_stock SET rfid = ? WHERE id = ?`)
    // The old piece has left the shop, so its chip can be used again.
    if (other) set.run('', other.id)
    set.run(chip, p.id)
    audit.recordStrict(db, { actor, operation: 'RFID.LINK', entity: 'tag_stock', entity_id: p.id,
      reason: p.tag, before: { rfid: p.rfid, taken_from: other?.tag || '' }, after: { rfid: chip } })
    return { id: p.id, tag: p.tag, rfid: chip }
  })()
}

function unlink({ id, actor }) {
  const db = get()
  return db.transaction(() => {
    const p = piece(db, id)
    if (!p.rfid) return { id: p.id, tag: p.tag, rfid: '' }
    db.prepare(`UPDATE tag_stock SET rfid = '' WHERE id = ?`).run(p.id)
    audit.recordStrict(db, { actor, operation: 'RFID.UNLINK', entity: 'tag_stock', entity_id: p.id,
      reason: p.tag, before: { rfid: p.rfid }, after: { rfid: '' } })
    return { id: p.id, tag: p.tag, rfid: '' }
  })()
}

module.exports = { normalize, parseCodes, toTag, check, link, unlink }
