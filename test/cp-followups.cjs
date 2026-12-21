/**
 * Competitive Parity Stream D — Follow-ups, activity history, backup health.
 * Tests date windows (incl. Feb-29 in non-leap years and Dec->Jan week wrap),
 * exclusions (paid/closed/cancelled/delivered), followup_done period scoping,
 * role-based amount redaction, template placeholders & WhatsApp URL encoding,
 * audit:list additive filters, and backup health state calculation.
 */
const { app, ipcMain } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-followups-'))
app.setPath('userData', tmp)

let pass = 0
let fail = 0
const failures = []
const check = (label, ok, detail = '') => {
  if (ok) {
    pass++
    console.log(`  PASS  ${label}`)
  } else {
    fail++
    const msg = detail ? `${label} (${detail})` : label
    failures.push(msg)
    console.log(`  FAIL  ${msg}`)
  }
}

app.whenReady().then(async () => {
  const database = require('../electron/db.cjs')
  database.open(tmp)
  const db = database.get()
  const { auth, bootstrap, session } = require('../electron/auth.cjs')
  bootstrap()

  const api = require('../electron/api.cjs')
  let followups

  // Wire IPC for permission tests
  const ready = app.whenReady
  app.whenReady = () => new Promise(() => {})
  const handlers = new Map()
  const origHandle = ipcMain.handle
  ipcMain.handle = (channel, fn) => handlers.set(channel, fn)
  require('../electron/main.cjs').registerIpc()
  ipcMain.handle = origHandle
  app.whenReady = ready

  const invoke = async (channel, payload = {}) => {
    const fn = handlers.get(channel)
    if (!fn) return { ok: false, error: `Missing IPC channel: ${channel}` }
    try { return await fn({}, payload) } catch (e) { return { ok: false, error: e.message } }
  }

  try {
    followups = require('../electron/followups.cjs')
    // Unlock default password and create manager + staff users
    await invoke('auth:login', { username: 'admin', password: 'admin' })
    await invoke('auth:changePassword', { currentPassword: 'admin', newPassword: 'admin123' })
    auth.addUser({ username: 'mgr1', name: 'Manager One', role: 'manager', password: 'pass123' })
    auth.addUser({ username: 'staff1', name: 'Staff One', role: 'staff', password: 'pass123' })
    session.set({ username: 'admin', role: 'owner' })

    api.company.save({ name: 'Parivar Jewels & Sons', state: 'Maharashtra' })

    // 1. Schema + backup clear check
    const tableExists = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='followup_done'`).get()
    check('followup_done table exists', tableExists)

    // 2. Date edge cases: Feb 29 & Dec->Jan year wrap & consent/no-phone
    const pFeb29 = api.party.save({
      party_type: 'CUSTOMER', name: 'Leap Priya', mobile: '9876543210',
      birth_date: '1992-02-29', anniversary: '2000-02-29', state: 'Maharashtra', metals: [],
    })
    const pWrapDec = api.party.save({
      party_type: 'CUSTOMER', name: 'Dec Ananya', whatsapp: '9123456789',
      anniversary: '2018-12-30', state: 'Maharashtra', metals: [],
    })
    const pWrapJan = api.party.save({
      party_type: 'CUSTOMER', name: 'Jan Rohan', mobile: '9988776655',
      birth_date: '1995-01-02', state: 'Maharashtra', metals: [],
    })
    const pOutsideWrap = api.party.save({
      party_type: 'CUSTOMER', name: 'Jan Later', mobile: '9988776600',
      birth_date: '1995-01-05', state: 'Maharashtra', metals: [],
    })
    const pNoPhone = api.party.save({
      party_type: 'CUSTOMER', name: 'Silent Customer',
      birth_date: '1990-02-28', state: 'Maharashtra', metals: [],
    })

    // Non-leap 2025-02-28 -> Feb-29 lands on Feb-28
    const feb28NonLeap = followups.list({ window: 'today', asOf: '2025-02-28' })
    check(
      'Feb-29 birthday maps to Feb-28 in non-leap year 2025',
      feb28NonLeap.items.some((x) => x.kind === 'birthday' && x.ref_id === pFeb29 && x.period_key === '2025-02-28')
    )
    check(
      'Feb-29 anniversary maps to Feb-28 in non-leap year 2025',
      feb28NonLeap.items.some((x) => x.kind === 'anniversary' && x.ref_id === pFeb29 && x.period_key === '2025-02-28')
    )
    check(
      'customer without phone is excluded from birthday greetings',
      !feb28NonLeap.items.some((x) => x.ref_id === pNoPhone)
    )

    // Leap year 2024: NOT on Feb-28 today, YES on Feb-29 today, YES in week from Feb-28
    const feb28LeapToday = followups.list({ window: 'today', asOf: '2024-02-28' })
    check(
      'Feb-29 birthday does not trigger on Feb-28 in leap year 2024 (today)',
      !feb28LeapToday.items.some((x) => x.kind === 'birthday' && x.ref_id === pFeb29)
    )
    const feb29LeapToday = followups.list({ window: 'today', asOf: '2024-02-29' })
    check(
      'Feb-29 birthday matches on Feb-29 in leap year 2024',
      feb29LeapToday.items.some((x) => x.kind === 'birthday' && x.ref_id === pFeb29 && x.period_key === '2024-02-29')
    )
    const feb28LeapWeek = followups.list({ window: 'week', asOf: '2024-02-28' })
    check(
      'Feb-29 birthday matches in This Week starting Feb-28 of leap year 2024',
      feb28LeapWeek.items.some((x) => x.kind === 'birthday' && x.ref_id === pFeb29 && x.period_key === '2024-02-29')
    )

    // Year wrap: 2026-12-28 .. 2027-01-03
    const wrapWeek = followups.list({ window: 'week', asOf: '2026-12-28' })
    check(
      'year wrap includes Dec-30 anniversary',
      wrapWeek.items.some((x) => x.kind === 'anniversary' && x.ref_id === pWrapDec && x.period_key === '2026-12-30')
    )
    check(
      'year wrap includes Jan-02 birthday in next calendar year',
      wrapWeek.items.some((x) => x.kind === 'birthday' && x.ref_id === pWrapJan && x.period_key === '2027-01-02')
    )
    check(
      'year wrap excludes Jan-05 birthday outside 7-day window',
      !wrapWeek.items.some((x) => x.ref_id === pOutsideWrap)
    )

    // 3. Payment due + paid exclusion + configurable N days
    const group = api.itemGroup.list().find((x) => x.name === '22K Gold')
    const item = api.item.save({
      name: 'Chain', item_type_id: group.item_type_id, item_group_id: group.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
    })
    api.tagStock.saveBatch({
      itemId: item,
      rows: [
        { gross_wt: 10, purity: 100, entry_date: '2026-07-01' },
        { gross_wt: 5, purity: 100, entry_date: '2026-07-01' },
        { gross_wt: 4, purity: 100, entry_date: '2026-07-01' },
      ],
    })
    const tags = api.tagStock.list({ status: 'IN_STOCK' })

    const pOldDue = api.party.save({ party_type: 'CUSTOMER', name: 'Old Due Customer', mobile: '9822001122', state: 'Maharashtra', metals: [] })
    const pRecentDue = api.party.save({ party_type: 'CUSTOMER', name: 'Recent Due Customer', mobile: '9822001133', state: 'Maharashtra', metals: [] })

    api.sale.save({
      head: { prefix: 'ESM', bill_date: '2026-07-01', party_id: pOldDue, party_name: 'Old Due Customer', state: 'Maharashtra', is_credit: 1, gst_pct: 0, amount_received: 0 },
      items: [{ tag: tags[0].tag, tag_stock_id: tags[0].id, item_id: item, item_name: 'Chain', qty: 1, gross_wt: 10, net_wt: 10, purity: 100, rate_per_gm: 5000, mkg_per_gm: 0, hallmark_charges: 0 }],
    })
    api.sale.save({
      head: { prefix: 'ESM', bill_date: '2026-07-18', party_id: pRecentDue, party_name: 'Recent Due Customer', state: 'Maharashtra', is_credit: 1, gst_pct: 0, amount_received: 0 },
      items: [{ tag: tags[1].tag, tag_stock_id: tags[1].id, item_id: item, item_name: 'Chain', qty: 1, gross_wt: 5, net_wt: 5, purity: 100, rate_per_gm: 5000, mkg_per_gm: 0, hallmark_charges: 0 }],
    })

    // Set N days to 15 via owner IPC settings:set
    const setDueDays = await invoke('settings:set', { key: 'followup_due_days', value: '15' })
    check('owner can save followup_due_days setting', setDueDays.ok === true)

    const listDue = followups.list({ window: 'today', asOf: '2026-07-21' })
    const oldDueRow = listDue.items.find((x) => x.kind === 'payment_due' && x.ref_id === pOldDue)
    check('payment due older than 15 days included with exact amount', !!oldDueRow && Math.abs(oldDueRow.amount - 50000) < 0.01)
    check('recent due (3 days) excluded from payment due', !listDue.items.some((x) => x.kind === 'payment_due' && x.ref_id === pRecentDue))

    // 4. Scheme instalment due + paid/closed exclusion
    const schId = api.gss.saveScheme({
      code: 'G11', name: '11 Month Gold', scheme_type: 'On Amount', period_unit: 'Months',
      total_periods: 12, paying_periods: 11, bonus_periods: 1, monthly_amount: 2500, maturity_bonus: 2500,
    })
    const gssOpen = api.gss.assign({ scheme_id: schId, party_id: pOldDue, start_date: '2026-07-21' }).id
    const gssClosed = api.gss.assign({ scheme_id: schId, party_id: pRecentDue, start_date: '2026-07-21' }).id
    api.gss.closeAccount({ id: gssClosed, closed: 1 })

    const schOpenAcct = api.gss.readAccount({ id: gssOpen })
    const firstInst = schOpenAcct.receipts[0]
    const dueSchBefore = followups.list({ window: 'today', asOf: '2026-07-21' })
    check('pending scheme instalment included', dueSchBefore.items.some((x) => x.kind === 'scheme' && x.ref_id === firstInst.id))
    check('closed scheme account excluded', !dueSchBefore.items.some((x) => x.kind === 'scheme' && x.party_id === pRecentDue))

    api.gss.receive({ receipt_id: firstInst.id, received_date: '2026-07-21', amount: 2500, payment_type: 'Cash' })
    const dueSchAfterPay = followups.list({ window: 'today', asOf: '2026-07-21' })
    check('paid scheme instalment excluded', !dueSchAfterPay.items.some((x) => x.kind === 'scheme' && x.ref_id === firstInst.id))

    // 5. Orders ready / overdue + delivered/cancelled excluded
    const ordReady = api.order.save({
      head: { prefix: 'NO', order_date: '2026-07-10', delivery_date: '2026-07-25', party_id: pOldDue, party_name: 'Old Due Customer', total_amount: 30000, advance_amount: 0, balance_amount: 30000 },
      items: [{ item_id: item, item_name: 'Chain', qty: 1, gross_wt: 5, net_wt: 5, purity: 91.6, rate_per_gm: 6000 }],
    }).id
    api.order.setStatus({ id: ordReady, status: 'RECEIVED' })
    const ordOverdue = api.order.save({
      head: { prefix: 'NO', order_date: '2026-07-01', delivery_date: '2026-07-19', party_id: pRecentDue, party_name: 'Recent Due Customer', total_amount: 12000, advance_amount: 2000, balance_amount: 10000 },
      items: [{ item_id: item, item_name: 'Chain', qty: 1, gross_wt: 2, net_wt: 2, purity: 91.6, rate_per_gm: 6000 }],
    }).id
    const ordDelivered = api.order.save({
      head: { prefix: 'NO', order_date: '2026-07-01', delivery_date: '2026-07-19', party_id: pRecentDue, party_name: 'Recent Due Customer', total_amount: 12000, advance_amount: 0, balance_amount: 12000 },
      items: [{ item_id: item, item_name: 'Chain', qty: 1, gross_wt: 2, net_wt: 2, purity: 91.6, rate_per_gm: 6000 }],
    }).id
    api.order.setStatus({ id: ordDelivered, status: 'DELIVERED' })
    const ordCancelled = api.order.save({
      head: { prefix: 'NO', order_date: '2026-07-01', delivery_date: '2026-07-19', party_id: pRecentDue, party_name: 'Recent Due Customer', total_amount: 12000, advance_amount: 0, balance_amount: 12000 },
      items: [{ item_id: item, item_name: 'Chain', qty: 1, gross_wt: 2, net_wt: 2, purity: 91.6, rate_per_gm: 6000 }],
    }).id
    api.order.setStatus({ id: ordCancelled, status: 'CANCELLED' })

    const ordCheck = followups.list({ window: 'today', asOf: '2026-07-21' })
    check('RECEIVED (ready) order included', ordCheck.items.some((x) => x.kind === 'order' && x.ref_id === ordReady))
    check('overdue BOOKED order included', ordCheck.items.some((x) => x.kind === 'order' && x.ref_id === ordOverdue))
    const overdueItem = ordCheck.items.find(x => x.kind === 'order' && x.ref_id === ordOverdue)
    const overduePreview = await invoke('followups:buildMessage', { item: overdueItem, lang: 'en' })
    check('overdue order reminder does not say the order is ready', overduePreview.ok && /scheduled for/.test(overduePreview.data.text) && !/ready for delivery/.test(overduePreview.data.text))
    check('DELIVERED order excluded', !ordCheck.items.some((x) => x.kind === 'order' && x.ref_id === ordDelivered))
    check('CANCELLED order excluded', !ordCheck.items.some((x) => x.kind === 'order' && x.ref_id === ordCancelled))

    // 6. Repairs ready + non-ready excluded
    const karId = api.party.save({ party_type: 'KARAGIR', name: 'Raju Karigar', state: 'Maharashtra', metals: [] })
    const repReady = api.repairs.create({ customer_id: pOldDue, description: 'Bangle solder', estimate: 850, promised_date: '2026-07-21', actor: 'admin' })
    api.repairs.transition({ id: repReady.id, to: 'ASSESSED', actor: 'admin' })
    api.repairs.transition({ id: repReady.id, to: 'ASSIGNED', karigar_id: karId, actor: 'admin' })
    api.repairs.transition({ id: repReady.id, to: 'IN_PROGRESS', actor: 'admin' })
    api.repairs.transition({ id: repReady.id, to: 'READY', actor: 'admin' })
    const repOpen = api.repairs.create({ customer_id: pRecentDue, description: 'Polish', estimate: 300, promised_date: '2026-07-21', actor: 'admin' })
    const repDelivered = api.repairs.create({ customer_id: pRecentDue, description: 'Ring resize', estimate: 400, promised_date: '2026-07-20', actor: 'admin' })
    api.repairs.transition({ id: repDelivered.id, to: 'ASSESSED', actor: 'admin' })
    api.repairs.transition({ id: repDelivered.id, to: 'ASSIGNED', karigar_id: karId, actor: 'admin' })
    api.repairs.transition({ id: repDelivered.id, to: 'IN_PROGRESS', actor: 'admin' })
    api.repairs.transition({ id: repDelivered.id, to: 'READY', actor: 'admin' })
    api.repairs.transition({ id: repDelivered.id, to: 'DELIVERED', actor: 'admin' })

    const repCheck = followups.list({ window: 'today', asOf: '2026-07-21' })
    check('READY repair included', repCheck.items.some((x) => x.kind === 'repair' && x.ref_id === repReady.id))
    check('non-READY open repair excluded', !repCheck.items.some((x) => x.kind === 'repair' && x.ref_id === repOpen.id))
    check('DELIVERED repair excluded', !repCheck.items.some((x) => x.kind === 'repair' && x.ref_id === repDelivered.id))

    // 7. Approval memos out > N days
    await invoke('settings:set', { key: 'followup_memo_days', value: '7' })
    const mOutOld = api.memos.issue({ direction: 'OUT', tag_id: tags[2].id, counterparty: 'Old Due Customer', actor: 'admin' })
    db.prepare(`UPDATE memo_doc SET created_at='2026-07-10 10:00:00' WHERE id=?`).run(mOutOld.id)
    const mInOld = api.memos.issue({ direction: 'IN', counterparty: 'Supplier Gold', actor: 'admin' })
    db.prepare(`UPDATE memo_doc SET created_at='2026-07-05 10:00:00' WHERE id=?`).run(mInOld.id)

    const memoCheck = followups.list({ window: 'today', asOf: '2026-07-21' })
    const oldMemoRow = memoCheck.items.find((x) => x.kind === 'memo' && x.ref_id === mOutOld.id)
    check('OUT memo > N days included with matched customer phone', !!oldMemoRow && oldMemoRow.phone === '9822001122')
    check('IN memo excluded', !memoCheck.items.some((x) => x.kind === 'memo' && x.ref_id === mInOld.id))

    api.memos.close({ id: mOutOld.id, outcome: 'RETURNED', actor: 'admin' })
    const memoAfterClose = followups.list({ window: 'today', asOf: '2026-07-21' })
    check('RETURNED memo excluded', !memoAfterClose.items.some((x) => x.kind === 'memo' && x.ref_id === mOutOld.id))

    // 8. Done hides only for that period (payment_due & birthday)
    const bdayItem = wrapWeek.items.find((x) => x.kind === 'anniversary' && x.ref_id === pWrapDec)
    const done1 = await invoke('followups:markDone', { kind: bdayItem.kind, ref_id: bdayItem.ref_id, period_key: bdayItem.period_key })
    check('markDone records row with period_key', done1.ok === true)
    const doneDup = await invoke('followups:markDone', { kind: bdayItem.kind, ref_id: bdayItem.ref_id, period_key: bdayItem.period_key })
    check('markDone is idempotent under UNIQUE constraint', doneDup.ok === true)

    const wrapAfterDone = followups.list({ window: 'week', asOf: '2026-12-28' })
    check('Done hides birthday/anniversary in same period', !wrapAfterDone.items.some((x) => x.kind === 'anniversary' && x.ref_id === pWrapDec))
    const nextYearWrap = followups.list({ window: 'week', asOf: '2027-12-28' })
    check('Done birthday/anniversary reappears in next year period', nextYearWrap.items.some((x) => x.kind === 'anniversary' && x.ref_id === pWrapDec && x.period_key === '2027-12-30'))

    // Payment due markDone on 2026-07-21 hides on 2026-07-21, visible again on 2026-07-22
    await invoke('followups:markDone', { kind: 'payment_due', ref_id: pOldDue, period_key: '2026-07-21' })
    check('Done payment_due hidden on 2026-07-21', !followups.list({ window: 'today', asOf: '2026-07-21' }).items.some((x) => x.kind === 'payment_due' && x.ref_id === pOldDue))
    check('Done payment_due reappears on 2026-07-22 when still unpaid', followups.list({ window: 'today', asOf: '2026-07-22' }).items.some((x) => x.kind === 'payment_due' && x.ref_id === pOldDue))

    // Paying off Old Due Customer clears them from payment_due completely
    api.voucher.save({ kind: 'RECEIPT', voucher_date: '2026-07-22', party_id: pOldDue, party_name: 'Old Due Customer', amount: 50000, payment_type: 'Cash' })
    check('paid customer cleared from payment_due', !followups.list({ window: 'today', asOf: '2026-07-22' }).items.some((x) => x.kind === 'payment_due' && x.ref_id === pOldDue))

    // Re-add a due customer (without recent 2026-07-22 payment) for staff redaction & owner amount test
    const pOldDue2 = api.party.save({ party_type: 'CUSTOMER', name: 'Overdue Two', mobile: '9822001122', state: 'Maharashtra', metals: [] })
    api.tagStock.saveBatch({ itemId: item, rows: [{ gross_wt: 8, purity: 100, entry_date: '2026-07-01' }] })
    const tag8 = api.tagStock.list({ status: 'IN_STOCK' }).find((t) => t.gross_wt === 8)
    api.sale.save({
      head: { prefix: 'ESM', bill_date: '2026-07-01', party_id: pOldDue2, party_name: 'Overdue Two', state: 'Maharashtra', is_credit: 1, gst_pct: 0, amount_received: 0 },
      items: [{ tag: tag8.tag, tag_stock_id: tag8.id, item_id: item, item_name: 'Chain', qty: 1, gross_wt: 8, net_wt: 8, purity: 100, rate_per_gm: 5500, mkg_per_gm: 0, hallmark_charges: 0 }],
    })

    // 9. Role-based financial redaction + permissions via IPC
    session.set({ username: 'staff1', role: 'staff' })
    const staffListRes = await invoke('followups:list', { window: 'today', asOf: '2026-07-22', role: 'owner' }) // forged role ignored!
    check('staff can read followups:list', staffListRes.ok === true)
    const staffStr = JSON.stringify(staffListRes.data)
    check('staff followups:list hides numeric amounts even with forged payload role', !staffStr.includes('44000') && !staffStr.includes('44,000') && !staffStr.includes('25000') && !staffStr.includes('850'))
    check('staff followups rows have amount === null', staffListRes.data.items.every((x) => x.amount === null))

    const staffMsgRes = await invoke('followups:buildMessage', {
      item: { ...staffListRes.data.items.find((x) => x.kind === 'payment_due' && x.ref_id === pOldDue2), amount: 44000 },
      role: 'owner',
      lang: 'en',
    })
    check('staff message preview hides amounts', staffMsgRes.ok && !staffMsgRes.data.text.includes('44000') && !staffMsgRes.data.text.includes('44,000'))
    const staffSummary = await invoke('followups:summary', { asOf: '2026-07-22', role: 'owner' })
    check('staff summary contains counts only', staffSummary.ok && Object.keys(staffSummary.data).sort().join() === 'asOf,counts,todayCount' &&
      Object.values(staffSummary.data.counts).every(count => Number.isInteger(count) && count <= staffSummary.data.todayCount))
    check('staff blocked from changing template settings', !(await invoke('settings:set', { key: 'followup_due_days', value: '30' })).ok)
    check('staff blocked from audit:list', !(await invoke('audit:list', {})).ok)
    check('staff blocked from audit:facets and the template settings endpoint', !(await invoke('audit:facets')).ok && !(await invoke('followups:templates')).ok)
    session.set({ username: 'mgr1', role: 'manager' })
    check('manager can read audit facets but only the owner manages templates', (await invoke('audit:facets')).ok && !(await invoke('followups:templates')).ok)

    session.set({ username: 'admin', role: 'owner' })
    check('owner can load template settings', (await invoke('followups:templates')).ok)
    const ownerListRes = await invoke('followups:list', { window: 'today', asOf: '2026-07-22' })
    const ownerDue = ownerListRes.data.items.find((x) => x.kind === 'payment_due' && x.ref_id === pOldDue2)
    check('owner sees amount on payment_due', !!ownerDue && Math.abs(ownerDue.amount - 44000) < 0.01)

    // 10. WhatsApp URL encoding & Hindi/English templates & no amount on birthday
    const bdayForTpl = { kind: 'birthday', ref_id: pFeb29, name: 'Priya & Co', phone: '9876543210', amount: 99999, order_no: '', due_date: '2025-02-28' }
    await invoke('settings:set', { key: 'followup_tpl_birthday_en', value: 'Happy Birthday {name}! {amount} from {shop}' })
    const bdayMsg = await invoke('followups:buildMessage', { item: bdayForTpl, lang: 'en' })
    check('birthday message never includes amount even if template has {amount}', bdayMsg.ok && !bdayMsg.data.text.includes('99999') && !bdayMsg.data.text.includes('99,999'))
    check('WhatsApp URL properly percent-encodes spaces, & and shop name', bdayMsg.data.url.startsWith('https://wa.me/919876543210?text=') && decodeURIComponent(bdayMsg.data.url.split('?text=')[1]) === bdayMsg.data.text && !bdayMsg.data.url.includes('&text='))
    const unsafePhone = await invoke('followups:buildMessage', { item: { ...bdayForTpl, phone: 'https://other.test/9876543210?foo=bar' } })
    check('invalid phone does not produce a WhatsApp target', unsafePhone.ok && unsafePhone.data.url === '')

    const hiDueMsg = await invoke('followups:buildMessage', { item: ownerDue, lang: 'hi' })
    check('Hindi template renders with Devanagari + amount and valid wa.me URL', hiDueMsg.ok && /नमस्ते/.test(hiDueMsg.data.text) && hiDueMsg.data.text.includes('44,000') && hiDueMsg.data.url.startsWith('https://wa.me/919822001122?text='))

    // 11. Audit log additive filters (actor, search/doc)
    db.prepare(`INSERT INTO audit_event (actor, operation, entity, entity_id, reason, before_json, after_json)
      VALUES ('mgr1','save','sale',777,'discount fix','{"total":100}','{"total":90}')`).run()
    const auditByActor = await invoke('audit:list', { actor: 'mgr1' })
    check('audit:list filters by actor', auditByActor.ok && auditByActor.data.rows.some((r) => r.entity_id === 777) && auditByActor.data.rows.every((r) => r.actor === 'mgr1'))
    const auditBySearch = await invoke('audit:list', { search: 'discount fix' })
    check('audit:list filters by search/document', auditBySearch.ok && auditBySearch.data.rows.some((r) => r.entity_id === 777))

    // 12. Backup health state machine (Never / Fresh / Stale / Failed)
    const now = Date.UTC(2026, 6, 22, 12, 0, 0)
    check('backup health Never', followups.computeBackupHealth({ localAt: '', driveAt: '', localError: '', driveError: '' }, now).state === 'Never')
    check('backup health Fresh (<24h)', followups.computeBackupHealth({ localAt: new Date(now - 3600e3).toISOString(), driveAt: '', localError: '', driveError: '' }, now).state === 'Fresh')
    check('backup health Stale (>=24h)', followups.computeBackupHealth({ localAt: new Date(now - 25 * 3600e3).toISOString(), driveAt: '', localError: '', driveError: '' }, now).state === 'Stale')
    check('backup health Failed on error', followups.computeBackupHealth({ localAt: new Date(now - 3600e3).toISOString(), driveAt: '', localError: 'disk full', driveError: '' }, now).state === 'Failed')

    // 13. clearEntries deletes followup_done cleanly
    const live = path.join(tmp, 'data', 'parivar.db')
    const backups = require('../electron/backup.cjs')
    await backups.clearEntries({ dataDir: path.dirname(live), db: database })
    check('clearEntries clears followup_done', db.prepare('SELECT COUNT(*) n FROM followup_done').get().n === 0)
    check('clearEntries leaves FK intact', db.pragma('foreign_key_check').length === 0)
  } catch (e) {
    fail++
    failures.push('UNCAUGHT: ' + (e.stack || e.message))
    console.error(e)
  }

  console.log('\n' + '='.repeat(60))
  console.log(`  ${pass} passed, ${fail} failed`)
  if (failures.length) {
    console.log('  Failures:')
    failures.forEach((f) => console.log('   -', f))
  }
  console.log('='.repeat(60))
  database.close()
  process.exit(fail ? 1 : 0)
})
