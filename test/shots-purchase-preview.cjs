/** One-off: render a saved purchase bill to PNG so the layout can be eyeballed. */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { buildSync } = require('esbuild')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-purshot-'))
app.setPath('userData', path.join(dir, 'profile'))
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-purshotdb-'))
  require('../electron/db.cjs').open(tmp)
  const api = require('../electron/api.cjs')
  const bundle = path.join(dir, 'purchase.cjs')
  buildSync({ entryPoints: [path.join(__dirname, '../src/print/purchase.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle,
    loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent' })
  const { purchaseBillHtml } = require(bundle)

  api.company.save({ ...api.company.read(), name: 'Parivar Jewellers',
    address: '142 Laxmi Road, Pune 411002', phone: '020-2445 8890',
    gstin: '27ABCDE1234F1Z5', state: 'Maharashtra', bank_name: 'HDFC Bank',
    account_no: '50100123456789', branch: 'Laxmi Road', ifsc: 'HDFC0001234' })
  const G = (n) => api.itemGroup.list().find((g) => g.name === n)
  const bar = api.item.save({ name: 'Gold Bar', item_type_id: G('24K Gold').item_type_id,
    item_group_id: G('24K Gold').id, design_id: null, weight_mode: 'WEIGHT',
    stock_mode: 'TAG', uom: 'GRAM', hsn: '7113', image: '' })
  const orn = api.item.save({ name: 'Ornaments', item_type_id: G('22K Gold').item_type_id,
    item_group_id: G('22K Gold').id, design_id: null, weight_mode: 'WEIGHT',
    stock_mode: 'TAG', uom: 'GRAM', hsn: '7113', image: '' })
  const mani = api.item.save({ name: 'Mani', item_type_id: G('22K Gold').item_type_id,
    item_group_id: G('22K Gold').id, design_id: null, weight_mode: 'WEIGHT',
    stock_mode: 'LOOSE_WT', uom: 'GRAM', hsn: '7113', image: '' })
  const sup = api.party.save({ party_type: 'SUPPLIER', name: 'Mahavir Gold & Bullion',
    city: 'Mumbai', gstin: '27MAHAV5678G1Z2', mobile: '9820011223',
    address: 'Shop 14, Zari Bazar, Mumbai 400002', metals: [] })

  const cases = {
    'exchange': { head: { prefix: 'MI', invoice_date: '2026-09-08', party_id: sup,
        party_name: 'Mahavir Gold & Bullion', manual_no: 'MB/2026/4588', metal: 'Gold',
        is_credit: 1, gst_pct: 0, paid_amount: 0, paid_fine_wt: 20, paid_fine_rate: 6100,
        remark: 'Fine bar against ornaments, rate agreed on the phone' },
      items: [
        { direction: 'IN', item_id: orn, item_name: 'Ornaments', qty: 0, gross_wt: 300,
          stone_wt: 4, net_wt: 296, purity: 91.6, rate: 6000, wastage_pct: 2 },
        { item_id: bar, item_name: 'Gold Bar', qty: 0, gross_wt: 500, stone_wt: 0,
          net_wt: 500, purity: 99.5, rate: 6000, wastage_pct: 0 },
        { item_id: mani, item_name: 'Mani', qty: 0, gross_wt: 250, stone_wt: 0,
          net_wt: 250, purity: 0, rate: 45, wastage_pct: 0 },
        { direction: 'OUT', item_id: bar, item_name: 'Fine Bar', qty: 0, gross_wt: 280,
          stone_wt: 0, net_wt: 280, purity: 99.5, rate: 6000, wastage_pct: 0 },
      ] },
  }
  for (const [name, payload] of Object.entries(cases)) {
    const id = api.purchase.save(payload).id
    const html = purchaseBillHtml(api.purchase.forPrint({ id }), { paper: 'A4' })
    const w = new BrowserWindow({ show: false, width: 794, height: 1123,
      webPreferences: { sandbox: true, offscreen: true, backgroundThrottling: false } })
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 400))
    const img = await w.webContents.capturePage()
    const out = path.join(dir, `${name}.png`)
    fs.writeFileSync(out, img.toPNG())
    console.log(out)
    w.destroy()
  }
  app.exit(0)
}).catch((e) => { console.error(e); app.exit(1) })