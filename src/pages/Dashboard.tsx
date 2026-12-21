import React from 'react'
import { RateStrip } from '../lib/RateStrip'
import { dmy, money, wt } from '../lib/format'
import { Empty, Loading, useAction, useAsync, useLive } from '../lib/ui'
import { getBackupHealth } from '../lib/backupHealth'

type Go = (name: string, params?: any) => void
const rupees = (n: number) => `₹${money(n)}`
const count = (n: number) => n.toLocaleString('en-IN')

function Tile({ title, value, children, onClick }: { title: string; value: string; children: React.ReactNode; onClick: () => void }) {
  return <div className="stat clickable" role="button" tabIndex={0} onClick={onClick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}>
    <div className="stat-label">{title}</div><div className="stat-value num">{value}</div><div className="stat-meta">{children}</div>
  </div>
}

export default function Dashboard({ go }: { go: Go }) {
  const run = useAction()
  const { data, loading, error, reload } = useAsync(async () => {
    if (!window.api.dashboard) throw new Error('Dashboard data unavailable')
    const [permissions, summary, attention, followUpSummary] = await Promise.all([
      window.api.auth.permissions(),
      window.api.dashboard.summary(),
      window.api.dashboard.attention(),
      window.api.followups?.summary?.().catch(() => null) ?? Promise.resolve(null),
    ])
    const privileged = (permissions.role === 'owner' || permissions.role === 'manager') && (summary.role === 'owner' || summary.role === 'manager')
    const canBackup = !!permissions.restore_backup
    const [leakage, ageing, backupStatus] = await Promise.all([
      privileged ? window.api.dashboard.leakage() : Promise.resolve(null),
      privileged ? window.api.dashboard.ageing() : Promise.resolve(null),
      canBackup ? (window.api.backup?.status?.().catch(() => null) ?? Promise.resolve(null)) : Promise.resolve(null),
    ])
    return { summary, attention, leakage, ageing, privileged, followUpSummary, canBackup, backupStatus }
  }, [])

  useLive(reload)
  React.useEffect(() => {
    window.addEventListener('metal-rates-changed', reload)
    return () => window.removeEventListener('metal-rates-changed', reload)
  }, [reload])

  if (loading && !data) return <Loading rows={6} />
  if (error) return <Empty title={error === 'Dashboard data unavailable' ? error : 'Could not load dashboard'} action={<button className="btn" onClick={reload}>Try again</button>}>{error !== 'Dashboard data unavailable' && error}</Empty>
  if (!data) return <Empty title="Dashboard data unavailable" />
  const { summary: rawSummary, attention, leakage, ageing, privileged, followUpSummary, canBackup, backupStatus } = data
  const backupHealth = canBackup ? getBackupHealth(backupStatus) : null
  const s = rawSummary as Omit<typeof rawSummary, 'stock'> & { collected: { estimateDeposits: number }; stock: (typeof rawSummary.stock[number] & { countedFineWt: number; bhavBasis?: { group_name: string; purity: number; date: string } | null })[] }
  const modes = [ ['Cash', s.collected.cash], ['UPI', s.collected.upi], ['Card', s.collected.card], ['Cheque', s.collected.cheque], ['NEFT', s.collected.neft], ['Other', s.collected.other] ] as const
  return <div className="content-narrow">
    <RateStrip />
    <div className="stat-grid">
      <Tile title="Net sales today" value={rupees(s.sales.today.net)} onClick={() => go('sales')}>
        Gross {rupees(s.sales.today.gross)} − returns {rupees(s.sales.today.returns)} · {count(s.sales.today.bills)} bills · {count(s.sales.today.estimates)} estimates
      </Tile>
      <Tile title="Collected today" value={rupees(s.collected.total)} onClick={() => go('receipts')}>
        {modes.map(([label, value]) => `${label} ${rupees(value)}`).join(' · ')} · Order advance {rupees(s.collected.orderAdvance)} ? Estimate deposits {rupees(s.collected.estimateDeposits)}
      </Tile>
      <Tile title="Old gold in today" value={`${wt(s.oldGold.fineToday)} g fine`} onClick={() => go('oldgold')}>
        {rupees(s.oldGold.amountToday)}
      </Tile>
      <Tile title="Month net sales" value={rupees(s.sales.month.net)} onClick={() => go('sales')}>
        Gross {rupees(s.sales.month.gross)} − returns {rupees(s.sales.month.returns)} · {count(s.sales.month.bills)} bills
      </Tile>
    </div>
    <div className="row wrap" style={{ gap: 10, marginBottom: 18 }}>
      <button className="btn btn-primary" onClick={() => go('sales.new')}>New sale (F2)</button>
      <button className="btn" onClick={() => go('receipts')}>Receipt (F4)</button>
      <button className="btn" onClick={() => go('orders')}>Order (F5)</button>
      <button className="btn" onClick={() => go('closing')}>Daily closing</button>
      <button className="btn" onClick={() => go('followups')}>Follow-ups today: {count(followUpSummary?.today ?? 0)}</button>
    </div>
    <div className="card" style={{ marginBottom: 18 }}><div className="card-head"><span className="card-title">Stock by metal</span></div><div className="card-body">
      {s.stock.length === 0 ? <Empty title="No stock to show" /> : <div className="stat-grid">{s.stock.map(stock => <Tile key={stock.metal} title={stock.metal} value={`${wt(stock.fineWt)} g fine`} onClick={() => go('stock')}>
        Shelf: {count(stock.pieces)} pieces · {wt(stock.grossWt)} g gross<br />Held: {count(stock.heldPieces)} pieces · {wt(stock.heldFineWt)} g fine<br />Loose: {wt(stock.looseFineWt)} g fine<br />Counted metal: {wt(stock.countedFineWt)} g fine
        {privileged && <><br />Cost: {stock.costValue == null ? 'Unavailable' : rupees(stock.costValue)} · Shelf bhav: {stock.bhavValue == null ? 'Unavailable' : rupees(stock.bhavValue)} {stock.bhavBasis && `(${stock.bhavBasis.group_name}, ${stock.bhavBasis.purity}%, ${stock.bhavBasis.date})`}</>}
      </Tile>)}</div>}
    </div></div>
    <div className="card" style={{ marginBottom: 18 }}><div className="card-head"><span className="card-title">Needs attention</span></div><div className="card-body">
      {attention.items.length === 0 ? <Empty title="Nothing needs attention" /> : <div className="row wrap" style={{ gap: 10 }}>{attention.items.map(item => <button className="btn" key={item.key} onClick={() => go(item.route, item.params)}>{item.label} · {count(item.count)}</button>)}</div>}
    </div></div>
    {privileged && leakage && ageing && <>
      <div className="stat-grid">
        <div className="card"><div className="card-head"><span className="card-title">Today's leakage</span></div><div className="card-body">
          <p>Edits: {count(leakage.edits.length)} · Deletes: {count(leakage.deletes.length)} · Large discounts: {count(leakage.bigDiscounts.length)}</p>
          <p>Returns: {count(leakage.returns.count)} ({rupees(leakage.returns.amount)}) · Unlinked: {count(leakage.returns.unlinked)}</p>
          <p>Refunds: {rupees(leakage.refunds)} · Cash variance: {leakage.cashVariance == null ? 'Unavailable' : rupees(leakage.cashVariance)}</p>
          {leakage.bigDiscounts.map((d, i) => <p key={i}>{d.bill_no} · {d.user} · {rupees(d.discount)} ({d.pct}%)</p>)}
          {[...leakage.edits.map(e => ({ ...e, kind: 'Edit' })), ...leakage.deletes.map(e => ({ ...e, kind: 'Delete' }))].map((e, i) => <p key={i}>{e.kind}: {e.doc} · {e.user} · {e.at}<br />Before: {JSON.stringify(e.before)} · After: {JSON.stringify(e.after)}</p>)}
        </div></div>
        <div className="card"><div className="card-head"><span className="card-title">Stock ageing</span></div><div className="card-body">
          {ageing.buckets.length === 0 ? <Empty title="No ageing data" /> : ageing.buckets.map(b => <p key={b.label}>{b.label} days: {count(b.pieces)} pieces · {wt(b.fineWt)} g · {rupees(b.costValue)}</p>)}
          {ageing.oldest.length > 0 && <><strong>Oldest stock</strong>{ageing.oldest.map((item, i) => <p key={i}>{item.tag} · {item.item_name} · {count(item.days)} days · {wt(item.fineWt)} g · {rupees(item.costValue)}</p>)}</>}
        </div></div>
      </div>
      <div className="card" style={{ marginTop: 18 }}><div className="card-head"><span className="card-title">Shop health</span></div><div className="card-body">
        {s.health ? <>Local backup: {s.health.lastLocalBackup ? dmy(s.health.lastLocalBackup) : 'Never'} · Drive backup: {s.health.lastDriveBackup ? dmy(s.health.lastDriveBackup) : 'Never'} · Unclosed days: {count(s.health.unclosedDays)} · {s.health.defaultPassword ? 'Default password is active' : 'Password changed'}</> : 'Health data unavailable'}
      </div></div>
    </>}
    {backupHealth && (
      <div className="card" style={{ marginTop: 18 }}>
        <div className="card-head">
          <span className="card-title">Backup health</span>
          <span className={`badge ${backupHealth.badgeClass}`}>{backupHealth.state}</span>
          <span className="spacer" />
          <button
            className="btn btn-primary btn-sm"
            onClick={async () => {
              await run(async () => {
                const res = await window.api.backup.create()
                if (!res?.ok && !res?.canceled) throw new Error(res?.error || 'Backup failed')
                return res
              }, 'Backup saved')
              reload()
            }}
          >
            Back up now
          </button>
        </div>
        <div className="card-body">
          Last local backup: <strong>{backupHealth.localText}</strong> · Last Drive upload: <strong>{backupHealth.driveText}</strong>
          {backupHealth.errorText ? <span style={{ color: 'var(--danger)' }}> · Error: {backupHealth.errorText}</span> : null}
        </div>
      </div>
    )}
  </div>
}
