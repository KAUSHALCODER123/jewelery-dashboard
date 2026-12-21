/**
 * Shops that are open right now, one worker thread each. A slow report in one
 * shop cannot hold up another, and a crash takes down one shop's thread, which
 * the next tap starts again.
 */
const { Worker } = require('node:worker_threads')
const path = require('node:path')

const RESTARTED = 'The server restarted while saving. Check whether it was saved before you try again.'

class Pool {
  constructor({ shopsDir, onVersion, maxOpen = 200, idleMs = 15 * 60e3, stuckMs = 120e3 }) {
    Object.assign(this, { shopsDir, onVersion, maxOpen, idleMs, stuckMs })
    this.open = new Map() // shop id → seat
    this.closing = new Map() // shop id → promise
    this.nextId = 1
    this.spare = this.#spawn()
    this.timer = setInterval(() => this.#tidy(), 15e3).unref()
  }

  #spawn() {
    const worker = new Worker(path.join(__dirname, 'shop-worker.cjs'), { resourceLimits: { maxOldGenerationSizeMb: 512 } })
    const seat = { worker, pending: new Map(), usedAt: Date.now(), shop: null, dead: false }
    worker.on('message', (m) => {
      if (m.type === 'version') return this.onVersion?.(seat.shop, m.v)
      const waiting = seat.pending.get(m.id)
      if (!waiting) return
      seat.pending.delete(m.id)
      if (m.error) waiting.reject(Object.assign(new Error(m.error), { signedOut: m.signedOut, fromShop: true }))
      else waiting.resolve(m)
    })
    worker.on('error', (e) => console.error('[shop]', seat.shop, e))
    worker.on('exit', () => {
      seat.dead = true
      if (this.open.get(seat.shop) === seat) this.open.delete(seat.shop)
      if (this.spare === seat) this.spare = null
      for (const w of seat.pending.values()) w.reject(Object.assign(new Error(RESTARTED), { fromShop: true }))
      seat.pending.clear()
    })
    return seat
  }

  #post(seat, message, transfer = []) {
    return new Promise((resolve, reject) => {
      if (seat.dead) return reject(new Error(RESTARTED))
      const id = this.nextId++
      seat.usedAt = Date.now()
      seat.pending.set(id, { resolve, reject, at: Date.now() })
      seat.worker.postMessage({ ...message, id }, transfer)
    })
  }

  async #seat(shop) {
    // Never two threads on one shop: wait for the old one to let go of the file.
    while (this.closing.has(shop)) await this.closing.get(shop)
    let seat = this.open.get(shop)
    if (!seat) {
      if (this.open.size >= this.maxOpen) this.#makeRoom()
      seat = this.spare && !this.spare.dead ? this.spare : this.#spawn()
      this.spare = null
      seat.shop = shop
      this.open.set(shop, seat)
      seat.ready = this.#post(seat, { kind: 'open', dir: path.join(this.shopsDir, shop) })
      seat.ready.then(() => { this.spare ||= this.#spawn() }, () => { void seat.worker.terminate() })
    }
    await seat.ready
    return seat
  }

  async call(shop, message, transfer) {
    return this.#post(await this.#seat(shop), message, transfer)
  }

  #makeRoom() {
    const idle = [...this.open.values()].filter((s) => !s.pending.size).sort((a, b) => a.usedAt - b.usedAt)[0]
    if (!idle) throw Object.assign(new Error('The server is busy. Try again in a minute.'), { busy: true })
    void this.close(idle.shop)
  }

  close(shop) {
    if (this.closing.has(shop)) return this.closing.get(shop)
    const seat = this.open.get(shop)
    if (!seat) return Promise.resolve()
    const gone = new Promise((r) => (seat.dead ? r() : seat.worker.once('exit', r)))
    const work = this.#post(seat, { kind: 'close' }).then((m) => {
      if (Buffer.from(m.body).toString() === 'false') return // still sending an offer
      return gone
    }, () => gone).finally(() => this.closing.delete(shop))
    this.closing.set(shop, work)
    return work
  }

  #tidy() {
    const now = Date.now()
    for (const [shop, seat] of this.open) {
      const oldest = Math.min(...[...seat.pending.values()].map((w) => w.at))
      if (now - oldest > this.stuckMs) {
        console.error('[shop] stuck, restarting', shop)
        void seat.worker.terminate()
      } else if (!seat.pending.size && now - seat.usedAt > this.idleMs) void this.close(shop)
    }
  }

  async stop() {
    clearInterval(this.timer)
    const spare = this.spare
    await Promise.allSettled([...this.open.keys()].map((shop) => this.close(shop)))
    if (spare && !spare.dead && !spare.shop) await spare.worker.terminate()
  }
}

module.exports = { Pool }
