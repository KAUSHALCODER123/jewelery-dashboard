const {app}=require('electron'), fs=require('fs'),os=require('os'),path=require('path');
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'edge-profile-')));
app.whenReady().then(()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'edge-db-')); const db=require('../../electron/db.cjs').open(root),api=require('../../electron/api.cjs');
const out=(k,v)=>console.log(k,JSON.stringify(v)); const run=(k,f)=>{try{out(k,{ok:true,result:f()})}catch(e){out(k,{ok:false,error:e.message})}};
try{
out('empty',{sales:db.prepare('select count(*) n from sale').get(),tags:db.prepare('select count(*) n from tag_stock').get(),integrity:db.pragma('integrity_check')});
const g=api.itemGroup.list().find(x=>x.name==='22K Gold');const item=api.item.save({name:'Edge ring',item_type_id:g.item_type_id,item_group_id:g.id,design_id:null,weight_mode:'WEIGHT',uom:'GRAM',hsn:'7113',image:''});const party=api.party.save({party_type:'CUSTOMER',name:'Edge customer',metals:[]});
const base={head:{prefix:'COM',bill_date:'2026-03-31',party_id:party,party_name:'Edge customer',is_credit:1,gst_pct:0,amount_received:0},items:[{item_id:item,item_name:'Edge ring',gross_wt:1,net_wt:1,purity:91.6,rate_per_gm:100}]};
for(const [name,val] of [['negative',-1],['nan',NaN],['string','abc'],['huge',1e20],['1e21',1e21]]) run('invalid-'+name,()=>{let x=structuredClone(base);x.items[0].rate_per_gm=val;let s=api.sale.save(x);return {save:s,read:api.sale.read({id:s.id}).total_amount}});
run('duplicate-sale',()=>[api.sale.save(base),api.sale.save(base)]);run('duplicate-receipt',()=>{let v={kind:'RECEIPT',voucher_date:'2026-03-31',party_id:party,amount:100,payment_type:'Cash'};return [api.voucher.save(v),api.voucher.save(v)]});
run('dates',()=>['2020-01-01','2099-01-01','2026-03-31','2026-04-01'].map(d=>api.sale.save({...base,head:{...base.head,bill_date:d}})));
run('loose-negative',()=>({balance:api.looseStock.summary({metal:'Gold'}),sale:api.sale.save(base),after:api.looseStock.summary({metal:'Gold'})}));
run('tag-double',()=>{api.tagStock.saveBatch({itemId:item,rows:[{gross_wt:2,purity:91.6,entry_date:'2026-03-31'}]});let t=api.tagStock.list({status:'IN_STOCK'})[0];let payload={...base,items:[{...base.items[0],tag:t.tag,tag_stock_id:t.id,gross_wt:2,net_wt:2}]};let s=api.sale.save(payload);let second;try{second=api.sale.save(payload)}catch(e){second=e.message}let ret={head:{return_date:'2026-04-01',party_id:party,against_sale_id:s.id,against_bill_no:s.bill_no,gst_pct:0},items:payload.items};let r=api.saleReturn.save(ret);let again;try{again=api.saleReturn.save(ret)}catch(e){again=e.message}return {s,second,r,again}});
run('duplicate-loose-return',()=>{let s=api.sale.save(base);let p={head:{return_date:'2026-04-01',party_id:party,against_sale_id:s.id,against_bill_no:s.bill_no,gst_pct:0},items:base.items};return [api.saleReturn.save(p),api.saleReturn.save(p)]});
run('parked-retry',()=>{let p=api.parked.park({owner:'edge',draft:base});let read=api.parked.read({id:p.id});let a=api.parked.finalize({id:p.id,revision:p.revision,sale:base});let b=api.parked.finalize({id:p.id,revision:p.revision,sale:base});return {read,a,b}});
run('delete-party',()=>api.party.remove({id:party}));run('delete-item',()=>api.item.remove({id:item}));
run('many-lines-split',()=>{let x={...base,head:{...base.head,is_credit:0,amount_received:100,payment_mode:'Cash'},items:Array.from({length:100},()=>({...base.items[0],rate_per_gm:1.005})),payments:[{mode:'Cash',amount:50},{mode:'UPI',amount:50}]};let s=api.sale.save(x);return api.sale.read({id:s.id})});
out('integrity-final',db.pragma('integrity_check'));
}catch(e){out('fatal',e.stack)} finally {app.quit()}});

