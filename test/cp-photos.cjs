const { app, nativeImage } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-photos-'))
app.setPath('userData', tmp)
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs'); db.open(tmp)
  const photos = require('../electron/photos.cjs')
  const backup = require('../electron/backup.cjs')
  let pass = 0
  const check = (name, fn) => { fn(); pass++; console.log('PASS', name) }
  try {
    const img = nativeImage.createFromBuffer(Buffer.alloc(1500 * 1000 * 4, 180), { width: 1500, height: 1000 })
    const dataUrl = img.toDataURL()
    const id = await photos.add({ ownerType:'item', ownerId:1, source:'camera', dataUrl })
    const row = db.get().prepare('SELECT * FROM photo WHERE id=?').get(id)
    check('resize and thumbnail', () => { assert.equal(row.width, 1280); assert.ok(row.thumb.length); assert.equal(nativeImage.createFromBuffer(row.thumb).getSize().width, 240) })
    check('thumbnail list and full image', () => { assert.match(photos.list({ownerType:'item',ownerId:1})[0].thumb, /^data:image\/jpeg;base64,/); assert.match(photos.get({id}), /^data:image\/jpeg;base64,/) })
    check('staff cannot remove', () => { const auth = require('../electron/auth.cjs'); assert.equal(auth.can('staff','edit_saved'), false); assert.match(fs.readFileSync(path.join(__dirname, '../electron/main.cjs'),'utf8'), /'photo:remove': 'edit_saved'/) })
    check('reject non-image', () => assert.throws(() => photos.decodeInput('data:text/plain;base64,YQ=='), /image/i))
    check('reject oversized', () => assert.throws(() => photos.decodeInput('data:image/png;base64,' + Buffer.alloc(15*1024*1024+1).toString('base64')), /large/i))
    for (let i=0;i<5;i++) await photos.add({ownerType:'item', ownerId:1, source:'camera', dataUrl})
    await assert.rejects(photos.add({ownerType:'item', ownerId:1, source:'camera', dataUrl}), /6/); pass++
    for (let i=0;i<94;i++) await photos.add({ownerType:'item', ownerId:i+2, source:'camera', dataUrl})
    const file=path.join(tmp,'backup.db'); await backup.snapshot(db.get(),file)
    const size=fs.statSync(file).size; check('100 photos under 25 MB', () => assert.ok(size < 25*1024*1024)); console.log('DB bytes:',size)
    db.get().prepare('DELETE FROM photo').run()
    await backup.restore({ filePath:file, dataDir:path.join(tmp,'data'), db })
    check('photos survive backup and restore', () => assert.equal(db.get().prepare('SELECT COUNT(*) n FROM photo').get().n,100))
    console.log(`${pass} passed, 0 failed`)
  } finally { db.close(); fs.rmSync(tmp,{recursive:true,force:true}) }
}).then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1) })
