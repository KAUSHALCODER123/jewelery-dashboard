import { DEFAULT_INVOICE_CONFIG, loadConfig, type InvoiceConfig } from './invoice'

/** Re-exported so a template's starting point is available wherever these are. */
export { DEFAULT_INVOICE_CONFIG }

/* ─────────────────────────── Bill templates ─────────────────────────────────
   A shop does not bill every kind of document the same way. A GST bill wants
   the bank block, the declaration and the full column set; an estimate for a
   customer still deciding wants a plain sheet; the old gold bill and the
   supplier's purchase bill each want their own wording and their own columns.

   So a template is a saved invoice design, and each kind of bill is pointed at
   one. Before this, every document shared the single `invoice_config` design.

   The bill kinds are exactly the documents this app prints a template for. A
   kind with no valid assignment falls back to the first saved template. A shop
   that only designs one template can use it for every kind of bill. */

export type BillKind = 'service' | 'estimate' | 'oldgold' | 'purchase'

export const BILL_KINDS: { key: BillKind; label: string; hint: string }[] = [
  { key: 'service', label: 'Service Bill', hint: 'The GST bill (Service series)' },
  { key: 'estimate', label: 'Estimate Bill', hint: 'A quotation (ESM series)' },
  { key: 'oldgold', label: 'Old Gold Bill', hint: 'Old gold bought on its own' },
  { key: 'purchase', label: 'Purchase Bill', hint: "The shop's copy of a supplier's bill" },
]

/** The template a sales bill uses, chosen by the series it was numbered from. */
export function kindForSalePrefix(prefix: string): BillKind {
  return String(prefix || '').toUpperCase() === 'ESM' ? 'estimate' : 'service'
}

export type Template = { id: string; name: string; config: InvoiceConfig }
export type TemplateStore = { templates: Template[]; assigned: Record<BillKind, string> }

export const SETTINGS_KEY = 'invoice_templates'
/** The single shared design that existed before templates, read to seed them. */
const LEGACY_KEY = 'invoice_config'

export const MAX_TEMPLATES = 40
export const BILL_TITLES: Record<BillKind, string> = {
  service: 'TAX INVOICE', estimate: 'ESTIMATE', oldgold: 'OLD GOLD PURCHASE', purchase: 'PURCHASE BILL',
}

/** A shared default design still needs the correct document heading. */
export function configForBill(config: InvoiceConfig, kind: BillKind): InvoiceConfig {
  return { ...config, title: !config.title?.trim() || config.title === DEFAULT_INVOICE_CONFIG.title
    ? BILL_TITLES[kind] : config.title }
}
const clampName = (n: any, fallback: string) => {
  const s = String(n ?? '').trim()
  return s ? s.slice(0, 60) : fallback
}

/** Short, readable and stable — the assignment map refers to templates by this. */
export function newTemplateId(existing: string[] = []) {
  let n = existing.length + 1
  let id = `tpl${n}`
  while (existing.includes(id)) { n++; id = `tpl${n}` }
  return id
}

/** An empty store, with one template already assigned to every kind of bill. */
export function defaultTemplateStore(): TemplateStore {
  const id = 'default'
  return {
    templates: [{ id, name: 'Default', config: { ...DEFAULT_INVOICE_CONFIG } }],
    assigned: {
      service: id, estimate: id, oldgold: id, purchase: id,
    },
  }
}

/**
 * The saved templates, repaired field by field.
 *
 * Every rule here protects a bill from printing wrongly: a template that lost
 * its accent would print the shop name in black, one with no columns would print
 * an empty table, and an assignment pointing at a template that no longer exists
 * would leave that kind of bill with nothing to print. Each is repaired rather
 * than thrown away, so one bad entry cannot cost the shop the rest.
 */
export function normalizeTemplateStore(raw: any): TemplateStore {
  const list = Array.isArray(raw?.templates) ? raw.templates : []
  const seen = new Set<string>()
  const templates: Template[] = []
  for (const t of list.slice(0, MAX_TEMPLATES)) {
    const id = String(t?.id || '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    templates.push({ id, name: clampName(t?.name, 'Template'), config: loadConfig(JSON.stringify(t?.config || {})) })
  }
  if (!templates.length) return defaultTemplateStore()

  const first = templates[0].id
  const assigned = {} as Record<BillKind, string>
  for (const b of BILL_KINDS) {
    // A kind pointed at a deleted template falls back to the first one, which is
    // always there.
    const want = String(raw?.assigned?.[b.key] || '')
    assigned[b.key] = seen.has(want) ? want : first
  }
  return { templates, assigned }
}

/**
 * Read the templates out of the saved settings.
 *
 * A shop upgrading from the single shared design has no `invoice_templates` yet,
 * so its existing design is adopted as one template used by every kind of bill.
 * That is exactly the layout those bills have been printing all along, so the
 * upgrade is invisible: no bill changes on the day it happens.
 */
export function loadTemplateStore(settings: Record<string, string | undefined>): TemplateStore {
  const raw = settings?.[SETTINGS_KEY]
  if (raw) {
    try {
      return normalizeTemplateStore(JSON.parse(raw))
    } catch {
      // A half-written or hand-edited value falls through to the legacy design
      // rather than resetting the shop to an empty template.
    }
  }
  const seeded = normalizeTemplateStore({
    templates: [{ id: 'default', name: 'Default', config: loadConfig(settings?.[LEGACY_KEY]) }],
  })
  return seeded
}

/** A copy of a template under a new name and id, for "start from this one". */
export function duplicateTemplate(store: TemplateStore, id: string, name: string): TemplateStore {
  const from = store.templates.find((t) => t.id === id)
  if (!from || store.templates.length >= MAX_TEMPLATES) return store
  const newId = newTemplateId(store.templates.map((t) => t.id))
  return {
    templates: [...store.templates, { id: newId, name: clampName(name, `${from.name} copy`), config: JSON.parse(JSON.stringify(from.config)) }],
    assigned: { ...store.assigned },
  }
}

/**
 * Remove a template. A kind that was using it falls back to the first remaining
 * template rather than being left unassigned, so no bill type can end up with
 * nothing to print.
 */
export function removeTemplate(store: TemplateStore, id: string): TemplateStore {
  if (store.templates.length <= 1) return store   // the last one stays
  const templates = store.templates.filter((t) => t.id !== id)
  if (templates.length === store.templates.length) return store
  const first = templates[0].id
  const assigned = { ...store.assigned }
  for (const b of BILL_KINDS) if (assigned[b.key] === id) assigned[b.key] = first
  return { templates, assigned }
}

/** The design a kind of bill prints with. */
export function configForKind(store: TemplateStore, kind: BillKind): InvoiceConfig {
  const id = store.assigned[kind]
  return configForBill((store.templates.find((t) => t.id === id) || store.templates[0]).config, kind)
}

/** How many kinds of bill use a template — shown before one is deleted. */
export function templateUseCount(store: TemplateStore, id: string) {
  return BILL_KINDS.filter((b) => store.assigned[b.key] === id).length
}
