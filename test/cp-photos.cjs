const { app, nativeImage } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-photos-'))
app.setPath('userData', tmp)
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs'); db.open(tmp)
  const photos = require('../electron/photos.cjs')
  const backup = require('../electron/backup.cjs')
  const api = require('../electron/api.cjs')
  let pass = 0
  const check = (name, fn) => { fn(); pass++; console.log('PASS', name) }
  try {
    const img = nativeImage.createFromBuffer(Buffer.alloc(1500 * 1000 * 4, 180), { width: 1500, height: 1000 })
    const dataUrl = img.toDataURL()
    const group = api.itemGroup.list().find(g => g.name === '22K Gold')
    const item = name => api.item.save({ name, item_group_id: group.id, item_type_id: group.item_type_id,
      design_id: null, stock_mode: 'TAG', weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '' })
    const first = item('Photo ring')
    const add = (ownerType, ownerId) => photos.add({ ownerType, ownerId, source: 'camera', dataUrl })
    const id = await add('item', first)
    const row = db.get().prepare('SELECT * FROM photo WHERE id=?').get(id)
    check('resize and thumbnail', () => { assert.equal(row.width, 1280); assert.ok(row.thumb.length); assert.equal(nativeImage.createFromBuffer(row.thumb).getSize().width, 240) })
    check('thumbnail list and full image', () => { assert.match(photos.list({ownerType:'item',ownerId:first})[0].thumb, /^data:image\/jpeg;base64,/); assert.match(photos.get({id}), /^data:image\/jpeg;base64,/) })
    check('staff cannot remove', () => { const auth = require('../electron/auth.cjs'); assert.equal(auth.can('staff','edit_saved'), false); assert.match(fs.readFileSync(path.join(__dirname, '../electron/main.cjs'),'utf8'), /'photo:remove': 'edit_saved'/) })
    check('reject non-image', () => assert.throws(() => photos.decodeInput('data:text/plain;base64,YQ=='), /image/i))
    check('reject oversized', () => assert.throws(() => photos.decodeInput('data:image/png;base64,' + Buffer.alloc(15*1024*1024+1).toString('base64')), /large/i))
    for (let i=0;i<5;i++) await add('item', first)
    await assert.rejects(add('item', first), /6/); pass++
    const survivor = item('Surviving ring')
    const missing = item('Ring without a photo')
    const survivorPhoto = await add('item', survivor)
    check('batch returns one oldest thumbnail per requested owner', () => {
      const batch = photos.firstThumbs({ ownerType: 'item', ownerIds: [missing, survivor, first, first] })
      assert.deepEqual(batch.map(r => [r.ownerId, r.id]), [[survivor, survivorPhoto], [first, id]])
      assert.equal(batch[1].thumb, photos.list({ ownerType: 'item', ownerId: first })[0].thumb)
      assert.deepEqual(photos.firstThumbs({ ownerType: 'item', ownerIds: [] }), [])
      assert.throws(() => photos.firstThumbs({ ownerType: 'not-an-owner', ownerIds: [] }), /saved record/)
    })
    api.catalogue.mergeItems({ from_id: first, into_id: survivor })
    check('merge moves all photos without truncating the source', () => {
      assert.equal(photos.list({ ownerType: 'item', ownerId: first }).length, 0)
      assert.equal(photos.list({ ownerType: 'item', ownerId: survivor }).length, 7)
    })
    api.item.remove({ id: survivor })
    check('item delete removes photos', () => assert.throws(() => photos.get({ id }), /not found/))
    await assert.rejects(add('item', first), /saved record/); pass++
    const tagItem = item('Tagged ring')
    api.tagStock.saveBatch({ itemId: tagItem, rows: [{ gross_wt: 2, purity: 91.6 }] })
    const tag = api.tagStock.list({ status: 'IN_STOCK' }).find(r => r.item_id === tagItem)
    const customer = api.party.save({ name: 'Photo customer', party_type: 'CUSTOMER' })
    const order = api.order.save({ head: { party_id: customer }, items: [
      { item_id: tagItem, item_name: 'Tagged ring', gross_wt: 2, purity: 91.6, qty: 1 },
    ] })
    const tagPhoto = await add('tag', tag.id)
    const orderPhoto = await add('order', order.id)
    db.get().exec("CREATE TRIGGER block_test_tag_delete BEFORE DELETE ON tag_stock BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    check('failed owner delete rolls back photo cleanup', () => {
      assert.throws(() => api.tagStock.remove({ id: tag.id }), /blocked/)
      assert.match(photos.get({ id: tagPhoto }), /^data:image\//)
    })
    db.get().exec('DROP TRIGGER block_test_tag_delete')
    api.tagStock.remove({ id: tag.id })
    api.order.remove({ id: order.id })
    check('tag and order delete remove photos', () => {
      for (const removed of [tagPhoto, orderPhoto]) assert.throws(() => photos.get({ id: removed }), /not found/)
    })
    for (let i=0;i<100;i++) await add('item', item(`Backup ring ${i}`))
    const file=path.join(tmp,'backup.db'); await backup.snapshot(db.get(),file)
    const size=fs.statSync(file).size; check('100 photos under 25 MB', () => assert.ok(size < 25*1024*1024)); console.log('DB bytes:',size)
    db.get().prepare('DELETE FROM photo').run()
    await backup.restore({ filePath:file, dataDir:path.join(tmp,'data'), db })
    check('photos survive backup and restore', () => assert.equal(db.get().prepare('SELECT COUNT(*) n FROM photo').get().n,100))
    const repair = api.repairs.create({ customer_id: customer, description: 'Polish', estimate: 250 })
    const loan = api.goldLoans.create({
      party_id: customer, packet_no: 'PHOTO-1', kyc_type: 'PAN', kyc_ref: 'TEST1',
      loan_date: '2026-09-01', maturity_date: '2027-09-01',
      article_description: 'Pendant', gross_wt: 10, net_wt: 10, purity: 91.6, market_rate: 6000,
      principal: 10000, annual_rate: 12, term_months: 12,
    })
    const repairPhoto = await add('repair', repair.id)
    const loanPhoto = await add('loan', loan.id)
    api.repairs.transition({ id: repair.id, to: 'CANCELLED', actor: 'owner' })
    check('repair cancellation keeps its saved photo', () => assert.match(photos.get({ id: repairPhoto }), /^data:image\//))
    await backup.clearEntries({ dataDir: path.join(tmp, 'data'), db })
    check('clear entries removes repair and loan photos and keeps item photos', () => {
      for (const removed of [repairPhoto, loanPhoto]) assert.throws(() => photos.get({ id: removed }), /not found/)
      assert.equal(db.get().prepare("SELECT COUNT(*) n FROM photo WHERE owner_type='item'").get().n, 100)
    })
    console.log(`${pass} passed, 0 failed`)
  } finally { db.close(); fs.rmSync(tmp,{recursive:true,force:true}) }
}).then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1) })
