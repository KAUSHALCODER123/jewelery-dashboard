const fs = require('node:fs')
const { nativeImage, dialog } = require('electron')
const { get, PHOTO_OWNER_TABLES } = require('./db.cjs')
const { session } = require('./auth.cjs')
const MAX = 15 * 1024 * 1024
const validOwnerId = id => Number.isSafeInteger(id) && id > 0
function owner(p) {
  if (!Object.hasOwn(PHOTO_OWNER_TABLES, p.ownerType) || !validOwnerId(p.ownerId)) throw new Error('Choose a saved record first')
}
function decodeInput(url) {
  if (typeof url !== 'string' || url.length > Math.ceil(MAX / 3) * 4 + 100) throw new Error('Photo is too large (maximum 15 MB)')
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(url)
  if (!m) throw new Error('Choose a JPEG, PNG or WebP image')
  const b = Buffer.from(m[2], 'base64')
  if (b.length > MAX) throw new Error('Photo is too large (maximum 15 MB)')
  return b
}
function validSignature(b) {
  return (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
    (b.length > 8 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
    (b.length > 12 && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP')
}
function scaled(img, max) {
  const { width, height } = img.getSize(), scale = Math.min(1, max / Math.max(width, height))
  return scale < 1 ? img.resize({width:Math.max(1, Math.round(width*scale)), height:Math.max(1, Math.round(height*scale)), quality:'best'}) : img
}
async function add(p) {
  owner(p)
  let buffer
  if (p.source === 'camera') buffer = decodeInput(p.dataUrl)
  else if (p.source === 'file') {
    const picked = await dialog.showOpenDialog({properties:['openFile'], filters:[{name:'Images',extensions:['jpg','jpeg','png','webp']}]})
    if (picked.canceled || !picked.filePaths[0]) return null
    if (fs.statSync(picked.filePaths[0]).size > MAX) throw new Error('Photo is too large (maximum 15 MB)')
    buffer = fs.readFileSync(picked.filePaths[0]); if (buffer.length > MAX) throw new Error('Photo is too large (maximum 15 MB)')
  } else throw new Error('Choose a photo source')
  if (!validSignature(buffer)) throw new Error('Choose a valid image')
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new Error('Could not read this image')
  const full = scaled(image,1280), thumb = scaled(full,240), {width,height} = full.getSize()
  const db = get()
  const table = PHOTO_OWNER_TABLES[p.ownerType]
  return db.transaction(() => {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(p.ownerId)) throw new Error('Choose a saved record first')
    if (db.prepare('SELECT COUNT(*) n FROM photo WHERE owner_type=? AND owner_id=?').get(p.ownerType,p.ownerId).n >= 6) throw new Error('A record can have at most 6 photos')
    return Number(db.prepare('INSERT INTO photo(owner_type,owner_id,mime,width,height,bytes,thumb,actor) VALUES (?,?,?,?,?,?,?,?)').run(p.ownerType,p.ownerId,'image/jpeg',width,height,full.toJPEG(80),thumb.toJPEG(80),session.get()?.username || '').lastInsertRowid)
  })()
}
const withThumbUrl = row => ({ ...row, thumb: `data:image/jpeg;base64,${row.thumb.toString('base64')}` })
const list = p => { owner(p); return get().prepare('SELECT id,width,height,thumb,created_at,actor FROM photo WHERE owner_type=? AND owner_id=? ORDER BY id').all(p.ownerType,p.ownerId).map(withThumbUrl) }
function firstThumbs({ ownerType, ownerIds }) {
  if (!Object.hasOwn(PHOTO_OWNER_TABLES, ownerType) || !Array.isArray(ownerIds) || !ownerIds.every(validOwnerId)) {
    throw new Error('Choose a saved record first')
  }
  return get().prepare(`
    SELECT photo.id, photo.owner_id AS ownerId, photo.thumb
    FROM json_each(?) requested
    JOIN photo ON photo.id = (
      SELECT MIN(id) FROM photo WHERE owner_type=? AND owner_id=requested.value
    )
    ORDER BY requested.key
  `).all(JSON.stringify([...new Set(ownerIds)]), ownerType).map(withThumbUrl)
}
const photoGet = ({id}) => { const row = get().prepare('SELECT bytes FROM photo WHERE id=?').get(id); if (!row) throw new Error('Photo not found'); return `data:image/jpeg;base64,${row.bytes.toString('base64')}` }
const remove = ({id}) => get().prepare('DELETE FROM photo WHERE id=?').run(id).changes
module.exports = { add, list, firstThumbs, get: photoGet, remove }
Object.defineProperty(module.exports, 'decodeInput', { value: decodeInput })
