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
  const makeLoose = (name, stock_mode, uom) => api.item.save({name, item_type_id:group.item_type_id, item_group_id:group.id, design_id:null, weight_mode:'WEIGHT', stock_mode, uom, hsn:'7113', image:''})
  const loose = makeLoose('Cost Mani', 'LOOSE_WT', 'GRAM')
  const coin = makeLoose('Cost Coin', 'LOOSE_QTY_WT', 'PCS')
  const allocated = makeLoose('Allocated Mani', 'LOOSE_WT', 'GRAM')
  const datedHead = {...bill.head, invoice_date:'2026-10-19'}
  const savePurchase = items => api.purchase.save({head:datedHead, items})
  savePurchase([{item_id:loose,item_name:'Cost Mani',qty:1,gross_wt:10,net_wt:10,purity:91.6,rate:4321}])
  savePurchase([{item_id:coin,item_name:'Cost Coin',qty:2,gross_wt:16,net_wt:16,purity:91.6,rate:5432}])
  const mixed = savePurchase([{item_id:null,item_name:'Mixed / Miscellaneous Metal',qty:0,gross_wt:100,net_wt:100,purity:91.6,rate:6789,allocations:[{item_id:allocated,gross_wt:20}]}])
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
  for (const role of ['staff','manager','owner']) {
    session.set({username:role,role})
    for (const [name, item_id, rate] of [['loose',loose,4321],['coin',coin,5432],['mixed allocation',allocated,6789]]) {
      const r = await call('looseItem:ledger',{item_id})
      const row = r.data?.find(x => x.doc_type === 'PURCHASE')
      check(`${role} ${name} movement physical identity`, r.ok && row && row.item_id === item_id && row.gross_wt > 0 && row.doc_id && row.doc_no && row.entry_date)
      check(`${role} ${name} movement cost policy`, row && (role === 'staff' ? !('rate' in row) && !('amount' in row) && !Object.keys(row).some(k => /cost|value|valuation/i.test(k)) : (name === 'mixed allocation' ? row.rate > 0 : row.rate === rate) && row.amount > 0))
    }
    const metal = await call('looseStock:ledger',{metal:'Gold'})
    check(`${role} metal movement physical identity`, metal.ok && metal.data.some(x => x.doc_type === 'PURCHASE' && x.doc_id === mixed.id && x.fine_wt > 0))
    check(`${role} metal movement cost policy`, role !== 'staff' || metal.data.every(row => !Object.keys(row).some(k => /rate|amount|cost|value|valuation/i.test(k))))
  }
  session.set({username:'staff',role:'staff'})
  const receiving = await call('purchase:read',{id:mixed.id})
  check('staff mixed receiving allocation remains usable', receiving.ok && receiving.data.items[0].allocations.some(x => x.item_id === allocated && x.gross_wt === 20))
  const tagging = await call('purchase:openForTagging',{metal:'Gold'})
  check('staff label flow finds mixed purchase', tagging.ok && tagging.data.some(x => x.id === mixed.id))
  const labels = await call('looseStock:convert',{itemId:item,purchaseId:mixed.id,entry_date:'2026-10-19',rows:[{gross_wt:10,purity:91.6,qty:1}]})
  check('staff can create labels from received mixed purchase', labels.ok)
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
