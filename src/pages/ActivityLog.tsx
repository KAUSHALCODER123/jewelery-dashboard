import React, { useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import { dmy } from '../lib/format'
import { exportTable } from '../lib/export'
import { Empty, Field, Input, Loading, Modal, Select, useAction, useAsync, useDebounced } from '../lib/ui'
import { Rows } from '../lib/rows'

interface AuditRow {
  id: number
  actor: string
  operation: string
  entity: string
  entity_id: number | null
  business_date: string | null
  event_time: string
  reason: string
  before_json: string | null
  after_json: string | null
  correlation_id: string | null
}

function tryJson(raw: string | null): any {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function fmtVal(v: any): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'object') {
    const s = JSON.stringify(v)
    return s.length > 60 ? s.slice(0, 57) + '…' : s
  }
  const s = String(v)
  return s.length > 48 ? s.slice(0, 45) + '…' : s
}

function formatDiff(beforeRaw: string | null, afterRaw: string | null): string {
  const b = tryJson(beforeRaw)
  const a = tryJson(afterRaw)
  if (b == null && a == null) return '—'
  if (b && a && typeof b === 'object' && typeof a === 'object' && !Array.isArray(b) && !Array.isArray(a)) {
    const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]))
    const diffs: string[] = []
    for (const k of keys) {
      if (JSON.stringify(b[k]) !== JSON.stringify(a[k])) {
        diffs.push(`${k}: ${fmtVal(b[k])} → ${fmtVal(a[k])}`)
      }
      if (diffs.length >= 4) break
    }
    if (diffs.length) return diffs.join(' · ')
    return 'No field change'
  }
  if (b == null && a != null) {
    if (typeof a === 'object' && !Array.isArray(a)) {
      const pairs = Object.entries(a).slice(0, 4).map(([k, v]) => `${k}: ${fmtVal(v)}`)
      return `→ ${pairs.join(', ')}`
    }
    return `→ ${fmtVal(a)}`
  }
  if (b != null && a == null) {
    if (typeof b === 'object' && !Array.isArray(b)) {
      const pairs = Object.entries(b).slice(0, 4).map(([k, v]) => `${k}: ${fmtVal(v)}`)
      return `${pairs.join(', ')} → deleted`
    }
    return `${fmtVal(b)} → deleted`
  }
  return `${fmtVal(b)} → ${fmtVal(a)}`
}

function fmtEventTime(s: string): string {
  if (!s) return '—'
  const isoDate = s.slice(0, 10)
  const time = s.slice(11, 19)
  return time ? `${dmy(isoDate)} ${time}` : dmy(isoDate)
}

