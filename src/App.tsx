import { RateStrip } from './lib/RateStrip'
import { useListNavigation } from './lib/listNavigation'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon, Logo } from './lib/icons'
import { ScaleProvider } from './lib/scale'
import { Loading, useAsync } from './lib/ui'
import { dmy, todayISO } from './lib/format'
import Login from './pages/Login'

/** Each screen is its own file, fetched the first time it is needed. */
const pages: (() => Promise<unknown>)[] = []
function page<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) {
  pages.push(load)
  return React.lazy(load)
}
const Dashboard = page(() => import('./pages/Dashboard'))
const Items = page(() => import('./pages/Items'))
const TagStock = page(() => import('./pages/TagStock'))
const Parties = page(() => import('./pages/Parties'))
const SalesList = page(() => import('./pages/SalesList'))
const Returns = page(() => import('./pages/Returns'))
const OldGold = page(() => import('./pages/OldGold'))
const OldGoldReport = page(() => import('./pages/OldGoldReport'))
const SalesInvoice = page(() => import('./pages/SalesInvoice'))
const Purchase = page(() => import('./pages/Purchase'))
const Receipts = page(() => import('./pages/Receipts'))
const Orders = page(() => import('./pages/Orders'))
const PreOrders = page(() => import('./pages/PreOrders'))
const Refining = page(() => import('./pages/Refining'))
const StockReport = page(() => import('./pages/StockReport'))
const StockCheck = page(() => import('./pages/StockCheck'))
const DayBook = page(() => import('./pages/DayBook'))
const DailyClosing = page(() => import('./pages/DailyClosing'))
const Ledger = page(() => import('./pages/Ledger'))
const Outstanding = page(() => import('./pages/Outstanding'))
const AccountBooks = page(() => import('./pages/AccountBooks'))
const Registers = page(() => import('./pages/Registers'))
const GstReports = page(() => import('./pages/GstReports'))
const MisReports = page(() => import('./pages/MisReports'))
const Branches = page(() => import('./pages/Branches'))
const Changeover = page(() => import('./pages/Changeover'))
const Settings = page(() => import('./pages/Settings'))
const SendOffer = page(() => import('./pages/SendOffer'))
const Schemes = page(() => import('./pages/Schemes'))
const Repairs = page(() => import('./pages/Repairs'))
const ReservationsMemos = page(() => import('./pages/ReservationsMemos'))
const SellerGoods = page(() => import('./pages/SellerGoods'))
const Hallmarking = page(() => import('./pages/Hallmarking'))
const CustomerSummary = page(() => import('./pages/CustomerSummary'))
const Catalogue = page(() => import('./pages/Catalogue'))
const GoldLoans = page(() => import('./pages/GoldLoans'))
const StaffPayroll = page(() => import('./pages/StaffPayroll'))
const FollowUps = page(() => import('./pages/FollowUps'))
const ActivityLog = page(() => import('./pages/ActivityLog'))
const CounterPrinting = React.lazy(() => import('./cloud/CounterPrinting'))


export type Route = { name: string; params?: any }

