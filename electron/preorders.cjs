// Pre-orders: a customer books a piece now, pays an advance, and comes back
// after an agreed number of days to take it and be billed.
//
// A pre-order IS an order_booking row (kind = 'PREORDER'), so the advance is
// posted, shown in the cash book and day book, and carried onto the final bill
// by exactly the same code as any order — nothing here touches money directly.
// What this module adds: the customer's mobile is mandatory, the period in days
// sets the pick-up date, the gold rate on the booking day is kept so follow-ups
// can say how the rate has moved, and every WhatsApp follow-up is logged.
const { get } = require('./db.cjs')
const calc = require('./calc.cjs')
const { validPhone } = require('./wa-phone.cjs')
const { ratesFor } = require('./metal-rate.cjs')
const { addDays } = require('./followups.cjs')

const STAGES = ['reminder', 'ready', 'due', 'rate']

const TEMPLATES = {
  en: {
    reminder: 'Namaste {name}, thank you for pre-booking with {shop}. It has been {days} since you booked {items} (pre-order {order_no}) with an advance of {advance}. Your pick-up date is {due_date}. We look forward to seeing you!',
    ready: 'Good news {name}! Your pre-booked jewellery ({items}, pre-order {order_no}) is ready at {shop}. Advance paid: {advance}. Please visit us to complete your purchase.',
    due: 'Namaste {name}, your pre-order {order_no} at {shop} was due for pick-up on {due_date}. Your jewellery is waiting for you. Please visit us to collect it and complete your billing.',
    rate: 'Namaste {name}, gold rate update from {shop}: today\'s rate is {today_rate}/g, {rate_move} since your booking day ({booking_rate}/g). Your pre-order {order_no} is waiting for you. Visit us soon!',
  },
  hi: {
    reminder: 'नमस्ते {name}, {shop} पर प्री-बुकिंग के लिए धन्यवाद। आपने {days} पहले {items} (प्री-ऑर्डर {order_no}) {advance} एडवांस देकर बुक किया था। आपकी लेने की तारीख {due_date} है। हमें आपका इंतज़ार रहेगा!',
    ready: 'खुशखबरी {name} जी! आपका प्री-बुक किया आभूषण ({items}, प्री-ऑर्डर {order_no}) {shop} पर तैयार है। जमा एडवांस: {advance}। कृपया आकर अपनी खरीदारी पूरी करें।',
    due: 'नमस्ते {name}, {shop} पर आपके प्री-ऑर्डर {order_no} की लेने की तारीख {due_date} थी। आपका आभूषण आपका इंतज़ार कर रहा है। कृपया आकर बिलिंग पूरी करें।',
    rate: 'नमस्ते {name}, {shop} की ओर से सोने के भाव की जानकारी: आज का भाव {today_rate}/ग्राम है, जो आपकी बुकिंग के दिन ({booking_rate}/ग्राम) से {rate_move}। आपका प्री-ऑर्डर {order_no} आपका इंतज़ार कर रहा है।',
  },
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const fmtDmy = (iso) => {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-')
  return y && m && d ? `${d}/${MONTHS[Number(m) - 1] ?? m}/${y}` : ''
}
const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const daysBetween = (a, b) => {
  const [ay, am, ad] = String(a).slice(0, 10).split('-').map(Number)
  const [by, bm, bd] = String(b).slice(0, 10).split('-').map(Number)
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000)
}
const isoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s))

/** The group whose rate a pre-order is quoted at: the one chosen, else 22K Gold. */
function rateGroupId(db, id) {
  if (id && db.prepare('SELECT 1 FROM item_group WHERE id=?').get(id)) return Number(id)
  return db.prepare(`SELECT id FROM item_group WHERE name='22K Gold'`).get()?.id ?? null
}

/** The latest rate on or before `date` for a group, or 0 if none was ever entered. */
function rateOn(db, groupId, date) {
  if (!groupId) return 0
  const r = ratesFor(db, date).rates.find((x) => x.item_group_id === groupId)
  return Number(r?.latest_rate) || 0
}

/** Find the customer by mobile, or create them; keep their address current. */
function upsertCustomer(db, api, c) {
  const name = String(c?.name || '').trim()
  const mobile = String(c?.mobile || '').trim()
  const address = String(c?.address || '').trim()
  if (!name) throw new Error('Enter the customer name')
  const phone = validPhone(mobile)
  if (!phone) throw new Error('Enter a valid 10-digit mobile number for the customer')
  const ten = phone.slice(-10)

  let id = c?.id ? Number(c.id) : null
  if (!id) {
    // Numbers are stored as typed ("98765 43210", "+91-98765…"), so compare digits only.
    const digits = (col) => `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col},''),' ',''),'-',''),'(',''),')',''),'+','')`
    const found = db.prepare(`SELECT id FROM party WHERE party_type='CUSTOMER'
      AND (${digits('mobile')} LIKE '%'||@ten OR ${digits('whatsapp')} LIKE '%'||@ten) ORDER BY id LIMIT 1`).get({ ten })
    if (found) id = found.id
  }
  if (id) {
    const cur = db.prepare(`SELECT whatsapp, mobile FROM party WHERE id=?`).get(id)
    if (!cur) throw new Error('Customer not found')
    db.prepare(`UPDATE party SET mobile=?, address=CASE WHEN ?<>'' THEN ? ELSE address END WHERE id=?`)
      .run(mobile, address, address, id)
    // Same rule as party.save: permission to send offers belongs to a number, so
    // it is dropped when the number offers would go to changes.
    const offersTo = validPhone(cur.whatsapp)
    if ((offersTo || validPhone(cur.mobile)) !== (offersTo || phone)) {
      db.prepare(`UPDATE party SET whatsapp_offers=0 WHERE id=?`).run(id)
    }
    return { id, name: db.prepare('SELECT name FROM party WHERE id=?').get(id).name }
  }
  id = api.party.save({ party_type: 'CUSTOMER', name, mobile, address, state: 'Maharashtra', metals: [] })
  return { id, name }
}

