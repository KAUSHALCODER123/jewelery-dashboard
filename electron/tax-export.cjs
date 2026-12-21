'use strict'

const calc = require('./calc.cjs')
const { num, r2, r3, gstSplit, isIntraState, gstStateCode, GST_STATES } = calc

// Amounts use Tally's accounting-voucher convention: debit negative, credit positive.
const escapeXml = (value) => String(value ?? '').replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const tag = (name, value) => `<${name}>${escapeXml(value)}</${name}>`
const cents = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error('Invalid voucher amount')
  return Math.sign(n) * Math.round(Math.abs(n) * 100)
}
const money = (n) => (n / 100).toFixed(2)
const date = (value) => {
  const s = String(value || '')
  const parsed = new Date(`${s}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== s) throw new Error('Invalid voucher date')
  return s.replaceAll('-', '')
}
const envelope = (id, company, contents) => `<ENVELOPE><HEADER>${tag('VERSION', 1)}${tag('TALLYREQUEST', 'Import')}${tag('TYPE', 'Data')}${tag('ID', id)}</HEADER><BODY><DESC><STATICVARIABLES>${tag('SVCURRENTCOMPANY', company)}</STATICVARIABLES></DESC><DATA>${contents}</DATA></BODY></ENVELOPE>`

/** Serialize already mapped accounting vouchers. This does not read or modify the database. */
function buildTallyXml({ company, vouchers, openings = [], roundOffLedger = 'Round Off' }) {
  if (!company || !Array.isArray(vouchers)) throw new Error('Company and vouchers are required')
  const masters = new Map()
  const ids = new Set()
  const register = (e) => {
    if (!e.ledger || !e.parent) throw new Error('Every entry needs a ledger and parent group')
    const existing = masters.get(e.ledger)
    if (existing && existing.parent !== e.parent) throw new Error(`Conflicting ledger groups: ${e.ledger}`)
    if (existing && ((e.gstin && existing.gstin && e.gstin !== existing.gstin) || (e.state && existing.state && e.state !== existing.state))) throw new Error(`Conflicting ledger details: ${e.ledger}`)
    masters.set(e.ledger, { parent: e.parent, gstin: e.gstin || existing?.gstin,
      state: e.state || existing?.state, dutyHead: e.dutyHead || existing?.dutyHead,
      opening: e.opening ?? existing?.opening })
  }
  for (const o of openings) register({ ...o, opening: cents(o.amount) })
  const messages = vouchers.map((v) => {
    if (!/^[a-z0-9_-]+$/i.test(String(v.docType || '')) || !/^[a-z0-9_-]+$/i.test(String(v.id ?? ''))) throw new Error('Invalid document identity')
    const remoteId = `parivar-${v.docType}-${v.id}`
    if (ids.has(remoteId)) throw new Error(`Duplicate document identity: ${remoteId}`)
    ids.add(remoteId)
    if (!v.type || !v.number || !v.party || !Array.isArray(v.entries) || !v.entries.length) throw new Error('Incomplete voucher')
    const entries = v.entries.map((e) => ({ ...e, cents: cents(e.amount) }))
    const difference = entries.reduce((sum, e) => sum + e.cents, 0)
    // Only rounding discrepancies may be posted to Round Off; never hide a missing leg.
    if (Math.abs(difference) > 1) throw new Error(`Voucher ${v.number} does not balance`)
    if (difference) entries.push({ ledger: roundOffLedger, parent: 'Indirect Expenses', cents: -difference })
    const xmlEntries = entries.map((e) => {
      register(e)
      return `<ALLLEDGERENTRIES.LIST>${tag('LEDGERNAME', e.ledger)}${tag('ISDEEMEDPOSITIVE', e.cents < 0 ? 'Yes' : 'No')}${e.ledger === v.party ? tag('ISPARTYLEDGER', 'Yes') : ''}${tag('AMOUNT', money(e.cents))}</ALLLEDGERENTRIES.LIST>`
    }).join('')
    const xml = `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${escapeXml(v.type)}" ACTION="Create" OBJVIEW="Accounting Voucher View" REMOTEID="${escapeXml(remoteId)}">${tag('DATE', date(v.date))}${tag('VOUCHERTYPENAME', v.type)}${tag('VOUCHERNUMBER', v.number)}${tag('PARTYLEDGERNAME', v.party)}${tag('PERSISTEDVIEW', 'Accounting Voucher View')}${xmlEntries}</VOUCHER></TALLYMESSAGE>`
    return { type: v.type, number: v.number, date: v.date, xml }
  })
  const masterXml = [...masters].map(([name, info]) => {
    const gst = info.gstin ? tag('GSTREGISTRATIONTYPE', 'Regular') + tag('PARTYGSTIN', info.gstin) : ''
    const state = info.state ? tag('STATENAME', info.state) : ''
    const duty = info.dutyHead ? tag('TAXTYPE', 'GST') + tag('GSTDUTYHEAD', info.dutyHead) : ''
    const opening = info.opening == null ? '' : tag('OPENINGBALANCE', money(info.opening))
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${escapeXml(name)}" ACTION="Create">${tag('NAME', name)}${tag('PARENT', info.parent)}${gst}${state}${duty}${opening}</LEDGER></TALLYMESSAGE>`
  }).join('')
  return { company, masterXml, messages, masters: envelope('All Masters', company, masterXml),
    vouchers: envelope('Vouchers', company, messages.map(m => m.xml).join('')) }
}

