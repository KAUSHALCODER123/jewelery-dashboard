const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

function bundle(file) {
  const result = buildSync({ entryPoints: [path.join(__dirname, '..', file)], bundle: true,
    platform: 'node', format: 'cjs', write: false, loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl' } })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

async function main() {
  const t = bundle('src/print/templates.ts')
  const printing = bundle('src/lib/printing.ts')
  const legacy = t.loadTemplateStore({ invoice_config: JSON.stringify({ footerNote: 'Existing design' }) })
  assert.equal(t.configForKind(legacy, 'service').footerNote, 'Existing design')
  assert.equal(t.configForKind(legacy, 'estimate').title, 'ESTIMATE')
  let store = legacy
  for (const kind of t.BILL_KINDS) {
    store = t.duplicateTemplate(store, 'default', kind.label)
    const template = store.templates.at(-1)
    template.config.title = `${kind.label} custom heading`
    template.config.footerNote = `Only ${kind.key}`
    template.config.showSignature = false
    store.assigned[kind.key] = template.id
  }
  store = t.loadTemplateStore({ invoice_templates: JSON.stringify(store) })
  assert.equal(new Set(Object.values(store.assigned)).size, 4)
  const deleted = t.removeTemplate(store, store.assigned.purchase)
  assert.equal(deleted.assigned.purchase, 'default')
  assert.equal(t.removeTemplate(legacy, 'default').templates.length, 1)
  const repaired = t.normalizeTemplateStore({ ...store, assigned: { service: 'missing' } })
  assert.equal(repaired.assigned.service, 'default')
  assert.equal(t.loadTemplateStore({ invoice_templates: '{', invoice_config: JSON.stringify({ title: 'Legacy' }) }).templates[0].config.title, 'Legacy')
  let settings = { invoice_templates: JSON.stringify(store), invoice_config: '{}' }
  let prefix = 'Service'
  const sale = () => ({ company: { name: 'Test shop' }, party: {}, amount_in_words: 'One hundred',
    pending_balance: 0, sale: { prefix, bill_no: `${prefix}1`, bill_date: '2026-10-01', items: [], urds: [], metals: [] } })
  const bill = { company: { name: 'Test shop' }, party: {}, pending_balance: 0,
    bill: { bill_no: 'OG1', invoice_no: 'P1', bill_date: '2026-10-01', invoice_date: '2026-10-01', items: [], urds: [] } }
  const printed = [], pdfs = []
  global.window = { api: { settings: { all: async () => settings },
    sale: { forPrint: async () => sale() }, purchase: { forPrint: async () => bill },
    urd: { forPrint: async () => bill }, print: { html: async (p) => printed.push(p), pdf: async (p) => pdfs.push(p) } } }
  for (const [kind, build, print, pdf] of [
    ['service', printing.buildInvoice, printing.printInvoice, printing.pdfInvoice],
    ['estimate', printing.buildInvoice, printing.printInvoice, printing.pdfInvoice],
    ['purchase', printing.buildPurchaseBill, printing.printPurchaseBill, printing.pdfPurchaseBill],
    ['oldgold', printing.buildUrdBill, printing.printUrdBill, printing.pdfUrdBill],
  ]) {
    prefix = kind === 'estimate' ? 'ESM' : 'Service'
    const result = await build(1)
    assert.ok(result.html.includes(`${t.BILL_KINDS.find((b) => b.key === kind).label} custom heading`), `${kind} custom title`)
    assert.ok(result.html.includes(`Only ${kind}`), `${kind} own footer`)
    assert.ok(!result.html.includes('<div class="sign">'), `${kind} signature toggle`)
    await print(1); await pdf(1)
    assert.equal(printed.at(-1).html, result.html)
    assert.equal(pdfs.at(-1).html, result.html)
  }
  assert.equal((await printing.getInvoiceConfig()).title, 'Service Bill custom heading')
  store.assigned.purchase = 'default'
  settings = { invoice_templates: JSON.stringify(store) }
  assert.ok((await printing.buildPurchaseBill(1)).html.includes('PURCHASE BILL'))
  console.log('PASS: legacy migration, persistence, assignments, deletion fallback, titles, print and PDF routing for all four bill types')
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
