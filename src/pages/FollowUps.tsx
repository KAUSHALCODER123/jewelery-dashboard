import React, { useMemo, useState } from 'react'
import { Icon } from '../lib/icons'
import { dmy, money } from '../lib/format'
import { Empty, Field, Input, Loading, Modal, Segmented, useAction, useAsync, useToast } from '../lib/ui'
import { Rows } from '../lib/rows'

type FollowUpKind = 'payment_due' | 'birthday' | 'anniversary' | 'scheme' | 'order' | 'repair' | 'memo'

interface FollowUpRow {
  kind: FollowUpKind
  ref_id: number
  party_id: number | null
  period_key: string
  name: string
  phone: string
  reason: string
  amount: number | null
  order_no: string
  due_date: string
}

const SECTIONS: { key: FollowUpKind; label: string; badgeClass: string }[] = [
  { key: 'payment_due', label: 'Payment Due', badgeClass: 'badge-danger' },
  { key: 'birthday', label: 'Birthdays', badgeClass: 'badge-gold' },
  { key: 'anniversary', label: 'Anniversaries', badgeClass: 'badge-gold' },
  { key: 'scheme', label: 'Scheme Instalment Due', badgeClass: 'badge-warn' },
  { key: 'order', label: 'Orders Ready / Overdue', badgeClass: 'badge-warn' },
  { key: 'repair', label: 'Repairs Ready', badgeClass: 'badge-ok' },
  { key: 'memo', label: 'Approval Memos Out', badgeClass: 'badge-mute' },
]