const NAV: { group: string; items: { key: string; label: string; icon: any; kbd?: string }[] }[] = [
  {
    group: 'Overview',
    items: [
      { key: 'dashboard', label: 'Dashboard', icon: Icon.dashboard },
      { key: 'followups', label: 'Follow-ups', icon: Icon.whatsapp },
      { key: 'closing', label: 'Daily Closing', icon: Icon.chart },
    ],
  },
  {
    group: 'Transactions',
    items: [
      { key: 'sales.new', label: 'Sales Invoice', icon: Icon.invoice, kbd: 'F2' },
      { key: 'sales', label: 'Sales Register', icon: Icon.book },
      { key: 'returns', label: 'Returns', icon: Icon.back },
      { key: 'oldgold', label: 'Old Gold Purchase', icon: Icon.refine },
      { key: 'purchase', label: 'Purchase', icon: Icon.cart, kbd: 'F3' },
      { key: 'receipts', label: 'Receipts', icon: Icon.receipt, kbd: 'F4' },
      { key: 'orders', label: 'Orders', icon: Icon.order, kbd: 'F5' },
      { key: 'preorders', label: 'Pre-orders', icon: Icon.bookmark },
      { key: 'refining', label: 'Refining', icon: Icon.refine, kbd: 'F9' },
      { key: 'schemes', label: 'Gold Scheme', icon: Icon.gem },
      { key: 'gold-loans', label: 'Gold Loans', icon: Icon.balance },
    ],
  },
  {
    group: 'Inventory',
    items: [
      { key: 'stock', label: 'Stock Report', icon: Icon.stock },
      { key: 'stockcheck', label: 'Stock Verification', icon: Icon.check },
      { key: 'seller-goods', label: "Sellers' Goods", icon: Icon.order },
      { key: 'reservations', label: 'Reservations / Memos', icon: Icon.bookmark },
      { key: 'repairs', label: 'Repairs', icon: Icon.wrench },
      { key: 'hallmarking', label: 'Hallmarking', icon: Icon.stamp },
      { key: 'catalogue', label: 'Catalogue', icon: Icon.folder },
    ],
  },
  {
    group: 'Masters',
    items: [
      { key: 'items', label: 'Item Creation', icon: Icon.item, kbd: 'F6' },
      { key: 'tags', label: 'Tag & Barcode', icon: Icon.tag, kbd: 'F7' },
      { key: 'customers', label: 'Customers', icon: Icon.users, kbd: 'F8' },
      { key: 'send-offer', label: 'Send Offer', icon: Icon.users },
      { key: 'suppliers', label: 'Suppliers', icon: Icon.users },
      { key: 'staff', label: 'Staff & Payroll', icon: Icon.users },
    ],
  },
  {
    group: 'Reports',
    items: [
      { key: 'daybook', label: 'Day Book', icon: Icon.chart },
      { key: 'oldgold.report', label: 'Old Gold Report', icon: Icon.refine },
      { key: 'ledger', label: 'Ledger / Khata', icon: Icon.ledger },
      { key: 'outstanding', label: 'Outstanding', icon: Icon.users },
      { key: 'books', label: 'Accounting Books', icon: Icon.balance },
      { key: 'registers', label: 'Cash Book & Registers', icon: Icon.book },
      { key: 'sales-register', label: 'Sales Register', icon: Icon.book },
      { key: 'gst', label: 'GST Reports', icon: Icon.receipt },
      { key: 'mis', label: 'MIS & Scheme Reports', icon: Icon.report },
      { key: 'activity', label: 'Activity History', icon: Icon.history },
      { key: 'branches', label: 'Branches & Transfer', icon: Icon.stock },
      { key: 'changeover', label: 'Changeover Check', icon: Icon.check },
    ],
  },
  {
    group: 'System',
    items: [{ key: 'settings', label: 'Settings', icon: Icon.gear }],
  },
]

