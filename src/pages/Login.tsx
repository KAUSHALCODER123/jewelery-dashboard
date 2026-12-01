import React, { useEffect, useRef, useState } from 'react'
import { Icon, Logo } from '../lib/icons'
import { Field, Input } from '../lib/ui'

/**
 * Sign-in gate. The whole application sits behind this — nothing loads until a
 * user is authenticated in the main process.
 */
export default function Login({ onSignedIn, edition }: { onSignedIn: (u: any) => void; edition: 'pro' | 'free' }) {
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [firstRun, setFirstRun] = useState(false)
  const [pendingUser, setPendingUser] = useState<any>(null)
  const [newPassword, setNewPassword] = useState('')
  const pwRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    window.api.auth.status()
      .then((s: any) => setFirstRun(!!s.defaultPassword))
      .catch(() => {})
    pwRef.current?.focus()
  }, [])

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const user = await window.api.auth.login({ username, password })
      if (user.mustChangePassword) {
        if (user.username.toLowerCase() !== 'admin') {
          await window.api.auth.logout()
          throw new Error('Please sign in as admin to change the default password')
        }
        setPendingUser(user)
      } else onSignedIn(user)
    } catch (err: any) {
      setError(err?.message || 'Could not sign in')
      setPassword('')
      pwRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  if (pendingUser) return (
    <div className="login-screen"><form className="login-card" onSubmit={async (e) => {
      e.preventDefault(); setError(''); setBusy(true)
      try {
        await window.api.auth.changePassword({ currentPassword: password, newPassword })
        onSignedIn(pendingUser)
      } catch (err: any) { setError(err?.message || 'Could not change password') }
      finally { setBusy(false) }
    }}>
      <h2>Change the default admin password {edition === 'pro' && <span className="badge badge-gold">Pro</span>}</h2>
      <Field label="New password" hint="At least 6 characters">
        <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
      </Field>
      {error && <div className="login-error" role="alert">{error}</div>}
      <button className="btn btn-primary" disabled={busy || !newPassword}>Change password</button>
    </form></div>
  )

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <Logo size={180} />
          <div className="login-sub">Jewellery ERP {edition === 'pro' && <span className="badge badge-gold">Pro</span>}</div>
        </div>

        <div className="form-grid" style={{ gap: 12 }}>
          <Field label="Username">
            <Input
              value={username}
              autoComplete="username"
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          <Field label="Password">
            <input
              ref={pwRef}
              className="input"
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>

        {error && (
          <div className="login-error" role="alert">
            <Icon.alert width={15} height={15} /> {error}
          </div>
        )}

        <button className="btn btn-primary" type="submit" disabled={busy || !password}
          style={{ width: '100%', height: 38 }}>
          {busy ? <span className="spinner" /> : <Icon.check />}
          {busy ? 'Signing in…' : 'Sign In'}
        </button>

        {firstRun && (
          <div className="login-hint">
            <b>First time?</b>
            Sign in with <span className="mono">admin</span> /
            <span className="mono"> admin</span>, then change the password under
            Settings → Users.
          </div>
        )}
      </form>

      <div className="login-foot">Offline · Your data stays on this computer</div>
    </div>
  )
}
