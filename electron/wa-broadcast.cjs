const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
const { app, dialog, safeStorage, net } = require('electron')
const db = require('./db.cjs')
const { maintenanceActive } = require('./backup.cjs')

const SETUP_ERROR = 'WhatsApp setup needs attention — call your vendor'
const OFFLINE_ERROR = 'Internet connection unavailable — please try again'
const normalizeMessage = value => String(value || '').replace(/[\r\n\t]+/g, ' · ').replace(/ {4,}/g, ' ').trim()
const { validPhone } = require('./wa-phone.cjs')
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
function createBroadcast({ get = db.get, userData = () => app.getPath('userData'), crypto = safeStorage, http = (...args) => globalThis.fetch(...args), online = () => net.isOnline(), sleep = ms => new Promise(r => setTimeout(r, ms)), clock = () => Date.now(), interval = 1000, timeout = 20000, pick = () => dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png'] }] }) } = {}) {
  const running = new Map(), errors = new Map(), runId = nodeCrypto.randomUUID()
  const recover = () => { const d = get(); d.transaction(() => { d.prepare("UPDATE wa_broadcast SET status='PAUSED' WHERE id IN (SELECT broadcast_id FROM wa_broadcast_recipient WHERE status='SENDING' AND (claim_run_id IS NULL OR claim_run_id<>?)) AND status<>'ARCHIVED'").run(runId); d.prepare("UPDATE wa_broadcast_recipient SET status='UNKNOWN',error='May have been sent — check WhatsApp before sending again' WHERE status='SENDING' AND (claim_run_id IS NULL OR claim_run_id<>?)").run(runId) })() }
  const setting = k => get().prepare('SELECT value FROM settings WHERE key=?').get('wa_' + k)?.value || ''
  const put = (k,v) => get().prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('wa_' + k, v)
  const settings = () => { const phoneNumberId = setting('phone'); const templateName = setting('template'); const lang = setting('lang') || 'en'; const apiVersion = setting('version') || 'v27.0'; const tokenSaved = !!setting('token'); return { configured: !!(phoneNumberId && templateName && tokenSaved), phoneNumberId, templateName, lang, apiVersion, tokenSaved } }
  const token = () => { try { return crypto.decryptString(Buffer.from(setting('token'), 'base64')) } catch { throw new Error(SETUP_ERROR) } }
  const saveSettings = p => {
    const phone = String(p.phoneNumberId || '').trim(), template = String(p.templateName || '').trim(), lang = String(p.lang || 'en').trim(), version = String(p.apiVersion || 'v27.0').trim()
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
    let skippedNoConsent = 0, skippedNoPhone = 0, skippedDuplicate = 0
    const seen = new Set()
    const customers = []
    for (const r of rows) { if (!r.whatsapp_offers) { skippedNoConsent++; continue } const phone = validPhone(r.whatsapp) || validPhone(r.mobile); if (!phone) { skippedNoPhone++; continue } if (seen.has(phone)) { skippedDuplicate++; continue } seen.add(phone); customers.push({ id:r.id, name:r.name, phone }) }
    return { count: customers.length, customers, skippedNoConsent, skippedNoPhone, skippedDuplicate }
  }
  const setConsent = ({ partyIds, value } = {}) => { if (![0,1].includes(value) || !Array.isArray(partyIds)) throw new Error('Choose customers and consent'); const stmt = get().prepare("UPDATE party SET whatsapp_offers=? WHERE id=? AND party_type='CUSTOMER'"); let updated = 0; get().transaction(() => { for (const id of new Set(partyIds.map(Number))) updated += stmt.run(value,id).changes })(); return { updated } }
  const request = async (endpoint, body, multipart = false) => {
    if (!online()) { const e = new Error(OFFLINE_ERROR); e.notSent = true; throw e }
    const s = settings(); if (!s.configured) { const e = new Error(SETUP_ERROR); e.auth = true; throw e }
    let secret; try { secret = token() } catch { const e = new Error(SETUP_ERROR); e.auth = true; throw e }
    let response, timer; const controller = new AbortController()
    try { response = await Promise.race([http(`https://graph.facebook.com/${s.apiVersion}/${s.phoneNumberId}/${endpoint}`, { method:'POST', signal:controller.signal, headers: { Authorization: `Bearer ${secret}`, ...(multipart ? {} : { 'Content-Type':'application/json' }) }, body: multipart ? body : JSON.stringify(body) }), new Promise((_,reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, timeout) })]) }
    catch (cause) { const e = new Error(OFFLINE_ERROR); e.notSent = ['ENOTFOUND','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH'].includes(cause?.cause?.code || cause?.code); e.unknown = !e.notSent; throw e }
    finally { clearTimeout(timer) }
    let json = {}
    try {
      json = await Promise.race([response.json(), new Promise((_,reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, timeout) })])
    } catch (cause) {
      if (response.ok) { const e = new Error(OFFLINE_ERROR); e.unknown = true; throw e }
    } finally { clearTimeout(timer) }
    if (!response.ok) {
      const code = Number(json.error?.code), e = new Error('WhatsApp could not send this message')
      if (response.status >= 500) { e.unknown = true }
      else if ([130429,80007].includes(code) || (response.status === 429 && !code)) { e.rate = true; const raw = response.headers?.get?.('retry-after'), seconds = Number(raw), date = Date.parse(raw); e.retryAfter = Math.min(60,Math.max(1,seconds > 0 ? seconds : Number.isFinite(date) ? (date-clock())/1000 : 5)) }
      // 131062 BSUID recipient not supported / 131063 marketing disabled on the
      // Cloud API: both mean the account's marketing setup needs the vendor.
      else if ([131062,131063].includes(code)) { e.auth = true; e.message = SETUP_ERROR }
      else if (code >= 132000 && code <= 132069) { e.auth = true; e.message = 'WhatsApp template not approved or wrong language — call your vendor' }
      else if (code === 131050) { e.optedOut = true; e.message = 'Customer opted out of WhatsApp offers' }
      else if (code === 131049) { e.message = 'WhatsApp limited marketing to this customer' }
      else if (code === 131056) { e.pair = true; e.message = 'Too many messages to this customer — try later' }
      else if ([131048,130497].includes(code)) { e.restricted = true; e.message = 'WhatsApp has restricted offers — check your account before continuing' }
      else if ([190,3,10].includes(code) || (code >= 200 && code <= 299) || [401,403].includes(response.status)) { e.auth = true; e.message = SETUP_ERROR }
      throw e
    }
    return json
  }
  const upload = async file => { const {data,type} = imageInfo(file); const form = new FormData(); form.append('messaging_product','whatsapp'); form.append('file',new Blob([data],{type}),path.basename(file)); const result = await request('media',form,true); if (!result.id) throw new Error('Photo upload failed'); return result.id }
  // Marketing templates go through Meta's Marketing Messages API: Meta ends
  // marketing sends on the Cloud API /messages route on 13 Oct 2027. Same body,
  // same response (messages[0].id); the business must have finished MM API
  // onboarding in Meta Business Manager (vendor setup step).
  const send = async (phone,name,message,media,template,lang) => request('marketing_messages',{ messaging_product:'whatsapp', recipient_type:'individual', product_policy:'STRICT', to:phone, type:'template', template:{ name:template, language:{code:lang}, components:[{type:'header',parameters:[{type:'image',image:{id:media}}]},{type:'body',parameters:[{type:'text',text:String(name || '').trim().split(/\s+/)[0] || 'ji'},{type:'text',text:message}]}] } })
  const checkedMessage = m => { const value = normalizeMessage(m); if (!value || value.length > 900) throw new Error('Enter a message of up to 900 characters'); return value }
  const refresh = id => get().prepare("UPDATE wa_broadcast SET sent=(SELECT count(*) FROM wa_broadcast_recipient WHERE broadcast_id=? AND status='ACCEPTED'), failed=(SELECT count(*) FROM wa_broadcast_recipient WHERE broadcast_id=? AND status='FAILED') WHERE id=?").run(id,id,id)
  const status = ({broadcastId} = {}) => { const row = get().prepare('SELECT * FROM wa_broadcast WHERE id=?').get(broadcastId); if (!row) throw new Error('Broadcast not found'); const recipients = get().prepare('SELECT r.id,r.name,r.phone,r.status,r.error FROM wa_broadcast_recipient r WHERE r.broadcast_id=? ORDER BY r.id').all(broadcastId).map(r => ({...r,next:r.status === 'UNKNOWN' ? 'Check WhatsApp before sending again' : r.status === 'FAILED' ? 'Retry failed if appropriate' : r.status === 'SKIPPED' ? 'Check customer details and consent' : ''})); return { id:row.id, status:row.status === 'SENDING' && !running.has(row.id) ? 'PAUSED' : row.status, total:row.total, sent:row.sent, failed:row.failed, pending:recipients.filter(r => r.status === 'PENDING').length, unknown:recipients.filter(r => r.status === 'UNKNOWN').length, skipped:recipients.filter(r => r.status === 'SKIPPED').length, ...(errors.has(row.id) ? {error:errors.get(row.id)} : {}), recipients } }
  const run = async (id, mode, selected) => {
    const d = get(); const b = d.prepare('SELECT * FROM wa_broadcast WHERE id=?').get(id)
    try {
      const rows = d.prepare(`SELECT r.* FROM wa_broadcast_recipient r WHERE r.broadcast_id=? AND r.status=? ORDER BY r.id`).all(id,mode).filter(r => !selected || selected.has(r.id))
      if (!rows.length) { d.prepare("UPDATE wa_broadcast SET status='DONE' WHERE id=?").run(id); return }
      const photo = path.join(userData(),'broadcasts',String(id),b.image_name)
      if (!fs.existsSync(photo)) throw new Error('Photo missing — start a new offer')
      if (maintenanceActive()) throw new Error('Restore in progress')
      const media = await upload(photo); let last = null
      for (const row of rows) {
        if (last !== null) { const wait = interval - (clock() - last); if (wait > 0) await sleep(wait) }
        last = clock()
        // Marked before the request: if the app dies mid-send, this row is not
        // resent automatically (see launch) — the owner checks WhatsApp first.
        if (maintenanceActive()) throw new Error('Restore in progress')
        if (d.prepare("UPDATE wa_broadcast_recipient SET status='SENDING',claimed_at=?,claim_run_id=? WHERE id=? AND status=?").run(new Date(clock()).toISOString(),runId,row.id,mode).changes !== 1) continue
        const party = d.prepare('SELECT party_type,whatsapp_offers,whatsapp,mobile FROM party WHERE id=?').get(row.party_id)
        const phone = party && (validPhone(party.whatsapp) || validPhone(party.mobile))
        const reason = !party || party.party_type !== 'CUSTOMER' ? 'Customer no longer available' : !party.whatsapp_offers ? 'Customer withdrew consent' : phone !== row.phone ? 'Customer number changed' : ''
        if (reason) { d.prepare("UPDATE wa_broadcast_recipient SET status='SKIPPED',error=? WHERE id=?").run(reason,row.id); continue }
        let accepted = false
        try {
          let result
          for (let attempt = 0;; attempt++) {
            const current = d.prepare('SELECT party_type,whatsapp_offers,whatsapp,mobile FROM party WHERE id=?').get(row.party_id)
            const currentPhone = current && (validPhone(current.whatsapp) || validPhone(current.mobile))
            const changed = !current || current.party_type !== 'CUSTOMER' ? 'Customer no longer available' : !current.whatsapp_offers ? 'Customer withdrew consent' : currentPhone !== row.phone ? 'Customer number changed' : ''
            if (changed) { const e = new Error(changed); e.skipped = true; throw e }
            try { result = await send(row.phone,row.name,b.message,media,b.template,b.lang); break }
            catch (e) { if (!e.rate || attempt >= 2) throw e; await sleep(e.retryAfter * 1000); if (maintenanceActive()) throw new Error('Restore in progress') }
          }
          if (typeof result.messages?.[0]?.id !== 'string' || !result.messages[0].id.startsWith('wamid.')) { const e = new Error('WhatsApp response was incomplete'); e.unknown = true; throw e }
          accepted = true
          if (maintenanceActive()) throw new Error('Restore in progress')
          d.prepare("UPDATE wa_broadcast_recipient SET status='ACCEPTED',wa_message_id=?,error=NULL,sent_at=? WHERE id=?").run(result.messages[0].id,new Date(clock()).toISOString(),row.id)
        } catch (e) {
          if (accepted || maintenanceActive()) throw e
          if (e.skipped) { d.prepare("UPDATE wa_broadcast_recipient SET status='SKIPPED',error=? WHERE id=?").run(e.message,row.id); continue }
          if (e.optedOut) { d.transaction(() => { d.prepare("UPDATE wa_broadcast_recipient SET status='OPTED_OUT',error=? WHERE id=?").run(e.message,row.id); d.prepare('UPDATE party SET whatsapp_offers=0 WHERE id=?').run(row.party_id) })(); continue }
          if (e.auth || e.restricted || e.notSent || e.rate) { d.prepare("UPDATE wa_broadcast_recipient SET status='PENDING' WHERE id=?").run(row.id); throw e }
          d.prepare("UPDATE wa_broadcast_recipient SET status=?,error=? WHERE id=?").run(e.unknown ? 'UNKNOWN' : 'FAILED',e.unknown ? 'May have been sent — check WhatsApp before sending again' : e.message === 'WhatsApp limited marketing to this customer' || e.pair ? e.message : 'Could not send to this number',row.id)
        }
        refresh(id)
      }
      d.prepare("UPDATE wa_broadcast SET status='DONE' WHERE id=?").run(id)
    } catch (e) { errors.set(id,e.message === OFFLINE_ERROR ? OFFLINE_ERROR : e.auth ? e.message : e.restricted || e.message.startsWith('Photo missing') ? e.message : 'Could not send the broadcast — please try again'); if (!maintenanceActive()) try { d.prepare('UPDATE wa_broadcast SET status=? WHERE id=?').run(e.auth || e.restricted ? 'STOPPED' : 'PAUSED',id) } catch {} }
  }
  const launch = (id, mode, selected) => {
    id = Number(id); const broadcast = get().prepare('SELECT id,status FROM wa_broadcast WHERE id=?').get(id); if (!broadcast) throw new Error('Broadcast not found'); if (broadcast.status === 'ARCHIVED') throw new Error('This offer is history from a restored backup — start a new offer')
    if (running.has(id)) throw new Error('Broadcast is already sending')
    errors.delete(id)
    get().prepare("UPDATE wa_broadcast_recipient SET status='UNKNOWN',error='May have been sent — check WhatsApp before sending again' WHERE broadcast_id=? AND status='SENDING' AND (claimed_at IS NULL OR claimed_at < ?)").run(id,new Date(Date.now()-Math.max(330000, timeout*6+180000)).toISOString())
    refresh(id); get().prepare("UPDATE wa_broadcast SET status='SENDING' WHERE id=?").run(id)
    const task = Promise.resolve().then(() => run(id,mode,selected)).finally(() => running.delete(id)); running.set(id,task); return {broadcastId:id}
  }
  const start = (p = {}) => {
    const key = String(p.clientKey || '').trim(); if (!key) throw new Error('Please confirm this offer again')
    const d = get(), existing = d.prepare('SELECT id,status FROM wa_broadcast WHERE client_key=?').get(key); if (existing) { if (existing.status === 'ARCHIVED') throw new Error('This offer is history from a restored backup — start a new offer'); return {broadcastId:existing.id} }
    if (!Array.isArray(p.recipients) || !p.recipients.length) throw new Error('Choose customers')
    const message = checkedMessage(p.message); imageInfo(p.imagePath); const s = settings(); if (!s.configured) throw new Error(SETUP_ERROR)
    const seenIds = new Set(), seenPhones = new Set(); const audience = p.recipients.map(c => { const id = Number(c.id), phone = String(c.phone || ''); if (!Number.isSafeInteger(id) || id <= 0 || !/^\+[1-9]\d{9,14}$/.test(phone) || seenIds.has(id) || seenPhones.has(phone)) throw new Error('Please confirm these customers again'); seenIds.add(id); seenPhones.add(phone); const party = d.prepare('SELECT name,party_type,whatsapp_offers,whatsapp,mobile FROM party WHERE id=?').get(id); const current = party && (validPhone(party.whatsapp) || validPhone(party.mobile)); const reason = !party || party.party_type !== 'CUSTOMER' ? 'Customer no longer available' : !party.whatsapp_offers ? 'Customer withdrew consent' : current !== phone ? 'Customer number changed' : ''; return {id,phone,name:party?.name || '',reason} });
    let id, dir
    try { d.transaction(() => {
      id = Number(d.prepare("INSERT INTO wa_broadcast(created_at,actor,message,image_name,template,lang,total,status,client_key) VALUES (?,?,?,?,?,?,?,'PAUSED',?)").run(new Date(clock()).toISOString(),p.actor || '',message,path.basename(p.imagePath),s.templateName,s.lang,audience.length,key).lastInsertRowid)
      const photo = imageInfo(p.imagePath); const name = `${id}-${nodeCrypto.createHash('sha256').update(photo.data).digest('hex').slice(0,12)}.${photo.type === 'image/png' ? 'png' : 'jpg'}`; d.prepare('UPDATE wa_broadcast SET image_name=? WHERE id=?').run(name,id)
      dir = path.join(userData(),'broadcasts',String(id)); fs.mkdirSync(dir,{recursive:true}); fs.writeFileSync(path.join(dir,name),photo.data)
      const insert = d.prepare("INSERT INTO wa_broadcast_recipient(broadcast_id,party_id,name,phone,status,error) VALUES (?,?,?,?,?,?)")
      for (const c of audience) insert.run(id,c.id,c.name,c.phone,c.reason ? 'SKIPPED' : 'PENDING',c.reason || null)
    })() } catch (e) { if (dir) fs.rmSync(dir,{recursive:true,force:true}); const found = d.prepare('SELECT id FROM wa_broadcast WHERE client_key=?').get(key); if (found) return {broadcastId:found.id}; throw e }
    return launch(id,'PENDING')
  }
  return { recover, ready: () => ({configured:settings().configured}), settings, saveSettings, preview, setConsent, start, status, retryFailed: p => launch(p.broadcastId,'FAILED'), resume: p => launch(p.broadcastId,'PENDING'), resendUnknown: p => { if (!Array.isArray(p.recipientIds) || !p.recipientIds.length) throw new Error('Choose messages to send again'); return launch(p.broadcastId,'UNKNOWN',new Set(p.recipientIds.map(Number))) }, list: () => get().prepare('SELECT id,created_at,message,image_name,total,sent,failed,status FROM wa_broadcast ORDER BY id DESC').all().map(r => ({...r,status:r.status === 'SENDING' && !running.has(r.id) ? 'PAUSED' : r.status})), pickImage: async () => { const result = await pick(); if (result.canceled || !result.filePaths?.length) return null; const file = result.filePaths[0], {data,type} = imageInfo(file); return {path:file,name:path.basename(file),dataUrl:`data:${type};base64,${data.toString('base64')}`} }, test: async p => { const phone = validPhone(p.mobile); if (!phone) throw new Error('Enter a valid mobile number'); const message = checkedMessage(p.message); const media = await upload(p.imagePath); const s = settings(); const result = await send(phone,'ji',message,media,s.templateName,s.lang); if (typeof result.messages?.[0]?.id !== 'string' || !result.messages[0].id.startsWith('wamid.')) throw new Error('WhatsApp did not confirm the test message'); return {ok:true,messageId:result.messages[0].id} } }
}
module.exports = { createBroadcast, waBroadcast: createBroadcast(), normalizeMessage }
