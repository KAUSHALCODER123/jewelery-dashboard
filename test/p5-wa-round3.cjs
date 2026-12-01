const assert = require('node:assert/strict')
const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wa-profile-')))
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-db-'))
  db.open(dir)
  const api = require('../electron/api.cjs')
  const save = p => api.party.save({ party_type: 'CUSTOMER', name: 'Customer', metals: [], ...p })
  const get = id => db.get().prepare('SELECT whatsapp_offers FROM party WHERE id=?').get(id).whatsapp_offers
  const id = save({})
  assert.equal(get(id), 0, 'consent defaults off')
  save({ id, whatsapp_offers: 1 })
  assert.equal(get(id), 1, 'consent can be given')
  save({ id })
  assert.equal(get(id), 1, 'partial update preserves consent')
  save({ id, whatsapp_offers: 0 })
  assert.equal(get(id), 0, 'consent can be withdrawn')
  assert.ok(db.get().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='wa_broadcast_recipient'").get())
  const { createBroadcast, normalizeMessage } = require('../electron/wa-broadcast.cjs')
  let now = Date.parse('2026-12-01T00:00:00Z'), calls = [], sleeps = [], responses = []
  const crypto = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from('sealed:' + s), decryptString: b => b.toString().slice(7) }
  const http = async (url, options) => { calls.push({url, options, body: typeof options.body === 'string' ? JSON.parse(options.body) : options.body}); const next = responses.shift() || {}; return { ok: !next.status, status: next.status || 200, headers: {get: () => '2'}, json: async () => next.json || (url.endsWith('/media') ? {id:'media1'} : {messages:[{id:'wamid.test'}]}) } }
  const wa = createBroadcast({online:()=>true,get:db.get, userData:() => dir, crypto, http, clock:() => now, sleep:async ms => { sleeps.push(ms); now += ms }})
  const saved = wa.saveSettings({phoneNumberId:'123',templateName:'offer',lang:'en',apiVersion:'v21.0',token:'secret'})
  assert.equal(saved.tokenSaved,true); assert.equal(JSON.stringify(saved).includes('secret'),false)
  assert.equal(wa.saveSettings({phoneNumberId:'123',templateName:'offer'}).tokenSaved,true)
  assert.notEqual(db.get().prepare("SELECT value FROM settings WHERE key='wa_token'").get().value,'secret')
  assert.equal(normalizeMessage(' a\n b    c '),'a \u00b7  b c')
  const a = save({name:'Alice Smith',mobile:'9876543210',whatsapp_offers:1,area:'North',birth_date:'1990-12-01'})
  const b = save({name:'Bob',mobile:'9876543211',whatsapp_offers:1,area:'South',anniversary:'2000-12-01'})
  save({name:'No phone',whatsapp_offers:1})
  assert.equal(wa.preview({audience:'ALL'}).count,2)
  assert.equal(wa.preview({audience:'AREA',area:'North'}).count,1)
  assert.equal(wa.preview({audience:'BIRTHDAY_MONTH'}).count,1)
  assert.equal(wa.preview({audience:'ANNIV_MONTH'}).count,1)
  assert.equal(wa.preview({audience:'PICK',partyIds:[a]}).count,1)
  assert.equal(wa.setConsent({partyIds:[a],value:0}).updated,1); assert.equal(wa.preview({audience:'PICK',partyIds:[a]}).skippedNoConsent,1); wa.setConsent({partyIds:[a],value:1})
  const image = path.join(dir,'test.png'); fs.writeFileSync(image,Buffer.from([137,80,78,71,13,10,26,10,0]))
  const wait = async id => { for (let n=0;n<100;n++) { await new Promise(r => setImmediate(r)); if (wa.status({broadcastId:id}).status !== 'SENDING') return } throw Error('run timed out') }
  let nextKey = 0
  const start = p => wa.start({...p, recipients: wa.preview({audience:'PICK',partyIds:p.partyIds}).customers, clientKey: 'test-' + (++nextKey)})
  responses = [{}, {status:400}, {}]
  const {broadcastId} = start({imagePath:image,message:' Hello\nworld ',audience:'PICK',partyIds:[a,b]})
  await wait(broadcastId)
  assert.equal(calls.filter(x => x.url.endsWith('/media')).length,1)
  assert.deepEqual(calls[1].body, {messaging_product:'whatsapp',recipient_type:'individual',product_policy:'STRICT',to:'+919876543210',type:'template',template:{name:'offer',language:{code:'en'},components:[{type:'header',parameters:[{type:'image',image:{id:'media1'}}]},{type:'body',parameters:[{type:'text',text:'Alice'},{type:'text',text:'Hello \u00b7 world'}]}]}})
  assert.deepEqual(sleeps,[1000]); assert.equal(wa.status({broadcastId}).failed,1); assert.equal(wa.status({broadcastId}).sent,1)
  calls=[]; wa.retryFailed({broadcastId}); await wait(broadcastId); assert.equal(calls.filter(x => x.url.endsWith('/marketing_messages')).length,1)
  calls=[]; wa.resume({broadcastId}); await wait(broadcastId); assert.equal(calls.length,0)
  calls=[]; responses=[{}, {status:401}]; const stopped=start({imagePath:image,message:'hi',audience:'PICK',partyIds:[a,b]}).broadcastId; await wait(stopped); assert.equal(wa.status({broadcastId:stopped}).status,'STOPPED'); assert.equal(wa.status({broadcastId:stopped}).pending,2)
  calls=[]; responses=[]; wa.resume({broadcastId:stopped}); await wait(stopped); assert.equal(wa.status({broadcastId:stopped}).sent,2)
  // A crash mid-send leaves a row in SENDING: resume must not message that customer again.
  db.get().prepare("UPDATE wa_broadcast_recipient SET status='SENDING',claimed_at=NULL WHERE id=(SELECT min(id) FROM wa_broadcast_recipient WHERE broadcast_id=?)").run(stopped)
  calls=[]; wa.resume({broadcastId:stopped}); await wait(stopped)
  assert.equal(calls.filter(c => c.url.endsWith('/marketing_messages')).length, 0)
  assert.match(wa.status({broadcastId:stopped}).recipients[0].error, /May have been sent/)
  calls=[]; responses=[{}, {status:429}, {}]; sleeps=[]; const limited=start({imagePath:image,message:'hi',audience:'PICK',partyIds:[a,b]}).broadcastId; await wait(limited); assert.ok(sleeps.includes(2000)); assert.equal(wa.status({broadcastId:limited}).sent,2)
  const duplicate = save({name:'Duplicate',mobile:'9876543210',whatsapp_offers:1})
  save({name:'Malformed',mobile:'1234567890',whatsapp_offers:1})
  assert.equal(wa.preview({audience:'PICK',partyIds:[a,duplicate]}).skippedDuplicate,1)
  assert.equal(wa.preview({audience:'PICK',partyIds:[a]}).customers[0].phone,'+919876543210')
  const same = {imagePath:image,message:'hi',recipients:wa.preview({audience:'PICK',partyIds:[a]}).customers,clientKey:'stable-key'}
  calls=[]; const stable=wa.start(same).broadcastId; assert.equal(wa.start(same).broadcastId,stable); await wait(stable)
  calls=[]; responses=[{}, {status:400,json:{error:{code:130429,type:'OAuthException'}}}, {}]; const rate=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(rate); assert.equal(wa.status({broadcastId:rate}).sent,1)
  calls=[]; responses=[{}, {status:400,json:{error:{code:131056}}}, {}]; const pair=start({imagePath:image,message:'hi',partyIds:[a,b]}).broadcastId; await wait(pair); assert.equal(wa.status({broadcastId:pair}).failed,1); assert.equal(wa.status({broadcastId:pair}).sent,1)
  calls=[]; responses=[{}, {status:400,json:{error:{code:190}}}]; const authStop=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(authStop); assert.equal(wa.status({broadcastId:authStop}).status,'STOPPED')
  // Marketing Messages API: 131063 (marketing disabled on Cloud API) means the vendor's MM API onboarding is incomplete -> stop with the setup message.
  calls=[]; responses=[{}, {status:400,json:{error:{code:131063,type:'OAuthException'}}}]; const mmStop=start({imagePath:image,message:'hi again',partyIds:[a]}).broadcastId; await wait(mmStop); assert.equal(wa.status({broadcastId:mmStop}).status,'STOPPED'); assert.ok(calls.some(c => c.url.endsWith('/marketing_messages')))
  calls=[]; responses=[{}, {json:{}}]; const noId=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(noId); assert.equal(wa.status({broadcastId:noId}).recipients[0].status,'UNKNOWN')
  calls=[]; wa.retryFailed({broadcastId:noId}); await wait(noId); wa.resume({broadcastId:noId}); await wait(noId); assert.equal(calls.length,0)
  wa.resendUnknown({broadcastId:noId,recipientIds:[wa.status({broadcastId:noId}).recipients[0].id]}); await wait(noId); assert.equal(wa.status({broadcastId:noId}).sent,1)
  db.get().prepare('DELETE FROM party WHERE id=?').run(duplicate)
  await assert.rejects(wa.test({mobile:'123',imagePath:image,message:'hi'}))
  // Change the second recipient while the first request is in flight.
  let sendCount = 0
  const mutatingHttp = async (url, options) => {
    if (url.endsWith('/media')) return {ok:true,json:async()=>({id:'media'})}
    if (++sendCount === 1) db.get().prepare('UPDATE party SET whatsapp_offers=0 WHERE id=?').run(b)
    return {ok:true,json:async()=>({messages:[{id:'wamid.test'}]})}
  }
  const controlled = createBroadcast({online:()=>true,get:db.get,userData:()=>dir,crypto,http:mutatingHttp,interval:0})
  const mid=controlled.start({imagePath:image,message:'hi',recipients:controlled.preview({audience:'PICK',partyIds:[a,b]}).customers,clientKey:'mid-consent'}).broadcastId; await wait(mid)
  assert.equal(controlled.status({broadcastId:mid}).recipients[1].status,'SKIPPED'); assert.equal(sendCount,1)
  db.get().prepare('UPDATE party SET whatsapp_offers=1,mobile=? WHERE id=?').run('9876543211',b)
  sendCount=0
  const numberHttp=async url => { if (url.endsWith('/media')) return {ok:true,json:async()=>({id:'media'})}; if (++sendCount===1) db.get().prepare('UPDATE party SET mobile=? WHERE id=?').run('9876543212',b); return {ok:true,json:async()=>({messages:[{id:'wamid.test'}]})} }
  const changed=createBroadcast({online:()=>true,get:db.get,userData:()=>dir,crypto,http:numberHttp,interval:0})
  const num=changed.start({imagePath:image,message:'hi',recipients:controlled.preview({audience:'PICK',partyIds:[a,b]}).customers,clientKey:'mid-number'}).broadcastId; await wait(num); assert.equal(changed.status({broadcastId:num}).recipients[1].status,'SKIPPED')
  const timeoutHttp=async url => url.endsWith('/media') ? {ok:true,json:async()=>({id:'media'})} : new Promise(()=>{})
  const timed=createBroadcast({online:()=>true,get:db.get,userData:()=>dir,crypto,http:timeoutHttp,timeout:5,interval:0})
  const uncertain=timed.start({imagePath:image,message:'hi',recipients:timed.preview({audience:'PICK',partyIds:[a]}).customers,clientKey:'timeout'}).broadcastId
  await new Promise(r=>setTimeout(r,20)); assert.equal(timed.status({broadcastId:uncertain}).recipients[0].status,'UNKNOWN')
  timed.resume({broadcastId:uncertain}); await new Promise(r=>setTimeout(r,10)); timed.retryFailed({broadcastId:uncertain}); await new Promise(r=>setTimeout(r,10)); assert.equal(timed.status({broadcastId:uncertain}).recipients[0].status,'UNKNOWN')
  // Contract v3 regressions, using only the fake HTTP transport.
  const snapshot = wa.preview({audience:'PICK',partyIds:[a]}).customers
  db.get().prepare('UPDATE party SET mobile=? WHERE id=?').run('9876543222',a)
  calls=[]; const stale = wa.start({imagePath:image,message:'hi',recipients:snapshot,clientKey:'snapshot'}).broadcastId; await wait(stale)
  assert.equal(wa.status({broadcastId:stale}).skipped,1); assert.equal(calls.length,0)
  save({id:a,name:'Alice',mobile:'9876543210',whatsapp_offers:1})
  save({id:a,name:'Alice',mobile:'9876543222'}); assert.equal(get(a),0)
  // Owner/manager editor re-submits the ticked box with a NEW number: permission is still dropped.
  save({id:a,name:'Alice',mobile:'9876543222',whatsapp_offers:1}); assert.equal(get(a),1)
  save({id:a,name:'Alice',mobile:'9876543210',whatsapp_offers:1}); assert.equal(get(a),0)
  // A separate save for the unchanged number records fresh permission.
  save({id:a,name:'Alice',mobile:'9876543210',whatsapp_offers:1}); assert.equal(get(a),1)
  calls=[]; const testResult = await wa.test({mobile:'9876543210',imagePath:image,message:'hi'}); assert.equal(testResult.messageId,'wamid.test'); assert.equal(calls[1].body.product_policy,'STRICT'); responses=[{}, {json:{messages:[{id:'bad-id'}]}}]; await assert.rejects(wa.test({mobile:'9876543210',imagePath:image,message:'hi'}),/did not confirm/)
  const photoRow = db.get().prepare('SELECT image_name FROM wa_broadcast WHERE id=?').get(stable)
  assert.match(photoRow.image_name,new RegExp('^'+stable+'-[a-f0-9]{12}\\.png$'))
  assert.ok(fs.existsSync(path.join(dir,'broadcasts',String(stable),photoRow.image_name)))
  calls=[]; responses=[{}, {status:502}]; const gateway=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(gateway); assert.equal(wa.status({broadcastId:gateway}).unknown,1)
  calls=[]; responses=[{}, {json:{messages:[{id:'bad-id'}]}}]; const bad=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(bad); assert.equal(wa.status({broadcastId:bad}).unknown,1)
  calls=[]; responses=[{}, ...Array(3).fill({status:400,json:{error:{code:130429}}})]; const exhausted=start({imagePath:image,message:'hi',partyIds:[a,b]}).broadcastId; await wait(exhausted); assert.equal(wa.status({broadcastId:exhausted}).status,'PAUSED'); assert.equal(wa.status({broadcastId:exhausted}).pending,2)
  calls=[]; responses=[{}, {status:400,json:{error:{code:131050}}}]; const opted=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(opted); assert.equal(wa.status({broadcastId:opted}).recipients[0].status,'OPTED_OUT'); assert.equal(get(a),0); calls=[]; wa.retryFailed({broadcastId:opted}); await wait(opted); assert.equal(calls.length,0)
  save({id:a,name:'Alice',mobile:'9876543210',whatsapp_offers:1})
  calls=[]; responses=[{}, {status:400,json:{error:{code:132001}}}]; const template=start({imagePath:image,message:'hi',partyIds:[a]}).broadcastId; await wait(template); assert.equal(wa.status({broadcastId:template}).status,'STOPPED'); assert.match(wa.status({broadcastId:template}).error,/template/)
  db.get().prepare("UPDATE wa_broadcast_recipient SET status='SENDING',claimed_at=?,claim_run_id='old' WHERE broadcast_id=?").run(new Date().toISOString(),template); wa.recover(); assert.equal(wa.status({broadcastId:template}).unknown,1); assert.equal(wa.status({broadcastId:template}).status,'PAUSED')
  db.get().prepare("UPDATE wa_broadcast_recipient SET phone='9876543210' WHERE broadcast_id=?").run(template)
  db.close(); db.open(dir); assert.equal(wa.status({broadcastId:template}).status,'ARCHIVED'); assert.throws(()=>wa.resume({broadcastId:template}),/history from a restored backup/)
  const { auth, bootstrap, session } = require('../electron/auth.cjs')
  bootstrap()
  const ready = app.whenReady; app.whenReady = () => new Promise(() => {})
  const ipc = require('electron').ipcMain, handlers = new Map(), originalHandle = ipc.handle
  ipc.handle = (channel, fn) => handlers.set(channel,fn)
  const { guard, registerIpc } = require('../electron/main.cjs'); registerIpc(); ipc.handle=originalHandle; app.whenReady = ready
  assert.deepEqual(await handlers.get('app:edition')({},{}),{edition:'pro'})
  auth.login({username:'admin',password:'admin'}); auth.changePassword({currentPassword:'admin',newPassword:'admin123'})
  session.set({username:'staff',role:'staff'})
  const staffEdit = await handlers.get('party:save')({},{id:a,party_type:'CUSTOMER',name:'Alice edited',metals:[],whatsapp_offers:0})
  assert.equal(staffEdit.ok,true); assert.equal(get(a),0)
  session.set({username:'owner',role:'owner'})
  assert.equal((await handlers.get('settings:set')({},{key:'wa_token',value:'plain'})).ok,false)

  const ownerOnly = ['settings','saveSettings','test']
  const channels = [...ownerOnly,'ready','resendUnknown','preview','setConsent','start','status','retryFailed','resume','list','pickImage']
  for (const role of ['staff','manager','owner']) { session.set({username:role,role}); for (const name of channels) { let allowed=true; try { guard('waBroadcast:'+name,{}) } catch { allowed=false }; assert.equal(allowed,role === 'owner' || (role === 'manager' && !ownerOnly.includes(name)),role+' '+name) } }
  console.log('Broadcast fake HTTP assertions passed')
  db.close(); db.open(dir)
  assert.equal(get(id), 0, 'migration is idempotent')
  db.get().prepare('DELETE FROM party WHERE id=?').run(b)
  assert.equal(db.get().prepare('SELECT count(*) n FROM wa_broadcast_recipient WHERE party_id=?').get(b).n > 0,true)
  assert.ok(wa.status({broadcastId:mid}).recipients.some(r => r.name === 'Bob'))
  const backups = require('../electron/backup.cjs')
  const backupFile = path.join(dir,'offer-backup.db'); await backups.snapshot(db.get(),backupFile)
  await backups.restore({filePath:backupFile,dataDir:path.join(dir,'data'),db})
  assert.equal(wa.status({broadcastId:stable}).status,'ARCHIVED'); assert.throws(()=>wa.resume({broadcastId:stable}),/history from a restored backup/); assert.throws(()=>wa.start(same),/history from a restored backup/); assert.match(fs.readFileSync(path.join(dir,'data','restore-recovery-notice.txt'),'utf8'),/Re-check WhatsApp offer permissions/)
  const clear = await backups.clearEntries({dataDir:path.join(dir,'data'),db})
  assert.ok(clear.removed.wa_broadcast > 0); assert.equal(db.get().prepare('SELECT count(*) n FROM wa_broadcast_recipient').get().n,0); assert.equal(fs.existsSync(path.join(dir,'broadcasts')),false)
  console.log('Broadcast assertions passed, 0 failed')
  app.quit()
}).catch(e => { console.error(e); app.exit(1) })

