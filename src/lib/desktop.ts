/**
 * `window.api` for the desktop window. electron/preload.cjs hands over each
 * answer as text; this turns it back into a value, or throws what went wrong.
 * (The hosted app has its own, in src/cloud/api.ts.)
 */
type Call = (payload?: any) => Promise<any>
const bridge = (window as any).desktop as Record<string, Record<string, Call>>

const unwrap = (ask: Call): Call => async (payload) => {
  const res = await ask(payload)
  // Printing, files and backup answer directly.
  if (typeof res?.json !== 'string') return res
  const reply = JSON.parse(res.json)
  if (!reply || typeof reply !== 'object' || !('ok' in reply)) return reply
  if (!reply.ok) throw new Error(reply.error || 'Operation failed')
  return reply.data
}

if (bridge) {
  (window as any).api = Object.fromEntries(Object.entries(bridge).map(([group, methods]) =>
    [group, Object.fromEntries(Object.entries(methods).map(([name, ask]) => [name, unwrap(ask)]))]))
}
