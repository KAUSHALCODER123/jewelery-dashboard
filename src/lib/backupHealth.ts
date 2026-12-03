export type BackupHealthState = 'Fresh' | 'Stale' | 'Failed' | 'Never'

export interface BackupStatusPayload {
  localAt?: string
  localPath?: string
  localError?: string
  driveAt?: string
  driveError?: string
}

export interface BackupHealthInfo {
  state: BackupHealthState
  badgeClass: string
  hint: string
  localText: string
  driveText: string
  errorText: string
}

function fmtWhen(iso?: string): string {
  if (!iso) return 'Never'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return new Date(ms).toLocaleString('en-IN')
}

export function getBackupHealth(status?: BackupStatusPayload | null, nowMs = Date.now()): BackupHealthInfo {
  const localAt = status?.localAt || ''
  const driveAt = status?.driveAt || ''
  const localError = status?.localError || ''
  const driveError = status?.driveError || ''

  const localMs = localAt ? Date.parse(localAt) : NaN
  const driveMs = driveAt ? Date.parse(driveAt) : NaN
  const latestMs = Math.max(Number.isFinite(localMs) ? localMs : -Infinity, Number.isFinite(driveMs) ? driveMs : -Infinity)
  const hasAny = Number.isFinite(latestMs) && latestMs > -Infinity

  let state: BackupHealthState = 'Never'
  let badgeClass = 'badge-mute'
  let hint = 'No backup recorded yet'

  if (localError || driveError) {
    state = 'Failed'
    badgeClass = 'badge-danger'
    hint = localError || driveError
  } else if (!hasAny) {
    state = 'Never'
    badgeClass = 'badge-mute'
    hint = 'No backup recorded yet'
  } else if ((nowMs - latestMs) < 24 * 3600 * 1000) {
    state = 'Fresh'
    badgeClass = 'badge-ok'
    hint = 'Backed up within the last 24 hours'
  } else {
    state = 'Stale'
    badgeClass = 'badge-warn'
    const hrs = Math.floor((nowMs - latestMs) / 3600000)
    hint = hrs >= 48 ? `Last backup ${Math.floor(hrs / 24)} days ago` : `Last backup ${hrs} hours ago`
  }

  return {
    state,
    badgeClass,
    hint,
    localText: fmtWhen(localAt),
    driveText: fmtWhen(driveAt),
    errorText: localError || driveError || '',
  }
}