const LEDGERS = {
  salesGold: ['Sales Gold 3%', 'Sales Accounts'],
  salesSilver: ['Sales Silver 3%', 'Sales Accounts'],
  salesPlatinum: ['Sales Platinum 3%', 'Sales Accounts'],
  making: ['Making Charges', 'Sales Accounts'],
  outputCgst: ['Output CGST', 'Duties & Taxes'],
  outputSgst: ['Output SGST', 'Duties & Taxes'],
  outputIgst: ['Output IGST', 'Duties & Taxes'],
  purchaseGold: ['Purchase Gold', 'Purchase Accounts'],
  purchaseSilver: ['Purchase Silver', 'Purchase Accounts'],
  purchasePlatinum: ['Purchase Platinum', 'Purchase Accounts'],
  inputCgst: ['Input CGST', 'Duties & Taxes'],
  inputSgst: ['Input SGST', 'Duties & Taxes'],
  inputIgst: ['Input IGST', 'Duties & Taxes'],
  cash: ['Cash', 'Cash-in-Hand'],
  bank: ['Bank', 'Bank Accounts'],
  cashSales: ['Cash Sales', 'Sundry Debtors'],
  counterSupplier: ['Counter Supplier', 'Sundry Creditors'],
  urd: ['Old Gold Purchase (URD)', 'Purchase Accounts'],
  roundOff: ['Round Off', 'Indirect Expenses'],
  discount: ['Discount', 'Indirect Expenses'],
  tcs: ['TCS', 'Duties & Taxes'],
  tcsReceivable: ['TCS Receivable', 'Current Assets'],
  other: ['Other Charges', 'Indirect Incomes'],
  refining: ['Refining Charges', 'Indirect Expenses'],
  labour: ['Karagir Labour', 'Indirect Expenses'],
  tds: ['TDS Payable', 'Duties & Taxes'],
  orderGold: ['Old Gold on Open Orders', 'Current Liabilities'],
}
const ACCOUNT_GROUPS = {
  Asset: 'Current Assets', Liability: 'Current Liabilities', Expense: 'Indirect Expenses',
  Income: 'Indirect Incomes', Cash: 'Cash-in-Hand', Bank: 'Bank Accounts',
}
const accountLedger = ({ name, acc_type, acc_group }) => ({
  ledger: name,
  parent: acc_group === 'Direct Expense' ? 'Direct Expenses'
    : acc_group === 'Direct Income' ? 'Direct Incomes' : ACCOUNT_GROUPS[acc_type] || 'Current Assets',
})
const text = value => String(value ?? '').trim()
const key = value => text(value).toLowerCase()
const signed = entries => entries.reduce((sum, e) => sum + cents(e.amount), 0)
const add = (entries, ledger, amount) => {
  if (cents(amount)) entries.push({ ...ledger, amount: cents(amount) / 100 })
}
const grouped = (rows, by) => {
  const groups = new Map()
  for (const row of rows) {
    const k = by(row)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(row)
  }
  return groups
}
function tallyConfig(db, override) {
  let saved
  try {
    saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='tally_ledger_map'").get()?.value || '{}')
  } catch {
    saved = {}
  }
  const fields = Object.entries(LEDGERS).map(([id, [label]]) => ({ id, label }))
  const ledgerMap = Object.fromEntries(fields.map(({ id, label }) => {
    const value = override && Object.hasOwn(override, id) ? override[id] : saved?.[id]
    return [id, text(value) || label]
  }))
  return { fields, ledgerMap }
}
/** Where Tally is running, and what the shop is called inside it. */
function tallyConnection(db, override) {
  let saved
  try {
    saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='tally_connection'").get()?.value || '{}')
  } catch {
    saved = {}
  }
  const chosen = { ...saved, ...override }
  const host = text(chosen.host) || '127.0.0.1'
  const port = Number(text(chosen.port) || 9000)
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw new Error('Enter the Tally computer as a name or address, like 192.168.1.5.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a Tally port between 1 and 65535. It is usually 9000.')
  return { host, port, company: text(chosen.company) || text(db.prepare('SELECT name FROM company WHERE id=1').get()?.name) }
}
function validateTallyMap(ledgerMap) {
  const fixedNames = new Set()
  for (const name of Object.values(ledgerMap)) {
    if (fixedNames.has(key(name))) throw new Error(`Use a different Tally ledger name for "${name}".`)
    fixedNames.add(key(name))
  }
  return fixedNames
}
const DOCS = {
  SALE: ['sales', 'sale', 'Sales', 'sale', 'bill_date', 'bill_no'],
  SETTLE_IN: ['sales', 'settlement', 'Sales', 'stock_settlement', 'settle_date', 'settle_no', 'IN'],
  SALERET: ['returns', 'sale-return', 'Credit Note', 'sale_return', 'return_date', 'return_no'],
  PURCHASE: ['purchases', 'purchase', 'Purchase', 'purchase', 'invoice_date', 'invoice_no'],
  SETTLE_OUT: ['purchases', 'settlement', 'Purchase', 'stock_settlement', 'settle_date', 'settle_no', 'OUT'],
  PURRET: ['returns', 'purchase-return', 'Debit Note', 'purchase_return', 'return_date', 'return_no'],
  URD: ['urd', 'urd', 'Purchase', 'urd_bill', 'bill_date', 'bill_no'],
  RECEIPT: ['receipts', 'receipt', 'Receipt', 'voucher', 'voucher_date', 'voucher_no'],
  PAYMENT: ['payments', 'payment', 'Payment', 'voucher', 'voucher_date', 'voucher_no'],
  ORDER: ['orders', 'order-advance', 'Receipt', 'order_booking', 'order_date', 'order_no'],
  GSS: ['schemes', 'scheme-receipt', 'Receipt', 'gss_receipt', 'received_date', 'receipt_no'],
  KARAGIR_RECEIVE: ['karagir', 'karagir-labour', 'Purchase', 'karagir_receive', 'receive_date', 'receive_no'],
  REFINERY: ['refining', 'refining', 'Purchase', 'refinery', 'invoice_date', 'invoice_no'],
}
// Tables that do not name their party in party_id. Scheme deposits belong to
// the scheme's own liability account, not to the customer's khata.
const PARTY_COLUMN = { karagir_receive: 'd.karagir_id', gss_receipt: 'NULL' }
const ALL_EXPORTS = [...new Set(Object.values(DOCS).map(([category]) => category))]
const GST_LEDGERS = { Cgst: 'Central Tax', Sgst: 'State Tax', Igst: 'Integrated Tax' }
const CASH_ACCOUNTS = { 'Cash Account': 'cash', 'Bank Account': 'bank' }
const metal = value => ['Gold', 'Silver', 'Platinum'].includes(value) ? value : 'Gold'

