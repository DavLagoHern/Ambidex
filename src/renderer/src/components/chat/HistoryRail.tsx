import { MouseEvent, useEffect, useState } from 'react'
import { groupHistory } from '@shared/history'
import { api } from '../../lib/api'
import { askText } from '../../lib/app-store'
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
  pinnedAt?: number
  archived?: boolean
}

export interface HistoryActions {
  onRename: (id: string, title: string) => void
  onPin: (id: string, pinned: boolean) => void
  onArchive: (id: string, archived: boolean) => void
}

// Menú de una conversación (clic derecho o «…»): renombrar, fijar arriba y archivar
export async function historyMenu(e: MouseEvent, s: HistoryEntry, actions: HistoryActions) {
  e.preventDefault()
  e.stopPropagation()
  const choice = await api.contextMenu([
    { id: 'rename', label: 'Renombrar…' },
    { id: 'pin', label: s.pinnedAt && !s.archived ? 'Soltar de arriba' : 'Fijar arriba', enabled: !s.archived },
    { type: 'separator' },
    { id: 'archive', label: s.archived ? 'Desarchivar' : 'Archivar' }
  ])
  if (choice === 'rename') {
    const t = await askText('Renombrar conversación', '', s.title)
    if (t && t !== s.title) actions.onRename(s.id, t)
  } else if (choice === 'pin') actions.onPin(s.id, !s.pinnedAt)
  else if (choice === 'archive') actions.onArchive(s.id, !s.archived)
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
  label, items, activeId, onNew, onPick, ...actions
}: {
  label: string
  items: HistoryEntry[]
  activeId?: string
  onNew: () => void
  onPick: (id: string) => void
} & HistoryActions) {
  const [, setPinned] = useHistoryPin()
  const [showArchived, setShowArchived] = useState(false)
  const { pinned, recent, archived } = groupHistory(items)
  const row = (s: HistoryEntry) => (
    <div
      key={s.id}
      role="button"
      tabIndex={0}
      className={`history-rail-item ${s.id === activeId ? 'active' : ''} ${s.archived ? 'archived' : ''}`}
      onClick={() => onPick(s.id)}
      onKeyDown={(e) => e.key === 'Enter' && onPick(s.id)}
      onDoubleClick={async (e) => {
        e.stopPropagation()
        const t = await askText('Renombrar conversación', '', s.title)
        if (t && t !== s.title) actions.onRename(s.id, t)
      }}
      onContextMenu={(e) => historyMenu(e, s, actions)}
      title={s.title}
    >
      <span className="history-rail-line">
        {s.running && <Icon.spinner size={11} className="spin history-rail-run" />}
        <span className="history-rail-text">{s.title}</span>
      </span>
      <span className="history-rail-meta">
        {s.badge && <span className="history-rail-badge ellipsis">{s.badge}</span>}
        <span>{timeAgo(s.updatedAt / 1000)}</span>
      </span>
      <span className="history-rail-actions">
        {!s.archived && (
          <button
            className={`icon-btn ${s.pinnedAt ? 'on' : ''}`}
            title={s.pinnedAt ? 'Soltar de arriba' : 'Fijar arriba'}
            onClick={(e) => (e.stopPropagation(), actions.onPin(s.id, !s.pinnedAt))}
          >
            {s.pinnedAt ? <Icon.unpin size={12} /> : <Icon.pin size={12} />}
          </button>
        )}
        <button className="icon-btn" title="Más: renombrar, archivar…" onClick={(e) => historyMenu(e, s, actions)}>
          <Icon.more size={12} />
        </button>
      </span>
      {s.pinnedAt && !s.archived && <Icon.pin size={10} className="history-rail-pinmark" />}
    </div>
  )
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
        {pinned.length + recent.length === 0 && <div className="history-rail-empty">Aún no hay conversaciones</div>}
        {pinned.length > 0 && <div className="history-rail-group">Fijadas</div>}
        {pinned.map(row)}
        {pinned.length > 0 && recent.length > 0 && <div className="history-rail-group">Recientes</div>}
        {recent.map(row)}
        {archived.length > 0 && (
          <button className="history-rail-group toggle" onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? <Icon.chevronDown size={11} /> : <Icon.chevronRight size={11} />} Archivadas · {archived.length}
          </button>
        )}
        {showArchived && archived.map(row)}
      </div>
    </aside>
  )
}
