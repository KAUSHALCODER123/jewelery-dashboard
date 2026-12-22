// Stream D — Follow-ups (D1) & Backup health state helper (D3).
// Reuses existing customer balances (reports.outstandingList), GSS instalments,
// order_booking, repair_job, memo_doc and party birth_date/anniversary.
const { get } = require('./db.cjs')
const calc = require('./calc.cjs')
const { session, can } = require('./auth.cjs')
const { validPhone } = require('./wa-phone.cjs')

const DEFAULT_DUE_DAYS = 15
const DEFAULT_MEMO_DAYS = 7

const KINDS = ['payment_due', 'birthday', 'anniversary', 'scheme', 'order', 'repair', 'memo']
const TEMPLATE_KINDS = [...KINDS, 'order_due']

const DEFAULT_TEMPLATES = {
  en: {
    payment_due: 'Namaste {name}, this is a gentle reminder from {shop} that a balance of {amount} is pending on your account (since {due_date}). Kindly clear it at your convenience. Thank you.',
    birthday: 'Warm birthday wishes to you, {name}! May this year bring you joy and prosperity. Regards, {shop}.',
    anniversary: 'Happy Anniversary, {name}! Wishing you both a lifetime of happiness together. Warm regards, {shop}.',
    scheme: 'Namaste {name}, your gold saving scheme ({order_no}) instalment of {amount} is due on {due_date}. Regards, {shop}.',
    order: 'Namaste {name}, your jewellery order {order_no} at {shop} is ready for delivery (promised {due_date}). Balance due: {amount}.',
    order_due: 'Namaste {name}, your jewellery order {order_no} at {shop} was scheduled for {due_date}. Please contact us for an update. Thank you.',
    repair: 'Namaste {name}, your repair article ({order_no}) is ready at {shop}. Kindly collect it at your convenience.',
    memo: 'Namaste {name}, approval item ({order_no}) has been with you since {due_date}. Kindly confirm or return it at {shop}. Thank you.',
  },
  hi: {
    payment_due: 'नमस्ते {name}, {shop} की ओर से विनम्र निवेदन है कि आपके खाते में {amount} बकाया है ({due_date} से)। कृपया सुविधा अनुसार भुगतान करें। धन्यवाद।',
    birthday: 'जन्मदिन की हार्दिक शुभकामनाएँ {name} जी! यह वर्ष आपके जीवन में सुख और समृद्धि लेकर आए। सादर, {shop}।',
    anniversary: 'शादी की सालगिरह की हार्दिक शुभकामनाएँ {name} जी! आप दोनों का जीवन खुशियों से भरा रहे। सादर, {shop}।',
    scheme: 'नमस्ते {name}, आपकी गोल्ड सेविंग स्कीम ({order_no}) की {amount} की किस्त {due_date} को देय है। सादर, {shop}।',
    order: 'नमस्ते {name}, {shop} पर आपका आभूषण ऑर्डर {order_no} तैयार है (डिलीवरी तिथि {due_date})। शेष राशि: {amount}।',
    order_due: 'नमस्ते {name}, {shop} में आपके आभूषण ऑर्डर {order_no} की तय तारीख {due_date} थी। जानकारी के लिए कृपया हमसे संपर्क करें। धन्यवाद।',
    repair: 'नमस्ते {name}, आपका रिपेयर आभूषण ({order_no}) {shop} पर तैयार है। कृपया सुविधा अनुसार प्राप्त करें।',
    memo: 'नमस्ते {name}, अप्रूवल आइटम ({order_no}) {due_date} से आपके पास है। कृपया {shop} पर इसकी पुष्टि करें या वापस लौटाएं। धन्यवाद।',
  },
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function fmtDmy(iso) {
  if (!iso) return ''
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  if (!y || !m || !d) return String(iso)
  return `${d}/${MONTHS[Number(m) - 1] ?? m}/${y}`
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0)
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function addDays(iso, days) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function diffDays(aIso, bIso) {
  const [ay, am, ad] = String(aIso).slice(0, 10).split('-').map(Number)
  const [by, bm, bd] = String(bIso).slice(0, 10).split('-').map(Number)
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000)
}

/**
 * Checks if an annual date (YYYY-MM-DD, e.g. birthday or anniversary) occurs
 * within [asOf, asOf + windowDays - 1]. Maps Feb-29 to Feb-28 in non-leap years
 * and handles Dec->Jan year wraps cleanly. Returns matched 'YYYY-MM-DD' or null.
 */