// Allocate a stored document amount by its stored line values. Use cumulative
// rounding so all shares still add up to the document to the paisa.
function apportion(amount, weights) {
  const base = weights.reduce((sum, w) => sum + w, 0)
  let accumulated = 0
  let allocated = 0
  return weights.map((weight, i) => {
    accumulated += weight
    const target = i === weights.length - 1 ? cents(amount)
      : base ? cents(amount * accumulated / base) : 0
    const part = target - allocated
    allocated = target
    return part / 100
  })
}

/** Combine stored money postings with the trading and tax sides of each source document. */
function buildTallyExport(db, { from, to, include = ALL_EXPORTS, ledgerMap, connection, openingBalances = false } = {}) {
  date(from)
  date(to)
  if (from > to) throw new Error('The start date must be on or before the end date.')
  if (!Array.isArray(include) || !include.length || include.some(x => !ALL_EXPORTS.includes(x))) {
    throw new Error('Choose at least one type of document to export.')
  }
  const range = { from, to }
  const company = db.prepare('SELECT state FROM company WHERE id=1').get()
  const config = tallyConfig(db, ledgerMap)
  const heads = Object.fromEntries(Object.entries(LEDGERS).map(([id, [, parent]]) =>
    [id, { ledger: config.ledgerMap[id], parent }]))
  const fixedNames = validateTallyMap(config.ledgerMap)
  for (const clearing of [purchaseReturnClearing(-1), purchaseReturnClearing(1)]) {
    if (fixedNames.has(key(clearing.ledger))) throw new Error(`Use a different name from "${clearing.ledger}".`)
    fixedNames.add(key(clearing.ledger))
  }
  const reserve = (base, suffix) => {
    let name = base
    while (fixedNames.has(key(name))) name += suffix
    fixedNames.add(key(name))
    return name
  }
  const accounts = db.prepare('SELECT id, name, acc_type, acc_group, opening_balance, opening_dr_cr FROM account ORDER BY id').all()
  const byAccount = new Map(accounts.map(a => [a.id, Object.hasOwn(CASH_ACCOUNTS, a.name)
    ? heads[CASH_ACCOUNTS[a.name]]
    : accountLedger({ ...a, name: reserve(a.name, ` [Account ${a.id}]`) })]))
  const parties = db.prepare('SELECT id, name, party_type, state, gstin, opening_balance, opening_dr_cr FROM party ORDER BY id').all()
  const partyNames = grouped(parties, p => key(p.name))
  const byParty = new Map(parties.map(p => {
    const base = text(p.name) || 'Party'
    const suffix = ` [${p.id}]`
    const ledger = reserve(partyNames.get(key(base))?.length > 1 ? base + suffix : base, suffix)
    const gstin = text(p.gstin).toUpperCase()
    return [p.id, { ledger, gstin, state: GST_STATES[gstStateCode(p.state)] || text(p.state),
      parent: p.party_type === 'CUSTOMER' ? 'Sundry Debtors' : 'Sundry Creditors' }]
  }))
  const postings = grouped(db.prepare(
    `SELECT * FROM ledger_entry
     WHERE entry_date BETWEEN @from AND @to AND doc_type IN ('SALE','SALERET','PURCHASE','PURRET','URD','RECEIPT','PAYMENT','SETTLE','ORDER','GSS','KARAGIR_RECEIVE','REFINERY')
     ORDER BY entry_date, id`).all(range), l => `${l.doc_type}:${l.doc_id}`)
  const saleLines = (table, idCol, value) => grouped(db.prepare(
    `SELECT l.${idCol} AS doc_id, it.name AS metal, ${value} AS value
     FROM ${table} l
     JOIN ${table === 'sale_item' ? 'sale s ON s.id=l.sale_id' : 'sale_return s ON s.id=l.return_id'}
     LEFT JOIN item i ON i.id=l.item_id
     LEFT JOIN item_group g ON g.id=i.item_group_id
     LEFT JOIN item_type it ON it.id=g.item_type_id
     WHERE s.${table === 'sale_item' ? 'bill_date' : 'return_date'} BETWEEN @from AND @to
     ORDER BY l.id`).all(range), row => row.doc_id)
  const sales = include.includes('sales') ? saleLines('sale_item', 'sale_id', 'l.item_total - l.mkg_amount - l.hallmark_charges') : new Map()
  const returns = include.includes('returns') ? saleLines('sale_return_item', 'return_id', 'l.total_amount - l.mkg_amount') : new Map()
  const documents = []
  const convert = (entries, l, fallback) => add(entries,
    l.party_id ? byParty.get(l.party_id) ?? fallback : byAccount.get(l.account_id) ?? fallback,
    num(l.credit) - num(l.debit))
  const addTax = (entries, prefix, amount, state, savedIntra) => {
    const split = gstSplit(amount, savedIntra == null ? isIntraState(state, company.state) : Boolean(savedIntra))
    for (const [suffix, dutyHead] of Object.entries(GST_LEDGERS)) {
      add(entries, { ...heads[prefix + suffix], dutyHead }, split[suffix.toLowerCase()])
    }
  }
  const addSales = (entries, amount, lines) => {
    const groups = [...grouped(lines ?? [], l => metal(l.metal))]
    if (!groups.length) { add(entries, heads.salesGold, amount); return }
    const shares = apportion(amount, groups.map(([, rows]) => rows.reduce((sum, l) => sum + num(l.value), 0)))
    groups.forEach(([name], i) => add(entries, heads['sales' + name], shares[i]))
  }
  const finish = (v, party, entries, deriveCounter = false) => {
    if (deriveCounter) add(entries, party, -signed(entries) / 100)
    const residual = signed(entries)
    if (Math.abs(residual) === 1) add(entries, heads.roundOff, -residual / 100)
    if (entries.length && !entries.some(e => e.ledger === party.ledger)) entries.unshift({ ...party, amount: 0 })
    if (entries.length) documents.push({ ...v, party: party.ledger, entries })
  }
  const schemeAccount = accounts.find(a => a.name === 'Gold Saving Scheme')?.id
  for (const [source, [category, docType, type, table, dateColumn, numberColumn, direction]] of Object.entries(DOCS)) {
    if (!include.includes(category)) continue
    const join = source === 'SALERET' ? 'LEFT JOIN sale original ON original.id=d.against_sale_id'
      : source === 'PURRET' ? 'LEFT JOIN purchase original ON original.id=d.against_purchase_id' : ''
    const partyColumn = PARTY_COLUMN[table] ?? 'd.party_id'
    const rows = db.prepare(
      `SELECT d.*, ${partyColumn} AS party_id, d.${dateColumn} AS date, d.${numberColumn} AS number,
              ${join ? 'original.state' : 'NULL'} AS original_state, p.state AS party_state,
              ${source === 'SALERET' ? 'original.gst_intra' : 'NULL'} AS original_gst_intra
       FROM ${table} d LEFT JOIN party p ON p.id=${partyColumn} ${join}
       WHERE d.${dateColumn} BETWEEN @from AND @to
       ${table === 'voucher' ? 'AND d.kind=@source' : ''}
       ${direction ? 'AND d.direction=@direction' : ''}`).all({ ...range, source, direction: direction ?? null })
    for (const doc of rows) {
      const v = { type, docType, id: doc.id, date: doc.date, number: doc.number }
      const entries = []
      const customer = category === 'sales' || source === 'SALERET'
      const party = byParty.get(doc.party_id) ?? byAccount.get(source === 'GSS' ? schemeAccount : doc.account_id) ??
        (customer ? heads.cashSales : heads.counterSupplier)
      const state = doc.state ?? doc.original_state ?? doc.party_state
      const body = postings.get(`${direction ? 'SETTLE' : source}:${doc.id}`) ?? []
      for (const l of body) {
        if (source !== 'PURRET' || !l.particulars.startsWith('Purchase Return Reconcile ')) convert(entries, l, party)
      }
      if (source === 'SALE') {
        addSales(entries, doc.bill_amount - doc.making_amount, sales.get(doc.id))
        add(entries, heads.making, doc.making_amount)
        const discounts = doc.bill_discount + doc.making_discount + doc.loyalty_discount
        add(entries, heads.discount, -Math.min(discounts, doc.bill_amount))
        add(entries, heads.other, num(doc.other_amount) + num(doc.card_charge_customer))
        add(entries, heads.tcs, doc.tcs_amount)
        add(entries, heads.urd, -doc.urd_amount)
        addTax(entries, 'output', doc.gst_amount, state, doc.gst_intra)
      } else if (source === 'SALERET') {
        addSales(entries, -(doc.bill_amount - doc.making_amount), returns.get(doc.id))
        add(entries, heads.making, -doc.making_amount)
        addTax(entries, 'output', -doc.gst_amount, state, doc.original_gst_intra)
      } else if (source === 'PURCHASE') {
        add(entries, heads['purchase' + metal(doc.metal)], -(doc.bill_amount - doc.gst_amount - doc.tcs_amount - num(doc.paid_fine_amount)))
        add(entries, heads.tcsReceivable, -doc.tcs_amount)
        addTax(entries, 'input', -doc.gst_amount, state)
      } else if (source === 'PURRET') {
        add(entries, heads['purchase' + metal(doc.metal)], doc.bill_amount)
        addTax(entries, 'input', doc.gst_amount, state)
      } else if (source === 'URD') {
        add(entries, heads.urd, -(doc.purchase_amount - doc.discount + doc.other_amount))
      } else if (source === 'KARAGIR_RECEIVE') {
        add(entries, heads.labour, -(doc.labour_amount - doc.discount))
        add(entries, heads.tds, doc.tds_amount)
      } else if (source === 'REFINERY') {
        add(entries, heads.refining, -(doc.bill_amount - doc.gst_amount))
        addTax(entries, 'input', -doc.gst_amount, state)
      } else if (direction === 'IN') {
        add(entries, heads['sales' + metal(doc.metal)], doc.amount - doc.making_amount)
        add(entries, heads.making, doc.making_amount)
        addTax(entries, 'output', doc.gst_amount, state)
      } else if (direction === 'OUT') {
        add(entries, heads['purchase' + metal(doc.metal)], -doc.amount)
        addTax(entries, 'input', -doc.gst_amount, state)
      }
      const unsettled = source === 'PURRET' && !doc.party_id && cents(doc.received_amount - doc.total_amount)
      const clearing = unsettled && purchaseReturnClearing(unsettled)
      finish(v, clearing || party, entries, !doc.party_id && table !== 'voucher')
    }
  }
  if (include.includes('returns')) {
    // A later reconciliation belongs on the day the cash or bank actually moved,
    // even when the originating return lies outside the export dates.
    const original = db.prepare('SELECT received_amount - total_amount AS difference FROM purchase_return WHERE id=?')
    for (const [id, legs] of postings) {
      if (!id.startsWith('PURRET:')) continue
      for (const l of legs.filter(l => l.particulars.startsWith('Purchase Return Reconcile '))) {
        const pending = original.get(l.doc_id)?.difference
        if (!pending) continue
        const clearing = purchaseReturnClearing(pending)
        const entries = []
        convert(entries, l, clearing)
        finish({ type: l.debit > 0 ? 'Receipt' : 'Payment', docType: 'purchase-return-settlement',
          id: l.doc_id, date: l.entry_date, number: `${l.doc_no}-SET` }, clearing, entries, true)
      }
    }
  }
  if (include.includes('orders')) {
    // Old gold taken at booking is held against the order until its bill, whose
    // own voucher counts the same gold. Release the holding on the bill date.
    const held = db.prepare(
      `SELECT o.id, o.order_no, o.order_date, s.bill_date, SUM(u.amount) AS amount
       FROM order_urd u JOIN order_booking o ON o.id=u.order_id LEFT JOIN sale s ON s.id=o.sale_id
       WHERE o.order_date BETWEEN @from AND @to OR s.bill_date BETWEEN @from AND @to
       GROUP BY o.id`).all(range)
    const post = (docType, type, order, day, number, amount) => {
      if (!day || day < from || day > to) return
      const entries = []
      add(entries, heads.orderGold, amount)
      add(entries, heads.urd, -amount)
      finish({ type, docType, id: order.id, date: day, number }, heads.orderGold, entries)
    }
    for (const o of held) {
      post('order-old-gold', 'Purchase', o, o.order_date, `${o.order_no}-OG`, o.amount)
      post('order-old-gold-billed', 'Journal', o, o.bill_date, `${o.order_no}-OGB`, -o.amount)
    }
  }
  const openings = !openingBalances ? [] : [
    ...accounts.map(a => ({ ...a, ledger: byAccount.get(a.id) })),
    ...parties.map(p => ({ ...p, ledger: byParty.get(p.id) })),
  ].filter(o => cents(num(o.opening_balance)))
    .map(o => ({ ...o.ledger, amount: num(o.opening_balance) * (o.opening_dr_cr === 'Cr' ? 1 : -1) }))
  documents.sort((a, b) => a.date.localeCompare(b.date) || a.docType.localeCompare(b.docType) || a.id - b.id)
  return { documents, openings, ...buildTallyXml({ company: tallyConnection(db, connection).company, vouchers: documents, openings,
    roundOffLedger: heads.roundOff.ledger }) }
}

