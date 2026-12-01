const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, safeStorage } = require('electron')
const db = require('./db.cjs')
const { phoneE164 } = require('./phone.cjs')

const SETUP_ERROR = 'WhatsApp setup needs attention — call your vendor'
const OFFLINE_ERROR = 'Internet connection unavailable — please try again'
const normalizeMessage = value => String(value || '').replace(/[\r\n\t]+/g, ' · ').replace(/ {4,}/g, ' ').trim()
const validPhone = value => { const p = phoneE164(value); return p && /^[1-9]\d{9,14}$/.test(p) ? p : null }
function imageInfo(file) {
  if (!file || !/\.(jpe?g|png)$/i.test(file)) throw new Error('Choose a JPG or PNG photo')
  let data
  try { data = fs.readFileSync(file) } catch { throw new Error('Photo could not be found') }
  if (data.length > 5 * 1024 * 1024 || !data.length) throw new Error('Choose a photo up to 5 MB')
  const png = data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  const jpg = data[0] === 255 && data[1] === 216 && data[2] === 255
  if (!png && !jpg) throw new Error('Choose a JPG or PNG photo')
  return { data, type: png ? 'image/png' : 'image/jpeg' }
}
function createBroadcast({ get = db.get, userData = () => app.getPath('userData'), crypto = safeStorage, http = (...args) => globalThis.fetch(...args), sleep = ms => new Promise(r => setTimeout(r, ms)), clock = () => Date.now(), interval = 1000, pick = () => dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png'] }] }) } = {}) {
  const running = new Map(), errors = new Map()
  const setting = k => get().prepare('SELECT value FROM settings WHERE key=?').get('wa_' + k)?.value || ''
  const put = (k,v) => get().prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('wa_' + k, v)
  const settings = () => { const phoneNumberId = setting('phone'); const templateName = setting('template'); const lang = setting('lang') || 'en'; const apiVersion = setting('version') || 'v21.0'; const tokenSaved = !!setting('token'); return { configured: !!(phoneNumberId && templateName && tokenSaved), phoneNumberId, templateName, lang, apiVersion, tokenSaved } }
  const token = () => { try { return crypto.decryptString(Buffer.from(setting('token'), 'base64')) } catch { throw new Error(SETUP_ERROR) } }
  const saveSettings = p => {
    const phone = String(p.phoneNumberId || '').trim(), template = String(p.templateName || '').trim(), lang = String(p.lang || 'en').trim(), version = String(p.apiVersion || 'v21.0').trim()
    if (!/^\d+$/.test(phone) || !/^[a-z0-9_]+$/.test(template) || !/^[a-zA-Z0-9_-]+$/.test(lang) || !/^v\d+\.\d+$/.test(version)) throw new Error('Check the WhatsApp setup details')
    let sealed
    if (p.token !== undefined) { if (!String(p.token).trim()) throw new Error('Enter an access token'); if (!crypto.isEncryptionAvailable()) throw new Error('This computer cannot safely save the access token'); sealed = crypto.encryptString(String(p.token)).toString('base64') }
    get().transaction(() => { put('phone',phone); put('template',template); put('lang',lang); put('version',version); if (sealed) put('token',sealed) })()
    return settings()
  }
  const preview = (p = {}) => {
    const month = new Date(clock()).getMonth() + 1
    if (!['ALL','AREA','BIRTHDAY_MONTH','ANNIV_MONTH','PICK'].includes(p.audience)) throw new Error('Choose customers')
    const ids = new Set((Array.isArray(p.partyIds) ? p.partyIds : []).map(Number))
    const rows = get().prepare("SELECT id,name,mobile,whatsapp,area,birth_date,anniversary,whatsapp_offers FROM party WHERE party_type='CUSTOMER' ORDER BY name,id").all().filter(r => {
      if (p.audience === 'AREA') return !!String(p.area || '').trim() && String(r.area || '').trim().toLowerCase() === String(p.area).trim().toLowerCase()
      if (p.audience === 'PICK') return ids.has(r.id)
      if (p.audience === 'BIRTHDAY_MONTH' || p.audience === 'ANNIV_MONTH') { const d = p.audience === 'BIRTHDAY_MONTH' ? r.birth_date : r.anniversary; return /^\d{4}-\d{2}-\d{2}/.test(d || '') && Number(d.slice(5,7)) === month }
      return true
    })
    let skippedNoConsent = 0, skippedNoPhone = 0
    const customers = []
    for (const r of rows) { if (!r.whatsapp_offers) { skippedNoConsent++; continue } const phone = validPhone(r.whatsapp) || validPhone(r.mobile); if (!phone) { skippedNoPhone++; continue } customers.push({ id:r.id, name:r.name, phone }) }
    return { count: customers.length, customers, skippedNoConsent, skippedNoPhone }
  }
  const setConsent = ({ partyIds, value } = {}) => { if (![0,1].includes(value) || !Array.isArray(partyIds)) throw new Error('Choose customers and consent'); const stmt = get().prepare("UPDATE party SET whatsapp_offers=? WHERE id=? AND party_type='CUSTOMER'"); let updated = 0; get().transaction(() => { for (const id of new Set(partyIds.map(Number))) updated += stmt.run(value,id).changes })(); return { updated } }
  const request = async (endpoint, body, multipart = false) => {
    const s = settings(); if (!s.configured) throw new Error(SETUP_ERROR)
    let response
    try { response = await http(`https://graph.facebook.com/${s.apiVersion}/${s.phoneNumberId}/${endpoint}`, { method:'POST', headers: { Authorization: `Bearer ${token()}`, ...(multipart ? {} : { 'Content-Type':'application/json' }) }, body: multipart ? body : JSON.stringify(body) }) } catch { throw new Error(OFFLINE_ERROR) }
    let json = {}; try { json = await response.json() } catch {}
    if (!response.ok) { const e = new Error(response.status === 401 || response.status === 403 || json.error?.type === 'OAuthException' || [190,102,10,200].includes(json.error?.code) ? SETUP_ERROR : 'WhatsApp could not send this message'); e.auth = e.message === SETUP_ERROR; e.rate = response.status === 429; e.retryAfter = Number(response.headers?.get?.('retry-after')) || 5; throw e }
    return json
  }
  const upload = async file => { const {data,type} = imageInfo(file); const form = new FormData(); form.append('messaging_product','whatsapp'); form.append('file',new Blob([data],{type}),path.basename(file)); const result = await request('media',form,true); if (!result.id) throw new Error('Photo upload failed'); return result.id }
  const send = async (phone,name,message,media,template,lang) => request('messages',{ messaging_product:'whatsapp', to:phone, type:'template', template:{ name:template, language:{code:lang}, components:[{type:'header',parameters:[{type:'image',image:{id:media}}]},{type:'body',parameters:[{type:'text',text:String(name || '').trim().split(/\s+/)[0] || 'ji'},{type:'text',text:message}]}] } })
  const checkedMessage = m => { const value = normalizeMessage(m); if (!value || value.length > 900) throw new Error('Enter a message of up to 900 characters'); return value }
  const refresh = id => get().prepare("UPDATE wa_broadcast SET sent=(SELECT count(*) FROM wa_broadcast_recipient WHERE broadcast_id=? AND status='SENT'), failed=(SELECT count(*) FROM wa_broadcast_recipient WHERE broadcast_id=? AND status='FAILED') WHERE id=?").run(id,id,id)
  const status = ({broadcastId} = {}) => { const row = get().prepare('SELECT * FROM wa_broadcast WHERE id=?').get(broadcastId); if (!row) throw new Error('Broadcast not found'); const recipients = get().prepare('SELECT p.name,r.phone,r.status,r.error FROM wa_broadcast_recipient r JOIN party p ON p.id=r.party_id WHERE r.broadcast_id=? ORDER BY r.id').all(broadcastId); return { id:row.id, status:row.status === 'SENDING' && !running.has(row.id) ? 'PAUSED' : row.status, total:row.total, sent:row.sent, failed:row.failed, pending:recipients.filter(r => r.status === 'PENDING').length, ...(errors.has(row.id) ? {error:errors.get(row.id)} : {}), recipients } }
  const run = async (id, mode) => {
    const d = get(); const b = d.prepare('SELECT * FROM wa_broadcast WHERE id=?').get(id)
    try {
      const rows = d.prepare(`SELECT r.*, p.name FROM wa_broadcast_recipient r JOIN party p ON p.id=r.party_id WHERE r.broadcast_id=? AND r.status=? ORDER BY r.id`).all(id,mode)
      if (!rows.length) { d.prepare("UPDATE wa_broadcast SET status='DONE' WHERE id=?").run(id); return }
      const media = await upload(path.join(userData(),'broadcasts',String(id),b.image_name)); let last = null
      for (const row of rows) {
        if (last !== null) { const wait = interval - (clock() - last); if (wait > 0) await sleep(wait) }
        last = clock()
        // Marked before the request: if the app dies mid-send, this row is not
        // resent automatically (see launch) — the owner checks WhatsApp first.
        d.prepare("UPDATE wa_broadcast_recipient SET status='SENDING' WHERE id=?").run(row.id)
        try { const result = await send(row.phone,row.name,b.message,media,b.template,b.lang); d.prepare("UPDATE wa_broadcast_recipient SET status='SENT',wa_message_id=?,error=NULL,sent_at=? WHERE id=?").run(result.messages?.[0]?.id || null,new Date(clock()).toISOString(),row.id) }
        catch (e) { if (e.auth || e.message === OFFLINE_ERROR) { d.prepare("UPDATE wa_broadcast_recipient SET status='PENDING' WHERE id=?").run(row.id); throw e } d.prepare("UPDATE wa_broadcast_recipient SET status='FAILED',error=? WHERE id=?").run('Could not send to this number',row.id); if (e.rate) await sleep(Math.max(1000,e.retryAfter * 1000)) }
        refresh(id)
      }
      d.prepare("UPDATE wa_broadcast SET status='DONE' WHERE id=?").run(id)
    } catch (e) { errors.set(id,e.message === OFFLINE_ERROR ? OFFLINE_ERROR : e.auth ? SETUP_ERROR : 'Could not send the broadcast — please try again'); d.prepare('UPDATE wa_broadcast SET status=? WHERE id=?').run(e.auth ? 'STOPPED' : 'PAUSED',id) }
  }
  const launch = (id, mode) => { id = Number(id); const row = get().prepare('SELECT id FROM wa_broadcast WHERE id=?').get(id); if (!row) throw new Error('Broadcast not found'); if (running.has(id)) throw new Error('Broadcast is already sending'); errors.delete(id); get().prepare("UPDATE wa_broadcast_recipient SET status='FAILED', error='May have been sent — check WhatsApp before retrying' WHERE broadcast_id=? AND status='SENDING'").run(id); refresh(id); get().prepare("UPDATE wa_broadcast SET status='SENDING' WHERE id=?").run(id); const task = Promise.resolve().then(() => run(id,mode)).finally(() => running.delete(id)); running.set(id,task); return {broadcastId:id} }
  const start = p => { const message = checkedMessage(p.message); imageInfo(p.imagePath); const s = settings(); if (!s.configured) throw new Error(SETUP_ERROR); const audience = preview(p); if (!audience.count) throw new Error('No customers can receive this offer'); const d = get(); let id, dir; try { d.transaction(() => { id = Number(d.prepare("INSERT INTO wa_broadcast(created_at,actor,message,image_name,template,lang,total,status) VALUES (?,?,?,?,?,?,?,'PAUSED')").run(new Date(clock()).toISOString(),p.actor || '',message,path.basename(p.imagePath),s.templateName,s.lang,audience.count).lastInsertRowid); dir = path.join(userData(),'broadcasts',String(id)); fs.mkdirSync(dir,{recursive:true}); fs.copyFileSync(p.imagePath,path.join(dir,path.basename(p.imagePath))); const insert = d.prepare("INSERT INTO wa_broadcast_recipient(broadcast_id,party_id,phone,status) VALUES (?,?,?,'PENDING')"); for (const c of audience.customers) insert.run(id,c.id,c.phone) })() } catch (e) { if (dir) fs.rmSync(dir,{recursive:true,force:true}); throw e } return launch(id,'PENDING') }
  return { settings, saveSettings, preview, setConsent, start, status, retryFailed: p => launch(p.broadcastId,'FAILED'), resume: p => launch(p.broadcastId,'PENDING'), list: () => get().prepare('SELECT id,created_at,message,image_name,total,sent,failed,status FROM wa_broadcast ORDER BY id DESC').all().map(r => ({...r,status:r.status === 'SENDING' && !running.has(r.id) ? 'PAUSED' : r.status})), pickImage: async () => { const result = await pick(); if (result.canceled || !result.filePaths?.length) return null; const file = result.filePaths[0], {data,type} = imageInfo(file); return {path:file,name:path.basename(file),dataUrl:`data:${type};base64,${data.toString('base64')}`} }, test: async p => { const phone = validPhone(p.mobile); if (!phone) throw new Error('Enter a valid mobile number'); const message = checkedMessage(p.message); const media = await upload(p.imagePath); const s = settings(); await send(phone,'ji',message,media,s.templateName,s.lang); return {ok:true} } }
}
module.exports = { createBroadcast, waBroadcast: createBroadcast(), normalizeMessage }
