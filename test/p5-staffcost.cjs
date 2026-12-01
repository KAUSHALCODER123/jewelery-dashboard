const { app, ipcMain } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'staff-cost-profile-')))
app.whenReady().then(async () => {
  const db = require('../electron/db.cjs'); db.open(fs.mkdtempSync(path.join(os.tmpdir(), 'staff-cost-db-')))
  const { auth, bootstrap, session } = require('../electron/auth.cjs'); bootstrap()
  const ready = app.whenReady; app.whenReady = () => new Promise(() => {})
  const handlers = new Map(), original = ipcMain.handle; ipcMain.handle = (c, fn) => handlers.set(c, fn)
  require('../electron/main.cjs').registerIpc(); ipcMain.handle = original; app.whenReady = ready
  const call = async (c, p = {}) => { try { return await handlers.get(c)({}, p) } catch (e) { return {ok:false,error:e.message} } }
  await call('auth:login', {username:'admin', password:'admin'}); await call('auth:changePassword', {currentPassword:'admin', newPassword:'admin123'})
  const api = require('../electron/api.cjs'), group = api.itemGroup.list().find(x => x.name === '22K Gold')
  const item = api.item.save({name:'Cost Ring', item_type_id:group.item_type_id, item_group_id:group.id, design_id:null, weight_mode:'WEIGHT', uom:'GRAM', hsn:'7113', image:''})
  const supplier = api.party.save({name:'Cost Supplier', party_type:'SUPPLIER'})
  const bill = {head:{prefix:'MI', invoice_date:new Date().toLocaleDateString('en-CA'), party_id:supplier, party_name:'Cost Supplier', is_credit:1, gst_pct:0, metal:'Gold'},items:[{item_id:item,item_name:'Cost Ring',qty:1,gross_wt:10,net_wt:10,purity:91.6,rate:6543,wastage_pct:0}]}
  session.set({username:'manager',role:'manager'}); const created = await call('purchase:save',bill)
  const id = created.data.id; await call('purchase:save',{...bill,head:{...bill.head,id},items:[{...bill.items[0],rate:7654}]})
  let pass=0, fail=0; const check=(s,v)=>{console.log(`${v?'PASS':'FAIL'} ${s}`);v?pass++:fail++}
  const targets = [...handlers.keys()].filter(c => /^(audit:|approvals:|purchase:|purchaseReturn:|reports:|party:)/.test(c))
  check('registered channels enumerated', targets.includes('audit:list') && targets.includes('purchase:read') && targets.includes('purchase:page'))
  for (const role of ['staff','manager','owner']) {
    session.set({username:role,role})
    for (const c of ['audit:list','purchase:list','purchase:page','purchase:read','purchase:forPrint']) {
      const r=await call(c,{id,entity:'purchase'}), text=JSON.stringify(r.data || '')
      check(`${role} ${c} cost policy`, role==='staff' ? !text.includes('7654') && !text.includes('6543') && !text.includes('bill_amount') : r.ok && (c === 'purchase:list' || c === 'purchase:page' ? text.includes('bill_amount') : text.includes('7654')))
      if(role==='staff' && c==='purchase:read') check('staff receiving item and weight',r.ok && r.data.items?.[0]?.item_name==='Cost Ring' && r.data.items[0].net_wt===10)
    }
  }
  session.set({username:'staff',role:'staff'})
  for (const c of ['approvals:list','purchaseReturn:list','purchaseReturn:page','purchaseReturn:read','reports:ledger','reports:accountCumStock','reports:gstReturn','reports:gstRegister','reports:gstSummary','reports:hsnSummary','reports:mis','reports:dashboard','reports:dashboardV2']) check(`staff denied ${c}`, !(await call(c,{id,partyId:supplier})).ok)
  const reads = [...handlers.keys()].filter(c => /^(purchase|purchaseReturn|audit|approvals|reports|party|customer|tagStock|inventory|branch):/.test(c) && /:(list|read|page|forPrint|summary|balance|tally|openForTagging|stock|findByTag|exact|exactLookup|searchPaged|ledger|accountCumStock|dayBook|register|gstReturn|gstSummary|outstanding|outstandingList|mis|dashboard|dashboardV2)$/.test(c))
  for (const c of reads) {
    const result = await call(c,{id,partyId:supplier,party_id:supplier,book:'PURCHASE',direction:'IN',from:'2000-01-01',to:'2099-12-31'})
    const data = JSON.stringify(result.data || '')
    check(`staff registered read ${c} hides rates`, !data.includes('7654') && !data.includes('6543'))
  }
  check('supplier customer summary denied', !(await call('customer:summary',{party_id:supplier})).ok)
  check('supplier balance denied', !(await call('party:balance',{id:supplier})).ok)
  const parties = await call('party:list',{type:'SUPPLIER'}); check('supplier list omits balance', !('balance' in parties.data.find(p=>p.id===supplier)))
  console.log(`${pass} passed, ${fail} failed`); process.exitCode=fail?1:0; app.quit()
})