function occurrenceInWindow(rawDate, asOf, windowDays = 1) {
  const s = String(rawDate || '').trim()
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return null
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  const startIso = String(asOf).slice(0, 10)
  const endIso = addDays(startIso, Math.max(0, windowDays - 1))
  const startYear = Number(startIso.slice(0, 4))
  const endYear = Number(endIso.slice(0, 4))

  for (let y = startYear; y <= endYear; y++) {
    const effDay = (month === 2 && day === 29 && !isLeapYear(y)) ? 28 : day
    const occ = `${y}-${pad2(month)}-${pad2(effDay)}`
    if (occ >= startIso && occ <= endIso) return occ
  }
  return null
}

function getSetting(db, key, fallback) {
  const row = db.prepare(`SELECT value FROM settings WHERE key=?`).get(key)
  return row && row.value !== '' && row.value != null ? row.value : fallback
}

function readConfig(db) {
  const dueRaw = Number(getSetting(db, 'followup_due_days', DEFAULT_DUE_DAYS))
  const memoRaw = Number(getSetting(db, 'followup_memo_days', DEFAULT_MEMO_DAYS))
  const dueDays = Number.isFinite(dueRaw) && dueRaw >= 0 ? Math.trunc(dueRaw) : DEFAULT_DUE_DAYS
  const memoDays = Number.isFinite(memoRaw) && memoRaw >= 0 ? Math.trunc(memoRaw) : DEFAULT_MEMO_DAYS
  const templates = { en: {}, hi: {} }
  for (const lang of ['en', 'hi']) {
    for (const kind of TEMPLATE_KINDS) {
      templates[lang][kind] = getSetting(db, `followup_tpl_${kind}_${lang}`, DEFAULT_TEMPLATES[lang][kind])
    }
  }
  const defaultLang = getSetting(db, 'followup_default_lang', 'en') === 'hi' ? 'hi' : 'en'
  return { dueDays, memoDays, defaultLang, templates }
}

function canViewAmounts(explicitRole) {
  const sess = session.get()
  const role = sess?.role || explicitRole || 'owner'
  return can(role, 'view_financials')
}

function phoneOf(whatsapp, mobile) {
  return String(whatsapp || '').trim() || String(mobile || '').trim()
}

