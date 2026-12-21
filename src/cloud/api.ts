/**
 * `window.api` for the hosted app: the same calls the desktop app makes, sent to
 * the server. The pages do not know the difference.
 *
 * Why it feels instant: the server says which answers can be kept, and an open
 * event stream says the moment anyone in the shop changes anything. While that
 * stream is alive and has reported no change, a repeated question is answered
 * from memory without touching the network. If the stream drops, nothing is
 * answered from memory.
 */
import { print, sms, email, whatsapp, saveText } from './device'

type Kept = { v: string; at: number; text: string }

const KEEP_MS = 60_000 // some answers also depend on the clock
const KEEP_MAX = 300
const kept = new Map<string, Kept>()
const stamps = new Map<string, string>() // "sale:12" → what it looked like when opened here

let version = ''
let heardAt = 0

const newer = (a: string, b: string) => {
  const [ae, an] = a.split('.').map(Number), [be, bn] = b.split('.').map(Number)
  return ae !== be ? ae > be : an > bn
}
function moveTo(v: string | null) {
  if (!v || (version && !newer(v, version))) return
  version = v
  window.dispatchEvent(new Event('parivar-shop-change')) // useLive() in lib/ui.tsx
}
const streamAlive = () => Date.now() - heardAt < 25_000

let stream: EventSource | null = null
function listen() {
  if (stream) return
  stream = new EventSource('/events')
  stream.onmessage = (e) => { heardAt = Date.now(); moveTo(e.data) }
  stream.onerror = () => {
    heardAt = 0
    // The browser retries a dropped line by itself, but gives up on a refusal.
    if (stream?.readyState === EventSource.CLOSED) { stream = null; window.setTimeout(() => { if (signedIn) listen() }, 5000) }
  }
}
let signedIn = false
function forget() {
  kept.clear(); first.clear(); stamps.clear()
  version = ''; heardAt = 0; signedIn = false
  stream?.close(); stream = null
}

const LOST = 'No connection to the server. Check the internet, then check whether it was saved before you try again.'

/** One request. A dropped line is retried with the same id, so a save can never happen twice. */
async function post(path: string, body: BodyInit | undefined, headers: Record<string, string> = {}) {
  const id = crypto.randomUUID()
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(path, { method: 'POST', body, headers: { 'x-parivar': '1', 'x-request': id, ...headers } })
    } catch {
      if (attempt === 3) throw new Error(LOST)
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt))
    }
  }
}

async function failure(res: Response) {
  const text = await res.json().then((j) => j.error, () => '')
  if (res.status === 401) return new Error('You are signed out. Open the app in another tab, sign in, then come back and press the button again.')
  return new Error(text || 'Something went wrong. Try again.')
}

async function upload(file: File) {
  const res = await post(`/upload?name=${encodeURIComponent(file.name)}`, file)
  if (!res.ok) throw await failure(res)
  return (await res.json()).ref as string
}

/** Null when the person closes the picker without choosing. */
function chooseFile(accept: string) {
  return new Promise<File | null>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = accept
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}

/** Calls that opened a "choose a file" window on the desktop. */
const PICKS: Record<string, { accept: string; when?: (p: any) => boolean; none: any }> = {
  'photo:add': { accept: 'image/jpeg,image/png,image/webp', when: (p) => p?.source === 'file', none: null },
  'waBroadcast:pickImage': { accept: 'image/jpeg,image/png', none: null },
  'backup:inspect': { accept: '.db', none: { ok: false, cancelled: true } },
}

