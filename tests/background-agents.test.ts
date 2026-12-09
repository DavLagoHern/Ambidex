import { describe, expect, it } from 'vitest'
import { subagentsForTurn } from '../src/shared/background-agents'
import { reduceEvent, finalizeTurn } from '../src/shared/chat'
import type { ChatItem } from '../src/shared/types'

const ctx = { cwd: '/tmp', newId: () => 'item', now: 1 }
describe('indicador persistente de subagentes', () => {
  it('conserva los estados en los mensajes guardados y actualiza sin duplicar agentes', () => {
    const items: ChatItem[] = []
    const ev = { kind: 'tool' as const, id: 'bg:a', name: 'Subagente', input: 'Medir HUD', status: 'running' as const,
      subagent: { id: 'a', label: 'Medir HUD', kind: 'agent' as const, status: 'running' as const } }
    reduceEvent(items, ev, ctx)
    expect(subagentsForTurn(items)).toEqual([ev.subagent])
    reduceEvent(items, { ...ev, status: 'done', subagent: { ...ev.subagent, status: 'completed' } }, ctx)
    expect(subagentsForTurn(JSON.parse(JSON.stringify(items)))).toEqual([{ ...ev.subagent, status: 'completed' }])
    expect(items).toHaveLength(1)
  })
  it('no cuenta Bash como agente, conserva terminados y reinicia al siguiente encargo', () => {
    const items: ChatItem[] = []
    for (const [id, kind, status] of [['agent', 'agent', 'completed'], ['bash', 'task', 'running']] as const) {
      reduceEvent(items, { kind: 'tool', id, name: id, input: id, status: 'done', subagent: { id, kind, label: id, status } }, ctx)
    }
    expect(subagentsForTurn(items).map(a => a.id)).toEqual(['agent'])
    items.push({ type: 'user', id: 'steer', text: 'Sigue', at: 2, steering: true })
    expect(subagentsForTurn(items)).toHaveLength(1)
    items.push({ type: 'user', id: 'new', text: 'Otra tarea', at: 3 })
    expect(subagentsForTurn(items)).toEqual([])
  })
  it('un cierre inesperado no deja el indicador trabajando para siempre', () => {
    const items: ChatItem[] = []
    reduceEvent(items, { kind: 'tool', id: 'a', name: 'Subagente', input: 'Prueba', status: 'running', subagent: { id: 'a', kind: 'agent', label: 'Prueba', status: 'running' } }, ctx)
    items.push({ type: 'user', id: 'steer', text: 'Ten en cuenta esto', at: 2, steering: true })
    finalizeTurn(items, true)
    expect(subagentsForTurn(items)[0].status).toBe('failed')
  })
})