function list({ window = 'today', asOf, role } = {}) {
  const db = get()
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(asOf || '')) ? String(asOf).slice(0, 10) : calc.localISODate()
  const win = window === 'week' ? 'week' : 'today'
  const windowDays = win === 'week' ? 7 : 1
  const cutoff = win === 'week' ? addDays(today, 6) : today
  const allowAmounts = canViewAmounts(role)
  const cfg = readConfig(db)

  const doneRows = db.prepare(`SELECT kind, ref_id, period_key FROM followup_done`).all()
  const doneSet = new Set(doneRows.map((r) => `${r.kind}:${r.ref_id}:${r.period_key}`))
  const isDone = (kind, refId, periodKey) => doneSet.has(`${kind}:${refId}:${periodKey}`)

  const items = []

  // 1. Payment due (reusing reports.outstandingList as single balance source)
  const { reports } = require('./api.cjs')
  const { debtors } = reports.outstandingList({ basis: 'money' })
  const dueThreshold = addDays(cutoff, -cfg.dueDays)
  const partyMeta = new Map(db.prepare(`
    SELECT p.id, p.whatsapp, p.mobile,
      COALESCE(
        (SELECT MAX(l.entry_date) FROM ledger_entry l WHERE l.party_id=p.id AND l.entry_date<=?),
        substr(p.created_at, 1, 10)
      ) AS last_date
    FROM party p WHERE p.party_type='CUSTOMER'`).all(cutoff).map((p) => [p.id, p]))
  for (const d of debtors) {
    if (d.party_type !== 'CUSTOMER') continue
    const meta = partyMeta.get(d.id)
    if (!meta || !meta.last_date) continue
    // Strictly older than N days (`last_date < addDays(cutoff, -dueDays)`)
    if (meta.last_date < dueThreshold) {
      const daysOld = diffDays(today, meta.last_date)
      const periodKey = today
      if (isDone('payment_due', d.id, periodKey)) continue
      items.push({
        kind: 'payment_due',
        ref_id: d.id,
        party_id: d.id,
        period_key: periodKey,
        name: d.name,
        phone: phoneOf(meta.whatsapp, meta.mobile),
        reason: `Payment pending (${Math.max(1, daysOld)} days)`,
        amount: allowAmounts ? calc.r2(d.balance) : null,
        order_no: '',
        due_date: meta.last_date,
      })
    }
  }

  // 2 & 3. Birthdays and anniversaries (customers with any phone; never include amounts)
  const customers = db.prepare(`
    SELECT id, name, whatsapp, mobile, birth_date, anniversary
    FROM party WHERE party_type='CUSTOMER'
      AND (COALESCE(birth_date,'')<>'' OR COALESCE(anniversary,'')<>'') ORDER BY name`).all()
  for (const c of customers) {
    const phone = phoneOf(c.whatsapp, c.mobile)
    if (!phone) continue
    const bday = occurrenceInWindow(c.birth_date, today, windowDays)
    if (bday && !isDone('birthday', c.id, bday)) {
      items.push({
        kind: 'birthday',
        ref_id: c.id,
        party_id: c.id,
        period_key: bday,
        name: c.name,
        phone,
        reason: bday === today ? 'Birthday today' : `Birthday on ${fmtDmy(bday)}`,
        amount: null,
        order_no: '',
        due_date: bday,
      })
    }
    const anniv = occurrenceInWindow(c.anniversary, today, windowDays)
    if (anniv && !isDone('anniversary', c.id, anniv)) {
      items.push({
        kind: 'anniversary',
        ref_id: c.id,
        party_id: c.id,
        period_key: anniv,
        name: c.name,
        phone,
        reason: anniv === today ? 'Anniversary today' : `Anniversary on ${fmtDmy(anniv)}`,
        amount: null,
        order_no: '',
        due_date: anniv,
      })
    }
  }

  // 4. Scheme instalment due (active accounts, PENDING receipts up to cutoff)
  const schemes = db.prepare(`
    SELECT r.id, r.gss_id, r.receipt_no, r.due_date, r.amount,
           a.gs_no, a.monthly_amount, a.scheme_type,
           p.id party_id, p.name, p.whatsapp, p.mobile
    FROM gss_receipt r
    JOIN gss_account a ON a.id = r.gss_id
    JOIN party p ON p.id = a.party_id
    WHERE a.closed = 0 AND r.status = 'PENDING' AND r.due_date <> '' AND r.due_date <= ?
    ORDER BY r.due_date, a.gs_no`).all(cutoff)
  for (const s of schemes) {
    const periodKey = s.due_date
    if (isDone('scheme', s.id, periodKey)) continue
    const amt = Number(s.amount) > 0 ? Number(s.amount) : Number(s.monthly_amount || 0)
    items.push({
      kind: 'scheme',
      ref_id: s.id,
      party_id: s.party_id,
      period_key: periodKey,
      name: s.name,
      phone: phoneOf(s.whatsapp, s.mobile),
      reason: s.due_date < today ? `Scheme ${s.gs_no} overdue (${fmtDmy(s.due_date)})` : `Scheme ${s.gs_no} due ${fmtDmy(s.due_date)}`,
      amount: allowAmounts ? calc.r2(amt) : null,
      order_no: s.gs_no,
      due_date: s.due_date,
    })
  }

  // 5. Orders ready (RECEIVED) or overdue/due in window
  const orders = db.prepare(`
    SELECT o.id, o.order_no, o.delivery_date, o.status, o.balance_amount,
           o.party_id, COALESCE(NULLIF(p.name,''), o.party_name) name, p.whatsapp, p.mobile
    FROM order_booking o
    LEFT JOIN party p ON p.id = o.party_id
    WHERE o.status NOT IN ('DELIVERED','CANCELLED')
      AND (o.status = 'RECEIVED' OR (o.delivery_date <> '' AND o.delivery_date <= ?))
    ORDER BY CASE WHEN o.status='RECEIVED' THEN 0 ELSE 1 END, o.delivery_date, o.id`).all(cutoff)
  for (const o of orders) {
    const periodKey = today
    if (isDone('order', o.id, periodKey)) continue
    const reason = o.status === 'RECEIVED'
      ? `Order ${o.order_no} ready for delivery`
      : o.delivery_date < today
        ? `Order ${o.order_no} overdue (${fmtDmy(o.delivery_date)})`
        : `Order ${o.order_no} due ${fmtDmy(o.delivery_date)}`
    items.push({
      kind: 'order',
      ref_id: o.id,
      party_id: o.party_id || null,
      period_key: periodKey,
      name: o.name || 'Customer',
      phone: phoneOf(o.whatsapp, o.mobile),
      reason,
      amount: allowAmounts ? calc.r2(o.balance_amount) : null,
      order_no: o.order_no,
      due_date: o.delivery_date || today,
    })
  }

  // 6. Repairs ready for customer collection
  const repairs = db.prepare(`
    SELECT r.id, r.description, r.estimate, r.promised_date,
           r.customer_id, COALESCE(NULLIF(p.name,''), r.customer_name) name, p.whatsapp, p.mobile
    FROM repair_job r
    LEFT JOIN party p ON p.id = r.customer_id
    WHERE r.status = 'READY'
    ORDER BY r.promised_date, r.id`).all()
  for (const r of repairs) {
    const periodKey = today
    if (isDone('repair', r.id, periodKey)) continue
    items.push({
      kind: 'repair',
      ref_id: r.id,
      party_id: r.customer_id || null,
      period_key: periodKey,
      name: r.name || 'Customer',
      phone: phoneOf(r.whatsapp, r.mobile),
      reason: r.description ? `Repair #${r.id} ready (${r.description})` : `Repair #${r.id} ready`,
      amount: allowAmounts ? calc.r2(r.estimate) : null,
      order_no: `REP-${r.id}`,
      due_date: r.promised_date || today,
    })
  }

  // 7. Approval memos out > N days (or past due_date)
  const memoThreshold = addDays(cutoff, -cfg.memoDays)
  const memos = db.prepare(`
    SELECT m.id, m.counterparty, m.due_date, substr(m.created_at,1,10) out_date,
           ts.tag, i.name item_name, p.id party_id, p.whatsapp, p.mobile
    FROM memo_doc m
    LEFT JOIN tag_stock ts ON ts.id = m.tag_id
    LEFT JOIN item i ON i.id = ts.item_id
    LEFT JOIN party p ON p.id = (
      SELECT p2.id FROM party p2
      WHERE LOWER(TRIM(p2.name)) = LOWER(TRIM(m.counterparty))
      ORDER BY CASE WHEN p2.party_type='CUSTOMER' THEN 0 ELSE 1 END, p2.id LIMIT 1
    )
    WHERE m.direction = 'OUT' AND m.status = 'ISSUED'
      AND (substr(m.created_at,1,10) < ? OR (m.due_date IS NOT NULL AND m.due_date <> '' AND m.due_date <= ?))
    ORDER BY m.created_at, m.id`).all(memoThreshold, cutoff)
  for (const m of memos) {
    const periodKey = today
    if (isDone('memo', m.id, periodKey)) continue
    const daysOut = Math.max(1, diffDays(today, m.out_date || today))
    const label = [m.tag, m.item_name].filter(Boolean).join(' · ')
    items.push({
      kind: 'memo',
      ref_id: m.id,
      party_id: m.party_id || null,
      period_key: periodKey,
      name: m.counterparty,
      phone: phoneOf(m.whatsapp, m.mobile),
      reason: `Approval memo out ${daysOut} days${label ? ` (${label})` : ''}`,
      amount: null,
      order_no: m.tag || `MEMO-${m.id}`,
      due_date: m.due_date || m.out_date || today,
    })
  }

  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]))
  for (const it of items) counts[it.kind] = (counts[it.kind] || 0) + 1

  return {
    asOf: today,
    window: win,
    dueDays: cfg.dueDays,
    memoDays: cfg.memoDays,
    defaultLang: cfg.defaultLang,
    canViewFinancials: allowAmounts,
    items,
    counts,
  }
}

