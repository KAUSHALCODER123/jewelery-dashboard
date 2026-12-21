/**
 * One shop. This thread opens that shop's database file and no other, so there
 * is no query, cache or bug in the books that could reach another shop's rows.
 */
const { parentPort } = require('node:worker_threads')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { startShop, handlers, channels, DESKTOP_ONLY, files, auth: authModule, db } = require('./desktop-host.cjs')
const { setup: setupPrint, createCounterPrint } = require('./counter-print.cjs')
const { stamp, docOf } = require('./doc-stamp.cjs')
const { createAnswers } = require('../electron/answers.cjs')
const { maintenanceActive } = require('../electron/backup.cjs')

const { session, hashPassword, randomSalt, normalizeRole } = authModule
const MIN_PASSWORD = 8
const REF = /^([a-f0-9]{32})\/([\w\- ][\w.\- ]{0,119})$/ // a plain file name: never starts with a dot
const encoder = new TextEncoder()

let dir = null
let counter = null
let lastVersion = ''
// Shared by every device in the shop: ten tablets opening a list cost one query.
const answers = createAnswers({ db, limit: 24_000_000 })

/**
 * Moves on every write to this shop, and never goes backwards. The count belongs
 * to one connection, so a restore (which opens a new one) starts a later epoch.
 */
let counting = { live: null, epoch: 0, changes: null }
function version() {
  const live = db.get()
  if (counting.live !== live) {
    counting = { live, epoch: Math.max(Date.now(), counting.epoch + 1), changes: live.prepare('SELECT total_changes()').pluck() }
  }
  return `${counting.epoch}.${counting.changes.get()}`
}
function announce() {
  const v = version()
  if (v !== lastVersion) { lastVersion = v; parentPort.postMessage({ type: 'version', v }) }
  return v
}

function open(shopDir) {
  dir = shopDir
  fs.mkdirSync(dir, { recursive: true })
  startShop(dir)
  const live = db.get()
  // A bill the customer is holding has to survive the server losing power.
  live.pragma('synchronous = FULL')
  live.pragma('cache_size = -32000') // there may be 200 shops open
  setupPrint(live)
  counter = createCounterPrint(db.get)
  lastVersion = version()
  // Broadcasts write between calls; everything else is announced as it happens.
  setInterval(() => { if (!maintenanceActive()) announce() }, 1000).unref()
  for (const box of ['inbox', 'outbox']) sweep(path.join(dir, box))
}

/** Uploads and downloads are only passing through. */
function sweep(box) {
  if (!fs.existsSync(box)) return
  for (const name of fs.readdirSync(box)) {
    const p = path.join(box, name)
    if (Date.now() - fs.statSync(p).mtimeMs > 6 * 3600e3) fs.rmSync(p, { recursive: true, force: true })
  }
}

/** A page names an uploaded file by its ref; it never sees or sends a server path. */
function inboxPath(ref) {
  const m = REF.exec(String(ref || ''))
  if (!m) throw new Error('Choose the file again')
  const file = path.join(dir, 'inbox', m[1], m[2])
  if (!fs.existsSync(file)) throw new Error('Choose the file again')
  return file
}
const inboxRef = (file) => path.relative(path.join(dir, 'inbox'), file).split(path.sep).join('/')

/* ───────────────────────────── who is calling ───────────────────────────── */

const fingerprint = (row) => crypto.createHash('sha256').update(`${row.id}:${row.salt}`).digest('base64url').slice(0, 24)
class SignedOut extends Error {}

/**
 * Checked on every call, not once at sign-in: a login the owner disables, demotes
 * or gives a new password stops working at its very next tap.
 */
function userOf({ uid, stamp: seen }) {
  // The database is closed for part of a restore; nobody can be looked up then.
  if (maintenanceActive()) throw new Error('Restore in progress — try again in a minute')
  const row = db.get().prepare('SELECT * FROM app_user WHERE id=?').get(uid)
  if (!row || !row.active || fingerprint(row) !== seen) throw new SignedOut('Please sign in to continue')
  return { id: row.id, username: row.username, name: row.name, role: normalizeRole(row.role) }
}

function login({ username, password }) {
  return session.run(null, async () => {
    if (authModule.auth.status().defaultPassword) throw new Error('This shop has no owner password yet. Please contact support.')
    const user = authModule.auth.login({ username, password })
    return { uid: user.id, stamp: fingerprint(db.get().prepare('SELECT id, salt FROM app_user WHERE id=?').get(user.id)) }
  })
}

