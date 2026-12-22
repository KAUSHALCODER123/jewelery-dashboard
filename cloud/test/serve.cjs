/**
 * A real server with one shop made from a desktop database file, for tests that
 * run in Electron. Prints where it is, and stops when its input closes.
 *   node cloud/test/serve.cjs <parivar.db>
 */
const path = require('node:path')
const { start, PASSWORD } = require('./helper.cjs')
const { addShop } = require('../admin.cjs')
;(async () => {
  const s = await start({ shops: ['other'], siteDir: path.join(__dirname, '../../dist-cloud') })
  const shop = await addShop({ dataDir: s.dataDir, code: 'flows', name: 'Flows', password: PASSWORD, importFile: process.argv[2] })
  console.log(JSON.stringify({ url: s.url, dir: path.join(s.dataDir, 'shops', shop.id), code: 'flows', password: PASSWORD }))
  process.stdin.resume().on('end', async () => { await s.stop(); process.exit(0) })
})().catch((e) => { console.error(e); process.exit(1) })