function summary({ asOf, role } = {}) {
  const res = list({ window: 'today', asOf, role })
  return {
    asOf: res.asOf,
    todayCount: res.items.length,
    counts: res.counts,
  }
}

function markDone({ kind, ref_id, period_key, actor } = {}) {
  const db = get()
  if (!KINDS.includes(kind)) throw new Error('Invalid follow-up type')
  const id = Number(ref_id)
  if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid follow-up reference')
  const period = String(period_key || '').trim()
  if (!period) throw new Error('Follow-up period is required')
  const who = session.get()?.username || String(actor || '')
  db.prepare(`
    INSERT INTO followup_done (kind, ref_id, period_key, actor, done_at)
    VALUES (?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(kind, ref_id, period_key) DO NOTHING
  `).run(kind, id, period, who)
  return { ok: true }
}

function templates() {
  const db = get()
  return readConfig(db)
}

function formatInrText(amount) {
  return `Rs. ${Number(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function buildMessage({ item, lang = 'en', customText, role } = {}) {
  if (!item || !KINDS.includes(item.kind)) throw new Error('Follow-up item is required')
  const db = get()
  const cfg = readConfig(db)
  const useLang = lang === 'hi' ? 'hi' : 'en'
  const shop = db.prepare(`SELECT name FROM company WHERE id=1`).get()?.name || 'Parivar Jewellers'
  const allowAmounts = canViewAmounts(role) && item.kind !== 'birthday' && item.kind !== 'anniversary'
  const kind = item.kind === 'order' && db.prepare('SELECT status FROM order_booking WHERE id=?')
    .get(Number(item.ref_id))?.status !== 'RECEIVED' ? 'order_due' : item.kind

  let text = typeof customText === 'string' && customText.trim()
    ? customText
    : (cfg.templates[useLang]?.[kind] || DEFAULT_TEMPLATES[useLang][kind])

  const amtNum = Number(item.amount)
  let amountToken = ''
  if (allowAmounts && Number.isFinite(amtNum) && amtNum > 0) {
    amountToken = formatInrText(amtNum)
  } else if (item.kind !== 'birthday' && item.kind !== 'anniversary' && !allowAmounts) {
    amountToken = useLang === 'hi' ? 'बकाया राशि' : 'pending dues'
  }

  const dueStr = item.due_date ? fmtDmy(item.due_date) : ''
  const orderStr = String(item.order_no || '')
  const nameStr = String(item.name || 'Customer')

  const tokens = { name: nameStr, shop, amount: amountToken, order_no: orderStr, due_date: dueStr }
  text = text
    .replace(/\{(name|shop|amount|order_no|due_date)\}/g, (_match, token) => tokens[token])
    .replace(/ {2,}/g, ' ')
    .replace(/ !/g, '!')
    .trim()

  const rawPhone = String(item.phone || '').trim()
  const compactPhone = rawPhone.replace(/[ ()-]/g, '')
  const phone = validPhone(rawPhone) || (/^91[6-9]\d{9}$/.test(compactPhone) && validPhone(`+${rawPhone}`))
  const e164 = phone ? phone.slice(1) : ''
  const url = e164 ? `https://wa.me/${e164}?text=${encodeURIComponent(text)}` : ''
  return { text, url, phone: e164 || '' }
}