function purchaseReturnClearing(difference) {
  return difference > 0
    ? { ledger: 'Purchase Return Settlement Payable', parent: 'Current Liabilities' }
    : { ledger: 'Purchase Return Settlement Receivable', parent: 'Current Assets' }
}

// GSTR-1 Table 5 reports interstate sales to unregistered buyers above
// ₹1 lakh from the August 2024 return period (₹2.5 lakh before that).
const B2CL_THRESHOLD = 100_000
const PRE_AUG_2024_B2CL_THRESHOLD = 250_000
const isB2cl = (total, supplyDate) =>
  total > (supplyDate >= '2024-08-01' ? B2CL_THRESHOLD : PRE_AUG_2024_B2CL_THRESHOLD)
const portalDate = value => value.split('-').reverse().join('-')
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
function validGstin(value) {
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value) ||
      !gstStateCode(value.slice(0, 2))) return false
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(value[i]) * (i % 2 + 1)
    sum += Math.floor(product / 36) + product % 36
  }
  return value[14] === GSTIN_CHARS[(36 - sum % 36) % 36]
}
const GST_FIELDS = { txval: 'taxable', camt: 'cgst', samt: 'sgst', iamt: 'igst' }
function gstDetails(row, sign = 1) {
  return { rt: r2(row.rate), ...Object.fromEntries(Object.entries(GST_FIELDS)
    .map(([field, source]) => [field, r2(sign * num(row[source])) || 0])), csamt: 0 }
}
function sumDetails(target, values) {
  for (const field of Object.keys(GST_FIELDS)) target[field] = r2(num(target[field]) + num(values[field]))
}
function filingRange(month, year) {
  if (!Number.isInteger(month) || month < 1 || month > 12 ||
      !Number.isInteger(year) || year < 2017 || year > 9999 ||
      (year === 2017 && month < 7)) throw new Error('Choose a valid GST filing month.')
  const mm = String(month).padStart(2, '0')
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { fp: mm + year, from: `${year}-${mm}-01`, to: `${year}-${mm}-${last}` }
}

