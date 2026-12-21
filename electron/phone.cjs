const digits = s => String(s || '').replace(/\D/g, '')
function phoneE164(mobile, cc = '91') {
  const d = digits(mobile)
  if (!d) return null
  if (d.length > 10 && d.startsWith(cc)) return d
  if (d.length === 10) return cc + d
  return d
}
module.exports = { digits, phoneE164 }
