import { AGENT_NAMES } from '@shared/types'
import { subagentsForTurn } from '@shared/background-agents'
import type { SessionView } from '../../lib/project-store'
import { useApp } from '../../lib/app-store'
import { usePS } from '../../lib/project-store'
import { Icon } from '../Icons'
import { useRef, useState } from 'react'

const STATUS = { running: 'Trabajando', completed: 'Terminado', failed: 'Con error', cancelled: 'Detenido' }
export function SubagentIndicator({ sessions }: { sessions: (SessionView | undefined)[] }) {
  const ps = usePS()
  const approvals = useApp(s => s.approvals)
  const details = useRef<HTMLDetailsElement>(null)
  const [position, setPosition] = useState({ left: 12, bottom: 60 })
  const groups = sessions.filter((s): s is SessionView => !!s).map(session => ({ session, agents: subagentsForTurn(session.items ?? []) })).filter(g => g.agents.length)
  const all = groups.flatMap(g => g.agents)
  const running = all.filter(a => a.status === 'running').length
  if (!all.length) return null
  return <details ref={details} className="subagent-indicator dropdown" onToggle={() => {
    const rect = details.current?.getBoundingClientRect()
    if (rect) setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - Math.min(390, window.innerWidth - 24) - 12)), bottom: window.innerHeight - rect.top + 8 })
  }} onKeyDown={e => { if (e.key === 'Escape' && details.current) details.current.open = false }}>
    <summary className={`pill ${running ? 'has-active' : ''}`} title="Subagentes del último encargo: activos y terminados">
      <Icon.workflow size={12} /> {all.length} {all.length === 1 ? 'agente' : 'agentes'} · {running} {running === 1 ? 'activo' : 'activos'}
      <Icon.chevronDown size={10} />
    </summary>
    <div className="subagent-popover" style={position} role="region" aria-label="Estado de los subagentes">
      {groups.map(({ session, agents }) => <div key={session.id} className="subagent-group">
        <div className="subagent-group-title"><b>{AGENT_NAMES[session.agent]}</b>
          {session.running && <button className="btn ghost small" onClick={() => ps.cancelSession(session.id)} title="Detener la ejecución principal y sus subagentes">Detener todo</button>}
        </div>
        {agents.map(a => <div key={a.id} className={`subagent-row ${a.status}`}>
          <span className="subagent-dot" />
          <span className="subagent-label" title={`${a.label}\n${a.id}`}>{a.label}</span>
          <span className="subagent-status">{a.status === 'running' && Object.values(approvals).some(r => r.sessionId === session.id && r.subagent === a.id && r.state === 'pending') ? 'Espera tu permiso' : STATUS[a.status]}</span>
        </div>)}
      </div>)}
      <div className="subagent-help">El agente principal recoge los resultados y continúa en esta conversación.</div>
    </div>
  </details>
}