function issuedDocuments(db, range, problems) {
  const active = db.prepare(
    `SELECT 1 AS kind, prefix, bill_no AS number FROM sale
     WHERE gst_not_required=0 AND bill_date BETWEEN @from AND @to
     UNION ALL SELECT 5, prefix, return_no FROM sale_return WHERE gst_pct>0 AND return_date BETWEEN @from AND @to
     UNION ALL SELECT 1, prefix, settle_no FROM stock_settlement
       WHERE direction='IN' AND gst_amount>0 AND settle_date BETWEEN @from AND @to`).all(range)
  const removed = db.prepare(
    `SELECT entity, before_json FROM audit_event
     WHERE entity IN ('sale','sale_return','stock_settlement') AND operation='remove'
       AND business_date BETWEEN @from AND @to AND json_valid(before_json)
     ORDER BY id`).all(range)
  const documents = new Map(active.map(r => [`${r.kind}:${r.number}`, r]))
  const estimate = db.prepare('SELECT gst_not_required FROM sale WHERE id=?')
  for (const event of removed) {
    const before = JSON.parse(event.before_json || '{}')
    if (event.entity === 'sale_return' && (before.gst_pct === 0 ||
        (before.gst_pct == null && estimate.get(before.against_sale_id ?? null)?.gst_not_required))) continue
    if (before.gst_not_required || (event.entity === 'stock_settlement' &&
        (before.direction !== 'IN' || before.gst_amount <= 0))) continue
    const number = before.bill_no || before.return_no || before.settle_no
    const kind = event.entity === 'sale_return' ? 5 : 1
    const id = `${kind}:${number}`
    if (!number || documents.has(id)) continue
    documents.set(id, { kind, prefix: before.prefix, number, cancelled: true })
    problems.push({ code: 'cancelled', document: number, blocking: false,
      message: 'Cancelled. Counted in Documents issued.' })
  }
  const doc_det = []
  for (const [doc_num, rows] of grouped([...documents.values()].sort((a, b) => a.kind - b.kind), r => r.kind)) {
    const docs = []
    const series = grouped(rows, r => r.prefix)
    for (const [, members] of [...series].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
      const numbers = members.map(r => ({ ...r, serial: /^(.*?)(\d+)$/.exec(r.number) }))
        .sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }))
      let previous
      let current
      for (const r of numbers) {
        // Keep gaps separate. Older deletes without audit evidence are unknown.
        if (!previous || !r.serial || !previous.serial || r.serial[1] !== previous.serial[1] ||
            Number(r.serial[2]) !== Number(previous.serial[2]) + 1) {
          current = { num: docs.length + 1, from: r.number, to: r.number, totnum: 0, cancel: 0, net_issue: 0 }
          docs.push(current)
        }
        current.to = r.number
        current.totnum++
        if (r.cancelled) current.cancel++
        else current.net_issue++
        previous = r
      }
    }
    doc_det.push({ doc_num, docs })
  }
  return { doc_det }
}

