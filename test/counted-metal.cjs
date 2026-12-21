const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const db = require('../electron/db.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-counted-metal-'))
db.open(root)
const api = require('../electron/api.cjs')
try {
  const group = api.itemGroup.list().find(x => x.name === '22K Gold')
  const coin = api.item.save({ name: '22K Coin', item_type_id: group.item_type_id, item_group_id: group.id,
    design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_QTY_WT', uom: 'PCS', hsn: '7113', image: '' })
  const supplier = api.party.save({ name: 'Coin supplier', party_type: 'SUPPLIER' })
  const customer = api.party.save({ name: 'Coin customer', party_type: 'CUSTOMER' })
  const b = () => api.looseItem.balances().find(x => x.id === coin)
  const metal = () => api.looseStock.summary({ metal: 'Gold' })
  const purchase = api.purchase.save({ head: { prefix: 'PUR', invoice_date: '2026-10-01', party_id: supplier,
    party_name: 'Coin supplier', metal: 'Gold', gst_not_required: 1, amount_paid: 0 }, items: [{
      item_id: coin, item_name: '22K Coin', qty: 10, gross_wt: 80, net_wt: 80, purity: 91.6,
      rate: 7000, wastage_pct: 0, direction: 'IN' }] })
  assert.equal(b().balance_qty, 10); assert.equal(b().balance_wt, 80)
  assert.equal(metal().tagged_fine, 73.28); assert.equal(metal().total_fine, 73.28)
  const reopened = api.purchase.read({ id: purchase.id }).items[0]
  assert.equal(reopened.is_loose, 0); assert.equal(reopened.is_counted_metal, 1)
  assert.equal(api.purchase.read({ id: purchase.id }).tally.bought_net, 0)
  assert.equal(api.party.metalBalance({ id: supplier }).balance, -73.28)
  const sale = api.sale.save({ head: { prefix: 'COM', bill_date: '2026-10-01', party_id: customer,
    party_name: 'Coin customer', weightwise: 1 }, metals: [{metal:'Gold', balance_wt:0, rate_per_gm:7500}], items: [{ item_id: coin, item_name: '22K Coin', qty: 2,
      gross_wt: 16, net_wt: 16, purity: 91.6, rate_per_gm: 7500 }] })
  assert.equal(b().balance_qty, 8); assert.equal(b().balance_wt, 64)
  assert.equal(metal().tagged_fine, 58.624)
  assert.equal(api.party.metalBalance({ id: customer }).balance, 14.656)
  assert.throws(() => api.sale.save({ head: { prefix:'COM', bill_date:'2026-10-01', party_id:customer,
    party_name:'Coin customer', gst_not_required:1, payment_mode:'Cash', amount_received:0 }, items:[{
      item_id:coin,item_name:'22K Coin',qty:9,gross_wt:72,net_wt:72,purity:91.6,rate_per_gm:7500 }] }))
  api.saleReturn.save({ head: { prefix:'SR', return_date:'2026-10-01', party_id:customer,
    party_name:'Coin customer', against_sale_id:sale.id, gst_pct:0 }, items:[{ item_id:coin,item_name:'22K Coin',
      qty:2,gross_wt:16,net_wt:16,purity:91.6,rate_per_gm:7500 }] })
  assert.equal(b().balance_qty, 10); assert.equal(b().balance_wt, 80)
  assert.equal(metal().tagged_fine, 73.28)
  const pret = api.purchaseReturn.save({ head:{ prefix:'PR', return_date:'2026-10-01', party_id:supplier,
    party_name:'Coin supplier', against_purchase_id:purchase.id, gst_pct:0 }, items:[{item_id:coin,item_name:'22K Coin',
      qty:1,gross_wt:8,net_wt:8,purity:91.6,rate_per_gm:7000}] })
  assert.equal(b().balance_qty, 9); assert.equal(metal().tagged_fine, 65.952)
  api.purchaseReturn.remove({ id: pret.id })
  assert.equal(b().balance_qty, 10); assert.equal(metal().tagged_fine, 73.28)
  assert.deepEqual(db.get().pragma('foreign_key_check'), [])
  console.log('PASS counted metal purchase, sale, return, supplier return, metal khata and stock conservation')
} finally { db.close() }
