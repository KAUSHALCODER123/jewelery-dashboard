#!/usr/bin/env node
/**
 * Shop accounts, from the server's command line.
 *
 *   node admin.cjs add <code> "<shop name>" [--owner "<name>"] [--import <backup.db>]
 *   node admin.cjs password <code>     give the owner a new password
 *   node admin.cjs stop <code>         sign everyone out and refuse new sign-ins
 *   node admin.cjs start <code>
 *   node admin.cjs list
 */
if (process.platform !== 'win32') process.env.TZ ||= 'Asia/Kolkata'
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { parseArgs } = require('node:util')
const { openControl } = require('./control.cjs')
const { Pool } = require('./pool.cjs')

/** Easy to read out over the phone: no 0/O or 1/l. */
const newPassword = () => Array.from({ length: 3 }, () =>
  Array.from({ length: 4 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[crypto.randomInt(31)]).join('')).join('-')

async function addShop({ dataDir, code, name, owner, importFile, password = newPassword() }) {
  const control = openControl(dataDir), shopsDir = path.join(dataDir, 'shops')
  const pool = new Pool({ shopsDir })
  let shop
  try {
    if (importFile && !fs.existsSync(importFile)) throw new Error('That backup file could not be found.')
    shop = control.addShop({ code, name })
    if (importFile) {
      const data = path.join(shopsDir, shop.id, 'data')
      fs.mkdirSync(data, { recursive: true })
      fs.copyFileSync(importFile, path.join(data, 'parivar.db'))
    }
    // Opening the shop runs the desktop app's own schema and upgrade steps.
    await pool.call(shop.id, { kind: 'owner', password, name: owner, company: importFile ? null : name })
    return { ...shop, password }
  } catch (e) {
    await pool.stop()
    if (shop) { control.removeShop(shop.id); fs.rmSync(path.join(shopsDir, shop.id), { recursive: true, force: true }) }
    throw e
  } finally { await pool.stop(); control.close() }
}

async function resetOwner({ dataDir, code, password = newPassword() }) {
  const control = openControl(dataDir), pool = new Pool({ shopsDir: path.join(dataDir, 'shops') })
  try {
    const shop = control.anyShop(code)
    if (!shop) throw new Error('No shop has that code')
    await pool.call(shop.id, { kind: 'owner', password })
    return { code: shop.code, password }
  } finally { await pool.stop(); control.close() }
}

async function main() {
  const { values, positionals: [command, code, name] } = parseArgs({
    allowPositionals: true, options: { owner: { type: 'string' }, import: { type: 'string' } },
  })
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'))
  const signIn = (r) => console.log(`Shop code: ${r.code}\nUsername:  admin\nPassword:  ${r.password}\nThis password is shown once. The owner should change it after signing in.`)
  if (command === 'add') return signIn(await addShop({ dataDir, code, name, owner: values.owner, importFile: values.import }))
  if (command === 'password') return signIn(await resetOwner({ dataDir, code }))
  const control = openControl(dataDir)
  try {
    if (command === 'stop' || command === 'start') { control.setActive(code, command === 'start'); return console.log(`${code}: ${command === 'start' ? 'open' : 'stopped'}`) }
    if (command === 'list') return console.table(control.shops().map((s) => ({ code: s.code, name: s.name, open: !!s.active, since: new Date(s.created_at).toISOString().slice(0, 10) })))
    console.log(fs.readFileSync(__filename, 'utf8').match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, ''))
    process.exitCode = 1
  } finally { control.close() }
}

module.exports = { addShop, resetOwner }
if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1 })