const TITLES: Record<string, { title: string; sub?: string }> = {
  dashboard: { title: 'Dashboard' },
  followups: { title: 'Follow-ups', sub: 'Dues, birthdays, anniversaries, schemes, orders, repairs & approval memos' },
  closing: { title: 'Daily Closing', sub: 'Cash count, settlement matching, day lock' },
  'sales.new': { title: 'Sales Invoice', sub: 'Create a new bill' },
  sales: { title: 'Sales Register' },
  oldgold: { title: 'Old Gold Purchase', sub: 'Buying old gold from a customer, with no sale against it' },
  'oldgold.report': { title: 'Old Gold Report', sub: 'Every gram of old gold taken in — on sale bills and old gold bills' },
  purchase: { title: 'Purchase Invoice' },
  receipts: { title: 'Receipts & Payments' },
  orders: { title: 'Order Booking', sub: 'Karagir orders' },
  preorders: { title: 'Pre-orders', sub: 'Advance booking, demo bill, WhatsApp follow-ups, bill on pick-up' },
  refining: { title: 'Refining', sub: 'Metal sent out and received back' },
  schemes: { title: 'Gold Saving Scheme', sub: 'Monthly savings plans' },
  'gold-loans': { title: 'Gold Loans', sub: 'Pledge gold, disburse funds, track interest and repayments' },
  staff: { title: 'Staff & Payroll', sub: 'Attendance, monthly salary and employee records' },
  stockcheck: { title: 'Stock Verification', sub: 'Scan every piece — red is missing' },
  items: { title: 'Item Creation', sub: 'Item master' },
  tags: { title: 'Tag & Barcode', sub: 'Tagged stock entry' },
  customers: { title: 'Customers', sub: 'CRM' },
  'send-offer': { title: 'Send Offer' },
  suppliers: { title: 'Suppliers' },
  stock: { title: 'Stock Report' },
  daybook: { title: 'Day Book' },
  ledger: { title: 'Ledger / Khata' },
  outstanding: { title: 'Outstanding', sub: 'Debtors & creditors — money and by weight' },
  books: { title: 'Accounting Books', sub: 'Trial Balance · P&L · Balance Sheet' },
  'sales-register': { title: 'Sales Register' },
  registers: { title: 'Cash Book & Registers', sub: 'Cash/Bank Book · Journal · Sales & Purchase books' },
  gst: { title: 'GST Reports', sub: 'GSTR-1 · GSTR-2 · GSTR-3B · HSN · TCS/TDS' },
  changeover: { title: 'Changeover Check', sub: 'Your old books against this one — run both before you switch' },
  branches: { title: 'Branches & Transfer', sub: 'Where the stock is, and moving it between shops' },
  mis: { title: 'MIS & Scheme Reports', sub: 'Non-moving · quiet customers · top sellers · purity profit · gold scheme' },
  activity: { title: 'Activity History', sub: 'Read-only audit log of edits, deletes, overrides and logins' },
  repairs: { title: 'Repairs', sub: 'Customer articles — intake, assess, assign, deliver' },
  'seller-goods': { title: "Sellers' Goods", sub: 'Pieces other jewellers take to sell — what is with them, sold, returned and due' },
  reservations: { title: 'Reservations & Memos', sub: 'Customer holds, approval stock, supplier memo' },
  hallmarking: { title: 'Hallmarking', sub: 'Batch dispatch, receive, HUID, compliance' },
  catalogue: { title: 'Catalogue', sub: 'Categories, aliases, merge, import' },
  customer: { title: 'Customer Summary', sub: 'Dues, metal, open orders, repairs and every bill in one place' },
  settings: { title: 'Settings' },
}