function decorate(db, row, today) {
  const sent = db.prepare(`SELECT COUNT(*) n, MAX(sent_at) last,
      (SELECT stage FROM preorder_followup WHERE order_id=? ORDER BY id DESC LIMIT 1) last_stage
    FROM preorder_followup WHERE order_id=?`).get(row.id, row.id)
  const open = !['DELIVERED', 'CANCELLED'].includes(row.status)
  const daysLeft = row.delivery_date ? daysBetween(row.delivery_date, today) : null
  let suggested = 'reminder'
  if (row.status === 'RECEIVED') suggested = 'ready'
  else if (daysLeft != null && daysLeft <= 0) suggested = 'due'
  return {
    ...row,
    days_since: Math.max(0, daysBetween(today, row.order_date)),
    days_left: daysLeft,
    overdue: open && daysLeft != null && daysLeft < 0,
    followup_count: sent.n,
    last_followup_at: sent.last || '',
    last_followup_stage: sent.last_stage || '',
    suggested_stage: suggested,
  }
}

function createPreorders(api) {
  const preorders = {
    list: ({ status = 'OPEN', search } = {}) => {
      const db = get()
      const today = calc.localISODate()
      const where = [`o.kind='PREORDER'`]
      const args = { search: String(search || '').trim() }
      if (status === 'OPEN') where.push(`o.status IN ('BOOKED','ISSUED','RECEIVED')`)
      else if (status === 'DUE') where.push(`o.status IN ('BOOKED','ISSUED','RECEIVED') AND o.delivery_date<>'' AND o.delivery_date<=@today`)
      else if (status && status !== 'ALL') { where.push(`o.status=@status`); args.status = status }
      if (args.search) where.push(`(o.order_no LIKE '%'||@search||'%' OR o.party_name LIKE '%'||@search||'%' OR p.mobile LIKE '%'||@search||'%')`)
      args.today = today
      const rows = db.prepare(`SELECT o.*, p.mobile, p.whatsapp, p.address,
          (SELECT GROUP_CONCAT(item_name, ', ') FROM order_item WHERE order_id=o.id) items
        FROM order_booking o LEFT JOIN party p ON p.id=o.party_id
        WHERE ${where.join(' AND ')}
        ORDER BY CASE WHEN o.status IN ('DELIVERED','CANCELLED') THEN 1 ELSE 0 END, o.delivery_date, o.id DESC
        LIMIT 500`).all(args)
      return rows.map((r) => decorate(db, r, today))
    },

    read: ({ id }) => {
      const db = get()
      const o = api.order.read({ id })
      if (!o || o.kind !== 'PREORDER') return null
      const p = o.party_id ? db.prepare('SELECT name, mobile, whatsapp, address FROM party WHERE id=?').get(o.party_id) : null
      const today = calc.localISODate()
      const groupId = rateGroupId(db, o.rate_group_id)
      return {
        ...decorate(db, o, today),
        customer: { id: o.party_id, name: p?.name || o.party_name, mobile: p?.mobile || '', address: p?.address || '' },
        today_rate: rateOn(db, groupId, today),
        rate_group: groupId ? db.prepare('SELECT name FROM item_group WHERE id=?').get(groupId)?.name : '',
        followups: db.prepare(`SELECT * FROM preorder_followup WHERE order_id=? ORDER BY id DESC`).all(id),
      }
    },

    save: (p = {}) => {
      const db = get()
      return db.transaction(() => {
        const orderDate = p.order_date || calc.localISODate()
        if (!isoDate(orderDate)) throw new Error('Enter a valid booking date')
        const period = Math.trunc(Number(p.period_days))
        if (!Number.isFinite(period) || period < 1 || period > 365) throw new Error('Enter the pre-order period in days (1 to 365)')
        const advance = Number(p.advance_amount || 0)
        if (!Number.isFinite(advance) || advance < 0) throw new Error('Advance cannot be negative')
        const items = (p.items || []).filter((l) => String(l.item_name || '').trim())
        if (!items.length) throw new Error('Add at least one item the customer is pre-booking')

        if (p.id) {
          const cur = db.prepare('SELECT kind FROM order_booking WHERE id=?').get(p.id)
          if (!cur || cur.kind !== 'PREORDER') throw new Error('Pre-order not found')
        }
        const cust = upsertCustomer(db, api, p.customer)
        const groupId = rateGroupId(db, p.rate_group_id)
        const bookingRate = Number(p.booking_rate) > 0 ? Number(p.booking_rate) : rateOn(db, groupId, orderDate)

        const existing = p.id ? db.prepare('SELECT * FROM order_booking WHERE id=?').get(p.id) : {}
        const res = api.order.save({
          head: {
            ...existing,
            id: p.id || null, prefix: 'PO',
            order_date: orderDate, delivery_date: addDays(orderDate, period),
            party_id: cust.id, party_name: cust.name,
            remark: String(p.remark || ''),
            status: existing.status || 'BOOKED',
            discount: 0, advance_amount: advance,
          },
          items: items.map((l) => ({
            item_name: String(l.item_name).trim(), qty: l.qty || 1,
            gross_wt: l.gross_wt || 0, net_wt: l.net_wt || l.gross_wt || 0,
            purity: l.purity || 0, rate_per_gm: l.rate_per_gm || bookingRate || 0,
            mkg_per_gm: l.mkg_per_gm || 0,
          })),
          urds: [],
        })
        db.prepare(`UPDATE order_booking SET kind='PREORDER', period_days=?, booking_rate=?, rate_group_id=? WHERE id=?`)
          .run(period, bookingRate, groupId, res.id)
        return { id: res.id, order_no: res.order_no }
      })()
    },

    setStatus: ({ id, status }) => {
      if (!['BOOKED', 'RECEIVED', 'CANCELLED'].includes(status)) throw new Error('Unknown pre-order state')
      const o = get().prepare('SELECT kind FROM order_booking WHERE id=?').get(id)
      if (!o || o.kind !== 'PREORDER') throw new Error('Pre-order not found')
      return api.order.setStatus({ id, status })
    },

    /** The customer is here: bill the piece, with the advance already counted as paid. */
    toInvoice: ({ id, bill_date }) => {
      const o = get().prepare('SELECT kind FROM order_booking WHERE id=?').get(id)
      if (!o || o.kind !== 'PREORDER') throw new Error('Pre-order not found')
      return api.order.toInvoice({ id, bill_date })
    },

    /** Build the WhatsApp follow-up for one stage of the sequence. Sends nothing. */
    message: ({ id, stage, lang = 'en' }) => {
      const db = get()
      const o = preorders.read({ id })
      if (!o) throw new Error('Pre-order not found')
      const st = STAGES.includes(stage) ? stage : o.suggested_stage
      const useLang = lang === 'hi' ? 'hi' : 'en'
      const shop = db.prepare('SELECT name FROM company WHERE id=1').get()?.name || 'our shop'
      const diff = calc.r2(o.today_rate - o.booking_rate)
      const move = !o.today_rate || !o.booking_rate || Math.abs(diff) < 0.01
        ? (useLang === 'hi' ? 'लगभग वैसा ही है' : 'about the same')
        : diff > 0
          ? (useLang === 'hi' ? `${rs(diff)} बढ़ गया है` : `up by ${rs(diff)}`)
          : (useLang === 'hi' ? `${rs(-diff)} कम हो गया है` : `down by ${rs(-diff)}`)
      const days = o.days_since
      const tokens = {
        name: o.customer.name || 'Customer', shop, order_no: o.order_no,
        items: (o.items || []).map((l) => l.item_name).join(', ') || (useLang === 'hi' ? 'आभूषण' : 'your jewellery'),
        advance: rs(o.advance_amount), due_date: fmtDmy(o.delivery_date),
        days: useLang === 'hi' ? `${days} दिन` : `${days} day${days === 1 ? '' : 's'}`,
        today_rate: rs(o.today_rate), booking_rate: rs(o.booking_rate), rate_move: move,
      }
      const text = TEMPLATES[useLang][st].replace(/\{(\w+)\}/g, (m, k) => (k in tokens ? tokens[k] : m))
      const phone = validPhone(o.customer.mobile)
      return { stage: st, text, phone: phone ? phone.slice(1) : '' }
    },

    /** Record that a follow-up went out, so the sequence and its history are on file. */
    logFollowup: ({ id, stage, message, actor }) => {
      const db = get()
      const o = db.prepare('SELECT kind FROM order_booking WHERE id=?').get(id)
      if (!o || o.kind !== 'PREORDER') throw new Error('Pre-order not found')
      if (!STAGES.includes(stage)) throw new Error('Unknown follow-up stage')
      if (!String(message || '').trim()) throw new Error('The message is empty')
      db.prepare(`INSERT INTO preorder_followup (order_id, stage, message, actor) VALUES (?,?,?,?)`)
        .run(id, stage, String(message), String(actor || ''))
      return { ok: true }
    },
  }
  return preorders
}

module.exports = { createPreorders, STAGES, TEMPLATES }
