import { resolve } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dispatcher } from '../src/main/agents/dispatcher'
import { SessionService } from '../src/main/agents/service'
import { claudeAdapter } from '../src/main/agents/claude'
import { createCodexAdapter } from '../src/main/agents/codex'
import { subagentsForTurn } from '../src/shared/background-agents'
import { cleanupTmp, memoryStore, tmpDir, waitFor } from './helpers'
const services: SessionService[] = []
afterEach(async () => { await Promise.all(services.splice(0).map(s => s.cancelAll())); cleanupTmp() })
function setup(agent: 'claude' | 'codex', mode = 'background') {
  const store = memoryStore(), cwd = tmpDir(), idle: string[] = []
  const project = store.openProject(cwd, 'Subagentes', null)
  const fixture = resolve(__dirname, 'fixtures', `fake-${agent}-background.mjs`)
  const service = new SessionService({ store,
    adapters: { claude: { ...claudeAdapter, buildArgs: () => [fixture] }, codex: { ...createCodexAdapter(tmpDir()), buildArgs: () => [fixture] } },
    resolveBin: () => process.execPath, env: () => ({ ...process.env, FAKE_BACKGROUND_MODE: mode }), defaultModel: () => undefined,
    push: () => {}, onIdle: s => idle.push(s.id), dbThrottleMs: 1, uiThrottleMs: 1, cancelGraceMs: 50 })
  services.push(service)
  const thread = store.createThread(project.id)
  const session = store.createSession(project.id, cwd, { agent, threadId: thread.id })
  return { service, store, session, idle, thread, project }
}
describe('subagentes integrados con el servicio y SQLite', () => {
  it.each(['claude', 'codex'] as const)('%s mantiene ocupado el chat, guarda estados y solo libera la cola al terminar', async agent => {
    const { service, store, session, idle } = setup(agent)
    const { done } = service.send(session.id, 'Delega y revisa el resultado')
    await waitFor(() => subagentsForTurn(store.messages(session.id)).length > 0)
    expect(service.isRunning(session.id)).toBe(true)
    expect(idle).toEqual([])
    expect(subagentsForTurn(store.messages(session.id))[0].status).toBe('running')
    expect((await done).status).toBe('completed')
    expect(idle).toEqual([session.id])
    expect(subagentsForTurn(store.messages(session.id))[0].status).toBe('completed')
    expect(store.messages(session.id).filter(i => i.type === 'usage')).toHaveLength(1)
    expect(store.messages(session.id).filter(i => i.type === 'user')).toHaveLength(1)
  })
  it.each(['claude', 'codex'] as const)('%s permite conversar con el principal con dos hijos activos, sin enrutado ni cola', async agent => {
    const { service, store, session, idle, thread, project } = setup(agent, 'multi-steer')
    store.saveSettings({ routerMode: 'ai' })
    const aiRoute = vi.fn()
    const dispatcher = new Dispatcher({ store, service, push: () => {}, settings: () => store.getSettings(), available: () => true, aiRoute })
    const { done } = service.send(session.id, 'Delega en dos agentes')
    await waitFor(() => subagentsForTurn(store.messages(session.id)).length === 2)
    expect(service.hasActiveSubagents(session.id)).toBe(true)
    const response = await dispatcher.sendThread(thread.id, '¿Cómo vas?')
    expect(response).toMatchObject({ steered: true, sessionId: session.id, decision: { agent } })
    expect(store.listQueue(project.id)).toEqual([])
    expect(aiRoute).not.toHaveBeenCalled()
    expect(service.isRunning(session.id)).toBe(true)
    expect(idle).toEqual([])
    expect((await done).status).toBe('completed')
    const items = store.messages(session.id)
    expect(items.filter(i => i.type === 'user')).toHaveLength(2)
    expect(items.find(i => i.type === 'user' && i.steering)).toMatchObject({ text: '¿Cómo vas?' })
    expect(subagentsForTurn(items).map(a => a.status)).toEqual(['completed', 'completed'])
    expect(idle).toEqual([session.id])
    if (agent === 'claude') expect(items.find(i => i.type === 'usage')).toMatchObject({ usage: { inputTokens: 42 } })
  })
  it.each(['claude', 'codex'] as const)('%s detener conserva el estado cancelado sin crear otra ejecución', async agent => {
    const { service, store, session } = setup(agent, 'pending')
    const { done } = service.send(session.id, 'Delega')
    await waitFor(() => subagentsForTurn(store.messages(session.id)).length > 0)
    await service.cancel(session.id)
    expect((await done).status).toBe('cancelled')
    expect(subagentsForTurn(store.messages(session.id))[0].status).toBe('cancelled')
    expect(service.isRunning(session.id)).toBe(false)
  })
})