export default function App() {
  useListNavigation()
  const [user, setUser] = useState<any>(null)
  const [checking, setChecking] = useState(true)
  const [edition, setEdition] = useState<'pro' | 'free'>('free')
  useEffect(() => { window.api.app.edition().then(i => setEdition(i.edition)).catch(() => {}) }, [user])
  const [perms, setPerms] = useState<any>({})
  const [route, setRoute] = useState<Route>({ name: 'dashboard' })
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 1100)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // Read the theme from localStorage, not the database — the login screen renders
  // before anyone is signed in, and every database channel requires a session.
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (localStorage.getItem('theme') === 'dark' ? 'dark' : 'light')
  )

  // The main process is the source of truth for who is signed in — ask it, don't
  // trust anything cached in the renderer.
  useEffect(() => {
    window.api.auth.status()
      .then((s: any) => setUser(s.defaultPassword ? null : (s.user ?? null)))
      .catch(() => setUser(null))
      .finally(() => setChecking(false))
  }, [])

  useEffect(() => {
    if (!user) { setPerms({}); return }
    window.api.auth.permissions().then(setPerms).catch(() => setPerms({}))
  }, [user])

  // Once signed in, fetch the other screens while the shop is reading this one,
  // so opening any of them is instant.
  useEffect(() => {
    if (!user) return
    const timer = window.setTimeout(async () => {
      for (const load of pages) await load().catch(() => {})
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [user])

  const { data: company } = useAsync(
    async () => (user ? window.api.company.read() : null), [user]
  )

  const go = useCallback((name: string, params?: any) => {
    setRoute({ name, params })
    setPaletteOpen(false)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  // Once signed in, reconcile with the stored preference on this machine.
  useEffect(() => {
    if (!user) return
    window.api.settings.all()
      .then((s: any) => {
        if (s.theme === 'dark' || s.theme === 'light') {
          setTheme(s.theme)
          localStorage.setItem('theme', s.theme)
        }
      })
      .catch(() => {})
  }, [user])

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    localStorage.setItem('theme', next)
    window.api.settings.set({ key: 'theme', value: next }).catch(() => {})
  }

  // Global shortcuts — the demo software was keyboard-first; keep that.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setPaletteOpen((v) => !v); return
      }
      if (e.target instanceof HTMLElement &&
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) && e.key !== 'Escape') return
      const map: Record<string, string> = {
        F2: 'sales.new', F3: 'purchase', F4: 'receipts', F5: 'orders',
        F6: 'items', F7: 'tags', F8: 'customers', F9: 'refining',
      }
      if (map[e.key]) { e.preventDefault(); go(map[e.key]) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [go])

  const meta = TITLES[route.name] ?? { title: route.name }

  if (checking) {
    return (
      <div style={{ height: '100vh', display: 'grid', placeItems: 'center' }}>
        <span className="spinner" style={{ width: 26, height: 26 }} />
      </div>
    )
  }

  if (!user) {
    return <Login edition={edition} onSignedIn={(u) => { setUser(u); setRoute({ name: 'dashboard' }) }} />
  }

  return (
    <ScaleProvider>
    <div className="shell" data-collapsed={collapsed}>
      <aside className="sidebar">
        <div className="brand">
          <Logo size={collapsed ? 32 : 44} />
          <div className="brand-text">
            Parivar {edition === 'pro' && <span className="badge badge-gold">Pro</span>}
            <small>JEWELLERS</small>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((g) => (
            <div key={g.group}>
              <div className="nav-group-label">{g.group}</div>
              {g.items.filter((it) => it.key !== 'send-offer' || (edition === 'pro' && ['owner', 'manager'].includes(user.role))).filter((it) => it.key === 'sales-register' ? !perms.view_financials : perms.view_financials || !['ledger', 'books', 'registers', 'mis', 'activity', 'changeover', 'daybook', 'oldgold.report', 'outstanding', 'gst'].includes(it.key)).map((it) => {
                const I = it.icon
                const active =
                  route.name === it.key ||
                  (it.key === 'customers' && route.name === 'customers') ||
                  (it.key === 'sales' && route.name === 'sales.view')
                return (
                  <button
                    key={it.key}
                    className="nav-item"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => go(it.key)}
                    title={it.label}
                  >
                    <I />
                    <span>{it.label}</span>
                    {it.kbd && <span className="nav-kbd">{it.kbd}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => setCollapsed((c) => !c)}
            aria-label="Toggle sidebar"
          >
            <Icon.menu />
          </button>
          <div>
            <div className="page-title">{meta.title}</div>
            {meta.sub && <div className="page-sub">{meta.sub}</div>}
          </div>

          <button className="search-trigger" onClick={() => setPaletteOpen(true)}>
            <Icon.search width={15} height={15} />
            Search or jump to…
            <kbd>Ctrl K</kbd>
          </button>

          <div className="row" style={{ gap: 6 }}>
            <div style={{ textAlign: 'right', marginRight: 2 }}>
              <div className="small strong">{company?.name || 'Demo'}</div>
              <div className="small muted">{dmy(todayISO())}</div>
            </div>
            <button
              className="btn btn-ghost btn-icon btn-sm"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              title={theme === 'light' ? 'Dark mode' : 'Light mode'}
            >
              {theme === 'light' ? <Icon.moon /> : <Icon.sun />}
            </button>
            {window.api.cloud && <React.Suspense fallback={null}><CounterPrinting /></React.Suspense>}
            <UserMenu user={user} onSignOut={async () => {
              await window.api.auth.logout()
              setUser(null)
            }} go={go} />
          </div>
        </header>

        <main className="content">
          <div className="page-enter" key={route.name + JSON.stringify(route.params ?? {})}>
            <React.Suspense fallback={<Loading rows={6} />}><Page route={route} go={go} role={user.role} edition={edition} perms={perms} /></React.Suspense>
          </div>
        </main>
      </div>

      <RateStrip promptOnly />
      {paletteOpen && <Palette go={go} onClose={() => setPaletteOpen(false)} edition={edition} role={user.role} viewFinancials={!!perms.view_financials} />}
    </div>
    </ScaleProvider>
  )
}

function Page({ route, go, role, edition, perms }: { route: Route; go: (n: string, p?: any) => void; role: string; edition: string; perms: any }) {
  switch (route.name) {
    case 'dashboard': return <Dashboard go={go} />
    case 'followups': return <FollowUps go={go} role={role} />
    case 'closing': return <DailyClosing go={go} />
    case 'items': return <Items />
    case 'tags': return <TagStock purchaseId={route.params?.purchaseId} />
    case 'customers': return <Parties type="CUSTOMER" key="cust" go={go} openNew={route.params?.new} />
    case 'suppliers': return <Parties type="SUPPLIER" key="supp" go={go} />
    case 'sales': return <SalesList go={go} />
    case 'returns': return <Returns saleId={route.params?.saleId} />
    case 'oldgold': return <OldGold billId={route.params?.id} go={go} />
    case 'oldgold.report': return <OldGoldReport go={go} />
    case 'sales.new': return <SalesInvoice go={go} saleId={route.params?.id} partyId={route.params?.partyId} tags={route.params?.tags} openParked={!!route.params?.parked} />
    case 'purchase': return <Purchase go={go} />
    case 'receipts': return <Receipts partyId={route.params?.partyId} voucherKind={route.params?.kind} />
    case 'orders': return <Orders go={go} />
    case 'preorders': return <PreOrders go={go} />
    case 'refining': return <Refining />
    case 'schemes': return <Schemes />
    case 'gold-loans': return <GoldLoans />
    case 'staff': return <StaffPayroll />
    case 'stockcheck': return <StockCheck />
    case 'stock': return <StockReport />
    case 'daybook': return <DayBook />
    case 'ledger': return <Ledger partyId={route.params?.partyId} go={go} />
    case 'outstanding': return <Outstanding go={go} />
    case 'books': return <AccountBooks />
    case 'registers': return <Registers />
    case 'sales-register': return <Registers salesOnly />
    case 'gst': return <GstReports />
    case 'mis': return <MisReports />
    case 'activity': return perms?.view_financials ? <ActivityLog /> : <div>Restricted</div>
    case 'branches': return <Branches />
    case 'changeover': return <Changeover />
    case 'settings': return <Settings tab={route.params?.tab} role={role} edition={edition} />
    case 'send-offer': return edition === 'pro' && ['owner', 'manager'].includes(role) ? <SendOffer role={role} /> : <div>Not found</div>
    case 'repairs': return <Repairs go={go} />
    case 'seller-goods': return <SellerGoods go={go} />
    case 'reservations': return <ReservationsMemos />
    case 'hallmarking': return <Hallmarking />
    case 'catalogue': return <Catalogue />
    case 'customer': return <CustomerSummary partyId={route.params?.partyId} go={go} />
    default: return <div>Not found</div>
  }
}

/* ───────────────────────────── Command palette ───────────────────────────── */

function Palette({ go, onClose, edition, role, viewFinancials }: { go: (n: string, p?: any) => void; onClose: () => void; edition: string; role: string; viewFinancials: boolean }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [parties, setParties] = useState<any[]>([])

  const pages = useMemo(
    () => NAV.flatMap((g) => g.items
      .filter(i => i.key !== 'send-offer' || (edition === 'pro' && ['owner', 'manager'].includes(role)))
      .filter(i => i.key === 'sales-register' ? !viewFinancials : viewFinancials || !['ledger', 'books', 'registers', 'mis', 'activity', 'changeover', 'daybook', 'oldgold.report', 'outstanding', 'gst'].includes(i.key))
      .map((i) => ({ ...i, group: g.group }))),
    [edition, role, viewFinancials]
  )

  useEffect(() => {
    if (q.length < 2) { setParties([]); return }
    let alive = true
    window.api.party
      .list({ type: 'ALL', search: q })
      .then((r: any[]) => { if (alive) setParties(r.slice(0, 6)) })
      .catch(() => {})
    return () => { alive = false }
  }, [q])

  const results = useMemo(() => {
    const needle = q.toLowerCase()
    const p = pages
      .filter((i) => !needle || i.label.toLowerCase().includes(needle))
      .map((i) => ({ kind: 'page' as const, key: i.key, label: i.label, group: i.group, icon: i.icon }))
    const c = parties.map((x) => ({
      kind: 'party' as const, key: String(x.id), label: x.name,
      group: x.party_type === 'CUSTOMER' ? 'Customer' : 'Supplier', icon: Icon.users,
    }))
    return [...p, ...c]
  }, [q, pages, parties])

  useEffect(() => setActive(0), [q])

  return (
    <div className="palette-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          autoFocus
          value={q}
          placeholder="Search pages, customers, suppliers…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
            if (e.key === 'Enter' && results[active]) {
              const r = results[active]
              if (r.kind === 'page') go(r.key)
              else go('ledger', { partyId: Number(r.key) })
            }
          }}
        />
        <div className="palette-list">
          {results.length === 0 ? (
            <div className="ac-empty">No results</div>
          ) : (
            results.map((r, i) => {
              const I = r.icon
              return (
                <button
                  key={r.kind + r.key}
                  className="palette-item"
                  data-active={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => (r.kind === 'page' ? go(r.key) : go('ledger', { partyId: Number(r.key) }))}
                >
                  <I />
                  {r.label}
                  <span className="grp">{r.group}</span>
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}


/* ───────────────────────────── Signed-in user menu ───────────────────────────── */

function UserMenu({ user, onSignOut, go }: {
  user: any; onSignOut: () => void; go: (n: string, p?: any) => void
}) {
  const [open, setOpen] = useState(false)
  const box = React.useRef<HTMLDivElement>(null)

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const initials = String(user?.name || user?.username || '?')
    .split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button className="user-chip" onClick={() => setOpen((v) => !v)} aria-label="Account">
        <span className="user-avatar">{initials}</span>
        <span className="user-meta">
          <span className="n" style={{ display: 'block' }}>{user.name}</span>
          <span className="r">{user.role}</span>
        </span>
      </button>
      {open && (
        <div className="menu-pop">
          <div style={{ padding: '7px 10px 9px' }}>
            <div className="small strong">{user.name}</div>
            <div className="small muted">@{user.username} · <span style={{ textTransform: 'capitalize' }}>{user.role}</span></div>
          </div>
          <div className="sep" />
          <button onClick={() => { setOpen(false); go('settings', { tab: 'users' }) }}>
            <Icon.users width={15} height={15} /> Users &amp; Password
          </button>
          <div className="sep" />
          <button className="danger" onClick={() => { setOpen(false); onSignOut() }}>
            <Icon.back width={15} height={15} /> Sign out
          </button>
        </div>
      )}
    </div>
  )
}
