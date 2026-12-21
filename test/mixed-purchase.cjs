/**
 * One assorted supplier lot can be bought without creating a fake item master,
 * then split into different real items from Tag & Barcode.
 *   npm run test:mixed-purchase
 */
const { app } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

let pass = 0
let fail = 0
function check(label, actual, expected, tol = 0.005) {
  const ok = typeof expected === 'number'
    ? Math.abs(Number(actual) - expected) <= tol
    : String(actual) === String(expected)
  if (ok) { pass++; console.log(`  PASS  ${label} = ${actual}`) }
  else { fail++; console.log(`  FAIL  ${label}: got ${actual}, expected ${expected}`) }
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-run-')))

app.whenReady().then(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-mixed-purchase-'))
  const db = require('../electron/db.cjs')
  db.open(tmp)
  const api = require('../electron/api.cjs')
  try {
    const g = api.itemGroup.list().find((x) => x.name === '22K Gold')
    const makeItem = (name) => api.item.save({
      name, item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'TAG',
      uom: 'GRAM', hsn: '7113', image: '',
    })
    const ring = makeItem('Mixed Lot Ring')
    const pendant = makeItem('Mixed Lot Pendant')
    const supplier = api.party.save({ name: 'Assorted Lot Supplier', party_type: 'SUPPLIER' })
    const before = api.looseStock.summary({ metal: 'Gold' }).available_fine

    const purchase = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-10-18', party_id: supplier,
        party_name: 'Assorted Lot Supplier', metal: 'Gold', is_credit: 1,
        gst_pct: 0, paid_amount: 0,
      },
      items: [{
        item_id: null, item_name: 'Mixed / Miscellaneous Metal', qty: 20,
        gross_wt: 100, stone_wt: 0, net_wt: 100, purity: 91.6,
        rate: 7000, wastage_pct: 0, hallmark_charges: 0,
      }],
    })

    const saved = api.purchase.read({ id: purchase.id })
    check('mixed line needs no item master', saved.items[0].item_id, 'null')
    check('mixed line name survives reopen', saved.items[0].item_name, 'Mixed / Miscellaneous Metal')
    check('whole mixed lot waits for labels', saved.tally.pending_net, 100)
    check('mixed lot enters the loose gold pool',
      api.looseStock.summary({ metal: 'Gold' }).available_fine, before + 91.6)
    check('purchase appears in Tag & Barcode',
      api.purchase.openForTagging({ metal: 'Gold' }).some((p) => p.id === purchase.id), 'true')

    api.looseStock.convert({
      itemId: ring, purchaseId: purchase.id, entry_date: '2026-10-18',
      rows: [
        { gross_wt: 20, purity: 91.6, qty: 1 },
        { gross_wt: 20, purity: 91.6, qty: 1 },
      ],
    })
    check('rings use part of the mixed purchase', api.purchase.tally({ id: purchase.id }).pending_net, 60)

    api.looseStock.convert({
      itemId: pendant, purchaseId: purchase.id, entry_date: '2026-10-18',
      rows: [
        { gross_wt: 30, purity: 91.6, qty: 1 },
        { gross_wt: 30, purity: 91.6, qty: 1 },
      ],
    })
    const tally = api.purchase.tally({ id: purchase.id })
    check('different item types share the purchase', new Set(tally.tags.map((t) => t.item_name)).size, 2)
    check('mixed purchase fully tallies', tally.status, 'TALLIED')
    check('all four resulting pieces are linked', tally.tagged_pieces, 4)
    check('metal changed form without being duplicated',
      api.looseStock.summary({ metal: 'Gold' }).available_fine, before)

    const mani = api.item.save({
      name: 'Mixed Lot Mani', item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_WT',
      uom: 'GRAM', hsn: '7113', image: '',
    })
    const fuli = api.item.save({
      name: 'Mixed Lot Fuli', item_type_id: g.item_type_id, item_group_id: g.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_WT',
      uom: 'GRAM', hsn: '7113', image: '',
    })
    const allocatedPurchase = api.purchase.save({
      head: {
        prefix: 'MI', invoice_date: '2026-10-19', party_id: supplier,
        party_name: 'Assorted Lot Supplier', metal: 'Gold', is_credit: 1,
        gst_pct: 0, paid_amount: 0,
      },
      items: [{
        item_id: null, item_name: 'Mixed / Miscellaneous Metal', qty: 0,
        gross_wt: 500, stone_wt: 0, net_wt: 500, purity: 91.6,
        rate: 700, wastage_pct: 0, hallmark_charges: 0,
        allocations: [
          { item_id: mani, gross_wt: 100 },
          { item_id: fuli, gross_wt: 100 },
        ],
      }],
    })
    const splitPurchase = api.purchase.read({ id: allocatedPurchase.id })
    const maniRow = api.item.list().find((x) => x.id === mani)
    const fuliRow = api.item.list().find((x) => x.id === fuli)
    check('saved mixed purchase keeps both allocations', splitPurchase.items[0].allocations.length, 2)
    check('allocated Mani appears in loose stock', maniRow.loose_wt, 100)
    check('allocated Fuli appears in loose stock', fuliRow.loose_wt, 100)
    check('only 300 g remains available to tag', splitPurchase.tally.pending_net, 300)
    check('metal pool receives only unallocated 300 g fine weight',
      api.looseStock.summary({ metal: 'Gold' }).available_fine, 274.8)
  } catch (e) {
    fail++
    console.error(e)
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  db.close()
  app.exit(fail ? 1 : 0)
})
