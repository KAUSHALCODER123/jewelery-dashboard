const { app } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pa-dashboard-profile-')))
app.whenReady().then(() => {
  let checks = 0
  const eq = (actual, expected) => { assert.deepEqual(actual, expected); checks++ }
  try {
    const database = require('../electron/db.cjs'); database.open(fs.mkdtempSync(path.join(os.tmpdir(), 'pa-dashboard-db-')))
    const db = database.get(), { session } = require('../electron/auth.cjs'), { dashboard, ratesFor } = require('../electron/dashboard.cjs')
    const { calc } = require('../electron/api.cjs')
    process.env.TZ = 'Asia/Kolkata'
    const now = new Date('2026-11-29T19:00:00Z'), opts = {now}
    eq(require('../electron/calc.cjs').localISODate(now), '2026-11-30')
    const today='2026-11-30'
    const gold=db.prepare("SELECT * FROM item_group WHERE name='22K Gold'").get()
    const silver=db.prepare("SELECT * FROM item_group WHERE name LIKE '%Silver%' LIMIT 1").get()
    const item = db.prepare("INSERT INTO item (name,item_type_id,item_group_id) VALUES (?,?,?)")
    const gi=item.run('Ring',gold.item_type_id,gold.id).lastInsertRowid, si=item.run('Silver',silver.item_type_id,silver.id).lastInsertRowid
    const tag=db.prepare('INSERT INTO tag_stock(tag,item_id,gross_wt,net_wt,final_wt,purity,purchase_rate,entry_date) VALUES (?,?,?,?,?,?,?,?)')
    tag.run('G1',gi,10,10,9,90,100,'2026-11-01')
    const held=tag.run('G2',gi,20,20,18,90,100,'2026-07-01').lastInsertRowid
    tag.run('S1',si,30,30,30,100,10,'2025-01-01')
    db.prepare("INSERT INTO stock_hold(tag_id,kind,expires_at) VALUES (?,'RESERVATION','2000-01-01')").run(held)
    db.prepare("INSERT INTO loose_stock(metal,fine_wt,direction,doc_type) VALUES ('Gold',2,'IN','OPENING')").run()
    db.prepare('INSERT INTO metal_rate(item_group_id,rate_date,rate_per_gm) VALUES (?,?,?)').run(gold.id,'2026-11-29',916)
    const sale=db.prepare('INSERT INTO sale(bill_no,bill_date,total_amount,amount_received,gst_not_required,bill_amount,bill_discount,salesman) VALUES (?,?,?,?,?,?,?,?)')
    const s1=sale.run('1',today,1000,600,0,1100,100,'Ravi').lastInsertRowid
    sale.run('2',today,500,0,0,500,0,'Ravi'); sale.run('3',today,200,0,1,200,0,'Ravi')
    sale.run('4','2026-11-29',300,0,0,300,0,'Ravi'); sale.run('5','2026-12-01',900,0,0,900,0,'Ravi')
    db.prepare("INSERT INTO sale_payment(sale_id,mode,amount) VALUES (?,'Cash',400),(?,'UPI',200)").run(s1,s1)
    db.prepare("INSERT INTO sale_return(return_no,return_date,against_sale_id,total_amount,refund_amount) VALUES ('1',?,?,100,40)").run(today,s1)
    db.prepare("INSERT INTO sale_urd(sale_id,final_wt,amount) VALUES (?,2,200)").run(s1)
    db.prepare("INSERT INTO voucher(kind,voucher_no,voucher_date,amount,payment_type) VALUES ('RECEIPT','1',?,50,'Card')").run(today)
    db.prepare("INSERT INTO order_booking(order_no,order_date,delivery_date,advance_amount) VALUES ('1',?,'2026-11-29',100)").run(today)
    const party=db.prepare("INSERT INTO party(name,opening_balance,created_at) VALUES ('Old',100,'2026-01-01')").run().lastInsertRowid
    const scheme=db.prepare("INSERT INTO gss_scheme(code,name) VALUES ('T','Test')").run().lastInsertRowid
    const account=db.prepare("INSERT INTO gss_account(gs_no,scheme_id,party_id,start_date,maturity_date) VALUES ('T',?,?,'2026-01-01','2027-01-01')").run(scheme,party).lastInsertRowid
    db.prepare("INSERT INTO gss_receipt(gss_id,receipt_no,due_date) VALUES (?,'1',?)").run(account,today)
    db.prepare("INSERT INTO audit_event(actor,operation,entity,entity_id,event_time,before_json,after_json) VALUES ('Ravi','edit','sale',1,?,'{\"x\":1}','{\"x\":2}')").run(today+' 10:00:00')
    session.set({role:'owner'})
    const conversion=sale.run('6',today,500,500,0,500,0,'Ravi').lastInsertRowid
    db.prepare("INSERT INTO sale_payment(sale_id,mode,amount) VALUES (?,'UPI',400),(?,'Cash',100)").run(conversion,conversion)
    db.prepare("INSERT INTO order_booking(order_no,order_date,advance_amount,sale_id) VALUES ('old','2026-11-29',100,?)").run(conversion)
    const estimate=sale.run('ESM-7',today,50,50,1,50,0,'Ravi').lastInsertRowid
    db.prepare("INSERT INTO audit_event(actor,operation,entity,entity_id,event_time,before_json,after_json) VALUES ('Editor','save','sale',?,?,'{}','{}')").run(s1,today+' 11:00:00')
    const api=require('../electron/api.cjs')
    const coin=api.item.save({name:'Coin',item_type_id:gold.item_type_id,item_group_id:gold.id,stock_mode:'LOOSE_QTY_WT',weight_mode:'WEIGHT',uom:'PCS',design_id:null,hsn:'7113',image:''})
    const supplier=api.party.save({name:'Supplier',party_type:'SUPPLIER'})
    api.purchase.save({head:{prefix:'PUR',invoice_date:today,party_id:supplier,party_name:'Supplier',metal:'Gold',gst_not_required:1},items:[{item_id:coin,item_name:'Coin',qty:1,gross_wt:10,net_wt:10,purity:100,rate:1,direction:'IN'}]})
    const s=dashboard.summary(opts)
    eq(s.collected.upi,600); eq(s.collected.cash,500); eq(s.collected.estimateDeposits,50)
    eq(dashboard.leakage(opts).edits.some(e=>e.user==='Editor'),true)
    eq(s.date,today); eq(s.role,'owner')
    eq(s.sales,{today:{gross:2000,returns:100,net:1900,bills:3,estimates:2},month:{gross:2300,returns:100,net:2200,bills:4}})
    eq(s.collected,{cash:500,upi:600,card:50,cheque:0,neft:0,other:0,total:1200,orderAdvance:100,estimateDeposits:50})
    eq(s.oldGold,{fineToday:2,amountToday:200})
    eq(s.stock.find(x=>x.metal==='Gold'),{metal:'Gold',pieces:1,grossWt:10,fineWt:9,heldPieces:1,heldFineWt:18,looseFineWt:2,countedFineWt:10,costValue:900,bhavValue:9000,bhavBasis:{group_name:gold.name,purity:gold.purity,date:'2026-11-29'}})
    eq(s.stock.find(x=>x.metal==='Silver').fineWt,30); eq(s.stock.find(x=>x.metal==='Silver').bhavValue,null)
    eq(s.rates,ratesFor(db,today)); eq(s.rates.missing,true) // only yesterday's rate exists: valued with it (latest_rate) but today's entry is still missing
    const otherGold=db.prepare("SELECT * FROM item_group WHERE item_type_id=? AND id<>? AND purity>0 ORDER BY purity DESC LIMIT 1").get(gold.item_type_id,gold.id)
    db.prepare('INSERT INTO metal_rate(item_group_id,rate_date,rate_per_gm) VALUES (?,?,?)').run(otherGold.id,'2026-11-30',otherGold.purity*20)
    const newer=dashboard.summary(opts).stock.find(x=>x.metal==='Gold')
    eq(newer.bhavValue,18000); eq(newer.bhavBasis,{group_name:otherGold.name,purity:otherGold.purity,date:today})
    eq(Object.keys(s.health).sort(),['defaultPassword','lastDriveBackup','lastLocalBackup','unclosedDays'])
    const keys=dashboard.attention(opts).items.map(x=>x.key); for(const k of ['ordersDue','gssDueToday','udhaarOld']) eq(keys.includes(k),true)
    const l=dashboard.leakage(opts); eq(l.returns,{count:1,amount:100,unlinked:0}); eq(l.refunds,40); eq(l.cashVariance,null); eq(l.edits.length,2); eq(l.bigDiscounts[0].discount,100)
    const a=dashboard.ageing(opts); eq(a.buckets.map(x=>x.pieces),[1,1,0,1]); eq(a.oldest[0].tag,'S1')
    db.prepare("INSERT INTO approval_request(action,entity) VALUES ('edit','sale')").run()
    eq(dashboard.attention(opts).items.some(x=>x.key==='approvalsPending'),true)
    session.set({role:'staff'}); eq(dashboard.attention(opts).items.some(x=>x.key==='approvalsPending'),false); const staff=dashboard.summary(opts); eq(staff.health,null); eq('costValue' in staff.stock[0],false); eq('bhavValue' in staff.stock[0],false)
    assert.throws(()=>dashboard.leakage(opts)); assert.throws(()=>dashboard.ageing(opts)); checks+=2
    const ready=app.whenReady, handle=require('electron').ipcMain.handle, handlers=new Map()
    app.whenReady=()=>new Promise(()=>{}); require('electron').ipcMain.handle=(channel,fn)=>handlers.set(channel,fn)
    const {registerIpc,guard}=require('../electron/main.cjs'); registerIpc(); app.whenReady=ready; require('electron').ipcMain.handle=handle
    for(const channel of ['dashboard:summary','dashboard:attention','dashboard:leakage','dashboard:ageing']) eq(handlers.has(channel),true)
    guard('dashboard:summary',{}); guard('dashboard:attention',{}); checks+=2
    assert.throws(()=>guard('dashboard:leakage',{})); assert.throws(()=>guard('dashboard:ageing',{})); checks+=2
    session.set({role:'manager'}); guard('dashboard:leakage',{}); guard('dashboard:ageing',{}); checks+=2
    console.log(`${checks} passed, 0 failed`); app.exit(0)
  } catch (e) { console.error(e); console.error(`${checks} passed, 1 failed`); app.exit(1) }
})
