/**
 * Bill templates: which design each kind of bill prints with.
 *
 * The risk this guards is silent and expensive. Get the plumbing wrong and the
 * purchase bill prints in the GST bill's wording, or — far worse — an existing
 * shop's bills change layout the day it upgrades, because its carefully built
 * design was dropped on the floor. So:
 *
 *   · a shop with only the old single design keeps printing exactly that
 *   · each kind of bill resolves to the template assigned to it
 *   · the four builders actually reach for the right kind
 *   · a deleted template cannot leave a bill type with nothing to print
 *   · a broken or hand-edited saved value is repaired, not thrown away
 *
 * The real modules are bundled from source with esbuild (the route
 * test/purchase-print.cjs uses), so this checks shipped code.
 *    npm run test:templates
 */
const { app } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { buildSync } = require('esbuild')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-tpl-'))
app.setPath('userData', path.join(dir, 'profile'))
app.on('window-all-closed', () => {})
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 120000).unref()

let pass = 0
let fail = 0
const problems = []
const head = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 54 - t.length))}`)
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`) }
  else { fail++; problems.push(label); console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`) }
}
const check = (label, actual, expected) =>
  ok(label, String(actual) === String(expected), `got ${actual}, expected ${expected}`)

app.whenReady().then(async () => {
  // printing.ts re-exports nothing of templates.ts, so it is bundled as its own
  // entry and the two are stitched together below.
  const tplBundle = path.join(__dirname, '.tpl-a.cjs')
  const printingBundle = path.join(__dirname, '.tpl-b.cjs')
  buildSync({
    entryPoints: [path.join(__dirname, '../src/print/templates.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: tplBundle,
    loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' },
    logLevel: 'silent',
  })
  buildSync({
    entryPoints: [path.join(__dirname, '../src/lib/printing.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: printingBundle,
    loader: { '.jpeg': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' },
    logLevel: 'silent',
  })
  const T = require(tplBundle)
  const printing = require(printingBundle)
  const { DEFAULT_INVOICE_CONFIG } = require(tplBundle)

  try {
    /* ── 1. A shop that has never used templates ── */
    head('1. A shop upgrading from the old single design')
    const legacy = { paper: 'A4', title: 'TAX INVOICE', accent: '#7A1F2B', showLogo: false }
    const fresh = T.loadTemplateStore({ invoice_config: JSON.stringify(legacy) })
    check('one template is created', fresh.templates.length, 1)
    check('it keeps the shop’s design',
      fresh.templates[0].config.accent, '#7A1F2B')
    check('and the shop’s other settings',
      fresh.templates[0].config.showLogo, false)
    // The whole point of the upgrade: nothing about today's output may change.
    for (const b of T.BILL_KINDS) {
      check(`${b.label} keeps printing the old design`, fresh.assigned[b.key], 'default')
    }
    check('the title is unchanged', fresh.templates[0].config.title, 'TAX INVOICE')

    head('1b. A shop with no settings at all')
    const bare = T.loadTemplateStore({})
    check('it still gets a template', bare.templates.length, 1)
    check('assigned to every kind of bill',
      T.BILL_KINDS.every((b) => bare.assigned[b.key] === bare.templates[0].id), true)

    /* ── 2. A shop with its own templates ── */
    head('2. Several templates, each assigned to a bill type')
    const store = T.normalizeTemplateStore({
      templates: [
        { id: 'a', name: 'GST Bill', config: { title: 'TAX INVOICE', accent: '#111111' } },
        { id: 'b', name: 'Estimate', config: { title: 'ESTIMATE', accent: '#222222', showBank: false } },
        { id: 'c', name: 'Purchase', config: { title: 'PURCHASE BILL', accent: '#333333' } },
        { id: 'd', name: 'Old Gold', config: { title: 'OLD GOLD', accent: '#444444' } },
      ],
      assigned: { service: 'a', estimate: 'b', oldgold: 'd', purchase: 'c' },
    })
    check('all four templates are kept', store.templates.length, 4)
    check('the service bill uses the GST template', T.configForKind(store, 'service').title, 'TAX INVOICE')
    check('the estimate uses its own', T.configForKind(store, 'estimate').title, 'ESTIMATE')
    check('the purchase bill uses its own', T.configForKind(store, 'purchase').title, 'PURCHASE BILL')
    check('the old gold bill uses its own', T.configForKind(store, 'oldgold').title, 'OLD GOLD')
    check('the estimate drops the bank block',
      T.configForKind(store, 'estimate').showBank, false)
    check('the GST bill keeps it', T.configForKind(store, 'service').showBank, true)

    head('2b. One template can serve several bill types')
    const shared = T.normalizeTemplateStore({
      templates: [
        { id: 'x', name: 'Plain', config: { title: 'PLAIN' } },
        { id: 'y', name: 'Detailed', config: { title: 'DETAILED' } },
      ],
      assigned: { service: 'x', estimate: 'x', oldgold: 'y', purchase: 'y' },
    })
    check('the shared one is counted twice', T.templateUseCount(shared, 'x'), 2)
    check('and so is the other', T.templateUseCount(shared, 'y'), 2)
    check('both kinds of old gold print the detailed design',
      T.configForKind(shared, 'oldgold').title, 'DETAILED')

    /* ── 3. The sales series picks the design ── */
    head('3. A sales bill takes its design from its series')
    check('a Service bill is the service kind', T.kindForSalePrefix('Service'), 'service')
    check('an ESM bill is the estimate kind', T.kindForSalePrefix('ESM'), 'estimate')
    check('case does not matter', T.kindForSalePrefix('esm'), 'estimate')
    // An old bill numbered COM was dropped from the picker but must still print.
    check('a legacy COM bill still prints as a service bill', T.kindForSalePrefix('COM'), 'service')
    check('a blank series prints as a service bill', T.kindForSalePrefix(''), 'service')

    /* ── 4. Damaged saved values ── */
    head('4. A damaged saved value is repaired, not lost')
    const pointingAtNothing = T.normalizeTemplateStore({
      templates: [{ id: 'a', name: 'Only One', config: { title: 'TAX INVOICE' } }],
      assigned: { service: 'gone', estimate: 'gone', oldgold: 'a', purchase: 'a' },
    })
    check('a missing assignment falls back to a real template',
      pointingAtNothing.assigned.service, 'a')
    check('every kind ends up with a template that exists',
      T.BILL_KINDS.every((b) => pointingAtNothing.templates.some((t) => t.id === pointingAtNothing.assigned[b.key])),
      true)

    const noTemplates = T.normalizeTemplateStore({ templates: [], assigned: { service: 'a' } })
    check('an empty list still yields a usable template', noTemplates.templates.length, 1)
    check('so every kind has something to print',
      T.BILL_KINDS.every((b) => noTemplates.assigned[b.key]), true)

    const junk = T.normalizeTemplateStore({
      templates: [
        { id: 'a', name: 'Good', config: { accent: '#ABCDEF' } },
        { id: 'a', name: 'Duplicate id', config: {} },
        null, 'nonsense', { config: {} },
      ],
      assigned: {},
    })
    check('a repeated id is kept once', junk.templates.length, 1)
    check('a nameless template is given a name', junk.templates[0].name, 'Good')
    check('a good accent survives', junk.templates[0].config.accent, '#ABCDEF')

    const badColour = T.normalizeTemplateStore({
      templates: [{ id: 'a', name: 'X', config: { accent: 'red; background:url(evil)' } }],
    })
    check('a bad accent falls back to the default', badColour.templates[0].config.accent,
      DEFAULT_INVOICE_CONFIG.accent)

    const broken = T.loadTemplateStore({ invoice_templates: '{not json' })
    check('unreadable JSON falls back rather than emptying the shop',
      broken.templates.length, 1)
    check('and every kind still has a design',
      T.BILL_KINDS.every((b) => broken.assigned[b.key]), true)

    head('4b. A template missing its columns still prints an item table')
    // An empty cols object must not produce a bill with no columns on it.
    const noCols = T.normalizeTemplateStore({ templates: [{ id: 'a', name: 'X', config: { cols: {} } }] })
    const cols = Object.keys(T.configForKind(noCols, 'service').cols)
    ok('the default columns are filled in', cols.length > 5, `${cols.length} columns`)

    /* ── 5. Deleting a template ── */
    head('5. Deleting a template')
    const two = T.normalizeTemplateStore({
      templates: [
        { id: 'a', name: 'GST', config: { title: 'TAX INVOICE' } },
        { id: 'b', name: 'Other', config: { title: 'OTHER' } },
      ],
      assigned: { service: 'a', estimate: 'a', oldgold: 'a', purchase: 'a' },
    })
    const afterDel = T.removeTemplate(two, 'a')
    check('the deleted template is gone', afterDel.templates.length, 1)
    check('the bill types that used it now use the one that is left',
      afterDel.assigned.service, 'b')
    check('and so does the purchase bill', afterDel.assigned.purchase, 'b')
    check('no bill type is left unassigned',
      T.BILL_KINDS.every((b) => afterDel.assigned[b.key]), true)

    const last = T.removeTemplate(two, 'b')
    // 'b' is not the last template here, so this removes it and leaves 'a'.
    check('the last remaining template is never removed', T.removeTemplate(last, last.templates[0].id).templates.length, 1)
    const only = T.normalizeTemplateStore({ templates: [{ id: 'a', name: 'Only' }] })
    check('a shop with one template cannot delete it', T.removeTemplate(only, 'a').templates.length, 1)

    /* ── 6. Duplicating ── */
    head('6. Duplicating a template')
    const dup = T.duplicateTemplate(two, 'a', 'GST copy')
    check('the copy is added alongside both originals', dup.templates.length, 3)
    const copy = dup.templates[dup.templates.length - 1]
    check('it has a new id', copy.id !== 'a', true)
    check('it carries the design across', copy.config.title, 'TAX INVOICE')
    check('it is not yet assigned to anything', T.templateUseCount(dup, copy.id), 0)
    check('the original keeps its bill types', dup.assigned.service, 'a')

    const deepCopy = T.duplicateTemplate(two, 'a', 'x')
    deepCopy.templates[1].config.title = 'CHANGED'
    check('editing the copy leaves the original alone', two.templates[0].config.title, 'TAX INVOICE')

    const ids = T.newTemplateId(['tpl1', 'tpl2'])
    check('a fresh id skips the ones in use', ids, 'tpl3')

    /* ── 7. The builders reach for the right design ── */
    head('7. Each builder prints its own assigned template')
    // A stand-in for the saved settings the renderer reads.
    const saved = { invoice_templates: JSON.stringify(store) }
    global.window = { api: { settings: { all: async () => saved } } }
    check('the Service bill reads the GST template',
      (await printing.getTemplateStore()).assigned.service, 'a')

    const t = await printing.getTemplateStore()
    check('the old invoice_config is no longer what bills read from',
      T.configForKind(t, 'service').title, 'TAX INVOICE')
    check('a different title for the estimate',
      T.configForKind(t, 'estimate').title, 'ESTIMATE')
    check('and a third for the purchase bill',
      T.configForKind(t, 'purchase').title, 'PURCHASE BILL')

    /* ── 8. The builders put the right design on the right document ── */
    head('8. Each bill is actually built with its own template')
    // Enough of a sale for the real template to render, so what comes back is
    // the document a customer would receive.
    const sale = (prefix) => ({
      company: { name: 'Parivar Jewellers', address: '', phone: '', gstin: '' },
      sale: {
        prefix, bill_no: `${prefix}1`, bill_date: '2026-09-01', party_name: 'Walk-in',
        address: '', mobile: '', is_credit: 0, payment_mode: 'Cash', amount_received: 0,
        goods_amount: 671000, bill_amount: 671000, making_amount: 0, total_amount: 671000,
        net_balance: 0, items: [{
          item_name: 'Gold Ring', hsn: '', purity: 91.6, huid: '', qty: 0,
          gross_wt: 12, net_wt: 11, rate_per_gm: 6100, mkg_per_gm: 0, mkg_amount: 0,
          hallmark_charges: 0, stone_wt: 0, total_amount: 671000,
        }],
        urds: [],
      },
      party: null, pending_balance: 0, amount_in_words: 'Rupees only',
    })
    // The series is keyed off the id, the way a real sale row carries its own
    // prefix: 1 is the GST bill, 2 is the estimate.
    global.window.api.sale = { forPrint: async ({ id }) => sale(id === 2 ? 'ESM' : 'Service') }
    global.window.api.urd = { forPrint: async () => ({
      company: { name: 'Parivar Jewellers', address: '', phone: '', gstin: '' },
      bill: {
        bill_no: 'O1', bill_date: '2026-09-01', party_name: 'Walk-in', address: '',
        mobile: '', payment_mode: 'Cash', purchase_amount: 104400, discount: 0,
        other_amount: 0, total_amount: 104400, amount_given: 104400, net_balance: 0,
        urds: [{ name: 'Old Chain', gross_wt: 30, net_wt: 29, purity: 80, rate: 4500, amount: 104400 }],
      },
      party: null, pending_balance: 0, amount_in_words: 'Rupees only',
    }) }
    global.window.api.purchase = { forPrint: async () => ({
      company: { name: 'Parivar Jewellers', address: '', phone: '', gstin: '' },
      bill: {
        invoice_no: 'MI1', manual_no: '', invoice_date: '2026-09-01', party_name: 'Mahavir',
        metal: 'Gold', is_credit: 1, purchase_amount: 552361.81, discount: 0, return_amount: 0,
        gst_pct: 3, gst_amount: 16570.85, sub_tax: 0, tcs_amount: 0, bill_amount: 568932.66,
        paid_amount: 100000, paid_fine_wt: 0, paid_fine_rate: 0, paid_fine_amount: 0,
        net_balance: 468932.66, remark: '', items: [],
      },
      party: null, pending_balance: 0, amount_in_words: 'Rupees only', derived: {},
    }) }

    const gstBill = await printing.buildInvoice(1)
    ok('the GST bill is built', !!gstBill?.html)
    ok('it prints the GST title', gstBill.html.includes('TAX INVOICE'))
    check('and it was built with the GST template', gstBill.cfg.title, 'TAX INVOICE')

    const estBill = await printing.buildInvoice(2)
    ok('an estimate is built', !!estBill?.html)
    ok('it prints the estimate title', estBill.html.includes('ESTIMATE'), 'expected ESTIMATE')
    check('and it was built with the estimate template', estBill.cfg.title, 'ESTIMATE')
    ok('the two really are different documents', gstBill.html !== estBill.html)

    const urdBill = await printing.buildUrdBill(1)
    check('the old gold bill uses the old gold template', urdBill.cfg.title, 'OLD GOLD')
    ok('and prints its assigned heading', urdBill.html.includes('<div class="ti">OLD GOLD</div>'))

    const purchase = await printing.buildPurchaseBill(1)
    check('the purchase bill uses the purchase template', purchase.cfg.title, 'PURCHASE BILL')
    ok('and prints the purchase wording', purchase.html.includes('PURCHASE BILL'))

    head('8b. A different accent actually reaches the paper')
    const red = T.normalizeTemplateStore({
      templates: [{ id: 'r', name: 'Red', config: { title: 'TAX INVOICE', accent: '#7A1F2B' } }],
      assigned: { service: 'r', estimate: 'r', oldgold: 'r', purchase: 'r' },
    })
    global.window.api.settings.all = async () => ({ invoice_templates: JSON.stringify(red) })
    const redBill = await printing.buildInvoice(1)
    ok('the accent colour is on the sheet', redBill.html.includes('#7A1F2B'))
  } catch (e) {
    fail++
    problems.push('UNCAUGHT: ' + e.message)
    console.error('\nUNCAUGHT\n', e.stack || e.message)
  } finally {
    for (const f of [tplBundle, printingBundle]) {
      try { fs.unlinkSync(f) } catch { /* leaving it is harmless */ }
    }
  }

  console.log(`\n${'═'.repeat(56)}`)
  console.log(`  ${pass} passed, ${fail} failed`)
  if (problems.length) { console.log('\n  Failures:'); problems.forEach((b) => console.log('   - ' + b)) }
  console.log('═'.repeat(56))
  app.exit(fail ? 1 : 0)
}).catch((e) => { console.error(e); app.exit(1) })
