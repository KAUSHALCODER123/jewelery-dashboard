const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto')
process.env.APP_SECRET ||= 'test-secret'
const { createServer } = require('../server.cjs')
const { addShop } = require('../admin.cjs')

const PASSWORD = 'gold-shop-1'

/** One browser: its own cookie, talking to the server the way src/cloud/api.ts does. */
class Browser {
  constructor(url) { this.url = url; this.cookie = '' }
  async post(p, body, headers = {}) {
    const res = await fetch(this.url + p, { method: 'POST', body, headers: { 'x-parivar': '1', cookie: this.cookie, ...headers } })
    const set = res.headers.get('set-cookie')
    if (set) this.cookie = set.split(';')[0]
    return res
  }
  get(p, headers = {}) { return fetch(this.url + p, { headers: { cookie: this.cookie, ...headers } }) }
  async login(shop, username = 'admin', password = PASSWORD) {
    const res = await this.post('/login', JSON.stringify({ shop, username, password }))
    if (!res.ok) throw Object.assign(new Error((await res.json()).error), { status: res.status })
    return res.json()
  }
  /** The whole response, for headers. */
  async raw(channel, payload, headers) {
    const res = await this.post(`/rpc/${channel}`, payload === undefined ? undefined : JSON.stringify(payload), headers)
    return { status: res.status, headers: res.headers, ...(await res.json()) }
  }
  async call(channel, payload, headers) {
    const r = await this.raw(channel, payload, headers)
    if (!r.ok) throw Object.assign(new Error(r.error), { status: r.status })
    return r.data
  }
  async upload(name, bytes) {
    const res = await this.post(`/upload?name=${encodeURIComponent(name)}`, bytes)
    const body = await res.json()
    if (!res.ok) throw Object.assign(new Error(body.error), { status: res.status })
    return body.ref
  }
}

async function start({ shops = ['alpha', 'beta'], siteDir = path.join(__dirname, 'site'), ...options } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-cloud-'))
  const made = {}
  for (const code of shops) made[code] = await addShop({ dataDir, code, name: `${code} Jewellers`, password: PASSWORD })
  const app = createServer({ dataDir, siteDir, secureCookies: false, ...options })
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${app.server.address().port}`
  return {
    app, url, dataDir, shops: made, browser: () => new Browser(url),
    async stop() { await app.stop(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) },
  }
}

/** A gold item with `n` tagged pieces to sell. */
async function stock(b, prefix, n) {
  const group = (await b.call('itemGroup:list')).find((g) => g.name === '22K Gold')
  const name = `Ring ${prefix}`
  await b.call('item:save', { name, item_type_id: group.item_type_id, item_group_id: group.id, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', design_id: null, image: '' })
  const item_id = (await b.call('item:list')).find((i) => i.name === name).id
  await b.call('tagStock:saveBatch', { itemId: item_id, rows: Array.from({ length: n }, (_, i) => ({ tag: `${prefix}${i + 1}`, qty: 1, gross_wt: 10, net_wt: 10, purity: 92 })) })
  return b.call('tagStock:list', { status: 'IN_STOCK' }).then((t) => t.filter((x) => x.tag.startsWith(prefix)).sort((a, z) => a.id - z.id))
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const bill = (tag, extra = {}) => ({
  head: { prefix: 'Service', bill_date: today(), party_name: 'Counter', gst_pct: 3, payment_mode: 'Cash', is_credit: 0, client_key: crypto.randomUUID(), ...extra },
  items: [{ tag_stock_id: tag.id, tag: tag.tag, item_id: tag.item_id, item_name: 'Ring', qty: 1, gross_wt: 10, net_wt: 10, purity: 92, rate_per_gm: 7000, mkg_per_gm: 100 }],
  urds: [], metals: [], payments: [],
})

module.exports = { start, stock, bill, today, Browser, PASSWORD }
