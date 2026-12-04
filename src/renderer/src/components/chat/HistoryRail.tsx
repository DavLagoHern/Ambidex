import { useEffect, useState } from 'react'
import { timeAgo } from '../../lib/utils'
import { Icon } from '../Icons'

// Historial de conversaciones fijado como columna junto al chat. Por defecto vive oculto en el desplegable del
// título; con «Fijar» se queda siempre a la vista. Es una preferencia de la app (vale para todos los proyectos).
const PIN_KEY = 'ambidex.historyPinned'
const EVENT = 'ambidex-history-pin'

export function useHistoryPin(): [boolean, (v: boolean) => void] {
  const [pinned, setPinned] = useState(() => localStorage.getItem(PIN_KEY) === '1')
  useEffect(() => {
    const sync = () => setPinned(localStorage.getItem(PIN_KEY) === '1')
    window.addEventListener(EVENT, sync)
    return () => window.removeEventListener(EVENT, sync)
  }, [])
  const set = (v: boolean) => {
    localStorage.setItem(PIN_KEY, v ? '1' : '0')
    window.dispatchEvent(new Event(EVENT))
  }
  return [pinned, set]
}

export interface HistoryEntry {
  id: string
  title: string
  updatedAt: number
  running?: boolean
  badge?: string
}

// Botón «Fijar» para la cabecera del desplegable del historial
export function PinHistoryButton({ onDone }: { onDone?: () => void }) {
  const [pinned, setPinned] = useHistoryPin()
  return (
    <button
      className={`icon-btn history-pin ${pinned ? 'on' : ''}`}
      title={pinned ? 'Soltar: el historial vuelve a quedar solo en este desplegable' : 'Fijar: el historial se queda siempre a la vista en una columna'}
      onClick={(e) => (e.stopPropagation(), setPinned(!pinned), onDone?.())}
    >
      {pinned ? <Icon.unpin size={13} /> : <Icon.pin size={13} />}
    </button>
  )
}

export function HistoryRail({
  label, items, activeId, onNew, onPick
}: {
  label: string
  items: HistoryEntry[]
  activeId?: string
  onNew: () => void
  onPick: (id: string) => void
}) {
  const [, setPinned] = useHistoryPin()
  return (
    <aside className="history-rail">
      <div className="history-rail-head">
        <span className="history-rail-title ellipsis" title={label}>{label}</span>
        <button className="icon-btn" title="Nueva conversación" onClick={onNew}>
          <Icon.plus size={13} />
        </button>
        <button className="icon-btn" title="Soltar: el historial vuelve al desplegable del título" onClick={() => setPinned(false)}>
          <Icon.unpin size={13} />
        </button>
      </div>
      <div className="history-rail-list">
        {items.length === 0 && <div className="history-rail-empty">Aún no hay conversaciones</div>}
        {items.map((s) => (
          <button key={s.id} className={`history-rail-item ${s.id === activeId ? 'active' : ''}`} onClick={() => onPick(s.id)} title={s.title}>
            <span className="history-rail-line">
              {s.running && <Icon.spinner size={11} className="spin history-rail-run" />}
              <span className="history-rail-text">{s.title}</span>
            </span>
            <span className="history-rail-meta">
              {s.badge && <span className="history-rail-badge ellipsis">{s.badge}</span>}
              <span>{timeAgo(s.updatedAt / 1000)}</span>
            </span>
          </button>
        ))}
      </div>
    </aside>
  )
}