/** Build the portal file from the same supplies and HSN source lines as GST Reports. */
function buildGstr1(db, reports, { month, year } = {}) {
  const { fp, from, to } = filingRange(month, year)
  const company = db.prepare('SELECT gstin, state FROM company WHERE id=1').get()
  const gstin = text(company.gstin).toUpperCase()
  const problems = []
  const warn = (code, message, document, blocking = true) => problems.push({ code, message, document, blocking })
  if (!validGstin(gstin)) warn('company-gstin', 'Enter a valid shop GSTIN in Settings.')
  if (!gstStateCode(company.state)) warn('state-code', 'Set a valid shop state in Settings.')
  else if (validGstin(gstin) && gstin.slice(0, 2) !== gstStateCode(company.state)) {
    warn('company-gstin', 'The shop GSTIN and state in Settings must match.')
  }
  const json = { gstin, fp, version: 'GST3.0', hash: 'hash',
    b2b: [], b2cl: [], b2cs: [], cdnr: [], cdnur: [],
    hsn: { hsn_b2b: [], hsn_b2c: [] }, doc_issue: issuedDocuments(db, { from, to }, problems) }
  if (!text(company.state)) return { json, problems }

  const { rows } = reports.gstReturn({ direction: 'OUT', from, to })
  const lines = grouped(reports.hsnSummary({ from, to, detail: true }), l => `${l.source}:${l.source_id}`)
  const invoicesByBuyer = new Map()
  const invoicesByState = new Map()
  const notesByBuyer = new Map()
  const smallSupplies = new Map()
  const hsn = { B2B: new Map(), B2C: new Map() }
  for (const row of rows) {
    const pos = gstStateCode(row.place_of_supply)
    const ctin = text(row.gstin).toUpperCase()
    const registered = row.segment === 'B2B'
    const note = row.source === 'sale_return'
    if (!pos) warn('state-code', 'Set a valid place of supply for this document.', row.doc_no)
    if (registered && (!validGstin(ctin) || ctin === gstin)) warn('buyer-gstin', 'Correct the buyer GSTIN.', row.doc_no)
    else if (!registered && row.party_id) {
      warn('buyer-gstin', 'Buyer GSTIN is blank. If the buyer is registered, add it before saving.', row.doc_no, false)
    }
    const details = gstDetails(row, note ? -1 : 1)
    const docLines = lines.get(`${row.source}:${row.source_id}`) ?? []
    const weights = docLines.map(l => num(l.value))
    const parts = Object.fromEntries(Object.entries(GST_FIELDS)
      .map(([field, source]) => [field, apportion(row[source], weights)]))
    if (!docLines.length || docLines.some(l => !/^\d{4}(?:\d{2}){0,2}$/.test(l.hsn))) {
      warn('hsn', 'Enter a valid HSN code for every line.', row.doc_no)
    }
    docLines.forEach((line, i) => {
      if (!/^\d{4}(?:\d{2}){0,2}$/.test(line.hsn)) return
      const grams = num(line.net_wt) || num(line.gross_wt)
      const uqc = grams || ['7113', '7114'].includes(line.hsn.slice(0, 4)) ? 'GMS' : num(line.qty) ? 'NOS' : 'OTH'
      const id = `${line.hsn}:${details.rt}:${uqc}`
      const groups = hsn[row.segment]
      if (!groups.has(id)) groups.set(id, {
        hsn_sc: line.hsn, desc: '', uqc, qty: 0, rt: details.rt, txval: 0, camt: 0, samt: 0, iamt: 0, csamt: 0,
      })
      const summary = groups.get(id)
      summary.qty = r3(summary.qty + (note ? -1 : 1) * (uqc === 'GMS' ? grams : num(line.qty)))
      sumDetails(summary, Object.fromEntries(Object.entries(parts).map(([field, values]) => [field, values[i]])))
    })
    if (!pos || (registered && (!validGstin(ctin) || ctin === gstin))) continue

    const itms = [{ num: 1, itm_det: details }]
    if (note) {
      const credit = { ntty: 'C', nt_num: row.doc_no, nt_dt: portalDate(row.date), val: -row.total, pos, itms }
      if (registered) {
        if (!notesByBuyer.has(ctin)) notesByBuyer.set(ctin, { ctin, nt: [] })
        notesByBuyer.get(ctin).nt.push({ ...credit, rchrg: 'N', inv_typ: 'R' })
        continue
      }
      // Table 9B CD-NUR accepts B2CL here. Small B2C credit notes
      // reduce the matching Table 7 aggregate instead.
      if (row.supply === 'Inter' && isB2cl(row.original_total ?? -row.total, row.original_date ?? row.date)) {
        json.cdnur.push({ ...credit, typ: 'B2CL' })
        continue
      }
    } else {
      const invoice = { inum: row.doc_no, idt: portalDate(row.date), val: row.total, itms }
      if (registered) {
        if (!invoicesByBuyer.has(ctin)) invoicesByBuyer.set(ctin, { ctin, inv: [] })
        invoicesByBuyer.get(ctin).inv.push({ ...invoice, pos, rchrg: 'N', inv_typ: 'R' })
        continue
      }
      if (row.supply === 'Inter' && isB2cl(row.total, row.date)) {
        if (!invoicesByState.has(pos)) invoicesByState.set(pos, { pos, inv: [] })
        invoicesByState.get(pos).inv.push(invoice)
        continue
      }
    }
    const id = `${pos}:${details.rt}:${row.supply}`
    if (!smallSupplies.has(id)) smallSupplies.set(id, {
      sply_ty: row.supply.toUpperCase(), pos, typ: 'OE', rt: details.rt, txval: 0, camt: 0, samt: 0, iamt: 0, csamt: 0,
    })
    sumDetails(smallSupplies.get(id), gstDetails(row))
  }
  json.b2b = [...invoicesByBuyer.values()]
  json.b2cl = [...invoicesByState.values()]
  json.b2cs = [...smallSupplies.values()]
  json.cdnr = [...notesByBuyer.values()]
  for (const [segment, groups] of Object.entries(hsn)) {
    json.hsn[`hsn_${segment.toLowerCase()}`] = [...groups.values()].map((row, i) => ({ num: i + 1, ...row }))
  }
  return { json, problems }
}

module.exports = { envelope, buildTallyXml, buildTallyExport, tallyConfig, tallyConnection, validateTallyMap, buildGstr1 }
