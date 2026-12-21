/**
 * RFID: chips linked to pieces, found wherever a tag is, and swept in bulk
 * into a stock count. Off by default, and off means nothing changes.
 *    npx electron ./test/rfid.cjs
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))
const E = (n) => 'E2801160600002' + String(n).padStart(10, '0')
const DAY = '2026-12-22'

app.whenReady().then(() => {
  const db = require('../electron/db.cjs')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-rfid-'))
  db.open(tmp)
  const api = require('../electron/api.cjs')
  const rfid = require('../electron/rfid.cjs')
  const ok = (m) => console.log('PASS: ' + m)
  const item = (() => {
    const g = api.itemGroup.list().find((x) => x.name === '22K Gold')
    return api.item.save({ name: 'Gold Ring', item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
  })()
  api.tagStock.saveBatch({ itemId: item, rows: Array.from({ length: 5 }, (_, i) => (
    { gross_wt: 5 + i, purity: 91.6, entry_date: DAY, location: i === 4 ? 'Locker' : 'Shop' })) })
  const [a, b, c, d, locker] = api.tagStock.list({ status: 'IN_STOCK' }).sort((x, y) => x.id - y.id)
  const on = (v) => api.settings.set({ key: 'rfid_enabled', value: v ? '1' : '' })
  const link = (p, n, extra = {}) => api.tagStock.linkRfid({ id: p.id, code: E(n), actor: 'kau', ...extra })

  try {
    // ── off by default ──
    assert.throws(() => link(a, 1), /Settings/)
    on(true)

    // ── linking ──
    assert.equal(api.tagStock.linkRfid({ id: a.id, code: ' ' + E(1).toLowerCase() + '\n' }).rfid, E(1))
    link(b, 2); link(locker, 5)
    assert.throws(() => link(c, 1), new RegExp(`already on ${a.tag}`))
    assert.throws(() => link(a, 9), /already has/)
    assert.throws(() => api.tagStock.linkRfid({ id: c.id, code: b.tag }), /barcode/)
    for (const bad of ['', '12', 'hello world', 'ABCDEFGH']) {
      assert.throws(() => api.tagStock.linkRfid({ id: c.id, code: bad }), /RFID/, bad)
    }
    link(a, 9, { replace: true }); link(a, 1, { replace: true })
    assert.equal(api.tagStock.rfidCheck({ code: E(9) }).piece, null)
    assert.equal(api.tagStock.rfidCheck({ code: E(1) }).piece.tag, a.tag)
    const log = api.audit.list({ entity: 'tag_stock', entity_id: a.id }).rows
    assert.equal(log.length, 3)
    assert.equal(log[0].actor, 'kau')
    ok('a chip links to one piece; repeats, barcodes and junk are refused; changes are logged')

    // ── lookups ──
    assert.equal(api.tagStock.findByTag({ tag: E(1) }).tag, a.tag)
    assert.equal(api.tagStock.findByTag({ tag: a.tag.toLowerCase() }).tag, a.tag)
    assert.equal(api.tagStock.exact({ tag: E(2).toLowerCase() })[0].tag, b.tag)
    assert.equal(api.tagStock.searchPaged({ q: E(2) }).rows[0].tag, b.tag)
    assert.equal(api.tagStock.searchPaged({ q: 'Gold' }).total, 5)
    assert.equal(api.tagStock.page({ status: 'IN_STOCK', rfid: 'MISSING' }).total, 2)
    assert.equal(api.tagStock.page({ status: 'IN_STOCK', rfid: 'PRESENT' }).total, 3)
    on(false)
    assert.equal(api.tagStock.findByTag({ tag: E(1) }), undefined)
    assert.equal(api.tagStock.exact({ tag: E(1) }).length, 0)
    assert.equal(api.tagStock.searchPaged({ q: E(1) }).total, 0)
    on(true)
    ok('chips find their piece on every lookup, and not at all while RFID is off')

    // ── reading what a reader or handheld sends ──
    const codes = (t) => rfid.parseCodes(t).codes
    assert.deepEqual(codes(`${E(1)}\r\n${E(2)}\n\n`), [E(1), E(2)])
    assert.deepEqual(codes(`${E(1)} ${E(2)}`), [E(1), E(2)])
    assert.deepEqual(codes('E2 80 11 60 60 00 02 00 00 00 00 01'), [E(1).slice(0, 14) + '0000000001'])
    assert.deepEqual(codes(`No,Time,EPC,Count,RSSI\n1,2026-12-22 10:00:01,"${E(1)}",412,-54\n2,2026-12-22 10:00:02,${E(2)},9,-60`), [E(1), E(2)])
    assert.deepEqual(codes(`1;22-12-26 10:00:01;${E(3)};412`), [E(3)])
    assert.deepEqual(codes(`\uFEFFEPC\n${E(1)}`), [E(1)])
    assert.equal(rfid.parseCodes(`Name,Count\nshelf one,4\n1,${E(1)}`).skipped, 2)
    assert.throws(() => rfid.parseCodes('x'.repeat(6e6)), /too large/)
    ok('plain lists and handheld CSV files give only the chip numbers')

    // ── counting ──
    const s = api.stockCount.create({ scope: { location: 'Shop' }, business_date: DAY })
    const sweep = (text) => api.stockCount.scanMany({ session_id: s.id, text })
    const scans = () => db.get().prepare('SELECT COUNT(*) n FROM stock_count_scan WHERE session_id=?').get(s.id).n
    const tally = (r) => r.results.map((x) => x.classification).sort().join()
    let r = sweep([E(1), E(2), E(1), E(1), c.tag, E(5), E(77), E(77)].join('\n'))
    assert.equal(tally(r), 'MATCHED,MATCHED,MATCHED,OUTSIDE_SCOPE,UNKNOWN')
    assert.equal(r.repeats, 3)
    const n = scans()
    assert.equal(n, 5)
    r = sweep(Array(300).fill([E(1), a.tag, E(5), E(77)].join('\n')).join('\n'))
    assert.equal(r.results.length, 0)
    assert.equal(scans(), n)
    const sheet = api.stockCount.sheet({ session_id: s.id })
    assert.equal(sheet.rows.filter((x) => x.found).length, 3)
    assert.equal(sheet.rows.find((x) => !x.found).rfid, '')
    assert.equal(sheet.extras.length, 2)
    link(d, 77)                       // linked halfway through the count
    assert.equal(tally(sweep(E(77))), 'MATCHED')
    const after = api.stockCount.sheet({ session_id: s.id })
    assert.equal(after.extras.length, 1)
    assert.ok(after.rows.every((x) => x.found))
    // One at a time, as the old scan box sends them, works with a chip too.
    assert.equal(api.stockCount.scan({ session_id: s.id, raw: E(1) }).classification, 'DUPLICATE')
    api.stockCount.setStatus({ id: s.id, status: 'PAUSED' })
    assert.throws(() => sweep(E(1)), /paused/)
    ok('a sweep finds each piece once, mixes with barcodes, and ignores repeats')

    // ── selling frees the chip; stock that is only out does not ──
    db.get().prepare(`UPDATE tag_stock SET status='ISSUED' WHERE id=?`).run(a.id)
    assert.throws(() => link(d, 1, { replace: true }), /already on/)
    db.get().prepare(`UPDATE tag_stock SET status='SOLD' WHERE id=?`).run(a.id)
    assert.throws(() => link(a, 40, { replace: true }), /not in stock/)
    link(d, 1, { replace: true })
    assert.equal(api.tagStock.findByTag({ tag: E(1) }).tag, d.tag)
    assert.equal(api.tagStock.findByTag({ tag: a.tag }).rfid, '')
    api.tagStock.unlinkRfid({ id: d.id })
    assert.equal(api.tagStock.findByTag({ tag: E(1) }), undefined)
    ok('a sold piece gives its chip up, an issued one keeps it')

    // ── editing a piece keeps its chip ──
    api.tagStock.updateRows({ rows: [{ id: b.id, gross_wt: 6.5 }] })
    assert.equal(api.tagStock.findByTag({ tag: b.tag }).rfid, E(2))

    // ── a shop's existing database gains the column ──
    db.get().exec('DROP INDEX idx_stock_rfid; ALTER TABLE tag_stock DROP COLUMN rfid')
    db.close?.()
    db.open(tmp)
    assert.equal(api.tagStock.findByTag({ tag: b.tag }).rfid, '')
    ok('an older database is upgraded with every piece unlinked')
    app.exit(0)
  } catch (e) { console.error('FAIL', e); app.exit(1) }
})
