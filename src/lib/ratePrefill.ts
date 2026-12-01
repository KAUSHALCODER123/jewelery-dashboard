export type PrefillRate = { item_group_id: number; metal: string; purity: number; rate_per_gm: number | null }
export function nextRate({ current, isManual, purity, metal, board, groupId }: { current: any; isManual: boolean; purity: unknown; metal?: string; board: PrefillRate[]; groupId?: number | null }) {
  if (isManual) return { rate: current, isManual }
  const text = String(purity ?? '').trim()
  const p = Number(text)
  if (!text || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !(p > 0 && p <= 100)) return { rate: '', isManual: false }
  const rates = board.filter(r => r.rate_per_gm != null && Number(r.purity) > 0 && Number(r.purity) <= 100 && r.metal?.toLowerCase() === metal?.toLowerCase())
  const exact = rates.find(r => r.item_group_id === groupId && Number(r.purity) === p) || rates.find(r => Number(r.purity) === p)
  const nearest = exact || rates.sort((a, b) => Math.abs(a.purity - p) - Math.abs(b.purity - p))[0]
  return { rate: nearest ? Math.round(Number(nearest.rate_per_gm) * p / nearest.purity * 100) / 100 : '', isManual: false }
}
