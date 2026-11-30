// Remove purchase costs and valuation aggregates before data leaves the main process.
const restricted = /^(purchase_rate|(?:total_)?cost(?:_.*)?|uncosted|stone_rate|diamond_rate|stone_amount|diamond_amount|margin(?:_.*)?|valuation(?:_.*)?)$/i
function redact(value) {
  if (Array.isArray(value)) return value.map(redact)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !restricted.test(key)).map(([key, v]) => [key, redact(v)]))
}
module.exports = redact
