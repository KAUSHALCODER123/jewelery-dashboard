/**
 * Extra demo-shop data for the "what's new" scenes, so every new screen has
 * something real on it: a birthday and an anniversary this week, a repair that
 * is ready to collect, product photos on the catalogue, and a printed bill that
 * carries the UPI QR and the Hindi labels.
 *
 * Runs after seed() and tradingHistory(), against the same throwaway shop.
 */
const fs = require('node:fs')
const path = require('node:path')

const ASSETS = path.join(__dirname, 'assets')

/** YYYY-MM-DD for today + n days; `year` replaces the year (for birthdays). */
function onDay(n, year) {
  const t = new Date()
  t.setDate(t.getDate() + n)
  year = year ?? t.getFullYear()
  const mm = String(t.getMonth() + 1).padStart(2, '0')
  const dd = String(t.getDate()).padStart(2, '0')
  return `${year}-${mm}-${dd}`
}

function photoDataUrl(file) {
  const full = path.join(ASSETS, file)
  if (!fs.existsSync(full)) return null
  return `data:image/jpeg;base64,${fs.readFileSync(full).toString('base64')}`
}

async function seedWhatsNew(api, S) {
  const db = require('../../electron/db.cjs').get()
  const photos = require('../../electron/photos.cjs')

  // Today's bhav board, entered the way the shop does each morning. Without it
  // the app (rightly) opens "Update today's rates" over every screen.
  const perGm = { '24K Gold': 7850, '22K Gold': 7200, '18K Gold': 5890, 'Silver': 96 }
  const rates = db.prepare('SELECT id, name FROM item_group').all()
    .filter((g) => perGm[g.name]).map((g) => ({ item_group_id: g.id, rate_per_gm: perGm[g.name] }))
  if (rates.length) api.metalRate.save({ rates })

  // The shared demo shop's GSTIN fails the checksum, which the GSTR-1 check
  // (rightly) flags first. Give the film a well-formed one.
  db.prepare("UPDATE company SET gstin='27ABCDE1234F1Z0' WHERE id=1").run()

  // Customers to wish this week. Birthdays and anniversaries keep their own
  // birth year; only the day has to fall in the window.
  db.prepare('UPDATE party SET birth_date=? WHERE id=?').run(onDay(0, 1988), S.customers.amit)
  db.prepare('UPDATE party SET anniversary=? WHERE id=?').run(onDay(2, 2012), S.customers.rekha)
  db.prepare("UPDATE party SET whatsapp=mobile WHERE id IN (?,?)").run(S.customers.amit, S.customers.rekha)

  // A repair that is ready to hand back, with its intake photo.
  const job = api.repairs.create({
    customer_id: S.customers.priya, customer_name: 'Priya Deshmukh',
    description: 'Gold necklace — broken hook', gross_wt: 18.25, net_wt: 18.25,
    requested_work: 'Replace hook and polish', estimate: 650, promised_date: onDay(1),
  })
  for (const to of ['ASSESSED', 'ASSIGNED', 'IN_PROGRESS', 'READY']) api.repairs.transition({ id: job.id, to, karigar_id: S.karagir })

  // Product photos on the items the catalogue shows first.
  const shots = [['ring', 'ring.jpg'], ['necklace', 'necklace.jpg'], ['bangle', 'bangles.jpg']]
  for (const [item, file] of shots) {
    const dataUrl = photoDataUrl(file)
    if (dataUrl && S.items[item]) await photos.add({ ownerType: 'item', ownerId: S.items[item], source: 'camera', dataUrl })
  }
  const repairPhoto = photoDataUrl('necklace.jpg')
  if (repairPhoto) await photos.add({ ownerType: 'repair', ownerId: job.id, source: 'camera', dataUrl: repairPhoto })

  // The most recent bill, so the print scene has a real invoice to print.
  S.latestSaleId = db.prepare('SELECT id FROM sale ORDER BY id DESC LIMIT 1').get()?.id ?? null
  return S
}

module.exports = { seedWhatsNew }
