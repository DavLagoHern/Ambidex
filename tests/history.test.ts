import { describe, expect, it } from 'vitest'
import { groupHistory } from '../src/shared/history'
import { memoryStore } from './helpers'

describe('historial: fijar y archivar', () => {
  it('fijadas arriba en el orden en que se fijaron, recientes después y archivadas aparte', () => {
    const g = groupHistory([
      { id: 'a', updatedAt: 1 },
      { id: 'b', updatedAt: 5, pinnedAt: 20 },
      { id: 'c', updatedAt: 9 },
      { id: 'd', updatedAt: 2, pinnedAt: 10 },
      { id: 'e', updatedAt: 7, archived: true, pinnedAt: 5 }
    ])
    expect(g.pinned.map((i) => i.id)).toEqual(['d', 'b'])
    expect(g.recent.map((i) => i.id)).toEqual(['c', 'a'])
    expect(g.archived.map((i) => i.id)).toEqual(['e'])
  })

  it('la base de datos guarda fijada y archivada en hilos y sesiones, y las archivadas siguen en la lista', () => {
    const store = memoryStore()
    const project = store.openProject('/tmp/hist-proj', 'hist', null)
    const t = store.createThread(project.id)
    let u = store.updateThread(t.id, { pinned: true })
    expect(u.pinnedAt).toBeGreaterThan(0)
    const first = u.pinnedAt
    u = store.updateThread(t.id, { pinned: true, title: 'Otro nombre' })
    expect(u.pinnedAt).toBe(first)
    expect(u.title).toBe('Otro nombre')
    u = store.updateThread(t.id, { archived: true, pinned: false })
    expect(u.pinnedAt).toBeUndefined()
    expect(u.archived).toBe(true)
    expect(store.listThreads(project.id).map((x) => x.id)).toContain(t.id)

    const s = store.createSession(project.id, '/tmp/hist-proj', { agent: 'claude' })
    let m = store.updateSession(s.id, { pinned: true })
    expect(m.pinnedAt).toBeGreaterThan(0)
    m = store.updateSession(s.id, { archived: true })
    expect(m.archived).toBe(true)
    expect(m.pinnedAt).toBeGreaterThan(0)
    expect(store.listSessions(project.id).find((x) => x.id === s.id)?.archived).toBe(true)
    m = store.updateSession(s.id, { title: 'nuevo', archived: false, pinned: false })
    expect(m.archived).toBeUndefined()
    expect(m.pinnedAt).toBeUndefined()
  })
})