export default function ActivityLog() {
  const run = useAction()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [actor, setActor] = useState('')
  const [operation, setOperation] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [inspectRow, setInspectRow] = useState<AuditRow | null>(null)
  const debouncedSearch = useDebounced(search, 250)

  const facets = useAsync(
    async () => (window.api.audit.facets ? window.api.audit.facets() : { actors: [], operations: [], entities: [] }),
    []
  )

  const res = useAsync(
    async () =>
      window.api.audit.list({
        from: from || undefined,
        to: to || undefined,
        actor: actor || undefined,
        operation: operation || undefined,
        search: debouncedSearch || undefined,
        page,
        pageSize: 50,
      }),
    [from, to, actor, operation, debouncedSearch, page]
  )

  const rows: AuditRow[] = res.data?.rows || []
  const total = res.data?.total ?? 0
  const pageSize = res.data?.pageSize ?? 50
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const actorOptions = useMemo(
    () => [{ value: '', label: 'All users' }, ...(facets.data?.actors || []).map((a) => ({ value: a, label: a }))],
    [facets.data]
  )
  const opOptions = useMemo(
    () => [{ value: '', label: 'All actions' }, ...(facets.data?.operations || []).map((o) => ({ value: o, label: o }))],
    [facets.data]
  )

  const clearFilters = () => {
    setFrom('')
    setTo('')
    setActor('')
    setOperation('')
    setSearch('')
    setPage(1)
  }

  const exportCsv = async () => {
    await run(async () => {
      const all = await window.api.audit.list({
        from: from || undefined,
        to: to || undefined,
        actor: actor || undefined,
        operation: operation || undefined,
        search: debouncedSearch || undefined,
        page: 1,
        pageSize: 200,
      })
      const list: AuditRow[] = all?.rows || []
      await exportTable('csv', {
        baseName: 'activity-history',
        title: 'Activity History',
        headers: ['Time', 'User', 'Action', 'Document', 'Reason', 'Before -> After'],
        rows: list.map((r) => [
          r.event_time || '',
          r.actor || '',
          r.operation || '',
          r.entity_id != null ? `${r.entity} #${r.entity_id}` : r.entity || '',
          r.reason || '',
          formatDiff(r.before_json, r.after_json),
        ]),
      })
      return true
    })
  }

  return (
    <div className="content-narrow">
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body">
          <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
            <Field label="From">
              <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1) }} />
            </Field>
            <Field label="To">
              <Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1) }} />
            </Field>
            <Field label="User">
              <Select value={actor} onChange={(v) => { setActor(v); setPage(1) }} options={actorOptions} />
            </Field>
            <Field label="Action">
              <Select value={operation} onChange={(v) => { setOperation(v); setPage(1) }} options={opOptions} />
            </Field>
            <Field label="Document / Search" className="spacer">
              <Input
                placeholder="Bill no, entity, reason…"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1) }}
              />
            </Field>
            <button className="btn btn-sm" onClick={clearFilters}>Clear</button>
            <button className="btn btn-sm" disabled={!rows.length} onClick={exportCsv}>
              <Icon.download width={14} height={14} /> Export CSV
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">Audit Trail</span>
          <span className="small muted" style={{ marginLeft: 'auto' }}>
            {total} {total === 1 ? 'entry' : 'entries'}
          </span>
        </div>
        <div className="card-body flush">
          {res.loading ? (
            <Loading rows={8} />
          ) : res.error ? (
            <Empty
              icon={Icon.alert}
              title="Could not load activity history"
              action={<button className="btn btn-sm" onClick={res.reload}>Try again</button>}
            >
              {res.error}
            </Empty>
          ) : !rows.length ? (
            <Empty icon={Icon.history} title="No matching activity">
              Changes to bills, stock, settings, and logins appear here automatically.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>User</th>
                    <th>Action</th>
                    <th>Document</th>
                    <th>Reason</th>
                    <th>Before → After</th>
                  </tr>
                </thead>
                <tbody>
                  <Rows of={rows}>{(r) => (
                    <tr key={r.id} className="clickable" onClick={() => setInspectRow(r)}>
                      <td className="mono small" style={{ whiteSpace: 'nowrap' }}>{fmtEventTime(r.event_time)}</td>
                      <td className="strong">{r.actor || <span className="muted">—</span>}</td>
                      <td>
                        <span className="badge badge-mute">{r.operation || '—'}</span>
                      </td>
                      <td className="mono small">
                        {r.entity ? `${r.entity}${r.entity_id != null ? ` #${r.entity_id}` : ''}` : '—'}
                      </td>
                      <td>{r.reason || <span className="muted">—</span>}</td>
                      <td className="small muted" style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatDiff(r.before_json, r.after_json)}
                      </td>
                    </tr>
                  )}</Rows>
                </tbody>
              </table>
            </div>
          )}
        </div>
        {total > pageSize && (
          <div className="card-body" style={{ display: 'flex', alignItems: 'center', gap: 10, borderTop: '1px solid var(--line)' }}>
            <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              Previous
            </button>
            <span className="small muted">Page {page} of {totalPages}</span>
            <button className="btn btn-sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
              Next
            </button>
          </div>
        )}
      </div>

      {inspectRow && (
        <Modal
          title={`${inspectRow.operation} · ${inspectRow.entity}${inspectRow.entity_id != null ? ` #${inspectRow.entity_id}` : ''}`}
          onClose={() => setInspectRow(null)}
          footer={<><span className="spacer" /><button className="btn" onClick={() => setInspectRow(null)}>Close</button></>}
        >
          <div className="col" style={{ gap: 10 }}>
            <div className="small muted">
              By <strong>{inspectRow.actor || '—'}</strong> at {fmtEventTime(inspectRow.event_time)}
              {inspectRow.reason ? ` · ${inspectRow.reason}` : ''}
            </div>
            <div>
              <div className="label">Before</div>
              <pre className="mono small" style={{ maxHeight: 180, overflow: 'auto', padding: 10, background: 'var(--surface-2)', borderRadius: 6 }}>
                {inspectRow.before_json ? JSON.stringify(tryJson(inspectRow.before_json), null, 2) : '—'}
              </pre>
            </div>
            <div>
              <div className="label">After</div>
              <pre className="mono small" style={{ maxHeight: 180, overflow: 'auto', padding: 10, background: 'var(--surface-2)', borderRadius: 6 }}>
                {inspectRow.after_json ? JSON.stringify(tryJson(inspectRow.after_json), null, 2) : '—'}
              </pre>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