export default function FollowUps({ go, role }: { go?: (n: string, p?: any) => void; role?: string }) {
  const run = useAction()
  const { push } = useToast()
  const [win, setWin] = useState<'today' | 'week'>('today')
  const [section, setSection] = useState<'all' | FollowUpKind>('all')
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState<{
    item: FollowUpRow
    lang: 'en' | 'hi'
    text: string
    phone: string
    busy?: boolean
  } | null>(null)

  const list = useAsync(
    async () => (window.api.followups ? window.api.followups.list({ window: win }) : null),
    [win]
  )

  const data = list.data
  const canViewFinancials = !!data?.canViewFinancials
  const items: FollowUpRow[] = data?.items || []

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((it) => {
      if (section !== 'all' && it.kind !== section) return false
      if (!q) return true
      return (
        it.name.toLowerCase().includes(q) ||
        it.phone.toLowerCase().includes(q) ||
        it.reason.toLowerCase().includes(q) ||
        (it.order_no || '').toLowerCase().includes(q)
      )
    })
  }, [items, section, search])

  const grouped = useMemo(() => {
    const map = new Map<FollowUpKind, FollowUpRow[]>()
    for (const s of SECTIONS) map.set(s.key, [])
    for (const it of filtered) {
      map.get(it.kind)?.push(it)
    }
    return SECTIONS
      .map((s) => ({ ...s, rows: map.get(s.key) || [] }))
      .filter((s) => (section === 'all' ? s.rows.length > 0 : s.key === section))
  }, [filtered, section])

  const openWhatsAppPreview = async (item: FollowUpRow, lang?: 'en' | 'hi') => {
    const useLang = lang || data?.defaultLang || 'en'
    const res = await run(() => window.api.followups!.buildMessage({ item, lang: useLang }))
    if (res) setPreview({ item, lang: useLang, text: res.text, phone: res.phone })
  }

  const switchLang = async (nextLang: 'en' | 'hi') => {
    if (!preview) return
    const res = await run(() => window.api.followups!.buildMessage({ item: preview.item, lang: nextLang }))
    if (res) setPreview({ ...preview, lang: nextLang, text: res.text, phone: res.phone })
  }

  const sendInWhatsApp = async () => {
    if (!preview?.phone) return
    setPreview((p) => (p ? { ...p, busy: true } : null))
    try {
      const res = await window.api.send.whatsapp({ mobile: preview.phone, text: preview.text })
      if (!res?.ok) {
        push('error', res?.error || 'Could not open WhatsApp')
        setPreview((p) => (p ? { ...p, busy: false } : null))
        return
      }
      push('ok', 'Opened WhatsApp chat — press Send there to deliver')
      setPreview(null)
    } catch (e: any) {
      push('error', e?.message || 'Could not open WhatsApp')
      setPreview((p) => (p ? { ...p, busy: false } : null))
    }
  }

  const copyPhone = async (row: FollowUpRow) => {
    if (!row.phone) return
    try {
      await navigator.clipboard.writeText(row.phone)
      push('ok', `Copied ${row.phone}`)
    } catch {
      push('info', `Phone: ${row.phone}`)
    }
  }

  const markDone = async (row: FollowUpRow) => {
    const res = await run(
      () => window.api.followups!.markDone({ kind: row.kind, ref_id: row.ref_id, period_key: row.period_key }),
      'Marked done'
    )
    if (res) list.reload()
  }

  return (
    <div className="content-narrow">
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Segmented
          value={win}
          onChange={(v) => setWin(v as 'today' | 'week')}
          options={[
            { value: 'today', label: 'Today' },
            { value: 'week', label: 'This week' },
          ]}
        />
        <Input
          style={{ maxWidth: 260 }}
          placeholder="Search customer, phone, order…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="spacer" />
        {data && (
          <span className="small muted">
            {win === 'today' ? `As of ${dmy(data.asOf)}` : `${dmy(data.asOf)} – ${dmy(data.cutoff)}`}
            {' · '}
            <strong>{items.length}</strong> pending
          </span>
        )}
        {role === 'owner' && go && (
          <button className="btn btn-sm" onClick={() => go('settings', { tab: 'followups' })}>
            <Icon.gear width={14} height={14} /> Templates &amp; Days
          </button>
        )}
      </div>

      {/* Category chips */}
      <div className="row wrap" style={{ gap: 6, marginBottom: 14 }}>
        <button
          className={`btn btn-sm${section === 'all' ? ' btn-primary' : ''}`}
          onClick={() => setSection('all')}
        >
          All ({items.length})
        </button>
        {SECTIONS.map((s) => {
          const count = data?.counts?.[s.key] ?? 0
          return (
            <button
              key={s.key}
              className={`btn btn-sm${section === s.key ? ' btn-primary' : ''}`}
              onClick={() => setSection(s.key)}
            >
              {s.label} ({count})
            </button>
          )
        })}
      </div>

      {list.loading ? (
        <Loading rows={6} />
      ) : list.error ? (
        <Empty
          icon={Icon.alert}
          title="Could not load follow-ups"
          action={<button className="btn btn-sm" onClick={list.reload}>Try again</button>}
        >
          {list.error}
        </Empty>
      ) : !filtered.length ? (
        <div className="card">
          <div className="card-body">
            <Empty icon={Icon.check} title="All caught up">
              {items.length === 0
                ? win === 'today'
                  ? 'No pending follow-ups for today. Try switching to This week.'
                  : 'No pending follow-ups for this week.'
                : 'No follow-ups match the current filter.'}
            </Empty>
          </div>
        </div>
      ) : (
        <div className="col" style={{ gap: 14 }}>
          {grouped.map((grp) => (
            <div className="card" key={grp.key}>
              <div className="card-head">
                <span className="card-title">{grp.label}</span>
                <span className={`badge ${grp.badgeClass}`}>{grp.rows.length}</span>
              </div>
              <div className="card-body flush">
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>Phone</th>
                        <th>Reason</th>
                        {canViewFinancials && <th className="r">Amount</th>}
                        <th className="r">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      <Rows of={grp.rows}>{(r) => (
                        <tr key={`${r.kind}-${r.ref_id}-${r.period_key}`}>
                          <td className="strong">
                            {r.party_id && go ? (
                              <button
                                className="btn btn-ghost btn-sm"
                                style={{ padding: 0, height: 'auto', fontWeight: 600 }}
                                onClick={() => go('customer', { partyId: r.party_id })}
                                title="Open Customer Summary"
                              >
                                {r.name}
                              </button>
                            ) : (
                              r.name
                            )}
                          </td>
                          <td className="mono small">{r.phone || <span className="muted">No phone</span>}</td>
                          <td>{r.reason}</td>
                          {canViewFinancials && (
                            <td className="r num strong">
                              {r.amount != null && r.amount > 0 ? `₹${money(r.amount)}` : <span className="muted">—</span>}
                            </td>
                          )}
                          <td className="r" style={{ whiteSpace: 'nowrap' }}>
                            <button
                              className="btn btn-sm"
                              style={{ marginRight: 6 }}
                              disabled={!r.phone}
                              title={r.phone ? 'Preview & open WhatsApp chat' : 'No phone number on this record'}
                              onClick={() => openWhatsAppPreview(r)}
                            >
                              <Icon.whatsapp width={14} height={14} /> WhatsApp
                            </button>
                            <button
                              className="btn btn-sm"
                              style={{ marginRight: 6 }}
                              disabled={!r.phone}
                              title={r.phone ? 'Copy phone number' : 'No phone number'}
                              onClick={() => copyPhone(r)}
                            >
                              Call
                            </button>
                            <button
                              className="btn btn-sm"
                              onClick={() => markDone(r)}
                              title="Mark done for this period"
                            >
                              <Icon.check width={14} height={14} /> Done
                            </button>
                          </td>
                        </tr>
                      )}</Rows>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {preview && (
        <Modal
          title={`WhatsApp Message — ${preview.item.name}`}
          onClose={() => setPreview(null)}
          footer={
            <>
              <span className="small muted">Opens WhatsApp pre-filled — nothing is sent automatically</span>
              <span className="spacer" />
              <button className="btn" onClick={() => setPreview(null)}>Cancel</button>
              <button
                className="btn btn-primary"
                disabled={preview.busy || !preview.text.trim() || !preview.phone}
                onClick={sendInWhatsApp}
              >
                <Icon.whatsapp width={15} height={15} /> Send in WhatsApp
              </button>
            </>
          }
        >
          <div className="col" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div className="small muted">Recipient phone</div>
                <div className="mono strong">{preview.item.phone || '—'}</div>
              </div>
              <Segmented
                value={preview.lang}
                onChange={(v) => switchLang(v as 'en' | 'hi')}
                options={[
                  { value: 'en', label: 'English' },
                  { value: 'hi', label: 'हिन्दी' },
                ]}
              />
            </div>
            <Field label="Message preview (you can edit before opening WhatsApp)">
              <textarea
                className="textarea"
                rows={5}
                value={preview.text}
                onChange={(e) => setPreview({ ...preview, text: e.target.value })}
              />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  )
}
