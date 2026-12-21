/**
 * Parivar cloud server.
 *
 * The browser sends one POST per call. This thread only checks the cookie and
 * passes the bytes to that shop's worker; it never parses the books, so it stays
 * free however busy any one shop is.
 */
if (process.platform !== 'win32') process.env.TZ ||= 'Asia/Kolkata' // "today" is the shop's day, not the server's
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { promisify } = require('node:util')
const { pipeline } = require('node:stream/promises')
const { Transform } = require('node:stream')
const { openControl, LONGEST_MS } = require('./control.cjs')
const { Pool } = require('./pool.cjs')

const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip), scrypt = promisify(crypto.scrypt)
const MB = 1024 * 1024
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
}
const REF = /^\/download\/([a-f0-9]{32})\/([\w.\- %]{1,200})$/

class Refused extends Error { constructor(status, message) { super(message); this.status = status } }

/** Wrong passwords per address: 10 in 5 minutes, then wait. */
function createThrottle({ max = 10, windowMs = 5 * 60e3 } = {}) {
  const fails = new Map()
  const recent = (ip) => (fails.get(ip) || []).filter((t) => Date.now() - t < windowMs)
  const timer = setInterval(() => { for (const ip of fails.keys()) if (!recent(ip).length) fails.delete(ip) }, windowMs).unref()
  return {
    check: (ip) => { if (recent(ip).length >= max) throw new Refused(429, 'Too many wrong passwords. Wait 5 minutes and try again.') },
    fail: (ip) => fails.set(ip, [...recent(ip), Date.now()]),
    stop: () => clearInterval(timer),
  }
}

/** The built app, held in memory with its compressed copies. */
function loadSite(dir) {
  const site = new Map()
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, entry.name)
      if (entry.isDirectory()) { walk(file); continue }
      const raw = fs.readFileSync(file), type = TYPES[path.extname(entry.name)] || 'application/octet-stream'
      const squeeze = /text|javascript|json|svg|font\/ttf/.test(type)
      site.set('/' + path.relative(dir, file).split(path.sep).join('/'), {
        type, raw, etag: `"${crypto.createHash('sha1').update(raw).digest('base64url')}"`,
        br: squeeze ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10 } }) : null,
        gzip: squeeze ? zlib.gzipSync(raw, { level: 9 }) : null,
        // Vite puts a content hash in every name under assets/.
        cache: file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      })
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return site
}