async function request(channel: string, payload: any, key: string) {
  const headers: Record<string, string> = {}
  const pick = PICKS[channel]
  if (pick && (!pick.when || pick.when(payload))) {
    const file = await chooseFile(pick.accept)
    if (!file) return pick.none
    headers['x-file'] = await upload(file)
  }
  const [group, method] = channel.split(':')
  const doc = method === 'save' ? payload?.head?.id ?? payload?.id : null
  const base = doc && stamps.get(`${group}:${doc}`)
  if (base) headers['x-base'] = base

  const res = await post(`/rpc/${channel}`, payload === undefined ? undefined : JSON.stringify(payload), headers)
  if (!res.ok) throw await failure(res)
  const text = await res.text()
  const v = res.headers.get('x-version')
  const reply = JSON.parse(text)
  if (!reply.ok) { moveTo(v); throw new Error(reply.error || 'Operation failed') }

  const stamp = res.headers.get('x-doc')?.split(':')
  if (stamp) stamps.set(`${stamp[0]}:${stamp[1]}`, stamp[2])
  if (v && res.headers.get('x-keep')) keep(key, v, text)
  // After the kept answer is stored, so a listener that asks again finds it.
  moveTo(v)

  const files = res.headers.get('x-downloads')
  if (files) for (const f of JSON.parse(decodeURI(files))) download(f)
  if ((channel === 'backup:restore' || channel === 'backup:clearEntries') && reply.data?.ok) window.setTimeout(() => location.reload(), 2500)
  return reply.data
}

function keep(key: string, v: string, text: string) {
  if (text.length > 4_000_000) return
  kept.delete(key)
  kept.set(key, { v, at: Date.now(), text })
  if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!)
}

function download(ref: string) {
  const a = document.createElement('a')
  a.href = `/download/${ref.split('/').map(encodeURIComponent).join('/')}`
  a.download = ''
  document.body.append(a); a.click(); a.remove()
}

/** Desktop calls with no server half: what this device does itself. */
const LOCAL: Record<string, (p: any) => any> = {
  'print:html': print,
  // The browser's own print window saves a PDF; the name becomes the file name.
  'print:pdf': (p) => print({ html: p.html, title: p.suggestedName?.replace(/\.pdf$/i, ''), here: true }),
  'print:pdfFile': (p) => ({ ok: true, filePath: p.fileName }),
  'file:saveText': saveText,
  'file:reveal': () => ({ ok: false }),
  'send:whatsapp': whatsapp,
  'send:whatsappFile': whatsapp,
  'send:sms': sms,
  'send:email': email,
  'rawPrint:printers': () => [],
}

/** Answers the server wrote into the page. Each is used once, for the first screen. */
const first = new Map<string, any>()

export async function call(channel: string, payload?: any): Promise<any> {
  if (LOCAL[channel]) return LOCAL[channel](payload)
  if (channel === 'auth:login') {
    const res = await post('/login', JSON.stringify(payload))
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not sign in')
    forget(); begin(await res.json())
    return (await call('auth:status')).user
  }
  if (channel === 'auth:logout') { await post('/logout', undefined); forget(); return true }
  if (!signedIn) {
    if (channel === 'auth:status') return { user: null, userCount: 1, defaultPassword: false }
    if (channel === 'app:edition') return { edition: 'pro' }
  }

  const key = `${channel} ${JSON.stringify(payload ?? null)}`
  if (first.has(key)) { const data = first.get(key); first.delete(key); return data }
  const have = kept.get(key)
  if (have && have.v === version && streamAlive() && Date.now() - have.at < KEEP_MS) return JSON.parse(have.text).data
  return request(channel, payload, key)
}

/** Signed in: take in the first screen's answers and start listening for changes. */
function begin(boot: { v: string; answers: { channel: string; payload?: any; data: any; keep: boolean }[] }) {
  signedIn = true
  version = boot.v
  for (const a of boot.answers) {
    const key = `${a.channel} ${JSON.stringify(a.payload ?? null)}`
    first.set(key, a.data)
    if (a.keep) keep(key, boot.v, JSON.stringify({ ok: true, data: a.data }))
  }
  // Whatever the first screen did not use is stale soon after.
  window.setTimeout(() => first.clear(), 5000)
  listen()
}

const el = document.getElementById('boot')
if (el) { begin(JSON.parse(el.textContent!)); el.remove() }

;(window as any).api = new Proxy({ cloud: true } as any, {
  get: (known, group: string) => known[group] ??= new Proxy({}, {
    get: (methods: any, method: string) => methods[method] ??= (payload?: any) => call(`${group}:${method}`, payload),
  }),
})
