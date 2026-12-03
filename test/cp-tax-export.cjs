const assert = require('node:assert/strict')
const { buildTallyXml } = require('../electron/tax-export.cjs')
const voucher = { type: 'Sales', docType: 'sale', id: 7, date: '2026-07-21', number: 'S&1', party: 'A < B', entries: [
  { ledger: 'A < B', amount: -103.01, parent: 'Sundry Debtors' },
  { ledger: 'Sales Gold 3%', amount: 100, parent: 'Sales Accounts' },
  { ledger: 'Output CGST', amount: 1.50, parent: 'Duties & Taxes' },
  { ledger: 'Output SGST', amount: 1.50, parent: 'Duties & Taxes' },
] }
const result = buildTallyXml({ company: 'A & Co', vouchers: [voucher] })
assert.match(result.vouchers, /REMOTEID="parivar-sale-7"/)
assert.match(result.vouchers, /S&amp;1/)
assert.match(result.masters, /A &lt; B/)
assert.match(result.masters, /Duties &amp; Taxes/)
assert.match(result.vouchers, /<LEDGERNAME>Round Off<\/LEDGERNAME>/)
const amounts = [...result.vouchers.matchAll(/<AMOUNT>(-?\d+\.\d{2})<\/AMOUNT>/g)].map(m => Math.round(Number(m[1]) * 100))
assert.equal(amounts.reduce((a, b) => a + b, 0), 0)
assert.equal(buildTallyXml({ company: 'A & Co', vouchers: [voucher] }).vouchers, result.vouchers)
for (const entry of voucher.entries) assert.ok(result.masters.includes(`<NAME>${entry.ledger.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</NAME>`))
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [voucher, voucher] }), /Duplicate document identity/)
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [{ ...voucher, date: '2026-02-31' }] }), /Invalid voucher date/)
assert.throws(() => buildTallyXml({ company: 'Shop', vouchers: [{ ...voucher, entries: voucher.entries.slice(0, 2) }] }), /does not balance/)
console.log('PASS: Tally XML escaping, stable identity, balanced voucher and masters')