/** Set the owner's password from the command line: a new shop, or a locked-out owner. */
function setOwner({ password, name, company }) {
  if (String(password || '').length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters`)
  const live = db.get(), salt = randomSalt()
  live.prepare("UPDATE app_user SET password_hash=?, salt=?, active=1, role='owner' WHERE username='admin' COLLATE NOCASE").run(hashPassword(password, salt), salt)
  if (name) live.prepare("UPDATE app_user SET name=? WHERE username='admin' COLLATE NOCASE").run(name)
  if (company) live.prepare('UPDATE company SET name=? WHERE id=1').run(company)
  return true
}

/* ───────────────────────────── calls ───────────────────────────── */

/** Results that depend on more than this shop's rows, or are too big to keep. */
const NEVER_KEEP = /^(backup|waBroadcast|counter|taxExport|photo):/
const NEW_PASSWORD = { 'auth:addUser': 'password', 'auth:resetPassword': 'newPassword', 'auth:changePassword': 'newPassword' }

function invoke(channel, payload) {
  const [group, method] = channel.split(':')
  if (group === 'counter' && Object.hasOwn(counter, method)) {
    const user = session.require('daily')
    return { ok: true, data: counter[method]({ ...payload, actor: user.username }) }
  }
  if (!channels.has(channel)) {
    throw new Error(DESKTOP_ONLY.has(channel) ? 'This works only in the desktop app on the shop computer.' : 'Unknown request')
  }
  return handlers.get(channel)(null, payload)
}

/** The raw channels (backup, app) answer plainly; the rest answer { ok, data, error }. */
const ENVELOPED = /^(?!backup:|app:)/

async function run(channel, payload, { file, base, outbox } = {}) {
  const live = db.get()
  const inbox = file ? inboxPath(file) : null
  if (NEW_PASSWORD[channel] && String(payload?.[NEW_PASSWORD[channel]] || '').length < MIN_PASSWORD) {
    throw new Error(`Password must be at least ${MIN_PASSWORD} characters`)
  }
  if (channel === 'backup:restore') payload = { filePath: inboxPath(payload?.filePath) }
  if (channel === 'waBroadcast:start') payload = { ...payload, imagePath: inboxPath(payload?.imagePath) }
  // Same tick as the save below, so nothing can slip in between the two.
  const editing = base && channel.endsWith(':save') ? docOf(channel, payload) : null
  if (editing && stamp(live, editing.group, editing.id) !== base) {
    throw new Error('Someone else changed this while you had it open. Open it again to see their change, then make yours.')
  }
  const keepOwner = channel === 'backup:restore'
    ? live.prepare("SELECT password_hash, salt FROM app_user WHERE username='admin' COLLATE NOCASE").get() : null

  const raw = await files.run({ inbox, outbox }, () => invoke(channel, payload))
  const reply = ENVELOPED.test(channel) ? raw : { ok: true, data: raw }
  if (!reply.ok) return reply

  if (keepOwner && reply.data?.ok) {
    // The restored file brings its own logins, maybe still admin/admin. On the
    // open internet the owner keeps the password they signed in with today.
    db.get().prepare("UPDATE app_user SET password_hash=?, salt=?, active=1, role='owner' WHERE username='admin' COLLATE NOCASE").run(keepOwner.password_hash, keepOwner.salt)
  }
  if (channel === 'backup:clearEntries' && reply.data?.ok) db.get().prepare('DELETE FROM cloud_print_job').run()
  if (channel === 'backup:inspect' && reply.data?.backup) reply.data.backup.filePath = inboxRef(reply.data.backup.filePath)
  if (channel === 'backup:create' && reply.data?.filePath) reply.data.filePath = path.basename(reply.data.filePath)
  if (channel === 'backup:status' && reply.data?.localPath) reply.data.localPath = path.basename(reply.data.localPath)
  if (reply.data?.safety) reply.data.safety = path.basename(reply.data.safety)
  if (channel === 'waBroadcast:pickImage' && reply.data?.path) reply.data.path = inboxRef(reply.data.path)
  if (channel === 'app:info') reply.data.dataDir = 'Parivar cloud'
  return reply
}

/**
 * A tablet on shop Wi-Fi can lose the reply to a save that went through. The page
 * then repeats the call with the same request id, and gets the first answer
 * back instead of a second voucher.
 */
const answered = new Map()

async function call(m) {
  const user = userOf(m)
  const payload = m.body?.byteLength ? JSON.parse(Buffer.from(m.body.buffer, m.body.byteOffset, m.body.byteLength).toString('utf8')) : undefined
  const key = m.rid ? `${user.id}:${m.rid}` : null
  if (key && answered.has(key)) return answered.get(key)
  const work = session.run(user, () => perform(m, payload))
  if (key) {
    answered.set(key, work)
    const res = await work
    if (!res.wrote) answered.delete(key)
    else if (answered.size > 500) answered.delete(answered.keys().next().value)
    return res
  }
  return work
}

async function perform({ channel, file, base, uid }, payload) {
  const live = db.get()
  const before = version()
  const place = file ? null : answers.ask(session.get(), channel, payload)
  if (place?.text) return { text: place.text, v: before, wrote: false, ...place.more }
  const outbox = path.join(dir, 'outbox', crypto.randomBytes(16).toString('hex'))
  let reply
  try { reply = await run(channel, payload, { file, base, outbox }) } catch (e) { reply = { ok: false, error: e.message || String(e) } }
  const v = announce()
  const res = { reply, v, wrote: v !== before, keep: reply.ok && v === before && !NEVER_KEEP.test(channel) && !file }
  if (reply.ok) {
    const doc = db.get() === live && docOf(channel, payload, reply.data)
    if (doc) res.doc = `${doc.group}:${doc.id}:${stamp(live, doc.group, doc.id)}`
    // Changing your own password signs out every other device, not this one.
    if (channel === 'auth:changePassword') res.stamp = fingerprint(live.prepare('SELECT id, salt FROM app_user WHERE id=?').get(uid))
    if (fs.existsSync(outbox)) res.downloads = fs.readdirSync(outbox).map((name) => `${path.basename(outbox)}/${name}`)
  }
  if (res.keep && !res.downloads) {
    res.text = JSON.stringify(reply)
    place?.put(res.text, { keep: true, doc: res.doc })
  }
  return res
}

/**
 * What the first screen is about to ask for, answered inside the page itself, so
 * opening the app costs one trip to the server instead of a dozen.
 */
const today = () => require('../electron/calc.cjs').localISODate()
const FIRST_SCREEN = () => [
  ['auth:status'], ['app:edition'], ['auth:permissions'], ['company:read'], ['settings:all'],
  ['dashboard:summary'], ['dashboard:attention'], ['followups:summary'], ['dashboard:leakage'], ['dashboard:ageing'],
  ['backup:status'], ['metalRate:today'],
]
async function boot(m) {
  const user = userOf(m)
  const answers = await session.run(user, () => Promise.all(FIRST_SCREEN().map(async ([channel, payload]) => {
    const r = await perform({ channel, uid: user.id }, payload)
    const reply = r.reply ?? JSON.parse(r.text)
    return reply.ok ? { channel, payload, data: reply.data, keep: r.keep } : null
  })))
  return { reply: { v: version(), answers: answers.filter(Boolean) } }
}

const KINDS = {
  open: async (m) => { open(m.dir); return { reply: true } },
  owner: async (m) => ({ reply: setOwner(m) }),
  login: async (m) => ({ reply: await login(m) }),
  whoami: async (m) => ({ reply: userOf(m), v: version() }),
  boot,
  call,
  /** Refused while an offer is still going out; the pool asks again later. */
  close: async () => {
    if (db.get()?.prepare("SELECT 1 FROM wa_broadcast WHERE status='SENDING'").get()) return { reply: false }
    db.close()
    return { reply: true }
  },
}

parentPort.on('message', async (m) => {
  const started = performance.now()
  let out
  try {
    const { reply, text, ...rest } = await KINDS[m.kind](m)
    const body = encoder.encode(text ?? JSON.stringify(reply))
    out = { id: m.id, body, ...rest }
  } catch (e) {
    out = { id: m.id, error: e.message || String(e), signedOut: e instanceof SignedOut }
  }
  out.ms = performance.now() - started
  parentPort.postMessage(out, out.body ? [out.body.buffer] : [])
  if (m.kind === 'close' && !out.error && Buffer.from(out.body || []).toString() !== 'false') setImmediate(() => process.exit(0))
})
