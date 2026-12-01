const { get } = require('./db.cjs')
const calc = require('./calc.cjs')
const { session, auth } = require('./auth.cjs')
const { app } = require('electron')
const fs = require('node:fs'), path = require('node:path')
const dateFor = (options = {}) => calc.localISODate(options.now ? new Date(options.now) : new Date())
const r2 = calc.r2, r3 = calc.r3
const role = () => session.get()?.role === 'owner' ? 'owner' : session.get()?.role === 'manager' ? 'manager' : 'staff'
const one = (db, sql, ...args) => db.prepare(sql).get(...args)
const setting = (db, key) => one(db, 'SELECT value FROM settings WHERE key=?', key)?.value

// Latest available rate for each group on or before the requested local date.
// Rates come from the one shared query in metal-rate.cjs.
const { ratesFor } = require('./metal-rate.cjs')
function unclosed(db, date) {
  return one(db, "SELECT COUNT(*) n FROM closing_session WHERE business_date<? AND status<>'LOCKED'", date).n
}
function health(db, date) {
  let lastLocalBackup = null
  try {
    const state = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'backups', 'status.json'), 'utf8'))
    if (state.localPath && fs.existsSync(state.localPath)) lastLocalBackup = state.localAt || null
  } catch {}
  return { lastLocalBackup, lastDriveBackup: setting(db, 'gdrive_last_backup_at') || null,
    defaultPassword: auth.status().defaultPassword, unclosedDays: unclosed(db, date) }
}
function summary(options = {}) {
  const db = get(), date = dateFor(options), month = date.slice(0, 8) + '01', currentRole = role()
  const salesFor = (from, to, today) => {
    const s = one(db, `SELECT COALESCE(SUM(CASE WHEN gst_not_required=0 AND UPPER(COALESCE(prefix,'')) NOT LIKE 'ESM%' AND UPPER(bill_no) NOT LIKE 'ESM%' THEN total_amount ELSE 0 END),0) gross,
      SUM(CASE WHEN gst_not_required=0 AND UPPER(COALESCE(prefix,'')) NOT LIKE 'ESM%' AND UPPER(bill_no) NOT LIKE 'ESM%' THEN 1 ELSE 0 END) bills,
      SUM(CASE WHEN (gst_not_required=1 OR UPPER(COALESCE(prefix,'')) LIKE 'ESM%' OR UPPER(bill_no) LIKE 'ESM%') THEN 1 ELSE 0 END) estimates FROM sale WHERE bill_date BETWEEN ? AND ?`, from, to)
    const returns = one(db, `SELECT COALESCE(SUM(r.total_amount),0) n FROM sale_return r LEFT JOIN sale s ON s.id=r.against_sale_id
      WHERE r.return_date BETWEEN ? AND ? AND (s.id IS NULL OR (s.gst_not_required=0 AND UPPER(COALESCE(s.prefix,'')) NOT LIKE 'ESM%' AND UPPER(s.bill_no) NOT LIKE 'ESM%'))`, from, to).n
    const result = { gross: r2(s.gross), returns: r2(returns), net: r2(s.gross-returns), bills: s.bills || 0 }
    if (today) result.estimates = s.estimates || 0
    return result
  }
  const collected = { cash: 0, upi: 0, card: 0, cheque: 0, neft: 0, other: 0, total: 0, orderAdvance: 0, estimateDeposits: 0 }
  const add = (mode, amount) => {
    const m = String(mode || '').toLowerCase()
    const key = m.includes('cash') ? 'cash' : m.includes('upi') ? 'upi' : m.includes('card') ? 'card' : /cheque|check/.test(m) ? 'cheque' : /neft|bank|rtgs|imps/.test(m) ? 'neft' : 'other'
    collected[key] += Number(amount || 0)
  }
  for (const s of db.prepare('SELECT * FROM sale WHERE bill_date=?').all(date)) {
    const payments = db.prepare('SELECT mode, amount FROM sale_payment WHERE sale_id=? ORDER BY line_no').all(s.id)
    let advance = Math.max(0, one(db, 'SELECT COALESCE(SUM(advance_amount),0) n FROM order_booking WHERE sale_id=?', s.id).n)
    // Match posting and Day Book: the cash advance offsets cash legs first.
    const legs = (payments.length ? payments : [{ mode: s.payment_mode, amount: s.amount_received }])
      .map((p, i) => ({ ...p, i })).sort((a,b) => Number(!['Cash',''].includes(a.mode ?? '')) - Number(!['Cash',''].includes(b.mode ?? '')) || a.i-b.i)
    for (const p of legs) {
      const deduction = Math.min(advance, Math.max(Number(p.amount || 0), 0)); advance = r2(advance-deduction)
      const amount = r2(Number(p.amount || 0)-deduction)
      if (s.gst_not_required || (/^ESM/i.test(s.prefix || '') || /^ESM/i.test(s.bill_no || ''))) collected.estimateDeposits += amount
      else add(p.mode, amount)
    }
  }
  for (const v of db.prepare("SELECT payment_type, amount FROM voucher WHERE voucher_date=? AND kind='RECEIPT'").all(date)) add(v.payment_type, v.amount)
  collected.orderAdvance = r2(one(db, 'SELECT COALESCE(SUM(advance_amount),0) n FROM order_booking WHERE order_date=?', date).n)
  add('cash', collected.orderAdvance)
  for (const k of ['cash','upi','card','cheque','neft','other']) collected[k] = r2(collected[k])
  collected.estimateDeposits = r2(collected.estimateDeposits)
  collected.total = r2(collected.estimateDeposits + ['cash','upi','card','cheque','neft','other'].reduce((sum,k) => sum + collected[k],0))
  const old = one(db, `SELECT COALESCE(SUM(u.final_wt),0) fine, COALESCE(SUM(u.amount),0) amount FROM sale_urd u
    LEFT JOIN sale s ON s.id=u.sale_id LEFT JOIN urd_bill b ON b.id=u.urd_bill_id WHERE COALESCE(s.bill_date,b.bill_date)=?`, date)
  const rates = ratesFor(db, date), rows = new Map()
  const row = metal => { metal ||= 'Unknown'; if (!rows.has(metal)) rows.set(metal, { metal, pieces:0, grossWt:0, fineWt:0, heldPieces:0, heldFineWt:0, looseFineWt:0, countedFineWt:0, costValue:0 }); return rows.get(metal) }
  for (const t of db.prepare(`SELECT COALESCE(ty.name,'Unknown') metal, ts.*
    FROM tag_stock ts JOIN item i ON i.id=ts.item_id LEFT JOIN item_type ty ON ty.id=i.item_type_id WHERE ts.status='IN_STOCK'`).all()) {
    const a=row(t.metal); if (!require('./availability.cjs').availability(db,t).saleable) { a.heldPieces++; a.heldFineWt+=t.final_wt } else { a.pieces++; a.grossWt+=t.gross_wt; a.fineWt+=t.final_wt; a.costValue+=t.final_wt*t.purchase_rate }
  }
  for (const l of db.prepare("SELECT metal, SUM(CASE direction WHEN 'IN' THEN fine_wt ELSE -fine_wt END) fine FROM loose_stock WHERE is_tagged=0 GROUP BY metal").all()) row(l.metal).looseFineWt += l.fine || 0
  // Counted metal has item identities and no physical tag. Use document lines,
  // preserving the purity recorded on each movement rather than today's group rate.
  for (const [table, sign] of [['purchase_item',1],['sale_item',-1],['sale_return_item',1],['purchase_return_item',-1]]) {
    const direction = table === 'purchase_item' ? "CASE l.direction WHEN 'OUT' THEN -1 ELSE 1 END" : '1'
    for (const l of db.prepare(`SELECT ty.name metal, SUM(${direction} * l.net_wt * l.purity / 100) fine
      FROM ${table} l JOIN item i ON i.id=l.item_id JOIN item_type ty ON ty.id=i.item_type_id
      WHERE i.stock_mode='LOOSE_QTY_WT' AND ty.name IN ('Gold','Silver','Platinum') GROUP BY ty.name`).all())
      row(l.metal).countedFineWt += sign * (l.fine || 0)
  }
  const stock = [...rows.values()].sort((a,b)=>a.metal.localeCompare(b.metal)).map(a => {
    for (const k of ['grossWt','fineWt','heldFineWt','looseFineWt','countedFineWt']) a[k]=r3(a[k])
    if (currentRole === 'staff') delete a.costValue
    else { a.costValue=r2(a.costValue); const rate=rates.rates.filter(x => x.metal===a.metal && x.purity>0 && x.latest_rate>0).sort((x,y)=>String(y.latest_date).localeCompare(String(x.latest_date)) || y.purity-x.purity || x.item_group_id-y.item_group_id)[0]; a.bhavValue=rate ? r2(a.fineWt*rate.latest_rate*100/rate.purity) : null; a.bhavBasis=rate ? {group_name:rate.group_name,purity:rate.purity,date:rate.latest_date} : null }
    return a
  })
  return { date, role:currentRole, sales:{ today:salesFor(date,date,true), month:salesFor(month,date,false) }, collected,
    oldGold:{ fineToday:r3(old.fine), amountToday:r2(old.amount) }, stock, rates, health:currentRole==='staff' ? null : health(db,date) }
}
function attention(options = {}) {
  const db=get(), date=dateFor(options), items=[]
  const add=(key,label,count,route)=>{ if(count>0) items.push({key,label,count,route,params:{}}) }
  const count=(sql,...p)=>one(db,sql,...p).n
  add('ordersDue','Orders due',count("SELECT COUNT(*) n FROM order_booking WHERE status NOT IN ('DELIVERED','CANCELLED') AND delivery_date<>'' AND delivery_date<=?",date),'orders')
  add('karigarOverdue','Karigar overdue',count("SELECT COUNT(*) n FROM order_booking WHERE status='ISSUED' AND karagir_date<>'' AND karagir_date<?",date),'orders')
  add('repairsReady','Repairs ready',count("SELECT COUNT(*) n FROM repair_job WHERE status='READY'"),'repairs')
  add('repairsOverdue','Repairs overdue',count("SELECT COUNT(*) n FROM repair_job WHERE status NOT IN ('DELIVERED','CANCELLED') AND promised_date<>'' AND promised_date<?",date),'repairs')
  add('gssDueToday','Scheme instalments due today',count("SELECT COUNT(*) n FROM gss_receipt r JOIN gss_account a ON a.id=r.gss_id WHERE a.closed=0 AND r.status='PENDING' AND r.due_date=?",date),'schemes')
  add('goldLoanInterestDue','Gold loan interest due',count("SELECT COUNT(*) n FROM gold_loan WHERE status='ACTIVE' AND (interest_balance>0 OR (annual_rate>0 AND principal_outstanding>0 AND last_interest_date<?))",date),'gold-loans')
  add('udhaarOld','Old customer dues',count(`SELECT COUNT(*) n FROM party p WHERE p.party_type='CUSTOMER' AND p.opening_balance*(CASE p.opening_dr_cr WHEN 'Dr' THEN 1 ELSE -1 END)+COALESCE((SELECT SUM(debit-credit) FROM ledger_entry WHERE party_id=p.id AND entry_date<=?),0)>0 AND COALESCE((SELECT MAX(entry_date) FROM ledger_entry WHERE party_id=p.id AND entry_date<=?),substr(p.created_at,1,10))<date(?,'-30 days')`,date,date,date),'outstanding')
  add('unclosedDays','Unclosed days',unclosed(db,date),'closing')
  if(role()!=='staff') add('approvalsPending','Approvals pending',count("SELECT COUNT(*) n FROM approval_request WHERE status='REQUESTED'"),'settings')
  add('lowStock','Low stock',require('./api.cjs').reports.reorder().length,'stock')
  return {items}
}
function leakage(options={}) {
  session.require('view_financials')
  const db=get(), date=dateFor(options), events=db.prepare("SELECT * FROM audit_event WHERE substr(event_time,1,10)=? ORDER BY event_time DESC,id DESC").all(date)
  const map=e=>({at:e.event_time,user:e.actor,doc:`${e.entity} ${e.entity_id ?? ''}`.trim(),before:e.before_json ? JSON.parse(e.before_json) : null,after:e.after_json ? JSON.parse(e.after_json) : null})
  const threshold=Number(setting(db,'leakage_discount_pct') ?? 5)
  const bigDiscounts=db.prepare(`SELECT bill_no, salesman user, bill_discount+making_discount+loyalty_discount discount, CASE WHEN bill_amount>0 THEN 100.0*(bill_discount+making_discount+loyalty_discount)/bill_amount ELSE 0 END pct FROM sale WHERE bill_date=? AND gst_not_required=0 AND UPPER(COALESCE(prefix,'')) NOT LIKE 'ESM%' AND UPPER(bill_no) NOT LIKE 'ESM%'`).all(date).filter(x=>x.pct>threshold).map(x=>({...x,discount:r2(x.discount),pct:r2(x.pct)}))
  const ret=one(db,'SELECT COUNT(*) count, COALESCE(SUM(total_amount),0) amount, SUM(CASE WHEN against_sale_id IS NULL THEN 1 ELSE 0 END) unlinked, COALESCE(SUM(refund_amount),0) refunds FROM sale_return WHERE return_date=?',date)
  const close=one(db,'SELECT variance FROM closing_session WHERE business_date=? ORDER BY id DESC LIMIT 1',date)
  return {date,edits:events.filter(e=>(/^(edit|update)$/i.test(e.operation) || (e.operation === 'save' && e.entity_id != null && e.before_json != null))).map(map),deletes:events.filter(e=>/^(delete|remove)$/i.test(e.operation)).map(map),bigDiscounts,returns:{count:ret.count,amount:r2(ret.amount),unlinked:ret.unlinked||0},refunds:r2(ret.refunds),cashVariance:close?.variance == null ? null : r2(close.variance)}
}
function ageing(options={}) {
  session.require('view_financials')
  const db=get(), date=dateFor(options), buckets=['0–90','91–180','181–365','365+'].map(label=>({label,pieces:0,fineWt:0,costValue:0}))
  const tags=db.prepare(`SELECT ts.tag, i.name item_name, MAX(0,CAST(julianday(?) - julianday(ts.entry_date) AS INTEGER)) days, ts.final_wt fineWt, ts.final_wt*ts.purchase_rate costValue FROM tag_stock ts JOIN item i ON i.id=ts.item_id WHERE ts.status='IN_STOCK' ORDER BY days DESC,ts.id LIMIT -1`).all(date)
  for(const t of tags) { const b=buckets[t.days<=90?0:t.days<=180?1:t.days<=365?2:3]; b.pieces++; b.fineWt+=t.fineWt; b.costValue+=t.costValue }
  for(const b of buckets) { b.fineWt=r3(b.fineWt); b.costValue=r2(b.costValue) }
  return {buckets,oldest:tags.slice(0,20).map(t=>({...t,fineWt:r3(t.fineWt),costValue:r2(t.costValue)}))}
}
module.exports={ dashboard:{summary,attention,leakage,ageing}, ratesFor }
