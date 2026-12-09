// Orden del historial: arriba las fijadas (en el orden en que se fijaron), luego las demás de la más reciente
// a la más antigua, y aparte las archivadas. Una conversación fijada y archivada cuenta como archivada.
export interface HistoryOrderable {
  updatedAt: number
  pinnedAt?: number
  archived?: boolean
}

export function groupHistory<T extends HistoryOrderable>(items: T[]): { pinned: T[]; recent: T[]; archived: T[] } {
  const byRecent = (a: T, b: T) => b.updatedAt - a.updatedAt
  return {
    pinned: items.filter((i) => i.pinnedAt && !i.archived).sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0)),
    recent: items.filter((i) => !i.pinnedAt && !i.archived).sort(byRecent),
    archived: items.filter((i) => i.archived).sort(byRecent)
  }
}
