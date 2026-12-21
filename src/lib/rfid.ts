import { useAsync } from './ui'

/** Whether the shop has switched RFID on in Settings. Off until it is known. */
export function useRfidOn(): boolean {
  const s = useAsync(() => window.api.settings.all(), [])
  return s.data?.rfid_enabled === '1'
}
