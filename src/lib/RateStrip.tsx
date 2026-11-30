import React from 'react'
import { money } from './format'

// Temporary placeholder, replaced at merge by PA-2. Rates are read-only here.
export default function RateStrip({ rates }: { rates: DashboardRates }) {
  return <div className="card" id="dashboard-rates" style={{ marginBottom: 18 }}>
    <div className="card-head"><span className="card-title">Today's rates</span></div>
    <div className="card-body">
      {rates.missing && <p role="status" style={{ color: '#8a6500' }}>Today's rates are incomplete or missing.</p>}
      {rates.rates.length ? rates.rates.map(r => <span key={r.item_group_id} style={{ display: 'inline-block', marginRight: 20 }}>{r.group_name}: ₹{money(r.rate_per_gm)}/g</span>) : <span className="muted">No rates entered today.</span>}
    </div>
  </div>
}