function createServer({ dataDir, siteDir, secureCookies = true, trustProxy = false, pool: poolOptions = {} }) {
  const control = openControl(dataDir)
  const site = loadSite(siteDir)
  const throttle = createThrottle()
  const COOKIE = secureCookies ? '__Host-parivar' : 'parivar'
  const shopsDir = path.join(dataDir, 'shops')

  /* ── live updates: "this shop's books just moved to version v" ── */
  const watching = new Map() // shop id → Set of responses
  const latest = new Map()
  const tell = (shop, v) => {
    latest.set(shop, v)
    for (const res of watching.get(shop) || []) res.write(`data: ${v}\n\n`)
  }
  const pool = new Pool({ shopsDir, onVersion: tell, ...poolOptions })
  const heartbeat = setInterval(() => {
    for (const [shop, set] of watching) for (const res of set) res.write(`data: ${latest.get(shop) || ''}\n\n`)
  }, 15e3).unref()

  const HEADERS = {
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), serial=(self), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
      "font-src 'self' data:; connect-src 'self'; frame-src 'self'; media-src 'self' blob:; manifest-src 'self'; " +
      "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    ...(secureCookies ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  }

  const ipOf = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress
  const tokenOf = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1]
  const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`

  async function send(req, res, status, body, headers = {}) {
    const accepts = String(req.headers['accept-encoding'] || '')
    let buffer = Buffer.isBuffer(body) ? body : Buffer.from(body)
    if (buffer.length > 1400) {
      if (accepts.includes('br')) {
        buffer = await brotli(buffer, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }); headers['Content-Encoding'] = 'br'
      } else if (accepts.includes('gzip')) { buffer = await gzip(buffer, { level: 5 }); headers['Content-Encoding'] = 'gzip' }
    }
    res.writeHead(status, { ...HEADERS, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding, Cookie', 'Content-Length': buffer.length, ...headers })
    res.end(buffer)
  }
  const json = (req, res, status, value, headers) =>
    send(req, res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', ...headers })

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const parts = []
      let size = 0
      req.on('data', (d) => {
        size += d.length
        if (size > limit) { reject(new Refused(413, 'This is too large to send')); req.destroy() } else parts.push(d)
      })
      req.on('end', () => resolve(Buffer.concat(parts, size)))
      req.on('error', reject)
      req.on('aborted', () => reject(new Refused(400, 'The connection dropped')))
    })
  }

  /** The only place a request is tied to a shop: from the cookie, never from anything the page says. */
  function signedIn(req) {
    const s = control.session(tokenOf(req))
    if (!s) throw new Refused(401, 'Please sign in to continue')
    return s
  }
  const who = (s) => ({ uid: s.user_id, stamp: s.stamp })

  async function login(req, res) {
    const ip = ipOf(req)
    throttle.check(ip)
    let body
    try { body = JSON.parse((await readBody(req, 4096)).toString()) } catch (e) { throw e instanceof Refused ? e : new Refused(400, 'Could not read that sign-in') }
    const shop = control.shopByCode(body.shop)
    const wrong = () => { throttle.fail(ip); throw new Refused(401, 'Wrong shop code, username or password') }
    if (!shop) { await scrypt(String(body.password), 'nobody', 64); wrong() } // same time as a real check
    let result
    try {
      result = JSON.parse(Buffer.from((await pool.call(shop.id, { kind: 'login', username: body.username, password: body.password })).body).toString())
    } catch (e) {
      if (e.message === 'Invalid username or password') wrong()
      throttle.fail(ip)
      throw e
    }
    const old = control.session(tokenOf(req))
    if (old) control.signOut(old)
    const token = control.signIn({ shopId: shop.id, userId: result.uid, stamp: result.stamp })
    const boot = await pool.call(shop.id, { kind: 'boot', ...result })
    await send(req, res, 200, Buffer.from(boot.body), { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': cookie(token, LONGEST_MS / 1000) })
  }

  async function rpc(req, res, channel) {
    const s = signedIn(req)
    // Photos, logos and finished bills carry pictures; everything else is small.
    const roomy = /^(photo:add|company:save|settings:|counter:send|catalogue:|item:save|parked:|repairs:)/.test(channel)
    const body = await readBody(req, roomy ? 24 * MB : 4 * MB)
    // Its own memory, so it can be handed to the worker without a copy.
    const bytes = new Uint8Array(body)
    const m = await pool.call(s.shop_id, {
      kind: 'call', channel, body: bytes, ...who(s),
      rid: /^[\w-]{8,64}$/.exec(req.headers['x-request'] || '')?.[0],
      file: req.headers['x-file'], base: req.headers['x-base'],
    }, [bytes.buffer])
    if (m.stamp) control.restamp(s, m.stamp)
    await send(req, res, 200, Buffer.from(m.body.buffer, m.body.byteOffset, m.body.byteLength), {
      'Content-Type': 'application/json; charset=utf-8', 'X-Version': m.v, 'Server-Timing': `shop;dur=${m.ms.toFixed(2)}`,
      ...(m.keep ? { 'X-Keep': '1' } : {}), ...(m.doc ? { 'X-Doc': m.doc } : {}),
      ...(m.downloads ? { 'X-Downloads': encodeURI(JSON.stringify(m.downloads)) } : {}),
    })
  }

  async function upload(req, res, name) {
    const s = signedIn(req)
    const user = JSON.parse(Buffer.from((await pool.call(s.shop_id, { kind: 'whoami', ...who(s) })).body).toString())
    const clean = path.basename(String(name || 'file')).replace(/[^\w.\- ]+/g, '-').slice(-100).replace(/^\.+/, '') || 'file'
    // Only the owner restores a backup, so only the owner may send a big file.
    const limit = /\.db$/i.test(clean) && user.role === 'owner' ? 512 * MB : 16 * MB
    const id = crypto.randomBytes(16).toString('hex'), dir = path.join(shopsDir, s.shop_id, 'inbox', id)
    await fs.promises.mkdir(dir, { recursive: true })
    let size = 0
    const meter = new Transform({ transform(chunk, _e, next) { size += chunk.length; next(size > limit ? new Refused(413, 'That file is too large') : null, chunk) } })
    try { await pipeline(req, meter, fs.createWriteStream(path.join(dir, clean))) } catch (e) {
      await fs.promises.rm(dir, { recursive: true, force: true })
      throw e
    }
    await json(req, res, 200, { ref: `${id}/${clean}` })
  }

  async function download(req, res, [, id, encoded]) {
    const s = signedIn(req)
    await pool.call(s.shop_id, { kind: 'whoami', ...who(s) }) // still a live login?
    let name
    try { name = decodeURIComponent(encoded) } catch { throw new Refused(404, 'Not found') }
    if (!/^[\w\- ][\w.\- ]*$/.test(name)) throw new Refused(404, 'Not found')
    const file = path.join(shopsDir, s.shop_id, 'outbox', id, name)
    const stat = await fs.promises.stat(file).catch(() => { throw new Refused(404, 'This download has expired') })
    res.writeHead(200, { ...HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size, 'Content-Disposition': `attachment; filename="${name}"` })
    await pipeline(fs.createReadStream(file), res)
    await fs.promises.rm(path.dirname(file), { recursive: true, force: true })
  }

  async function events(req, res) {
    const s = signedIn(req)
    const { v } = await pool.call(s.shop_id, { kind: 'whoami', ...who(s) })
    let set = watching.get(s.shop_id)
    if (!set) watching.set(s.shop_id, set = new Set())
    if (set.size >= 200) throw new Refused(429, 'Too many screens are open')
    set.add(res)
    latest.set(s.shop_id, v)
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    res.write(`retry: 2000\ndata: ${v}\n\n`)
    res.on('close', () => { set.delete(res); if (!set.size) watching.delete(s.shop_id) })
  }

  /** The page, with the first screen's answers already in it for someone signed in. */
  async function page(req, res) {
    const html = site.get('/cloud.html')
    if (!html) throw new Refused(503, 'The app has not been built. Run: npm run build:cloud')
    const s = control.session(tokenOf(req))
    let boot = null
    if (s) {
      try { boot = Buffer.from((await pool.call(s.shop_id, { kind: 'boot', ...who(s) })).body).toString() } catch (e) {
        if (e.signedOut) control.signOut(s)
        else if (!e.fromShop) throw e
      }
    }
    if (!boot) {
      if (req.headers['if-none-match'] === html.etag) { res.writeHead(304, { ...HEADERS, ETag: html.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding, Cookie' }); return res.end() }
      return send(req, res, 200, html.raw, { 'Content-Type': html.type, 'Cache-Control': 'no-cache', ETag: html.etag })
    }
    const data = `<script type="application/json" id="boot">${boot.replace(/</g, '\\u003c')}</script>`
    await send(req, res, 200, html.raw.toString().replace('</head>', () => `${data}</head>`), { 'Content-Type': html.type })
  }

  function asset(req, res, file) {
    const accepts = String(req.headers['accept-encoding'] || '')
    const headers = { ...HEADERS, 'Content-Type': file.type, 'Cache-Control': file.cache, ETag: file.etag, Vary: 'Accept-Encoding' }
    if (req.headers['if-none-match'] === file.etag) { res.writeHead(304, headers); return res.end() }
    const encoding = file.br && accepts.includes('br') ? 'br' : file.gzip && accepts.includes('gzip') ? 'gzip' : null
    const body = encoding ? file[encoding] : file.raw
    res.writeHead(200, { ...headers, ...(encoding ? { 'Content-Encoding': encoding } : {}), 'Content-Length': body.length })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost')
    if (req.method === 'POST') {
      // Another website can make a browser post here with our cookie, but it
      // cannot add this header without our permission.
      if (req.headers['x-parivar'] !== '1') throw new Refused(403, 'Refused')
      if (url.pathname === '/login') return login(req, res)
      if (url.pathname === '/logout') {
        const s = control.session(tokenOf(req))
        if (s) control.signOut(s)
        return json(req, res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) })
      }
      if (url.pathname === '/upload') return upload(req, res, url.searchParams.get('name'))
      const channel = /^\/rpc\/([a-zA-Z]+:[a-zA-Z0-9]+)$/.exec(url.pathname)?.[1]
      if (channel) return rpc(req, res, channel)
      throw new Refused(404, 'Not found')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused(405, 'Not allowed')
    if (url.pathname === '/') return page(req, res)
    if (url.pathname === '/events') return events(req, res)
    if (url.pathname === '/healthz') return json(req, res, 200, { ok: true, open: pool.open.size })
    const wanted = REF.exec(url.pathname)
    if (wanted) return download(req, res, wanted)
    const file = url.pathname !== '/cloud.html' && site.get(url.pathname)
    if (file) return asset(req, res, file)
    throw new Refused(404, 'Not found')
  }

  const server = http.createServer(async (req, res) => {
    try { await route(req, res) } catch (e) {
      if (res.headersSent) return res.destroy()
      const status = e.status || (e.signedOut ? 401 : e.busy ? 503 : e.fromShop ? 400 : 500)
      if (status === 500) console.error('[server]', req.method, req.url?.split('?')[0], e)
      await json(req, res, status, { ok: false, error: status === 500 ? 'Something went wrong. Try again.' : e.message }).catch(() => res.destroy())
    }
  })
  server.keepAliveTimeout = 75e3
  server.requestTimeout = 10 * 60e3 // a full backup over shop broadband

  return {
    server, pool, control,
    async stop() {
      clearInterval(heartbeat); throttle.stop()
      for (const set of watching.values()) for (const res of set) res.end()
      await new Promise((r) => { server.close(r); server.closeIdleConnections() })
      await pool.stop()
      control.close()
    },
  }
}

/** Bills are dated by both JavaScript and SQLite; they have to agree on the time. */
function checkClock() {
  const Database = require('better-sqlite3'), probe = new Database(':memory:')
  const sql = probe.prepare("SELECT strftime('%Y-%m-%d %H', 'now', 'localtime')").pluck().get()
  probe.close()
  const d = new Date(), two = (n) => String(n).padStart(2, '0')
  const js = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}`
  if (sql !== js) throw new Error(`The time zone is not installed: JavaScript says ${js}, SQLite says ${sql}. Install tzdata.`)
}

module.exports = { createServer, checkClock }

if (require.main === module) {
  checkClock()
  if (!process.env.APP_SECRET) throw new Error('Set APP_SECRET to a long random value and keep it: it seals each shop’s WhatsApp token.')
  const app = createServer({
    dataDir: path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data')),
    siteDir: path.join(__dirname, '..', 'dist-cloud'),
    secureCookies: process.env.INSECURE_HTTP !== '1',
    trustProxy: process.env.TRUST_PROXY === '1',
    pool: { maxOpen: Number(process.env.MAX_OPEN_SHOPS) || 200 },
  })
  const port = Number(process.env.PORT) || 8080
  app.server.listen(port, () => console.log(`Parivar cloud is running on port ${port}`))
  let stopping = false
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (stopping) return
      stopping = true
      setTimeout(() => process.exit(1), 25e3).unref()
      app.stop().then(() => process.exit(0))
    })
  }
}