/**
 * Computes backup health from existing backup-scheduler / gdrive metadata.
 * State: 'Failed' | 'Never' | 'Fresh' (< 24h) | 'Stale' (>= 24h).
 */
function computeBackupHealth(status = {}, nowMs = Date.now()) {
  const localAt = status.localAt || ''
  const driveAt = status.driveAt || ''
  const localError = status.localError || ''
  const driveError = status.driveError || ''

  const localMs = localAt ? Date.parse(localAt) : NaN
  const driveMs = driveAt ? Date.parse(driveAt) : NaN
  const latestMs = Math.max(Number.isFinite(localMs) ? localMs : -Infinity, Number.isFinite(driveMs) ? driveMs : -Infinity)
  const hasAny = Number.isFinite(latestMs) && latestMs > -Infinity
  const ageHours = hasAny ? Math.max(0, (nowMs - latestMs) / 3600000) : null

  let state = 'Never'
  if (localError || driveError) state = 'Failed'
  else if (!hasAny) state = 'Never'
  else if ((nowMs - latestMs) < 24 * 3600 * 1000) state = 'Fresh'
  else state = 'Stale'

  return {
    state,
    localAt,
    driveAt,
    localPath: status.localPath || '',
    localError,
    driveError,
    ageHours: ageHours == null ? null : Math.round(ageHours * 10) / 10,
  }
}

module.exports = {
  followups: { list, summary, markDone, templates, buildMessage },
  list,
  summary,
  markDone,
  templates,
  buildMessage,
  computeBackupHealth,
  occurrenceInWindow,
  addDays,
  isLeapYear,
  KINDS,
  DEFAULT_TEMPLATES,
  DEFAULT_DUE_DAYS,
  DEFAULT_MEMO_DAYS,
}
