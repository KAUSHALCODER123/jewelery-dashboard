'use strict'

// Amounts use Tally's accounting-voucher convention: debit negative, credit positive.
const escapeXml = (value) => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const tag = (name, value) => `<${name}>${escapeXml(value)}</${name}>`
const cents = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error('Invalid voucher amount')
  return Math.round(n * 100)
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
function buildTallyXml({ company, vouchers, roundOffLedger = 'Round Off' }) {
  if (!company || !Array.isArray(vouchers)) throw new Error('Company and vouchers are required')
  const masters = new Map()
  const ids = new Set()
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
      if (!e.ledger || !e.parent) throw new Error('Every entry needs a ledger and parent group')
      const existing = masters.get(e.ledger)
      if (existing && existing.parent !== e.parent) throw new Error(`Conflicting ledger groups: ${e.ledger}`)
      if (existing && ((e.gstin && existing.gstin && e.gstin !== existing.gstin) || (e.state && existing.state && e.state !== existing.state))) throw new Error(`Conflicting ledger details: ${e.ledger}`)
      masters.set(e.ledger, { parent: e.parent, gstin: e.gstin || existing?.gstin, state: e.state || existing?.state })
      return `<ALLLEDGERENTRIES.LIST>${tag('LEDGERNAME', e.ledger)}${tag('ISDEEMEDPOSITIVE', e.cents < 0 ? 'Yes' : 'No')}${tag('AMOUNT', money(e.cents))}</ALLLEDGERENTRIES.LIST>`
    }).join('')
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${escapeXml(v.type)}" ACTION="Create" OBJVIEW="Accounting Voucher View" REMOTEID="${escapeXml(remoteId)}">${tag('DATE', date(v.date))}${tag('VOUCHERTYPENAME', v.type)}${tag('VOUCHERNUMBER', v.number)}${tag('PARTYLEDGERNAME', v.party)}${tag('PERSISTEDVIEW', 'Accounting Voucher View')}${xmlEntries}</VOUCHER></TALLYMESSAGE>`
  }).join('')
  const masterXml = [...masters].map(([name, info]) => `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${escapeXml(name)}" ACTION="Create">${tag('NAME', name)}${tag('PARENT', info.parent)}${info.gstin ? tag('PARTYGSTIN', info.gstin) : ''}${info.state ? tag('STATENAME', info.state) : ''}</LEDGER></TALLYMESSAGE>`).join('')
  return { masters: envelope('All Masters', company, masterXml), vouchers: envelope('Vouchers', company, messages) }
}

module.exports = { buildTallyXml }
