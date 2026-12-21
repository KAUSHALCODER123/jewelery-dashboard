const validPhone = value => {
  const raw = String(value || '').trim()
  if (!/^\+?[0-9][0-9 ()-]*$/.test(raw)) return null
  const p = raw.replace(/[ ()-]/g, '')
  if (/^[6-9]\d{9}$/.test(p)) return '+91' + p
  return /^\+[1-9]\d{9,14}$/.test(p) ? p : null
}
module.exports = { validPhone }
