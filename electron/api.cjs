/**
 * All database operations, exposed to the renderer over IPC as `api.<channel>(payload)`.
 * Every write that touches more than one table runs inside a transaction.
 */
const { get, nextDocNo, peekDocNo, oldestOpenPurchase, TAG_PREFIX, TAG_NUMBER } = require('./db.cjs')
const calc = require('./calc.cjs')
const { validPhone } = require('./wa-phone.cjs')
const inventory = require('./inventory.cjs')
const erp = require('./erp.cjs')
const rfid = require('./rfid.cjs')
const doclock = require('./doclock.cjs')

const num = calc.num
const today = () => calc.localISODate()

/* ───────────────────────────── Company / settings ───────────────────────────── */

const company = {
  read: () => get().prepare(`SELECT * FROM company WHERE id = 1`).get(),
  save: (p) => {
    const db = get()
    const cur = db.prepare(`SELECT * FROM company WHERE id = 1`).get()
    const next = { ...cur, ...p, id: 1 }
    next.name_local = String(next.name_local ?? '').trim()
    next.address_local = String(next.address_local ?? '').trim()
    db.prepare(
      `UPDATE company SET name=@name, address=@address, phone=@phone, gstin=@gstin,
       state=@state, bank_name=@bank_name, account_no=@account_no, ifsc=@ifsc,
       branch=@branch, logo=@logo, fy_start=@fy_start, fy_end=@fy_end,
       declaration=@declaration, name_local=@name_local, address_local=@address_local WHERE id = 1`
    ).run(next)
    return next
  },
}

const settings = {
  all: () => {
    const rows = get().prepare(`SELECT key, value FROM settings`).all()
    return Object.fromEntries(rows.map((r) => [r.key, r.value]))
  },
  set: ({ key, value }) => {
    if (key === 'upi_vpa' && value !== '' && !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(value)) {
      throw new Error('Enter a valid UPI ID, such as shop@bank')
    }
    if (key === 'label_profile') {
      // Read back on every label print, so it must stay small and well formed.
      let p
      try { p = JSON.parse(value) } catch { throw new Error('The label setup could not be read') }
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('The label setup could not be read')
      if (String(value).length > 700000) throw new Error('The label image is too large. Use a smaller picture.')
      if (p.image && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(p.image)) {
        throw new Error('The label image must be a PNG or JPEG picture')
      }
    }
    get()
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?,?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, String(value))
    return true
  },
  savePrint: (values) => get().transaction(() => {
    for (const key of [
      'upi_vpa', 'upi_payee_name', 'upi_qr_on', 'print_language', 'print_bilingual',
      'tag_print_mode', 'tspl_printer', 'tspl_dpi', 'tspl_width_mm', 'tspl_height_mm',
      'tspl_gap_mm', 'tspl_offset_x_mm', 'tspl_offset_y_mm', 'tspl_code', 'tspl_density',
    ]) {
      if (Object.hasOwn(values, key)) settings.set({ key, value: values[key] })
    }
    return true
  })(),
}

/* ───────────────────────────── Simple masters ───────────────────────────── */

function simpleMaster(table) {
  return {
    list: () => get().prepare(`SELECT * FROM ${table} ORDER BY name`).all(),
    save: (p) => {
      const db = get()
      if (p.id) {
        db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(p.name, p.id)
        return p.id
      }
      const r = db.prepare(`INSERT INTO ${table} (name) VALUES (?)`).run(p.name)
      return r.lastInsertRowid
    },
    remove: ({ id }) => {
      get().prepare(`DELETE FROM ${table} WHERE id = ?`).run(id)
      return true
    },
  }
}

const itemType = simpleMaster('item_type')
const design = simpleMaster('design')

const itemGroup = {
  list: () =>
    get()
      .prepare(
        `SELECT g.*, t.name AS type_name
         FROM item_group g LEFT JOIN item_type t ON t.id = g.item_type_id
         ORDER BY g.name`
      )
      .all(),
  save: (p) => {
    const db = get()
    const print_name_local = p.print_name_local == null ? null : String(p.print_name_local).trim()
    if (p.id) {
      db.prepare(
        `UPDATE item_group SET name=@name, item_type_id=@item_type_id, purity=@purity,
           print_name_local=COALESCE(@print_name_local, print_name_local) WHERE id=@id`
      ).run({ ...p, print_name_local })
      return p.id
    }
    return db
      .prepare(
        `INSERT INTO item_group (name, item_type_id, purity, print_name_local)
         VALUES (@name, @item_type_id, @purity, COALESCE(@print_name_local, ''))`
      )
      .run({ ...p, print_name_local }).lastInsertRowid
  },
  remove: ({ id }) => {
    get().prepare(`DELETE FROM item_group WHERE id = ?`).run(id)
    return true
  },
}

function addPrintNames(db, lines) {
  const find = db.prepare(`SELECT COALESCE(NULLIF(i.print_name_local,''), g.print_name_local) AS print_name_local
    FROM item i LEFT JOIN item_group g ON g.id = i.item_group_id WHERE i.id = ?`)
  for (const line of lines) {
    if (line.item_id) line.print_name_local = find.get(line.item_id)?.print_name_local || ''
  }
}

/* ─────────────────────────── Branches & transfers ───────────────────────────
   A branch IS a location. `tag_stock.location` already records where a piece is,
   so a transfer moves that field and writes a document saying who moved what and
   when. Keeping a second per-branch stock ledger would let two places disagree
   about where one physical ring is; this way there is only ever one answer.

   Only pieces still IN_STOCK can move, and a piece can only be sent from where
   it actually is — a transfer that could move a sold piece, or move it from the
   wrong branch, would silently invent stock at the destination.               */

const branch = {
  list: () => get().prepare(`SELECT * FROM branch ORDER BY is_main DESC, name`).all(),

  save: (p) => {
    const db = get()
    const name = String(p.name ?? '').trim()
    if (!name) throw new Error('Branch name is required')
    if (p.id) {
      const old = db.prepare(`SELECT name FROM branch WHERE id = ?`).get(p.id)
      db.prepare(`UPDATE branch SET name=?, address=?, is_main=? WHERE id=?`)
        .run(name, p.address ?? '', p.is_main ? 1 : 0, p.id)
      // Pieces carry the branch NAME, so renaming a branch has to carry them
      // along or they would all appear to be somewhere that no longer exists.
      if (old && old.name !== name) {
        db.prepare(`UPDATE tag_stock SET location = ? WHERE location = ?`).run(name, old.name)
        db.prepare(`UPDATE stock_transfer SET from_branch = ? WHERE from_branch = ?`).run(name, old.name)
        db.prepare(`UPDATE stock_transfer SET to_branch = ? WHERE to_branch = ?`).run(name, old.name)
      }
      return p.id
    }
    return db.prepare(`INSERT INTO branch (name, address, is_main) VALUES (?,?,?)`)
      .run(name, p.address ?? '', p.is_main ? 1 : 0).lastInsertRowid
  },

  remove: ({ id }) => {
    const db = get()
    const b = db.prepare(`SELECT name FROM branch WHERE id = ?`).get(id)
    if (!b) return true
    const held = db.prepare(`SELECT COUNT(*) c FROM tag_stock WHERE location = ? AND status = 'IN_STOCK'`)
      .get(b.name).c
    if (held) throw new Error(`${b.name} still holds ${held} piece(s) — move them first.`)
    db.prepare(`DELETE FROM branch WHERE id = ?`).run(id)
    return true
  },

  /** Pieces on hand at each branch, for the transfer screen and the stock report. */
  stock: () =>
    get().prepare(
      `SELECT COALESCE(NULLIF(TRIM(location),''),'(unassigned)') AS branch,
              COUNT(*) AS pieces,
              ROUND(SUM(gross_wt),3) AS gross_wt, ROUND(SUM(final_wt),3) AS fine_wt,
              ROUND(SUM(final_wt * purchase_rate),2) AS cost_value
       FROM tag_stock WHERE status = 'IN_STOCK'
       GROUP BY branch ORDER BY branch`
    ).all(),
}

const stockTransfer = {
  list: ({ from, to } = {}) =>
    get().prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM stock_transfer_item i WHERE i.transfer_id = t.id) AS pieces
       FROM stock_transfer t
       WHERE (@from = '' OR t.transfer_date >= @from) AND (@to = '' OR t.transfer_date <= @to)
       ORDER BY t.transfer_date DESC, t.id DESC`
    ).all({ from: from ?? '', to: to ?? '' }),

  read: ({ id }) => {
    const db = get()
    const t = db.prepare(`SELECT * FROM stock_transfer WHERE id = ?`).get(id)
    if (!t) return null
    t.items = db.prepare(
      `SELECT i.*, ts.status, it.name AS item_name, ts.gross_wt, ts.final_wt, ts.location
       FROM stock_transfer_item i
       JOIN tag_stock ts ON ts.id = i.tag_stock_id
       JOIN item it ON it.id = ts.item_id
       WHERE i.transfer_id = ? ORDER BY i.id`
    ).all(id)
    return t
  },

  save: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const from_branch = String(p.from_branch ?? '').trim()
      const to_branch = String(p.to_branch ?? '').trim()
      if (!from_branch || !to_branch) throw new Error('Choose both branches')
      if (from_branch === to_branch) throw new Error('The two branches are the same')
      // A piece scanned twice is still one piece. Without this the document
      // would claim two were moved and the count would be wrong for ever.
      const tags = [...new Set((p.tags || []).map((t) => String(t).trim()).filter(Boolean))]
      if (!tags.length) throw new Error('Scan at least one tag to transfer')

      const rows = []
      for (const tag of tags) {
        const ts = db.prepare(`SELECT * FROM tag_stock WHERE tag = ? COLLATE NOCASE`).get(tag)
        if (!ts) throw new Error(`${tag} is not a known tag`)
        if (ts.status !== 'IN_STOCK') throw new Error(`${tag} is not in stock — it cannot be moved`)
        if ((ts.location || '') !== from_branch) {
          throw new Error(`${tag} is at ${ts.location || '(unassigned)'}, not ${from_branch}`)
        }
        rows.push(ts)
      }

      const doc_no = p.doc_no || nextDocNo('TRANSFER', 'TR')
      const id = db.prepare(
        `INSERT INTO stock_transfer (doc_no, transfer_date, from_branch, to_branch, remarks)
         VALUES (?,?,?,?,?)`
      ).run(doc_no, p.transfer_date || today(), from_branch, to_branch, p.remarks ?? '').lastInsertRowid

      const ins = db.prepare(
        `INSERT INTO stock_transfer_item (transfer_id, tag_stock_id, tag, from_location)
         VALUES (?,?,?,?)`
      )
      const move = db.prepare(`UPDATE tag_stock SET location = ? WHERE id = ?`)
      for (const ts of rows) {
        ins.run(id, ts.id, ts.tag, ts.location || '')
        move.run(to_branch, ts.id)
      }
      return { id, doc_no, moved: rows.length }
    })
    return tx()
  },

  /**
   * Undo a transfer, putting every piece back where it came from.
   *
   * Only if the piece is still where this document left it. If a later transfer
   * has since moved it on, undoing this one would teleport it backwards past a
   * document that is still standing — so the later one has to go first.
   */
  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const doc = db.prepare(`SELECT * FROM stock_transfer WHERE id = ?`).get(id)
      if (!doc) return true
      const items = db.prepare(`SELECT * FROM stock_transfer_item WHERE transfer_id = ?`).all(id)
      for (const i of items) {
        const ts = db.prepare(`SELECT tag, location, status FROM tag_stock WHERE id = ?`).get(i.tag_stock_id)
        if (!ts || ts.status !== 'IN_STOCK') continue
        if ((ts.location || '') !== doc.to_branch) {
          const later = db.prepare(
            `SELECT t.doc_no FROM stock_transfer_item x
             JOIN stock_transfer t ON t.id = x.transfer_id
             WHERE x.tag_stock_id = ? AND t.id > ? ORDER BY t.id LIMIT 1`
          ).get(i.tag_stock_id, id)
          throw new Error(
            later
              ? `${ts.tag} has since been moved by ${later.doc_no} — undo that one first.`
              : `${ts.tag} is no longer at ${doc.to_branch}, so this cannot be undone.`
          )
        }
      }
      const back = db.prepare(`UPDATE tag_stock SET location = ? WHERE id = ? AND status = 'IN_STOCK'`)
      for (const i of items) back.run(i.from_location, i.tag_stock_id)
      db.prepare(`DELETE FROM stock_transfer WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/* ─────────────────────────── Grid Settings ───────────────────────────
   The column chooser behind every grid's `GS` button — which columns show, in
   what order, under what heading and at what width. The spec calls it a shared
   component rather than a per-screen feature, so it is one table and one hook.

   Stored preferences are RECONCILED against the columns the code actually has:
   a saved column the code has dropped is discarded, and a column added since the
   preference was saved appears at the end rather than vanishing. Otherwise a
   release that adds a column would hide it from everyone who had ever opened
   the chooser.                                                                 */

const gridPref = {
  read: ({ key }) => {
    const row = get().prepare(`SELECT config FROM grid_pref WHERE grid_key = ?`).get(key)
    if (!row) return []
    try {
      const v = JSON.parse(row.config)
      return Array.isArray(v) ? v : []
    } catch {
      return []   // a corrupt preference is not worth failing a screen over
    }
  },

  save: ({ key, config }) => {
    if (!key) throw new Error('Grid key is required')
    const clean = (Array.isArray(config) ? config : []).map((c) => ({
      key: String(c.key),
      label: c.label == null ? '' : String(c.label),
      width: Math.max(0, num(c.width)),
      visible: c.visible === false ? false : true,
    }))
    get()
      .prepare(
        `INSERT INTO grid_pref (grid_key, config) VALUES (?,?)
         ON CONFLICT (grid_key) DO UPDATE SET config = excluded.config`
      )
      .run(key, JSON.stringify(clean))
    return true
  },

  reset: ({ key }) => {
    get().prepare(`DELETE FROM grid_pref WHERE grid_key = ?`).run(key)
    return true
  },

  all: () => get().prepare(`SELECT * FROM grid_pref ORDER BY grid_key`).all(),
}

/* ─────────────────── Making Master / Wastage Master ───────────────────
   Default making charges and wastage percentages, so the shop types them once
   instead of on every tag, bill and purchase. A rule sits on an item or on an
   item group; the item's own rule wins, exactly as a specific price overrides a
   list price.

   Defaults are applied in the FORMS, not on save. A making charge of zero is a
   real answer — a shop does give making free — so the engine must never quietly
   substitute a master value for a nil the user meant. The form seeds the field,
   the user sees the number, and what they leave there is what is stored.       */

const rateMaster = {
  KINDS: ['MAKING', 'WASTAGE'],

  list: ({ kind } = {}) =>
    get()
      .prepare(
        `SELECT r.*,
                CASE r.scope WHEN 'ITEM' THEN i.name ELSE g.name END AS ref_name,
                CASE r.scope WHEN 'ITEM' THEN ig.name ELSE gt.name END AS ref_detail
         FROM rate_master r
         LEFT JOIN item       i  ON r.scope = 'ITEM'  AND i.id = r.ref_id
         LEFT JOIN item_group ig ON ig.id = i.item_group_id
         LEFT JOIN item_group g  ON r.scope = 'GROUP' AND g.id = r.ref_id
         LEFT JOIN item_type  gt ON gt.id = g.item_type_id
         WHERE (@kind = '' OR r.kind = @kind)
         ORDER BY r.kind, r.scope DESC, ref_name`
      )
      .all({ kind: kind ?? '' }),

  save: (p) => {
    const db = get()
    if (!rateMaster.KINDS.includes(p.kind)) throw new Error('Unknown rate type')
    if (!['ITEM', 'GROUP'].includes(p.scope)) throw new Error('Choose an item or a group')
    if (!p.ref_id) throw new Error(p.scope === 'ITEM' ? 'Select an item' : 'Select an item group')
    const row = {
      kind: p.kind, scope: p.scope, ref_id: p.ref_id,
      per_gram: num(p.per_gram), flat: p.kind === 'MAKING' ? num(p.flat) : 0,
    }
    if (row.per_gram < 0 || row.flat < 0) throw new Error('A rate cannot be negative')
    if (row.kind === 'WASTAGE' && row.per_gram > 100) throw new Error('Wastage cannot exceed 100%')
    // One rule per target: saving the same target again replaces it rather than
    // leaving two rules with no way to tell which one applies.
    db.prepare(
      `INSERT INTO rate_master (kind, scope, ref_id, per_gram, flat)
       VALUES (@kind,@scope,@ref_id,@per_gram,@flat)
       ON CONFLICT (kind, scope, ref_id)
       DO UPDATE SET per_gram = excluded.per_gram, flat = excluded.flat`
    ).run(row)
    return db
      .prepare(`SELECT id FROM rate_master WHERE kind=? AND scope=? AND ref_id=?`)
      .get(row.kind, row.scope, row.ref_id).id
  },

  remove: ({ id }) => {
    get().prepare(`DELETE FROM rate_master WHERE id = ?`).run(id)
    return true
  },

  /**
   * The defaults that apply to one item, and where each came from — the forms
   * show the source so a surprising number can be traced to the rule that set it.
   */
  resolve: ({ itemId }) => {
    const db = get()
    const out = {
      making_per_gram: 0, making_flat: 0, making_from: '',
      wastage_pct: 0, wastage_from: '',
    }
    if (!itemId) return out
    const item = db
      .prepare(
        `SELECT i.id, i.item_group_id, g.name AS group_name
         FROM item i LEFT JOIN item_group g ON g.id = i.item_group_id WHERE i.id = ?`
      )
      .get(itemId)
    if (!item) return out

    // 'ITEM' sorts after 'GROUP', so DESC puts the item's own rule first.
    const pick = (kind) =>
      db
        .prepare(
          `SELECT * FROM rate_master
           WHERE kind = @kind
             AND ((scope = 'ITEM' AND ref_id = @item)
               OR (scope = 'GROUP' AND ref_id = @group))
           ORDER BY scope DESC LIMIT 1`
        )
        .get({ kind, item: item.id, group: item.item_group_id ?? 0 })

    const mk = pick('MAKING')
    if (mk) {
      out.making_per_gram = num(mk.per_gram)
      out.making_flat = num(mk.flat)
      out.making_from = mk.scope === 'ITEM' ? 'this item' : item.group_name || 'its group'
    }
    const ws = pick('WASTAGE')
    if (ws) {
      out.wastage_pct = num(ws.per_gram)
      out.wastage_from = ws.scope === 'ITEM' ? 'this item' : item.group_name || 'its group'
    }
    return out
  },
}

/* ───────────────────────────── Item master ───────────────────────────── */

/**
 * The document tables that carry an item on a line, and the word to call each one
 * when naming it to the shop. Deleting an item used to look only at tag_stock and
 * item_stock, so an item that had been bought or billed but never tagged walked
 * past both guards and died on the foreign key as a bare "FOREIGN KEY constraint
 * failed" — the one error nobody in the shop can act on. The head is LEFT JOINed
 * so a line whose document is already gone still counts as a blocker.
 */
const ITEM_ON_DOCUMENT = [
  { lines: 'sale_item', head: 'sale', fk: 'sale_id', no: 'bill_no', what: 'bill' },
  { lines: 'sale_return_item', head: 'sale_return', fk: 'return_id', no: 'return_no', what: 'sales return' },
  { lines: 'purchase_item', head: 'purchase', fk: 'purchase_id', no: 'invoice_no', what: 'purchase' },
  { lines: 'purchase_return_item', head: 'purchase_return', fk: 'return_id', no: 'return_no', what: 'purchase return' },
  { lines: 'refinery_item', head: 'refinery', fk: 'refinery_id', no: 'invoice_no', what: 'refining entry' },
  { lines: 'order_item', head: 'order_booking', fk: 'order_id', no: 'order_no', what: 'order' },
]

/**
 * An opening weight or a count correction — the shop's own figure rather than a
 * document's. These are the only rows of a loose item's lot that can be taken back
 * on their own; every other row belongs to a document and goes when it does.
 */
const isManualMovement = (r) =>
  r.doc_id == null && (r.doc_type === 'OPENING' || r.doc_type === 'ADJUST')

/** "1 tag", "3 tags" — a count written into a sentence, not a form. */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`

/** "A, B and C" — how this file already lists things inside an error. */
const andAll = (parts) =>
  !parts.length ? ''
    : parts.length === 1 ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

/**
 * Everything still holding an item: its tags, the documents it is written on, and
 * — for a loose item — the entries of its own weight lot. Read in one pass so a
 * refusal can name all of them at once instead of the shop discovering them one
 * at a time.
 */
function itemBlockers(db, id) {
  const tags = db.prepare(`SELECT COUNT(*) c FROM tag_stock WHERE item_id = ?`).get(id).c
  const docs = []
  for (const d of ITEM_ON_DOCUMENT) {
    const rows = db.prepare(
      `SELECT h.${d.no} AS no FROM ${d.lines} l
       LEFT JOIN ${d.head} h ON h.id = l.${d.fk}
       WHERE l.item_id = ? ORDER BY l.id`
    ).all(id)
    // A line whose head is already gone still holds the foreign key, so it counts —
    // it just cannot be named by number.
    for (const r of new Set(rows.map((x) => (x.no ? `${d.what} ${x.no}` : `a removed ${d.what}`)))) {
      docs.push(r)
    }
  }
  const lot = db.prepare(
    `SELECT doc_type, doc_no, doc_id FROM item_stock WHERE item_id = ? ORDER BY id`
  ).all(id)
  // A loose item's sale writes both a bill line and a lot row for the same event.
  // Already-named documents are left out of onDoc, or the shop is told to delete
  // bill Service1 twice and reads it as two bills.
  const named = new Set(docs.map((d) => d.split(' ').pop()))
  return {
    tags,
    docs,
    manual: lot.filter(isManualMovement),
    onDoc: [...new Set(lot.filter((r) => !isManualMovement(r) && !named.has(r.doc_no))
      .map((r) => `${r.doc_type.toLowerCase().replace(/_/g, ' ')} ${r.doc_no || ''}`.trim()))],
  }
}

/**
 * The sentence a refused delete leaves behind. "This item already has weight
 * movements" is a fact the shopkeeper can do nothing with; naming the bills and
 * the ledger entries turns it into the next click.
 */
function blockedItemMessage(name, b) {
  const why = []
  const how = []
  if (b.tags) {
    why.push(`it has ${plural(b.tags, 'stock tag')}`)
    how.push('remove its pieces from Tag & Barcode')
  }
  const documents = [...b.docs, ...b.onDoc]
  if (documents.length) {
    why.push(`it is on ${andAll(documents)}`)
    how.push('delete those documents')
  }
  if (b.manual.length) {
    why.push(`its weight ledger holds ${plural(b.manual.length, 'hand-typed entry', 'hand-typed entries')}`)
    how.push(
      `clear ${b.manual.length === 1 ? 'it' : 'them'} from the weight ledger ` +
      '(click the grams in Item Creation)'
    )
  }
  const advice = andAll(how)
  return `Cannot delete "${name}": ${andAll(why)}. ` +
    (advice ? `${advice.charAt(0).toUpperCase()}${advice.slice(1)} first.` : '')
}

const item = {
  page: inventory.items,
  list: ({ search } = {}) => {
    const where = search ? `WHERE i.name LIKE '%' || @search || '%'` : ''
    return get()
      .prepare(
        // Each stock table is added up once and joined on, not once per item.
        `WITH shelf AS (
           SELECT item_id, COUNT(*) AS pieces, SUM(gross_wt) AS gross, SUM(net_wt) AS net
             FROM tag_stock WHERE status = 'IN_STOCK' GROUP BY item_id),
         -- When stock of this item was last labelled, and how much went in that
         -- day, so Tags & Barcode can say "last added on 16-12".
         tagged AS (
           SELECT item_id, entry_date, COUNT(*) AS pieces, SUM(net_wt) AS net
             FROM tag_stock WHERE entry_date IS NOT NULL GROUP BY item_id, entry_date),
         latest AS (
           SELECT item_id, MAX(entry_date) AS entry_date FROM tagged GROUP BY item_id),
         lot AS (
           SELECT item_id,
                  SUM(CASE WHEN direction = 'IN' THEN gross_wt ELSE -gross_wt END) AS gross,
                  SUM(CASE WHEN direction = 'IN' THEN qty ELSE -qty END) AS qty
             FROM item_stock GROUP BY item_id)
         SELECT i.*, t.name AS type_name, g.name AS group_name, g.purity AS group_purity,
                d.name AS design_name,
                COALESCE(shelf.pieces, 0) AS in_stock_count,
                COALESCE(shelf.gross, 0) AS in_stock_gross,
                COALESCE(shelf.net, 0) AS in_stock_net,
                latest.entry_date AS last_tagged_date,
                COALESCE(tagged.pieces, 0) AS last_tagged_pieces,
                COALESCE(tagged.net, 0) AS last_tagged_net,
                COALESCE(lot.gross, 0) AS loose_wt,
                COALESCE(lot.qty, 0) AS loose_qty
         FROM item i
         LEFT JOIN item_type  t ON t.id = i.item_type_id
         LEFT JOIN item_group g ON g.id = i.item_group_id
         LEFT JOIN design     d ON d.id = i.design_id
         LEFT JOIN shelf  ON shelf.item_id = i.id
         LEFT JOIN latest ON latest.item_id = i.id
         LEFT JOIN tagged ON tagged.item_id = i.id AND tagged.entry_date = latest.entry_date
         LEFT JOIN lot    ON lot.item_id = i.id
         ${where}
         ORDER BY i.name`
      )
      .all({ search: search ?? '' })
  },

  save: (p) => {
    const db = get()
    const previous = p.id ? db.prepare('SELECT tag_prefix FROM item WHERE id = ?').get(p.id) : null
    const requestedPrefix = String(p.tag_prefix ?? previous?.tag_prefix ?? '').trim().toUpperCase()
    // A prefix ending in a digit would run into its own serial: G2's G200001
    // reads as piece 200001 of G. So it must end in a letter or a hyphen.
    if (requestedPrefix && !/^[A-Z](?:[A-Z0-9-]{0,10}[A-Z-])?$/.test(requestedPrefix)) {
      throw new Error('Tag prefix: up to 12 letters, digits or hyphens, starting with a letter and not ending in a digit (use RING-22K, not RING-22).')
    }
    const tag_prefix = requestedPrefix || (p.name || '').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM'
    const print_name_local = p.print_name_local == null ? null : String(p.print_name_local).trim()
    const row = { reorder_level: 0, stock_mode: 'TAG', ...p, tag_prefix, print_name_local }
    if (!['LOOSE_WT', 'LOOSE_QTY_WT'].includes(row.stock_mode)) row.stock_mode = 'TAG'
    if (p.id) {
      // How an item is stocked decides where its stock LIVES — tag_stock for a
      // tagged piece, item_stock for a lot. Flipping it once either table has
      // rows would strand them: the pieces would vanish from the tag grid, or a
      // lot's grams would stop being counted, with no document to explain it.
      const was = db.prepare(`SELECT stock_mode FROM item WHERE id = ?`).get(p.id)?.stock_mode
      if (was && was !== row.stock_mode) {
        const held = db.prepare(`SELECT COUNT(*) c FROM tag_stock WHERE item_id = ?`).get(p.id).c
          + db.prepare(`SELECT COUNT(*) c FROM item_stock WHERE item_id = ?`).get(p.id).c
        if (held) {
          throw new Error(
            'Cannot change how this item is stocked: it already has stock against it. ' +
            'Clear the stock first, or create a new item.'
          )
        }
      }
      db.prepare(
        `UPDATE item SET name=@name, item_type_id=@item_type_id, item_group_id=@item_group_id,
         design_id=@design_id, weight_mode=@weight_mode, stock_mode=@stock_mode, uom=@uom,
         hsn=@hsn, tag_prefix=@tag_prefix, image=@image, reorder_level=@reorder_level,
         print_name_local=COALESCE(@print_name_local, print_name_local)
         WHERE id=@id`
      ).run(row)
      return p.id
    }
    return db
      .prepare(
        `INSERT INTO item (name, item_type_id, item_group_id, design_id, weight_mode, stock_mode,
         uom, hsn, tag_prefix, image, reorder_level, print_name_local)
         VALUES (@name, @item_type_id, @item_group_id, @design_id, @weight_mode, @stock_mode,
         @uom, @hsn, @tag_prefix, @image, @reorder_level, COALESCE(@print_name_local, ''))`
      )
      .run(row).lastInsertRowid
  },

  remove: ({ id }) => {
    const db = get()
    // One refusal, naming everything in the way. The item row is kept either way —
    // deleting it must not be the thing that fails when the name cannot be read.
    const name = db.prepare(`SELECT name FROM item WHERE id = ?`).get(id)?.name || 'This item'
    const b = itemBlockers(db, id)
    if (b.tags || b.docs.length || b.onDoc.length || b.manual.length) {
      throw new Error(blockedItemMessage(name, b))
    }
    db.prepare(`DELETE FROM item WHERE id = ?`).run(id)
    return true
  },

  /**
   * What stands in the way of deleting one item, for the confirm dialog to say up
   * front. The dialog used to promise a delete the API was always going to refuse.
   */
  blockers: ({ id }) => {
    const db = get()
    const name = db.prepare(`SELECT name FROM item WHERE id = ?`).get(id)?.name || 'This item'
    const b = itemBlockers(db, id)
    const blocked = !!(b.tags || b.docs.length || b.onDoc.length || b.manual.length)
    return { id, name, blocked, message: blocked ? blockedItemMessage(name, b) : '' }
  },
}

/* ───────────────────────────── Tagged stock / barcode ───────────────────────────── */

/** Next free tag for an item, e.g. RIN00004. */
function makeTag(db, itemId) {
  const it = db.prepare(`SELECT name, tag_prefix FROM item WHERE id = ?`).get(itemId)
  const prefix =
    it?.tag_prefix || (it?.name || 'ITM').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'ITM'
  // Every new label asks for the highest number after this prefix. The first query
  // reads one entry of idx_stock_serial however many tags there are. An old prefix
  // ending in a digit cannot be told from its number there, so it walks its tags.
  const max = /[0-9]$/.test(prefix)
    ? db.prepare(
        `SELECT COALESCE(MAX(CAST(SUBSTR(tag, @from) AS INTEGER)), 0) n FROM tag_stock
         WHERE tag LIKE @like AND SUBSTR(tag, @from) <> '' AND SUBSTR(tag, @from) NOT GLOB '*[^0-9]*'`
      ).get({ like: `${prefix}%`, from: prefix.length + 1 }).n
    : db.prepare(
        `SELECT ${TAG_NUMBER} n FROM tag_stock WHERE ${TAG_PREFIX} = ? COLLATE NOCASE
         ORDER BY ${TAG_NUMBER} DESC LIMIT 1`
      ).get(prefix)?.n ?? 0
  return `${prefix}${String(max + 1).padStart(5, '0')}`
}

/**
 * The group a piece is shown under. A group is a karat of a metal (18K Gold,
 * 22K Gold), so a piece is shown in the group of its own metal whose purity it
 * carries — a 91.6 piece of an item kept under 18K Gold reads 22K Gold, and the
 * group totals count it there. The item's own group wins a tie, a purity no
 * group matches keeps the item's group, and the Old Gold / Old Silver groups
 * (metal bought back, not pieces for sale) are never picked. Needs `ts` (tag_stock) and `g` (the
 * item's group) in scope.
 */
const PIECE_GROUP = `CASE WHEN g.id IS NULL OR ABS(g.purity - ts.purity) < 0.05 THEN g.name
  ELSE COALESCE((
    SELECT g2.name FROM item_group g2
    WHERE g2.item_type_id = g.item_type_id AND ABS(g2.purity - ts.purity) < 0.05
      AND g2.name NOT LIKE 'Old %'
    ORDER BY g2.id LIMIT 1
  ), g.name) END`

const tagStock = {
  page: inventory.stock,
  facets: inventory.facets,
  list: ({ status, search, itemId, printed, ids } = {}) => {
    const clauses = []
    // Exactly these pieces — used to print labels straight after a save.
    if (Array.isArray(ids)) {
      clauses.push(ids.length ? `ts.id IN (${ids.map((id) => Number(id) || 0).join(',')})` : '0')
    }
    if (status && status !== 'ALL') clauses.push(`ts.status = @status`)
    if (itemId) clauses.push(`ts.item_id = @itemId`)
    if (search) clauses.push(`(ts.tag LIKE '%'||@search||'%' OR i.name LIKE '%'||@search||'%')`)
    // "Not Printed Only" — reprint protection, so a label is not run twice.
    if (printed === 'NO') clauses.push(`COALESCE(ts.label_printed_at,'') = ''`)
    if (printed === 'YES') clauses.push(`COALESCE(ts.label_printed_at,'') <> ''`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT ts.*, i.name AS item_name, ${PIECE_GROUP} AS group_name, i.uom,
                pu.invoice_no AS purchase_no
         FROM tag_stock ts
         JOIN item i ON i.id = ts.item_id
         LEFT JOIN item_group g ON g.id = i.item_group_id
         LEFT JOIN purchase pu ON pu.id = ts.purchase_id
         ${where}
         ORDER BY ts.tag`
      )
      .all({ status: status ?? '', search: search ?? '', itemId: itemId ?? 0 })
  },

  nextTag: ({ itemId }) => makeTag(get(), itemId),

  /**
   * Record that labels were printed. Called after the print dialog, so a sheet
   * the user cancelled is not counted — the whole point of "Not Printed Only" is
   * that it lists what still needs a label, and marking on open would empty it.
   */
  markPrinted: ({ ids, copies = 1 }) => {
    const db = get()
    const stamp = calc.localStamp()
    const n = Math.max(1, num(copies))
    const tx = db.transaction(() => {
      const up = db.prepare(
        `UPDATE tag_stock SET label_printed_at = ?, label_print_count = label_print_count + ?
         WHERE id = ?`
      )
      for (const id of ids || []) up.run(stamp, n, id)
      return { marked: (ids || []).length, at: stamp }
    })
    return tx()
  },

  /** Undo a mark — the printer jammed and the labels never came out. */
  clearPrinted: ({ ids }) => {
    const db = get()
    const tx = db.transaction(() => {
      const up = db.prepare(
        `UPDATE tag_stock SET label_printed_at = '', label_print_count = 0 WHERE id = ?`
      )
      for (const id of ids || []) up.run(id)
      return { cleared: (ids || []).length }
    })
    return tx()
  },

  /** Bulk-save the barcode grid. Rows without an id are inserted with a fresh tag. */
  saveBatch: ({ itemId, rows }) => {
    const db = get()
    const tx = db.transaction(() => {
      const out = []
      // A loose item's stock is its lot, by weight. A tag on it would sit apart
      // from that lot: selling grams would come off the lot (driving it below
      // zero) while the tag went on showing the full weight on the shelf.
      if (isLooseItem(db, itemId) && rows.some((r) => !r.id)) {
        throw new Error(
          'This item is sold loose by weight, so it cannot be tagged. ' +
          "Enter its weight as the lot's opening stock or on a purchase instead."
        )
      }
      const metal = itemMetal(db, itemId)
      const DEFAULTS = {
        gross_wt: 0, black_beads: 0, bag_wt: 0, stone_wt: 0, stone_rate: 0, diamond_wt: 0,
        diamond_rate: 0, purity: 0, mkg_per_gm: 0,
        hallmark_charges: 0, purchase_rate: 0, huid: '', gst_pct: 3, qty: 0,
        location: 'Shop', category: '', salesman: '', shelf_tray: '', size: '',
      }
      for (const raw of rows) {
        const net = calc.netWeight(raw)
        const final_wt = calc.fineWeight(net, raw.purity)
        const r = { ...DEFAULTS, ...raw, item_id: itemId, net_wt: net, final_wt }
        r.entry_date = r.entry_date || today()

        let tagId
        if (r.id) {
          const cur = db.prepare('SELECT * FROM tag_stock WHERE id = ?').get(r.id)
          if (!cur || cur.item_id !== Number(itemId)) throw new Error('Tag no longer exists for this item')
          if (cur.status === 'SOLD') throw new Error(`${cur.tag} has been sold ? edit the bill it is on, not the stock report.`)
          db.prepare(
            `UPDATE tag_stock SET gross_wt=@gross_wt, black_beads=@black_beads, bag_wt=@bag_wt,
             stone_wt=@stone_wt,
             stone_rate=@stone_rate, diamond_wt=@diamond_wt, diamond_rate=@diamond_rate,
             net_wt=@net_wt, purity=@purity, final_wt=@final_wt, mkg_per_gm=@mkg_per_gm,
             hallmark_charges=@hallmark_charges, purchase_rate=@purchase_rate,
             huid=@huid, gst_pct=@gst_pct, qty=@qty, location=@location,
             category=@category, salesman=@salesman, shelf_tray=@shelf_tray, size=@size
             WHERE id=@id`
          ).run(r)
          tagId = r.id
        } else {
          r.tag = r.tag || makeTag(db, itemId)
          tagId = db
            .prepare(
              `INSERT INTO tag_stock (tag, item_id, gross_wt, black_beads, bag_wt, stone_wt,
               stone_rate, diamond_wt, diamond_rate, net_wt, purity, final_wt, mkg_per_gm,
               hallmark_charges,
               purchase_rate, huid, gst_pct, qty, location, category, salesman, shelf_tray, size,
               entry_date)
               VALUES (@tag,@item_id,@gross_wt,@black_beads,@bag_wt,@stone_wt,@stone_rate,@diamond_wt,
               @diamond_rate,@net_wt,@purity,@final_wt,
               @mkg_per_gm,@hallmark_charges,@purchase_rate,@huid,@gst_pct,@qty,@location,
               @category,@salesman,@shelf_tray,@size,@entry_date)`
            )
            .run(r).lastInsertRowid
        }

        // Tagging a piece brings metal INTO stock — post it so the day book and
        // stock position see the inflow, not just the sale's outflow.
        db.prepare(`DELETE FROM loose_stock WHERE doc_type='OPENING' AND doc_id=?`).run(tagId)
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, is_tagged, entry_date) VALUES (?,?,?,?,'OPENING',?,?,'IN',1,?)`
        ).run(metal, num(r.gross_wt), num(r.net_wt), num(r.final_wt), tagId, r.tag || '', r.entry_date)

        out.push(tagId)
      }
      return out
    })
    return tx()
  },

  /**
   * Correct pieces in place from the Stock Report grid.
   *
   * Only pieces still IN_STOCK may be touched: a sold piece's weights and purity
   * are already priced on a bill, so silently rewriting them here would leave the
   * invoice and the stock disagreeing with no trace of which was right. Correct
   * the bill instead.
   *
   * Net and fine weight are always recomputed rather than accepted from the grid,
   * and the metal inflow booked when the tag was made is re-posted to match, so a
   * correction moves the stock position instead of only the printed row.
   */
  updateRows: ({ rows }) => {
    const db = get()
    const EDITABLE = [
      'gross_wt', 'black_beads', 'bag_wt', 'stone_wt', 'stone_rate', 'diamond_wt', 'diamond_rate',
      'purity', 'mkg_per_gm', 'hallmark_charges', 'purchase_rate', 'qty',
      'huid', 'location', 'category', 'salesman', 'shelf_tray', 'size',
    ]
    const tx = db.transaction(() => {
      let updated = 0
      const relabel = []
      for (const raw of rows || []) {
        if (!raw?.id) continue
        const cur = db.prepare(`SELECT * FROM tag_stock WHERE id = ?`).get(raw.id)
        if (!cur) throw new Error(`Tag ${raw.tag || raw.id} no longer exists`)
        if (cur.status === 'SOLD') {
          throw new Error(`${cur.tag} has been sold — edit the bill it is on, not the stock report.`)
        }
        const r = { ...cur }
        for (const k of EDITABLE) if (raw[k] !== undefined) r[k] = raw[k]
        r.net_wt = calc.netWeight(r)
        r.final_wt = calc.fineWeight(r.net_wt, r.purity)
        // The label prints gross, net and purity. When one of them moves the
        // label on the piece is wrong, so it goes back to "Not printed" and
        // turns up in the reprint list on Tag & Barcode.
        const labelStale = num(cur.gross_wt) !== num(r.gross_wt)
          || num(cur.net_wt) !== num(r.net_wt) || num(cur.purity) !== num(r.purity)
        r.label_printed_at = labelStale ? '' : (cur.label_printed_at || '')

        db.prepare(
          `UPDATE tag_stock SET gross_wt=@gross_wt, black_beads=@black_beads, bag_wt=@bag_wt,
           stone_wt=@stone_wt,
           stone_rate=@stone_rate, diamond_wt=@diamond_wt, diamond_rate=@diamond_rate,
           net_wt=@net_wt, purity=@purity, final_wt=@final_wt, mkg_per_gm=@mkg_per_gm,
           hallmark_charges=@hallmark_charges, purchase_rate=@purchase_rate, qty=@qty,
           huid=@huid, location=@location, category=@category, salesman=@salesman,
           shelf_tray=@shelf_tray, size=@size, label_printed_at=@label_printed_at WHERE id=@id`
        ).run(r)
        if (labelStale) relabel.push(r.id)

        db.prepare(`DELETE FROM loose_stock WHERE doc_type='OPENING' AND doc_id=?`).run(r.id)
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, is_tagged, entry_date) VALUES (?,?,?,?,'OPENING',?,?,'IN',1,?)`
        ).run(itemMetal(db, r.item_id), num(r.gross_wt), num(r.net_wt), num(r.final_wt),
              r.id, r.tag, r.entry_date || today())
        updated++
      }
      /** Pieces whose printed label no longer matches — offered for reprint. */
      return { updated, relabel }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const row = db.prepare(`SELECT tag, status, sold_doc FROM tag_stock WHERE id = ?`).get(id)
    if (row?.status === 'SOLD') throw new Error('Cannot delete a tag that has been sold.')
    // A melted piece left stock on a refining document, which still books it
    // out. Deleting the tag takes back the inflow it came in on, and the tagged
    // stock goes short by the piece.
    if (row && row.status !== 'IN_STOCK') {
      throw new Error(
        `${row.tag} has been ${row.status === 'MELTED' ? 'sent for refining' : row.status.toLowerCase()}` +
        ' — delete that document instead.'
      )
    }
    // A transfer document names this piece. Deleting the tag would break the
    // foreign key and surface as a bare "FOREIGN KEY constraint failed"; say
    // which document is in the way instead.
    const onTransfer = db.prepare(
      `SELECT t.doc_no FROM stock_transfer_item i
       JOIN stock_transfer t ON t.id = i.transfer_id
       WHERE i.tag_stock_id = ? ORDER BY t.id LIMIT 1`
    ).get(id)
    if (onTransfer) {
      throw new Error(
        `This piece is on transfer ${onTransfer.doc_no} — delete that transfer first.`
      )
    }
    const onSlip = erp.sellerGoods.slipOf(db, id)
    if (onSlip) throw new Error(`This piece is on seller slip ${onSlip} — it cannot be deleted.`)
    return db.transaction(() => {
      db.prepare(`DELETE FROM loose_stock WHERE doc_type='OPENING' AND doc_id=?`).run(id)
      db.prepare(`DELETE FROM tag_stock WHERE id = ?`).run(id)
      return true
    })()
  },

  /** Look up a tag for the sales grid (by tag code, exact). */
  findByTag: ({ tag }) =>
    get()
      .prepare(
        `SELECT ts.*, i.name AS item_name, i.hsn, ${PIECE_GROUP} AS group_name
         FROM tag_stock ts JOIN item i ON i.id = ts.item_id
         LEFT JOIN item_group g ON g.id = i.item_group_id
         WHERE ts.tag = ? COLLATE NOCASE`
      )
      .get(rfid.toTag(get(), tag)),

  /** Type-ahead for the sales grid: "Ring : 22K Gold : RIN00001 : 10.000 : 10.000". */
  search: ({ q, includeSold = false }) =>
    get()
      .prepare(
        `SELECT ts.id, ts.tag, ts.gross_wt, ts.net_wt, ts.stone_wt, ts.purity,
                ts.mkg_per_gm, ts.hallmark_charges, ts.huid, ts.qty, ts.location, ts.status,
                i.id AS item_id, i.name AS item_name, i.hsn, ${PIECE_GROUP} AS group_name
         FROM tag_stock ts JOIN item i ON i.id = ts.item_id
         LEFT JOIN item_group g ON g.id = i.item_group_id
         WHERE (i.name LIKE '%'||@q||'%' OR ts.tag LIKE '%'||@q||'%')
           AND (@includeSold = 1 OR ts.status = 'IN_STOCK')
         ORDER BY i.name, ts.tag LIMIT 50`
      )
      .all({ q: q ?? '', includeSold: includeSold ? 1 : 0 }),
  /** T03 ranked + paged billing lookup: exact tag/HUID first, path to every match. */
  searchPaged: (p = {}) => erp.tagSearchPaged(p),
  /** T01 exact identifier lookup, distinct from broad substring search. */
  exact: (p = {}) => inventory.exactLookup(p),
  rfidCheck: rfid.check, linkRfid: rfid.link, unlinkRfid: rfid.unlink,
}

/* ─────────────────────── Loose weight-wise items (mani, fuli) ───────────────────────
   Goods the shop buys and sells by the gram out of a common lot rather than as
   tagged pieces. 100 g of mani comes in, 10 g goes out on a bill, 90 g is left.

   Kept apart from loose metal on purpose: these grams are beads, not gold, so
   they must never reach a fine-weight khata or a metal valuation. */

const looseItem = {
  /**
   * Every LOOSE_WT item with its running weight balance, whether or not it has
   * ever moved — an item at zero still has to be visible, otherwise a shop that
   * has sold out cannot tell the item apart from one it never created.
   */
  balances: ({ search } = {}) => {
    const db = get()
    const where = search ? `AND i.name LIKE '%' || @search || '%'` : ''
    return db.prepare(
      `SELECT i.id, i.name, i.uom, i.stock_mode, i.hsn, g.name AS group_name, g.purity AS group_purity,
              COALESCE(SUM(CASE WHEN s.direction = 'IN'  THEN s.gross_wt ELSE 0 END), 0) AS in_wt,
              COALESCE(SUM(CASE WHEN s.direction = 'OUT' THEN s.gross_wt ELSE 0 END), 0) AS out_wt,
              COALESCE(SUM(CASE WHEN s.direction = 'IN'  THEN s.gross_wt
                                ELSE -s.gross_wt END), 0) AS balance_wt,
              COALESCE(SUM(CASE WHEN s.direction = 'IN' THEN s.qty ELSE 0 END), 0) AS in_qty,
              COALESCE(SUM(CASE WHEN s.direction = 'OUT' THEN s.qty ELSE 0 END), 0) AS out_qty,
              COALESCE(SUM(CASE WHEN s.direction = 'IN' THEN s.qty ELSE -s.qty END), 0) AS balance_qty
       FROM item i
       LEFT JOIN item_group g ON g.id = i.item_group_id
       LEFT JOIN item_stock s ON s.item_id = i.id
       WHERE i.stock_mode IN ('LOOSE_WT','LOOSE_QTY_WT') ${where}
       GROUP BY i.id
       ORDER BY i.name`
    ).all({ search: search ?? '' }).map((r) => ({
      ...r,
      in_wt: calc.r3(r.in_wt),
      out_wt: calc.r3(r.out_wt),
      balance_wt: calc.r3(r.balance_wt),
      in_qty: calc.r3(r.in_qty), out_qty: calc.r3(r.out_qty), balance_qty: calc.r3(r.balance_qty),
    }))
  },

  /** Every movement of one loose item, oldest first, with a running balance. */
  ledger: ({ item_id, from, to }) => {
    const db = get()
    const clauses = ['item_id = @item_id']
    if (from) clauses.push('entry_date >= @from')
    if (to) clauses.push('entry_date <= @to')
    const rows = db.prepare(
      `SELECT * FROM item_stock WHERE ${clauses.join(' AND ')}
       ORDER BY entry_date, id`
    ).all({ item_id, from: from ?? '', to: to ?? '' })
    const prior = from ? db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN gross_wt ELSE -gross_wt END),0) wt,
      COALESCE(SUM(CASE WHEN direction='IN' THEN qty ELSE -qty END),0) qty FROM item_stock WHERE item_id=? AND entry_date<?`).get(item_id,from) : {wt:0,qty:0}
    let bal = num(prior.wt), qtyBal = num(prior.qty)
    return rows.map((r) => {
      bal += r.direction === 'IN' ? r.gross_wt : -r.gross_wt
      qtyBal += r.direction === 'IN' ? num(r.qty) : -num(r.qty)
      // A document's own movement is not the shop's to strike out — it belongs to
      // the bill. An opening weight or a correction is, so the ledger says which
      // rows carry a way out.
      return { ...r, balance_wt: calc.r3(bal), balance_qty: calc.r3(qtyBal), removable: isManualMovement(r) ? 1 : 0 }
    })
  },

  /**
   * Weight already on hand the day the shop starts using the software. Re-running
   * it for an item replaces that item's opening rather than adding a second one,
   * so a corrected figure does not double the lot.
   */
  opening: ({ item_id, gross_wt, qty, rate, entry_date, remark }) => {
    const db = get()
    return db.transaction(() => {
    if (!isLooseItem(db, item_id)) {
      throw new Error('Opening weight can only be set on a weight-wise (loose) item.')
    }
    const wt = num(gross_wt)
    const counted = db.prepare('SELECT stock_mode FROM item WHERE id=?').get(item_id)?.stock_mode === 'LOOSE_QTY_WT'
    if (counted) {
      if (!Number.isFinite(Number(qty)) || !Number.isInteger(Number(qty)) || Number(qty) < 0) throw new Error('Enter a non-negative whole opening quantity.')
      const openedQty = db.prepare("SELECT COALESCE(SUM(qty),0) n FROM item_stock WHERE item_id=? AND doc_type='OPENING'").get(item_id).n
      if (looseQtyOnHand(db,item_id) - openedQty + num(qty) < 0) throw new Error('Opening quantity would leave negative stock.')
    }
    if (wt < 0) throw new Error('Opening weight cannot be negative.')
    // Correcting the opening downwards must not leave the lot owing weight it has
    // already billed out. 40 g opening with 30 g sold cannot be corrected to 25.
    const opened = db.prepare(
      `SELECT COALESCE(SUM(gross_wt),0) v FROM item_stock
       WHERE doc_type = 'OPENING' AND item_id = ?`).get(item_id).v
    const after = calc.r3(looseOnHand(db, item_id) - opened + wt)
    if (after < 0) {
      throw new Error(
        `An opening of ${wt} g would leave ${after} g on hand — ` +
        `more has already gone out on documents than that.`
      )
    }
    db.prepare(`DELETE FROM item_stock WHERE doc_type = 'OPENING' AND item_id = ?`).run(item_id)
    postItemStock(db, {
      item_id, gross_wt: wt, rate: num(rate), amount: calc.r2(wt * num(rate)),
      qty: num(qty),
      doc_type: 'OPENING', doc_no: 'OPENING', direction: 'IN',
      remark: remark ?? '', entry_date: entry_date || today(),
    })
    return true
    })()
  },

  /**
   * A manual correction after a physical count — the lot weighed 88 g when the
   * books said 90 g. Booked as its own movement so the shortage stays visible
   * instead of being edited into a purchase.
   */
  adjust: ({ item_id, gross_wt, qty, remark, entry_date }) => {
    const db = get()
    if (!isLooseItem(db, item_id)) {
      throw new Error('Only a weight-wise (loose) item can be adjusted by weight.')
    }
    const diff = num(gross_wt)
    const counted = db.prepare('SELECT stock_mode FROM item WHERE id=?').get(item_id)?.stock_mode === 'LOOSE_QTY_WT'
    const qtyDiff = counted ? Number(qty || 0) : 0
    if (!Number.isFinite(qtyDiff) || !Number.isInteger(qtyDiff)) throw new Error('Quantity correction must be a whole number.')
    if (!diff && !qtyDiff) throw new Error('Enter how much weight or quantity to add or remove.')
    if (counted && looseQtyOnHand(db,item_id) + qtyDiff < 0) throw new Error('Quantity correction would leave negative stock.')
    // A count can find a shortage, but it cannot find less than nothing — a
    // correction that takes the lot below zero is a typo, not a shortage.
    const onHand = looseOnHand(db, item_id)
    if (diff < 0 && Math.abs(diff) > onHand) {
      throw new Error(`Only ${onHand} g is on hand — a shortage of ${Math.abs(diff)} g cannot be booked.`)
    }
    db.transaction(() => {
      for (const direction of ['IN','OUT']) {
        const sign = direction === 'IN' ? 1 : -1
        postItemStock(db, {
          item_id, gross_wt: diff * sign > 0 ? Math.abs(diff) : 0,
          qty: qtyDiff * sign > 0 ? Math.abs(qtyDiff) : 0,
          doc_type: 'ADJUST', doc_no: 'ADJUST', direction,
          remark: remark ?? '', entry_date: entry_date || today(),
        })
      }
    })()
    return true
  },

  /**
   * Take one hand-typed entry back out of a loose item's lot — an opening weight
   * or a count correction. Both are the shop's own figure, not a document's, so a
   * figure entered in error has to be undoable: booked once, an ADJUST row had no
   * way out of the table at all, which left the item undeletable forever. A row
   * that belongs to a document is refused — that movement goes when the document
   * does, and striking it out here would leave the bill and the books disagreeing.
   *
   * The grams still have to be there to strike out: clearing a 40 g opening after
   * 30 g went out on a bill would leave the lot owing 10 g it never held.
   */
  clearMovement: ({ id }) => {
    const db = get()
    const row = db.prepare(`SELECT * FROM item_stock WHERE id = ?`).get(id)
    if (!row) throw new Error('That entry is no longer in the ledger.')
    if (!isManualMovement(row)) {
      throw new Error(
        `${row.doc_no || row.doc_type} is a document — delete the document itself, not its movement.`
      )
    }
    const signed = row.direction === 'IN' ? row.gross_wt : -row.gross_wt
    const counted = db.prepare('SELECT stock_mode FROM item WHERE id=?').get(row.item_id)?.stock_mode === 'LOOSE_QTY_WT'
    if (counted && looseQtyOnHand(db,row.item_id) - (row.direction === 'IN' ? num(row.qty) : -num(row.qty)) < 0) throw new Error('Clearing this entry would leave negative quantity.')
    const after = calc.r3(looseOnHand(db, row.item_id) - signed)
    if (after < -0.0005) {
      throw new Error(
        `Clearing this entry would leave ${after} g on hand — ` +
        `more has already gone out on documents than that. Delete those documents instead.`
      )
    }
    db.prepare(`DELETE FROM item_stock WHERE id = ?`).run(id)
    return true
  },
}

/* ───────────────────────────── Loose (untagged) metal ─────────────────────────────
   Bars, scrap and metal back from the refiner sit here until they are made into
   pieces. Turning loose metal into tagged stock must MOVE the weight, not add it
   — otherwise buying 100 g and then tagging 100 g of ornaments would read as 200 g. */

const looseStock = {
  /**
   * Opening loose metal — bullion, scrap and old gold already in the safe on the
   * day the shop moves onto this software.
   *
   * Tagged pieces have always had a way in (the tag grid); loose metal did not,
   * which left a shop switching over with a choice between entering its bullion
   * as a fake purchase — inventing a supplier liability that does not exist —
   * or leaving it off the books entirely. Neither is acceptable, so this is the
   * one supported route.
   *
   * It is deliberately NOT a purchase: nobody is owed for it, and it must not
   * touch anyone's khata. It is stock the shop already owns.
   */
  opening: (p) => {
    const db = get()
    const metal = METAL_TYPES.has(p.metal) ? p.metal : 'Gold'
    const fine = num(p.fine_wt)
    if (fine <= 0) throw new Error('Enter the fine weight of the metal on hand')
    const gross = num(p.gross_wt) || fine
    const net = num(p.net_wt) || gross
    if (net < fine - 0.0005) {
      throw new Error('Fine weight cannot exceed net weight')
    }
    const tx = db.transaction(() => {
      // One opening row per metal, replaced on re-entry rather than added to —
      // a shop correcting the figure it typed on day one must not end up with
      // both attempts on the books.
      db.prepare(
        `DELETE FROM loose_stock WHERE doc_type = 'OPENING' AND doc_no = ? AND metal = ?`
      ).run('OPENING-LOOSE', metal)
      db.prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_no,
         direction, is_urd, is_tagged, entry_date)
         VALUES (?,?,?,?,'OPENING','OPENING-LOOSE','IN',0,0,?)`
      ).run(metal, gross, net, fine, p.entry_date || today())
      return { metal, fine_wt: calc.r3(fine) }
    })
    return tx()
  },

  /** What was entered as opening loose metal, per metal. */
  openingBalances: () =>
    get().prepare(
      `SELECT metal, gross_wt, net_wt, fine_wt, entry_date FROM loose_stock
       WHERE doc_type = 'OPENING' AND doc_no = 'OPENING-LOOSE' ORDER BY metal`
    ).all(),

  /** How much loose metal is on hand, and where it came from. */
  summary: ({ metal = 'Gold' } = {}) => {
    const db = get()
    const bal = (where, params = {}) =>
      db.prepare(
        `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) fine,
                COALESCE(SUM(CASE WHEN direction='IN' THEN gross_wt ELSE -gross_wt END),0) gross,
                COALESCE(SUM(CASE WHEN direction='IN' THEN net_wt ELSE -net_wt END),0) net
         FROM loose_stock WHERE metal = @metal AND ${where}`
      ).get({ metal, ...params })

    const loose = bal(`is_tagged = 0 AND is_urd = 0`)
    const urd = bal(`is_tagged = 0 AND is_urd = 1`)
    const tagged = bal(`is_tagged = 1`)

    const sources = db
      .prepare(
        `SELECT doc_type,
                COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) fine
         FROM loose_stock WHERE metal = ? AND is_tagged = 0
         GROUP BY doc_type HAVING ABS(fine) > 0.0005 ORDER BY fine DESC`
      )
      .all(metal)

    return {
      metal,
      loose_fine: calc.r3(loose.fine),
      loose_gross: calc.r3(loose.gross),
      urd_fine: calc.r3(urd.fine),
      tagged_fine: calc.r3(tagged.fine),
      available_fine: calc.r3(loose.fine + urd.fine),
      // Net grams, for the Tag & Barcode band: the counter reads weights the way
      // the purchase line does. Fine stays the basis of the overdraw check.
      loose_net: calc.r3(loose.net),
      urd_net: calc.r3(urd.net),
      available_net: calc.r3(loose.net + urd.net),
      total_fine: calc.r3(loose.fine + urd.fine + tagged.fine),
      sources: sources.map((s) => ({ ...s, fine: calc.r3(s.fine) })),
    }
  },

  /** Every loose movement, newest first — the audit trail behind the figure. */
  ledger: ({ metal = 'Gold', from, to } = {}) =>
    get()
      .prepare(
        `SELECT * FROM loose_stock
         WHERE metal = @metal AND is_tagged = 0
           AND (@from = '' OR entry_date >= @from) AND (@to = '' OR entry_date <= @to)
         ORDER BY entry_date DESC, id DESC LIMIT 200`
      )
      .all({ metal, from: from ?? '', to: to ?? '' }),

  /**
   * Turn loose metal into tagged pieces.
   * Creates the tags and books the same fine weight OUT of the loose pool, so the
   * shop's total metal is unchanged — it has only changed form.
   */
  convert: ({ itemId, rows, entry_date, allowOverdraw = false, purchaseId = null }) => {
    const db = get()
    const tx = db.transaction(() => {
      if (!itemId) throw new Error('Choose which item these pieces are')
      const filled = (rows || []).filter((r) => num(r.gross_wt) > 0 || num(r.qty) > 0)
      if (!filled.length) throw new Error('Enter at least one piece')

      // The pool is per metal: silver payal come out of the silver pool, not
      // the gold one.
      const metal = itemMetal(db, itemId)
      // 'ALL' spreads the batch over every open purchase of this metal, oldest
      // invoice first, so a day's labelling clears the backlog in the order it
      // arrived without picking each invoice by hand.
      const fromAll = purchaseId === 'ALL'
      const purchase = purchaseId && !fromAll
        ? db.prepare(`SELECT id, invoice_no, metal FROM purchase WHERE id = ?`).get(purchaseId)
        : null
      if (purchaseId && !fromAll && !purchase) throw new Error('That purchase no longer exists')
      if (purchase && purchase.metal !== metal) {
        throw new Error(
          `${purchase.invoice_no} is a ${purchase.metal} purchase — these pieces are ${metal}.`
        )
      }
      const openPurchases = fromAll
        ? db.prepare(
            `SELECT id, invoice_no, invoice_date, metal FROM purchase
             WHERE metal = ? ORDER BY invoice_date, id`
          ).all(metal)
          .map((p) => ({ ...p, left: purchaseTally(db, p.id).pending_net }))
          .filter((p) => p.left > 0.005)
        : []
      if (fromAll && !openPurchases.length) {
        throw new Error(`No ${metal} purchase has metal waiting to be labelled.`)
      }

      const before = looseStock.summary({ metal })
      const needed = calc.r3(
        filled.reduce((s, r) => s + calc.fineWeight(calc.netWeight(r), r.purity), 0)
      )
      if (!allowOverdraw && needed > before.available_fine + 0.0005) {
        throw new Error(
          `Only ${before.available_fine.toFixed(3)} g of loose metal is available, ` +
          `but these pieces need ${needed.toFixed(3)} g.`
        )
      }

      const date = entry_date || today()
      // The conversion date belongs on the pieces too, not just on the metal
      // movement. Dating them today instead would restart their age clock, so a
      // piece converted last year would read as new stock in the ageing report.
      const ids = tagStock.saveBatch({
        itemId, rows: filled.map((r) => ({ ...r, entry_date: r.entry_date || date })),
      })

      // Mark the new tags as having come from loose stock — and from which
      // purchase, so the invoice can tally its weight against its labels.
      const mark = db.prepare(
        `UPDATE tag_stock SET source = 'PURCHASE', purchase_id = ? WHERE id = ?`
      )
      // From all purchases: each piece goes to the oldest invoice that still has
      // room for its net weight; when none has room, to the one with the most
      // left, so the overrun is flagged on a single invoice rather than spread.
      const used = []
      const pieceNet = filled.map((r) => calc.r3(calc.netWeight(r)))
      ids.forEach((id, i) => {
        let pu = purchase
        if (fromAll) {
          const net = pieceNet[i]
          pu = openPurchases.find((p) => p.left + 0.005 >= net)
            || openPurchases.reduce((best, p) => (!best || p.left > best.left ? p : best), null)
          pu.left = calc.r3(pu.left - net)
          if (!used.includes(pu)) used.push(pu)
        }
        mark.run(pu ? pu.id : null, id)
      })
      const tallies = fromAll
        ? used.map((p) => ({ id: p.id, invoice_no: p.invoice_no, ...purchaseTally(db, p.id) }))
        : []

      // Take the same weight out of the loose pool.
      const gross = calc.r3(filled.reduce((s, r) => s + num(r.gross_wt), 0))
      const net = calc.r3(filled.reduce((s, r) => s + calc.netWeight(r), 0))
      db.prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
         direction, is_tagged, entry_date)
         VALUES (?,?,?,?,'CONVERT',?,?,'OUT',0,?)`
      ).run(metal, gross, net, needed, ids[0] ?? null,
            purchase ? `${ids.length} tags · ${purchase.invoice_no}`
              : fromAll ? `${ids.length} tags · ${used.map((p) => p.invoice_no).join(', ')}`
              : `${ids.length} tags`, date)

      const after = looseStock.summary({ metal })
      return {
        created: ids.length,
        ids,
        metal,
        tally: purchase ? purchaseTally(db, purchase.id) : null,
        /** From all purchases: the tally of every invoice the batch touched. */
        tallies,
        fine_converted: needed,
        loose_before: before.available_fine,
        loose_after: after.available_fine,
        tags: db
          .prepare(`SELECT tag FROM tag_stock WHERE id IN (${ids.map(() => '?').join(',')})`)
          .all(...ids)
          .map((t) => t.tag),
      }
    })
    return tx()
  },
}

/* ───────────────────────────── Parties (CRM) ───────────────────────────── */

const party = {
  list: ({ type, search } = {}) => {
    const clauses = []
    if (type && type !== 'ALL') clauses.push(`p.party_type = @type`)
    if (search)
      clauses.push(`(p.name LIKE '%'||@search||'%' OR p.mobile LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT p.*,
           p.opening_balance * (CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)
           + COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entry l
                        WHERE l.party_id = p.id), 0) AS balance
         FROM party p ${where} ORDER BY p.name`
      )
      .all({ type: type ?? '', search: search ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const p = db.prepare(`SELECT * FROM party WHERE id = ?`).get(id)
    if (!p) return null
    p.metals = db.prepare(`SELECT * FROM party_metal_opening WHERE party_id = ?`).all(id)
    p.balance = party.balance({ id }).balance
    return p
  },

  /** Running money balance (positive = customer owes us, "Dr"). */
  balance: ({ id }) => {
    const db = get()
    const p = db
      .prepare(`SELECT opening_balance, opening_dr_cr FROM party WHERE id = ?`)
      .get(id)
    if (!p) return { balance: 0 }
    const opening = num(p.opening_balance) * (p.opening_dr_cr === 'Dr' ? 1 : -1)
    const moved =
      db
        .prepare(
          `SELECT COALESCE(SUM(debit - credit), 0) AS v FROM ledger_entry WHERE party_id = ?`
        )
        .get(id).v || 0
    return { balance: calc.r2(opening + moved) }
  },

  /**
   * Fine-weight balance for a party (the gold khata).
   * Positive = the party owes us metal (Dr), mirroring the money convention.
   *   balance = opening + Σ(metal we gave them) − Σ(metal they gave us)
   */
  metalBalance: ({ id, metal = 'Gold' }) => {
    const db = get()
    const op = db
      .prepare(
        `SELECT COALESCE(SUM(weight * (CASE dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)), 0) v
         FROM party_metal_opening WHERE party_id = ? AND metal = ?`
      )
      .get(id, metal).v || 0
    const moved = db
      .prepare(
        `SELECT COALESCE(SUM(fine_out - fine_in), 0) v FROM metal_entry
         WHERE party_id = ? AND metal = ?`
      )
      .get(id, metal).v || 0
    return { balance: calc.r3(op + moved), metal }
  },

  /**
   * Loyalty point balance — derived from the party's bills (earned − redeemed)
   * plus any opening on the party. Derived, not a stored counter, so an edited or
   * deleted bill self-corrects with nothing to reverse.
   */
  loyaltyBalance: ({ id }) => {
    const db = get()
    const p = db.prepare(`SELECT loyalty_enabled, loyalty_points FROM party WHERE id = ?`).get(id)
    if (!p) return { balance: 0, enabled: false }
    const moved = db.prepare(
      `SELECT COALESCE(SUM(loyalty_earned - loyalty_redeemed),0) v FROM sale WHERE party_id = ?`
    ).get(id).v
    return { balance: calc.r2(num(p.loyalty_points) + num(moved)), enabled: !!p.loyalty_enabled }
  },

  save: (p) => {
    const db = get()
    // Callers (quick-create forms, imports) may send only a few fields — fill the rest
    // so the named-parameter statements below always bind.
    const DEFAULTS = {
      party_type: 'CUSTOMER', name: '', district: '', taluka: '', city: '', area: '',
      address: '', whatsapp: '', mobile: '', birth_date: '', anniversary: '', email: '',
      ref_name: '', aadhaar: '', pan: '', gstin: '', state: 'Maharashtra', regi_number: '',
      opening_balance: 0, opening_dr_cr: 'Dr', loyalty_enabled: 0, show_in_purchase: 0,
      photo: '',
    }
    const tx = db.transaction(() => {
      let id = p.id
      const existing = id ? db.prepare('SELECT whatsapp_offers,whatsapp,mobile FROM party WHERE id=?').get(id) : null
      const existingConsent = existing?.whatsapp_offers || 0
      const row = { ...DEFAULTS, ...p, whatsapp_offers: p.whatsapp_offers === undefined ? existingConsent : (p.whatsapp_offers ? 1 : 0), id: p.id ?? null }
      // Permission to send WhatsApp offers belongs to a NUMBER. When the number
      // offers would go to changes, the old permission is dropped even if the
      // editor re-submitted the ticked box; the owner records it again for the
      // new number with a separate save.
      if (existing && (validPhone(existing.whatsapp) || validPhone(existing.mobile)) !== (validPhone(row.whatsapp) || validPhone(row.mobile))) row.whatsapp_offers = 0
      row.opening_balance = num(row.opening_balance)
      row.loyalty_enabled = row.loyalty_enabled ? 1 : 0
      row.show_in_purchase = row.show_in_purchase ? 1 : 0
      if (id) {
        db.prepare(
          `UPDATE party SET party_type=@party_type, name=@name, district=@district, taluka=@taluka,
           city=@city, area=@area, address=@address, whatsapp=@whatsapp, mobile=@mobile,
           birth_date=@birth_date, anniversary=@anniversary, email=@email, ref_name=@ref_name,
           aadhaar=@aadhaar, pan=@pan, gstin=@gstin, state=@state, regi_number=@regi_number,
           opening_balance=@opening_balance, opening_dr_cr=@opening_dr_cr,
           loyalty_enabled=@loyalty_enabled, show_in_purchase=@show_in_purchase, photo=@photo, whatsapp_offers=@whatsapp_offers
           WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO party (party_type, name, district, taluka, city, area, address, whatsapp,
             mobile, birth_date, anniversary, email, ref_name, aadhaar, pan, gstin, state,
             regi_number, opening_balance, opening_dr_cr, loyalty_enabled, show_in_purchase, photo, whatsapp_offers)
             VALUES (@party_type,@name,@district,@taluka,@city,@area,@address,@whatsapp,@mobile,
             @birth_date,@anniversary,@email,@ref_name,@aadhaar,@pan,@gstin,@state,@regi_number,
             @opening_balance,@opening_dr_cr,@loyalty_enabled,@show_in_purchase,@photo,@whatsapp_offers)`
          )
          .run(row).lastInsertRowid
      }
      db.prepare(`DELETE FROM party_metal_opening WHERE party_id = ?`).run(id)
      const ins = db.prepare(
        `INSERT INTO party_metal_opening (party_id, metal, weight, dr_cr) VALUES (?,?,?,?)`
      )
      for (const m of p.metals || []) {
        if (num(m.weight) !== 0) ins.run(id, m.metal, num(m.weight), m.dr_cr || 'Dr')
      }
      return id
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const used = db
      .prepare(`SELECT COUNT(*) c FROM ledger_entry WHERE party_id = ?`)
      .get(id).c
    if (used) throw new Error('Cannot delete: this party already has transactions.')
    if (db.prepare(`SELECT 1 FROM seller_issue WHERE party_id = ?`).get(id))
      throw new Error("Cannot delete: goods were given to this party — see Sellers' Goods.")
    db.prepare(`DELETE FROM party WHERE id = ?`).run(id)
    return true
  },
}

/* ───────────────────────────── Accounts & series ───────────────────────────── */

const account = {
  list: () => get().prepare(`SELECT * FROM account ORDER BY code`).all(),
  save: (p) => {
    const db = get()
    // Only the name is worth insisting on — a code is generated, and the rest
    // have sane defaults, so adding "Electricity" is a one-field job.
    const row = {
      code: null, acc_type: 'Expense', acc_group: '',
      opening_balance: 0, opening_dr_cr: 'Dr',
      is_card_swap: 0, card_pct_customer: 0, card_pct_shop: 0,
      ...p,
      name: String(p.name ?? '').trim(),
      opening_balance: num(p.opening_balance),
    }
    if (!row.name) throw new Error('Account name is required.')
    if (!row.code) row.code = account.nextCode()
    // Card-swipe settings only mean anything on a bank account.
    row.is_card_swap = row.acc_group === 'Bank Accounts' && row.is_card_swap ? 1 : 0
    row.card_pct_customer = row.is_card_swap ? num(row.card_pct_customer) : 0
    row.card_pct_shop = row.is_card_swap ? num(row.card_pct_shop) : 0
    if (row.card_pct_customer < 0 || row.card_pct_shop < 0) {
      throw new Error('A card charge cannot be negative')
    }
    if (row.card_pct_customer + row.card_pct_shop > 100) {
      throw new Error('Card charges cannot exceed 100%')
    }
    // Exactly one account can be the card-swap account, or a bill would have to
    // guess which rate applied.
    if (row.is_card_swap) {
      db.prepare(`UPDATE account SET is_card_swap = 0 WHERE id <> COALESCE(?, -1)`).run(row.id ?? null)
    }

    if (row.id) {
      db.prepare(
        `UPDATE account SET code=@code, name=@name, acc_type=@acc_type, acc_group=@acc_group,
         opening_balance=@opening_balance, opening_dr_cr=@opening_dr_cr,
         is_card_swap=@is_card_swap, card_pct_customer=@card_pct_customer,
         card_pct_shop=@card_pct_shop WHERE id=@id`
      ).run(row)
      return row.id
    }
    return db
      .prepare(
        `INSERT INTO account (code, name, acc_type, acc_group, opening_balance, opening_dr_cr,
         is_card_swap, card_pct_customer, card_pct_shop)
         VALUES (@code,@name,@acc_type,@acc_group,@opening_balance,@opening_dr_cr,
         @is_card_swap,@card_pct_customer,@card_pct_shop)`
      )
      .run(row).lastInsertRowid
  },
  nextCode: () => {
    const row = get()
      .prepare(`SELECT MAX(CAST(code AS INTEGER)) m FROM account WHERE code GLOB '[0-9]*'`)
      .get()
    return String((row?.m || 100) + 1)
  },
}

// Series the shop no longer bills on. Saving a bill in one (an old parked
// draft still says COM) makes nextDocNo recreate its counter row so the
// numbering carries on; the picker must still never offer it.
const RETIRED_SERIES = new Set(['SALE:COM'])

const series = {
  list: ({ docType } = {}) =>
    (docType
      ? get().prepare(`SELECT * FROM voucher_series WHERE doc_type = ? ORDER BY id`).all(docType)
      : get().prepare(`SELECT * FROM voucher_series ORDER BY doc_type, id`).all())
      .filter((r) => !RETIRED_SERIES.has(`${r.doc_type}:${r.prefix}`)),
  peek: ({ docType, prefix }) => peekDocNo(docType, prefix),
  save: (p) => {
    const db = get()
    if (p.id) {
      db.prepare(`UPDATE voucher_series SET prefix=@prefix, label=@label WHERE id=@id`).run(p)
      return p.id
    }
    return db
      .prepare(
        `INSERT INTO voucher_series (doc_type, prefix, label) VALUES (@doc_type,@prefix,@label)`
      )
      .run(p).lastInsertRowid
  },
}

/* ───────────────────────────── Ledger posting helpers ───────────────────────────── */

function postLedger(db, e) {
  db.prepare(
    `INSERT INTO ledger_entry (entry_date, party_id, account_id, doc_type, doc_id, doc_no,
     manual_no, particulars, debit, credit)
     VALUES (@entry_date,@party_id,@account_id,@doc_type,@doc_id,@doc_no,@manual_no,
     @particulars,@debit,@credit)`
  ).run({
    manual_no: '', party_id: null, account_id: null, debit: 0, credit: 0, doc_no: '', ...e,
  })
}

function clearPostings(db, docType, docId, { preserveLedgerIds = null } = {}) {
  const keepIds = preserveLedgerIds instanceof Set ? [...preserveLedgerIds] : (Array.isArray(preserveLedgerIds) ? preserveLedgerIds : [])
  if (keepIds.length > 0) {
    const placeholders = keepIds.map(() => '?').join(',')
    db.prepare(`DELETE FROM ledger_entry WHERE doc_type = ? AND doc_id = ? AND id NOT IN (${placeholders})`)
      .run(docType, docId, ...keepIds)
  } else {
    db.prepare(`DELETE FROM ledger_entry WHERE doc_type = ? AND doc_id = ?`).run(docType, docId)
  }
  db.prepare(`DELETE FROM metal_entry  WHERE doc_type = ? AND doc_id = ?`).run(docType, docId)
  db.prepare(`DELETE FROM loose_stock  WHERE doc_type = ? AND doc_id = ?`).run(docType, docId)
  db.prepare(`DELETE FROM item_stock   WHERE doc_type = ? AND doc_id = ?`).run(docType, docId)
}

const accountIdByName = (db, name) =>
  db.prepare(`SELECT id FROM account WHERE name = ?`).get(name)?.id ?? null

/**
 * The metal of a stock item — Gold, Silver, Platinum — read from its item type
 * (item → item_group → item_type). Defaults to 'Gold' for a line with no item
 * behind it (a hand-typed row) so single-metal behaviour is unchanged.
 */
const METAL_TYPES = new Set(['Gold', 'Silver', 'Platinum'])
/**
 * Is this item stocked by weight out of a common lot rather than tagged piece by
 * piece? Mani, fuli and dori are bought as 100 g and sold as 10 g — they have no
 * piece identity to tag, and their grams are beads, not metal.
 */
function isLooseItem(db, itemId) {
  if (!itemId) return false
  return ['LOOSE_WT', 'LOOSE_QTY_WT'].includes(itemStockMode(db, itemId))
}

function itemStockMode(db, itemId) {
  if (!itemId) return 'TAG'
  return db.prepare(`SELECT stock_mode FROM item WHERE id = ?`).get(itemId)?.stock_mode || 'TAG'
}

/** Weight-only lots are non-metal consumables. Counted lots are precious-metal stock. */
function isNonMetalLooseItem(db, itemId) { return itemStockMode(db, itemId) === 'LOOSE_WT' }
function isCountedMetalItem(db, itemId) { return itemStockMode(db, itemId) === 'LOOSE_QTY_WT' }

/** How many grams of a loose item are on hand right now. */
function looseOnHand(db, itemId) {
  return calc.r3(db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN gross_wt ELSE -gross_wt END), 0) v
     FROM item_stock WHERE item_id = ?`
  ).get(itemId).v)
}

function looseQtyOnHand(db, itemId) {
  return calc.r3(db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN qty ELSE -qty END), 0) v
     FROM item_stock WHERE item_id = ?`
  ).get(itemId).v)
}

/**
 * Move weight of a loose item in or out. One row per movement — the balance is
 * always a sum over item_stock, so nothing has to keep a running total honest.
 * Silently ignores a line with no weight so an empty grid row books nothing.
 */
function postItemStock(db, e) {
  const gross = num(e.gross_wt)
  if (!e.item_id) return
  const counted = db.prepare('SELECT stock_mode FROM item WHERE id=?').get(e.item_id)?.stock_mode === 'LOOSE_QTY_WT'
  if (counted) {
    if (!Number.isFinite(Number(e.qty)) || !Number.isInteger(Number(e.qty)) || Number(e.qty) < 0) throw new Error('Quantity must be a non-negative whole number.')
    if (!['ADJUST','OPENING'].includes(e.doc_type) && (num(e.qty) <= 0 || gross <= 0)) throw new Error('Enter both quantity and weight for this item.')
    if (e.direction === 'OUT' && num(e.qty) > looseQtyOnHand(db, e.item_id)) throw new Error('Insufficient quantity in stock.')
  }
  if (!gross && !(counted && num(e.qty))) return
  db.prepare(
    `INSERT INTO item_stock (item_id, gross_wt, qty, rate, amount, doc_type, doc_id, doc_no,
     direction, remark, entry_date)
     VALUES (@item_id,@gross_wt,@qty,@rate,@amount,@doc_type,@doc_id,@doc_no,@direction,
     @remark,@entry_date)`
  ).run({
    qty: 0, rate: 0, amount: 0, doc_id: null, doc_no: '', remark: '', ...e, gross_wt: gross,
  })
}

/** A counted lot has no barcode, but it is still real Gold/Silver/Platinum stock. */
function postCountedMetalStock(db, e) {
  if (!isCountedMetalItem(db, e.item_id)) return
  const fine = e.counted_fine != null ? num(e.counted_fine) : calc.fineWeight(num(e.net_wt), num(e.purity))
  db.prepare(
    `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
     direction, is_tagged, entry_date) VALUES (?,?,?,?,?,?,?, ?,1,?)`
  ).run(itemMetal(db, e.item_id), num(e.gross_wt), num(e.net_wt),
    fine, e.doc_type, e.doc_id || null,
    e.doc_no || '', e.direction, e.entry_date || today())
}

/**
 * Taking a document's weight back off a lot — a purchase cut down or deleted, a
 * return undone — must not leave the lot owing grams that have already gone out
 * on later bills. Call before the document's rows are cleared; run the returned
 * check once its new rows (if any) are in. A lot that was already short before
 * is only refused if this makes it shorter still, so old data does not block
 * unrelated corrections.
 */
function guardLooseLots(db, docType, docId) {
  const counts = new Map(db.prepare('SELECT DISTINCT item_id FROM item_stock WHERE doc_type=? AND doc_id=?').all(docType, docId)
    .map(r => [r.item_id, looseQtyOnHand(db, r.item_id)]))
  const before = new Map(db.prepare(
    `SELECT DISTINCT item_id FROM item_stock WHERE doc_type = ? AND doc_id = ?`
  ).all(docType, docId).map((r) => [r.item_id, looseOnHand(db, r.item_id)]))
  return () => {
    for (const [itemId, was] of before) {
      const counted = db.prepare('SELECT stock_mode FROM item WHERE id=?').get(itemId)?.stock_mode === 'LOOSE_QTY_WT'
      if (counted && looseQtyOnHand(db, itemId) < Math.min(0, counts.get(itemId))) throw new Error('This change would leave negative quantity. Correct the later documents first.')
      const now = looseOnHand(db, itemId)
      if (now < 0 && now < was) {
        const name = db.prepare(`SELECT name FROM item WHERE id = ?`).get(itemId)?.name || 'a loose item'
        throw new Error(
          `Only ${was} g of ${name} is in stock — the rest has already gone out on other bills, ` +
          `so this change would leave ${now} g. Correct those bills first.`
        )
      }
    }
  }
}

function itemMetal(db, itemId) {
  if (!itemId) return 'Gold'
  const t = db.prepare(
    `SELECT it.name FROM item i
     JOIN item_group g ON g.id = i.item_group_id
     JOIN item_type it ON it.id = g.item_type_id
     WHERE i.id = ?`
  ).get(itemId)?.name
  return METAL_TYPES.has(t) ? t : 'Gold'
}

/**
 * Which money account a payment lands in.
 *
 * Only physical cash goes in the drawer. A card swipe, a UPI transfer, NEFT or a
 * cheque all settle into the bank, whatever the form calls them — and the Day
 * Book's per-account balances are only meaningful if that holds. Vouchers and
 * scheme receipts always worked this way; sales treated everything except the
 * literal word "Bank" as cash, which put card takings in the drawer while the
 * swipe fee they generated came out of the bank.
 */
const { CASH_MODES, advanceOffLegs } = calc
const moneyAccountFor = (db, mode) =>
  accountIdByName(db, CASH_MODES.has(mode ?? '') ? 'Cash Account' : 'Bank Account')

/**
 * The legs of a bill's payment that are NEW money, once an order advance the
 * bill counts as received has been taken off. The advance was booked into the
 * Cash Account on the order date, so it comes off the cash legs first and only
 * then off the others. Used by the bill's postings and by the Day Book, so the
 * two can never disagree about what reached the till on the bill date.
 */

/**
 * The accounting books — Trial Balance, Trading & P&L, Balance Sheet — derived
 * from the source documents. docs/VIDEO-SPEC-2.md §5.
 *
 * WHY DERIVE INSTEAD OF READING A DOUBLE-ENTRY LEDGER: this app keeps a
 * single-entry money ledger. Only cash/bank, the GSS liability, the expense
 * heads (via vouchers) and the parties get real `ledger_entry` rows; the income
 * and direct-expense heads (Sales, Purchase, Old Gold, GST…) live only as the
 * *particulars* text on the party's leg. So the books are synthesised here from
 * the documents that generated those legs. Every rupee a document moved still
 * has a home on both sides, so a correctly built statement foots to the paisa;
 * whatever does not (chiefly party opening balances carried forward against
 * proprietor's capital) is surfaced as an explicit balancing line rather than
 * hidden.
 *
 * Figures accumulate income/expense over [from, to]; balances are struck as-on
 * `to`. Metal is deliberately excluded — gold has its own weight statement
 * (Account cum Stock); folding grams into rupees would corrupt both.
 */
/** Report ranges are inclusive. Refuse an inverted range before it can create a
 * plausible-looking but nonsensical opening/closing position. */
function reportRange(from, to, defaultFrom = '1900-01-01', defaultTo = '2999-12-31') {
  const range = { from: from || defaultFrom, to: to || defaultTo }
  if (range.from > range.to) throw new Error('The report start date must be on or before the end date.')
  return range
}

/** Cost of tagged pieces physically on hand at the end of a date. A tag's
 * current status cannot answer a historical question: a July sale must not
 * erase that piece from the April opening stock. */
function taggedStockAtCost(db, asOn) {
  return calc.r2(db.prepare(
    `SELECT COALESCE(SUM(ts.final_wt * ts.purchase_rate),0) v
     FROM tag_stock ts
     WHERE ts.entry_date <= @asOn
       AND ts.id NOT IN (
         SELECT si.tag_stock_id FROM sale s JOIN sale_item si ON si.sale_id = s.id
         WHERE s.bill_date <= @asOn AND si.tag_stock_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM sale_return_item sri JOIN sale_return sr ON sr.id = sri.return_id
             WHERE sri.tag_stock_id = si.tag_stock_id
               AND sr.return_date >= s.bill_date AND sr.return_date <= @asOn
           )
       )`).get({ asOn }).v)
}

/** The books' figures that come from the documents dated within a period. */
function periodFigures(db, p) {
  const one = (sql) => db.prepare(sql).get(p)

  // ── income & direct-cost documents over the period ──
  const sales = one(
    `SELECT COALESCE(SUM(bill_amount),0) goods, COALESCE(SUM(gst_amount),0) gst,
            COALESCE(SUM(tcs_amount),0) tcs,
            -- The card fee passed on to the customer is billed to them like any
            -- other charge; leaving it out put it on their khata with no income
            -- against it.
            COALESCE(SUM(other_amount + card_charge_customer),0) other,
            -- Points redeemed are a discount before tax, the same as the other two.
            COALESCE(SUM(bill_discount+making_discount+loyalty_discount),0) discount,
            COALESCE(SUM(urd_amount),0) urd
     FROM sale WHERE bill_date BETWEEN @from AND @to`)
  const salesRet = one(
    `SELECT COALESCE(SUM(bill_amount),0) goods, COALESCE(SUM(gst_amount),0) gst
     FROM sale_return WHERE return_date BETWEEN @from AND @to`)
  // A settlement runs either way. IN: the party owed us metal and pays for it
  // in rupees — a sale. OUT: we owed them metal and pay rupees instead — a
  // purchase. Counting both as sales put an OUT settlement's value on the
  // credit side twice.
  const settle = one(
    `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN amount END),0) goods,
            COALESCE(SUM(CASE WHEN direction='IN' THEN gst_amount END),0) gst,
            COALESCE(SUM(CASE WHEN direction='OUT' THEN amount END),0) bought,
            COALESCE(SUM(CASE WHEN direction='OUT' THEN gst_amount END),0) gst_in
     FROM stock_settlement WHERE settle_date BETWEEN @from AND @to`)
  // What the supplier is credited with, before tax: the metal in, plus
  // hallmarking and extra tax, less the discount, the metal handed back on the
  // bill and the fine paid over as settlement. Reading purchase_amount alone
  // left every one of those on the supplier's khata with nothing against it.
  const purch = one(
    `SELECT COALESCE(SUM(bill_amount - gst_amount - tcs_amount - paid_fine_amount),0) goods,
            COALESCE(SUM(gst_amount),0) gst, COALESCE(SUM(tcs_amount),0) tcs,
            COALESCE(SUM(purchase_amount),0) metal_in
     FROM purchase WHERE invoice_date BETWEEN @from AND @to`)
  const purchRet = one(
    `SELECT COALESCE(SUM(bill_amount),0) goods, COALESCE(SUM(gst_amount),0) gst
     FROM purchase_return WHERE return_date BETWEEN @from AND @to`)
  const refine = one(
    `SELECT COALESCE(SUM(bill_amount - gst_amount),0) charges, COALESCE(SUM(gst_amount),0) gst
     FROM refinery WHERE invoice_date BETWEEN @from AND @to`)
  const karagir = one(
    // Labour net of the discount the goldsmith gave — the khata is credited
    // with the discounted figure, so the gross one left the books out by it.
    `SELECT COALESCE(SUM(labour_amount - discount),0) labour, COALESCE(SUM(tds_amount),0) tds
     FROM karagir_receive WHERE receive_date BETWEEN @from AND @to`)
  // Old gold bought on its own bill, with no sale against it.
  const urdBills = one(
    `SELECT COALESCE(SUM(purchase_amount - discount + other_amount),0) amt
     FROM urd_bill WHERE bill_date BETWEEN @from AND @to`)
  // Old gold handed in at an order booking. It is in the safe (and so in
  // closing stock) from the booking day, so its cost belongs to that day too —
  // leaving it out until the bill overstated profit by its full value while the
  // order was open. When the order is billed, the same lines come back as the
  // bill's URD; those are taken off again so nothing counts twice, whichever
  // period the booking and the bill fall in.
  const orderUrd = one(
    `SELECT COALESCE(SUM(u.amount),0) amt, COALESCE(SUM(u.final_wt),0) fine
     FROM order_urd u JOIN order_booking o ON o.id = u.order_id
     WHERE o.order_date BETWEEN @from AND @to`)
  const orderUrdBilled = one(
    `SELECT COALESCE(SUM(u.amount),0) amt, COALESCE(SUM(u.final_wt),0) fine
     FROM order_urd u JOIN order_booking o ON o.id = u.order_id
     JOIN sale s ON s.id = o.sale_id
     WHERE s.bill_date BETWEEN @from AND @to`)
  // ── trading heads (net of returns) ──
  const salesRevenue = calc.r2(num(sales.goods) + num(settle.goods) - num(salesRet.goods))
  const purchases = calc.r2(num(purch.goods) + num(settle.bought) - num(purchRet.goods))
  const oldGold = calc.r2(
    num(sales.urd) + num(urdBills.amt) + num(orderUrd.amt) - num(orderUrdBilled.amt))
  const discountAllowed = calc.r2(num(sales.discount))
  const otherCharges = calc.r2(num(sales.other))

  // GST: what we collected on sales less what we paid on buys — a net liability.
  const gstOutput = calc.r2(num(sales.gst) + num(settle.gst) - num(salesRet.gst))
  const gstInput = calc.r2(num(purch.gst) + num(settle.gst_in) - num(purchRet.gst) + num(refine.gst))
  const gstPayable = calc.r2(gstOutput - gstInput)
  const tcsPayable = calc.r2(num(sales.tcs))
  // TCS a supplier charged us is a credit we claim back, not a cost.
  const tcsReceivable = calc.r2(num(purch.tcs))
  const tdsPayable = calc.r2(num(karagir.tds))

  // Indirect/shop expenses: any Expense-type account that took voucher postings
  // in the period. Purchase & Old Gold never get an account_id row, so they can
  // never double-count here.
  const expenseHeads = db.prepare(
    `SELECT a.name, COALESCE(SUM(l.debit - l.credit),0) amt
     FROM account a JOIN ledger_entry l ON l.account_id = a.id
     WHERE a.acc_type = 'Expense' AND l.entry_date BETWEEN @from AND @to
     GROUP BY a.id HAVING amt <> 0 ORDER BY a.name`).all(p)
    .map((r) => ({ name: r.name, amount: calc.r2(r.amt) }))
  const shopExpenses = calc.r2(expenseHeads.reduce((s, r) => s + r.amount, 0))

  // Every other head a voucher can post to. The receipt screen offers Income,
  // Asset and Liability heads, and Settings lets the owner add more cash and
  // bank accounts — but only Cash, Bank, the scheme and Expense heads were read
  // here, so a receipt of commission or a loan taken left the cash book up and
  // the trial balance out by the same amount.
  const incomeHeads = db.prepare(
    `SELECT a.name, COALESCE(SUM(l.credit - l.debit),0) amt
     FROM account a JOIN ledger_entry l ON l.account_id = a.id
     WHERE a.acc_type = 'Income' AND l.entry_date BETWEEN @from AND @to
     GROUP BY a.id HAVING amt <> 0 ORDER BY a.name`).all(p)
    .map((r) => ({ name: r.name, amount: calc.r2(r.amt) }))
  const otherIncome = calc.r2(incomeHeads.reduce((s, r) => s + r.amount, 0))

  return {
    range: p,
    salesRevenue, purchases, oldGold, discountAllowed, otherCharges,
    gstOutput, gstInput, gstPayable, tcsPayable, tdsPayable, tcsReceivable,
    expenseHeads, shopExpenses, incomeHeads, otherIncome,
    refiningCharges: calc.r2(num(refine.charges)), karagirLabour: calc.r2(num(karagir.labour)),
    metalBought: num(purch.metal_in) - num(purchRet.goods) + oldGold,
    orderFine: num(orderUrd.fine) - num(orderUrdBilled.fine),
  }
}

/** The books' balances as they stood at the end of a day, whatever period is being read. */
function standingFigures(db, asOn) {
  // As-on `to`: the old gold of orders not yet billed. The customer has handed
  // it over against a piece not yet sold to them, so the shop owes them its
  // value — the other side of the cost above, until the bill nets it off.
  const orderUrdOpen = calc.r2(db.prepare(
    `SELECT COALESCE(SUM(u.amount),0) v
     FROM order_urd u JOIN order_booking o ON o.id = u.order_id
     LEFT JOIN sale s ON s.id = o.sale_id
     WHERE o.order_date <= @asOn AND (s.id IS NULL OR s.bill_date > @asOn)`).get({ asOn }).v)

  // As-on `to`: anonymous purchase returns settled on a later Cash/Bank date
  // carry the unsettled difference as a payable (excess cash taken back) or
  // receivable (shortfall still owed) from return_date until settlement_date.
  const purRetPendingRows = db.prepare(
    `SELECT r.id, r.return_date, r.total_amount, r.received_amount,
            COALESCE((
              SELECT SUM(l.credit - l.debit)
              FROM ledger_entry l
              WHERE l.doc_type = 'PURRET' AND l.doc_id = r.id
                AND l.entry_date <= @asOn
                AND l.particulars IN ('Purchase Return Reconcile Refund', 'Purchase Return Reconcile Receipt')
            ), 0) AS settled
     FROM purchase_return r
     WHERE r.party_id IS NULL
       AND (r.return_date <= @asOn OR EXISTS (
         SELECT 1 FROM ledger_entry l
         WHERE l.doc_type = 'PURRET' AND l.doc_id = r.id
           AND l.entry_date <= @asOn
           AND l.particulars IN ('Purchase Return Reconcile Refund', 'Purchase Return Reconcile Receipt')
       ))`
  ).all({ asOn })
  let purRetSettlePayable = 0
  let purRetSettleReceivable = 0
  for (const r of purRetPendingRows) {
    const onReturnDate = r.return_date <= asOn ? (num(r.received_amount) - num(r.total_amount)) : 0
    const pending = calc.r2(onReturnDate - num(r.settled))
    if (pending > 0.005) purRetSettlePayable = calc.r2(purRetSettlePayable + pending)
    else if (pending < -0.005) purRetSettleReceivable = calc.r2(purRetSettleReceivable + (-pending))
  }

  // ── real account balances as-on `to` ──
  // The account's OPENING BALANCE is part of the balance, not decoration. A shop
  // that starts with 5,00,000 in the drawer and 20,00,000 in the bank really has
  // it; leaving it out understated cash everywhere and could show a bank that had
  // been drawn on as a *negative debit* on the trial balance, which is not a
  // thing. The trial balance still footed without it — capital is a plug, so the
  // omission cancelled on both sides — which is exactly why this survived until a
  // full month with real opening balances was run through it.
  const acct = db.prepare(
    `SELECT a.id, a.name, a.acc_type,
            COALESCE(SUM(CASE WHEN l.entry_date <= @asOn THEN l.debit - l.credit END),0)
              + CASE WHEN a.opening_dr_cr = 'Dr' THEN a.opening_balance ELSE -a.opening_balance END
              AS bal
     FROM account a LEFT JOIN ledger_entry l ON l.account_id = a.id
     GROUP BY a.id`).all({ asOn })
  const acctBal = (name) => calc.r2(acct.find((a) => a.name === name)?.bal || 0)
  const cash = acctBal('Cash Account')
  const bank = acctBal('Bank Account')
  const gss = calc.r2(-acctBal('Gold Saving Scheme')) // credits → positive liability

  const MAIN_HEADS = new Set(['Cash Account', 'Bank Account', 'Gold Saving Scheme'])
  // Balances as-on `to`, positive = debit (an asset), negative = credit (owed).
  const otherHeads = acct
    .filter((a) => !MAIN_HEADS.has(a.name) && a.acc_type !== 'Expense' && a.acc_type !== 'Income')
    .map((a) => ({ name: a.name, amount: calc.r2(a.bal) }))
    .filter((a) => Math.abs(a.amount) >= 0.005)

  // ── debtors / creditors as-on `to` (money side only) ──
  const parties = db.prepare(
    `SELECT p.id, p.name,
            p.opening_balance * (CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)
            + COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entry l
                        WHERE l.party_id = p.id AND l.entry_date <= @asOn), 0) AS bal
     FROM party p`).all({ asOn })
  const debtors = parties.filter((r) => num(r.bal) > 0.009)
    .map((r) => ({ name: r.name, amount: calc.r2(r.bal) }))
  const creditors = parties.filter((r) => num(r.bal) < -0.009)
    .map((r) => ({ name: r.name, amount: calc.r2(-r.bal) }))
  const debtorTotal = calc.r2(debtors.reduce((s, r) => s + r.amount, 0))
  const creditorTotal = calc.r2(creditors.reduce((s, r) => s + r.amount, 0))

  return {
    cash, bank, gss, orderUrdOpen, purRetSettlePayable, purRetSettleReceivable,
    otherHeads, debtors, creditors, debtorTotal, creditorTotal,
  }
}

/** The stock in hand at the end of a day: pieces at cost, and loose fine metal. */
function stockOnHand(db, asOn) {
  // Closing stock at COST as-on the report date, not today's shelf.
  const taggedStock = taggedStockAtCost(db, asOn)

  // LOOSE metal counts too. Bullion bought and not yet made up, and old gold
  // taken in and not yet melted, are stock sitting in the safe — leaving them
  // out treated every such purchase as a pure expense with no asset against it,
  // so a shop holding bullion at year end showed a loss it had not made and a
  // balance sheet short by the same amount. It balanced either way, because
  // capital is a plug, which is why a month where everything bought got tagged
  // and sold never showed it.
  //
  // Valued at the weighted average of what metal actually cost this period —
  // purchases and old gold together, over the fine weight they brought in. A
  // period that bought nothing has no basis to value on and contributes 0,
  // reported separately rather than guessed at.
  const looseFine = calc.r3(db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) v
     FROM loose_stock WHERE is_tagged = 0 AND entry_date <= @asOn`).get({ asOn }).v)
  return { taggedStock, looseFine }
}

/** Stock and profit for a period, from its figures and the stock at the end of it. */
function profitFigures(db, period, { taggedStock, looseFine }, openingStock) {
  const p = period.range
  const { salesRevenue, purchases, oldGold, otherCharges, discountAllowed, shopExpenses,
          otherIncome, refiningCharges, karagirLabour } = period
  const fineBought = calc.r3(db.prepare(
    `SELECT COALESCE(SUM(pi.fine_plus_wastage),0)
       - COALESCE((SELECT SUM(a.gross_wt*pi.purity/100)
                   FROM purchase_item_allocation a JOIN purchase_item px ON px.id=a.purchase_item_id
                   JOIN purchase p3 ON p3.id=px.purchase_id
                   WHERE p3.invoice_date BETWEEN @from AND @to),0) v
     FROM purchase_item pi JOIN purchase p2 ON p2.id = pi.purchase_id
     WHERE p2.invoice_date BETWEEN @from AND @to AND pi.direction <> 'OUT'`).get(p).v)
  const fineUrd = calc.r3(db.prepare(
    `SELECT COALESCE(SUM(u.final_wt),0) v
     FROM sale_urd u
     LEFT JOIN sale s2 ON s2.id = u.sale_id
     LEFT JOIN urd_bill b2 ON b2.id = u.urd_bill_id
     WHERE COALESCE(s2.bill_date, b2.bill_date) BETWEEN @from AND @to`).get(p).v)
  const fineAcquired = calc.r3(fineBought + fineUrd + period.orderFine)
  const avgMetalCost = fineAcquired > 0
    // The price of the metal that came IN, over the grams that came in. The
    // purchases head is net of metal handed back, which is not a price.
    ? calc.r2(period.metalBought / fineAcquired) : 0
  const looseStockValue = calc.r2(Math.max(0, looseFine) * avgMetalCost)

  const closingStock = calc.r2(taggedStock + looseStockValue)
  // A period starts with every tagged piece still on hand the day before it.
  // Defaulting this to zero made stock bought in April become free July profit.
  const beforeFrom = new Date(`${p.from}T00:00:00Z`)
  beforeFrom.setUTCDate(beforeFrom.getUTCDate() - 1)
  const openingAsOn = beforeFrom.toISOString().slice(0, 10)
  const openStock = openingStock == null ? taggedStockAtCost(db, openingAsOn) : calc.r2(openingStock)

  // ── Trading & Profit / Loss ──
  const grossProfit = calc.r2(
    (salesRevenue + otherCharges + closingStock) - (openStock + purchases + oldGold))
  const indirectExpenses = calc.r2(shopExpenses + refiningCharges + karagirLabour + discountAllowed)
  const netProfit = calc.r2(grossProfit - indirectExpenses + otherIncome)

  return {
    openStock, closingStock, grossProfit, indirectExpenses, netProfit,
    taggedStock, looseStockValue, looseFine, avgMetalCost,
  }
}

/** Every figure in the books. A report that shows only some of them asks for those alone. */
function computeBooks(db, { from, to, openingStock } = {}) {
  const range = reportRange(from, to)
  const period = periodFigures(db, range)
  return {
    ...period, ...standingFigures(db, range.to),
    ...profitFigures(db, period, stockOnHand(db, range.to), openingStock),
  }
}

/* ───────────────────────────── Sales ───────────────────────────── */

/**
 * One rule set for old gold, on a sale bill and on a standalone old-gold voucher.
 * `requireAmount`: a standalone voucher must carry a rupee amount per line. On a
 * sale bill a line may legitimately have none — a weightwise bill settles the old
 * gold in grams, and `manual_urd_amount` types one amount for the whole bill — so
 * there only weight and purity are enforced.
 */
function validateRawOldGoldPurity(urds) {
  for (const u of urds) {
    if (u.purity != null && String(u.purity).trim() !== '' && !Number.isFinite(Number(u.purity)))
      throw new Error('Old gold purity must be between 0 and 100%.')
  }
}

function validateOldGold(urds, { requireAmount = true } = {}) {
  for (const u of urds) {
    if (num(u.net_wt) <= 0 || (requireAmount && num(u.amount) <= 0)) {
      throw new Error('Enter a positive weight and amount for every old gold item. You can also calculate the amount using purity and rate.')
    }
    if (num(u.gross_wt) > 0 && num(u.net_wt) > num(u.gross_wt)) {
      throw new Error('Old gold net weight cannot exceed gross weight.')
    }
    if (num(u.purity) < 0 || num(u.purity) > 100) {
      throw new Error(num(u.purity) > 100 ? 'Old gold purity must be a percentage (e.g. 91.6 for 22K), not 916.' : 'Old gold purity must be between 0 and 100%.')
    }
  }
}

const sale = {
  list: ({ from, to, search } = {}) => {
    const clauses = []
    if (from) clauses.push(`s.bill_date >= @from`)
    if (to) clauses.push(`s.bill_date <= @to`)
    if (search)
      clauses.push(`(s.bill_no LIKE '%'||@search||'%' OR s.party_name LIKE '%'||@search||'%'
                     OR s.mobile LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(`SELECT s.* FROM sale s ${where} ORDER BY s.bill_date DESC, s.id DESC LIMIT 500`)
      .all({ from: from ?? '', to: to ?? '', search: search ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM sale WHERE id = ?`).get(id)
    if (!head) return null
    head.items = db
      .prepare(`SELECT * FROM sale_item WHERE sale_id = ? ORDER BY line_no`)
      .all(id)
      .map((l) => ({
        ...l,
        is_loose: isNonMetalLooseItem(db, l.item_id) ? 1 : 0,
        is_counted_metal: isCountedMetalItem(db, l.item_id) ? 1 : 0,
      }))
    head.urds = db
      .prepare(`SELECT * FROM sale_urd WHERE sale_id = ? ORDER BY line_no`)
      .all(id)
    head.metals = db
      .prepare(`SELECT * FROM sale_metal WHERE sale_id = ? ORDER BY metal`)
      .all(id)
    head.payments = db
      .prepare(`SELECT * FROM sale_payment WHERE sale_id = ? ORDER BY line_no`)
      .all(id)
    return head
  },

  /**
   * Create or update a sale bill.
   * Side effects: consumes a bill number, marks sold tags, posts money + metal ledgers,
   * and books the old gold (URD) into loose stock.
   */
  save: (payload) => {
    const db = get()
    const tx = db.transaction(() => {
      const head = { ...payload.head, direct_amount: num(payload.head.direct_amount) ? 1 : 0, weightwise: num(payload.head.weightwise) ? 1 : 0 }
      const clientKey = typeof head.client_key === 'string' && head.client_key.trim() ? head.client_key : null
      if (!head.id && clientKey) {
        const existing = db.prepare('SELECT id, bill_no FROM sale WHERE client_key = ?').get(clientKey)
        if (existing) return existing
      }
      validateRawOldGoldPurity(payload.urds || [])
      // Stamp each line with its metal (from the item type) so weightwise
      // settlement and the metal ledger below split Gold / Silver / Platinum
      // correctly. A hand-typed line with no item resolves to Gold.
      const items = (payload.items || []).map((l) => {
        // The item master has the only say. A caller may tell us a line IS loose
        // (a hand-typed line with no item behind it cannot be), but it may not
        // tell us one is NOT — a stale flag left behind by editing over a picked
        // item would otherwise take beads off the shelf without moving the lot,
        // and put their grams on the gold khata.
        const is_loose = isNonMetalLooseItem(db, l.item_id) || !!l.is_loose
        const is_counted_metal = isCountedMetalItem(db, l.item_id)
        return {
          ...l,
          is_loose: is_loose ? 1 : 0,
          is_counted_metal: is_counted_metal ? 1 : 0,
          // A loose line is beads, not metal. Leaving it stamped 'Gold' would put
          // its grams into the weightwise settlement and the metal khata — and so
          // would a purity, which is what turns net weight into fine weight
          // everywhere downstream. Beads have neither.
          purity: is_loose ? 0 : l.purity,
          metal: is_loose ? '' : (l.metal || itemMetal(db, l.item_id)),
        }
      })

      let id = head.id
      // A bill with returns against it is matched line-by-line by those returns, so
      // counter staff may not change it; a manager or the owner still can (the
      // resold-piece correction in test/books-orders.cjs is a supported flow).
      // A bill with returns against it: those returns were credited — and cash
      // paid out — from this bill's saved lines, tax, payments, old gold and
      // metal settlement. Only paperwork may change now (contact details,
      // salesman, manual number, due date), and it is updated in place: nothing
      // is re-posted, so the returns keep pointing at exactly what was sold.
      if (id && db.prepare('SELECT 1 FROM sale_return WHERE against_sale_id = ? LIMIT 1').get(id)) {
        const was = db.prepare('SELECT * FROM sale WHERE id = ?').get(id)
        const same = (a, b) => Math.abs(num(a) - num(b)) < 0.0005
        const refuse = () => {
          throw new Error('This bill has returns against it, so only the contact details, salesman, manual number ' +
            'and due date can be changed. Amounts, items, tax, payments and old gold are fixed.')
        }
        // Header facts that drive money, tax or settlement.
        for (const k of ['party_id', 'bill_date', 'state', 'is_credit', 'payment_mode', 'gst_not_required', 'weightwise',
          'gst_pct', 'bill_discount', 'making_discount', 'making_disc_pct', 'other_amount', 'manual_urd_amount',
          'tcs_pct', 'amount_received', 'gss_id', 'card_charge_customer', 'card_charge_shop']) {
          if (!(k in head)) continue
          const a = head[k], b = was[k]
          const textual = ['bill_date', 'state', 'payment_mode'].includes(k)
          if (textual ? String(a ?? '') !== String(b ?? '') : (k === 'party_id' || k === 'gss_id'
            ? (a ?? null) !== (b ?? null) : !same(a, b))) refuse()
        }
        // Lines, in order.
        const wasLines = db.prepare('SELECT * FROM sale_item WHERE sale_id = ? ORDER BY line_no').all(id)
        if (wasLines.length !== items.length) refuse()
        wasLines.forEach((w, k) => {
          const n = items[k]
          if ((w.tag_stock_id ?? null) !== (n.tag_stock_id ?? null) || (w.item_id ?? null) !== (n.item_id ?? null)) refuse()
          for (const f of ['qty', 'gross_wt', 'stone_wt', 'net_wt', 'purity', 'rate_per_gm', 'mkg_per_gm', 'mkg_pct',
            'stone_rate', 'diamond_wt', 'diamond_rate', 'hallmark_charges', 'entered_amount']) {
            if (f in n && !same(n[f], w[f])) refuse()
          }
          if (n.mkg_amount != null && n.mkg_amount !== '' && !same(n.mkg_amount, w.mkg_amount)) refuse()
        })
        // Payments: the split legs as saved (an emptied split is a change).
        const wasPay = db.prepare('SELECT mode, amount FROM sale_payment WHERE sale_id = ? ORDER BY line_no').all(id)
        const nowPay = (payload.payments || []).filter(pm => num(pm.amount) > 0)
        if (nowPay.length !== wasPay.length ||
            nowPay.some((pm, k) => (pm.mode || 'Cash') !== wasPay[k].mode || !same(pm.amount, wasPay[k].amount))) refuse()
        // Old gold taken in and the weightwise metal settlement.
        const wasUrd = db.prepare('SELECT net_wt, purity, rate, amount FROM sale_urd WHERE sale_id = ? ORDER BY line_no').all(id)
        const nowUrd = (payload.urds || []).filter(u => num(u.net_wt) > 0 || num(u.gross_wt) > 0)
        if (nowUrd.length !== wasUrd.length ||
            nowUrd.some((u, k) => !same(u.net_wt, wasUrd[k].net_wt) || !same(u.purity, wasUrd[k].purity) ||
              ('rate' in u && !same(u.rate, wasUrd[k].rate)))) refuse()
        if (was.weightwise) {
          const wasMet = db.prepare('SELECT metal, balance_wt, rate_per_gm FROM sale_metal WHERE sale_id = ? ORDER BY id').all(id)
          const nowMet = payload.metals || []
          if (nowMet.length !== wasMet.length ||
              nowMet.some((m, k) => (m.metal || 'Gold') !== wasMet[k].metal || !same(m.balance_wt, wasMet[k].balance_wt) ||
                !same(m.rate_per_gm, wasMet[k].rate_per_gm))) refuse()
        }
        if (require('./auth.cjs').session.get()?.role === 'staff') {
          throw new Error('This bill has returns against it — ask a manager or the owner to change it.')
        }
        const keep = {}
        for (const k of ['manual_no', 'due_date', 'party_name', 'address', 'mobile', 'area', 'salesman']) {
          keep[k] = k in head ? (head[k] ?? '') : was[k]
        }
        db.prepare(`UPDATE sale SET manual_no=@manual_no, due_date=@due_date, party_name=@party_name,
          address=@address, mobile=@mobile, area=@area, salesman=@salesman WHERE id=@id`).run({ ...keep, id })
        const actor = require('./auth.cjs').session.get()?.username || ''
        db.prepare(`INSERT INTO audit_event (actor, operation, entity, entity_id, business_date, event_time, reason)
          VALUES (?, 'paperwork', 'sale', ?, ?, datetime('now','localtime'), 'Contact/salesman correction on a bill with returns')`)
          .run(actor, id, was.bill_date)
        return { id, bill_no: was.bill_no }
      }
      // The making discount as typed, before a scheme's waiver is folded in below.
      const making_disc_rs = num(head.making_discount)

      // ── loyalty: resolve how many points this bill redeems (capped to the
      // customer's available balance and to the bill's own value) before the
      // authoritative totals, so the discount flows through GST like any other.
      const setNum = (k, d) => {
        const v = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(k)?.value
        return v == null ? d : num(v)
      }
      const earnPct = setNum('loyalty_earn_pct', 0)
      const redeemValue = setNum('loyalty_redeem_value', 1) || 1
      const party0 = head.party_id
        ? db.prepare(`SELECT loyalty_enabled, loyalty_points FROM party WHERE id = ?`).get(head.party_id)
        : null
      let loyalty_redeemed = 0
      if (party0 && num(head.loyalty_redeem) > 0) {
        const prior = db.prepare(
          `SELECT COALESCE(SUM(loyalty_earned - loyalty_redeemed),0) v
           FROM sale WHERE party_id = ? AND id <> ?`).get(head.party_id, id ?? -1).v
        const available = num(party0.loyalty_points) + num(prior)
        const t0 = calc.saleTotals({ ...head, loyalty_discount: 0 }, items,
          payload.urds || [], payload.metals || []).totals
        const capRs = Math.max(0, t0.bill_amount - num(head.bill_discount) - num(head.making_discount))
        loyalty_redeemed = Math.max(0, Math.min(
          num(head.loyalty_redeem), available, Math.floor(capRs / redeemValue)))
      }
      head.loyalty_discount = calc.r2(loyalty_redeemed * redeemValue)

      // ── Gold Saving Scheme redemption ──
      // Two different things can come off a bill, and they land in different
      // places: an 'On Making' waiver is a discount, so it goes in before tax,
      // while the scheme's rupee (or gram) balance is money already banked as a
      // liability, so it settles the bill after tax.
      head.gss_amount = 0
      head.gss_weight = 0
      head.gss_return = num(head.gss_return)
      if (head.gss_id) {
        const acct = db.prepare(`SELECT * FROM gss_account WHERE id = ?`).get(head.gss_id)
        if (!acct) throw new Error('Scheme account not found')
        if (head.party_id && acct.party_id !== head.party_id) {
          throw new Error('That scheme belongs to a different customer')
        }
        const bal = gss.balance({
          id: head.gss_id, as_of: head.bill_date || today(),
          rate: num(head.gss_rate), exclude_sale_id: id ?? null,
        })

        // The making waiver is a discount, so it must be in before GST is taken.
        if (bal.making_disc_pct > 0) {
          const mk = calc.saleTotals({ ...head, making_discount: 0 }, items,
            payload.urds || [], payload.metals || []).totals.making_amount
          const waiver = calc.r2(mk * bal.making_disc_pct / 100)
          head.making_discount = calc.r2(Math.min(mk, num(head.making_discount) + waiver))
        }

        if (bal.weighted && num(head.gss_rate) <= 0) {
          throw new Error(`Enter the ${bal.metal} rate to value this scheme balance`)
        }
        // What the bill can absorb, once old gold and cash taken are allowed for.
        const t1 = calc.saleTotals({ ...head, gss_amount: 0 }, items,
          payload.urds || [], payload.metals || []).totals
        const payable = Math.max(0, calc.r2(
          t1.total_amount - t1.urd_amount - t1.amount_received))
        const wantAll = head.gss_redeem == null || head.gss_redeem === ''
        const asked = wantAll ? bal.redeem_value : num(head.gss_redeem)
        const applied = calc.r2(Math.max(0, Math.min(asked, bal.redeem_value, payable)))

        head.gss_amount = applied
        // Anything left over stays on the account for next time unless the
        // customer asks for it back in cash.
        head.gss_return = calc.r2(Math.max(0, Math.min(
          num(head.gss_return), calc.r2(bal.redeem_value - applied))))
        // Grams this bill consumes — both what it spent and what it handed back,
        // since either way those grams have left the account.
        head.gss_weight = bal.weighted
          ? calc.r3((applied + head.gss_return) / num(head.gss_rate)) : 0
      }

      // ── Card-swipe charges ──
      // The bank takes a percentage of a card payment. The shop decides how much
      // of that to pass on: the customer's share is added to the bill, the shop's
      // share is an expense it absorbs. Both are derived from the account marked
      // as the card-swap account, so changing the rate never rewrites old bills.
      head.card_charge_customer = 0
      head.card_charge_shop = 0
      // On a split bill only the card leg goes through the terminal, so that leg
      // alone is what the bank charges on — the cash half of a half-and-half
      // payment must not attract a swipe fee.
      const cardLeg = (payload.payments || [])
        .filter((p) => String(p.mode || '') === 'Card')
        .reduce((a, p) => a + Math.max(0, num(p.amount)), 0)
      const isSplit = (payload.payments || []).some((p) => num(p.amount) > 0)
      if (isSplit ? cardLeg > 0 : head.payment_mode === 'Card') {
        const card = db
          .prepare(`SELECT * FROM account WHERE is_card_swap = 1 ORDER BY id LIMIT 1`)
          .get()
        if (card) {
          const t0 = calc.saleTotals({ ...head, card_charge_customer: 0 }, items,
            payload.urds || [], payload.metals || []).totals
          // The fee is on what actually goes through the terminal. On a credit
          // bill nothing is swiped yet, so there is nothing for the bank to take
          // a cut of — charging a fee there would bill the customer for a card
          // they never presented.
          const swiped = isSplit
            ? cardLeg
            : num(head.amount_received) > 0
              ? num(head.amount_received)
              : head.is_credit
                ? 0
                : Math.max(0, t0.total_amount - t0.urd_amount - num(head.gss_amount))
          head.card_charge_customer = calc.r2(swiped * num(card.card_pct_customer) / 100)
          head.card_charge_shop = calc.r2(swiped * num(card.card_pct_shop) / 100)
        }
      }

      // Direct amount: the typed figure IS the line's price — the rate only
      // prints, and making, stone and hallmark are all inside it. A piece left
      // with that figure blank would go out on the bill at ₹0, so it is refused
      // rather than guessed from weight × rate, which would leave out the making.
      if (head.direct_amount) {
        items.forEach((l, i) => {
          if ((num(l.gross_wt) > 0 || num(l.qty) > 0) && !(num(l.entered_amount) > 0)) {
            throw new Error(
              `Line ${i + 1} (${l.item_name || l.tag || 'item'}): Direct amount is on, so type the ` +
              'amount this piece sells for — a blank amount would bill it at ₹0.'
            )
          }
        })
      }

      // Validate the rate even for direct bills, where zero is a valid estimate.
      const weightwise = !!head.weightwise && !head.direct_amount
      items.forEach((l, i) => {
        const rate = Number(l.rate_per_gm ?? 0)
        const priced = calc.saleLine({ ...l, rate_per_gm: 0 })
        const perPiece = num(l.qty) > 0 && num(priced.net_wt) === 0
        const component = num(priced.mkg_amount) + num(priced.hallmark_charges) + num(priced.stone_amount) + num(priced.diamond_amount)
        const flatService = num(l.mkg_amount) > 0 || num(l.hallmark_charges) > 0
        const needsRate = !head.direct_amount && (perPiece ? !flatService : (!(weightwise && !l.is_loose) && component <= 0))
        if (!Number.isFinite(rate) || rate < 0 || rate > 1000000 || (needsRate && rate === 0))
          throw new Error(`Line ${i + 1} (${l.item_name || l.tag || 'item'}): Enter a valid rate above 0 when needed and no more than 1000000.`)
      })
      if (weightwise) {
        for (const m of payload.metals || []) {
          const r = Number(m.rate_per_gm ?? 0)
          if (!Number.isFinite(r) || r < 0 || r > 1000000)
            throw new Error(`${m.metal || 'Metal'} settlement: enter a rate per gram between 0 and 1000000.`)
        }
      }

      // A counter bill — no customer, not on credit — with the received box left
      // blank was paid at the counter: the customer walked out with the piece and
      // there is nobody to chase. The Day Book already counts it as a cash sale;
      // take it as received in full so the cash book says the same. Left at 0 it
      // posted the sale but no money and no receivable, and the trial balance
      // went out by the whole bill.
      if (!head.party_id && !head.is_credit && !isSplit && !(num(head.amount_received) > 0)) {
        const t0 = calc.saleTotals(head, items, payload.urds || [], payload.metals || []).totals
        const due = calc.r2(t0.total_amount - t0.urd_amount - t0.gss_amount)
        if (due > 0) head.amount_received = due
      }
      const computed = calc.saleTotals(
        head, items, payload.urds || [], payload.metals || []
      )
      if (weightwise) {
        for (const m of computed.metals) {
          if (m.balance_wt !== 0 && !(m.rate_per_gm > 0))
            throw new Error(`${m.metal || 'Metal'} settlement: enter a rate above 0 for weight settled in cash.`)
        }
      }
      validateOldGold(computed.urds, { requireAmount: false })
      const t = computed.totals
      // Whatever is still open has to sit on somebody's khata — a short payment
      // typed on a walk-in bill, a credit bill with no customer, or an exchange
      // that leaves the shop owing a customer it cannot name. Same rule as an
      // old gold bill.
      if (!head.party_id && Math.abs(t.net_balance) >= 0.005) {
        throw new Error(
          `This bill leaves ₹${t.net_balance.toFixed(2)} unsettled. Select a customer to put ` +
          'it on their khata, or enter the full amount received.'
        )
      }
      // Points earned: a percentage of the bill's goods value, for members only.
      const loyalty_earned = party0 && party0.loyalty_enabled
        ? calc.r2(t.bill_amount * earnPct / 100) : 0

      let bill_no = head.bill_no

      // Pieces this bill sold that have since come back on a sales return (and
      // may have been sold again). The bill still shows them — it did sell them —
      // but correcting it must not sell them a second time off the shelf or
      // refuse because another bill now holds them.
      const cameBack = new Set(id ? db.prepare(
        `SELECT si.tag_stock_id FROM sale_item si JOIN tag_stock ts ON ts.id = si.tag_stock_id
         WHERE si.sale_id = ? AND ts.sold_doc <> ?`
      ).all(id, `SALE:${id}`).map((r) => r.tag_stock_id) : [])
      if (id) {
        clearPostings(db, 'SALE', id)
        erp.sellerGoods.reopenForSale(db, { sale_id: id, actor: require('./auth.cjs').session.get()?.username })
        db.prepare(`UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE sold_doc = ?`)
          .run(`SALE:${id}`)
        db.prepare(`DELETE FROM sale_item WHERE sale_id = ?`).run(id)
        db.prepare(`DELETE FROM sale_urd  WHERE sale_id = ?`).run(id)
        db.prepare(`DELETE FROM sale_metal WHERE sale_id = ?`).run(id)
        db.prepare(`DELETE FROM sale_payment WHERE sale_id = ?`).run(id)
      } else {
        bill_no = nextDocNo('SALE', head.prefix || 'Service')
      }

      const row = {
        manual_no: '', due_date: '', party_id: null, party_name: '', address: '', mobile: '',
        area: '', state: 'Maharashtra', salesman: '', is_credit: 0, payment_mode: 'Cash',
        gst_not_required: 0, weightwise: 0, manual_urd_amount: 0, gss_id: null,
        // Set only when the money on this bill reached the books on an EARLIER
        // document — an order advance. The bill still shows it as received, so
        // the customer's balance is right, but the cash leg is not posted again:
        // it belongs to the day the customer actually paid, not to today.
        advance_posted: 0,
        ...head,
        client_key: clientKey,
        bill_no,
        prefix: head.prefix || 'Service',
        bill_date: head.bill_date || today(),
        ...t,
        loyalty_earned, loyalty_redeemed, making_disc_rs,
      }
      row.is_credit = row.is_credit ? 1 : 0
      row.gst_not_required = row.gst_not_required ? 1 : 0
      row.gst_intra = Number(calc.isIntraState(row.state, company.read().state))
      row.weightwise = row.weightwise ? 1 : 0
      row.direct_amount = row.direct_amount ? 1 : 0
      // This is a presentation choice for direct-total invoices only. Never let
      // a stale checked value hide calculated line prices on a normal invoice.
      row.hide_item_amounts = row.direct_amount && row.hide_item_amounts ? 1 : 0
      // The part of "received" that is an order advance, already on the books
      // on the order date. A saved bill reads it off the order it was made from
      // — the invoice screen does not send it back, and trusting a flag meant an
      // edit either re-posted the advance or, holding the flag, posted none of
      // the balance the customer came back to pay.
      row.advance_posted = calc.r2(id
        ? num(db.prepare(
            `SELECT COALESCE(SUM(advance_amount),0) v FROM order_booking WHERE sale_id = ?`
          ).get(id).v)
        : num(head.advance_posted))
      if (row.advance_posted > 0 && t.amount_received < row.advance_posted - 0.005) {
        throw new Error(
          `This bill was made from an order with an advance of ₹${row.advance_posted.toFixed(2)} ` +
          'already paid. The amount received cannot be less than the advance.'
        )
      }
      // Money this bill itself took, over and above the advance.
      const freshReceived = calc.r2(t.amount_received - row.advance_posted)

      // ── how the money was tendered ──
      // Blank rows are the grid's normal resting state, so they are dropped
      // rather than treated as a zero-rupee payment. What survives has to add up
      // to what the bill says was received: a split that does not foot would put
      // money in the drawer the bill never took, and the shop would find it only
      // at closing time with no way to tell which bill was wrong.
      const splits = (payload.payments || [])
        .map((s) => ({
          mode: String(s.mode || 'Cash'),
          amount: calc.r2(Math.max(0, num(s.amount))),
          ref: String(s.ref || ''),
        }))
        .filter((s) => s.amount > 0)
      if (splits.length) {
        const tendered = calc.r2(splits.reduce((a, s) => a + s.amount, 0))
        if (Math.abs(tendered - t.amount_received) > 0.01) {
          throw new Error(
            `The payment split comes to ₹${tendered.toFixed(2)} but the bill shows ` +
            `₹${t.amount_received.toFixed(2)} received. Make the two agree before saving.`
          )
        }
        // With a split, the bill's single mode names the largest leg, so lists
        // and filters that show one mode per bill still show the main one.
        row.payment_mode = splits.reduce((a, s) => (s.amount > a.amount ? s : a)).mode
      }

      if (id) {
        db.prepare(
          `UPDATE sale SET manual_no=@manual_no, bill_date=@bill_date, due_date=@due_date,
           party_id=@party_id, party_name=@party_name, address=@address, mobile=@mobile,
           area=@area, state=@state, salesman=@salesman, is_credit=@is_credit,
           payment_mode=@payment_mode, gst_not_required=@gst_not_required, weightwise=@weightwise,
           goods_amount=@goods_amount, making_amount=@making_amount, hallmark_amount=@hallmark_amount,
           bill_amount=@bill_amount, gst_pct=@gst_pct, gst_amount=@gst_amount, gst_intra=@gst_intra,
           bill_discount=@bill_discount, making_discount=@making_discount, other_amount=@other_amount,
           urd_amount=@urd_amount, manual_urd_amount=@manual_urd_amount, tcs_pct=@tcs_pct,
           tcs_amount=@tcs_amount, total_amount=@total_amount, amount_received=@amount_received,
           net_balance=@net_balance, loyalty_earned=@loyalty_earned,
           loyalty_redeemed=@loyalty_redeemed, loyalty_discount=@loyalty_discount,
           gss_id=@gss_id, gss_amount=@gss_amount, gss_weight=@gss_weight,
           gss_rate=@gss_rate, gss_return=@gss_return,
           card_charge_customer=@card_charge_customer, card_charge_shop=@card_charge_shop,
           making_disc_pct=@making_disc_pct, making_disc_rs=@making_disc_rs,
           direct_amount=@direct_amount, hide_item_amounts=@hide_item_amounts WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO sale (prefix, bill_no, manual_no, bill_date, due_date, party_id, party_name,
             address, mobile, area, state, salesman, is_credit, payment_mode, gst_not_required,
             weightwise, goods_amount, making_amount, hallmark_amount, bill_amount, gst_pct,
             gst_amount, bill_discount, making_discount, other_amount, urd_amount, manual_urd_amount,
             tcs_pct, tcs_amount, total_amount, amount_received, net_balance,
             loyalty_earned, loyalty_redeemed, loyalty_discount,
             gss_id, gss_amount, gss_weight, gss_rate, gss_return,
             card_charge_customer, card_charge_shop, making_disc_pct, making_disc_rs, direct_amount,
             hide_item_amounts, client_key, gst_intra)
             VALUES (@prefix,@bill_no,@manual_no,@bill_date,@due_date,@party_id,@party_name,
             @address,@mobile,@area,@state,@salesman,@is_credit,@payment_mode,@gst_not_required,
             @weightwise,@goods_amount,@making_amount,@hallmark_amount,@bill_amount,@gst_pct,
             @gst_amount,@bill_discount,@making_discount,@other_amount,@urd_amount,
             @manual_urd_amount,@tcs_pct,@tcs_amount,@total_amount,@amount_received,@net_balance,
             @loyalty_earned,@loyalty_redeemed,@loyalty_discount,
             @gss_id,@gss_amount,@gss_weight,@gss_rate,@gss_return,
             @card_charge_customer,@card_charge_shop,@making_disc_pct,@making_disc_rs,@direct_amount,
             @hide_item_amounts, @client_key, @gst_intra)`
          )
          .run(row).lastInsertRowid
      }

      // ── line items + stock consumption ──
      const insItem = db.prepare(
        `INSERT INTO sale_item (sale_id, line_no, tag, tag_stock_id, item_id, item_name, hsn, qty,
         gross_wt, purity, stone_wt, stone_rate, stone_amount, diamond_wt, diamond_rate,
         diamond_amount, net_wt, rate_per_gm, mkg_per_gm, mkg_pct, mkg_amount, total_amount,
         hallmark_charges, huid, item_total, purchase_id, entered_amount)
         VALUES (@sale_id,@line_no,@tag,@tag_stock_id,@item_id,@item_name,@hsn,@qty,@gross_wt,
         @purity,@stone_wt,@stone_rate,@stone_amount,@diamond_wt,@diamond_rate,@diamond_amount,
         @net_wt,@rate_per_gm,@mkg_per_gm,@mkg_pct,@mkg_amount,@total_amount,
         @hallmark_charges,@huid,@item_total,@purchase_id,@entered_amount)`
      )
      // Expired holds are released once per bill, not once per line.
      if (computed.items.some((l) => l.tag_stock_id)) erp.availability.sweepExpired(db, 'system')
      computed.items.forEach((l, i) => {
        // A tag_stock_id that names no piece would trip the line's foreign key
        // and surface as a bare "FOREIGN KEY constraint failed". Catch it here
        // so the shopkeeper is told which line is wrong, in words they can act
        // on, rather than a database error.
        if (l.tag_stock_id) {
          const known = db.prepare(`SELECT 1 FROM tag_stock WHERE id = ?`).get(l.tag_stock_id)
          if (!known) {
            throw new Error(
              `Line ${i + 1} (${l.item_name || l.tag || 'item'}) points at a tag that does not exist. ` +
              'Re-scan the piece.'
            )
          }
        }
        // An untagged line can name the purchase it was sold out of, so the
        // metal comes off that invoice's tally instead of just the loose pool.
        // Only a hand-typed metal line can: a tagged piece already belongs to
        // its purchase, and beads were never waiting for a label.
        const untaggedMetal = !l.tag_stock_id && !l.is_loose && !l.is_counted_metal
        const picked = untaggedMetal ? (num(l.purchase_id) || null) : null
        // Loose pool: book it to the oldest purchase with metal left, so that
        // purchase's "still to label" goes down (see oldestOpenPurchase).
        const purchase_id = picked || (untaggedMetal && num(l.net_wt) > 0
          ? oldestOpenPurchase(db, l.metal || 'Gold', num(l.net_wt), row.bill_date)
          : null)
        if (picked) {
          const pu = db.prepare(`SELECT id, invoice_no, metal FROM purchase WHERE id = ?`).get(purchase_id)
          if (!pu) throw new Error(`Line ${i + 1}: that purchase no longer exists.`)
          if (pu.metal !== (l.metal || 'Gold')) {
            throw new Error(
              `Line ${i + 1}: ${pu.invoice_no} is a ${pu.metal} purchase — this line is ${l.metal || 'Gold'}.`
            )
          }
          const left = purchaseTally(db, purchase_id).pending_net
          if (num(l.net_wt) > left + 0.005) {
            throw new Error(
              `Line ${i + 1}: only ${left.toFixed(3)} g of ${pu.invoice_no} is still unlabelled — ` +
              `this line takes ${num(l.net_wt).toFixed(3)} g.`
            )
          }
        }
        insItem.run({
          tag: '', tag_stock_id: null, item_id: null, hsn: '', qty: 0, gross_wt: 0, purity: 0,
          stone_wt: 0, stone_rate: 0, stone_amount: 0, diamond_wt: 0, diamond_rate: 0,
          diamond_amount: 0, rate_per_gm: 0, mkg_per_gm: 0, mkg_pct: 0,
          hallmark_charges: 0, huid: '',
          ...l, sale_id: id, line_no: i + 1, purchase_id,
          // The grid clears the making fields to '' when the other one is used.
          // Those are REAL columns, so coerce rather than store an empty string.
          mkg_per_gm: num(l.mkg_per_gm), mkg_pct: num(l.mkg_pct),
          entered_amount: t.direct_amount ? num(l.entered_amount) : 0,
        })
        // A loose item leaves the lot by weight — 10 g off the 100 g of mani.
        // There is no tag to mark sold, so this row IS the stock movement.
        if (isLooseItem(db, l.item_id)) {
          const onHand = looseOnHand(db, l.item_id)
          if (num(l.gross_wt) > onHand) {
            throw new Error(
              `Line ${i + 1}: only ${onHand} g of ${l.item_name || 'this item'} is in stock — ` +
              `the bill takes ${num(l.gross_wt)} g.`
            )
          }
          postItemStock(db, {
            item_id: l.item_id, gross_wt: num(l.gross_wt), qty: num(l.qty),
            rate: num(l.rate_per_gm), amount: num(l.total_amount),
            doc_type: 'SALE', doc_id: id, doc_no: bill_no, direction: 'OUT',
            entry_date: row.bill_date,
          })
        }
        // Metal sold before it was ever tagged — a piece billed by hand out of
        // bought stock. It has no tag to flip, so this row is the stock
        // movement: the grams leave the loose pool, or the pool would go on
        // showing them on the shelf after they walked out with the customer.
        if (!l.tag_stock_id && (!l.is_loose || l.is_counted_metal) && num(l.net_wt) > 0) {
          // Shops routinely bill hand-made or order pieces whose metal was never
          // booked into the loose pool, so refusing the sale would stop the
          // counter. The overdraw guard is therefore the owner's choice
          // (Settings key `block_untagged_overdraw`, off unless set to 1).
          if (!l.is_counted_metal && setNum('block_untagged_overdraw', 0) === 1) {
            const available = db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN net_wt ELSE -net_wt END),0) net,
              COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) fine
              FROM loose_stock WHERE metal=? AND is_tagged=0 AND is_urd=0`).get(l.metal || 'Gold')
            const neededFine = calc.fineWeight(num(l.net_wt), l.purity)
            if (num(l.net_wt) > available.net + 0.0005 || neededFine > available.fine + 0.0005) {
              const byFine = neededFine > 0 ? available.fine * num(l.net_wt) / neededFine : available.net
              const left = Math.max(0, Math.min(available.net, byFine))
              throw new Error(`Only ${calc.r3(left)} g of ${l.item_name || l.metal || 'item'} in stock.`)
            }
          }
          db.prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
             direction, is_tagged, entry_date) VALUES (?,?,?,?,'SALE',?,?,'OUT',?,?)`
          ).run(l.metal || 'Gold', num(l.gross_wt), num(l.net_wt),
                calc.fineWeight(num(l.net_wt), l.purity), id, bill_no, l.is_counted_metal ? 1 : 0, row.bill_date)
        }
        // A piece that came back on a return keeps its sale (the return books it
        // back in); only its shelf status is left alone.
        if (l.tag_stock_id && !cameBack.has(l.tag_stock_id)) {
          // T05/T11 final saleability: re-check holds AND status at save time.
          // Lookup-time availability is not enough — a hold placed after the
          // picker opened must still block the bill.
          const cur0 = db.prepare(`SELECT * FROM tag_stock WHERE id=?`).get(l.tag_stock_id)
          if (cur0) {
            erp.sellerGoods.settleOnSale(db, {
              tag: cur0, party_id: row.party_id, sale_id: id, bill_date: row.bill_date,
              actor: require('./auth.cjs').session.get()?.username,
            })
            erp.availability.assertSaleable(db, cur0)
          }
          // A physical piece can only be sold once. If it is no longer in stock the
          // UPDATE matches nothing — refuse the bill rather than silently double-sell.
          const res = db.prepare(
            `UPDATE tag_stock SET status='SOLD', sold_doc=? WHERE id=? AND status='IN_STOCK'`
          ).run(`SALE:${id}`, l.tag_stock_id)
          if (res.changes === 0) {
            const cur = db
              .prepare(`SELECT tag, status FROM tag_stock WHERE id = ?`)
              .get(l.tag_stock_id)
            throw new Error(
              cur
                ? `Tag ${cur.tag} is not in stock (${cur.status.toLowerCase().replace('_', ' ')}) — it cannot be billed again.`
                : 'That tagged piece no longer exists.'
            )
          }
        }
        if (l.tag_stock_id) {
          const ts = db
            .prepare(`SELECT final_wt FROM tag_stock WHERE id = ?`)
            .get(l.tag_stock_id)
          db.prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
             direction, is_tagged, entry_date) VALUES (?,?,?,?,'SALE',?,?,'OUT',1,?)`
          ).run(l.metal || 'Gold', num(l.gross_wt), num(l.net_wt), num(ts?.final_wt), id, bill_no, row.bill_date)
        }
      })

      // ── old gold received from the customer ──
      const insUrd = db.prepare(
        `INSERT INTO sale_urd (sale_id, line_no, code, name, description, gross_wt, net_wt,
         purity, final_wt, rate, amount)
         VALUES (@sale_id,@line_no,@code,@name,@description,@gross_wt,@net_wt,@purity,@final_wt,
         @rate,@amount)`
      )
      computed.urds.forEach((u, i) => {
        insUrd.run({
          code: `MO${i + 1}`, name: 'Old Gold', description: '', gross_wt: 0, purity: 0, rate: 0,
          ...u, sale_id: id, line_no: i + 1,
        })
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, is_urd, entry_date) VALUES ('Gold',?,?,?,'SALE',?,?,'IN',1,?)`
        ).run(num(u.gross_wt), num(u.net_wt), num(u.final_wt), id, bill_no, row.bill_date)
      })

      // ── weightwise settlement, one row per metal ──
      const insMetal = db.prepare(
        `INSERT INTO sale_metal (sale_id, metal, fine_sold, fine_urd, fine_wt,
         balance_wt, rate_per_gm, amount, pending_wt)
         VALUES (@sale_id,@metal,@fine_sold,@fine_urd,@fine_wt,
         @balance_wt,@rate_per_gm,@amount,@pending_wt)`
      )
      if (row.weightwise) {
        computed.metals.forEach((m) => insMetal.run({ ...m, sale_id: id }))
      }

      const insPay = db.prepare(
        `INSERT INTO sale_payment (sale_id, line_no, mode, amount, ref)
         VALUES (@sale_id,@line_no,@mode,@amount,@ref)`
      )
      splits.forEach((s, i) => insPay.run({ ...s, sale_id: id, line_no: i + 1 }))

      // ── money ledger (matches the demo's Account Display exactly) ──
      if (row.party_id) {
        const netSale = calc.r2(t.total_amount - t.urd_amount)
        if (netSale !== 0) {
          postLedger(db, {
            entry_date: row.bill_date, party_id: row.party_id, doc_type: 'SALE', doc_id: id,
            doc_no: bill_no, manual_no: row.manual_no || '',
            particulars: 'Sales Account', debit: netSale,
          })
        }
        if (freshReceived > 0) {
          postLedger(db, {
            entry_date: row.bill_date, party_id: row.party_id, doc_type: 'SALE', doc_id: id,
            doc_no: bill_no, particulars: 'Cash Account', credit: freshReceived,
          })
        }
        // Scheme money settles the customer's bill exactly like cash would.
        if (t.gss_amount > 0) {
          postLedger(db, {
            entry_date: row.bill_date, party_id: row.party_id, doc_type: 'SALE', doc_id: id,
            doc_no: bill_no, particulars: 'Gold Saving Scheme', credit: t.gss_amount,
          })
        }
      }
      // Money in, split by how it was tendered. A bill settled one way keeps a
      // single leg on the bill's own payment_mode; a split posts one leg per
      // mode, so the cash drawer and the bank each move by what actually
      // reached them instead of the whole bill landing in one of them.
      if (freshReceived > 0) {
        const legs = splits.length
          ? splits : [{ mode: row.payment_mode, amount: t.amount_received, ref: '' }]
        for (const s of advanceOffLegs(legs, row.advance_posted)) {
          postLedger(db, {
            entry_date: row.bill_date, account_id: moneyAccountFor(db, s.mode),
            doc_type: 'SALE', doc_id: id, doc_no: bill_no,
            particulars: splits.length
              ? `${row.party_name || 'Counter Sale'} — ${s.mode}${s.ref ? ` (${s.ref})` : ''}`
              : (row.party_name || 'Counter Sale'),
            debit: s.amount,
          })
        }
      }
      // Redeeming releases the deposit the shop was holding: the liability falls
      // by everything the bill consumed, and any part handed back leaves the till.
      //
      // But the liability only ever held what the member paid in. The maturity
      // bonus (and, on a weight scheme, the rise in the metal's price) is the
      // shop's own money, so that part of the redemption is an expense — taken
      // through the liability it drove the account negative and never showed
      // in the P&L. Deposits are used up first; a bill that empties the account
      // releases whatever deposit is left, so the liability ends at exactly zero.
      if (t.gss_amount + t.gss_return > 0) {
        const consumed = calc.r2(t.gss_amount + t.gss_return)
        const gssAcc = accountIdByName(db, 'Gold Saving Scheme')
        const paidIn = num(db.prepare(
          `SELECT COALESCE(SUM(amount),0) v FROM gss_receipt WHERE gss_id = ? AND status = 'RECEIVED'`
        ).get(row.gss_id).v)
        const released = num(db.prepare(
          `SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM ledger_entry l
           JOIN sale s2 ON s2.id = l.doc_id
           WHERE l.doc_type = 'SALE' AND l.account_id = ? AND s2.gss_id = ? AND s2.id <> ?`
        ).get(gssAcc, row.gss_id, id).v)
        const held = calc.r2(Math.max(0, paidIn - released))
        const left = gss.balance({ id: row.gss_id, as_of: row.bill_date })
        const emptied = left.weighted
          ? left.balance_weight <= 0.0005 : left.balance_amount <= 0.005
        const fromDeposits = calc.r2(emptied ? held : Math.min(held, consumed))
        const bonus = calc.r2(consumed - fromDeposits)
        if (fromDeposits > 0) {
          postLedger(db, {
            entry_date: row.bill_date, account_id: gssAcc,
            doc_type: 'SALE', doc_id: id, doc_no: bill_no,
            particulars: `${row.party_name || 'Customer'} — scheme redeemed`,
            debit: fromDeposits,
          })
        }
        if (Math.abs(bonus) >= 0.005) {
          // Seeded with the system accounts; created here for a book whose
          // account code was already taken by one of the shop's own heads.
          db.prepare(
            `INSERT OR IGNORE INTO account (code, name, acc_type, acc_group, is_system)
             VALUES (NULL, 'Scheme Bonus', 'Expense', 'Indirect Expense', 1)`
          ).run()
          postLedger(db, {
            entry_date: row.bill_date, account_id: accountIdByName(db, 'Scheme Bonus'),
            doc_type: 'SALE', doc_id: id, doc_no: bill_no,
            particulars: `${row.party_name || 'Customer'} — scheme bonus on ${bill_no}`,
            debit: bonus > 0 ? bonus : 0, credit: bonus < 0 ? -bonus : 0,
          })
        }
      }
      // The shop's slice of the swipe fee is a real cost — it must reach the P&L,
      // so it posts to an expense head and out of the bank, like any other fee.
      if (t.card_charge_shop > 0) {
        postLedger(db, {
          entry_date: row.bill_date, account_id: accountIdByName(db, 'Card Charges'),
          doc_type: 'SALE', doc_id: id, doc_no: bill_no,
          particulars: `Card swipe on ${bill_no}`, debit: t.card_charge_shop,
        })
        postLedger(db, {
          entry_date: row.bill_date, account_id: accountIdByName(db, 'Bank Account'),
          doc_type: 'SALE', doc_id: id, doc_no: bill_no,
          particulars: 'Card swipe charges', credit: t.card_charge_shop,
        })
      }
      if (t.gss_return > 0) {
        postLedger(db, {
          entry_date: row.bill_date,
          account_id: moneyAccountFor(db, row.payment_mode),
          doc_type: 'SALE', doc_id: id, doc_no: bill_no,
          particulars: `${row.party_name || 'Customer'} — scheme balance returned`,
          credit: t.gss_return,
        })
      }

      // ── metal (fine weight) ledger, one row per metal ──
      // fine_out: what we handed the customer, split by the piece's metal.
      // fine_in : old gold (always gold) plus, on a weightwise bill, the part
      //           settled in cash — which has been paid for in rupees and so
      //           comes off the metal owed, leaving exactly the pending weight.
      const byMetal = new Map()
      const bump = (metal, key, v) => {
        const m = byMetal.get(metal) || { fine_in: 0, fine_out: 0 }
        m[key] += v
        byMetal.set(metal, m)
      }
      for (const l of computed.items) bump(l.metal || 'Gold', 'fine_out', calc.fineWeight(l.net_wt, l.purity))
      for (const u of computed.urds) bump('Gold', 'fine_in', num(u.final_wt))
      if (row.weightwise) {
        for (const m of computed.metals) bump(m.metal || 'Gold', 'fine_in', num(m.balance_wt))
      }
      if (row.party_id) {
        const ins = db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'SALE',?,?,?,?,?)`
        )
        for (const [metal, m] of byMetal) {
          if (calc.r3(m.fine_in) === 0 && calc.r3(m.fine_out) === 0) continue
          ins.run(row.bill_date, row.party_id, metal, id, bill_no,
                  row.weightwise ? 'Sale bill (weightwise)' : 'Sale bill',
                  calc.r3(m.fine_in), calc.r3(m.fine_out))
        }
      }

      return { id, bill_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      // A return credits the customer for part of this bill. Deleting the bill
      // under it failed on the database's foreign key and showed the shopkeeper
      // "FOREIGN KEY constraint failed"; say what to do instead.
      const ret = db.prepare(
        `SELECT return_no FROM sale_return WHERE against_sale_id = ? ORDER BY id LIMIT 1`
      ).get(id)
      if (ret) {
        throw new Error(
          `Sales return ${ret.return_no} was made against this bill. Delete the return first.`
        )
      }
      clearPostings(db, 'SALE', id)
      erp.sellerGoods.reopenForSale(db, { sale_id: id, actor: require('./auth.cjs').session.get()?.username })
      db.prepare(`UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE sold_doc = ?`)
        .run(`SALE:${id}`)
      // Cancelling the bill an order became un-delivers the order, so it can be
      // billed again. Its advance is untouched — that money was received on the
      // order and never belonged to the bill. Left as DELIVERED the order would
      // be a dead end: no bill, and toInvoice refusing to make another one.
      // The old gold taken at booking went onto this bill, and the order's own
      // copy of it was taken off when the bill was raised. With the bill gone
      // the order carries it again, or the gold drops out of stock and off the
      // customer's khata.
      const reopened = db.prepare(`SELECT id FROM order_booking WHERE sale_id = ?`).all(id)
      db.prepare(
        `UPDATE order_booking SET status='RECEIVED', sale_id=NULL WHERE sale_id = ?`
      ).run(id)
      for (const o of reopened) postOrderUrd(db, o.id)
      const before = db.prepare(`SELECT prefix, bill_no, bill_date, gst_not_required FROM sale WHERE id = ?`).get(id)
      db.prepare(`DELETE FROM sale WHERE id = ?`).run(id)
      if (before) require('./audit.cjs').recordStrict(db, {
        actor: require('./auth.cjs').session.get()?.username, entity: 'sale', entity_id: id,
        operation: 'remove', business_date: before.bill_date, before,
      })
      return true
    })
    return tx()
  },

  /** Everything the invoice print template needs, in one call. */
  forPrint: ({ id }) => {
    const db = get()
    const head = sale.read({ id })
    if (!head) return null
    addPrintNames(db, head.items)
    const comp = company.read()
    const p = head.party_id ? db.prepare(`SELECT * FROM party WHERE id=?`).get(head.party_id) : null
    const pending = head.party_id ? party.balance({ id: head.party_id }).balance : 0
    return {
      company: comp,
      sale: head,
      party: p,
      pending_balance: pending,
      amount_in_words: calc.amountInWords(head.total_amount - head.urd_amount),
    }
  },
}

/* ───────────────────────── Old gold purchase (URD bill) ───────────────────────── */

/**
 * A customer sells old gold with nothing bought against it.
 *
 * The lines are the very same `sale_urd` rows a sale bill carries — keyed on
 * `urd_bill_id` instead of `sale_id` — so the URD stock, the Day Book's old
 * gold position and the Old Gold report all see both kinds in one place, and
 * nothing downstream has to know which way the metal came in.
 *
 * Money is the mirror of a sale: the shop owes the customer the bill's value,
 * pays some or all of it now out of cash or bank, and whatever is left sits on
 * the customer's khata as a credit (a negative balance), where a receipt
 * voucher or their next purchase clears it.
 */
const urd = {
  list: ({ from, to, search } = {}) => {
    const clauses = []
    if (from) clauses.push(`b.bill_date >= @from`)
    if (to) clauses.push(`b.bill_date <= @to`)
    if (search)
      clauses.push(`(b.bill_no LIKE '%'||@search||'%' OR b.party_name LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT b.*,
                (b.purchase_amount - b.discount + b.other_amount) AS total_amount,
                (SELECT COALESCE(SUM(u.gross_wt),0) FROM sale_urd u WHERE u.urd_bill_id = b.id) gross_wt,
                (SELECT COALESCE(SUM(u.net_wt),0)   FROM sale_urd u WHERE u.urd_bill_id = b.id) net_wt,
                (SELECT COALESCE(SUM(u.final_wt),0) FROM sale_urd u WHERE u.urd_bill_id = b.id) fine_wt,
                (SELECT COUNT(*) FROM sale_urd u WHERE u.urd_bill_id = b.id) lines
         FROM urd_bill b ${where} ORDER BY b.bill_date DESC, b.id DESC LIMIT 500`
      )
      .all({ from: from ?? '', to: to ?? '', search: search ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM urd_bill WHERE id = ?`).get(id)
    if (!head) return null
    head.total_amount = calc.r2(
      num(head.purchase_amount) - num(head.discount) + num(head.other_amount))
    head.urds = db
      .prepare(`SELECT * FROM sale_urd WHERE urd_bill_id = ? ORDER BY line_no`)
      .all(id)
    return head
  },

  /**
   * Create or update an old gold bill. Side effects: consumes a bill number,
   * books the metal into URD loose stock, and posts the money and metal ledgers.
   */
  save: (payload) => {
    const db = get()
    const tx = db.transaction(() => {
      const head = payload.head || {}
      validateRawOldGoldPurity(payload.urds || [])
      const computed = calc.urdTotals(head, payload.urds || [])
      const t = computed.totals
      if (!computed.urds.length) {
        throw new Error('Add at least one old gold item with a weight and amount')
      }
      validateOldGold(computed.urds)
      if (t.amount_given > t.total_amount + 0.005) {
        throw new Error(
          `Paying ₹${t.amount_given.toFixed(2)} on a bill worth ₹${t.total_amount.toFixed(2)} — ` +
          'the customer is owed less than that.'
        )
      }
      // A balance has to sit on somebody's khata. With no customer on the bill
      // there is nobody to owe, so it must be settled on the spot.
      if (!head.party_id && Math.abs(t.net_balance) >= 0.005) {
        throw new Error('Select a customer to leave a balance on their khata, or pay the bill in full.')
      }

      let id = head.id
      let bill_no = head.bill_no
      if (id) {
        clearPostings(db, 'URD', id)
        db.prepare(`DELETE FROM sale_urd WHERE urd_bill_id = ?`).run(id)
      } else {
        bill_no = nextDocNo('URD', head.prefix || 'O')
      }

      const row = {
        manual_no: '', party_id: null, party_name: '', by_hand: '', address: '', mobile: '',
        state: 'Maharashtra', narration: '',
        ...head,
        prefix: head.prefix || 'O',
        bill_no,
        bill_date: head.bill_date || today(),
        payment_mode: head.payment_mode || 'Cash',
        is_credit: t.net_balance > 0.005 ? 1 : 0,
        purchase_amount: t.purchase_amount, sub_tax: 0, discount: t.discount,
        other_amount: t.other_amount, gst_amount: 0,
        amount_given: t.amount_given, net_balance: t.net_balance,
      }

      if (id) {
        db.prepare(
          `UPDATE urd_bill SET manual_no=@manual_no, bill_date=@bill_date, party_id=@party_id,
           party_name=@party_name, by_hand=@by_hand, address=@address, mobile=@mobile,
           state=@state, is_credit=@is_credit, purchase_amount=@purchase_amount,
           sub_tax=@sub_tax, discount=@discount, other_amount=@other_amount,
           gst_amount=@gst_amount, amount_given=@amount_given, net_balance=@net_balance,
           payment_mode=@payment_mode, narration=@narration WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO urd_bill (prefix, bill_no, manual_no, bill_date, party_id, party_name,
             by_hand, address, mobile, state, is_credit, purchase_amount, sub_tax, discount,
             other_amount, gst_amount, amount_given, net_balance, payment_mode, narration)
             VALUES (@prefix,@bill_no,@manual_no,@bill_date,@party_id,@party_name,@by_hand,
             @address,@mobile,@state,@is_credit,@purchase_amount,@sub_tax,@discount,
             @other_amount,@gst_amount,@amount_given,@net_balance,@payment_mode,@narration)`
          )
          .run(row).lastInsertRowid
      }

      // ── the metal, line by line, into URD loose stock ──
      const insUrd = db.prepare(
        `INSERT INTO sale_urd (sale_id, urd_bill_id, line_no, code, name, description, gross_wt,
         net_wt, purity, final_wt, rate, amount, entered_amount)
         VALUES (NULL,@urd_bill_id,@line_no,@code,@name,@description,@gross_wt,@net_wt,@purity,
         @final_wt,@rate,@amount,@entered_amount)`
      )
      computed.urds.forEach((u, i) => {
        insUrd.run({
          code: `MO${i + 1}`, name: 'Old Gold', description: '', gross_wt: 0, purity: 0, rate: 0,
          ...u, urd_bill_id: id, line_no: i + 1,
        })
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, is_urd, entry_date) VALUES ('Gold',?,?,?,'URD',?,?,'IN',1,?)`
        ).run(num(u.gross_wt), num(u.net_wt), num(u.final_wt), id, bill_no, row.bill_date)
      })

      // ── money ──
      // The customer's khata: we owe them the bill (credit), and what we handed
      // over comes back off it (debit). A fully paid bill nets to nothing but
      // still shows both legs, so the ledger reads as what actually happened.
      if (row.party_id) {
        postLedger(db, {
          entry_date: row.bill_date, party_id: row.party_id, doc_type: 'URD', doc_id: id,
          doc_no: bill_no, manual_no: row.manual_no || '',
          particulars: 'Old Gold Purchase', credit: t.total_amount,
        })
        if (t.amount_given > 0) {
          postLedger(db, {
            entry_date: row.bill_date, party_id: row.party_id, doc_type: 'URD', doc_id: id,
            doc_no: bill_no,
            particulars: CASH_MODES.has(row.payment_mode) ? 'Cash Account' : 'Bank Account',
            debit: t.amount_given,
          })
        }
      }
      // Money out of the drawer or the bank.
      if (t.amount_given > 0) {
        postLedger(db, {
          entry_date: row.bill_date, account_id: moneyAccountFor(db, row.payment_mode),
          doc_type: 'URD', doc_id: id, doc_no: bill_no,
          particulars: `${row.party_name || 'Old gold purchase'} — old gold`,
          credit: t.amount_given,
        })
      }

      // ── metal: the customer handed us gold ──
      if (row.party_id && t.total_fine_wt > 0) {
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,'Gold','URD',?,?,?,?,0)`
        ).run(row.bill_date, row.party_id, id, bill_no, 'Old gold purchase', t.total_fine_wt)
      }

      return { id, bill_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      clearPostings(db, 'URD', id)
      db.prepare(`DELETE FROM sale_urd WHERE urd_bill_id = ?`).run(id)
      db.prepare(`DELETE FROM urd_bill WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },

  /** Everything the old gold bill print needs, in one call. */
  forPrint: ({ id }) => {
    const db = get()
    const bill = urd.read({ id })
    if (!bill) return null
    return {
      company: company.read(),
      bill,
      party: bill.party_id ? db.prepare(`SELECT * FROM party WHERE id=?`).get(bill.party_id) : null,
      pending_balance: bill.party_id ? party.balance({ id: bill.party_id }).balance : 0,
      amount_in_words: calc.amountInWords(bill.total_amount),
    }
  },
}

/* ───────────────────────────── Purchase ───────────────────────────── */

/**
 * Purchase ↔ label tally.
 *
 * What the invoice brought in (the Material-In metal lines) against the tagged
 * pieces that were made from it. Loose weight-wise items (mani, fuli) are left
 * out of the bought side: they are never labelled, they are sold by the gram.
 * A Mixed / Miscellaneous Metal line deliberately has no item_id, so it stays
 * on the bought side and may later be split into several real items while every
 * resulting tag remains tied to this one purchase.
 *
 * The decision is taken on NET weight — gross carries stones and beads that a
 * piece may or may not be weighed with, and fine carries the supplier's
 * wastage, which the tags never do.
 */
function purchaseTally(db, id) {
  const bought = db.prepare(
    `SELECT COUNT(*) lines,
            COALESCE(SUM(pi.gross_wt),0) gross, COALESCE(SUM(pi.net_wt),0) net,
            COALESCE(SUM(pi.fine_plus_wastage),0) fine
     FROM purchase_item pi LEFT JOIN item i ON i.id = pi.item_id
     WHERE pi.purchase_id = ? AND pi.direction = 'IN'
       AND COALESCE(i.stock_mode, 'TAG') NOT IN ('LOOSE_WT','LOOSE_QTY_WT')`
  ).get(id)
  const allocated = db.prepare(
    `SELECT COALESCE(SUM(a.gross_wt),0) wt,
            COALESCE(SUM(a.gross_wt * pi.purity / 100),0) fine
     FROM purchase_item_allocation a JOIN purchase_item pi ON pi.id=a.purchase_item_id
     WHERE pi.purchase_id=?`
  ).get(id).wt
  const tagged = db.prepare(
    `SELECT COUNT(*) pieces,
            COALESCE(SUM(gross_wt),0) gross, COALESCE(SUM(net_wt),0) net,
            COALESCE(SUM(final_wt),0) fine,
            COALESCE(SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END),0) sold,
            MAX(entry_date) last_date
     FROM tag_stock WHERE purchase_id = ?`
  ).get(id)
  // Metal sold untagged straight off this invoice — a bill line that named the
  // purchase it came from. It never got a label, but it has left the shop, so
  // it is no longer waiting for one.
  const soldLoose = db.prepare(
    `SELECT COUNT(*) lines,
            COALESCE(SUM(gross_wt),0) gross, COALESCE(SUM(net_wt),0) net,
            COALESCE(SUM(net_wt * purity / 100),0) fine
     FROM sale_item WHERE purchase_id = ? AND tag_stock_id IS NULL`
  ).get(id)
  // ...less any of it the customer brought back, which is on the shelf again.
  const returned = db.prepare(
    `SELECT COALESCE(SUM(gross_wt),0) gross, COALESCE(SUM(net_wt),0) net,
            COALESCE(SUM(net_wt * purity / 100),0) fine
     FROM sale_return_item WHERE purchase_id = ? AND tag_stock_id IS NULL`
  ).get(id)
  soldLoose.gross -= returned.gross
  soldLoose.net -= returned.net
  soldLoose.fine -= returned.fine
  const pending_gross = calc.r3(bought.gross - allocated - tagged.gross - soldLoose.gross)
  const raw_pending_net = calc.r3(bought.net - allocated - tagged.net - soldLoose.net)
  const tally_adjustment_net = calc.r3(num(db.prepare(
    `SELECT tally_adjustment_net FROM purchase WHERE id = ?`
  ).get(id)?.tally_adjustment_net))
  const pending_net = calc.r3(raw_pending_net + tally_adjustment_net)
  const status = bought.net <= 0.0005
    ? 'NONE'
    : Math.abs(pending_net) <= 0.005 ? 'TALLIED'
    : pending_net > 0 ? 'PENDING' : 'OVER'
  return {
    bought_lines: bought.lines,
    bought_gross: calc.r3(bought.gross - allocated), bought_net: calc.r3(bought.net - allocated),
    bought_fine: calc.r3(bought.fine - allocated.fine),
    tagged_pieces: tagged.pieces, tagged_sold: tagged.sold,
    tagged_gross: calc.r3(tagged.gross), tagged_net: calc.r3(tagged.net),
    tagged_fine: calc.r3(tagged.fine),
    last_tagged_date: tagged.last_date || '',
    sold_loose_lines: soldLoose.lines,
    sold_loose_gross: calc.r3(soldLoose.gross), sold_loose_net: calc.r3(soldLoose.net),
    sold_loose_fine: calc.r3(soldLoose.fine),
    pending_gross, raw_pending_net, tally_adjustment_net, pending_net, status,
  }
}

const purchase = {
  list: ({ from, to, search } = {}) => {
    const clauses = []
    if (from) clauses.push(`p.invoice_date >= @from`)
    if (to) clauses.push(`p.invoice_date <= @to`)
    if (search) clauses.push(`(p.invoice_no LIKE '%'||@search||'%' OR p.party_name LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const db = get()
    // Weight on the register, not just money: gross / net / fine of what came
    // in, and what the invoice has been labelled up to.
    return db
      .prepare(
        `SELECT p.*,
                (SELECT COALESCE(SUM(gross_wt),0) FROM purchase_item
                  WHERE purchase_id = p.id AND direction = 'IN') AS in_gross_wt,
                (SELECT COALESCE(SUM(net_wt),0) FROM purchase_item
                  WHERE purchase_id = p.id AND direction = 'IN') AS in_net_wt,
                (SELECT COALESCE(SUM(pi.fine_plus_wastage),0) FROM purchase_item pi
                  WHERE pi.purchase_id = p.id AND pi.direction = 'IN')
                - (SELECT COALESCE(SUM(a.gross_wt*pi.purity/100),0)
                   FROM purchase_item_allocation a JOIN purchase_item pi ON pi.id=a.purchase_item_id
                   WHERE pi.purchase_id=p.id) AS in_fine_wt,
                (SELECT COALESCE(SUM(fine_plus_wastage),0) FROM purchase_item
                  WHERE purchase_id = p.id AND direction = 'OUT') AS out_fine_wt
         FROM purchase p ${where} ORDER BY p.invoice_date DESC, p.id DESC LIMIT 500`
      )
      .all({ from: from ?? '', to: to ?? '', search: search ?? '' })
      .map((r) => ({ ...r, tally: purchaseTally(db, r.id) }))
  },

  /** The tally for one invoice, plus the pieces made from it. */
  tally: ({ id }) => {
    const db = get()
    return {
      ...purchaseTally(db, id),
      tags: db.prepare(
        `SELECT ts.id, ts.tag, ts.gross_wt, ts.net_wt, ts.purity, ts.final_wt, ts.status,
                ts.entry_date, i.name AS item_name
         FROM tag_stock ts JOIN item i ON i.id = ts.item_id
         WHERE ts.purchase_id = ? ORDER BY ts.tag`
      ).all(id),
      loose_sales: db.prepare(
        `SELECT si.id, si.item_name, si.gross_wt, si.net_wt, si.purity,
                s.bill_no, s.bill_date, s.party_name
         FROM sale_item si JOIN sale s ON s.id = si.sale_id
         WHERE si.purchase_id = ? AND si.tag_stock_id IS NULL
         ORDER BY s.bill_date, s.id, si.line_no`
      ).all(id),
    }
  },

  /**
   * Purchases that still have metal waiting to be labelled — what the tag
   * screen offers when pieces are made "from a purchase". Newest first.
   */
  openForTagging: ({ metal, includeOver = false } = {}) => {
    const db = get()
    return db
      .prepare(
        `SELECT id, invoice_no, invoice_date, party_name, metal FROM purchase
         ${metal ? 'WHERE metal = @metal' : ''}
         ORDER BY invoice_date DESC, id DESC LIMIT 300`
      )
      .all({ metal: metal ?? '' })
      .map((p) => ({ ...p, ...purchaseTally(db, p.id) }))
      // An over-labelled invoice has no metal left to turn into another piece,
      // so it is never offered as a source. The tag screen asks for it anyway
      // (includeOver) to show "Over by" and let the owner mark it tallied.
      .filter((p) => p.status === 'PENDING' || (includeOver && p.status === 'OVER'))
  },

  /**
   * Accept (or undo) the final physical short/over difference on an invoice.
   * Bought and labelled weights are never changed; only an explicit adjustment
   * is stored. If labels later change, the new difference becomes visible again.
   */
  markTallied: ({ id, tallied = true }) => {
    const db = get()
    const exists = db.prepare(`SELECT id FROM purchase WHERE id = ?`).get(id)
    if (!exists) throw new Error('Purchase not found')
    const t = purchaseTally(db, id)
    const adjustment = tallied ? calc.r3(-t.raw_pending_net) : 0
    db.prepare(`UPDATE purchase SET tally_adjustment_net = ? WHERE id = ?`).run(adjustment, id)
    return purchaseTally(db, id)
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM purchase WHERE id = ?`).get(id)
    if (!head) return null
    head.tally = purchaseTally(db, id)
    // Stock mode belongs to the item master, so derive both flags on read. A
    // counted precious-metal lot must not reopen as a non-metal loose item: that
    // would make its rate, fine weight and purchase preview change on screen.
    head.items = db
      .prepare(`SELECT * FROM purchase_item WHERE purchase_id = ? ORDER BY line_no`)
      .all(id)
      .map((l) => ({
        ...l,
        allocations: db.prepare(`SELECT a.item_id, i.name AS item_name, a.gross_wt
          FROM purchase_item_allocation a JOIN item i ON i.id=a.item_id
          WHERE a.purchase_item_id=? ORDER BY a.id`).all(l.id),
        is_loose: isNonMetalLooseItem(db, l.item_id) ? 1 : 0,
        is_counted_metal: isCountedMetalItem(db, l.item_id) ? 1 : 0,
      }))
    return head
  },

  save: (payload) => {
    const db = get()
    const tx = db.transaction(() => {
      const { head } = payload
      // Stamp the loose lines before the totals are taken. The purchase screen
      // seeds a line's purity from the item's group, so a bead line arrives
      // carrying 91.6 unless it is marked here — and that purity is what would
      // otherwise price it and push it onto the supplier's gold khata.
      const lines = (payload.items || []).map((l) => ({
        ...l, is_loose: isNonMetalLooseItem(db, l.item_id) ? 1 : 0,
        is_counted_metal: isCountedMetalItem(db, l.item_id) ? 1 : 0,
      }))
      const computed = calc.purchaseTotals(head, lines)
      const t = computed.totals
      // What is not paid now is owed to the supplier — and with no supplier on
      // the bill there is no khata to owe it on, so it would vanish from the books.
      if (!head.party_id && Math.abs(t.net_balance) >= 0.005) {
        throw new Error(
          `This purchase leaves ₹${t.net_balance.toFixed(2)} unpaid. Select the supplier to put ` +
          'it on their khata, or pay it in full.'
        )
      }

      let id = head.id
      let invoice_no = head.invoice_no
      const lotsOk = id ? guardLooseLots(db, 'PURCHASE', id) : () => {}
      if (id) {
        clearPostings(db, 'PURCHASE', id)
        db.prepare(`DELETE FROM purchase_item WHERE purchase_id = ?`).run(id)
      } else {
        invoice_no = nextDocNo('PURCHASE', head.prefix || 'MI')
      }

      const row = {
        manual_no: '', party_id: null, party_name: '', remark: '', state: 'Maharashtra',
        is_credit: 1, gst_not_required: 0, metal: 'Gold',
        ...head, invoice_no, prefix: head.prefix || 'MI',
        invoice_date: head.invoice_date || today(), ...t,
      }
      row.is_credit = row.is_credit ? 1 : 0
      row.gst_not_required = row.gst_not_required ? 1 : 0

      if (id) {
        db.prepare(
          `UPDATE purchase SET manual_no=@manual_no, invoice_date=@invoice_date, party_id=@party_id,
           party_name=@party_name, remark=@remark, state=@state, metal=@metal, is_credit=@is_credit,
           gst_not_required=@gst_not_required, purchase_amount=@purchase_amount, discount=@discount,
           return_amount=@return_amount, gst_pct=@gst_pct, gst_amount=@gst_amount, sub_tax=@sub_tax,
           tcs_pct=@tcs_pct, tcs_amount=@tcs_amount, bill_amount=@bill_amount,
           paid_amount=@paid_amount, paid_fine_wt=@paid_fine_wt, paid_fine_rate=@paid_fine_rate,
           paid_fine_amount=@paid_fine_amount, net_balance=@net_balance WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO purchase (prefix, invoice_no, manual_no, invoice_date, party_id, party_name,
             remark, state, metal, is_credit, gst_not_required, purchase_amount, discount, return_amount,
             gst_pct, gst_amount, sub_tax, tcs_pct, tcs_amount, bill_amount, paid_amount,
             paid_fine_wt, paid_fine_rate, paid_fine_amount, net_balance)
             VALUES (@prefix,@invoice_no,@manual_no,@invoice_date,@party_id,@party_name,@remark,
             @state,@metal,@is_credit,@gst_not_required,@purchase_amount,@discount,@return_amount,@gst_pct,
             @gst_amount,@sub_tax,@tcs_pct,@tcs_amount,@bill_amount,@paid_amount,
             @paid_fine_wt,@paid_fine_rate,@paid_fine_amount,@net_balance)`
          )
          .run(row).lastInsertRowid
      }

      const insItem = db.prepare(
        `INSERT INTO purchase_item (purchase_id, line_no, direction, item_id, item_name, qty,
         gross_wt, black_beads, stone_wt, net_wt, purity, rate, amount, wastage_pct,
         fine_plus_wastage, hallmark_charges, hallmark_amount, huid)
         VALUES (@purchase_id,@line_no,@direction,@item_id,@item_name,@qty,@gross_wt,@black_beads,
         @stone_wt,@net_wt,@purity,@rate,@amount,@wastage_pct,@fine_plus_wastage,
         @hallmark_charges,@hallmark_amount,@huid)`
      )
      computed.items.forEach((l, i) => {
        const allocations = l.item_name === 'Mixed / Miscellaneous Metal' ? (l.allocations || []) : []
        const allocatedWt = allocations.reduce((s, a) => s + num(a.gross_wt), 0)
        if (allocatedWt > num(l.net_wt) + 0.005) {
          throw new Error(`Mixed lot allocation (${allocatedWt} g) exceeds its net weight (${num(l.net_wt)} g).`)
        }
        for (const a of allocations) {
          if (!isNonMetalLooseItem(db, a.item_id)) {
            throw new Error('Mixed lots can only be allocated to items set to Loose — by weight.')
          }
          if (!(num(a.gross_wt) > 0)) throw new Error('Enter a positive weight for every mixed lot allocation.')
        }
        const savedItem = insItem.run({
          direction: 'IN', item_id: null, qty: 0, gross_wt: 0, black_beads: 0, stone_wt: 0,
          purity: 0, rate: 0, wastage_pct: 0, hallmark_charges: 0, hallmark_amount: 0, huid: '',
          ...l, purchase_id: id, line_no: i + 1,
        })
        if (allocations.length) {
          const mixedItemId = Number(savedItem.lastInsertRowid)
          const insertAllocation = db.prepare(`INSERT INTO purchase_item_allocation
            (purchase_item_id,item_id,gross_wt) VALUES (?,?,?)`)
          for (const a of allocations) insertAllocation.run(mixedItemId, a.item_id, num(a.gross_wt))
        }
        // Mani bought as a 100 g lot is stocked against the item, by weight. It is
        // not metal, so it must not also land in loose_stock — that would add
        // beads to the shop's gold position.
        if (isLooseItem(db, l.item_id)) {
          // Beads going back to the supplier can only be beads the shop holds.
          if (l.direction === 'OUT') {
            const onHand = looseOnHand(db, l.item_id)
            if (num(l.gross_wt) > onHand) {
              throw new Error(
                `Line ${i + 1}: only ${onHand} g of ${l.item_name || 'this item'} is in stock — ` +
                `the purchase sends out ${num(l.gross_wt)} g.`
              )
            }
          }
          postItemStock(db, {
            item_id: l.item_id, gross_wt: num(l.gross_wt), qty: num(l.qty),
            rate: num(l.rate), amount: num(l.amount),
            doc_type: 'PURCHASE', doc_id: id, doc_no: invoice_no,
            direction: l.direction === 'OUT' ? 'OUT' : 'IN',
            entry_date: row.invoice_date,
          })
          postCountedMetalStock(db, { ...l, doc_type: 'PURCHASE', doc_id: id, doc_no: invoice_no,
            direction: l.direction === 'OUT' ? 'OUT' : 'IN', entry_date: row.invoice_date })
        } else {
          const remainingNet = Math.max(0, num(l.net_wt) - allocatedWt)
          const ratio = num(l.net_wt) > 0 ? remainingNet / num(l.net_wt) : 1
          db.prepare(
            `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
             direction, entry_date) VALUES (?,?,?,?,'PURCHASE',?,?,?,?)`
          ).run(row.metal, num(l.gross_wt) * ratio, remainingNet, num(l.fine_plus_wastage) * ratio, id, invoice_no,
                l.direction === 'OUT' ? 'OUT' : 'IN', row.invoice_date)
          for (const a of allocations) {
            const amount = num(a.gross_wt) * (num(l.amount) / Math.max(0.001, num(l.net_wt)))
            postItemStock(db, {
              item_id: a.item_id, gross_wt: num(a.gross_wt), qty: 0,
              rate: num(l.amount) / Math.max(0.001, num(l.net_wt)), amount,
              doc_type: 'PURCHASE', doc_id: id, doc_no: invoice_no,
              direction: 'IN', entry_date: row.invoice_date,
              remark: `Allocated from mixed purchase line ${i + 1}`,
            })
          }
        }
      })

      if (row.party_id) {
        // In a metal exchange the bill can swing negative — we handed back more
        // value than we took in, so the supplier owes us. Post it on the right side.
        if (t.bill_amount >= 0) {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'PURCHASE',
            doc_id: id, doc_no: invoice_no, particulars: 'Purchase Account',
            credit: t.bill_amount,
          })
        } else {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'PURCHASE',
            doc_id: id, doc_no: invoice_no, particulars: 'Material Returned',
            debit: Math.abs(t.bill_amount),
          })
        }
        if (t.paid_amount > 0) {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'PURCHASE',
            doc_id: id, doc_no: invoice_no, particulars: 'Cash Account', debit: t.paid_amount,
          })
        }
        // Paid in fine metal: the value comes off what we owe, exactly as cash
        // would. The grams themselves are posted below — on the gold khata and
        // out of the loose pool — so this is the money leg only.
        if (t.paid_fine_amount > 0) {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'PURCHASE',
            doc_id: id, doc_no: invoice_no,
            particulars: `Paid in fine ${t.paid_fine_wt.toFixed(3)} g @ ${t.paid_fine_rate}`,
            debit: t.paid_fine_amount,
          })
        }
      }
      if (t.paid_amount > 0) {
        postLedger(db, {
          entry_date: row.invoice_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'PURCHASE', doc_id: id, doc_no: invoice_no,
          particulars: row.party_name || 'Purchase', credit: t.paid_amount,
        })
      }
      if (t.paid_fine_wt > 0) {
        // The metal handed over leaves the shop's loose pool of that metal.
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, entry_date) VALUES (?,?,?,?,'PURCHASE',?,?,'OUT',?)`
        ).run(row.metal, t.paid_fine_wt, t.paid_fine_wt, t.paid_fine_wt, id, invoice_no,
              row.invoice_date)
      }

      // ── Metal (fine weight) khata ──
      // fine_in  = metal that came into the shop from this party
      // fine_out = metal the shop handed to them
      if (row.party_id && (t.in_fine_wt || t.out_fine_wt)) {
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'PURCHASE',?,?,?,?,?)`
        ).run(row.invoice_date, row.party_id, row.metal, id, invoice_no,
              t.is_exchange ? 'Metal exchange' : 'Purchase',
              t.in_fine_wt, t.out_fine_wt)
      }
      // Fine given as payment is its own line on the khata, so the supplier's
      // statement reads "purchase 100 g, paid 60 g" rather than a single net.
      if (row.party_id && t.paid_fine_wt > 0) {
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'PURCHASE',?,?,?,0,?)`
        ).run(row.invoice_date, row.party_id, row.metal, id, invoice_no,
              'Paid in fine', t.paid_fine_wt)
      }

      lotsOk()
      return { id, invoice_no, tally: purchaseTally(db, id) }
    })
    return tx()
  },

  /**
   * Everything the purchase-bill print needs, in one call.
   *
   * A printed bill must agree with the books to the paisa, so the money is read
   * straight off the saved row rather than recomputed here, and the few figures
   * the row does not store — the per-direction weight strip and the fine
   * settlement the screen shows — come from the same `calc.purchaseTotals` the
   * save used. Nothing about the document is priced a second time.
   */
  forPrint: ({ id }) => {
    const db = get()
    const bill = purchase.read({ id })
    if (!bill) return null
    const rows = bill.items || []
    addPrintNames(db, rows)
    const ins = rows.filter((l) => (l.direction || 'IN') !== 'OUT')
    const t = calc.purchaseTotals(bill, rows).totals
    return {
      company: company.read(),
      bill,
      party: bill.party_id ? db.prepare(`SELECT * FROM party WHERE id=?`).get(bill.party_id) : null,
      pending_balance: bill.party_id ? party.balance({ id: bill.party_id }).balance : 0,
      amount_in_words: calc.amountInWords(bill.bill_amount),
      derived: {
        // Per-piece hallmark charges are charged per piece, so the bill's total
        // for them is a sum over the lines rather than a stored figure.
        hallmark_total: calc.r2(ins.reduce((s, l) => s + num(l.hallmark_amount), 0)),
        in_gross_wt: t.in_gross_wt, in_net_wt: t.in_net_wt, in_fine_wt: t.in_fine_wt,
        out_gross_wt: t.out_gross_wt, out_net_wt: t.out_net_wt, out_fine_wt: t.out_fine_wt,
        balance_fine_wt: t.balance_fine_wt,
        fine_due_wt: t.fine_due_wt,
        is_exchange: t.is_exchange,
      },
    }
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      // Same as a sale: a return against this purchase would otherwise surface
      // as a bare "FOREIGN KEY constraint failed".
      const ret = db.prepare(
        `SELECT return_no FROM purchase_return WHERE against_purchase_id = ? ORDER BY id LIMIT 1`
      ).get(id)
      if (ret) {
        throw new Error(
          `Purchase return ${ret.return_no} was made against this purchase. Delete the return first.`
        )
      }
      const lotsOk = guardLooseLots(db, 'PURCHASE', id)
      clearPostings(db, 'PURCHASE', id)
      lotsOk()
      // Untagged sales booked to this purchase (Loose gold books them to the
      // oldest one automatically) stay sold; they just stop naming it.
      db.prepare(`UPDATE sale_item SET purchase_id = NULL WHERE purchase_id = ?`).run(id)
      db.prepare(`UPDATE sale_return_item SET purchase_id = NULL WHERE purchase_id = ?`).run(id)
      db.prepare(`DELETE FROM purchase WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/* ───────────────────────────── Refining ─────────────────────────────
   OUT = scrap/old metal sent to the refiner (leaves our stock).
   IN  = refined pure metal received back (enters our stock).
   The money side is the refiner's charges, posted against their account. */

const refinery = {
  list: ({ from, to, direction } = {}) => {
    const clauses = []
    if (from) clauses.push(`r.invoice_date >= @from`)
    if (to) clauses.push(`r.invoice_date <= @to`)
    if (direction && direction !== 'ALL') clauses.push(`r.direction = @direction`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT r.*,
           COALESCE((SELECT SUM(i.fine_wt)  FROM refinery_item i WHERE i.refinery_id = r.id), 0) AS total_fine_wt,
           COALESCE((SELECT SUM(i.gross_wt) FROM refinery_item i WHERE i.refinery_id = r.id), 0) AS total_gross_wt
         FROM refinery r ${where}
         ORDER BY r.invoice_date DESC, r.id DESC LIMIT 500`
      )
      .all({ from: from ?? '', to: to ?? '', direction: direction ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM refinery WHERE id = ?`).get(id)
    if (!head) return null
    head.items = db
      .prepare(`SELECT * FROM refinery_item WHERE refinery_id = ? ORDER BY line_no`)
      .all(id)
    return head
  },

  save: (payload) => {
    const db = get()
    const tx = db.transaction(() => {
      const { head } = payload
      const computed = calc.refineryTotals(head, payload.items || [])
      const t = computed.totals
      // Unpaid refining charges are owed to the refiner; with no refiner on the
      // document they would reach the P&L with nobody on the other side.
      if (!head.party_id && Math.abs(num(t.bill_amount) - num(t.paid_amount)) >= 0.005) {
        throw new Error('Select the refiner to put the unpaid charges on their khata, or pay them in full.')
      }

      let id = head.id
      let invoice_no = head.invoice_no
      if (id) {
        clearPostings(db, 'REFINERY', id)
        // Put back the pieces the previous version melted, as remove() does.
        // Left MELTED, every tag still on the document would be refused below as
        // "not in stock", and one taken off it would stay melted for good.
        db.prepare(`UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE sold_doc = ?`)
          .run(`REFINERY:${id}`)
        db.prepare(`DELETE FROM refinery_item WHERE refinery_id = ?`).run(id)
      } else {
        invoice_no = nextDocNo('REFINERY', head.prefix || 'MO')
      }

      const row = {
        manual_no: '', party_id: null, party_name: '', remark: '', state: 'Maharashtra',
        is_credit: 1, direction: 'OUT', metal: 'Gold',
        ...head, invoice_no, prefix: head.prefix || 'MO',
        invoice_date: head.invoice_date || today(), ...t,
      }
      row.is_credit = row.is_credit ? 1 : 0

      if (id) {
        db.prepare(
          `UPDATE refinery SET manual_no=@manual_no, invoice_date=@invoice_date, direction=@direction,
           party_id=@party_id, party_name=@party_name, remark=@remark, state=@state, metal=@metal,
           is_credit=@is_credit, bill_amount=@bill_amount, discount=@discount, sub_tax=@sub_tax,
           gst_amount=@gst_amount, paid_amount=@paid_amount, net_balance=@net_balance WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO refinery (prefix, invoice_no, manual_no, invoice_date, direction, party_id,
             party_name, remark, state, metal, is_credit, bill_amount, discount, sub_tax, gst_amount,
             paid_amount, net_balance)
             VALUES (@prefix,@invoice_no,@manual_no,@invoice_date,@direction,@party_id,@party_name,
             @remark,@state,@metal,@is_credit,@bill_amount,@discount,@sub_tax,@gst_amount,@paid_amount,
             @net_balance)`
          )
          .run(row).lastInsertRowid
      }

      const insItem = db.prepare(
        `INSERT INTO refinery_item (refinery_id, line_no, tag, item_id, item_name, qty, gross_wt,
         black_beads, stone_wt, net_wt, purity, fine_wt, rate_per_gm, amount, gross_wastage)
         VALUES (@refinery_id,@line_no,@tag,@item_id,@item_name,@qty,@gross_wt,@black_beads,
         @stone_wt,@net_wt,@purity,@fine_wt,@rate_per_gm,@amount,@gross_wastage)`
      )
      const dir = row.direction === 'IN' ? 'IN' : 'OUT'
      computed.items.forEach((l, i) => {
        insItem.run({
          tag: '', item_id: null, qty: 0, gross_wt: 0, black_beads: 0, stone_wt: 0,
          purity: 0, rate_per_gm: 0, gross_wastage: 0,
          ...l, refinery_id: id, line_no: i + 1,
        })
        // Sending a tagged piece for melting takes it out of the tagged pool;
        // loose scrap sent out comes from the loose pool.
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, is_tagged, entry_date) VALUES (?,?,?,?,'REFINERY',?,?,?,?,?)`
        ).run(row.metal, num(l.gross_wt), num(l.net_wt), num(l.fine_wt), id, invoice_no, dir,
              dir === 'OUT' && l.tag ? 1 : 0, row.invoice_date)

        // A tag sent for melting leaves the tagged-stock pool for good — but only
        // if it is actually in stock. Melting something already sold would create
        // metal out of nothing.
        if (dir === 'OUT' && l.tag) {
          // A piece reserved for a customer, out on a memo or at the hallmarking
          // centre is held, the same as for a sale: it cannot be melted until
          // that hold is released.
          const cur0 = db.prepare(`SELECT * FROM tag_stock WHERE tag = ?`).get(l.tag)
          const avail = cur0?.status === 'IN_STOCK' ? erp.availability.availability(db, cur0) : null
          if (avail && !avail.saleable) {
            const kinds = (avail.holds || []).map((h) => h.kind.toLowerCase()).join(', ')
            throw new Error(
              `Tag ${l.tag} is on hold (${kinds}) — release the hold before sending it for refining.`
            )
          }
          const res = db.prepare(
            `UPDATE tag_stock SET status='MELTED', sold_doc=? WHERE tag=? AND status='IN_STOCK'`
          ).run(`REFINERY:${id}`, l.tag)
          if (res.changes === 0) {
            const cur = db.prepare(`SELECT status FROM tag_stock WHERE tag = ?`).get(l.tag)
            if (cur) {
              throw new Error(
                `Tag ${l.tag} is not in stock (${cur.status.toLowerCase().replace('_', ' ')}) — it cannot be sent for refining.`
              )
            }
          }
        }
      })

      if (row.party_id) {
        const fine = calc.r3(computed.items.reduce((s, l) => s + num(l.fine_wt), 0))
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'REFINERY',?,?,?,?,?)`
        ).run(row.invoice_date, row.party_id, row.metal, id, invoice_no,
              dir === 'OUT' ? 'Sent for refining' : 'Received from refining',
              dir === 'IN' ? fine : 0, dir === 'OUT' ? fine : 0)

        if (t.bill_amount !== 0) {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'REFINERY',
            doc_id: id, doc_no: invoice_no, manual_no: row.manual_no,
            particulars: 'Refining Charges', credit: t.bill_amount,
          })
        }
        if (t.paid_amount > 0) {
          postLedger(db, {
            entry_date: row.invoice_date, party_id: row.party_id, doc_type: 'REFINERY',
            doc_id: id, doc_no: invoice_no, particulars: 'Cash Account', debit: t.paid_amount,
          })
        }
      }
      if (t.paid_amount > 0) {
        postLedger(db, {
          entry_date: row.invoice_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'REFINERY', doc_id: id, doc_no: invoice_no,
          particulars: row.party_name || 'Refining', credit: t.paid_amount,
        })
      }

      return { id, invoice_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      clearPostings(db, 'REFINERY', id)
      db.prepare(`UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE sold_doc = ?`)
        .run(`REFINERY:${id}`)
      db.prepare(`DELETE FROM refinery WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/**
 * Old gold handed in when an order is booked: onto the customer's gold khata
 * and into URD stock, from the order's stored lines. Posted by the order, taken
 * off again when the order becomes a bill (the bill books the same gold), and
 * posted afresh if that bill is cancelled and the order is open again.
 */
function postOrderUrd(db, orderId) {
  const o = db.prepare(`SELECT * FROM order_booking WHERE id = ?`).get(orderId)
  // Once billed the gold is on the bill; re-saving the delivered order must not
  // put a second copy in the safe.
  if (!o || o.sale_id) return
  const urds = db.prepare(`SELECT * FROM order_urd WHERE order_id = ?`).all(orderId)
  const urdFine = calc.r3(urds.reduce((s, u) => s + num(u.final_wt), 0))
  if (o.party_id && urdFine > 0) {
    db.prepare(
      `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
       particulars, fine_in, fine_out) VALUES (?,?,'Gold','ORDER',?,?,?,?,0)`
    ).run(o.order_date, o.party_id, orderId, o.order_no, 'Old gold at booking', urdFine)
    db.prepare(
      `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id,
       doc_no, direction, is_urd, entry_date)
       VALUES ('Gold',?,?,?,'ORDER',?,?,'IN',1,?)`
    ).run(
      calc.r3(urds.reduce((s, u) => s + num(u.gross_wt), 0)),
      calc.r3(urds.reduce((s, u) => s + num(u.net_wt), 0)),
      urdFine, orderId, o.order_no, o.order_date
    )
  }
}

/* ───────────────────────────── Karagir orders ───────────────────────────── */

const order = {
  list: ({ from, to, status, search } = {}) => {
    const clauses = []
    if (from) clauses.push(`order_date >= @from`)
    if (to) clauses.push(`order_date <= @to`)
    if (status && status !== 'ALL') clauses.push(`status = @status`)
    if (search) clauses.push(`(order_no LIKE '%'||@search||'%' OR party_name LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT o.*, k.name AS karagir_name FROM order_booking o
         LEFT JOIN party k ON k.id = o.karagir_id
         ${where} ORDER BY o.order_date DESC, o.id DESC LIMIT 500`
      )
      .all({ from: from ?? '', to: to ?? '', status: status ?? '', search: search ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM order_booking WHERE id = ?`).get(id)
    if (!head) return null
    head.items = db
      .prepare(`SELECT * FROM order_item WHERE order_id = ? ORDER BY line_no`)
      .all(id)
    head.urds = db
      .prepare(`SELECT * FROM order_urd WHERE order_id = ? ORDER BY line_no`)
      .all(id)
    return head
  },

  save: (payload) => {
    const db = get()
    const tx = db.transaction(() => {
      const { head } = payload
      if (head.id) {
        const cur = db.prepare('SELECT status, sale_id FROM order_booking WHERE id = ?').get(head.id)
        if (cur?.sale_id) throw new Error('This order has been invoiced and cannot be changed.')
        if (cur?.status === 'DELIVERED') throw new Error('This order is already delivered and cannot be changed.')
      }
      if (!head.party_id) throw new Error('An order needs a customer.')
      const computed = calc.orderTotals(head, payload.items || [], payload.urds || [])
      const t = computed.totals

      let id = head.id
      let order_no = head.order_no
      if (id) {
        clearPostings(db, 'ORDER', id)
        db.prepare(`DELETE FROM order_item WHERE order_id = ?`).run(id)
        db.prepare(`DELETE FROM order_urd WHERE order_id = ?`).run(id)
      } else {
        order_no = nextDocNo('ORDER', head.prefix || 'NO')
      }

      const row = {
        delivery_date: '', karagir_date: '', party_id: null, party_name: '',
        karagir_id: null, remark: '', status: 'BOOKED',
        ...head, order_no, prefix: head.prefix || 'NO',
        order_date: head.order_date || today(),
        total_amount: t.total_amount,
        advance_amount: t.advance_amount,
        balance_amount: t.balance_amount,
      }

      if (id) {
        db.prepare(
          `UPDATE order_booking SET order_date=@order_date, delivery_date=@delivery_date,
           karagir_date=@karagir_date, party_id=@party_id, party_name=@party_name,
           karagir_id=@karagir_id, remark=@remark, status=@status, total_amount=@total_amount,
           advance_amount=@advance_amount, balance_amount=@balance_amount WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO order_booking (prefix, order_no, order_date, delivery_date, karagir_date,
             party_id, party_name, karagir_id, remark, status, total_amount, advance_amount,
             balance_amount)
             VALUES (@prefix,@order_no,@order_date,@delivery_date,@karagir_date,@party_id,
             @party_name,@karagir_id,@remark,@status,@total_amount,@advance_amount,@balance_amount)`
          )
          .run(row).lastInsertRowid
      }

      // Old gold handed in at booking. Store the lines, then post the metal to
      // the customer's gold khata and into loose (URD) stock — the same legs a
      // sale URD would post, so on conversion nothing double-counts.
      const insUrd = db.prepare(
        `INSERT INTO order_urd (order_id, line_no, item_name, gross_wt, less_wt, net_wt,
         purity, final_wt, rate, amount)
         VALUES (@order_id,@line_no,@item_name,@gross_wt,@less_wt,@net_wt,@purity,
         @final_wt,@rate,@amount)`
      )
      ;(computed.urds || []).forEach((u, i) => {
        insUrd.run({
          item_name: 'Old Gold', less_wt: 0, ...u,
          order_id: id, line_no: i + 1,
        })
      })
      postOrderUrd(db, id)

      const insItem = db.prepare(
        `INSERT INTO order_item (order_id, line_no, tag, item_id, item_name, qty, gross_wt,
         black_beads, stone_wt, net_wt, purity, fine_wt, mkg_per_gm, mkg_amount,
         hallmark_charges, rate_per_gm, amount, picture)
         VALUES (@order_id,@line_no,@tag,@item_id,@item_name,@qty,@gross_wt,@black_beads,
         @stone_wt,@net_wt,@purity,@fine_wt,@mkg_per_gm,@mkg_amount,@hallmark_charges,
         @rate_per_gm,@amount,@picture)`
      )
      computed.items.forEach((l, i) => {
        insItem.run({
          tag: '', item_id: null, qty: 0, gross_wt: 0, black_beads: 0, stone_wt: 0,
          purity: 0, mkg_per_gm: 0, hallmark_charges: 0, rate_per_gm: 0, picture: '',
          ...l, amount: l.total_amount, order_id: id, line_no: i + 1,
        })
      })

      // Only the advance touches the money ledger — the order itself is not a sale
      // until it is delivered and converted to an invoice.
      if (row.party_id && t.advance_amount > 0) {
        postLedger(db, {
          entry_date: row.order_date, party_id: row.party_id, doc_type: 'ORDER', doc_id: id,
          doc_no: order_no, particulars: 'Order Advance', credit: t.advance_amount,
        })
        postLedger(db, {
          entry_date: row.order_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'ORDER', doc_id: id, doc_no: order_no,
          particulars: `Advance — ${row.party_name}`, debit: t.advance_amount,
        })
      }

      return { id, order_no }
    })
    return tx()
  },

  setStatus: ({ id, status }) => {
    const cur = get().prepare('SELECT status, sale_id FROM order_booking WHERE id = ?').get(id)
    if (cur?.sale_id) throw new Error('This order has been invoiced and cannot be changed.')
    if (cur?.status === 'DELIVERED') throw new Error('This order is already delivered and cannot be changed.')
    get().prepare(`UPDATE order_booking SET status = ? WHERE id = ?`).run(status, id)
    return true
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      // Once it is invoiced the order still carries the advance receipt — the
      // bill counts on it and never posted a copy. Deleting the order here would
      // take that money off the books and leave the customer owing the advance
      // all over again. Cancel the bill first.
      const o = db.prepare(`SELECT status, sale_id FROM order_booking WHERE id = ?`).get(id)
      if (o && (o.sale_id || o.status === 'DELIVERED')) {
        throw new Error('This order has already been invoiced — delete the bill first.')
      }
      clearPostings(db, 'ORDER', id)
      db.prepare(`DELETE FROM order_booking WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },

  /** Turn a received order into a sales bill, carrying the advance across. */
  toInvoice: ({ id, bill_date }) => {
    const db = get()
    return db.transaction(() => {
      const o = order.read({ id })
      if (!o) throw new Error('Order not found')
      if (o.status === 'DELIVERED' || o.sale_id) throw new Error('This order has already been invoiced')

      const res = sale.save({
        head: {
          prefix: 'Service', bill_date: bill_date || today(),
          party_id: o.party_id, party_name: o.party_name,
          is_credit: 1, gst_pct: 3, amount_received: o.advance_amount,
          // The advance is already on the books, dated the day it was taken. The
          // bill shows it as received so the customer's balance comes out right,
          // but it must not be booked into the till a second time. Once saved,
          // the bill reads this figure off the order (see sale.save).
          advance_posted: num(o.advance_amount),
          manual_no: `Order ${o.order_no}`,
        },
        items: o.items.map((l) => ({
          tag: l.tag, item_id: l.item_id, item_name: l.item_name, qty: l.qty,
          gross_wt: l.gross_wt, purity: l.purity, stone_wt: l.stone_wt, net_wt: l.net_wt,
          rate_per_gm: l.rate_per_gm, mkg_per_gm: l.mkg_per_gm, mkg_amount: l.mkg_amount,
          hallmark_charges: l.hallmark_charges,
        })),
        // Old gold taken at booking carries onto the bill as its URD lines, so the
        // customer's final balance already reflects the metal they handed in.
        urds: (o.urds || []).map((u) => ({
          item_name: u.item_name, gross_wt: u.gross_wt, net_wt: u.net_wt,
          purity: u.purity, rate: u.rate,
        })),
      })

      // Old gold taken at booking has been carried onto the bill as URD lines, and
      // the bill has just booked it into stock and onto the customer's gold khata.
      // The order's copies of those legs have to go, or the metal counts twice.
      db.prepare(`DELETE FROM metal_entry WHERE doc_type = 'ORDER' AND doc_id = ?`).run(id)
      db.prepare(`DELETE FROM loose_stock WHERE doc_type = 'ORDER' AND doc_id = ?`).run(id)
      // The order's MONEY postings STAY. They carry the advance on the date the
      // customer paid it; deleting them and letting the invoice re-post the same
      // money would move a receipt from (say) July into September, quietly
      // changing a cash book and a day book that were already closed and printed.
      // The invoice does not credit it again — see `advance_posted` above — so the
      // customer is credited exactly once, on the right day.
      db.prepare(`UPDATE order_booking SET status='DELIVERED', sale_id=? WHERE id = ?`)
        .run(res.id, id)
      return res
    })()
  },
}

/* ───────────────────────────── Receipts / payments ───────────────────────────── */

const voucher = {
  forPrint: ({ id }) => {
    const receipt = get().prepare(`
      SELECT v.*, a.name AS account_name FROM voucher v LEFT JOIN account a ON a.id = v.account_id
      WHERE v.id = ? AND v.kind = 'RECEIPT'
    `).get(id)
    return receipt ? { company: company.read(), receipt } : null
  },

  list: ({ kind, from, to } = {}) => {
    const clauses = []
    if (kind) clauses.push(`kind = @kind`)
    if (from) clauses.push(`voucher_date >= @from`)
    if (to) clauses.push(`voucher_date <= @to`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(`SELECT * FROM voucher ${where} ORDER BY voucher_date DESC, id DESC LIMIT 500`)
      .all({ kind: kind ?? '', from: from ?? '', to: to ?? '' })
  },

  save: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      // A saved voucher keeps its kind (the UPDATE below never changes it), so its
      // postings are cleared under the kind it was saved as — clearing under the
      // kind the caller sent left the old legs on the books beside the new ones.
      const stored = p.id ? db.prepare(`SELECT kind FROM voucher WHERE id = ?`).get(p.id) : null
      const kind = stored?.kind || p.kind || 'RECEIPT'
      const prefix = p.prefix || (kind === 'RECEIPT' ? 'VR' : 'VP')
      let id = p.id
      let voucher_no = p.voucher_no
      // One side is always cash or bank; the other has to be somebody or some
      // head, or the money moves with nothing against it.
      if (!p.party_id && !p.account_id) throw new Error('Select a party or an account head')
      if (!(num(p.amount) > 0)) throw new Error('Enter an amount greater than zero')

      if (id) clearPostings(db, kind, id)
      else voucher_no = nextDocNo(kind, prefix)

      const row = {
        manual_no: '', narration: '', payment_type: 'Cash', bank_name: '', ref_no: '',
        // A voucher against an expense head has no party at all, so these must
        // default rather than being assumed present.
        ref_date: '', account_id: null, party_id: null, party_name: '', ...p,
        kind, prefix, voucher_no, voucher_date: p.voucher_date || today(),
        amount: num(p.amount),
      }

      if (id) {
        db.prepare(
          `UPDATE voucher SET manual_no=@manual_no, voucher_date=@voucher_date, party_id=@party_id,
           party_name=@party_name, account_id=@account_id, amount=@amount, narration=@narration,
           payment_type=@payment_type, bank_name=@bank_name, ref_no=@ref_no, ref_date=@ref_date
           WHERE id=@id`
        ).run(row)
      } else {
        id = db
          .prepare(
            `INSERT INTO voucher (kind, prefix, voucher_no, manual_no, voucher_date, party_id,
             party_name, account_id, amount, narration, payment_type, bank_name, ref_no, ref_date)
             VALUES (@kind,@prefix,@voucher_no,@manual_no,@voucher_date,@party_id,@party_name,
             @account_id,@amount,@narration,@payment_type,@bank_name,@ref_no,@ref_date)`
          )
          .run(row).lastInsertRowid
      }

      const isReceipt = kind === 'RECEIPT'
      const cashId =
        moneyAccountFor(db, row.payment_type)

      // Every voucher has two sides. One is always cash or bank; the other is
      // either a party OR a head from the chart of accounts — which is how shop
      // expenses are recorded: a payment against an Expense account. That is the
      // only route by which an expense can reach the cash book and the P&L.
      if (!row.party_id && row.account_id) {
        postLedger(db, {
          entry_date: row.voucher_date, account_id: row.account_id, doc_type: kind,
          doc_id: id, doc_no: voucher_no, manual_no: row.manual_no,
          particulars: row.narration || (isReceipt ? 'Receipt' : 'Payment'),
          debit: isReceipt ? 0 : row.amount,
          credit: isReceipt ? row.amount : 0,
        })
      }

      if (row.party_id) {
        postLedger(db, {
          entry_date: row.voucher_date, party_id: row.party_id, doc_type: kind, doc_id: id,
          doc_no: voucher_no, manual_no: row.manual_no,
          particulars: isReceipt ? 'Cash Account' : 'Cash Account',
          credit: isReceipt ? row.amount : 0,
          debit: isReceipt ? 0 : row.amount,
        })
      }
      postLedger(db, {
        entry_date: row.voucher_date, account_id: cashId, doc_type: kind, doc_id: id,
        doc_no: voucher_no, particulars: row.party_name || row.narration || kind,
        debit: isReceipt ? row.amount : 0,
        credit: isReceipt ? 0 : row.amount,
      })

      return { id, voucher_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const v = db.prepare(`SELECT kind FROM voucher WHERE id = ?`).get(id)
      if (v) clearPostings(db, v.kind, id)
      db.prepare(`DELETE FROM voucher WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/* ───────────────────────────── Gold loans ─────────────────────────────
   Customer jewellery is collateral in custody, not inventory. The loan asset,
   cash movement and interest income are posted through ordinary vouchers so
   Day Book, Cash Book and financial statements stay reconciled. */

const isoDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
const dayDiff = (from, to) => Math.max(0, Math.round(
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000
))

function loanQuote(row, asOf = today()) {
  if (!isoDay(asOf)) throw new Error('Enter a valid calculation date')
  if (asOf < row.last_interest_date) throw new Error('Calculation date is before the last repayment')
  const days = row.status === 'CLOSED' ? 0 : dayDiff(row.last_interest_date, asOf)
  const accrued = calc.r2(num(row.principal_outstanding) * num(row.annual_rate) * days / 36500)
  const interestDue = calc.r2(num(row.interest_balance) + accrued)
  return {
    as_of: asOf, days, accrued_interest: accrued, interest_due: interestDue,
    principal_due: calc.r2(row.principal_outstanding),
    total_due: calc.r2(num(row.principal_outstanding) + interestDue),
  }
}

const goldLoans = {
  list: ({ search = '', status = 'ALL', as_of = today() } = {}) => {
    const db = get()
    const q = String(search || '').trim()
    let rows = db.prepare(`SELECT gl.*,
      (SELECT COUNT(*) FROM gold_loan_payment gp WHERE gp.loan_id=gl.id) payment_count,
      (SELECT COALESCE(SUM(amount),0) FROM gold_loan_payment gp WHERE gp.loan_id=gl.id) paid_amount
      FROM gold_loan gl
      WHERE (@q='' OR gl.loan_no LIKE '%'||@q||'%' OR gl.party_name LIKE '%'||@q||'%'
        OR gl.mobile LIKE '%'||@q||'%' OR gl.packet_no LIKE '%'||@q||'%')
      ORDER BY CASE gl.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, gl.maturity_date, gl.id DESC`).all({ q })
      .map((r) => ({ ...r, ...loanQuote(r, r.status === 'CLOSED' ? r.last_interest_date : as_of),
        display_status: r.status === 'CLOSED' ? 'CLOSED' : r.maturity_date < as_of ? 'OVERDUE' : 'ACTIVE' }))
    if (status && status !== 'ALL') rows = rows.filter((r) => r.display_status === status)
    return rows
  },

  read: ({ id, as_of = today() }) => {
    const db = get()
    const loan = db.prepare(`SELECT * FROM gold_loan WHERE id=?`).get(id)
    if (!loan) throw new Error('Gold loan not found')
    const quote = loanQuote(loan, loan.status === 'CLOSED' ? loan.last_interest_date : as_of)
    const payments = db.prepare(`SELECT * FROM gold_loan_payment WHERE loan_id=? ORDER BY payment_date DESC,id DESC`).all(id)
    return { ...loan, ...quote, display_status: loan.status === 'CLOSED' ? 'CLOSED' : loan.maturity_date < as_of ? 'OVERDUE' : 'ACTIVE', payments }
  },

  create: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const party = db.prepare(`SELECT * FROM party WHERE id=? AND party_type='CUSTOMER'`).get(p.party_id)
      if (!party) throw new Error('Select a customer from the customer master')
      const loanDate = p.loan_date || today()
      if (!isoDay(loanDate) || !isoDay(p.maturity_date) || p.maturity_date <= loanDate)
        throw new Error('Maturity date must be after the loan date')
      doclock.assertOpen(loanDate)
      const gross = num(p.gross_wt), stone = num(p.stone_wt), net = num(p.net_wt)
      const purity = num(p.purity), rate = num(p.market_rate), principal = calc.r2(p.principal)
      if (!(gross > 0) || stone < 0 || !(net > 0) || net > gross) throw new Error('Check the pledged gross, stone and net weights')
      if (!(purity > 0 && purity <= 100)) throw new Error('Purity must be between 0 and 100')
      if (!(rate > 0) || !(principal > 0)) throw new Error('Rate and loan amount must be greater than zero')
      if (!String(p.packet_no || '').trim()) throw new Error('Custody packet number is required')
      if (db.prepare(`SELECT 1 FROM gold_loan WHERE packet_no=? AND status='ACTIVE'`).get(String(p.packet_no).trim()))
        throw new Error('This custody packet number is already attached to an active loan')
      if (!String(p.article_description || '').trim()) throw new Error('Describe the pledged articles')
      if (!String(p.kyc_type || '').trim() || !String(p.kyc_ref || '').trim()) throw new Error('Record the customer KYC type and reference')
      if (!(num(p.annual_rate) >= 0 && num(p.annual_rate) <= 100)) throw new Error('Interest rate must be between 0% and 100%')
      const assessed = calc.r2(net * purity / 100 * rate)
      if (principal > assessed) throw new Error('Loan amount cannot exceed the assessed gold value')
      const prefix = p.prefix || 'GL'
      const loanNo = nextDocNo('GOLD_LOAN', prefix)
      const row = {
        prefix, loan_no: loanNo, loan_date: loanDate, party_id: party.id, party_name: party.name,
        mobile: p.mobile || party.mobile || party.whatsapp || '', address: p.address || party.address || '',
        kyc_type: String(p.kyc_type).trim(), kyc_ref: String(p.kyc_ref).trim(),
        packet_no: String(p.packet_no).trim(), locker_location: String(p.locker_location || '').trim(),
        article_description: String(p.article_description).trim(), appraiser: String(p.appraiser || '').trim(),
        gross_wt: gross, stone_wt: stone, net_wt: net, purity, market_rate: rate,
        assessed_value: assessed, ltv_pct: calc.r2(principal * 100 / assessed), principal,
        principal_outstanding: principal, interest_balance: 0, annual_rate: num(p.annual_rate),
        term_months: Math.max(1, Math.trunc(num(p.term_months) || 12)), maturity_date: p.maturity_date,
        last_interest_date: loanDate, payment_type: p.payment_type || 'Cash', bank_name: p.bank_name || '',
        ref_no: p.ref_no || '', notes: p.notes || '', created_by: p.actor || '',
      }
      const id = db.prepare(`INSERT INTO gold_loan
        (prefix,loan_no,loan_date,party_id,party_name,mobile,address,kyc_type,kyc_ref,packet_no,
         locker_location,article_description,appraiser,gross_wt,stone_wt,net_wt,purity,market_rate,
         assessed_value,ltv_pct,principal,principal_outstanding,interest_balance,annual_rate,term_months,
         maturity_date,last_interest_date,payment_type,bank_name,ref_no,notes,created_by)
        VALUES (@prefix,@loan_no,@loan_date,@party_id,@party_name,@mobile,@address,@kyc_type,@kyc_ref,@packet_no,
         @locker_location,@article_description,@appraiser,@gross_wt,@stone_wt,@net_wt,@purity,@market_rate,
         @assessed_value,@ltv_pct,@principal,@principal_outstanding,@interest_balance,@annual_rate,@term_months,
         @maturity_date,@last_interest_date,@payment_type,@bank_name,@ref_no,@notes,@created_by)`).run(row).lastInsertRowid
      const asset = accountIdByName(db, 'Gold Loans Receivable')
      const paid = voucher.save({ kind: 'PAYMENT', voucher_date: loanDate, account_id: asset, amount: principal,
        payment_type: row.payment_type, bank_name: row.bank_name, ref_no: row.ref_no,
        narration: `${loanNo} disbursed to ${party.name}` })
      db.prepare(`UPDATE gold_loan SET disbursement_voucher_id=? WHERE id=?`).run(paid.id, id)
      erp.audit.record(db, { actor: p.actor, operation: 'CREATE', entity: 'GOLD_LOAN', entity_id: id,
        business_date: loanDate, after: { loan_no: loanNo, party_id: party.id, packet_no: row.packet_no, principal, assessed_value: assessed } })
      return { id, loan_no: loanNo }
    })
    return tx()
  },

  quote: ({ id, as_of = today() }) => {
    const row = get().prepare(`SELECT * FROM gold_loan WHERE id=?`).get(id)
    if (!row) throw new Error('Gold loan not found')
    return loanQuote(row, as_of)
  },

  receive: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const loan = db.prepare(`SELECT * FROM gold_loan WHERE id=?`).get(p.id)
      if (!loan) throw new Error('Gold loan not found')
      if (loan.status !== 'ACTIVE') throw new Error('This loan is already closed')
      const paymentDate = p.payment_date || today()
      if (!isoDay(paymentDate) || paymentDate < loan.last_interest_date) throw new Error('Repayment date cannot be before the last repayment')
      doclock.assertOpen(paymentDate)
      const quote = loanQuote(loan, paymentDate)
      const amount = calc.r2(p.amount)
      if (!(amount > 0)) throw new Error('Enter a repayment amount greater than zero')
      if (amount > quote.total_due + 0.01) throw new Error(`Amount exceeds total due of ₹${quote.total_due.toFixed(2)}`)
      const interest = Math.min(amount, quote.interest_due)
      const principal = Math.min(calc.r2(amount - interest), quote.principal_due)
      const interestAfter = calc.r2(quote.interest_due - interest)
      const principalAfter = calc.r2(quote.principal_due - principal)
      const paymentNo = nextDocNo('GOLD_LOAN_RECEIPT', p.prefix || 'GLR')
      const mode = p.payment_type || 'Cash'
      let principalVoucher = null, interestVoucher = null
      if (principal > 0) principalVoucher = voucher.save({ kind: 'RECEIPT', voucher_date: paymentDate,
        account_id: accountIdByName(db, 'Gold Loans Receivable'), amount: principal, payment_type: mode,
        bank_name: p.bank_name || '', ref_no: p.ref_no || '', narration: `${paymentNo} · ${loan.loan_no} principal` })
      if (interest > 0) interestVoucher = voucher.save({ kind: 'RECEIPT', voucher_date: paymentDate,
        account_id: accountIdByName(db, 'Gold Loan Interest'), amount: interest, payment_type: mode,
        bank_name: p.bank_name || '', ref_no: p.ref_no || '', narration: `${paymentNo} · ${loan.loan_no} interest` })
      const result = db.prepare(`INSERT INTO gold_loan_payment
        (loan_id,prefix,payment_no,payment_date,amount,interest_amount,principal_amount,principal_after,
         interest_after,days_charged,payment_type,bank_name,ref_no,principal_voucher_id,interest_voucher_id,notes,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(loan.id, p.prefix || 'GLR', paymentNo, paymentDate,
          amount, interest, principal, principalAfter, interestAfter, quote.days, mode, p.bank_name || '',
          p.ref_no || '', principalVoucher?.id || null, interestVoucher?.id || null, p.notes || '', p.actor || '')
      db.prepare(`UPDATE gold_loan SET principal_outstanding=?,interest_balance=?,last_interest_date=?,updated_at=datetime('now','localtime') WHERE id=?`)
        .run(principalAfter, interestAfter, paymentDate, loan.id)
      erp.audit.record(db, { actor: p.actor, operation: 'REPAY', entity: 'GOLD_LOAN', entity_id: loan.id,
        business_date: paymentDate, after: { payment_no: paymentNo, amount, interest, principal, principal_after: principalAfter, interest_after: interestAfter } })
      return { id: result.lastInsertRowid, payment_no: paymentNo, amount, interest_amount: interest,
        principal_amount: principal, principal_after: principalAfter, interest_after: interestAfter }
    })
    return tx()
  },

  close: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const loan = db.prepare(`SELECT * FROM gold_loan WHERE id=?`).get(p.id)
      if (!loan) throw new Error('Gold loan not found')
      if (loan.status !== 'ACTIVE') throw new Error('This loan is already closed')
      const closeDate = p.closed_date || today()
      doclock.assertOpen(closeDate)
      const quote = loanQuote(loan, closeDate)
      if (quote.total_due > 0.01) throw new Error(`₹${quote.total_due.toFixed(2)} is still due; receive it before releasing the gold`)
      if (!String(p.released_to || '').trim()) throw new Error('Record who received the pledged gold')
      db.prepare(`UPDATE gold_loan SET status='CLOSED',closed_date=?,released_to=?,release_note=?,updated_at=datetime('now','localtime') WHERE id=?`)
        .run(closeDate, String(p.released_to).trim(), p.release_note || '', loan.id)
      erp.audit.record(db, { actor: p.actor, operation: 'RELEASE', entity: 'GOLD_LOAN', entity_id: loan.id,
        business_date: closeDate, after: { loan_no: loan.loan_no, released_to: String(p.released_to).trim(), packet_no: loan.packet_no } })
      return true
    })
    return tx()
  },
}

const staff = require('./staff.cjs')({ voucher, accountIdByName })

/* ─────────────────────── Karagir job work (KI / KR) ───────────────────────
   Metal goes to a goldsmith and comes back as finished pieces. The gap between
   the two, less the wastage agreed, is unaccounted metal — this reconciliation is
   the loss-prevention control of the trade, and it is the reason the karagir sits
   on the same metal ledger as every other party.                              */

const karagir = {
  /** Everything issued to and received from one goldsmith, with the shortfall. */
  ledger: ({ karagirId, from, to } = {}) => {
    const db = get()
    const range = { karagirId: karagirId ?? 0, from: from ?? '', to: to ?? '' }
    const where = (col) =>
      `WHERE (@karagirId = 0 OR karagir_id = @karagirId)
       AND (@from = '' OR ${col} >= @from) AND (@to = '' OR ${col} <= @to)`

    const issues = db
      .prepare(`SELECT * FROM karagir_issue ${where('issue_date')} ORDER BY issue_date, id`)
      .all(range)
    const receipts = db
      .prepare(`SELECT * FROM karagir_receive ${where('receive_date')} ORDER BY receive_date, id`)
      .all(range)

    const issued = calc.r3(issues.reduce((s, r) => s + num(r.fine_wt), 0))
    const received = calc.r3(receipts.reduce((s, r) => s + num(r.fine_wt), 0))
    const wastage = calc.r3(receipts.reduce((s, r) => s + num(r.wastage_wt), 0))
    return {
      issues,
      receipts,
      totals: {
        issued, received, wastage,
        // Positive = metal the goldsmith still holds or cannot account for.
        outstanding: calc.r3(issued - received - wastage),
        labour: calc.r2(receipts.reduce((s, r) => s + num(r.final_amount), 0)),
        paid: calc.r2(receipts.reduce((s, r) => s + num(r.paid_amount), 0)),
        pending: calc.r2(receipts.reduce((s, r) => s + num(r.pending_amount), 0)),
      },
    }
  },

  issue: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      let id = p.id
      let issue_no = p.issue_no
      if (id) clearPostings(db, 'KARAGIR_ISSUE', id)
      else issue_no = nextDocNo('KARAGIR_ISSUE', p.prefix || 'KI')

      const net = p.net_wt != null && p.net_wt !== ''
        ? Math.max(0, num(p.net_wt))
        : calc.r3(Math.max(0, num(p.gross_wt) - num(p.less_wt)))
      const fine_wt = calc.fineWeight(net, p.purity)
      const row = {
        order_id: null, sub_order_no: '', karagir_name: '', item_name: '', description: '',
        qty: 0, gross_wt: 0, less_wt: 0, purity: 0, wastage_pct: 0, remark: '', metal: 'Gold',
        ...p, prefix: p.prefix || 'KI', issue_no,
        issue_date: p.issue_date || today(), net_wt: net, fine_wt,
      }

      if (id) {
        db.prepare(
          `UPDATE karagir_issue SET issue_date=@issue_date, order_id=@order_id,
           sub_order_no=@sub_order_no, karagir_id=@karagir_id, karagir_name=@karagir_name,
           item_name=@item_name, description=@description, qty=@qty, gross_wt=@gross_wt,
           less_wt=@less_wt, net_wt=@net_wt, purity=@purity, fine_wt=@fine_wt, metal=@metal,
           wastage_pct=@wastage_pct, remark=@remark WHERE id=@id`
        ).run(row)
      } else {
        id = db.prepare(
          `INSERT INTO karagir_issue (prefix, issue_no, issue_date, order_id, sub_order_no,
           karagir_id, karagir_name, item_name, description, qty, gross_wt, less_wt, net_wt,
           purity, fine_wt, wastage_pct, remark, metal)
           VALUES (@prefix,@issue_no,@issue_date,@order_id,@sub_order_no,@karagir_id,
           @karagir_name,@item_name,@description,@qty,@gross_wt,@less_wt,@net_wt,@purity,
           @fine_wt,@wastage_pct,@remark,@metal)`
        ).run(row).lastInsertRowid
      }

      if (fine_wt > 0) {
        // The metal has left the shop and is now the goldsmith's to answer for.
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, entry_date) VALUES (?,?,?,?,'KARAGIR_ISSUE',?,?,'OUT',?)`
        ).run(row.metal, num(row.gross_wt), net, fine_wt, id, issue_no, row.issue_date)
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'KARAGIR_ISSUE',?,?,?,0,?)`
        ).run(row.issue_date, row.karagir_id, row.metal, id, issue_no, 'Material issued', fine_wt)
      }
      if (row.order_id) {
        db.prepare(`UPDATE order_booking SET status='ISSUED' WHERE id = ? AND status='BOOKED'`)
          .run(row.order_id)
      }
      return { id, issue_no }
    })
    return tx()
  },

  receive: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      let id = p.id
      let receive_no = p.receive_no
      if (id) clearPostings(db, 'KARAGIR_RECEIVE', id)
      else receive_no = nextDocNo('KARAGIR_RECEIVE', p.prefix || 'KR')

      const net = p.net_wt != null && p.net_wt !== ''
        ? Math.max(0, num(p.net_wt))
        : calc.r3(Math.max(0,
            num(p.gross_wt) - num(p.less_wt) - num(p.stone_wt) - num(p.diamond_wt)))
      const fine_wt = calc.fineWeight(net, p.purity)
      const wastage_pct = Math.max(0, num(p.wastage_pct))
      const wastage_wt = calc.r3(fine_wt * (wastage_pct / 100))

      const labour_amount = p.labour_amount != null && p.labour_amount !== ''
        ? calc.r2(Math.max(0, num(p.labour_amount)))
        : calc.r2(net * Math.max(0, num(p.rate_per_gm)))
      const discount = Math.max(0, num(p.discount))
      const tds_pct = Math.max(0, num(p.tds_pct))
      const taxable = calc.r2(labour_amount - discount)
      const tds_amount = calc.r2(taxable * (tds_pct / 100))
      const final_amount = calc.r2(taxable - tds_amount)
      const paid_amount = Math.max(0, num(p.paid_amount))
      const pending_amount = calc.r2(final_amount - paid_amount)

      const row = {
        order_id: null, sub_order_no: '', karagir_name: '', item_name: '', qty: 0,
        gross_wt: 0, less_wt: 0, stone_wt: 0, diamond_wt: 0, purity: 0,
        rate_per_gm: 0, remark: '', metal: 'Gold',
        ...p, prefix: p.prefix || 'KR', receive_no,
        receive_date: p.receive_date || today(),
        net_wt: net, fine_wt, wastage_pct, wastage_wt,
        labour_amount, discount, tds_pct, tds_amount, final_amount,
        paid_amount, pending_amount,
      }

      if (id) {
        db.prepare(
          `UPDATE karagir_receive SET receive_date=@receive_date, order_id=@order_id,
           sub_order_no=@sub_order_no, karagir_id=@karagir_id, karagir_name=@karagir_name,
           item_name=@item_name, qty=@qty, gross_wt=@gross_wt, less_wt=@less_wt,
           stone_wt=@stone_wt, diamond_wt=@diamond_wt, net_wt=@net_wt, purity=@purity,
           fine_wt=@fine_wt, wastage_pct=@wastage_pct, wastage_wt=@wastage_wt, metal=@metal,
           rate_per_gm=@rate_per_gm, labour_amount=@labour_amount, discount=@discount,
           tds_pct=@tds_pct, tds_amount=@tds_amount, final_amount=@final_amount,
           paid_amount=@paid_amount, pending_amount=@pending_amount, remark=@remark
           WHERE id=@id`
        ).run(row)
      } else {
        id = db.prepare(
          `INSERT INTO karagir_receive (prefix, receive_no, receive_date, order_id,
           sub_order_no, karagir_id, karagir_name, item_name, qty, gross_wt, less_wt,
           stone_wt, diamond_wt, net_wt, purity, fine_wt, wastage_pct, wastage_wt,
           rate_per_gm, labour_amount, discount, tds_pct, tds_amount, final_amount,
           paid_amount, pending_amount, remark, metal)
           VALUES (@prefix,@receive_no,@receive_date,@order_id,@sub_order_no,@karagir_id,
           @karagir_name,@item_name,@qty,@gross_wt,@less_wt,@stone_wt,@diamond_wt,@net_wt,
           @purity,@fine_wt,@wastage_pct,@wastage_wt,@rate_per_gm,@labour_amount,@discount,
           @tds_pct,@tds_amount,@final_amount,@paid_amount,@pending_amount,@remark,@metal)`
        ).run(row).lastInsertRowid
      }

      if (fine_wt > 0) {
        db.prepare(
          `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
           direction, entry_date) VALUES (?,?,?,?,'KARAGIR_RECEIVE',?,?,'IN',?)`
        ).run(row.metal, num(row.gross_wt), net, fine_wt, id, receive_no, row.receive_date)
      }
      // The goldsmith is relieved of what came back AND of the agreed wastage;
      // anything still standing on the ledger is metal they have not accounted for.
      const relieved = calc.r3(fine_wt + wastage_wt)
      if (relieved > 0) {
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'KARAGIR_RECEIVE',?,?,?,?,0)`
        ).run(row.receive_date, row.karagir_id, row.metal, id, receive_no, 'Order received', relieved)
      }
      // Labour is money we owe the goldsmith.
      if (final_amount !== 0) {
        postLedger(db, {
          entry_date: row.receive_date, party_id: row.karagir_id,
          doc_type: 'KARAGIR_RECEIVE', doc_id: id, doc_no: receive_no,
          particulars: 'Making charges', credit: final_amount,
        })
      }
      if (paid_amount > 0) {
        postLedger(db, {
          entry_date: row.receive_date, party_id: row.karagir_id,
          doc_type: 'KARAGIR_RECEIVE', doc_id: id, doc_no: receive_no,
          particulars: 'Cash Account', debit: paid_amount,
        })
        postLedger(db, {
          entry_date: row.receive_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'KARAGIR_RECEIVE', doc_id: id, doc_no: receive_no,
          particulars: row.karagir_name || 'Karagir', credit: paid_amount,
        })
      }
      if (row.order_id) {
        db.prepare(
          `UPDATE order_booking SET status='RECEIVED' WHERE id = ? AND status IN ('BOOKED','ISSUED')`
        ).run(row.order_id)
      }
      return { id, receive_no }
    })
    return tx()
  },

  removeIssue: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      clearPostings(db, 'KARAGIR_ISSUE', id)
      db.prepare(`DELETE FROM karagir_issue WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },

  removeReceive: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      clearPostings(db, 'KARAGIR_RECEIVE', id)
      db.prepare(`DELETE FROM karagir_receive WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/* ─────────────────────────── Returns (SR / PR) ───────────────────────────
   A return is a NEW dated document, never an edit or a deletion of the original
   bill. Once a bill has been printed and reported, unwinding it by deleting it
   rewrites history; a return reverses stock, money and metal on the day the goods
   actually came back, which is what the books should show.                    */

/** Shared line maths — a returned line is valued exactly as it was sold. */
/**
 * One line of a PURCHASE return.
 *
 * A purchase is priced on fine weight plus wastage (see calc.purchaseLine), so a
 * purchase return must be priced the same way or the supplier's account never
 * clears: buying 100 g at 99.5% and returning all of it priced on the raw 100 g
 * would leave the supplier owing us money for goods we simply handed back.
 *
 * A SALE return is different and correctly uses `returnLine` below — a retail
 * sale prices the net weight, so its return does too.
 */
function purchaseReturnLine(l, metal) {
  const gross = calc.r3(Math.max(0, num(l.gross_wt)))
  const stone = calc.r3(Math.max(0, num(l.stone_wt)))
  const net = calc.r3(l.net_wt != null && l.net_wt !== ''
    ? Math.max(0, num(l.net_wt))
    : Math.max(0, gross - stone))
  // Beads go back priced by the gram, exactly as they came in, and carry no fine
  // weight — see purchaseLine.
  if (l.is_loose) {
    return {
      ...l,
      gross_wt: gross, stone_wt: stone, net_wt: net,
      final_wt: 0, fine_plus_wastage: 0, purity: 0,
      total_amount: calc.r2(
        num(l.qty) > 0 && net === 0
          ? num(l.qty) * Math.max(0, num(l.rate_per_gm))
          : net * Math.max(0, num(l.rate_per_gm))),
      mkg_amount: calc.r2(Math.max(0, num(l.mkg_amount))),
    }
  }
  const fine = l.counted_fine != null ? num(l.counted_fine) : calc.fineWeight(net, l.purity)
  const touch = Math.max(0, num(l.purity)) + Math.max(0, num(l.wastage_pct))
  const fine_plus_wastage = calc.r3(net * touch / 100)
  const qtyWise = num(l.qty) > 0 && net === 0
  const rate = Math.max(0, num(l.rate_per_gm))
  return {
    ...l,
    gross_wt: gross,
    stone_wt: stone,
    net_wt: net,
    final_wt: fine,
    fine_plus_wastage,
    // Weight-wise rows carry the same 995 rate basis the purchase was priced on;
    // a quantity-wise row is a flat per-piece rate, so it takes no basis at all.
    total_amount: calc.r2(qtyWise
      ? num(l.qty) * rate
      : net * touch * rate / calc.rateBasis(metal)),
    mkg_amount: calc.r2(Math.max(0, num(l.mkg_amount))),
  }
}

function returnLine(l) {
  const gross = calc.r3(Math.max(0, num(l.gross_wt)))
  const stone = calc.r3(Math.max(0, num(l.stone_wt)))
  const net = calc.r3(l.net_wt != null && l.net_wt !== ''
    ? Math.max(0, num(l.net_wt))
    : calc.netWeight({ ...l, gross_wt: gross, stone_wt: stone }))
  const final_wt = calc.fineWeight(net, l.purity)
  const basis = num(l.qty) > 0 && net === 0 ? num(l.qty) : net
  const mkg_amount = l.mkg_amount != null && l.mkg_amount !== ''
    ? calc.r2(Math.max(0, num(l.mkg_amount)))
    : calc.r2(basis * Math.max(0, num(l.mkg_per_gm)))
  return {
    ...l,
    gross_wt: gross, stone_wt: stone, net_wt: net, final_wt,
    total_amount: calc.r2(basis * Math.max(0, num(l.rate_per_gm))),
    mkg_amount,
  }
}

/**
 * The bill a returned piece goes back to when its return is undone: the bill
 * the return was made against, if that bill sold it, else the latest bill that
 * did. Putting it back as SOLD with no bill left it on nobody — deleting the
 * bill afterwards could not find it to put it back on the shelf.
 */
function soldDocForReturn(db, tagStockId, againstSaleId) {
  const own = againstSaleId && db.prepare(
    `SELECT 1 FROM sale_item WHERE sale_id = ? AND tag_stock_id = ?`).get(againstSaleId, tagStockId)
  const saleId = own ? againstSaleId : db.prepare(
    `SELECT sale_id FROM sale_item WHERE tag_stock_id = ? ORDER BY sale_id DESC LIMIT 1`
  ).get(tagStockId)?.sale_id
  return saleId ? `SALE:${saleId}` : ''
}

/** Refuse to undo a return whose piece has since left the shelf again. */
function assertReturnedPieceOnShelf(db, tagStockId, what) {
  const cur = db.prepare(`SELECT tag, status, sold_doc FROM tag_stock WHERE id = ?`).get(tagStockId)
  if (cur && cur.status !== 'IN_STOCK') {
    const [kind, docId] = String(cur.sold_doc || '').split(':')
    const bill = kind === 'SALE'
      ? db.prepare(`SELECT bill_no FROM sale WHERE id = ?`).get(docId)?.bill_no : null
    throw new Error(
      `Tag ${cur.tag} has ${bill ? `been sold again on bill ${bill}` : `left the shop again (${cur.status.toLowerCase()})`} ` +
      `since this return — the return can no longer be ${what}.`
    )
  }
  const out = erp.sellerGoods.openLine(db, tagStockId)
  if (out) {
    throw new Error(
      `Tag ${cur.tag} is with ${out.party_name} (slip ${erp.sellerGoods.slipNo(out.issue_id)}) ` +
      `since this return — the return can no longer be ${what}.`
    )
  }
}

const saleReturn = {
  list: ({ from, to, search } = {}) => {
    const clauses = []
    if (from) clauses.push(`return_date >= @from`)
    if (to) clauses.push(`return_date <= @to`)
    if (search) clauses.push(`(return_no LIKE '%'||@search||'%' OR party_name LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(`SELECT * FROM sale_return ${where} ORDER BY return_date DESC, id DESC LIMIT 500`)
      .all({ from: from ?? '', to: to ?? '', search: search ?? '' })
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM sale_return WHERE id = ?`).get(id)
    if (!head) return null
    if (num(head.refund_cash) === 0 && num(head.refund_bank) === 0 && num(head.refund_amount) > 0) {
      head.refund_cash = head.refund_mode === 'Bank' ? 0 : calc.r2(head.refund_amount)
      head.refund_bank = head.refund_mode === 'Bank' ? calc.r2(head.refund_amount) : 0
    }
    head.items = db
      .prepare(`SELECT * FROM sale_return_item WHERE return_id = ? ORDER BY line_no`).all(id)
    return head
  },

  /**
   * What a linked return is worth, computed by the same code that saves it, so
   * the screen shows exactly what will be posted. Writes nothing.
   */
  quote: (p) => saleReturn.save({ ...p, quoteOnly: true }),

  save: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const h = p.head || {}
      const existing = h.id && db.prepare('SELECT against_sale_id FROM sale_return WHERE id = ?').get(h.id)
      if (existing && (existing.against_sale_id ?? null) !== (h.against_sale_id || null)) throw new Error('The original bill on a saved return cannot be changed.')
      if (p.quoteOnly && !h.against_sale_id) throw new Error('Pick the original bill to see what this return is worth.')
      let unlinkedActor = null
      if (!h.against_sale_id) unlinkedActor = require('./auth.cjs').session.require('edit_saved')
      if ((p.items || []).some(r => num(r.qty) < 0 || num(r.net_wt) < 0 || num(r.gross_wt) < 0 || num(r.stone_wt) < 0)) {
        throw new Error('Quantities and weights on a return cannot be negative.')
      }
      if (num(h.refund_cash) < 0 || num(h.refund_bank) < 0 || num(h.refund_amount) < 0) {
        throw new Error('Refund amounts cannot be negative.')
      }
      const lines = (p.items || []).map(returnLine)
        .map((l) => {
          // Beads coming back are beads, not metal. Stamping one 'Gold' would
          // credit the customer's fine-weight khata and drop the grams into the
          // loose metal pool, neither of which ever happened.
          const is_loose = isNonMetalLooseItem(db, l.item_id)
          const is_counted_metal = isCountedMetalItem(db, l.item_id)
          return {
            ...l, purchase_id: null, is_loose: is_loose ? 1 : 0,
            is_counted_metal: is_counted_metal ? 1 : 0,
            purity: is_loose ? 0 : l.purity, final_wt: is_loose ? 0 : l.final_wt,
            metal: is_loose ? '' : (l.metal || itemMetal(db, l.item_id)),
          }
        })

      // Return rows have no sale_item id. For linked bills, match a unique item
      // on that bill; identical loose lines are ambiguous and
      // must not be credited until a durable original-line link is available.
      let linkedQuote = null
      if (h.against_sale_id) {
        const soldBill = db.prepare(`SELECT * FROM sale WHERE id = ?`).get(h.against_sale_id)
        if (!soldBill || (soldBill.party_id ?? null) !== (h.party_id ?? null)) {
          throw new Error('The return customer must match the original bill.')
        }
        if (num(h.gst_pct) > num(soldBill.gst_pct) + 0.000001) {
          throw new Error('The return tax cannot be more than the original bill.')
        }
        const soldLines = db.prepare(`SELECT * FROM sale_item WHERE sale_id = ? ORDER BY line_no`).all(h.against_sale_id)
        const used = new Set()
        const previous = db.prepare(`SELECT ri.* FROM sale_return_item ri JOIN sale_return r ON r.id = ri.return_id
          WHERE r.against_sale_id = ? AND r.id != ?`).all(h.against_sale_id, h.id || 0)
        // Which sold line a return row belongs to: the stored line number when the
        // return recorded one (lets two lines of the same item at different prices
        // come back separately), else the old identity match (tag, item, name).
        const byIdentity = (r, s) => r.tag_stock_id ? s.tag_stock_id === r.tag_stock_id : !s.tag_stock_id &&
          (r.item_id != null ? s.item_id === r.item_id : !s.item_id && s.item_name === r.item_name)
        const soldFor = (r) => num(r.sale_line_no) > 0
          ? soldLines.filter(s => s.line_no === num(r.sale_line_no))
          : soldLines.filter(s => byIdentity(r, s))
        if (previous.some(r => soldFor(r).length !== 1)) {
          throw new Error('The original bill lines have changed; check the bill before returning it.')
        }
        // How the bill was priced and settled: the basis every credit is cut from.
        const billMaking = num(soldBill.making_amount)
        // `making_discount` is stored as the effective rupee figure (any
        // percentage already folded in), so it is used as is.
        const makingOff = Math.min(billMaking, num(soldBill.making_discount))
        const makingKeep = billMaking > 0 ? (billMaking - makingOff) / billMaking : 0
        const restBase = num(soldBill.bill_amount) - makingOff
        const restKeep = restBase > 0
          ? Math.max(0, restBase - num(soldBill.bill_discount) - num(soldBill.loyalty_discount)) / restBase : 0
        // Weightwise: per metal, the part of the fine sold that was settled in cash.
        const settled = new Map(db.prepare(`SELECT * FROM sale_metal WHERE sale_id = ?`).all(h.against_sale_id)
          .map(m => [m.metal || 'Gold', m]))

        lines.forEach((l, i) => {
          if (num(l.qty) < 0 || num(l.net_wt) < 0 || num(l.gross_wt) < 0 || (l.tag && !l.tag_stock_id)) {
            throw new Error(`Line ${i + 1}: check the quantity and tag on the original bill.`)
          }
          const candidates = num(l.sale_line_no) > 0
            ? soldLines.filter(s => s.line_no === num(l.sale_line_no) &&
                (!l.tag_stock_id || s.tag_stock_id === l.tag_stock_id))
            : soldLines.filter(s => byIdentity(l, s))
          if (candidates.length !== 1 || used.has(candidates[0]?.id)) {
            throw new Error(`Line ${i + 1}: cannot match this item to one line on the original bill — pick the line from the bill.`)
          }
          const sold = candidates[0]
          used.add(sold.id)
          // Identity comes from the sold line, never from what the screen sent.
          Object.assign(l, { tag: sold.tag || '', tag_stock_id: sold.tag_stock_id || null,
            item_id: sold.item_id, item_name: sold.item_name, sale_line_no: sold.line_no })
          const soldQty = num(sold.qty), soldWeight = num(sold.net_wt)
          const prior = previous.filter(r => { const f = soldFor(r); return f.length === 1 && f[0].id === sold.id })
          // A stored return no longer matching the current line can follow a sale
          // edit, which recreates sale_item rows. Refuse rather than guess.
          if (prior.some(r => num(r.rate_per_gm) > num(sold.rate_per_gm) + 0.000001 ||
              num(r.qty) > soldQty + 0.000001 || num(r.net_wt) > soldWeight + 0.0005)) {
            throw new Error(`Line ${i + 1}: the original bill line has changed; check the bill before returning it.`)
          }
          const sumPrior = (f) => prior.reduce((n, r) => n + num(r[f]), 0)
          const isCounted = num(sold.qty) > 0 && num(sold.net_wt) > 0 && isCountedMetalItem(db, sold.item_id)
          // A tagged piece is indivisible: it comes back whole, at its sold weights.
          let countedFine = null
          if (l.tag_stock_id) {
            if (num(l.net_wt) > 0 && Math.abs(num(l.net_wt) - num(sold.net_wt)) > 0.0005) {
              throw new Error(`Line ${i + 1}: a tagged piece comes back whole — ${num(sold.net_wt)} g, as sold.`)
            }
            Object.assign(l, { qty: num(sold.qty), gross_wt: num(sold.gross_wt), stone_wt: num(sold.stone_wt), net_wt: num(sold.net_wt) })
          } else if (isCounted) {
            // Counted pieces (coins, bars) come back by whole count; weights and
            // fine are allocated cumulatively against the sold line so successive
            // partial returns conserve piece count and fine weight exactly.
            const pieces = num(l.qty)
            if (!(pieces > 0) || Math.abs(pieces - Math.round(pieces)) > 1e-9) {
              throw new Error(`Line ${i + 1}: enter how many pieces are coming back (whole pieces).`)
            }
            const cumPieces = pieces + sumPrior('qty')
            if (cumPieces > soldQty + 0.000001) {
              throw new Error(`Line ${i + 1}: the quantity or weight exceeds what remains from the bill.`)
            }
            const k = cumPieces / soldQty
            const soldFine = calc.fineWeight(sold.net_wt, sold.purity)
            l.gross_wt = calc.r3(Math.max(0, calc.r3(num(sold.gross_wt) * k) - sumPrior('gross_wt')))
            l.stone_wt = calc.r3(Math.max(0, calc.r3(num(sold.stone_wt) * k) - sumPrior('stone_wt')))
            l.net_wt = calc.r3(Math.max(0, calc.r3(num(sold.net_wt) * k) - sumPrior('net_wt')))
            countedFine = calc.r3(Math.max(0, calc.r3(soldFine * k) - sumPrior('final_wt')))
          } else if (num(sold.net_wt) > 0 && num(l.net_wt) > 0) {
            // Part of a loose line: gross and stone follow the sold line's own
            // proportions, so the grams booked back are physically consistent.
            const k = num(l.net_wt) / num(sold.net_wt)
            l.gross_wt = calc.r3(num(sold.gross_wt) * k)
            l.stone_wt = calc.r3(num(sold.stone_wt) * k)
          }
          if (!(num(l.qty) > 0) && !(num(l.net_wt) > 0)) {
            throw new Error(`Line ${i + 1}: enter the quantity or weight coming back.`)
          }
          l.sale_item_id = sold.id
          l.purity = num(sold.purity)
          l.is_loose = isNonMetalLooseItem(db, sold.item_id) ? 1 : 0
          l.is_counted_metal = isCountedMetalItem(db, sold.item_id) ? 1 : 0
          l.metal = l.is_loose ? '' : itemMetal(db, sold.item_id)
          l.final_wt = l.is_loose ? 0 : (countedFine != null ? countedFine : calc.fineWeight(l.net_wt, l.purity))
          l.purchase_id = sold.purchase_id
          if (l.tag_stock_id) {
            const tag = db.prepare(`SELECT status, sold_doc FROM tag_stock WHERE id = ?`).get(l.tag_stock_id)
            const ownEdit = h.id && db.prepare(`SELECT 1 FROM sale_return_item ri JOIN sale_return r ON r.id = ri.return_id
              WHERE ri.return_id = ? AND ri.tag_stock_id = ? AND r.against_sale_id = ?`).get(h.id, l.tag_stock_id, h.against_sale_id)
            if (!tag || (!ownEdit && (tag.status !== 'SOLD' || tag.sold_doc !== `SALE:${h.against_sale_id}`))) {
              throw new Error(`Line ${i + 1}: this tag was not sold on this bill.`)
            }
          }
          const qty = Math.max(0, num(l.qty)), weight = Math.max(0, num(l.net_wt))
          if (num(l.gross_wt) + sumPrior('gross_wt') > num(sold.gross_wt) + 0.0005 ||
              num(l.final_wt) + sumPrior('final_wt') > calc.fineWeight(sold.net_wt, sold.purity) + 0.0005) {
            throw new Error(`Line ${i + 1}: the weight exceeds what remains from the bill.`)
          }
          if (qty + sumPrior('qty') > soldQty + 0.000001 || weight + sumPrior('net_wt') > soldWeight + 0.0005) {
            throw new Error(`Line ${i + 1}: the quantity or weight exceeds what remains from the bill.`)
          }

          // Value: from the stored sale line, never from what the screen typed.
          // Each component is credited for the share of the line now returned,
          // computed CUMULATIVELY (all returns of this line so far, less what was
          // already credited) so rounding never gives back more than was charged.
          // Making carries the making discount; every component carries the
          // bill-wide and loyalty discounts in proportion. Hallmark is not
          // credited (existing shop policy).
          const share = (w, q) => isCounted
            ? (soldQty > 0 ? q / soldQty : 0)
            : (soldWeight > 0 ? w / soldWeight : soldQty > 0 ? q / soldQty : 0)
          const cumShare = Math.min(1, share(weight + sumPrior('net_wt'), qty + sumPrior('qty')))
          // Weightwise: metal priced in grams. Only the part settled in cash comes
          // back in rupees; the rest goes back as fine on the khata.
          let goodsBase = num(sold.stone_amount) + num(sold.diamond_amount)
          let cashFineLine = 0
          if (!soldBill.weightwise || l.is_loose) {
            goodsBase += num(sold.total_amount)
          } else {
            const m = settled.get(l.metal || 'Gold')
            const lineFine = calc.fineWeight(soldWeight, sold.purity)
            if (m && num(m.fine_sold) > 0 && num(m.balance_wt) > 0) {
              const part = lineFine / num(m.fine_sold)
              cashFineLine = num(m.balance_wt) * part
              goodsBase += num(m.amount) * part
            }
          }
          const goodsCum = calc.r2(goodsBase * cumShare * restKeep)
          const makingCum = calc.r2(num(sold.mkg_amount) * cumShare * makingKeep * restKeep)
          l.total_amount = calc.r2(Math.max(0, goodsCum - sumPrior('total_amount')))
          l.mkg_amount = calc.r2(Math.max(0, makingCum - sumPrior('mkg_amount')))
          // Fine credited back to the customer's metal khata: the returned fine,
          // less the grams of it already paid for in cash.
          l.khata_fine = calc.r3(Math.max(0, num(l.final_wt) - cashFineLine * share(weight, qty)))
          l.rate_per_gm = num(sold.rate_per_gm)
          l.mkg_per_gm = num(sold.mkg_per_gm)
        })
        // GST at the original bill's rate on the cumulative returned value, so the
        // returns of one bill can never give back more tax than it charged.
        const priorRet = db.prepare(`SELECT COALESCE(SUM(bill_amount),0) taxable, COALESCE(SUM(gst_amount),0) gst,
          COALESCE(SUM(CASE WHEN COALESCE(refund_cash,0)+COALESCE(refund_bank,0) > 0 THEN COALESCE(refund_cash,0)
                            WHEN COALESCE(refund_mode,'Cash')='Cash' THEN refund_amount ELSE 0 END),0) refunded,
          COALESCE(SUM(CASE WHEN COALESCE(refund_cash,0)+COALESCE(refund_bank,0) > 0 THEN COALESCE(refund_bank,0)
                            WHEN refund_mode='Bank' THEN refund_amount ELSE 0 END),0) refunded_bank
          FROM sale_return WHERE against_sale_id = ? AND id != ?`)
          .get(h.against_sale_id, h.id || 0)
        // Per-line rounding across several lines can add up to more than the bill
        // posted: cap the cumulative taxable credit at the bill's own taxable
        // value (less its hallmark share, which is not credited) and take any
        // excess back from this return's largest lines, paisa by paisa.
        const billTaxable = Math.max(0, num(soldBill.bill_amount) - makingOff -
          num(soldBill.bill_discount) - num(soldBill.loyalty_discount))
        const ceiling = calc.r2(billTaxable - num(soldBill.hallmark_amount) * restKeep)
        let excess = calc.r2(num(priorRet.taxable) +
          lines.reduce((n, l) => n + num(l.total_amount) + num(l.mkg_amount), 0) - ceiling)
        for (const l of [...lines].sort((a, b) => (num(b.total_amount) + num(b.mkg_amount)) - (num(a.total_amount) + num(a.mkg_amount)))) {
          if (excess <= 0) break
          for (const f of ['total_amount', 'mkg_amount']) {
            const take = Math.min(excess, num(l[f]))
            l[f] = calc.r2(num(l[f]) - take); excess = calc.r2(excess - take)
            if (excess <= 0) break
          }
        }
        const thisTaxable = calc.r2(lines.reduce((s, l) => s + num(l.total_amount) + num(l.mkg_amount), 0))
        const billGst = num(soldBill.gst_amount)
        const gstPct = soldBill.gst_not_required ? 0 : num(soldBill.gst_pct)
        const gstSoFar = Math.min(billGst, calc.r2((num(priorRet.taxable) + thisTaxable) * gstPct / 100))
        // Cash back only out of the CASH that came in on this bill (the cash legs
        // of a split payment, or the whole receipt on a cash bill), less earlier
        // refunds — a refund leaves the cash drawer. UPI/card money and old-gold
        // or scheme settlement stay on the khata as credit.
        // The order advance was taken in cash and posted on the order; the bill's
        // own legs are what remains after it comes off them, cash legs first —
        // the same rule the posting uses.
        const rawLegs = db.prepare(`SELECT mode, amount FROM sale_payment WHERE sale_id = ? ORDER BY line_no`).all(h.against_sale_id)
        const legs0 = rawLegs.length ? rawLegs : [{ mode: soldBill.payment_mode, amount: num(soldBill.amount_received) }]
        const advance = num(db.prepare(`SELECT COALESCE(SUM(advance_amount),0) a FROM order_booking WHERE sale_id = ?`)
          .get(h.against_sale_id).a)
        const legs = calc.advanceOffLegs(legs0, advance)
        const cashIn = advance + legs.filter(g => CASH_MODES.has(g.mode ?? '')).reduce((n, g) => n + num(g.amount), 0)
        const bankIn = legs.filter(g => !CASH_MODES.has(g.mode ?? '')).reduce((n, g) => n + num(g.amount), 0)
        linkedQuote = {
          gst_pct: gstPct,
          gst_amount: calc.r2(Math.max(0, gstSoFar - num(priorRet.gst))),
          paid: calc.r2(Math.max(0, cashIn - num(priorRet.refunded))),
          paid_bank: calc.r2(Math.max(0, bankIn - num(priorRet.refunded_bank))),
        }
      } else if (lines.some(l => l.tag_stock_id || l.tag)) {
        throw new Error('Select the original bill for this tagged piece.')
      }

      const goods_amount = calc.r2(lines.reduce((s, l) => s + num(l.total_amount), 0))
      const making_amount = calc.r2(lines.reduce((s, l) => s + num(l.mkg_amount), 0))
      const bill_amount = calc.r2(goods_amount + making_amount)
      const gst_pct = linkedQuote ? linkedQuote.gst_pct : num(h.gst_pct)
      const gst_amount = linkedQuote ? linkedQuote.gst_amount : calc.r2(bill_amount * (gst_pct / 100))
      const total_amount = calc.r2(bill_amount + gst_amount)
      // A refund goes back the way the money came in: Cash out of the drawer,
      // Bank (UPI/card/NEFT) back to the customer, or both legs on a split bill.
      const hasLegs = (h.refund_cash !== undefined && h.refund_cash !== null && h.refund_cash !== '') ||
        (h.refund_bank !== undefined && h.refund_bank !== null && h.refund_bank !== '')
      let refund_cash, refund_bank, refund_amount, refund_mode
      if (hasLegs) {
        refund_cash = calc.r2(Math.max(0, num(h.refund_cash)))
        refund_bank = calc.r2(Math.max(0, num(h.refund_bank)))
        refund_amount = calc.r2(refund_cash + refund_bank)
        refund_mode = refund_cash > 0 && refund_bank > 0 ? 'Split' : refund_bank > 0 ? 'Bank' : 'Cash'
      } else {
        refund_mode = h.refund_mode === 'Bank' ? 'Bank' : 'Cash'
        refund_amount = calc.r2(Math.max(0, num(h.refund_amount)))
        refund_cash = refund_mode === 'Cash' ? refund_amount : 0
        refund_bank = refund_mode === 'Bank' ? refund_amount : 0
      }
      const max_refund_cash = linkedQuote ? Math.min(total_amount, linkedQuote.paid) : total_amount
      const max_refund_bank = linkedQuote ? Math.min(total_amount, linkedQuote.paid_bank) : total_amount
      const max_refund = refund_mode === 'Bank' ? max_refund_bank : max_refund_cash
      if (p.quoteOnly) {
        return {
          lines: lines.map(l => ({ sale_item_id: l.sale_item_id ?? null, tag_stock_id: l.tag_stock_id ?? null,
            item_name: l.item_name, qty: num(l.qty), gross_wt: num(l.gross_wt), stone_wt: num(l.stone_wt),
            net_wt: num(l.net_wt), purity: num(l.purity), fine_wt: num(l.final_wt), rate_per_gm: num(l.rate_per_gm),
            goods: num(l.total_amount), making: num(l.mkg_amount) })),
          goods_amount, making_amount, bill_amount, gst_pct, gst_amount, total_amount, max_refund,
          max_refund_cash, max_refund_bank, refund_mode,
          fine_back: calc.r3(lines.reduce((s, l) => s + (l.is_loose ? 0 : num(l.final_wt)), 0)),
          hallmark_credited: false,
        }
      }
      if (refund_cash > max_refund_cash + 0.005) {
        throw new Error(max_refund_cash < total_amount - 0.005
          ? `The cash refund cannot be more than ₹${max_refund_cash.toFixed(2)} — what was received that way on this bill. The rest stays on the customer's khata.`
          : 'The cash refund cannot be more than the return credit.')
      }
      if (refund_bank > max_refund_bank + 0.005) {
        throw new Error(max_refund_bank < total_amount - 0.005
          ? `The bank/UPI refund cannot be more than ₹${max_refund_bank.toFixed(2)} — what was received that way on this bill. The rest stays on the customer's khata.`
          : 'The bank/UPI refund cannot be more than the return credit.')
      }
      if (refund_amount > total_amount + 0.005) {
        throw new Error('The total refund cannot be more than the return credit.')
      }
      // With no customer there is no khata to hold a credit note, so whatever is
      // not refunded would drop out of the books altogether.
      if (!h.party_id && Math.abs(total_amount - refund_amount) >= 0.005) {
        throw new Error(
          `This return is worth ₹${total_amount.toFixed(2)}. Select the customer to credit it ` +
          'to their khata, or refund it in full.'
        )
      }

      let id = h.id
      let return_no = h.return_no
      const lotsOk = id ? guardLooseLots(db, 'SALERET', id) : () => {}
      if (id) {
        clearPostings(db, 'SALERET', id)
        // Put back whatever the previous version of this document had taken.
        const was = db.prepare(`SELECT against_sale_id FROM sale_return WHERE id = ?`).get(id)
        for (const old of db.prepare(
          `SELECT tag_stock_id FROM sale_return_item WHERE return_id = ?`).all(id)) {
          if (old.tag_stock_id) {
            // The piece this return brought back has since left the shelf again —
            // sold on another bill, melted. Re-saving would put it back in stock
            // while it is with its new owner.
            assertReturnedPieceOnShelf(db, old.tag_stock_id, 'changed')
            db.prepare(`UPDATE tag_stock SET status='SOLD', sold_doc=? WHERE id = ?`)
              .run(soldDocForReturn(db, old.tag_stock_id, was?.against_sale_id), old.tag_stock_id)
          }
        }
        db.prepare(`DELETE FROM sale_return_item WHERE return_id = ?`).run(id)
      } else {
        return_no = nextDocNo('SALERET', h.prefix || 'SR')
      }

      const row = {
        manual_no: '', party_name: '', against_sale_id: null, against_bill_no: '', reason: '',
        ...h, prefix: h.prefix || 'SR', return_no,
        return_date: h.return_date || today(),
        goods_amount, making_amount, gst_pct, gst_amount, bill_amount,
        total_amount, refund_amount, refund_mode, refund_cash, refund_bank,
      }

      if (id) {
        db.prepare(
          `UPDATE sale_return SET manual_no=@manual_no, return_date=@return_date,
           party_id=@party_id, party_name=@party_name, against_sale_id=@against_sale_id,
           against_bill_no=@against_bill_no, reason=@reason, goods_amount=@goods_amount,
           making_amount=@making_amount, gst_pct=@gst_pct, gst_amount=@gst_amount,
           bill_amount=@bill_amount, total_amount=@total_amount, refund_amount=@refund_amount,
           refund_mode=@refund_mode, refund_cash=@refund_cash, refund_bank=@refund_bank
           WHERE id=@id`
        ).run(row)
      } else {
        id = db.prepare(
          `INSERT INTO sale_return (prefix, return_no, manual_no, return_date, party_id,
           party_name, against_sale_id, against_bill_no, reason, goods_amount, making_amount,
           gst_pct, gst_amount, bill_amount, total_amount, refund_amount, refund_mode,
           refund_cash, refund_bank)
           VALUES (@prefix,@return_no,@manual_no,@return_date,@party_id,@party_name,
           @against_sale_id,@against_bill_no,@reason,@goods_amount,@making_amount,
           @gst_pct,@gst_amount,@bill_amount,@total_amount,@refund_amount,@refund_mode,
           @refund_cash,@refund_bank)`
        ).run(row).lastInsertRowid
      }

      const insItem = db.prepare(
        `INSERT INTO sale_return_item (return_id, line_no, tag, tag_stock_id, item_id,
         item_name, qty, gross_wt, stone_wt, net_wt, purity, final_wt, rate_per_gm,
         mkg_per_gm, mkg_amount, total_amount, purchase_id, sale_line_no)
         VALUES (@return_id,@line_no,@tag,@tag_stock_id,@item_id,@item_name,@qty,@gross_wt,
         @stone_wt,@net_wt,@purity,@final_wt,@rate_per_gm,@mkg_per_gm,@mkg_amount,@total_amount,
         @purchase_id,@sale_line_no)`
      )
      let fineBack = 0
      // Untagged metal coming back goes back on the purchase its sale line was
      // booked to, so that purchase is waiting for those grams to be labelled again.
      lines.forEach((l, i) => {
        const purchase_id = l.purchase_id ?? null
        insItem.run({
          tag: '', tag_stock_id: null, item_id: null, item_name: '', qty: 0,
          gross_wt: 0, stone_wt: 0, purity: 0, rate_per_gm: 0, mkg_per_gm: 0,
          ...l, return_id: id, line_no: i + 1, purchase_id, sale_line_no: num(l.sale_line_no) || null,
        })
        // A tagged piece coming back becomes sellable again — but only a piece
        // that is out with a customer. One already on the shelf (never sold, or
        // taken back on an earlier return) would be booked into stock and
        // credited to the customer a second time.
        if (l.tag_stock_id) {
          const res = db.prepare(
            `UPDATE tag_stock SET status='IN_STOCK', sold_doc='' WHERE id = ? AND status = 'SOLD'`
          ).run(l.tag_stock_id)
          if (res.changes === 0) {
            const cur = db.prepare(`SELECT tag, status FROM tag_stock WHERE id = ?`).get(l.tag_stock_id)
            throw new Error(
              cur
                ? `Line ${i + 1}: tag ${cur.tag} is not sold (${cur.status.toLowerCase().replace('_', ' ')}) — it cannot come back on a return.`
                : `Line ${i + 1}: that tagged piece no longer exists.`
            )
          }
        }
        // A loose item has no tag to flip back — the weight itself is the stock,
        // so the grams have to go back into the lot or they are lost for good.
        if (isLooseItem(db, l.item_id)) {
          postItemStock(db, {
            item_id: l.item_id, gross_wt: num(l.gross_wt), qty: num(l.qty),
            rate: num(l.rate_per_gm), amount: num(l.total_amount),
            doc_type: 'SALERET', doc_id: id, doc_no: return_no, direction: 'IN',
            entry_date: row.return_date,
          })
        }
        fineBack += num(l.final_wt)
      })

      // Stock: the metal is physically back on the shelf, split by its metal.
      // A tagged piece goes back on its shelf; an untagged one back to the
      // loose pool it was sold out of.
      const retByMetal = new Map()
      for (const l of lines) {
        if (l.is_loose) continue
        const key = `${l.metal || 'Gold'}|${l.tag_stock_id || l.is_counted_metal ? 1 : 0}`
        const m = retByMetal.get(key) ||
          { metal: l.metal || 'Gold', tagged: l.tag_stock_id || l.is_counted_metal ? 1 : 0, gross: 0, net: 0, fine: 0 }
        m.gross += num(l.gross_wt); m.net += num(l.net_wt); m.fine += num(l.final_wt)
        retByMetal.set(key, m)
      }
      const insLooseRet = db.prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
         direction, is_tagged, entry_date) VALUES (?,?,?,?,'SALERET',?,?,'IN',?,?)`
      )
      for (const m of retByMetal.values()) {
        if (calc.r3(m.fine) <= 0) continue
        insLooseRet.run(m.metal, calc.r3(m.gross), calc.r3(m.net), calc.r3(m.fine),
          id, return_no, m.tagged, row.return_date)
      }

      if (row.party_id) {
        // Money: the customer owes us less.
        if (total_amount !== 0) {
          postLedger(db, {
            entry_date: row.return_date, party_id: row.party_id, doc_type: 'SALERET',
            doc_id: id, doc_no: return_no, manual_no: row.manual_no,
            particulars: 'Sales Return', credit: total_amount,
          })
        }
        if (refund_cash > 0) {
          postLedger(db, {
            entry_date: row.return_date, party_id: row.party_id, doc_type: 'SALERET',
            doc_id: id, doc_no: return_no, particulars: 'Cash Account', debit: refund_cash,
          })
        }
        if (refund_bank > 0) {
          postLedger(db, {
            entry_date: row.return_date, party_id: row.party_id, doc_type: 'SALERET',
            doc_id: id, doc_no: return_no, particulars: 'Bank Account', debit: refund_bank,
          })
        }
        // Metal: they handed it back — one row per metal.
        const insMetalRet = db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'SALERET',?,?,?,?,0)`
        )
        // The khata gets back the fine the customer had not already paid for in
        // cash (a weightwise bill's cash-settled grams come back in rupees).
        const khataByMetal = new Map()
        for (const l of lines) {
          if (l.is_loose) continue
          const k = l.metal || 'Gold'
          khataByMetal.set(k, (khataByMetal.get(k) || 0) + num(l.khata_fine ?? l.final_wt))
        }
        for (const [metal, fine] of khataByMetal) {
          if (calc.r3(fine) <= 0) continue
          insMetalRet.run(row.return_date, row.party_id, metal, id, return_no,
            'Sales Return', calc.r3(fine))
        }
      }
      if (refund_cash > 0) {
        postLedger(db, {
          entry_date: row.return_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'SALERET', doc_id: id, doc_no: return_no,
          particulars: row.party_name || 'Sales Return', credit: refund_cash,
        })
      }
      if (refund_bank > 0) {
        postLedger(db, {
          entry_date: row.return_date, account_id: accountIdByName(db, 'Bank Account'),
          doc_type: 'SALERET', doc_id: id, doc_no: return_no,
          particulars: row.party_name || 'Sales Return', credit: refund_bank,
        })
      }

      if (unlinkedActor) db.prepare("INSERT INTO audit_event (actor, operation, entity, entity_id, business_date, event_time, reason) VALUES (?, 'save', 'sale_return', ?, ?, datetime('now','localtime'), 'Return without original bill')").run(unlinkedActor.username, id, row.return_date)
      lotsOk()
      return { id, return_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const was = db.prepare(`SELECT against_sale_id, prefix, return_no, return_date, gst_pct FROM sale_return WHERE id = ?`).get(id)
      for (const l of db.prepare(
        `SELECT tag_stock_id FROM sale_return_item WHERE return_id = ?`).all(id)) {
        // Undoing the return puts the piece back to sold, on the bill that sold
        // it — it never came back. A piece sold again since is with its new
        // owner: undoing the return would sell it twice.
        if (l.tag_stock_id) {
          assertReturnedPieceOnShelf(db, l.tag_stock_id, 'removed')
          db.prepare(`UPDATE tag_stock SET status='SOLD', sold_doc=? WHERE id = ?`)
            .run(soldDocForReturn(db, l.tag_stock_id, was?.against_sale_id), l.tag_stock_id)
        }
      }
      const lotsOk = guardLooseLots(db, 'SALERET', id)
      clearPostings(db, 'SALERET', id)
      lotsOk()
      db.prepare(`DELETE FROM sale_return WHERE id = ?`).run(id)
      if (was) require('./audit.cjs').recordStrict(db, {
        actor: require('./auth.cjs').session.get()?.username, entity: 'sale_return', entity_id: id,
        operation: 'remove', business_date: was.return_date, before: was,
      })
      return true
    })
    return tx()
  },
}

function purchaseReturnNeedsReconcile(db, pr) {
  if (!pr || !pr.id) return false
  const items = db.prepare(`SELECT * FROM purchase_return_item WHERE return_id = ? ORDER BY line_no`).all(pr.id)
  const counted = items.filter((r) => isCountedMetalItem(db, r.item_id))
  if (!counted.length) return false

  // Pre-R5.6 builds also subtracted counted fine from the untagged pool.
  const expectedUntagged = calc.r3(items
    .filter((r) => !isNonMetalLooseItem(db, r.item_id) && !isCountedMetalItem(db, r.item_id))
    .reduce((s, r) => s + num(r.final_wt), 0))
  const actualUntagged = calc.r3(num(db.prepare(
    `SELECT COALESCE(SUM(fine_wt), 0) f FROM loose_stock
     WHERE doc_type = 'PURRET' AND doc_id = ? AND direction = 'OUT' AND is_tagged = 0`
  ).get(pr.id)?.f))
  if (Math.abs(actualUntagged - expectedUntagged) > 0.0005) return true

  if (!pr.against_purchase_id) return false
  const origLines = db.prepare(`SELECT * FROM purchase_item WHERE purchase_id = ? ORDER BY line_no`).all(pr.against_purchase_id)
  const allRets = db.prepare(
    `SELECT r.id AS ret_id, ri.* FROM purchase_return_item ri
     JOIN purchase_return r ON r.id = ri.return_id
     WHERE r.against_purchase_id = ? ORDER BY r.id, ri.line_no`
  ).all(pr.against_purchase_id)
  const byIdentity = (r, s) => (r.item_id != null ? s.item_id === r.item_id : !s.item_id && s.item_name === r.item_name)
  const origFor = (r) => num(r.purchase_line_no) > 0
    ? origLines.filter((s) => s.line_no === num(r.purchase_line_no) && s.direction !== 'OUT')
    : origLines.filter((s) => s.direction !== 'OUT' && byIdentity(r, s))

  for (const ri of counted) {
    const candidates = origFor(ri)
    if (candidates.length > 1) return true
    if (candidates.length !== 1) continue
    const orig = candidates[0]
    const origQty = num(orig.qty), origNet = num(orig.net_wt)
    if (!(origQty > 0 && origNet > 0)) continue
    let prevQty = 0, prevExpGross = 0, prevExpNet = 0, prevExpFine = 0
    const origFine = calc.fineWeight(origNet, orig.purity)
    for (const other of allRets) {
      const f = origFor(other)
      if (f.length > 1 && f.some((s) => s.id === orig.id)) return true
      if (f.length !== 1 || f[0].id !== orig.id) continue
      if (other.ret_id === pr.id && other.line_no === ri.line_no) {
        const cumQty = prevQty + num(ri.qty)
        const k = Math.min(1, cumQty / origQty)
        const expGross = calc.r3(Math.max(0, calc.r3(num(orig.gross_wt) * k) - prevExpGross))
        const expNet = calc.r3(Math.max(0, calc.r3(origNet * k) - prevExpNet))
        const expFine = calc.r3(Math.max(0, calc.r3(origFine * k) - prevExpFine))
        if (Math.abs(num(ri.gross_wt) - expGross) > 0.0005 ||
            Math.abs(num(ri.net_wt) - expNet) > 0.0005 ||
            Math.abs(num(ri.final_wt) - expFine) > 0.0005) {
          return true
        }
        break
      }
      prevQty += num(other.qty)
      const kPrev = Math.min(1, prevQty / origQty)
      const nextGross = calc.r3(num(orig.gross_wt) * kPrev)
      const nextNet = calc.r3(origNet * kPrev)
      const nextFine = calc.r3(origFine * kPrev)
      prevExpGross = nextGross
      prevExpNet = nextNet
      prevExpFine = nextFine
    }
  }
  return false
}

function normalizePurchaseReturnAttributions(targetId, attributions) {
  const map = new Map()
  if (!attributions) return map
  if (Array.isArray(attributions)) {
    for (const entry of attributions) {
      if (!entry) continue
      const rid = num(entry.return_id) || num(targetId)
      const lineNo = num(entry.line_no)
      const pLineNo = num(entry.purchase_line_no)
      if (rid > 0 && lineNo > 0 && pLineNo > 0) map.set(`${rid}:${lineNo}`, pLineNo)
    }
    return map
  }
  if (typeof attributions === 'object') {
    for (const [k, v] of Object.entries(attributions)) {
      const pLineNo = num(v)
      if (pLineNo <= 0) continue
      if (String(k).includes(':')) {
        const [rPart, lPart] = String(k).split(':')
        const rid = num(rPart), lineNo = num(lPart)
        if (rid > 0 && lineNo > 0) map.set(`${rid}:${lineNo}`, pLineNo)
      } else {
        const lineNo = num(k)
        if (num(targetId) > 0 && lineNo > 0) map.set(`${num(targetId)}:${lineNo}`, pLineNo)
      }
    }
  }
  return map
}

function normalizePurchaseReturnSettlements(targetId, settlements) {
  const map = new Map()
  if (!settlements) return map
  const put = (ridRaw, entry) => {
    if (!entry || typeof entry !== 'object') return
    const rid = num(ridRaw) || num(entry.return_id) || num(targetId)
    const mode = String(entry.mode || '').trim().toUpperCase()
    if (!(rid > 0) || !mode) return
    if (!['SUPPLIER', 'CASH', 'BANK'].includes(mode)) {
      throw new Error(`Unsupported settlement mode "${entry.mode}". Use Supplier, Cash, or Bank.`)
    }
    map.set(rid, {
      return_id: rid,
      mode,
      party_id: mode === 'SUPPLIER' ? (num(entry.party_id) || null) : null,
      settlement_date: entry.settlement_date ? String(entry.settlement_date).slice(0, 10) : '',
    })
  }
  if (Array.isArray(settlements)) {
    for (const entry of settlements) put(entry?.return_id, entry)
    return map
  }
  if (typeof settlements === 'object') {
    if (typeof settlements.mode === 'string') {
      put(settlements.return_id || targetId, settlements)
      return map
    }
    for (const [k, v] of Object.entries(settlements)) put(k, v)
  }
  return map
}

function planPurchaseReturnReconcile(db, id, attributions, settlements, { forPreview = false } = {}) {
  const target = purchaseReturn.read({ id })
  if (!target) throw new Error('Purchase return not found.')
  const attrMap = normalizePurchaseReturnAttributions(id, attributions)
  const settleMap = normalizePurchaseReturnSettlements(id, settlements)
  const doclock = require('./doclock.cjs')

  let seqIds = [id]
  const ambiguous_lines = []
  const affected = []
  const retsById = new Map()
  const patchedItemsById = new Map()
  let origPurParty = { id: null, name: '' }

  if (!target.against_purchase_id) {
    retsById.set(target.id, target)
    patchedItemsById.set(target.id, (target.items || []).map((l) => ({ ...l })))
    affected.push({
      id: target.id,
      return_no: target.return_no,
      return_date: target.return_date,
      is_locked: doclock.isClosed(target.return_date) ? 1 : 0,
      needs_reconcile: target.needs_reconcile ? 1 : 0,
    })
  } else {
    const origPurRow = db.prepare(`SELECT party_id, party_name FROM purchase WHERE id = ?`).get(target.against_purchase_id)
    if (origPurRow?.party_id) origPurParty = { id: origPurRow.party_id, name: origPurRow.party_name || '' }
    const origLines = db.prepare(
      `SELECT * FROM purchase_item WHERE purchase_id = ? ORDER BY line_no`
    ).all(target.against_purchase_id)
    const byIdentity = (r, s) => (r.item_id != null ? s.item_id === r.item_id : !s.item_id && s.item_name === r.item_name)
    const allOnPur = db.prepare(
      `SELECT id, return_no, return_date FROM purchase_return WHERE against_purchase_id = ? ORDER BY id`
    ).all(target.against_purchase_id)
    const retById = new Map(allOnPur.map((r) => [r.id, r]))
    const itemsByRet = new Map(allOnPur.map((r) => [
      r.id,
      db.prepare(`SELECT * FROM purchase_return_item WHERE return_id = ? ORDER BY line_no`).all(r.id),
    ]))

    const effectivePurchaseLineNo = (rid, l) => {
      const picked = attrMap.get(`${rid}:${l.line_no}`)
      if (picked > 0) return picked
      return num(l.purchase_line_no) > 0 ? num(l.purchase_line_no) : 0
    }
    const candidatesFor = (rid, l, { validatePicked = false } = {}) => {
      const pLine = effectivePurchaseLineNo(rid, l)
      if (pLine > 0) {
        const matched = origLines.filter((s) => s.line_no === pLine && s.direction !== 'OUT' && byIdentity(l, s))
        if (validatePicked && matched.length === 0) {
          const retNo = retById.get(rid)?.return_no || `#${rid}`
          throw new Error(`${retNo} line ${l.line_no}: purchase line #${pLine} does not match ${l.item_name || 'this item'}.`)
        }
        if (matched.length > 0) return matched
        return origLines.filter((s) => s.line_no === pLine && s.direction !== 'OUT')
      }
      return origLines.filter((s) => s.direction !== 'OUT' && byIdentity(l, s))
    }

    // Group returns that share an original purchase line (or, while un-attributed,
    // share any candidate original line). Returns explicitly attributed in attrMap
    // are included with target so multi-return resolution commits together cleanly.
    const seedIds = new Set([id])
    for (const key of attrMap.keys()) {
      const rid = num(key.split(':')[0])
      if (retById.has(rid)) seedIds.add(rid)
    }

    const keysByRet = new Map()
    for (const r of allOnPur) {
      const keys = new Set()
      for (const l of (itemsByRet.get(r.id) || [])) {
        if (!isCountedMetalItem(db, l.item_id)) continue
        const cands = candidatesFor(r.id, l, { validatePicked: attrMap.has(`${r.id}:${l.line_no}`) })
        if (cands.length > 0) {
          for (const s of cands) keys.add(`orig:${s.id}`)
        } else {
          keys.add(`item:${l.item_id}`)
        }
      }
      keysByRet.set(r.id, keys)
    }

    const coupledKeys = new Set()
    for (const sid of seedIds) {
      for (const k of (keysByRet.get(sid) || [])) coupledKeys.add(k)
    }
    let added = true
    while (added) {
      added = false
      for (const r of allOnPur) {
        const keys = keysByRet.get(r.id)
        if ([...keys].some((k) => coupledKeys.has(k))) {
          for (const k of keys) {
            if (!coupledKeys.has(k)) { coupledKeys.add(k); added = true }
          }
        }
      }
    }

    seqIds = allOnPur
      .filter((r) => seedIds.has(r.id) || [...keysByRet.get(r.id)].some((k) => coupledKeys.has(k)))
      .map((r) => r.id)

    for (const rid of seqIds) {
      const ret = purchaseReturn.read({ id: rid })
      if (!ret) continue
      retsById.set(ret.id, ret)
      patchedItemsById.set(
        ret.id,
        (ret.items || []).map((l) => {
          const picked = attrMap.get(`${ret.id}:${l.line_no}`)
          return picked > 0 ? { ...l, purchase_line_no: picked } : { ...l }
        })
      )
      affected.push({
        id: ret.id,
        return_no: ret.return_no,
        return_date: ret.return_date,
        is_locked: doclock.isClosed(ret.return_date) ? 1 : 0,
        needs_reconcile: ret.needs_reconcile ? 1 : 0,
      })
      for (const l of (ret.items || [])) {
        if (!isCountedMetalItem(db, l.item_id)) continue
        const unpicked = !(num(l.purchase_line_no) > 0) && !(attrMap.get(`${rid}:${l.line_no}`) > 0)
        const cands = origLines.filter((s) => s.direction !== 'OUT' && byIdentity(l, s))
        if (unpicked && cands.length > 1) {
          ambiguous_lines.push({
            return_id: ret.id,
            return_no: ret.return_no,
            return_date: ret.return_date,
            line_no: l.line_no,
            item_id: l.item_id,
            item_name: l.item_name,
            qty: num(l.qty),
            net_wt: num(l.net_wt),
            selected_purchase_line_no: attrMap.get(`${rid}:${l.line_no}`) || null,
            candidates: cands.map((s) => ({
              purchase_line_no: s.line_no,
              item_name: s.item_name,
              qty: num(s.qty),
              gross_wt: num(s.gross_wt),
              net_wt: num(s.net_wt),
              purity: num(s.purity),
              rate: num(s.rate),
            })),
          })
        }
      }
    }
  }

  const storedLedgerByRet = new Map()
  const storedSettleRowsByRet = new Map()
  const closedLedgerByRet = new Map()
  const preservedLedgerByRet = new Map()
  for (const rid of seqIds) {
    const lRows = db.prepare(
      `SELECT l.id, l.entry_date, l.account_id, a.name AS account_name, l.party_id, l.particulars, l.debit, l.credit
       FROM ledger_entry l LEFT JOIN account a ON a.id = l.account_id
       WHERE l.doc_type = 'PURRET' AND l.doc_id = ?
       ORDER BY l.id`
    ).all(rid)
    storedLedgerByRet.set(rid, lRows)
    storedSettleRowsByRet.set(
      rid,
      lRows.filter((l) => l.particulars === 'Purchase Return Reconcile Refund' || l.particulars === 'Purchase Return Reconcile Receipt')
    )
    closedLedgerByRet.set(
      rid,
      lRows.filter((l) => doclock.isClosed(l.entry_date))
    )
  }

  const settlement_needed = []
  let validation_error = ''
  if (ambiguous_lines.length === 0) {
    const simSeqIds = new Set(seqIds)
    const simPrevious = []
    try {
      for (const rid of seqIds) {
        const ret = retsById.get(rid)
        if (!ret) continue
        const patchedItems = patchedItemsById.get(rid) || []
        const q = savePurchaseReturn(
          { head: ret, items: patchedItems, quoteOnly: true },
          { reconciling: true, simSeqIds, simPrevious }
        )
        for (const ql of (q.lines || [])) {
          simPrevious.push({
            return_id: ret.id,
            return_no: ret.return_no,
            item_id: ql.item_id,
            item_name: ql.item_name,
            purchase_line_no: ql.purchase_line_no,
            qty: ql.qty,
            gross_wt: ql.gross_wt,
            stone_wt: ql.stone_wt,
            net_wt: ql.net_wt,
            final_wt: ql.fine_wt,
          })
        }
        const received = calc.r2(num(ret.received_amount))
        const correctedTotal = calc.r2(num(q.total_amount))
        const difference = calc.r2(received - correctedTotal)
        if (!ret.party_id && Math.abs(difference) >= 0.005) {
          const storedSettleRows = storedSettleRowsByRet.get(ret.id) || []
          const existingRow = storedSettleRows.length === 1 ? storedSettleRows[0] : null
          const existingAmt = existingRow ? calc.r2(num(existingRow.credit) - num(existingRow.debit)) : null
          const existingMode = existingRow ? (existingRow.account_name === 'Bank Account' ? 'BANK' : 'CASH') : ''
          const existingMatches = !!(existingRow && Math.abs(calc.r2(existingAmt - difference)) < 0.005)
          const existing_settlement = existingMatches ? {
            mode: existingMode,
            settlement_date: existingRow.entry_date,
          } : null
          const closedSettleRows = storedSettleRows.filter((r) => doclock.isClosed(r.entry_date))
          const lockedSettleDates = [...new Set(closedSettleRows.map((r) => String(r.entry_date).slice(0, 10)))]
          const spec = settleMap.get(ret.id) || existing_settlement
          const sDate = (spec && spec.settlement_date) || ret.return_date
          const isCashOrBank = !!spec && (spec.mode === 'CASH' || spec.mode === 'BANK')
          const canPreserveExisting = !!(
            existingMatches &&
            storedSettleRows.length === 1 &&
            spec &&
            isCashOrBank &&
            spec.mode === existingMode &&
            sDate === existingRow.entry_date &&
            !doclock.isClosed(ret.return_date)
          )
          if (canPreserveExisting) {
            preservedLedgerByRet.set(ret.id, new Set([existingRow.id]))
          }
          const willReplaceClosed = closedSettleRows.length > 0 && !canPreserveExisting
          const destDateClosed = isCashOrBank && /^\d{4}-\d{2}-\d{2}$/.test(sDate) && doclock.isClosed(sDate)
          settlement_needed.push({
            return_id: ret.id,
            return_no: ret.return_no,
            return_date: ret.return_date,
            received_amount: received,
            corrected_total: correctedTotal,
            difference,
            suggested_party_id: origPurParty.id || null,
            suggested_party_name: origPurParty.name || '',
            existing_settlement,
            existing_settlement_date: existingRow ? existingRow.entry_date : (closedSettleRows[0]?.entry_date || ''),
            existing_settlement_mode: existingRow ? existingMode : '',
            existing_settlement_locked: closedSettleRows.length > 0 ? 1 : 0,
            preserving_existing_settlement: (closedSettleRows.length > 0 && canPreserveExisting) ? 1 : 0,
            will_replace_locked_settlement: willReplaceClosed ? 1 : 0,
            locked_settlement_dates: lockedSettleDates,
            settlement_date_locked: ((destDateClosed && !canPreserveExisting) || willReplaceClosed) ? 1 : 0,
            preserved_ledger_id: canPreserveExisting ? existingRow.id : null,
          })
        }
      }
    } catch (e) {
      if (!forPreview) throw e
      validation_error = e?.message || String(e)
    }
  }

  const settlementByRet = new Map(settlement_needed.map((s) => [s.return_id, s]))
  for (const a of affected) {
    const settleClosedDates = [...new Set(
      (storedSettleRowsByRet.get(a.id) || [])
        .filter((r) => doclock.isClosed(r.entry_date))
        .map((r) => String(r.entry_date).slice(0, 10))
    )]
    const closedRows = closedLedgerByRet.get(a.id) || []
    const preserved = preservedLedgerByRet.get(a.id) || new Set()
    const unpreservedClosed = closedRows.filter((r) => !preserved.has(r.id))
    a.has_locked_settlement = settleClosedDates.length > 0 ? 1 : 0
    a.locked_settlement_dates = settleClosedDates
    if (ambiguous_lines.length === 0 && !validation_error && unpreservedClosed.length > 0 && !settlementByRet.has(a.id)) {
      a.is_locked = 1
    }
  }

  return {
    id,
    return_no: target.return_no,
    against_purchase_id: target.against_purchase_id || null,
    against_invoice_no: target.against_invoice_no || '',
    attrMap,
    settleMap,
    seqIds,
    ambiguous_lines,
    affected,
    settlement_needed,
    preservedLedgerByRet,
    validation_error,
  }
}

const purchaseReturn = {
  list: ({ from, to, search } = {}) => {
    const db = get()
    const clauses = []
    if (from) clauses.push(`return_date >= @from`)
    if (to) clauses.push(`return_date <= @to`)
    if (search) clauses.push(`(return_no LIKE '%'||@search||'%' OR party_name LIKE '%'||@search||'%')`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return db
      .prepare(`SELECT * FROM purchase_return ${where} ORDER BY return_date DESC, id DESC LIMIT 500`)
      .all({ from: from ?? '', to: to ?? '', search: search ?? '' })
      .map((r) => ({ ...r, needs_reconcile: purchaseReturnNeedsReconcile(db, r) ? 1 : 0 }))
  },

  read: ({ id }) => {
    const db = get()
    const head = db.prepare(`SELECT * FROM purchase_return WHERE id = ?`).get(id)
    if (!head) return null
    head.items = db
      .prepare(`SELECT * FROM purchase_return_item WHERE return_id = ? ORDER BY line_no`).all(id)
    head.needs_reconcile = purchaseReturnNeedsReconcile(db, head) ? 1 : 0
    return head
  },

  /**
   * What a purchase return is worth, computed by the same code that saves it, so
   * the screen displays the normalized weights and debit-note total before save.
   */
  quote: (p) => savePurchaseReturn({ ...p, quoteOnly: true }),

  save: (p) => savePurchaseReturn(p),

  reconcilePlan: ({ id, attributions, settlements } = {}) => {
    require('./auth.cjs').session.require('manage_settings')
    const db = get()
    const plan = planPurchaseReturnReconcile(db, id, attributions, settlements, { forPreview: true })
    return {
      id: plan.id,
      return_no: plan.return_no,
      against_purchase_id: plan.against_purchase_id,
      against_invoice_no: plan.against_invoice_no,
      ambiguous_lines: plan.ambiguous_lines,
      affected: plan.affected,
      settlement_needed: plan.settlement_needed.map(({ preserved_ledger_id, ...rest }) => rest),
      validation_error: plan.validation_error || '',
    }
  },

  reconcile: ({ id, attributions, settlements } = {}) => {
    const actor = require('./auth.cjs').session.require('manage_settings')
    const db = get()
    const tx = db.transaction(() => {
      const target = purchaseReturn.read({ id })
      if (!target) throw new Error('Purchase return not found.')
      const plan = planPurchaseReturnReconcile(db, id, attributions, settlements)
      if (plan.ambiguous_lines.length > 0) {
        const amb = plan.ambiguous_lines[0]
        throw new Error(
          `${amb.return_no} line ${amb.line_no} (${amb.item_name || 'item'}): matches multiple lines on ` +
          `purchase ${plan.against_invoice_no || `#${plan.against_purchase_id}`}. Pick which purchase line it came from before reconciling.`
        )
      }
      if (plan.validation_error) throw new Error(plan.validation_error)
      const { seqIds, attrMap, settleMap, settlement_needed, preservedLedgerByRet } = plan
      const doclock = require('./doclock.cjs')
      const beforeList = seqIds.map((rid) => purchaseReturn.read({ id: rid })).filter(Boolean)
      const beforeLedgerByRet = new Map(beforeList.map((b) => [
        b.id,
        db.prepare(
          `SELECT id, entry_date, party_id, account_id, doc_no, particulars, debit, credit
           FROM ledger_entry WHERE doc_type = 'PURRET' AND doc_id = ? ORDER BY id`
        ).all(b.id),
      ]))

      // Resolve and validate every anonymous cash-settlement decision upfront
      // before clearing postings or mutating any rows.
      const resolvedSettlements = new Map()
      for (const s of settlement_needed) {
        const spec = settleMap.get(s.return_id) || s.existing_settlement
        if (!spec) {
          if (s.will_replace_locked_settlement && (s.locked_settlement_dates || []).length > 0) {
            for (const dt of s.locked_settlement_dates) doclock.assertOpen(dt)
          }
          throw new Error(
            `${s.return_no}: cash taken back (₹${s.received_amount.toFixed(2)}) differs from corrected total ` +
            `(₹${s.corrected_total.toFixed(2)}). Choose how to settle the ₹${Math.abs(s.difference).toFixed(2)} ` +
            `difference (Supplier khata, Cash, or Bank/UPI) before reconciling.`
          )
        }
        if (s.will_replace_locked_settlement && (s.locked_settlement_dates || []).length > 0) {
          for (const dt of s.locked_settlement_dates) doclock.assertOpen(dt)
        }
        if (spec.mode === 'SUPPLIER') {
          const partyRow = spec.party_id
            ? db.prepare(`SELECT id, name, party_type FROM party WHERE id = ?`).get(spec.party_id)
            : null
          if (!partyRow || partyRow.party_type !== 'SUPPLIER') {
            throw new Error(`${s.return_no}: select a valid supplier account to settle the ₹${Math.abs(s.difference).toFixed(2)} difference.`)
          }
          resolvedSettlements.set(s.return_id, {
            mode: 'SUPPLIER',
            party_id: partyRow.id,
            party_name: partyRow.name,
            difference: s.difference,
            note: `difference ₹${Math.abs(s.difference).toFixed(2)} settled on supplier khata (${partyRow.name})`,
          })
        } else {
          const settleDate = spec.settlement_date || s.return_date
          if (!/^\d{4}-\d{2}-\d{2}$/.test(settleDate)) {
            throw new Error(`${s.return_no}: enter a valid settlement date.`)
          }
          if (!s.preserving_existing_settlement) {
            doclock.assertOpen(settleDate)
          }
          const verb = s.difference > 0 ? 'refunded' : 'received'
          const via = spec.mode === 'BANK' ? 'Bank / UPI' : 'Cash'
          resolvedSettlements.set(s.return_id, {
            mode: spec.mode,
            settlement_date: settleDate,
            difference: s.difference,
            preservedLedgerId: s.preserved_ledger_id || null,
            note: `${via} ${verb} ₹${Math.abs(s.difference).toFixed(2)} on ${settleDate}`,
          })
        }
      }

      for (const b of beforeList) {
        doclock.assertOpen(b.return_date)
        const preservedIds = preservedLedgerByRet.get(b.id) || new Set()
        for (const le of (beforeLedgerByRet.get(b.id) || [])) {
          if (!preservedIds.has(le.id)) doclock.assertOpen(le.entry_date)
        }
      }

      // Clear every return in the coupled sequence before re-saving in return-ID
      // order so earlier returns do not subtract stale weights from later ones
      // and intermediate stock levels cannot dip artificially. Preserved closed
      // settlement legs remain untouched in place so Daily Closing seals hold.
      for (const b of beforeList) {
        clearPostings(db, 'PURRET', b.id, { preserveLedgerIds: preservedLedgerByRet.get(b.id) })
        db.prepare(`DELETE FROM purchase_return_item WHERE return_id = ?`).run(b.id)
      }
      const attrNotesByRet = new Map()
      for (const b of beforeList) {
        const notes = []
        const patchedItems = (b.items || []).map((l) => {
          const picked = attrMap.get(`${b.id}:${l.line_no}`)
          if (picked > 0) {
            notes.push(`line ${l.line_no} -> purchase line #${picked}`)
            return { ...l, purchase_line_no: picked }
          }
          return { ...l }
        })
        const settle = resolvedSettlements.get(b.id)
        if (settle) notes.push(settle.note)
        if (notes.length) attrNotesByRet.set(b.id, notes.join(', '))
        const headPatch = settle && settle.mode === 'SUPPLIER'
          ? { ...b, party_id: settle.party_id, party_name: settle.party_name }
          : b
        const cashSettlement = settle && (settle.mode === 'CASH' || settle.mode === 'BANK')
          ? {
              mode: settle.mode,
              settlement_date: settle.settlement_date,
              preservedLedgerId: settle.preservedLedgerId || null,
            }
          : null
        savePurchaseReturn({ head: headPatch, items: patchedItems }, { reconciling: true, cashSettlement })
      }
      const afterById = new Map()
      for (const b of beforeList) {
        const after = purchaseReturn.read({ id: b.id })
        if (after.needs_reconcile) {
          throw new Error(`Could not reconcile ${after.return_no} cleanly — check the original purchase lines.`)
        }
        afterById.set(b.id, after)
        const stripId = (rows) => (rows || []).map(({ id: _rowId, ...rest }) => rest)
        const beforeLedger = stripId(beforeLedgerByRet.get(b.id))
        const afterLedger = db.prepare(
          `SELECT entry_date, party_id, account_id, doc_no, particulars, debit, credit
           FROM ledger_entry WHERE doc_type = 'PURRET' AND doc_id = ? ORDER BY id`
        ).all(b.id)
        const settleRaw = resolvedSettlements.get(b.id) || null
        const settle = settleRaw
          ? (({ preservedLedgerId: _pid, ...rest }) => rest)(settleRaw)
          : null
        const changed = b.id === id || b.needs_reconcile ||
          JSON.stringify(b) !== JSON.stringify(after) ||
          JSON.stringify(beforeLedger) !== JSON.stringify(afterLedger)
        if (changed) {
          const attrNote = attrNotesByRet.get(b.id)
          const baseReason = b.id === id
            ? 'Reconcile historical counted purchase return'
            : `Reconcile historical counted purchase return (with ${target.return_no})`
          const auditBefore = { ...b, ledger_entries: beforeLedger }
          const auditAfter = {
            ...after,
            ...(settle ? { settlement: settle } : {}),
            ledger_entries: afterLedger,
          }
          require('./audit.cjs').recordStrict(db, {
            actor: actor.username,
            operation: 'reconcile',
            entity: 'purchase_return',
            entity_id: b.id,
            business_date: b.return_date,
            reason: attrNote ? `${baseReason} (${attrNote})` : baseReason,
            before: auditBefore,
            after: auditAfter,
          })
        }
      }
      const targetAfter = afterById.get(id)
      const publicSettlements = {}
      for (const [k, v] of resolvedSettlements.entries()) {
        const { preservedLedgerId: _pid, ...rest } = v
        publicSettlements[k] = rest
      }
      return {
        id,
        return_no: target.return_no,
        before: target,
        after: targetAfter,
        needs_reconcile: targetAfter.needs_reconcile,
        reconciled_ids: seqIds,
        settlements: publicSettlements,
      }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const head = db.prepare(`SELECT return_date FROM purchase_return WHERE id = ?`).get(id)
      if (head?.return_date) doclock.assertOpen(head.return_date)
      const ledgerDates = db.prepare(
        `SELECT DISTINCT entry_date FROM ledger_entry WHERE doc_type = 'PURRET' AND doc_id = ?`
      ).all(id)
      for (const r of ledgerDates) doclock.assertOpen(r.entry_date)
      clearPostings(db, 'PURRET', id)
      db.prepare(`DELETE FROM purchase_return WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

function savePurchaseReturn(p, { reconciling = false, simSeqIds = null, simPrevious = null, cashSettlement = null } = {}) {
  const db = get()
  const tx = db.transaction(() => {
    const h = p.head || {}
    if ((p.items || []).some(r => num(r.qty) < 0 || num(r.net_wt) < 0 || num(r.gross_wt) < 0 || num(r.stone_wt) < 0)) {
      throw new Error('Quantities and weights on a return cannot be negative.')
    }
    const origPur = h.against_purchase_id
      ? db.prepare(`SELECT * FROM purchase WHERE id = ?`).get(h.against_purchase_id)
      : null
    const origMetal = origPur?.metal || null
    const origLines = h.against_purchase_id
      ? db.prepare(`SELECT * FROM purchase_item WHERE purchase_id = ? ORDER BY line_no`).all(h.against_purchase_id)
      : []
    const rawPrevious = h.against_purchase_id
      ? db.prepare(`SELECT ri.*, r.return_no FROM purchase_return_item ri JOIN purchase_return r ON r.id = ri.return_id
          WHERE r.against_purchase_id = ? AND r.id != ?`).all(h.against_purchase_id, h.id || 0)
      : []
    const previous = simSeqIds
      ? [...rawPrevious.filter((r) => !simSeqIds.has(r.return_id)), ...(simPrevious || [])]
      : rawPrevious
    const byIdentity = (r, s) => (r.item_id != null ? s.item_id === r.item_id : !s.item_id && s.item_name === r.item_name)
    const origFor = (r) => num(r.purchase_line_no) > 0
      ? origLines.filter(s => s.line_no === num(r.purchase_line_no) && s.direction !== 'OUT')
      : origLines.filter(s => s.direction !== 'OUT' && byIdentity(r, s))
    const usedOrig = new Set()
    const sameRetUsed = new Map()

    const lines = (p.items || []).map((raw, i) => {
      const is_loose = isNonMetalLooseItem(db, raw.item_id) ? 1 : 0
      const is_counted_metal = isCountedMetalItem(db, raw.item_id) ? 1 : 0
      let l = { ...raw, is_loose, is_counted_metal }
      let sameOrigId = null
      if (is_counted_metal) {
        const pieces = num(l.qty)
        if (!(pieces > 0) || Math.abs(pieces - Math.round(pieces)) > 1e-9) {
          throw new Error(`Line ${i + 1}: enter how many pieces are going back (whole pieces).`)
        }
        if (h.against_purchase_id) {
          const candidates = origFor(l)
          if (candidates.length !== 1 || (!reconciling && usedOrig.has(candidates[0]?.id))) {
            throw new Error(`Line ${i + 1}: cannot match this item to one line on the original purchase — pick the line from the purchase.`)
          }
          const orig = candidates[0]
          usedOrig.add(orig.id)
          sameOrigId = orig.id
          const prior = [
            ...previous.filter(r => { const f = origFor(r); return f.length === 1 && f[0].id === orig.id }),
            ...(sameRetUsed.get(orig.id) || []),
          ]
          if (!reconciling) {
            const ambiguousPrior = previous.filter((r) => {
              const f = origFor(r)
              return f.length > 1 && f.some((s) => s.id === orig.id)
            })
            if (ambiguousPrior.length > 0) {
              const blockedNo = ambiguousPrior[0].return_no || `#${ambiguousPrior[0].return_id}`
              throw new Error(
                `Line ${i + 1}: earlier return ${blockedNo} matches multiple lines of ` +
                `${orig.item_name || 'this item'} on this purchase. Resolve and reconcile the earlier return as owner before returning any more pieces.`
              )
            }
            const priorRetIds = [...new Set(prior.map((r) => r.return_id).filter(Boolean))]
            const blockedNo = priorRetIds
              .map((rid) => purchaseReturn.read({ id: rid }))
              .find((pr) => pr && pr.needs_reconcile)?.return_no
            if (blockedNo) {
              throw new Error(
                `Line ${i + 1}: earlier return ${blockedNo} on this purchase needs reconciliation first. ` +
                `Reconcile the earlier purchase return as owner before returning any more pieces.`
              )
            }
          }
          const sumPrior = (f) => prior.reduce((n, r) => n + num(r[f]), 0)
          const origQty = num(orig.qty), origNet = num(orig.net_wt)
          if (origQty > 0 && origNet > 0) {
            const cumPieces = pieces + sumPrior('qty')
            if (cumPieces > origQty + 0.000001) {
              throw new Error(`Line ${i + 1}: the quantity exceeds what remains from the purchase.`)
            }
            const k = cumPieces / origQty
            const origFine = calc.fineWeight(origNet, orig.purity)
            const gross_wt = calc.r3(Math.max(0, calc.r3(num(orig.gross_wt) * k) - sumPrior('gross_wt')))
            const stone_wt = calc.r3(Math.max(0, calc.r3(num(orig.stone_wt) * k) - sumPrior('stone_wt')))
            const net_wt = calc.r3(Math.max(0, calc.r3(origNet * k) - sumPrior('net_wt')))
            if (gross_wt <= 0 || net_wt <= 0) {
              throw new Error(
                `Line ${i + 1}: previous return(s) on this purchase already used all ${origNet} g of weight. ` +
                `Reconcile the earlier purchase return as owner before returning the remaining ${pieces} pc(s).`
              )
            }
            l = {
              ...l,
              item_id: orig.item_id,
              item_name: orig.item_name,
              purchase_line_no: orig.line_no,
              qty: pieces,
              gross_wt,
              stone_wt,
              net_wt,
              purity: num(orig.purity),
              wastage_pct: num(orig.wastage_pct),
              rate_per_gm: num(l.rate_per_gm) > 0 ? num(l.rate_per_gm) : num(orig.rate),
              counted_fine: calc.r3(Math.max(0, calc.r3(origFine * k) - sumPrior('final_wt'))),
            }
          }
        } else if (!(num(l.gross_wt) > 0)) {
          throw new Error(`Line ${i + 1}: enter both pieces and weight for this item.`)
        }
      } else if (h.against_purchase_id && l.wastage_pct == null) {
        const candidates = origFor(l)
        if (candidates.length === 1) {
          l = { ...l, wastage_pct: num(candidates[0].wastage_pct) }
        }
      }
      const built = purchaseReturnLine(l, origMetal || h.metal)
      if (sameOrigId != null) {
        if (!sameRetUsed.has(sameOrigId)) sameRetUsed.set(sameOrigId, [])
        sameRetUsed.get(sameOrigId).push(built)
      }
      return built
    })

    const goods_amount = calc.r2(lines.reduce((s, l) => s + num(l.total_amount), 0))
    const bill_amount = goods_amount
    const gst_pct = num(h.gst_pct)
    const gst_amount = calc.r2(bill_amount * (gst_pct / 100))
    const total_amount = calc.r2(bill_amount + gst_amount)
    if (p.quoteOnly) {
      return {
        lines: lines.map((l) => ({
          item_id: l.item_id ?? null,
          item_name: l.item_name,
          purchase_line_no: num(l.purchase_line_no) || null,
          qty: num(l.qty),
          gross_wt: calc.r3(num(l.gross_wt)),
          stone_wt: calc.r3(num(l.stone_wt)),
          net_wt: calc.r3(num(l.net_wt)),
          purity: num(l.purity),
          wastage_pct: num(l.wastage_pct),
          fine_wt: num(l.final_wt),
          rate_per_gm: num(l.rate_per_gm),
          goods: num(l.total_amount),
        })),
        metal: origMetal || h.metal || 'Gold',
        goods_amount,
        gst_pct,
        gst_amount,
        bill_amount,
        total_amount,
        fine_out: calc.r3(lines.reduce((s, l) => s + num(l.final_wt), 0)),
      }
    }
    const received_amount = Math.max(0, num(h.received_amount))
    const allowCashReconcile = !!(
      reconciling &&
      !h.party_id &&
      cashSettlement &&
      (cashSettlement.mode === 'CASH' || cashSettlement.mode === 'BANK')
    )
    // Same rule as the purchase: a debit note needs a supplier's khata to sit on,
    // unless an owner reconciliation is recording an audited cash/bank settlement.
    if (!h.party_id && Math.abs(total_amount - received_amount) >= 0.005 && !allowCashReconcile) {
      throw new Error(
        `This return is worth ₹${total_amount.toFixed(2)}. Select the supplier to put it on ` +
        'their khata, or take the full amount back now.'
      )
    }

    let id = h.id
    let return_no = h.return_no
    const lotsOk = id ? guardLooseLots(db, 'PURRET', id) : () => {}
    if (id) {
      const preserveLedgerIds = allowCashReconcile && cashSettlement.preservedLedgerId
        ? new Set([cashSettlement.preservedLedgerId])
        : null
      clearPostings(db, 'PURRET', id, { preserveLedgerIds })
      db.prepare(`DELETE FROM purchase_return_item WHERE return_id = ?`).run(id)
    } else {
      return_no = nextDocNo('PURRET', h.prefix || 'PR')
    }

    // The returned metal follows the original purchase's metal; failing that,
    // whatever the caller passed, else Gold.
    const row = {
      manual_no: '', party_name: '', against_purchase_id: null, against_invoice_no: '',
      reason: '', ...h, metal: origMetal || h.metal || 'Gold',
      prefix: h.prefix || 'PR', return_no,
      return_date: h.return_date || today(),
      goods_amount, gst_pct, gst_amount, bill_amount, total_amount, received_amount,
    }

    if (id) {
      db.prepare(
        `UPDATE purchase_return SET manual_no=@manual_no, return_date=@return_date,
         party_id=@party_id, party_name=@party_name, metal=@metal,
         against_purchase_id=@against_purchase_id,
         against_invoice_no=@against_invoice_no, reason=@reason, goods_amount=@goods_amount,
         gst_pct=@gst_pct, gst_amount=@gst_amount, bill_amount=@bill_amount,
         total_amount=@total_amount, received_amount=@received_amount WHERE id=@id`
      ).run(row)
    } else {
      id = db.prepare(
        `INSERT INTO purchase_return (prefix, return_no, manual_no, return_date, party_id,
         party_name, metal, against_purchase_id, against_invoice_no, reason, goods_amount,
         gst_pct, gst_amount, bill_amount, total_amount, received_amount)
         VALUES (@prefix,@return_no,@manual_no,@return_date,@party_id,@party_name,@metal,
         @against_purchase_id,@against_invoice_no,@reason,@goods_amount,@gst_pct,
         @gst_amount,@bill_amount,@total_amount,@received_amount)`
      ).run(row).lastInsertRowid
    }

    const insItem = db.prepare(
      `INSERT INTO purchase_return_item (return_id, line_no, item_id, item_name, qty, gross_wt,
       stone_wt, net_wt, purity, final_wt, rate_per_gm, total_amount, purchase_line_no)
       VALUES (@return_id,@line_no,@item_id,@item_name,@qty,@gross_wt,@stone_wt,@net_wt,@purity,
       @final_wt,@rate_per_gm,@total_amount,@purchase_line_no)`
    )
    let fineOut = 0
    lines.forEach((l, i) => {
      insItem.run({
        item_id: null, item_name: '', qty: 0, gross_wt: 0, stone_wt: 0, purity: 0,
        rate_per_gm: 0, ...l, return_id: id, line_no: i + 1,
        purchase_line_no: num(l.purchase_line_no) || null,
      })
      // Beads going back to the supplier leave the lot by weight. There is no
      // tag to retire, so this row IS the stock movement — and the shop cannot
      // send back more than it is holding.
      if (isLooseItem(db, l.item_id)) {
        const onHand = looseOnHand(db, l.item_id)
        if (num(l.gross_wt) > onHand) {
          throw new Error(
            `Line ${i + 1}: only ${onHand} g of ${l.item_name || 'this item'} is in stock — ` +
            `the return sends back ${num(l.gross_wt)} g.`
          )
        }
        postItemStock(db, {
          item_id: l.item_id, gross_wt: num(l.gross_wt), qty: num(l.qty),
          rate: num(l.rate_per_gm), amount: num(l.total_amount),
          doc_type: 'PURRET', doc_id: id, doc_no: return_no, direction: 'OUT',
          entry_date: row.return_date,
        })
        postCountedMetalStock(db, { ...l, counted_fine: l.final_wt, doc_type: 'PURRET', doc_id: id, doc_no: return_no,
          direction: 'OUT', entry_date: row.return_date })
      }
      fineOut += num(l.final_wt)
    })

    // Stock: untagged metal leaves the untagged pool. Loose beads have no metal
    // and counted-metal lots are already posted to the tagged bucket above.
    const metalLines = lines.filter((l) => !l.is_loose && !l.is_counted_metal)
    const untaggedFineOut = calc.r3(metalLines.reduce((s, l) => s + num(l.final_wt), 0))
    if (untaggedFineOut > 0) {
      db.prepare(
        `INSERT INTO loose_stock (metal, gross_wt, net_wt, fine_wt, doc_type, doc_id, doc_no,
         direction, entry_date) VALUES (?,?,?,?,'PURRET',?,?,'OUT',?)`
      ).run(
        row.metal,
        calc.r3(metalLines.reduce((s, l) => s + num(l.gross_wt), 0)),
        calc.r3(metalLines.reduce((s, l) => s + num(l.net_wt), 0)),
        untaggedFineOut, id, return_no, row.return_date
      )
    }

    if (row.party_id) {
      // Money: we owe the supplier less.
      if (total_amount !== 0) {
        postLedger(db, {
          entry_date: row.return_date, party_id: row.party_id, doc_type: 'PURRET',
          doc_id: id, doc_no: return_no, manual_no: row.manual_no,
          particulars: 'Purchase Return', debit: total_amount,
        })
      }
      if (received_amount > 0) {
        postLedger(db, {
          entry_date: row.return_date, party_id: row.party_id, doc_type: 'PURRET',
          doc_id: id, doc_no: return_no, particulars: 'Cash Account', credit: received_amount,
        })
      }
      // Metal: it went back to them.
      if (fineOut > 0) {
        db.prepare(
          `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
           particulars, fine_in, fine_out) VALUES (?,?,?,'PURRET',?,?,?,0,?)`
        ).run(row.return_date, row.party_id, row.metal, id, return_no, 'Purchase Return', calc.r3(fineOut))
      }
    }
    if (received_amount > 0) {
      postLedger(db, {
        entry_date: row.return_date, account_id: accountIdByName(db, 'Cash Account'),
        doc_type: 'PURRET', doc_id: id, doc_no: return_no,
        particulars: row.party_name || 'Purchase Return', debit: received_amount,
      })
    }
    if (allowCashReconcile && Math.abs(calc.r2(received_amount - total_amount)) >= 0.005 && !cashSettlement.preservedLedgerId) {
      const diff = calc.r2(received_amount - total_amount)
      const settleAcc = cashSettlement.mode === 'BANK' ? 'Bank Account' : 'Cash Account'
      const settleDate = cashSettlement.settlement_date || row.return_date
      postLedger(db, {
        entry_date: settleDate,
        account_id: accountIdByName(db, settleAcc),
        doc_type: 'PURRET',
        doc_id: id,
        doc_no: return_no,
        particulars: diff > 0
          ? 'Purchase Return Reconcile Refund'
          : 'Purchase Return Reconcile Receipt',
        debit: diff < 0 ? calc.r2(-diff) : 0,
        credit: diff > 0 ? diff : 0,
      })
    }

    lotsOk()
    return { id, return_no }
  })
  return tx()
}

/* ─────────────────────── Stock Cash Settlement (SO) ───────────────────────
   Converts a party's METAL balance into a MONEY balance, or the reverse. Without
   it a fine-weight balance can never be closed out — you could owe a supplier
   100 g forever with no document that turns it into rupees.

   Metal moves one way and money the other, always:
     OUT — metal leaves us for the party  → they owe us less metal, we owe money
     IN  — metal comes to us              → we owe less metal, they owe us money

   It settles the ACCOUNT, not the shelf. The metal itself moved earlier on a
   purchase, sale or refining document, so physical stock is untouched here. */

const stockSettlement = {
  list: ({ partyId, from, to } = {}) => {
    const clauses = []
    if (partyId) clauses.push(`party_id = @partyId`)
    if (from) clauses.push(`settle_date >= @from`)
    if (to) clauses.push(`settle_date <= @to`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(`SELECT * FROM stock_settlement ${where}
                ORDER BY settle_date DESC, id DESC LIMIT 500`)
      .all({ partyId: partyId ?? 0, from: from ?? '', to: to ?? '' })
  },

  read: ({ id }) => get().prepare(`SELECT * FROM stock_settlement WHERE id = ?`).get(id),

  save: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      let id = p.id
      let settle_no = p.settle_no
      if (id) clearPostings(db, 'SETTLE', id)
      else settle_no = nextDocNo('SETTLE', p.prefix || 'SO')

      const fine_wt = Math.max(0, num(p.fine_wt))
      const rate_per_gm = Math.max(0, num(p.rate_per_gm))
      const making_amount = Math.max(0, num(p.making_amount))
      const amount = calc.r2(fine_wt * rate_per_gm + making_amount)
      const gst_pct = Math.max(0, num(p.gst_pct))
      const gst_amount = calc.r2(amount * (gst_pct / 100))
      const bill_amount = calc.r2(amount + gst_amount)

      const row = {
        manual_no: '', narration: '', party_name: '', metal: 'Gold', ...p,
        prefix: p.prefix || 'SO', settle_no,
        settle_date: p.settle_date || today(),
        direction: p.direction === 'IN' ? 'IN' : 'OUT',
        fine_wt, rate_per_gm, making_amount, amount,
        gst_pct, gst_amount, bill_amount,
        paid_amount: Math.max(0, num(p.paid_amount)),
      }

      if (id) {
        db.prepare(
          `UPDATE stock_settlement SET manual_no=@manual_no, settle_date=@settle_date,
           party_id=@party_id, party_name=@party_name, metal=@metal, direction=@direction,
           fine_wt=@fine_wt, rate_per_gm=@rate_per_gm, making_amount=@making_amount,
           amount=@amount, gst_pct=@gst_pct, gst_amount=@gst_amount, bill_amount=@bill_amount,
           paid_amount=@paid_amount, narration=@narration WHERE id=@id`
        ).run(row)
      } else {
        id = db.prepare(
          `INSERT INTO stock_settlement (prefix, settle_no, manual_no, settle_date, party_id,
           party_name, metal, direction, fine_wt, rate_per_gm, making_amount, amount,
           gst_pct, gst_amount, bill_amount, paid_amount, narration)
           VALUES (@prefix,@settle_no,@manual_no,@settle_date,@party_id,@party_name,@metal,
           @direction,@fine_wt,@rate_per_gm,@making_amount,@amount,@gst_pct,@gst_amount,
           @bill_amount,@paid_amount,@narration)`
        ).run(row).lastInsertRowid
      }

      const isOut = row.direction === 'OUT'
      if (row.party_id) {
        // Metal: OUT means we handed it over, which is a debit in fine weight.
        if (fine_wt > 0) {
          db.prepare(
            `INSERT INTO metal_entry (entry_date, party_id, metal, doc_type, doc_id, doc_no,
             particulars, fine_in, fine_out) VALUES (?,?,?, 'SETTLE',?,?,?,?,?)`
          ).run(row.settle_date, row.party_id, row.metal, id, settle_no,
                'Stock Cash Settlement', isOut ? 0 : fine_wt, isOut ? fine_wt : 0)
        }
        // Money moves the opposite way to the metal.
        if (bill_amount !== 0) {
          postLedger(db, {
            entry_date: row.settle_date, party_id: row.party_id, doc_type: 'SETTLE',
            doc_id: id, doc_no: settle_no, manual_no: row.manual_no,
            particulars: 'Stock Cash Settlement',
            debit: isOut ? 0 : bill_amount,
            credit: isOut ? bill_amount : 0,
          })
        }
        if (row.paid_amount > 0) {
          postLedger(db, {
            entry_date: row.settle_date, party_id: row.party_id, doc_type: 'SETTLE',
            doc_id: id, doc_no: settle_no, particulars: 'Cash Account',
            debit: isOut ? row.paid_amount : 0,
            credit: isOut ? 0 : row.paid_amount,
          })
        }
      }
      if (row.paid_amount > 0) {
        postLedger(db, {
          entry_date: row.settle_date, account_id: accountIdByName(db, 'Cash Account'),
          doc_type: 'SETTLE', doc_id: id, doc_no: settle_no,
          particulars: row.party_name || 'Stock Cash Settlement',
          debit: isOut ? 0 : row.paid_amount,
          credit: isOut ? row.paid_amount : 0,
        })
      }

      return { id, settle_no }
    })
    return tx()
  },

  remove: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const before = db.prepare(`SELECT prefix, settle_no, settle_date, direction, gst_amount FROM stock_settlement WHERE id=?`).get(id)
      clearPostings(db, 'SETTLE', id)
      db.prepare(`DELETE FROM stock_settlement WHERE id = ?`).run(id)
      if (before?.direction === 'IN' && before.gst_amount > 0) require('./audit.cjs').recordStrict(db, {
        actor: require('./auth.cjs').session.get()?.username, entity: 'stock_settlement', entity_id: id,
        operation: 'remove', business_date: before.settle_date, before,
      })
      return true
    })
    return tx()
  },
}

/* ───────────────────────────── Gold Saving Scheme ─────────────────────────────
   A member pays a fixed amount for N periods; the shop adds a bonus period at
   maturity. Deposits are a liability, so they post to the "Gold Saving Scheme"
   account rather than the member's trading khata.

     amount after maturity = monthly × paying_periods + maturity_bonus
     (video: 20 × 11 + 1000 = 1220)

   Four scheme types differ in *what the member accumulates*:

     On Amount    fixed rupees in, rupee balance out.
     On Making    fixed rupees in, rupee balance out, plus a making-charge
                  waiver at redemption instead of a rupee bonus.
     On Weight    fixed rupees in, converted to grams at the rate on the day of
                  payment — the balance is grams, so the member is hedged.
     Weight Wise  fixed grams in; the member pays what those grams cost that
                  day, so the rupees vary and the grams do not.

   Balances are DERIVED from the received instalments (see `balance` below)
   rather than kept as a running total, so undoing or deleting a receipt
   self-corrects with nothing to reverse.                                       */

const GSS_TYPES = ['On Amount', 'On Making', 'On Weight', 'Weight Wise']
/** True when the scheme accrues grams rather than rupees. */
const isWeightScheme = (t) => t === 'On Weight' || t === 'Weight Wise'

/** Add whole months to a yyyy-mm-dd date, clamping to the end of short months. */
function addMonths(iso, n) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  const total = (m - 1) + n
  const ny = y + Math.floor(total / 12)
  const nm = (total % 12 + 12) % 12
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate()
  const nd = Math.min(d, last)
  const p = (x) => String(x).padStart(2, '0')
  return `${ny}-${p(nm + 1)}-${p(nd)}`
}

/** Add n periods of the scheme's unit (Days / Months / Years) to a date. */
function addPeriods(iso, n, unit) {
  if (unit === 'Years') return addMonths(iso, n * 12)
  if (unit !== 'Days') return addMonths(iso, n)
  const t = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

const gss = {
  /* ── Scheme templates ── */
  schemes: () => get().prepare(`SELECT * FROM gss_scheme ORDER BY code`).all(),

  types: () => GSS_TYPES.slice(),

  saveScheme: (p) => {
    const db = get()
    const row = {
      scheme_type: 'On Amount', period_unit: 'Months', total_periods: 12,
      paying_periods: 11, bonus_periods: 1, monthly_amount: 0, maturity_bonus: 0,
      metal: 'Gold', monthly_weight: 0, bonus_weight: 0, making_disc_pct: 0,
      ...p,
    }
    if (!GSS_TYPES.includes(row.scheme_type)) throw new Error('Unknown scheme type')
    if (!['Days', 'Months', 'Years'].includes(row.period_unit)) row.period_unit = 'Months'
    if (row.id) {
      db.prepare(
        `UPDATE gss_scheme SET name=@name, scheme_type=@scheme_type, period_unit=@period_unit,
         total_periods=@total_periods, paying_periods=@paying_periods, bonus_periods=@bonus_periods,
         monthly_amount=@monthly_amount, maturity_bonus=@maturity_bonus, metal=@metal,
         monthly_weight=@monthly_weight, bonus_weight=@bonus_weight,
         making_disc_pct=@making_disc_pct WHERE id=@id`
      ).run(row)
      return row.id
    }
    if (!row.code) {
      const n = db.prepare(`SELECT COUNT(*) c FROM gss_scheme`).get().c
      row.code = `GSS${n + 1}`
    }
    return db
      .prepare(
        `INSERT INTO gss_scheme (code, name, scheme_type, period_unit, total_periods,
         paying_periods, bonus_periods, monthly_amount, maturity_bonus, metal,
         monthly_weight, bonus_weight, making_disc_pct)
         VALUES (@code,@name,@scheme_type,@period_unit,@total_periods,@paying_periods,
         @bonus_periods,@monthly_amount,@maturity_bonus,@metal,@monthly_weight,
         @bonus_weight,@making_disc_pct)`
      )
      .run(row).lastInsertRowid
  },

  removeScheme: ({ id }) => {
    const db = get()
    const used = db.prepare(`SELECT COUNT(*) c FROM gss_account WHERE scheme_id = ?`).get(id).c
    if (used) throw new Error('Cannot delete: members are enrolled in this scheme.')
    db.prepare(`DELETE FROM gss_scheme WHERE id = ?`).run(id)
    return true
  },

  /* ── Member accounts ── */
  accounts: ({ search, closed, party_id } = {}) => {
    const clauses = []
    if (search) clauses.push(`(a.gs_no LIKE '%'||@search||'%' OR p.name LIKE '%'||@search||'%')`)
    if (closed === 0 || closed === 1) clauses.push(`a.closed = @closed`)
    if (party_id) clauses.push(`a.party_id = @party_id`)
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    return get()
      .prepare(
        `SELECT a.*, p.name AS party_name, p.mobile, s.name AS scheme_name, s.code AS scheme_code,
           (SELECT COALESCE(SUM(r.amount),0) FROM gss_receipt r
             WHERE r.gss_id = a.id AND r.status = 'RECEIVED') AS paid_amount,
           (SELECT COALESCE(SUM(r.weight),0) FROM gss_receipt r
             WHERE r.gss_id = a.id AND r.status = 'RECEIVED') AS paid_weight,
           (SELECT COUNT(*) FROM gss_receipt r
             WHERE r.gss_id = a.id AND r.status = 'RECEIVED') AS paid_count,
           (SELECT COUNT(*) FROM gss_receipt r
             WHERE r.gss_id = a.id AND r.status = 'PENDING' AND r.due_date <= date('now','localtime')) AS overdue_count
         FROM gss_account a
         JOIN party p ON p.id = a.party_id
         JOIN gss_scheme s ON s.id = a.scheme_id
         ${where} ORDER BY a.id DESC`
      )
      .all({ search: search ?? '', closed: closed ?? -1, party_id: party_id ?? 0 })
  },

  readAccount: ({ id }) => {
    const db = get()
    const a = db
      .prepare(
        `SELECT a.*, p.name AS party_name, p.mobile, s.name AS scheme_name, s.code AS scheme_code
         FROM gss_account a JOIN party p ON p.id = a.party_id
         JOIN gss_scheme s ON s.id = a.scheme_id WHERE a.id = ?`
      )
      .get(id)
    if (!a) return null
    a.receipts = db
      .prepare(`SELECT * FROM gss_receipt WHERE gss_id = ? ORDER BY due_date, id`)
      .all(id)
    const paid = a.receipts.filter((r) => r.status === 'RECEIVED')
    a.paid_amount = calc.r2(paid.reduce((s, r) => s + num(r.amount), 0))
    a.paid_weight = calc.r3(paid.reduce((s, r) => s + num(r.weight), 0))
    a.weighted = isWeightScheme(a.scheme_type)
    a.expected_amount = a.scheme_type === 'Weight Wise'
      ? 0 : calc.r2(num(a.monthly_amount) * num(a.paying_periods))
    a.expected_weight = a.scheme_type === 'Weight Wise'
      ? calc.r3(num(a.monthly_weight) * num(a.paying_periods)) : 0
    a.maturity_value = calc.r2(a.expected_amount + num(a.maturity_bonus))
    a.maturity_weight = a.weighted
      ? calc.r3(a.expected_weight + num(a.bonus_weight)) : 0
    Object.assign(a, gss.balance({ id }))
    return a
  },

  /**
   * What the member can actually spend, derived from the received instalments
   * rather than a stored total — so undoing a receipt or deleting the account
   * self-corrects with nothing to reverse.
   *
   * The shop's benefit only counts once the account has matured and every
   * paying instalment is in; a member who stops halfway gets back what they
   * put in, not the bonus they did not earn.
   */
  balance: ({ id, as_of, rate, exclude_sale_id } = {}) => {
    const db = get()
    const a = db.prepare(`SELECT * FROM gss_account WHERE id = ?`).get(id)
    if (!a) return null
    const paid = db
      .prepare(
        `SELECT COALESCE(SUM(amount),0) amt, COALESCE(SUM(weight),0) wt, COUNT(*) n
         FROM gss_receipt WHERE gss_id = ? AND status = 'RECEIVED'`
      )
      .get(id)
    // What earlier bills already took out. Excluding the bill being edited keeps
    // a re-save from double-counting its own previous redemption.
    const spent = db
      .prepare(
        `SELECT COALESCE(SUM(gss_amount + gss_return),0) amt, COALESCE(SUM(gss_weight),0) wt
         FROM sale WHERE gss_id = ? AND id <> ?`
      )
      .get(id, exclude_sale_id ?? -1)

    const weighted = isWeightScheme(a.scheme_type)
    const on = as_of || today()
    const complete = num(paid.n) >= num(a.paying_periods)
    const matured = complete && on >= a.maturity_date
    const benefit_amount = matured && !weighted ? num(a.maturity_bonus) : 0
    const benefit_weight = matured && weighted ? num(a.bonus_weight) : 0

    const balance_amount = calc.r2(num(paid.amt) + benefit_amount - num(spent.amt))
    const balance_weight = calc.r3(num(paid.wt) + benefit_weight - num(spent.wt))
    // A gram balance is only worth rupees at a rate. Callers that know today's
    // rate pass it in; those that do not get 0 and must ask before redeeming.
    const redeem_value = weighted
      ? calc.r2(balance_weight * num(rate))
      : balance_amount

    return {
      scheme_type: a.scheme_type, metal: a.metal, weighted,
      paid_count: num(paid.n), paying_periods: num(a.paying_periods),
      paid_amount: calc.r2(paid.amt), paid_weight: calc.r3(paid.wt),
      benefit_amount, benefit_weight, complete, matured,
      spent_amount: calc.r2(spent.amt), spent_weight: calc.r3(spent.wt),
      making_disc_pct: a.scheme_type === 'On Making' && matured ? num(a.making_disc_pct) : 0,
      balance_amount, balance_weight, redeem_value,
      closed: !!a.closed, maturity_date: a.maturity_date,
    }
  },

  /** Enrol a member and generate the full instalment schedule. */
  assign: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const scheme = db.prepare(`SELECT * FROM gss_scheme WHERE id = ?`).get(p.scheme_id)
      if (!scheme) throw new Error('Select a scheme')
      if (!p.party_id) throw new Error('Select a customer')

      const start_date = p.start_date || today()
      const duration = num(p.duration) || scheme.total_periods
      const paying = num(p.paying_periods) || scheme.paying_periods
      const monthly = num(p.monthly_amount) || scheme.monthly_amount
      const bonus = p.maturity_bonus != null ? num(p.maturity_bonus) : num(scheme.maturity_bonus)
      // The scheme's terms are frozen onto the account: editing the template
      // later must not rewrite what an existing member signed up for.
      const scheme_type = p.scheme_type || scheme.scheme_type || 'On Amount'
      const period_unit = p.period_unit || scheme.period_unit || 'Months'
      const weighted = isWeightScheme(scheme_type)
      const monthly_weight = p.monthly_weight != null ? num(p.monthly_weight) : num(scheme.monthly_weight)
      const bonus_weight = p.bonus_weight != null ? num(p.bonus_weight) : num(scheme.bonus_weight)

      if (scheme_type === 'Weight Wise' && monthly_weight <= 0) {
        throw new Error('A Weight Wise scheme needs grams per instalment')
      }

      const row = {
        manual_no: '', remarks: '', interest: 0, ...p,
        gs_no: p.gs_no || nextDocNo('GSS', 'GS'),
        scheme_id: scheme.id,
        start_date,
        maturity_date: p.maturity_date || addPeriods(start_date, duration, period_unit),
        duration, paying_periods: paying,
        monthly_amount: monthly, maturity_bonus: bonus,
        closed: 0,
        scheme_type, period_unit,
        metal: p.metal || scheme.metal || 'Gold',
        monthly_weight, bonus_weight,
        making_disc_pct: p.making_disc_pct != null
          ? num(p.making_disc_pct) : num(scheme.making_disc_pct),
      }

      const id = db
        .prepare(
          `INSERT INTO gss_account (gs_no, manual_no, scheme_id, party_id, start_date,
           maturity_date, duration, paying_periods, interest, monthly_amount, maturity_bonus,
           remarks, closed, scheme_type, period_unit, metal, monthly_weight, bonus_weight,
           making_disc_pct)
           VALUES (@gs_no,@manual_no,@scheme_id,@party_id,@start_date,@maturity_date,@duration,
           @paying_periods,@interest,@monthly_amount,@maturity_bonus,@remarks,@closed,
           @scheme_type,@period_unit,@metal,@monthly_weight,@bonus_weight,@making_disc_pct)`
        )
        .run(row).lastInsertRowid

      // Instalment schedule: `paying` rows one period apart, then the shop's
      // bonus row(s). A Weight Wise row carries grams and no rupees — what it
      // will cost is not knowable until the day it is paid.
      const ins = db.prepare(
        `INSERT INTO gss_receipt (gss_id, receipt_no, due_date, amount, weight, status)
         VALUES (?,?,?,?,?,?)`
      )
      for (let i = 0; i < duration; i++) {
        const isBonus = i >= paying
        const amount = isBonus
          ? (weighted ? 0 : bonus)
          : (scheme_type === 'Weight Wise' ? 0 : monthly)
        const weight = isBonus
          ? (weighted ? bonus_weight : 0)
          : (scheme_type === 'Weight Wise' ? monthly_weight : 0)
        ins.run(
          id, String(i + 1), addPeriods(start_date, i, period_unit),
          amount, weight,
          isBonus ? 'INTEREST' : 'PENDING'
        )
      }
      return { id, gs_no: row.gs_no }
    })
    return tx()
  },

  /** Record money against one scheduled instalment. */
  receive: (p) => {
    const db = get()
    const tx = db.transaction(() => {
      const r = db.prepare(`SELECT * FROM gss_receipt WHERE id = ?`).get(p.receipt_id)
      if (!r) throw new Error('Instalment not found')
      if (r.status === 'RECEIVED') throw new Error('This instalment is already received')
      // The maturity row is the shop's own contribution — the member never pays it.
      if (r.status === 'INTEREST') {
        throw new Error('That row is the shop benefit at maturity, not a member instalment.')
      }

      const acct = db.prepare(`SELECT * FROM gss_account WHERE id = ?`).get(r.gss_id)
      const party = db.prepare(`SELECT name FROM party WHERE id = ?`).get(acct.party_id)
      const receipt_no = nextDocNo('GSSRCT', 'GR')
      const received_date = p.received_date || today()

      // Weight schemes convert between rupees and grams at the rate on the day
      // the instalment is paid. Which side is fixed depends on the type: On
      // Weight fixes the rupees, Weight Wise fixes the grams.
      const rate = num(p.rate)
      let amount = num(p.amount) || num(r.amount)
      let weight = 0
      if (isWeightScheme(acct.scheme_type)) {
        if (rate <= 0) throw new Error(`Enter the ${acct.metal || 'Gold'} rate per gram for this instalment`)
        if (acct.scheme_type === 'Weight Wise') {
          weight = num(p.weight) || num(r.weight) || num(acct.monthly_weight)
          if (weight <= 0) throw new Error('Enter the grams for this instalment')
          amount = calc.r2(weight * rate)
        } else {
          if (amount <= 0) throw new Error('Enter the amount for this instalment')
          weight = calc.r3(amount / rate)
        }
      }
      // A negative instalment would take cash out of the drawer and off the
      // member's balance while reading as a receipt.
      if (!(amount > 0)) throw new Error('Enter the amount for this instalment')

      db.prepare(
        `UPDATE gss_receipt SET receipt_no=?, manual_no=?, received_date=?, amount=?,
         weight=?, rate=?, payment_type=?, bank_name=?, ref_no=?, status='RECEIVED' WHERE id=?`
      ).run(receipt_no, p.manual_no || '', received_date, amount, weight, rate,
            p.payment_type || 'Cash', p.bank_name || '', p.ref_no || '', r.id)

      postLedger(db, {
        entry_date: received_date, account_id: accountIdByName(db, 'Gold Saving Scheme'),
        doc_type: 'GSS', doc_id: r.id, doc_no: receipt_no,
        particulars: `${party?.name ?? ''} — ${acct.gs_no}`, credit: amount,
      })
      postLedger(db, {
        entry_date: received_date,
        account_id: moneyAccountFor(db, p.payment_type),
        doc_type: 'GSS', doc_id: r.id, doc_no: receipt_no,
        particulars: `GSS ${acct.gs_no}`, debit: amount,
      })

      return { receipt_no }
    })
    return tx()
  },

  /** Undo a received instalment. */
  unreceive: ({ receipt_id }) => {
    const db = get()
    const tx = db.transaction(() => {
      const r = db.prepare(`SELECT * FROM gss_receipt WHERE id = ?`).get(receipt_id)
      if (!r) throw new Error('Instalment not found')
      // Money a bill has already spent from the account cannot be un-received:
      // the member would keep the goods, the cash would leave the books and the
      // scheme would show a negative balance.
      if (r.status === 'RECEIVED') {
        const paid = db.prepare(
          `SELECT COALESCE(SUM(amount),0) amt, COALESCE(SUM(weight),0) wt
           FROM gss_receipt WHERE gss_id = ? AND status = 'RECEIVED' AND id <> ?`
        ).get(r.gss_id, r.id)
        const spent = db.prepare(
          `SELECT COALESCE(SUM(gss_amount + gss_return),0) amt, COALESCE(SUM(gss_weight),0) wt
           FROM sale WHERE gss_id = ?`
        ).get(r.gss_id)
        const kind = db.prepare(`SELECT scheme_type FROM gss_account WHERE id = ?`).get(r.gss_id)
        const short = isWeightScheme(kind?.scheme_type)
          ? num(spent.wt) - num(paid.wt) > 0.0005
          : num(spent.amt) - num(paid.amt) > 0.005
        if (short) {
          throw new Error(
            'This instalment has already been redeemed on a bill. Cancel or edit that bill first.'
          )
        }
      }
      clearPostings(db, 'GSS', receipt_id)
      const acct = db
        .prepare(`SELECT monthly_amount, monthly_weight, scheme_type FROM gss_account WHERE id = ?`)
        .get(r.gss_id)
      // Put the row back to what the schedule said, not to what was paid: a
      // Weight Wise row owes grams, every other type owes rupees.
      const wise = acct?.scheme_type === 'Weight Wise'
      db.prepare(
        `UPDATE gss_receipt SET receipt_no='', received_date='', status='PENDING',
         amount=?, weight=?, rate=0 WHERE id=?`
      ).run(
        wise ? 0 : (num(acct?.monthly_amount) || r.amount),
        wise ? (num(acct?.monthly_weight) || r.weight) : 0,
        receipt_id
      )
      return true
    })
    return tx()
  },

  /**
   * Merge one member account into another — the video's "Merging of Gold Saving
   * Scheme". A member holding two cards wants one.
   *
   * The instalments MOVE rather than being summed into a total: the receipts are
   * the evidence of what was paid and when, and a merge that collapsed them into
   * one figure would destroy the audit trail and the gram-by-gram rate history a
   * weight scheme depends on. Their ledger postings are untouched for the same
   * reason — the money was really taken on those dates.
   */
  merge: ({ from_id, into_id }) => {
    const db = get()
    const tx = db.transaction(() => {
      if (!from_id || !into_id || from_id === into_id) {
        throw new Error('Choose two different accounts')
      }
      const a = db.prepare(`SELECT * FROM gss_account WHERE id = ?`).get(from_id)
      const b = db.prepare(`SELECT * FROM gss_account WHERE id = ?`).get(into_id)
      if (!a || !b) throw new Error('Account not found')
      if (a.party_id !== b.party_id) {
        throw new Error('Both accounts must belong to the same customer')
      }
      if (a.scheme_type !== b.scheme_type) {
        throw new Error(
          `Cannot merge a ${a.scheme_type} account into a ${b.scheme_type} one — ` +
          'they accrue different things.'
        )
      }
      if (a.metal !== b.metal) throw new Error('The two accounts are in different metals')
      // A bill has already spent from the source; moving it would leave that bill
      // pointing at an account whose receipts have gone.
      const spent = db.prepare(`SELECT COUNT(*) c FROM sale WHERE gss_id = ?`).get(from_id).c
      if (spent) throw new Error('That account has already been redeemed on a bill')

      const moved = db.prepare(
        `UPDATE gss_receipt SET gss_id = ? WHERE gss_id = ? AND status = 'RECEIVED'`
      ).run(into_id, from_id).changes
      // Unpaid rows are the source's own schedule and mean nothing on the target,
      // which has a schedule of its own.
      db.prepare(`DELETE FROM gss_receipt WHERE gss_id = ?`).run(from_id)
      db.prepare(
        `UPDATE gss_account SET closed = 1,
         remarks = TRIM(COALESCE(remarks,'') || ' Merged into ' || ?) WHERE id = ?`
      ).run(b.gs_no, from_id)
      return { moved, into: b.gs_no }
    })
    return tx()
  },

  closeAccount: ({ id, closed = 1 }) => {
    get().prepare(`UPDATE gss_account SET closed = ? WHERE id = ?`).run(closed ? 1 : 0, id)
    return true
  },

  removeAccount: ({ id }) => {
    const db = get()
    const tx = db.transaction(() => {
      // Its receipts' cash would leave the books while a bill still counts the
      // money it spent from them.
      if (db.prepare(`SELECT 1 FROM sale WHERE gss_id = ? LIMIT 1`).get(id)) {
        throw new Error('This scheme account has been redeemed on a bill. Cancel or edit that bill first.')
      }
      const rs = db.prepare(`SELECT id FROM gss_receipt WHERE gss_id = ?`).all(id)
      for (const r of rs) clearPostings(db, 'GSS', r.id)
      db.prepare(`DELETE FROM gss_account WHERE id = ?`).run(id)
      return true
    })
    return tx()
  },
}

/* ───────────────────────────── Reports ───────────────────────────── */

const reports = {
  /** Tag-wise stock, optionally grouped. Mirrors "Loose And Tag Item Stock Report". */
  stock: (params = {}) => {
    const { status = 'IN_STOCK', groupBy = 'none', search } = params
    const discovery = inventory.stock({ ...params, status, groupBy: params.page == null ? 'none' : groupBy })
    const db = get()
    // Valuation is at COST: fine weight × what we paid per fine gram. A piece with
    // no purchase_rate recorded contributes 0 and is counted in `uncosted`, so the
    // screen can say the total is partial instead of quietly understating it.
    const rows = discovery.rows.map((r) => ({
      ...r,
      cost_value: calc.r2(num(r.final_wt) * num(r.purchase_rate)),
      stone_amount: calc.r2(num(r.stone_wt) * num(r.stone_rate)),
      diamond_amount: calc.r2(num(r.diamond_wt) * num(r.diamond_rate)),
    }))
    const uncosted = rows.filter((r) => num(r.purchase_rate) <= 0).length

    // Loose lots (mani, fuli) hold real stock that no tag can represent, so they
    // are reported alongside the trays rather than inside them — a bead has no
    // fine weight and no tag, and folding it into the piece list would corrupt
    // both the count and the fine total the shop reconciles against.
    //
    // Costed at moving average: what the lot has cost in total, over what has
    // come into it. A lot bought at two prices values at the blend, which is what
    // is actually sitting in the box.
    //
    // Only what the shop ACQUIRED sets the cost. Goods coming back off a bill are
    // an inflow too, but at the price they were sold for — letting a return in
    // here would revalue the whole lot at retail. A correction carries no price
    // at all and would drag the average to nothing.
    // A lot is either on hand or it is not — there is no "sold" row to list, so
    // it only belongs on a view that is asking what the shop is holding.
    // Lots have item metadata but no individual tag, location, purity or batch.
    // Apply shared filters to the item instead of hiding every loose row.
    const present = k => params[k] != null && params[k] !== ''
    const pieceFilters = ['category','location','shelf_tray','size','minPurity','maxPurity','huid','printed',
      'supplierId','purchaseId','entryFrom','entryTo'].some(present) ||
      (present('availability') && params.availability !== 'ALL')
    const clauses = ["i.stock_mode IN ('LOOSE_WT','LOOSE_QTY_WT')"], bindings = {}
    for (const [key, column] of Object.entries({ metal: 't.name', typeId: 'i.item_type_id',
      itemId: 'i.id', group: 'g.name', designId: 'i.design_id' })) {
      if (present(key)) { clauses.push(`${column} = @${key}`); bindings[key] = params[key] }
    }
    if (search?.trim()) {
      clauses.push("(i.name LIKE @search ESCAPE '\\' OR g.name LIKE @search ESCAPE '\\' OR d.name LIKE @search ESCAPE '\\')")
      bindings.search = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`
    }
    const matchingLots = new Set(pieceFilters ? [] : db.prepare(`SELECT i.id FROM item i
      LEFT JOIN item_type t ON t.id = i.item_type_id
      LEFT JOIN item_group g ON g.id = i.item_group_id
      LEFT JOIN design d ON d.id = i.design_id
      WHERE ${clauses.join(' AND ')}`).all(bindings).map(r => r.id))
    const matchesWeight = weight => (!present('minWeight') || weight >= Number(params.minWeight)) &&
      (!present('maxWeight') || weight <= Number(params.maxWeight))
    const loose = (status !== 'ALL' && status !== 'IN_STOCK' || pieceFilters ? [] : looseItem.balances())
      .filter(r => matchingLots.has(r.id) && matchesWeight(r.balance_wt))
      .map((r) => {
        const paid = db.prepare(
          `SELECT COALESCE(SUM(amount),0) amt, COALESCE(SUM(gross_wt),0) wt
           FROM item_stock
           WHERE item_id = ? AND direction = 'IN'
             AND doc_type IN ('OPENING','PURCHASE')`
        ).get(r.id)
        const rate = num(paid.wt) > 0 ? num(paid.amt) / num(paid.wt) : 0
        return { ...r, cost_rate: calc.r2(rate), cost_value: calc.r2(num(r.balance_wt) * rate) }
      })
      .filter((r) => num(r.balance_wt) !== 0 || num(r.in_wt) !== 0)
    const looseTotals = {
      balance_wt: calc.r3(loose.reduce((s, r) => s + num(r.balance_wt), 0)),
      cost_value: calc.r2(loose.reduce((s, r) => s + num(r.cost_value), 0)),
      uncosted: loose.filter((r) => num(r.cost_rate) <= 0).length,
      count: loose.length,
    }

    // Sold lots are movements, not piece statuses. Count only customer sales
    // and returns; adjustments and supplier returns are not sales.
    const looseSales = status === 'SOLD' && !pieceFilters ? db.prepare(`
      SELECT i.id, i.name, g.name AS group_name,
        SUM(CASE WHEN s.doc_type = 'SALE' AND s.direction = 'OUT' THEN s.gross_wt ELSE 0 END) AS sold_wt,
        SUM(CASE WHEN s.doc_type = 'SALERET' AND s.direction = 'IN' THEN s.gross_wt ELSE 0 END) AS returned_wt
      FROM item i
      JOIN item_stock s ON s.item_id = i.id
      LEFT JOIN item_group g ON g.id = i.item_group_id
      WHERE i.stock_mode IN ('LOOSE_WT','LOOSE_QTY_WT')
      GROUP BY i.id HAVING sold_wt > 0 OR returned_wt > 0
      ORDER BY i.name
    `).all().map(r => ({ ...r, sold_wt: calc.r3(r.sold_wt),
      returned_wt: calc.r3(r.returned_wt), net_sold_wt: calc.r3(r.sold_wt - r.returned_wt) }))
      .filter(r => matchingLots.has(r.id) && matchesWeight(r.net_sold_wt)) : []
    if (params.sort === 'weight') {
      loose.sort((a, b) => a.balance_wt - b.balance_wt || a.name.localeCompare(b.name))
      looseSales.sort((a, b) => a.net_sold_wt - b.net_sold_wt || a.name.localeCompare(b.name))
    }

    if (params.page != null) return { ...discovery, loose, looseTotals, looseSales, looseExcluded: pieceFilters }
    const totals = {
      cost_value: calc.r2(rows.reduce((s, r) => s + r.cost_value, 0)),
      stone_amount: calc.r2(rows.reduce((s, r) => s + r.stone_amount, 0)),
      diamond_amount: calc.r2(rows.reduce((s, r) => s + r.diamond_amount, 0)),
      uncosted,
      count: rows.length,
      // What the shop is holding in total, trays and lots together. Kept as its
      // own figure so the piece valuation above still means only pieces.
      total_cost_value: calc.r2(
        rows.reduce((s, r) => s + r.cost_value, 0) + looseTotals.cost_value),
    }
    if (groupBy === 'none') return { rows, groups: [], totals, loose, looseTotals, looseSales, looseExcluded: pieceFilters }

    const key = {
      item: 'item_name', group: 'group_name', location: 'location',
      category: 'category', salesman: 'salesman', shelf: 'shelf_tray',
    }[groupBy] || 'item_name'
    const map = new Map()
    for (const r of rows) {
      const k = r[key] || '—'
      const g = map.get(k) ||
        { key: k, qty: 0, gross_wt: 0, net_wt: 0, final_wt: 0, cost_value: 0,
          stone_amount: 0, diamond_amount: 0, uncosted: 0, count: 0 }
      g.count += 1
      g.qty += num(r.qty)
      g.gross_wt += num(r.gross_wt)
      g.net_wt += num(r.net_wt)
      g.final_wt += num(r.final_wt)
      g.cost_value += r.cost_value
      g.stone_amount += r.stone_amount
      g.diamond_amount += r.diamond_amount
      if (num(r.purchase_rate) <= 0) g.uncosted += 1
      map.set(k, g)
    }
    // Weighted purity: the purity the whole group would have if it were one
    // piece. Averaging the per-piece percentages would let a 1 g scrap ring
    // count as much as a 50 g chain, so it is derived from the weights instead.
    // Fine weight is a percentage of NET, not gross, so net is the denominator.
    const groups = [...map.values()].map((g) => ({
      ...g, gross_wt: calc.r3(g.gross_wt), net_wt: calc.r3(g.net_wt), final_wt: calc.r3(g.final_wt),
      cost_value: calc.r2(g.cost_value),
      stone_amount: calc.r2(g.stone_amount), diamond_amount: calc.r2(g.diamond_amount),
      purity: g.net_wt > 0 ? calc.r3((g.final_wt / g.net_wt) * 100) : 0,
    }))
    return { rows, groups, totals, loose, looseTotals, looseSales, looseExcluded: pieceFilters }
  },

  /**
   * The Gold Scheme report pack. The demo's menu lists ten reports, but they are
   * four shapes over the same data — master, allocated, pending, received — plus
   * a sales view. They are one call with a `kind` rather than ten near-identical
   * queries, so a change to how a balance is derived cannot fix one and miss
   * another.
   */
  schemeReport: ({ kind = 'allocated', from, to } = {}) => {
    const db = get()
    const supplied = from || to
    const checked = reportRange(from, to)
    const range = supplied ? checked : { from: '', to: '' }

    if (kind === 'master') {
      return {
        kind,
        rows: db.prepare(
          `SELECT s.*, (SELECT COUNT(*) FROM gss_account a WHERE a.scheme_id = s.id) AS members
           FROM gss_scheme s ORDER BY s.code`
        ).all(),
      }
    }

    if (kind === 'pending' || kind === 'received') {
      const paid = kind === 'received'
      return {
        kind,
        rows: db.prepare(
          `SELECT r.*, a.gs_no, a.scheme_type, a.metal, p.name AS party_name, p.mobile,
                  s.name AS scheme_name
           FROM gss_receipt r
           JOIN gss_account a ON a.id = r.gss_id
           JOIN party p ON p.id = a.party_id
           JOIN gss_scheme s ON s.id = a.scheme_id
           WHERE r.status = ${paid ? `'RECEIVED'` : `'PENDING'`}
             AND (@from = '' OR ${paid ? 'r.received_date' : 'r.due_date'} >= @from)
             AND (@to = '' OR ${paid ? 'r.received_date' : 'r.due_date'} <= @to)
           ORDER BY ${paid ? 'r.received_date DESC' : 'r.due_date'}, a.gs_no`
        ).all(range),
      }
    }

    if (kind === 'sales') {
      return {
        kind,
        rows: db.prepare(
          `SELECT sa.id, sa.bill_no, sa.bill_date, sa.party_name, sa.total_amount,
                  sa.gss_amount, sa.gss_weight, sa.gss_return, a.gs_no, a.scheme_type
           FROM sale sa JOIN gss_account a ON a.id = sa.gss_id
           WHERE (@from = '' OR sa.bill_date >= @from) AND (@to = '' OR sa.bill_date <= @to)
           ORDER BY sa.bill_date DESC, sa.id DESC`
        ).all(range),
      }
    }

    // 'allocated' — one line per member, with the balance derived the same way
    // the redemption path derives it.
    const accounts = db.prepare(
      `SELECT a.id FROM gss_account a
       WHERE (@from = '' OR a.start_date >= @from) AND (@to = '' OR a.start_date <= @to)
       ORDER BY a.id DESC`
    ).all(range)
    const rows = accounts.map((x) => {
      const a = gss.readAccount({ id: x.id })
      return {
        id: a.id, gs_no: a.gs_no, party_name: a.party_name, mobile: a.mobile,
        scheme_name: a.scheme_name, scheme_type: a.scheme_type, metal: a.metal,
        start_date: a.start_date, maturity_date: a.maturity_date,
        paying_periods: a.paying_periods, paid_count: a.paid_count,
        paid_amount: a.paid_amount, paid_weight: a.paid_weight,
        balance_amount: a.balance_amount, balance_weight: a.balance_weight,
        matured: a.matured, closed: a.closed,
        pending_count: Math.max(0, num(a.paying_periods) - num(a.paid_count)),
      }
    })
    return { kind, rows }
  },

  /**
   * MIS pack — the questions an owner asks that the day-to-day screens cannot
   * answer: what is not selling, who has stopped coming, what sells best, and
   * where the margin actually is.
   *
   * Profit here is at COST, from `purchase_rate`. Pieces with no cost recorded
   * are counted separately rather than treated as free stock, because a margin
   * that quietly assumed zero cost would read as pure profit.
   */
  mis: ({ from, to, days = 90, view } = {}) => {
    const db = get()
    const range = { from: from ?? '', to: to ?? '' }
    const cutoff = db
      .prepare(`SELECT date('now','localtime',?) d`)
      .get(`-${Math.max(1, num(days))} days`).d

    // Non-moving: in stock, tagged before the cutoff, never sold.
    const nonMoving = db.prepare(
      `SELECT ts.tag, i.name AS item_name, ${PIECE_GROUP} AS group_name, ts.entry_date,
              ts.gross_wt, ts.final_wt, ts.purchase_rate,
              ROUND(ts.final_wt * ts.purchase_rate, 2) AS cost_value,
              CAST(julianday('now','localtime') - julianday(ts.entry_date) AS INTEGER) AS age_days
       FROM tag_stock ts JOIN item i ON i.id = ts.item_id
       LEFT JOIN item_group g ON g.id = i.item_group_id
       WHERE ts.status = 'IN_STOCK' AND ts.entry_date <= ?
       ORDER BY ts.entry_date`
    ).all(cutoff)

    // Customers who bought once but not since the cutoff.
    const dormant = db.prepare(
      `SELECT p.id, p.name, p.mobile, MAX(s.bill_date) AS last_bill,
              COUNT(s.id) AS bills, ROUND(SUM(s.total_amount), 2) AS lifetime,
              CAST(julianday('now','localtime') - julianday(MAX(s.bill_date)) AS INTEGER) AS quiet_days
       FROM party p JOIN sale s ON s.party_id = p.id
       WHERE p.party_type = 'CUSTOMER'
       GROUP BY p.id HAVING MAX(s.bill_date) < ?
       ORDER BY lifetime DESC LIMIT 100`
    ).all(cutoff)

    const topItems = db.prepare(
      `SELECT si.item_name, COUNT(*) AS lines, ROUND(SUM(si.net_wt),3) AS net_wt,
              ROUND(SUM(si.item_total),2) AS amount
       FROM sale_item si JOIN sale s ON s.id = si.sale_id
       WHERE (@from = '' OR s.bill_date >= @from) AND (@to = '' OR s.bill_date <= @to)
       GROUP BY si.item_name ORDER BY amount DESC LIMIT 20`
    ).all(range)

    const topAreas = db.prepare(
      `SELECT COALESCE(NULLIF(TRIM(s.area),''),'(not recorded)') AS area,
              COUNT(*) AS bills, ROUND(SUM(s.total_amount),2) AS amount
       FROM sale s
       WHERE (@from = '' OR s.bill_date >= @from) AND (@to = '' OR s.bill_date <= @to)
       GROUP BY area ORDER BY amount DESC LIMIT 20`
    ).all(range)

    // Purity profit: what a sold piece fetched against what it cost. Only pieces
    // whose cost was recorded can contribute — the rest are reported as a count.
    const sold = db.prepare(
      `SELECT s.bill_no, s.bill_date, s.party_name, si.tag, si.item_name, si.net_wt,
              si.purity, si.item_total, ts.purchase_rate, ts.final_wt, ts.entry_date,
              CAST(julianday(s.bill_date) - julianday(ts.entry_date) AS INTEGER) AS held
       FROM sale_item si
       JOIN sale s ON s.id = si.sale_id
       JOIN tag_stock ts ON ts.id = si.tag_stock_id
       WHERE (@from = '' OR s.bill_date >= @from) AND (@to = '' OR s.bill_date <= @to)`
    ).all(range)
    const byPurity = new Map()
    let uncosted = 0
    for (const r of sold) {
      if (num(r.purchase_rate) <= 0) { uncosted++; continue }
      const k = `${calc.r2(num(r.purity))}%`
      const g = byPurity.get(k) || { purity: k, pieces: 0, revenue: 0, cost: 0 }
      g.pieces += 1
      g.revenue += num(r.item_total)
      g.cost += num(r.final_wt) * num(r.purchase_rate)
      byPurity.set(k, g)
    }
    /*
     * The same pieces, one row each — bought for this, sold for that. Purity
     * Profit answers "where is the margin"; this answers "what happened to this
     * necklace", which is the question asked when a single deal looks wrong.
     *
     * Days held is how long the shop's money sat in the piece. A fat margin on
     * something that took eleven months to move is not the same trade as a thin
     * one that turned over in a fortnight.
     *
     * It is as long as the year's bills, so a screen showing another view skips it.
     */
    const itemProfit = view && view !== 'itemProfit' ? [] : sold
      .filter((r) => num(r.purchase_rate) > 0)
      .map((r) => {
        const cost = calc.r2(num(r.final_wt) * num(r.purchase_rate))
        const revenue = calc.r2(num(r.item_total))
        return {
          bill_no: r.bill_no, bill_date: r.bill_date, party_name: r.party_name || 'Cash',
          tag: r.tag || '', item_name: r.item_name,
          purity: calc.r2(num(r.purity)), fine_wt: calc.r3(num(r.final_wt)),
          cost_rate: calc.r2(num(r.purchase_rate)), cost, revenue,
          profit: calc.r2(revenue - cost),
          margin_pct: revenue > 0 ? calc.r2(((revenue - cost) / revenue) * 100) : 0,
          days_held: Math.max(0, num(r.held)),
        }
      })
      .sort((a, b) => b.profit - a.profit)

    const purityProfit = [...byPurity.values()]
      .map((g) => ({
        ...g, revenue: calc.r2(g.revenue), cost: calc.r2(g.cost),
        profit: calc.r2(g.revenue - g.cost),
        margin_pct: g.revenue > 0 ? calc.r2(((g.revenue - g.cost) / g.revenue) * 100) : 0,
      }))
      .sort((a, b) => b.profit - a.profit)

    return {
      range: { from: range.from, to: range.to, cutoff, days: num(days) },
      nonMoving, dormant, topItems, topAreas,
      purityProfit, itemProfit,
      uncostedSold: uncosted,
      nonMovingValue: calc.r2(nonMoving.reduce((s, r) => s + num(r.cost_value), 0)),
    }
  },

  /** Party ledger in the two-column Dr | Cr form the demo shows. */
  ledger: ({ partyId, from, to }) => {
    const db = get()
    const p = db.prepare(`SELECT * FROM party WHERE id = ?`).get(partyId)
    if (!p) return null

    const opening = num(p.opening_balance) * (p.opening_dr_cr === 'Dr' ? 1 : -1)
    const priorMoved = from
      ? db
          .prepare(
            `SELECT COALESCE(SUM(debit-credit),0) v FROM ledger_entry
             WHERE party_id = ? AND entry_date < ?`
          )
          .get(partyId, from).v
      : 0
    const openingBalance = calc.r2(opening + priorMoved)

    const entries = db
      .prepare(
        `SELECT * FROM ledger_entry WHERE party_id = @partyId
         AND (@from = '' OR entry_date >= @from) AND (@to = '' OR entry_date <= @to)
         ORDER BY entry_date, id`
      )
      .all({ partyId, from: from ?? '', to: to ?? '' })

    const debits = []
    const credits = []
    if (openingBalance >= 0)
      debits.push({ entry_date: from || p.created_at?.slice(0, 10), particulars: 'Opening Balance', amount: openingBalance })
    else
      credits.push({ entry_date: from || p.created_at?.slice(0, 10), particulars: 'Opening Balance', amount: -openingBalance })

    for (const e of entries) {
      if (num(e.debit) > 0)
        debits.push({ entry_date: e.entry_date, particulars: e.particulars, doc_no: e.doc_no, manual_no: e.manual_no, amount: num(e.debit) })
      if (num(e.credit) > 0)
        credits.push({ entry_date: e.entry_date, particulars: e.particulars, doc_no: e.doc_no, manual_no: e.manual_no, amount: num(e.credit) })
    }

    const drTotal = calc.r2(debits.reduce((s, r) => s + r.amount, 0))
    const crTotal = calc.r2(credits.reduce((s, r) => s + r.amount, 0))
    const closing = calc.r2(drTotal - crTotal)
    const grand = Math.max(drTotal, crTotal)

    return {
      party: p, debits, credits, drTotal, crTotal, grandTotal: grand,
      closing: Math.abs(closing),
      closingSide: closing >= 0 ? 'Dr' : 'Cr',
    }
  },

  /**
   * Gold khata — the same two-column Dr/Cr shape as the money ledger, but in
   * fine grams. Dr = metal we handed the party, Cr = metal they handed us.
   */
  /**
   * Account cum Stock Display — docs/VIDEO-SPEC-2.md §2.
   *
   * One statement per party carrying BOTH balances at once: rupees and fine
   * grams, each with its own Dr/Cr. Every document contributes a single row, so
   * a bill that moves money and metal together reads as one event rather than as
   * two unrelated lines in two separate screens.
   *
   * Sign convention matches party.balance / party.metalBalance throughout:
   * positive = the party owes us (Dr).
   */
  accountCumStock: ({ partyId, metal = 'Gold', from, to }) => {
    const db = get()
    const p = db.prepare(`SELECT * FROM party WHERE id = ?`).get(partyId)
    if (!p) return null
    const range = { partyId, metal, from: from ?? '', to: to ?? '' }

    // ── opening, money and metal ──
    const openAmt0 = num(p.opening_balance) * (p.opening_dr_cr === 'Dr' ? 1 : -1)
    const priorAmt = from
      ? db.prepare(
          `SELECT COALESCE(SUM(debit-credit),0) v FROM ledger_entry
           WHERE party_id = ? AND entry_date < ?`
        ).get(partyId, from).v
      : 0
    const openWt0 = db.prepare(
      `SELECT COALESCE(SUM(weight * (CASE dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)), 0) v
       FROM party_metal_opening WHERE party_id = ? AND metal = ?`
    ).get(partyId, metal).v || 0
    const priorWt = from
      ? db.prepare(
          `SELECT COALESCE(SUM(fine_out - fine_in),0) v FROM metal_entry
           WHERE party_id = ? AND metal = ? AND entry_date < ?`
        ).get(partyId, metal, from).v
      : 0

    const opening = { amount: calc.r2(openAmt0 + priorAmt), weight: calc.r3(openWt0 + priorWt) }

    // ── merge the two ledgers by document ──
    // A document is identified by type+id where we have one; documents without an
    // id (rare, hand-made postings) fall back to their number so they still pair.
    const key = (e) => `${e.doc_type || ''}#${e.doc_id ?? e.doc_no ?? ''}`
    const rows = new Map()
    const touch = (e) => {
      const k = key(e)
      const r = rows.get(k) || {
        doc_type: e.doc_type, doc_no: e.doc_no || '', manual_no: e.manual_no || '',
        entry_date: e.entry_date, particulars: e.particulars || e.doc_type || '',
        amount: 0, received: 0, fine_out: 0, fine_in: 0, seq: rows.size,
      }
      // Keep the earliest date if the two ledgers disagree by a day.
      if (e.entry_date < r.entry_date) r.entry_date = e.entry_date
      rows.set(k, r)
      return r
    }

    for (const e of db.prepare(
      `SELECT * FROM ledger_entry WHERE party_id = @partyId
       AND (@from = '' OR entry_date >= @from) AND (@to = '' OR entry_date <= @to)
       ORDER BY entry_date, id`
    ).all(range)) {
      const r = touch(e)
      r.amount += num(e.debit)
      r.received += num(e.credit)
    }

    for (const e of db.prepare(
      `SELECT * FROM metal_entry WHERE party_id = @partyId AND metal = @metal
       AND (@from = '' OR entry_date >= @from) AND (@to = '' OR entry_date <= @to)
       ORDER BY entry_date, id`
    ).all(range)) {
      const r = touch(e)
      r.fine_out += num(e.fine_out)
      r.fine_in += num(e.fine_in)
    }

    // ── run both balances down the page ──
    let balAmt = opening.amount
    let balWt = opening.weight
    const out = [...rows.values()]
      .sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : a.seq - b.seq))
      .map((r) => {
        balAmt = calc.r2(balAmt + r.amount - r.received)
        balWt = calc.r3(balWt + r.fine_out - r.fine_in)
        const fine = calc.r3(r.fine_out - r.fine_in)
        return {
          doc_no: r.doc_no,
          manual_no: r.manual_no,
          entry_date: r.entry_date,
          particulars: r.particulars,
          amount: calc.r2(r.amount),
          received: calc.r2(r.received),
          fine_wt: Math.abs(fine),
          // Which way the metal moved: OUT = we gave it to them.
          in_out: fine > 0 ? 'OUT' : fine < 0 ? 'IN' : '',
          bal_amt: balAmt,
          bal_wt: balWt,
        }
      })

    return {
      party: p,
      metal,
      opening,
      rows: out,
      closing: { amount: balAmt, weight: balWt },
      totals: {
        amount: calc.r2(out.reduce((s, r) => s + r.amount, 0)),
        received: calc.r2(out.reduce((s, r) => s + r.received, 0)),
      },
    }
  },

  /**
   * Order tracking (docs/VIDEO-SPEC-2.md §10.7) — what is promised, to whom, by
   * when, and how far along it is. `remaining_days` is the number the counter
   * actually looks at; negative means the promise date has already passed.
   */
  orderTracking: ({ status, from, to, asOf } = {}) => {
    const db = get()
    const today0 = asOf || today()
    const rows = db.prepare(
      `SELECT o.*, p.name AS customer_name, k.name AS karagir_name
       FROM order_booking o
       LEFT JOIN party p ON p.id = o.party_id
       LEFT JOIN party k ON k.id = o.karagir_id
       WHERE (@status = '' OR o.status = @status)
         AND (@from = '' OR o.order_date >= @from)
         AND (@to = '' OR o.order_date <= @to)
       ORDER BY o.delivery_date, o.id`
    ).all({ status: status ?? '', from: from ?? '', to: to ?? '' })

    const dayMs = 86400000
    return rows.map((o) => {
      const issued = db.prepare(
        `SELECT COALESCE(SUM(fine_wt),0) v FROM karagir_issue WHERE order_id = ?`).get(o.id).v
      const received = db.prepare(
        `SELECT COALESCE(SUM(fine_wt),0) v FROM karagir_receive WHERE order_id = ?`).get(o.id).v
      const wastage = db.prepare(
        `SELECT COALESCE(SUM(wastage_wt),0) v FROM karagir_receive WHERE order_id = ?`).get(o.id).v
      const open = !['DELIVERED', 'CANCELLED'].includes(o.status)
      const daysTo = (d) => (d ? Math.round((Date.parse(d) - Date.parse(today0)) / dayMs) : null)
      const remaining = daysTo(o.delivery_date)
      const karagirRemaining = daysTo(o.karagir_date)
      return {
        ...o,
        fine_issued: calc.r3(issued),
        fine_received: calc.r3(received),
        wastage_wt: calc.r3(wastage),
        metal_outstanding: calc.r3(issued - received - wastage),
        remaining_days: remaining,
        overdue: remaining != null && remaining < 0 && open,
        // The karagir's own deadline — earlier than the customer's, so the shop
        // has slack. Overdue here flags a piece at risk before the customer sees it.
        karagir_remaining_days: karagirRemaining,
        karagir_overdue: karagirRemaining != null && karagirRemaining < 0 && open &&
                         o.status !== 'RECEIVED',
      }
    })
  },

  metalLedger: ({ partyId, metal = 'Gold', from, to }) => {
    const db = get()
    const p = db.prepare(`SELECT * FROM party WHERE id = ?`).get(partyId)
    if (!p) return null

    const opening0 = db
      .prepare(
        `SELECT COALESCE(SUM(weight * (CASE dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)), 0) v
         FROM party_metal_opening WHERE party_id = ? AND metal = ?`
      )
      .get(partyId, metal).v || 0
    const prior = from
      ? db
          .prepare(
            `SELECT COALESCE(SUM(fine_out - fine_in), 0) v FROM metal_entry
             WHERE party_id = ? AND metal = ? AND entry_date < ?`
          )
          .get(partyId, metal, from).v
      : 0
    const opening = calc.r3(opening0 + prior)

    const entries = db
      .prepare(
        `SELECT * FROM metal_entry WHERE party_id = @partyId AND metal = @metal
         AND (@from = '' OR entry_date >= @from) AND (@to = '' OR entry_date <= @to)
         ORDER BY entry_date, id`
      )
      .all({ partyId, metal, from: from ?? '', to: to ?? '' })

    const debits = []   // metal given to the party
    const credits = []  // metal received from the party

    if (opening >= 0) debits.push({ entry_date: from || '', particulars: 'Opening Balance', weight: opening })
    else credits.push({ entry_date: from || '', particulars: 'Opening Balance', weight: -opening })

    for (const e of entries) {
      if (num(e.fine_out) > 0)
        debits.push({ entry_date: e.entry_date, particulars: e.particulars || e.doc_type, doc_no: e.doc_no, weight: num(e.fine_out) })
      if (num(e.fine_in) > 0)
        credits.push({ entry_date: e.entry_date, particulars: e.particulars || e.doc_type, doc_no: e.doc_no, weight: num(e.fine_in) })
    }

    const drTotal = calc.r3(debits.reduce((s, r) => s + r.weight, 0))
    const crTotal = calc.r3(credits.reduce((s, r) => s + r.weight, 0))
    const closing = calc.r3(drTotal - crTotal)

    return {
      party: p, metal, debits, credits, drTotal, crTotal,
      grandTotal: Math.max(drTotal, crTotal),
      closing: Math.abs(closing),
      closingSide: closing >= 0 ? 'Dr' : 'Cr',
    }
  },

  /** Every party carrying a non-zero metal balance. */
  metalOutstanding: ({ metal = 'Gold' } = {}) => {
    const db = get()
    const rows = db
      .prepare(
        `SELECT p.id, p.name, p.party_type, p.mobile,
           COALESCE((SELECT SUM(o.weight * (CASE o.dr_cr WHEN 'Dr' THEN 1 ELSE -1 END))
                     FROM party_metal_opening o WHERE o.party_id = p.id AND o.metal = @metal), 0)
           + COALESCE((SELECT SUM(m.fine_out - m.fine_in) FROM metal_entry m
                       WHERE m.party_id = p.id AND m.metal = @metal), 0) AS balance
         FROM party p ORDER BY p.name`
      )
      .all({ metal })
    return rows
      .map((r) => ({ ...r, balance: calc.r3(r.balance) }))
      .filter((r) => Math.abs(r.balance) > 0.0005)
  },

  /**
   * Debtor / creditor lists — docs/VIDEO-SPEC-2.md §5, gap #14.
   *
   * The same outstanding, read two ways: `money` (rupees, from the party ledger)
   * or `metal` (fine grams of a chosen metal, from the gold khata). Positive is a
   * debtor (they owe us, Dr); negative is a creditor (we owe them, Cr). Metal is
   * never converted to money — a weight list is genuinely a different statement.
   */
  outstandingList: ({ basis = 'money', metal = 'Gold' } = {}) => {
    const rows = basis === 'metal'
      ? reports.metalOutstanding({ metal }).map((r) => ({
          id: r.id, name: r.name, party_type: r.party_type, mobile: r.mobile, balance: r.balance,
        }))
      // The same balance as party.list, without carrying every party's whole card.
      : get().prepare(
          `SELECT p.id, p.name, p.party_type, p.mobile,
             p.opening_balance * (CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)
             + COALESCE((SELECT SUM(l.debit - l.credit) FROM ledger_entry l
                          WHERE l.party_id = p.id), 0) AS balance
           FROM party p ORDER BY p.name`
        ).all().filter((p) => Math.abs(num(p.balance)) > 0.009)
          .map((p) => ({ ...p, balance: calc.r2(p.balance) }))
    const round = basis === 'metal' ? calc.r3 : calc.r2
    const debtors = rows.filter((r) => r.balance > 0).sort((a, b) => b.balance - a.balance)
    const creditors = rows.filter((r) => r.balance < 0)
      .map((r) => ({ ...r, balance: -r.balance }))
      .sort((a, b) => b.balance - a.balance)
    return {
      basis, metal,
      debtors, creditors,
      debtorTotal: round(debtors.reduce((s, r) => s + r.balance, 0)),
      creditorTotal: round(creditors.reduce((s, r) => s + r.balance, 0)),
    }
  },

  /**
   * Cash / Bank Book — every movement through a money account with a running
   * balance, docs/VIDEO-SPEC-2.md §5. `account` is 'Cash Account' or
   * 'Bank Account'. Opening is the balance carried in from before the period.
   */
  cashBook: ({ from, to, account = 'Cash Account' } = {}) => {
    const db = get()
    const acc = db.prepare(
      `SELECT id, name, opening_balance, opening_dr_cr FROM account WHERE name = ?`
    ).get(account)
    if (!acc) return null
    const range = { ...reportRange(from, to), acc: acc.id }
    // Opening carries in BOTH the account's own opening balance and everything
    // posted before the period. Leaving the former out made the cash book close
    // somewhere the trial balance and the day book did not.
    const openingSeed =
      num(acc.opening_balance) * (acc.opening_dr_cr === 'Cr' ? -1 : 1)
    const opening = openingSeed + db.prepare(
      `SELECT COALESCE(SUM(debit - credit),0) v FROM ledger_entry
       WHERE account_id = @acc AND entry_date < @from`).get(range).v
    const entries = db.prepare(
      `SELECT entry_date, particulars, doc_no, doc_type, debit, credit FROM ledger_entry
       WHERE account_id = @acc AND entry_date BETWEEN @from AND @to
       ORDER BY entry_date, id`).all(range)
    let bal = opening
    const rows = entries.map((e) => {
      bal += num(e.debit) - num(e.credit)
      return { ...e, balance: calc.r2(bal) }
    })
    return {
      account: acc.name,
      opening: calc.r2(opening),
      rows,
      totalDebit: calc.r2(entries.reduce((s, e) => s + num(e.debit), 0)),
      totalCredit: calc.r2(entries.reduce((s, e) => s + num(e.credit), 0)),
      closing: calc.r2(bal),
    }
  },

  /**
   * Journal — every ledger posting in the period, each on its natural side,
   * docs/VIDEO-SPEC-2.md §5. The head is the party or account the leg belongs to.
   */
  journal: ({ from, to } = {}) => {
    const db = get()
    const range = reportRange(from, to)
    const rows = db.prepare(
      `SELECT l.entry_date, l.particulars, l.doc_no, l.doc_type, l.debit, l.credit,
              COALESCE(p.name, a.name, l.particulars) AS head
       FROM ledger_entry l
       LEFT JOIN party p ON p.id = l.party_id
       LEFT JOIN account a ON a.id = l.account_id
       WHERE l.entry_date BETWEEN @from AND @to
       ORDER BY l.entry_date, l.id`).all(range)
    return {
      rows,
      totalDebit: calc.r2(rows.reduce((s, r) => s + num(r.debit), 0)),
      totalCredit: calc.r2(rows.reduce((s, r) => s + num(r.credit), 0)),
    }
  },

  /**
   * Document register — Sales / Sales Return / Purchase / Purchase Return books,
   * docs/VIDEO-SPEC-2.md §5. Each row is one document with its taxable value, GST
   * and total; the foot carries the column totals.
   */
  register: ({ book = 'SALES', from, to } = {}) => {
    const db = get()
    const range = reportRange(from, to)
    const specs = {
      SALES: { title: 'Sales Register', sql:
        `SELECT bill_date AS date, bill_no AS doc_no, party_name,
                MAX(0, bill_amount - bill_discount - making_discount - loyalty_discount) AS taxable,
                gst_amount, other_amount + card_charge_customer AS other_charges,
                tcs_amount, total_amount AS total FROM sale
         WHERE bill_date BETWEEN @from AND @to ORDER BY bill_date, id` },
      SALERETURN: { title: 'Sales Return Register', sql:
        `SELECT return_date AS date, return_no AS doc_no, party_name, bill_amount AS taxable,
                gst_amount, 0 AS other_charges, 0 AS tcs_amount, total_amount AS total FROM sale_return
         WHERE return_date BETWEEN @from AND @to ORDER BY return_date, id` },
      PURCHASE: { title: 'Purchase Register', sql:
        `SELECT invoice_date AS date, invoice_no AS doc_no, party_name,
                bill_amount - gst_amount - tcs_amount - sub_tax AS taxable,
                gst_amount, sub_tax AS other_charges, tcs_amount, bill_amount AS total FROM purchase
         WHERE invoice_date BETWEEN @from AND @to ORDER BY invoice_date, id` },
      PURCHASERETURN: { title: 'Purchase Return Register', sql:
        `SELECT return_date AS date, return_no AS doc_no, party_name, bill_amount AS taxable,
                gst_amount, 0 AS other_charges, 0 AS tcs_amount, total_amount AS total FROM purchase_return
         WHERE return_date BETWEEN @from AND @to ORDER BY return_date, id` },
    }
    const spec = specs[book] || specs.SALES
    const rows = db.prepare(spec.sql).all(range)
    const sum = (k) => calc.r2(rows.reduce((s, r) => s + num(r[k]), 0))
    return {
      book, title: spec.title, rows,
      totals: {
        taxable: sum('taxable'), gst_amount: sum('gst_amount'),
        other_charges: sum('other_charges'), tcs_amount: sum('tcs_amount'), total: sum('total'),
      },
    }
  },

  /**
   * Old Gold report — every piece of old gold the shop took in, whether on a
   * sale bill (exchanged against new jewellery) or on an old gold bill of its
   * own (bought outright), one row per line with the weights it was priced on.
   *
   * The totals are what the owner actually asks: how many grams of fine gold
   * came in, what was paid for it, and what that works out to per gram. The
   * stock strip is not period-bound — it is the URD gold sitting in the safe
   * right now, after whatever has been melted or converted out.
   */
  oldGold: ({ from, to, search } = {}) => {
    const db = get()
    const range = { ...reportRange(from, to), search: search ?? '' }
    const rows = db.prepare(
      `SELECT u.id, u.name, u.description, u.gross_wt, u.net_wt, u.purity, u.final_wt,
              u.rate, u.amount,
              COALESCE(s.bill_date, b.bill_date)   AS date,
              COALESCE(s.bill_no, b.bill_no)       AS doc_no,
              COALESCE(s.party_name, b.party_name) AS party_name,
              CASE WHEN s.id IS NOT NULL THEN 'SALE' ELSE 'URD' END AS source,
              s.id AS sale_id, b.id AS urd_bill_id, NULL AS order_id, u.line_no
       FROM sale_urd u
       LEFT JOIN sale s     ON s.id = u.sale_id
       LEFT JOIN urd_bill b ON b.id = u.urd_bill_id
       WHERE COALESCE(s.bill_date, b.bill_date) BETWEEN @from AND @to
         AND (@search = ''
              OR COALESCE(s.party_name, b.party_name) LIKE '%'||@search||'%'
              OR COALESCE(s.bill_no, b.bill_no) LIKE '%'||@search||'%')
       -- Old gold handed in when an order was booked is in the safe from that
       -- day (the stock strip below counts it). Once the order is billed the
       -- same lines are on the bill, so only orders not yet billed are read here.
       UNION ALL
       SELECT u.id, u.item_name, '', u.gross_wt, u.net_wt, u.purity, u.final_wt,
              u.rate, u.amount, o.order_date, o.order_no, o.party_name,
              'ORDER', NULL, NULL, o.id, u.line_no
       FROM order_urd u
       JOIN order_booking o ON o.id = u.order_id
       WHERE o.sale_id IS NULL AND o.order_date BETWEEN @from AND @to
         AND (@search = '' OR o.party_name LIKE '%'||@search||'%'
              OR o.order_no LIKE '%'||@search||'%')
       ORDER BY date, doc_no, line_no`
    ).all(range)

    const sum = (list, k) => list.reduce((a, r) => a + num(r[k]), 0)
    const tot = (list) => {
      const fine = calc.r3(sum(list, 'final_wt'))
      const amount = calc.r2(sum(list, 'amount'))
      return {
        lines: list.length,
        bills: new Set(list.map((r) => r.doc_no)).size,
        gross_wt: calc.r3(sum(list, 'gross_wt')),
        net_wt: calc.r3(sum(list, 'net_wt')),
        fine_wt: fine,
        amount,
        avg_rate: fine > 0 ? calc.r2(amount / fine) : 0,
      }
    }
    const byMonth = new Map()
    for (const r of rows) {
      const k = String(r.date).slice(0, 7)
      if (!byMonth.has(k)) byMonth.set(k, [])
      byMonth.get(k).push(r)
    }

    // URD gold in the safe right now, all time: taken in, gone out (melted,
    // converted, refined) and what is left.
    const stock = db.prepare(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN'  THEN fine_wt  END),0) fine_in,
              COALESCE(SUM(CASE WHEN direction='OUT' THEN fine_wt  END),0) fine_out,
              COALESCE(SUM(CASE WHEN direction='IN'  THEN gross_wt END),0) gross_in,
              COALESCE(SUM(CASE WHEN direction='OUT' THEN gross_wt END),0) gross_out
       FROM loose_stock WHERE is_urd = 1 AND metal = 'Gold'`
    ).get()

    return {
      range: { from: range.from, to: range.to },
      rows,
      totals: tot(rows),
      bySource: {
        SALE: tot(rows.filter((r) => r.source === 'SALE')),
        URD: tot(rows.filter((r) => r.source === 'URD')),
        ORDER: tot(rows.filter((r) => r.source === 'ORDER')),
      },
      byMonth: [...byMonth.entries()].map(([month, list]) => ({ month, ...tot(list) })),
      stock: {
        fine_in: calc.r3(stock.fine_in), fine_out: calc.r3(stock.fine_out),
        fine_on_hand: calc.r3(num(stock.fine_in) - num(stock.fine_out)),
        gross_in: calc.r3(stock.gross_in), gross_out: calc.r3(stock.gross_out),
        gross_on_hand: calc.r3(num(stock.gross_in) - num(stock.gross_out)),
      },
    }
  },

  /** Day Book — the daily cash/credit summary plus stock and cash positions. */
  dayBook: ({ from, to }) => {
    const db = get()
    const range = reportRange(from, to, today(), from || today())

    const sales = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN is_credit=0 THEN total_amount END),0) cash,
                COALESCE(SUM(CASE WHEN is_credit=1 THEN total_amount END),0) credit,
                COALESCE(SUM(urd_amount),0) urd, COUNT(*) n
         FROM sale WHERE bill_date BETWEEN @from AND @to`
      )
      .get(range)

    const purchases = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN is_credit=0 THEN bill_amount END),0) cash,
                COALESCE(SUM(CASE WHEN is_credit=1 THEN bill_amount END),0) credit, COUNT(*) n
         FROM purchase WHERE invoice_date BETWEEN @from AND @to`
      )
      .get(range)

    // The video's Day Book carries return rows of its own; without them a day with
    // returns in it reads as more trade than actually happened.
    const salesReturnRow = db
      .prepare(
        `SELECT COALESCE(SUM(total_amount),0) amt, COALESCE(SUM(refund_amount),0) refunded,
                COALESCE(SUM(CASE WHEN COALESCE(refund_cash,0)+COALESCE(refund_bank,0) > 0 THEN COALESCE(refund_cash,0)
                                  WHEN COALESCE(refund_mode,'Cash')='Cash' THEN refund_amount ELSE 0 END),0) refunded_cash,
                COALESCE(SUM(CASE WHEN COALESCE(refund_cash,0)+COALESCE(refund_bank,0) > 0 THEN COALESCE(refund_bank,0)
                                  WHEN refund_mode='Bank' THEN refund_amount ELSE 0 END),0) refunded_bank,
                COUNT(*) n FROM sale_return WHERE return_date BETWEEN @from AND @to`
      )
      .get(range)
    const salesReturn = {
      ...salesReturnRow,
      amt: calc.r2(salesReturnRow.amt),
      refunded: calc.r2(salesReturnRow.refunded),
      refunded_cash: calc.r2(salesReturnRow.refunded_cash),
      refunded_bank: calc.r2(salesReturnRow.refunded_bank),
    }

    const purchaseReturnT = db
      .prepare(
        `SELECT COALESCE(SUM(total_amount),0) amt, COALESCE(SUM(received_amount),0) received,
                COUNT(*) n FROM purchase_return WHERE return_date BETWEEN @from AND @to`
      )
      .get(range)

    const settlements = db
      .prepare(
        `SELECT COALESCE(SUM(bill_amount),0) amt, COALESCE(SUM(fine_wt),0) fine, COUNT(*) n
         FROM stock_settlement WHERE settle_date BETWEEN @from AND @to`
      )
      .get(range)

    // Old gold bought on its own bill. `paid` left the drawer or the bank today;
    // `credit` is what the customers are still owed for it.
    const urdBills = db
      .prepare(
        `SELECT COALESCE(SUM(purchase_amount - discount + other_amount),0) amt,
                COALESCE(SUM(amount_given),0) paid, COALESCE(SUM(net_balance),0) credit,
                COALESCE(SUM(purchase_amount),0) urd, COUNT(*) n
         FROM urd_bill WHERE bill_date BETWEEN @from AND @to`
      )
      .get(range)

    const receipts = db
      .prepare(
        `SELECT kind, COALESCE(SUM(amount),0) amt FROM voucher
         WHERE voucher_date BETWEEN @from AND @to GROUP BY kind`
      )
      .all(range)

    /**
     * Stock position in all three weights, per metal.
     *
     * The original shows Gross / Net / Final as separate opening-and-closing
     * pairs, not one fine figure: gross is what is physically on the shelf,
     * net is that less stones, and fine is the pure metal in it. A shop counting
     * its trays counts gross, so a book that only reports fine cannot be checked
     * against a physical count.
     */
    const weightsAt = (cutoff, cmp, isUrd) =>
      db
        .prepare(
          `SELECT metal,
                  COALESCE(SUM(CASE WHEN direction='IN' THEN gross_wt ELSE -gross_wt END),0) gross_wt,
                  COALESCE(SUM(CASE WHEN direction='IN' THEN net_wt   ELSE -net_wt   END),0) net_wt,
                  COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt  ELSE -fine_wt  END),0) fine_wt
           FROM loose_stock
           WHERE is_urd = @isUrd AND entry_date ${cmp} @cutoff
           GROUP BY metal`
        )
        .all({ cutoff, isUrd })

    /** Merge an opening and a closing snapshot into one row per metal. */
    const pairUp = (opening, closing) => {
      const seen = new Map()
      const put = (side, r) => {
        const m = seen.get(r.metal) || {
          metal: r.metal,
          opening: { gross_wt: 0, net_wt: 0, fine_wt: 0 },
          closing: { gross_wt: 0, net_wt: 0, fine_wt: 0 },
        }
        m[side] = {
          gross_wt: calc.r3(r.gross_wt), net_wt: calc.r3(r.net_wt), fine_wt: calc.r3(r.fine_wt),
        }
        seen.set(r.metal, m)
      }
      opening.forEach((r) => put('opening', r))
      closing.forEach((r) => put('closing', r))
      // Metals the shop actually deals in, in a stable order, so a metal that
      // only appears mid-period does not jump about between days.
      return [...seen.values()].sort(
        (a, b) => ['Gold', 'Silver', 'Platinum'].indexOf(a.metal) -
                  ['Gold', 'Silver', 'Platinum'].indexOf(b.metal)
      )
    }

    const metals = pairUp(
      weightsAt(range.from, '<', 0), weightsAt(range.to, '<=', 0)
    )
    const urdMetals = pairUp(
      weightsAt(range.from, '<', 1), weightsAt(range.to, '<=', 1)
    )
    const gold = metals.find((m) => m.metal === 'Gold')
    const urdGold = urdMetals.find((m) => m.metal === 'Gold')

    /**
     * Loose lots — mani, fuli, dori — opened and closed for the day, in grams.
     *
     * They cannot ride in the metal block above: that block is per metal and
     * every column of it is a metal weight, and beads have no fine weight to put
     * in the one column that matters there. So they get their own strip, per
     * item, which is the only way a shop counting its bead boxes can check the
     * day book against what is in front of it.
     */
    const looseAt = (cutoff, cmp) => new Map(db.prepare(
      `SELECT item_id, COALESCE(SUM(CASE WHEN direction='IN' THEN gross_wt
                                         ELSE -gross_wt END),0) wt
       FROM item_stock WHERE entry_date ${cmp} @cutoff GROUP BY item_id`
    ).all({ cutoff }).map((r) => [r.item_id, r.wt]))
    const looseOpen = looseAt(range.from, '<')
    const looseClose = looseAt(range.to, '<=')
    const looseItems = db
      .prepare(`SELECT id, name, uom FROM item WHERE stock_mode IN ('LOOSE_WT','LOOSE_QTY_WT') ORDER BY name`)
      .all()
      .map((i) => ({
        item_id: i.id, name: i.name, uom: i.uom,
        opening: calc.r3(looseOpen.get(i.id) || 0),
        closing: calc.r3(looseClose.get(i.id) || 0),
      }))
      // A lot that was empty all day tells the shopkeeper nothing and pushes the
      // rows that matter off the strip.
      .filter((r) => r.opening !== 0 || r.closing !== 0)

    /**
     * Every cash and bank account, not just "Cash Account". A shop with an SBI
     * terminal and a cash drawer needs both balances side by side; folding them
     * into one figure hides which of the two is actually short.
     */
    const moneyAccounts = db
      .prepare(
        `SELECT a.id, a.name, a.acc_type,
                COALESCE((SELECT SUM(e.debit - e.credit) FROM ledger_entry e
                          WHERE e.account_id = a.id AND e.entry_date < @from),0)
                  + CASE WHEN a.opening_dr_cr = 'Dr' THEN a.opening_balance ELSE -a.opening_balance END
                  AS opening,
                COALESCE((SELECT SUM(e.debit - e.credit) FROM ledger_entry e
                          WHERE e.account_id = a.id AND e.entry_date <= @to),0)
                  + CASE WHEN a.opening_dr_cr = 'Dr' THEN a.opening_balance ELSE -a.opening_balance END
                  AS closing
         FROM account a
         WHERE a.acc_type IN ('Cash','Bank') OR a.acc_group = 'Bank Accounts'
         ORDER BY a.acc_type DESC, a.code`
      )
      .all(range)
      .map((a) => ({
        ...a, opening: calc.r2(a.opening), closing: calc.r2(a.closing),
        movement: calc.r2(num(a.closing) - num(a.opening)),
      }))

    /**
     * "Today Received Details" — what came in, by how it was paid. Bills and
     * receipt vouchers both count; a day's takings are not only its invoices.
     */
    const byMode = new Map()
    const bump = (mode, v) => {
      const k = mode || 'Cash'
      byMode.set(k, calc.r2((byMode.get(k) || 0) + num(v)))
    }
    // A bill settled in more than one way is counted leg by leg — the split rows
    // are the truth for it, and its own payment_mode would otherwise book the
    // whole amount against the largest leg's mode alone.
    // A bill made from an order counts the order's advance as received, but
    // that money reached the till on the order date — those bills are taken
    // separately below, less the advance.
    const noAdvance = `NOT EXISTS (SELECT 1 FROM order_booking o
                                   WHERE o.sale_id = s.id AND o.advance_amount > 0)`
    db.prepare(
      `SELECT s.payment_mode, COALESCE(SUM(s.amount_received),0) v FROM sale s
       WHERE s.bill_date BETWEEN @from AND @to AND s.amount_received > 0
         AND NOT EXISTS (SELECT 1 FROM sale_payment p WHERE p.sale_id = s.id)
         AND ${noAdvance}
       GROUP BY s.payment_mode`
    ).all(range).forEach((r) => bump(r.payment_mode, r.v))
    db.prepare(
      `SELECT p.mode, COALESCE(SUM(p.amount),0) v FROM sale_payment p
       JOIN sale s ON s.id = p.sale_id
       WHERE s.bill_date BETWEEN @from AND @to AND ${noAdvance}
       GROUP BY p.mode`
    ).all(range).forEach((r) => bump(r.mode, r.v))
    // Only what those bills took beyond the advance, leg by leg exactly as the
    // bill posted it.
    const paysOf = db.prepare(`SELECT mode, amount FROM sale_payment WHERE sale_id = ? ORDER BY line_no`)
    db.prepare(
      `SELECT s.id, s.payment_mode, s.amount_received, SUM(o.advance_amount) advance
       FROM sale s JOIN order_booking o ON o.sale_id = s.id
       WHERE s.bill_date BETWEEN @from AND @to AND o.advance_amount > 0
       GROUP BY s.id`
    ).all(range).forEach((s) => {
      const pays = paysOf.all(s.id)
      const legs = pays.length ? pays : [{ mode: s.payment_mode, amount: s.amount_received }]
      advanceOffLegs(legs, s.advance).forEach((l) => bump(l.mode, l.amount))
    })
    // The advance itself, on the day the customer paid it. order.save books it
    // into the Cash Account, so it is cash here too.
    const advances = db.prepare(
      `SELECT COALESCE(SUM(advance_amount),0) v FROM order_booking
       WHERE order_date BETWEEN @from AND @to AND advance_amount > 0`
    ).get(range).v
    if (num(advances) > 0) bump('Cash', advances)
    db.prepare(
      `SELECT payment_type, COALESCE(SUM(amount),0) v FROM voucher
       WHERE kind = 'RECEIPT' AND voucher_date BETWEEN @from AND @to
       GROUP BY payment_type`
    ).all(range).forEach((r) => bump(r.payment_type, r.v))
    const receivedBy = [...byMode.entries()]
      .map(([mode, amount]) => ({ mode, amount }))
      .filter((r) => Math.abs(r.amount) >= 0.005)
      .sort((a, b) => b.amount - a.amount)

    const stockOpening = gold?.opening.fine_wt ?? 0
    const stockClosing = gold?.closing.fine_wt ?? 0
    const urdOpening = urdGold?.opening.fine_wt ?? 0
    const urdClosing = urdGold?.closing.fine_wt ?? 0

    // The legacy single `cash` pair is taken from the same rows as the per-account
    // list above rather than recomputed. Computing it separately meant it ignored
    // the account's opening balance, so one payload could report two different
    // opening figures for the same Cash Account.
    const cashRow = moneyAccounts.find((a) => a.name === 'Cash Account')

    return {
      range,
      sales, purchases,
      sales_return: salesReturn,
      purchase_return: purchaseReturnT,
      urd_bills: urdBills,
      settlements,
      receipts: Object.fromEntries(receipts.map((r) => [r.kind, r.amt])),
      // Gross / net / fine opening and closing, one row per metal, plus the same
      // for old gold taken in. `stock.gold_*` below stays as the single fine pair
      // it always was, so anything already reading it keeps working.
      metals, urdMetals, looseItems, receivedBy, accounts: moneyAccounts,
      stock: {
        gold_opening: calc.r3(stockOpening), gold_closing: calc.r3(stockClosing),
        urd_opening: calc.r3(urdOpening), urd_closing: calc.r3(urdClosing),
        // Split of the closing figure: pieces with tags vs metal still loose.
        tagged_closing: calc.r3(
          db.prepare(
            `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) v
             FROM loose_stock WHERE metal = 'Gold' AND is_tagged = 1 AND entry_date <= ?`
          ).get(range.to).v
        ),
        loose_closing: calc.r3(
          db.prepare(
            `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) v
             FROM loose_stock WHERE metal = 'Gold' AND is_tagged = 0 AND is_urd = 0 AND entry_date <= ?`
          ).get(range.to).v
        ),
      },
      cash: { opening: cashRow?.opening ?? 0, closing: cashRow?.closing ?? 0 },
    }
  },

  /** Outstanding debtors / creditors. */
  outstanding: ({ type = 'CUSTOMER' } = {}) =>
    party.list({ type }).filter((p) => Math.abs(num(p.balance)) > 0.009),

  /**
   * Reorder alert — items whose in-stock piece count has fallen below their
   * reorder level, docs/VIDEO-SPEC-2.md §7 gap #15. Only items with a level set
   * (> 0) are watched; `short` is how many to make/buy to get back to the level.
   */
  /**
   * Changeover check — the shop's OLD books against this one, side by side.
   *
   * Every figure in this app has been verified against tests. That is not the
   * same as being right, and no amount of testing makes it the same. The only
   * thing that settles it is running both systems over the same period and
   * seeing whether they agree — so this exists to make that possible rather
   * than to make it unnecessary.
   *
   * The shop types what its current system says as on a date; this returns its
   * own figure beside it and the difference. Anything that does not match is
   * listed with where to look, because "the debtors are out by 4,300" is only
   * useful if you can find which customer.
   *
   * `expected` values are optional — a blank one is reported as "not checked"
   * rather than as agreement, because an unanswered question is not a pass.
   */
  reconcile: ({ as_on, expected = {} } = {}) => {
    const db = get()
    const asOn = as_on || today()
    const fy = db.prepare(`SELECT fy_start FROM company WHERE id = 1`).get()
    const from = fy?.fy_start || '1900-01-01'
    // A changeover point before the configured financial year is valid: use an
    // all-time opening instead of passing an inverted range to the books.
    const b = computeBooks(db, { from: from > asOn ? '1900-01-01' : from, to: asOn })

    // Metal on hand, in fine grams — the number a physical count produces.
    const fineOnHand = calc.r3(db.prepare(
      `SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN fine_wt ELSE -fine_wt END),0) v
       FROM loose_stock WHERE metal = 'Gold' AND entry_date <= ?`).get(asOn).v)

    const has = (k) => expected[k] !== undefined && expected[k] !== null && expected[k] !== ''
    const line = (key, label, ours, unit, where) => {
      const checked = has(key)
      const theirs = checked ? num(expected[key]) : null
      const diff = checked ? calc.r2(num(ours) - theirs) : null
      // A gram is worth thousands, so weights get a tighter tolerance than money.
      const tol = unit === 'g' ? 0.005 : 0.5
      return {
        key, label, unit,
        ours: unit === 'g' ? calc.r3(ours) : calc.r2(ours),
        theirs, difference: diff,
        status: !checked ? 'not checked' : Math.abs(diff) <= tol ? 'agrees' : 'differs',
        where,
      }
    }

    const rows = [
      line('cash', 'Cash in hand', b.cash, '₹',
        'Cash Book — check the opening balance on the account first'),
      line('bank', 'Bank balance', b.bank, '₹',
        'Cash Book, switched to Bank Account'),
      line('debtors', 'Customers owe us', b.debtorTotal, '₹',
        'Outstanding → Money. Compare customer by customer'),
      line('creditors', 'We owe suppliers', b.creditorTotal, '₹',
        'Outstanding → Money, creditor side'),
      line('stock_fine', 'Gold on hand', fineOnHand, 'g',
        'Stock Report for tagged pieces; the rest is loose metal in the safe'),
      line('stock_value', 'Stock at cost', b.closingStock, '₹',
        'Stock Report → Value at Cost. Pieces with no Cost/Gm are excluded'),
      line('gst', 'GST payable', b.gstPayable, '₹',
        'GST Reports → GSTR-3B'),
      line('scheme', 'Scheme deposits held', b.gss, '₹',
        'MIS & Scheme Reports → Allocated'),
    ]

    const checked = rows.filter((r) => r.status !== 'not checked')
    const differing = checked.filter((r) => r.status === 'differs')
    return {
      as_on: asOn, from,
      rows,
      checked: checked.length,
      agreeing: checked.length - differing.length,
      differing: differing.length,
      // The party lists come back too: a debtors difference is chased customer
      // by customer, and having to open another screen to do it loses the thread.
      debtors: b.debtors, creditors: b.creditors,
      // Flagged rather than buried — an unpriced piece silently drags stock value
      // down and is the most common reason the stock figure will not tie.
      uncostedPieces: db.prepare(
        `SELECT COUNT(*) c FROM tag_stock WHERE status = 'IN_STOCK' AND purchase_rate <= 0`
      ).get().c,
    }
  },

  reorder: () =>
    get().prepare(
      `SELECT i.id, i.name, g.name AS group_name, i.reorder_level,
              COALESCE((SELECT COUNT(*) FROM tag_stock ts
                        WHERE ts.item_id = i.id AND ts.status = 'IN_STOCK'), 0) AS in_stock
       FROM item i LEFT JOIN item_group g ON g.id = i.item_group_id
       WHERE i.reorder_level > 0
       ORDER BY i.name`
    ).all()
      .map((r) => ({ ...r, short: Math.max(0, r.reorder_level - r.in_stock) }))
      .filter((r) => r.in_stock < r.reorder_level),

  /** GSTR-1 style B2B register. */
  gstRegister: ({ from, to }) =>
    get()
      .prepare(
        // "transaction" is a reserved word in SQLite — it must stay quoted.
        `SELECT s.bill_date AS date, s.bill_no AS invoice_no, 'Sales' AS "transaction",
                s.party_name, s.gst_amount,
                MAX(0, s.bill_amount - s.bill_discount - s.making_discount - s.loyalty_discount) AS taxable_value,
                s.total_amount AS invoice_value, p.gstin, s.state AS place_of_supply
         FROM sale s LEFT JOIN party p ON p.id = s.party_id
         WHERE s.bill_date BETWEEN @from AND @to AND s.gst_amount > 0
         ORDER BY s.bill_date, s.id`
      )
      .all({ from: from || '1900-01-01', to: to || '2999-12-31' }),

  /**
   * GST returns — docs/VIDEO-SPEC-2.md §5/§6, gap #22.
   *
   * GSTR-1 (outward / sales) and GSTR-2 (inward / purchases): one row per
   * document, split into CGST + SGST for a supply inside the shop's own state
   * and IGST for an inter-state one (place of supply vs the company's state), and
   * grouped B2B (the party has a GSTIN) vs B2C.
   */
  gstReturn: ({ direction = 'OUT', from, to } = {}) => {
    const db = get()
    const range = reportRange(from, to)
    const homeState = (company.read()?.state || '').trim().toLowerCase()
    if (!homeState) throw new Error('Set the company state before preparing a GST return.')
    const raw = direction === 'IN'
      ? db.prepare(
          `SELECT pu.invoice_date AS date, pu.invoice_no AS doc_no, 'Purchase invoice' AS doc_type, pu.party_name,
                  pu.bill_amount - pu.gst_amount - pu.tcs_amount - pu.sub_tax AS taxable,
                  pu.gst_amount, pu.bill_amount AS total,
                  pu.state AS place_of_supply, p.gstin
           FROM purchase pu LEFT JOIN party p ON p.id = pu.party_id
           WHERE pu.invoice_date BETWEEN @from AND @to AND pu.gst_amount > 0
           UNION ALL
           SELECT pr.return_date, pr.return_no, 'Purchase return (debit note)', pr.party_name,
                  -pr.bill_amount, -pr.gst_amount, -pr.total_amount,
                  COALESCE(pu.state, p.state, '') AS place_of_supply, p.gstin
           FROM purchase_return pr
           LEFT JOIN purchase pu ON pu.id = pr.against_purchase_id
           LEFT JOIN party p ON p.id = pr.party_id
           WHERE pr.return_date BETWEEN @from AND @to AND pr.gst_amount > 0
           UNION ALL
           SELECT ss.settle_date, ss.settle_no, 'Metal settlement', ss.party_name,
                  -ss.amount, -ss.gst_amount, -ss.bill_amount,
                  COALESCE(p.state, '') AS place_of_supply, p.gstin
           FROM stock_settlement ss LEFT JOIN party p ON p.id = ss.party_id
           WHERE ss.direction = 'OUT' AND ss.settle_date BETWEEN @from AND @to AND ss.gst_amount > 0
           UNION ALL
           SELECT r.invoice_date, r.invoice_no, 'Refinery service', r.party_name,
                  r.bill_amount - r.gst_amount, r.gst_amount, r.bill_amount,
                  r.state AS place_of_supply, p.gstin
           FROM refinery r LEFT JOIN party p ON p.id = r.party_id
           WHERE r.invoice_date BETWEEN @from AND @to AND r.gst_amount > 0
           ORDER BY date, doc_no`).all(range)
      : db.prepare(
          `SELECT s.bill_date AS date, s.bill_no AS doc_no, 'Sales invoice' AS doc_type, s.party_name,
                  MAX(0, s.bill_amount - s.bill_discount - s.making_discount - s.loyalty_discount) AS taxable,
                  s.gst_amount, s.total_amount AS total,
                  s.state AS place_of_supply, p.gstin,
                  'sale' AS source, s.id AS source_id, s.gst_pct AS rate, s.party_id,
                  NULL AS original_total, NULL AS original_date, s.gst_intra
           FROM sale s LEFT JOIN party p ON p.id = s.party_id
           WHERE s.bill_date BETWEEN @from AND @to AND s.gst_amount > 0
           UNION ALL
           SELECT sr.return_date, sr.return_no, 'Sales return (credit note)', sr.party_name,
                  -sr.bill_amount, -sr.gst_amount, -sr.total_amount,
                  COALESCE(s.state, p.state, '') AS place_of_supply, p.gstin,
                  'sale_return', sr.id, sr.gst_pct, sr.party_id, s.total_amount, s.bill_date, s.gst_intra
           FROM sale_return sr
           LEFT JOIN sale s ON s.id = sr.against_sale_id
           LEFT JOIN party p ON p.id = sr.party_id
           WHERE sr.return_date BETWEEN @from AND @to AND sr.gst_amount > 0
           UNION ALL
           SELECT ss.settle_date, ss.settle_no, 'Metal settlement', ss.party_name,
                  ss.amount, ss.gst_amount, ss.bill_amount,
                  COALESCE(p.state, '') AS place_of_supply, p.gstin,
                  'settlement', ss.id, ss.gst_pct, ss.party_id, NULL, NULL, NULL
           FROM stock_settlement ss LEFT JOIN party p ON p.id = ss.party_id
           WHERE ss.direction = 'IN' AND ss.settle_date BETWEEN @from AND @to AND ss.gst_amount > 0
           ORDER BY date, doc_no`).all(range)

    const rows = raw.map((r) => {
      const intra = r.gst_intra == null ? calc.isIntraState(r.place_of_supply, homeState) : Boolean(r.gst_intra)
      const gst = num(r.gst_amount)
      return {
        ...r,
        taxable: calc.r2(r.taxable), gst_amount: calc.r2(gst), total: calc.r2(r.total),
        ...calc.gstSplit(gst, intra),
        supply: intra ? 'Intra' : 'Inter',
        segment: String(r.gstin || '').trim() ? 'B2B' : 'B2C',
      }
    })
    const sub = (pred) => {
      const rs = rows.filter(pred)
      return {
        count: rs.length,
        taxable: calc.r2(rs.reduce((s, r) => s + r.taxable, 0)),
        gst: calc.r2(rs.reduce((s, r) => s + r.gst_amount, 0)),
      }
    }
    return {
      direction, rows,
      b2b: sub((r) => r.segment === 'B2B'),
      b2c: sub((r) => r.segment === 'B2C'),
      totals: {
        taxable: calc.r2(rows.reduce((s, r) => s + r.taxable, 0)),
        cgst: calc.r2(rows.reduce((s, r) => s + r.cgst, 0)),
        sgst: calc.r2(rows.reduce((s, r) => s + r.sgst, 0)),
        igst: calc.r2(rows.reduce((s, r) => s + r.igst, 0)),
        gst: calc.r2(rows.reduce((s, r) => s + r.gst_amount, 0)),
        total: calc.r2(rows.reduce((s, r) => s + r.total, 0)),
      },
    }
  },

  /**
   * GSTR-3B summary — output tax on sales, input tax credit on buys, and the net
   * cash payable. Same figures as the accounting books' GST line, laid out the
   * way the monthly return reads.
   */
  gstSummary: ({ from, to } = {}) => {
    const b = periodFigures(get(), reportRange(from, to))
    const net = calc.r2(b.gstOutput - b.gstInput)
    return {
      range: b.range,
      output_tax: b.gstOutput,
      input_tax: b.gstInput,
      net_payable: net > 0 ? net : 0,
      credit_carried: net < 0 ? -net : 0,
      tcs_collected: b.tcsPayable,
      tds_deducted: b.tdsPayable,
    }
  },

  /**
   * HSN-wise summary — sale lines grouped by HSN code, with taxable value and the
   * tax on it (apportioned from the bill's GST rate). Required in the GST return.
   */
  hsnSummary: ({ from, to, detail = false } = {}) => {
    const db = get()
    const range = reportRange(from, to)
    // Each line takes its share of the bill's taxable value and GST, as the
    // bill charged them. Summing the lines' own totals ignored the bill and
    // making discounts (so the HSN summary came out higher than the invoices
    // it summarises) and, on a weightwise bill, the metal actually settled.
    const lines = db.prepare(
      `SELECT COALESCE(NULLIF(TRIM(i.hsn),''),'—') AS hsn, i.qty, i.item_total,
              i.gross_wt, i.net_wt, s.id AS source_id,
              MAX(0, s.bill_amount - s.bill_discount - s.making_discount - s.loyalty_discount)
                AS bill_taxable,
              s.gst_amount,
              (SELECT SUM(i2.item_total) FROM sale_item i2 WHERE i2.sale_id = s.id) AS bill_lines
       FROM sale_item i JOIN sale s ON s.id = i.sale_id
       WHERE s.bill_date BETWEEN @from AND @to AND s.gst_not_required = 0
       ORDER BY s.id, i.line_no`).all(range)
    // A credit note reverses the original taxable supply.  Its individual
    // return lines do not persist tax columns, so apportion the document's
    // taxable value and GST by the value of the goods returned on each line,
    // exactly as invoice lines are apportioned above.
    const returns = db.prepare(
      `SELECT COALESCE(NULLIF(TRIM(si.hsn),''),NULLIF(TRIM(i.hsn),''),'—') AS hsn,
              ri.qty, ri.total_amount, ri.gross_wt, ri.net_wt, sr.id AS source_id,
              sr.bill_amount AS bill_taxable, sr.gst_amount,
              (SELECT SUM(ri2.total_amount) FROM sale_return_item ri2
               WHERE ri2.return_id = sr.id) AS bill_lines
       FROM sale_return_item ri
       JOIN sale_return sr ON sr.id = ri.return_id
       LEFT JOIN sale_item si ON si.sale_id = sr.against_sale_id AND si.line_no = ri.sale_line_no
       LEFT JOIN item i ON i.id = ri.item_id
       WHERE sr.return_date BETWEEN @from AND @to AND sr.gst_amount > 0
       ORDER BY sr.id, ri.line_no`).all(range)
    // Fine metal sold in a settlement is on GSTR-1 as an outward supply, so it
    // belongs here too, under the bullion heading for its metal.
    const BULLION_HSN = { Gold: '7108', Silver: '7106', Platinum: '7110' }
    const settlements = db.prepare(
      `SELECT id AS source_id, metal, amount, gst_amount, fine_wt AS net_wt FROM stock_settlement
       WHERE direction = 'IN' AND settle_date BETWEEN @from AND @to AND gst_amount > 0`).all(range)
    if (detail) return [
      ...lines.map(l => ({ ...l, source: 'sale', value: l.item_total })),
      ...returns.map(l => ({ ...l, source: 'sale_return', value: l.total_amount })),
      ...settlements.map(s => ({ ...s, source: 'settlement', value: s.amount, hsn: BULLION_HSN[s.metal] || '—' })),
    ]
    const byHsn = new Map()
    for (const s of settlements) {
      const hsn = BULLION_HSN[s.metal] || '—'
      const g = byHsn.get(hsn) || { hsn, lines: 0, qty: 0, taxable: 0, tax: 0 }
      g.lines += 1
      g.taxable += num(s.amount)
      g.tax += num(s.gst_amount)
      byHsn.set(hsn, g)
    }
    for (const l of lines) {
      const share = num(l.bill_lines) > 0 ? num(l.item_total) / num(l.bill_lines) : 0
      const g = byHsn.get(l.hsn) || { hsn: l.hsn, lines: 0, qty: 0, taxable: 0, tax: 0 }
      g.lines += 1
      g.qty += num(l.qty)
      g.taxable += num(l.bill_taxable) * share
      g.tax += num(l.gst_amount) * share
      byHsn.set(l.hsn, g)
    }
    for (const l of returns) {
      const share = num(l.bill_lines) > 0 ? num(l.total_amount) / num(l.bill_lines) : 0
      const g = byHsn.get(l.hsn) || { hsn: l.hsn, lines: 0, qty: 0, taxable: 0, tax: 0 }
      g.lines -= 1
      g.qty -= num(l.qty)
      g.taxable -= num(l.bill_taxable) * share
      g.tax -= num(l.gst_amount) * share
      byHsn.set(l.hsn, g)
    }
    const rows = [...byHsn.values()].sort((a, b) => b.taxable - a.taxable)
    return {
      rows: rows.map((r) => ({
        hsn: r.hsn, lines: r.lines, qty: calc.r3(r.qty),
        taxable: calc.r2(r.taxable), tax: calc.r2(r.tax),
      })),
      totals: {
        taxable: calc.r2(rows.reduce((s, r) => s + num(r.taxable), 0)),
        tax: calc.r2(rows.reduce((s, r) => s + num(r.tax), 0)),
      },
    }
  },

  /**
   * TCS collected on sales and TDS deducted from karagir labour, docs §6 — the
   * amounts the shop has withheld and must deposit.
   */
  tcsTds: ({ from, to } = {}) => {
    const db = get()
    const range = reportRange(from, to)
    const tcs = db.prepare(
      `SELECT bill_no AS doc_no, bill_date AS date, party_name, tcs_pct, tcs_amount AS amount
       FROM sale WHERE bill_date BETWEEN @from AND @to AND tcs_amount > 0
       ORDER BY bill_date, id`).all(range)
    const tds = db.prepare(
      `SELECT receive_no AS doc_no, receive_date AS date, karagir_name AS party_name,
              tds_pct, tds_amount AS amount
       FROM karagir_receive WHERE receive_date BETWEEN @from AND @to AND tds_amount > 0
       ORDER BY receive_date, id`).all(range)
    const sum = (rs) => calc.r2(rs.reduce((s, r) => s + num(r.amount), 0))
    return { tcs, tds, tcsTotal: sum(tcs), tdsTotal: sum(tds) }
  },

  /**
   * Trial Balance — every ledger head with its Dr or Cr balance, docs §5.
   *
   * Foots by construction: each document posted equal value to both sides, so
   * the only residual is proprietor's capital / opening differences, which is
   * shown as its own balancing line rather than swept under the rug.
   */
  trialBalance: ({ from, to } = {}) => {
    // A trial balance is an as-on statement. Its balances must not change when
    // a user merely changes the start of the comparison period.
    const range = reportRange('1900-01-01', to)
    const b = { ...periodFigures(get(), range), ...standingFigures(get(), range.to) }
    const dr = []
    const cr = []
    const put = (side, name, amount) => {
      if (Math.abs(amount) < 0.005) return
      ;(side === 'Dr' ? dr : cr).push({ name, amount: calc.r2(amount) })
    }
    // assets
    put('Dr', 'Cash Account', b.cash)
    put('Dr', 'Bank Account', b.bank)
    put('Dr', 'Sundry Debtors', b.debtorTotal)
    put('Dr', 'Purchase Return Settlement Receivable', b.purRetSettleReceivable)
    // liabilities
    put('Cr', 'Sundry Creditors', b.creditorTotal)
    put('Cr', 'Gold Saving Scheme', b.gss)
    put('Cr', 'Old Gold on Open Orders', b.orderUrdOpen)
    put('Cr', 'Purchase Return Settlement Payable', b.purRetSettlePayable)
    put(b.gstPayable >= 0 ? 'Cr' : 'Dr', 'GST Payable', Math.abs(b.gstPayable))
    put('Cr', 'TCS Payable', b.tcsPayable)
    put('Cr', 'TDS Payable', b.tdsPayable)
    put('Dr', 'TCS Receivable', b.tcsReceivable)
    b.otherHeads.forEach((h) => put(h.amount >= 0 ? 'Dr' : 'Cr', h.name, Math.abs(h.amount)))
    // income
    put('Cr', 'Sales Account', b.salesRevenue)
    put('Cr', 'Other Charges', b.otherCharges)
    b.incomeHeads.forEach((e) => put('Cr', e.name, e.amount))
    // direct + indirect expense
    put('Dr', 'Purchase Account', b.purchases)
    put('Dr', 'Old Gold Purchase', b.oldGold)
    put('Dr', 'Refining Charges', b.refiningCharges)
    put('Dr', 'Karagir Labour', b.karagirLabour)
    put('Dr', 'Discount Allowed', b.discountAllowed)
    b.expenseHeads.forEach((e) => put('Dr', e.name, e.amount))

    const drTotal = calc.r2(dr.reduce((s, r) => s + r.amount, 0))
    const crTotal = calc.r2(cr.reduce((s, r) => s + r.amount, 0))
    // Whatever is left over is capital brought forward / un-booked opening
    // differences. Park it on the light side so the two columns agree.
    const diff = calc.r2(drTotal - crTotal)
    if (Math.abs(diff) >= 0.005) {
      if (diff > 0) cr.push({ name: 'Capital / Opening Difference', amount: diff, balancing: true })
      else dr.push({ name: 'Capital / Opening Difference', amount: -diff, balancing: true })
    }
    const grand = calc.r2(Math.max(drTotal, crTotal))
    return { range: b.range, dr, cr, drTotal: grand, crTotal: grand, difference: diff }
  },

  /** Trading and Profit & Loss account for a period, docs §5. */
  profitAndLoss: ({ from, to, openingStock } = {}) => {
    const range = reportRange(from, to)
    const figures = periodFigures(get(), range)
    const b = { ...figures, ...profitFigures(get(), figures, stockOnHand(get(), range.to), openingStock) }
    // Trading account → Gross Profit
    const tradingDr = [
      { name: 'Opening Stock', amount: b.openStock },
      { name: 'Purchases', amount: b.purchases },
      { name: 'Old Gold Purchase', amount: b.oldGold },
    ].filter((r) => Math.abs(r.amount) >= 0.005)
    const tradingCr = [
      { name: 'Sales', amount: b.salesRevenue },
      { name: 'Other Charges', amount: b.otherCharges },
      { name: 'Closing Stock (at cost)', amount: b.closingStock },
    ].filter((r) => Math.abs(r.amount) >= 0.005)
    // Profit & Loss account → Net Profit
    const plDr = [
      { name: 'Refining Charges', amount: b.refiningCharges },
      { name: 'Karagir Labour', amount: b.karagirLabour },
      { name: 'Discount Allowed', amount: b.discountAllowed },
      ...b.expenseHeads,
    ].filter((r) => Math.abs(r.amount) >= 0.005)
    return {
      range: b.range,
      trading: { dr: tradingDr, cr: tradingCr, grossProfit: b.grossProfit },
      pl: {
        dr: plDr, indirectExpenses: b.indirectExpenses, netProfit: b.netProfit,
        cr: b.incomeHeads.filter((r) => Math.abs(r.amount) >= 0.005),
        otherIncome: b.otherIncome,
      },
      grossProfit: b.grossProfit, netProfit: b.netProfit,
    }
  },

  /**
   * Balance Sheet as-on a date, docs §5. Capital is the balancing figure, so
   * the statement always agrees; the period's Net Profit is shown inside it so
   * the reader can see how much of that capital the business just earned.
   */
  balanceSheet: ({ from, to, openingStock } = {}) => {
    // Assets and liabilities are as-on balances. Keep the requested period only
    // for the explanatory net-profit note shown against capital.
    const db = get()
    const range = reportRange(from, to)
    const allTime = periodFigures(db, reportRange('1900-01-01', to))
    const stock = stockOnHand(db, range.to)
    // Opening stock belongs to the profit note alone; nothing below reads an all-time one.
    const b = { ...allTime, ...standingFigures(db, range.to), ...profitFigures(db, allTime, stock, 0) }
    const period = profitFigures(db, periodFigures(db, range), stock, openingStock)
    const assets = [
      { name: 'Cash Account', amount: b.cash },
      { name: 'Bank Account', amount: b.bank },
      { name: 'Sundry Debtors', amount: b.debtorTotal },
      { name: 'Closing Stock (at cost)', amount: b.closingStock },
      { name: 'TCS Receivable', amount: b.tcsReceivable },
      { name: 'Purchase Return Settlement Receivable', amount: b.purRetSettleReceivable },
      ...b.otherHeads.filter((h) => h.amount > 0),
    ]
    // A net GST *credit* (we paid more than we collected) is money owed back to
    // us — an asset — so it swaps sides.
    if (b.gstPayable < -0.005) assets.push({ name: 'GST Receivable', amount: -b.gstPayable })
    const assetRows = assets.filter((r) => Math.abs(r.amount) >= 0.005)
    const assetTotal = calc.r2(assetRows.reduce((s, r) => s + r.amount, 0))

    const outsideLiabs = [
      { name: 'Sundry Creditors', amount: b.creditorTotal },
      { name: 'Gold Saving Scheme deposits', amount: b.gss },
      { name: 'Old Gold on Open Orders', amount: b.orderUrdOpen },
      { name: 'Purchase Return Settlement Payable', amount: b.purRetSettlePayable },
      { name: 'GST Payable', amount: b.gstPayable > 0.005 ? b.gstPayable : 0 },
      { name: 'TCS Payable', amount: b.tcsPayable },
      { name: 'TDS Payable', amount: b.tdsPayable },
      ...b.otherHeads.filter((h) => h.amount < 0).map((h) => ({ name: h.name, amount: -h.amount })),
    ].filter((r) => Math.abs(r.amount) >= 0.005)
    const outsideTotal = calc.r2(outsideLiabs.reduce((s, r) => s + r.amount, 0))
    // Capital is whatever makes the two sides meet. Of that, the period's profit
    // is called out separately.
    const capital = calc.r2(assetTotal - outsideTotal)
    const liabRows = [
      { name: 'Capital Account', amount: capital, note: `incl. period net profit ${period.netProfit.toFixed(2)}` },
      ...outsideLiabs,
    ]
    return {
      range: b.range,
      assets: assetRows, liabilities: liabRows,
      assetTotal, liabilityTotal: calc.r2(capital + outsideTotal),
      capital, netProfit: period.netProfit,
    }
  },

  /** Dashboard tiles. */
  dashboard: () => {
    const db = get()
    const t = today()
    const monthStart = t.slice(0, 8) + '01'
    const todaySales = db
      .prepare(`SELECT COALESCE(SUM(total_amount),0) v, COUNT(*) n FROM sale WHERE bill_date = ?`)
      .get(t)
    const monthSales = db
      .prepare(`SELECT COALESCE(SUM(total_amount),0) v, COUNT(*) n FROM sale WHERE bill_date >= ?`)
      .get(monthStart)
    const stock = db
      .prepare(
        `SELECT COUNT(*) pieces, COALESCE(SUM(gross_wt),0) gross, COALESCE(SUM(final_wt),0) fine
         FROM tag_stock WHERE status = 'IN_STOCK'`
      )
      .get()
    const receivable = db
      .prepare(
        `SELECT COALESCE(SUM(bal),0) v FROM (
           SELECT p.opening_balance * (CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)
             + COALESCE((SELECT SUM(l.debit-l.credit) FROM ledger_entry l WHERE l.party_id=p.id),0) AS bal
           FROM party p WHERE p.party_type='CUSTOMER')
         WHERE bal > 0`
      )
      .get()
    const recent = db
      .prepare(
        `SELECT id, bill_no, bill_date, party_name, total_amount
         FROM sale ORDER BY id DESC LIMIT 8`
      )
      .all()
    return {
      todaySales, monthSales, stock,
      receivable: calc.r2(receivable.v),
      customers: db.prepare(`SELECT COUNT(*) c FROM party WHERE party_type='CUSTOMER'`).get().c,
      recent,
    }
  },
}

module.exports = {
  company, settings,
  itemType, itemGroup, design, item, rateMaster, gridPref, branch, stockTransfer,
  tagStock, looseStock, looseItem, party, account, series,
  sale: { ...sale, page: erp.docs.salePage },
  urd: { ...urd, page: erp.docs.urdPage },
  purchase: { ...purchase, page: erp.docs.purchasePage },
  refinery: { ...refinery, page: erp.docs.refineryPage },
  order: { ...order, page: erp.docs.orderPage },
  voucher: { ...voucher, page: erp.docs.voucherPage },
  stockSettlement: { ...stockSettlement, page: erp.docs.settlementPage },
  saleReturn: { ...saleReturn, page: erp.docs.saleReturnPage },
  purchaseReturn: { ...purchaseReturn, page: erp.docs.purchaseReturnPage },
  karagir, gss, goldLoans, staff,
  reports: { ...reports, dashboardV2: erp.dashboardV2 },
  metalRate: require('./metal-rate.cjs').metalRate,
  audit: { list: erp.audit.list, facets: erp.audit.facets },
  approvals: {
    request: erp.approvals.request, decide: erp.approvals.decide, cancel: erp.approvals.cancel, list: erp.approvals.list,
  },
  holds: {
    place: (p) => erp.availability.placeHold(get(), p),
    release: (p) => erp.availability.releaseHold(get(), p),
    sweep: () => erp.availability.sweepExpired(get(), 'system'),
  },
  parked: {
    list: erp.parkedBills.list, read: erp.parkedBills.read, park: erp.parkedBills.park,
    discard: erp.parkedBills.discard, finalize: erp.parkedBills.finalize,
  },
  stockCount: {
    create: erp.stockCounts.create, read: erp.stockCounts.read, list: erp.stockCounts.list,
    scan: erp.stockCounts.scan, scanMany: erp.stockCounts.scanMany, setStatus: erp.stockCounts.setStatus, discrepancies: erp.stockCounts.discrepancies,
    sheet: erp.stockCounts.sheet,
  },
  closing: {
    open: erp.closing.open, read: erp.closing.read, list: erp.closing.list, saveCount: erp.closing.saveCount,
    saveCounts: erp.closing.saveCounts,
    match: erp.closing.matchSettlement, submit: erp.closing.submit, approve: erp.closing.approve, reopen: erp.closing.reopen,
  },
  repairs: {
    create: erp.repairs.create, update: erp.repairs.update, read: erp.repairs.read, list: erp.repairs.list,
    transition: erp.repairs.transition, addAttachment: erp.repairs.addAttachment,
  },
  reservations: {
    create: erp.custody.createReservation, set: erp.custody.setReservation,
    list: erp.custody.listReservations, sweep: () => erp.custody.sweepReservations('system'),
  },
  sellerGoods: {
    issue: erp.sellerGoods.issue, returnItems: erp.sellerGoods.returnItems, read: erp.sellerGoods.read,
    list: erp.sellerGoods.list, summary: erp.sellerGoods.summary,
  },
  memos: { issue: erp.custody.issueMemo, close: erp.custody.closeMemo, list: erp.custody.listMemos },
  hallmark: {
    create: erp.hallmarking.create, read: erp.hallmarking.read, list: erp.hallmarking.list,
    dispatch: erp.hallmarking.dispatch, cancel: erp.hallmarking.cancel, receive: erp.hallmarking.receive,
  },
  catalogue: {
    categories: erp.catalogue.listCategories, saveCategory: erp.catalogue.saveCategory,
    saveAlias: erp.catalogue.saveAlias, removeAlias: erp.catalogue.removeAlias, aliasSearch: erp.catalogue.searchWithAliases,
    previewCsv: erp.catalogue.previewCatalogueCsv, commitCsv: erp.catalogue.commitCatalogueCsv,
    mergeItems: erp.catalogue.mergeItems, unresolved: erp.catalogue.unresolvedValues,
  },
  customer: { summary: erp.customerSummary },
  calc: {
    saleTotals: (p) => calc.saleTotals(p.head, p.items, p.urds, p.metals),
    urdTotals: (p) => calc.urdTotals(p.head, p.urds),
    amountInWords: ({ amount }) => calc.amountInWords(amount),
  },
}

// Same-day and Daily Closing locks on saved documents (see doclock.cjs).
require('./doclock.cjs').install(module.exports)
