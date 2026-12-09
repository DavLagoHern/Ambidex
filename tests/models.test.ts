import { describe, expect, it, vi } from 'vitest'
import type { AgentId, AgentModel, ChatItem } from '../src/shared/types'
import { DEFAULT_MODEL_POLICY } from '../src/shared/types'
import { pickEffort, pickModel } from '../src/shared/router'
import { Dispatcher } from '../src/main/agents/dispatcher'
import type { SendOptions } from '../src/main/agents/service'
import { memoryStore, tmpDir } from './helpers'

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const m = (id: string, label: string, efforts = LEVELS): AgentModel => ({ id, label, efforts })
const CATALOG: Record<AgentId, AgentModel[]> = {
  claude: [m('', 'Por defecto'), m('opus', 'Opus (último)'), m('claude-opus-5-5', 'Claude Opus 5.5'), m('claude-sonnet-5-5', 'Claude Sonnet 5.5'), m('claude-haiku-5-5', 'Claude Haiku 5.5', [])],
  codex: [m('', 'Por defecto'), m('gpt-6.1-sol', 'GPT-6.1-Sol'), m('gpt-6.1-terra', 'GPT-6.1 Terra'), m('gpt-6-astra', 'GPT-6-Astra')]
}

describe('modelo según la dificultad', () => {
  const policy = DEFAULT_MODEL_POLICY

  it('elige el modelo de cada caso entre los permitidos', () => {
    expect(pickModel('claude', 'hard', policy)).toEqual({ model: 'claude-opus-5-5', tier: 'hard', guessed: false })
    expect(pickModel('claude', 'easy', policy)).toEqual({ model: 'claude-sonnet-5-5', tier: 'easy', guessed: false })
    expect(pickModel('codex', 'easy', policy)?.model).toBe('gpt-6.1-terra')
    // sin estimación, o difícil con poca seguridad, el de las sencillas (el caro solo si se ve difícil)
    expect(pickModel('codex', undefined, policy)).toEqual({ model: 'gpt-6.1-terra', tier: 'easy', guessed: true })
    expect(pickModel('claude', 'hard', policy, undefined, 0.2)).toEqual({ model: 'claude-sonnet-5-5', tier: 'easy', guessed: true })
    expect(pickModel('claude', 'hard', policy, undefined, 0.8)?.model).toBe('claude-opus-5-5')
    expect(pickModel('claude', 'hard', policy, undefined, 0.3)?.model).toBe('claude-sonnet-5-5')
  })

  it('nunca elige un modelo sin marcar ni uno que el CLI instalado no tenga', () => {
    const ids = CATALOG.codex.map((x) => x.id)
    // un CLI antiguo sin Terra: las sencillas van al otro permitido, nunca a Astra
    expect(pickModel('codex', 'easy', policy, ids.filter((x) => x !== 'gpt-6.1-terra'))?.model).toBe('gpt-6.1-sol')
    expect(pickModel('codex', 'easy', policy, ['gpt-6-astra'])).toBeUndefined()
    expect(pickModel('claude', 'hard', { ...policy, claude: { allowed: ['claude-sonnet-5-5'], hard: 'claude-opus-5-5', easy: 'claude-sonnet-5-5' } })?.model).toBe('claude-sonnet-5-5')
    expect(pickModel('claude', 'hard', { ...policy, auto: false })).toBeUndefined()
  })
})

describe('chat único: agente y modelo de cada mensaje', () => {
  function setup(aiRoute?: (prompt: string, cwd: string) => Promise<string>) {
    const store = memoryStore()
    const project = store.openProject(tmpDir(), 'demo', null)
    // estas pruebas son del modo «decide la dificultad»; el de «ligero solo cerca del límite» tiene la suya
    store.saveSettings({ modelPolicy: { ...DEFAULT_MODEL_POLICY, lightOnlyNearLimit: false } })
    const sent: { sessionId: string; opts: SendOptions }[] = []
    const service = {
      getSession: (id: string) => store.getSession(id),
      send: (sessionId: string, _p: string, _c: string | undefined, opts: SendOptions) => {
        sent.push({ sessionId, opts })
        return { runId: 'r', done: new Promise(() => {}) }
      }
    }
    const dispatcher = new Dispatcher({ store, service: service as never, push: () => {}, settings: () => store.getSettings(), available: () => true, aiRoute, models: (a) => CATALOG[a] })
    return { store, project, dispatcher, sent }
  }

  it('las reglas deciden agente y dificultad; la conversación no fija modelo', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r1 = await s.dispatcher.sendThread(t.id, 'Diseña la arquitectura del sistema de pagos')
    expect(r1.decision).toMatchObject({ agent: 'claude', method: 'rules', model: 'claude-opus-5-5', tier: 'hard' })
    expect(r1.decision?.reason).toContain('Claude Opus 5.5 (tarea difícil)')
    expect(s.sent[0].opts.model).toBe('claude-opus-5-5')
    expect(s.store.getSession(r1.sessionId!)!.model).toBeUndefined()

    const r2 = await s.dispatcher.sendThread(t.id, 'Arregla el error del botón')
    expect(r2.decision).toMatchObject({ agent: 'codex', model: 'gpt-6.1-terra', tier: 'easy' })

    // eliges tú el agente (o lo mencionas): la dificultad sigue eligiendo el modelo
    const r3 = await s.dispatcher.sendThread(t.id, 'cambia el texto del título', { agent: 'claude' })
    expect(r3.decision).toMatchObject({ agent: 'claude', method: 'manual', model: 'claude-sonnet-5-5' })
    const r4 = await s.dispatcher.sendThread(t.id, '@codex refactoriza todo el módulo')
    expect(r4.decision).toMatchObject({ agent: 'codex', method: 'mention', model: 'gpt-6.1-sol' })
  })

  it('la orden con @ tiene prioridad sobre las señales del texto', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r = await s.dispatcher.sendThread(t.id, '@claude compara lo que hizo Codex')
    expect(r.decision).toMatchObject({ agent: 'claude', method: 'mention' })
  })

  it('en modo Haiku la IA elige el agente y las menciones explícitas van directas', async () => {
    const route = vi.fn(async () => '{"agent":"claude","difficulty":"easy"}')
    const s = setup(route)
    s.store.saveSettings({ routerMode: 'ai' })
    const t = s.dispatcher.createThread(s.project.id)
    const r = await s.dispatcher.sendThread(t.id, 'Arregla el fallo del carrito')
    expect(r.decision).toMatchObject({ agent: 'claude', method: 'ai' })
    await s.dispatcher.sendThread(t.id, '@codex arréglalo')
    expect(route).toHaveBeenCalledTimes(1)
  })

  it('en modo Haiku un error del clasificador deja el mensaje sin enviar', async () => {
    const s = setup(async () => { throw new Error('red caída') })
    s.store.saveSettings({ routerMode: 'ai' })
    const t = s.dispatcher.createThread(s.project.id)
    await expect(s.dispatcher.sendThread(t.id, 'Arregla el fallo del carrito')).rejects.toThrow('Haiku no pudo elegir un agente')
    expect(s.sent).toHaveLength(0)
  })

  it('uses powerful models above 80% weekly remaining without raising effort', async () => {
    const s = setup()
    for (const agent of ['claude', 'codex'] as const) {
      s.store.saveLimits({ agent, updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 19, resetsAt: Date.now() / 1000 + 86400 }] })
      const t = s.dispatcher.createThread(s.project.id)
      const r = await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent })
      expect(r.decision?.model).toBe(agent === 'claude' ? 'claude-opus-5-5' : 'gpt-6.1-sol')
      expect(r.decision?.effort).toBe('medium')
      expect(r.decision?.reason).toContain('cuota semanal disponible 81 %')
    }
    s.store.saveLimits({ agent: 'codex', updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 20 }] })
    const t = s.dispatcher.createThread(s.project.id)
    expect((await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent: 'codex' })).decision?.model).toBe('gpt-6.1-terra')
    s.store.saveLimits({ agent: 'claude', updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 1 }, { label: 'Semana Opus', usedPercent: 50 }] })
    expect((await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent: 'claude' })).decision?.model).toBe('claude-sonnet-5-5')
  })

  it('ligero solo cerca del límite: el potente siempre y Sonnet/Terra pasado el 95 % semanal', async () => {
    const s = setup()
    s.store.saveSettings({ modelPolicy: DEFAULT_MODEL_POLICY })
    const t = s.dispatcher.createThread(s.project.id)
    // sin datos de uso: el potente aunque la tarea sea sencilla
    expect((await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent: 'claude' })).decision?.model).toBe('claude-opus-5-5')
    for (const agent of ['claude', 'codex'] as const) {
      s.store.saveLimits({ agent, updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 90, resetsAt: Date.now() / 1000 + 86400 }] })
      const r = await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent })
      expect(r.decision?.model).toBe(agent === 'claude' ? 'claude-opus-5-5' : 'gpt-6.1-sol')
      expect(r.decision?.reason).toContain('uso semanal 90 %')
      s.store.saveLimits({ agent, updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 96, resetsAt: Date.now() / 1000 + 86400 }] })
      const r2 = await s.dispatcher.sendThread(t.id, 'Retoca el botón', { agent })
      expect(r2.decision?.model).toBe(agent === 'claude' ? 'claude-sonnet-5-5' : 'gpt-6.1-terra')
      expect(r2.decision?.reason).toContain('más del 95 %')
    }
  })

  it('manda el modelo que fijes en la conversación, también antes de que exista', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    s.store.saveLimits({ agent: 'claude', updatedAt: Date.now(), windows: [{ label: 'Semana', usedPercent: 1 }] })
    const r1 = await s.dispatcher.sendThread(t.id, 'Diseña la arquitectura', { models: { claude: 'claude-haiku-5-5' } })
    expect(r1.decision).toMatchObject({ agent: 'claude', model: 'claude-haiku-5-5' })
    expect(r1.decision?.reason).toContain('fijado')
    expect(s.store.getSession(r1.sessionId!)!.model).toBe('claude-haiku-5-5')
    const r2 = await s.dispatcher.sendThread(t.id, 'Diseña otra arquitectura')
    expect(r2.decision?.model).toBe('claude-haiku-5-5')
  })

  it('si la dificultad está sin estimar, el modelo de las sencillas; sin la opción, el de la conversación', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r1 = await s.dispatcher.sendThread(t.id, 'algo')
    expect(r1.decision).toMatchObject({ model: 'claude-sonnet-5-5', tier: 'easy' })
    expect(r1.decision?.reason).toContain('dificultad sin estimar')

    s.store.saveSettings({ modelPolicy: { ...DEFAULT_MODEL_POLICY, auto: false, autoEffort: false }, claudeModel: 'opus' })
    const t2 = s.dispatcher.createThread(s.project.id)
    const r2 = await s.dispatcher.sendThread(t2.id, 'otra cosa', { agent: 'claude' })
    expect(r2.decision?.model).toBeUndefined()
    expect(s.store.getSession(r2.sessionId!)!.model).toBe('opus')
    expect(s.sent.at(-1)?.opts.model).toBeUndefined()
  })

  it('un cambio acotado conserva modelo ligero y razonamiento medio', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r = await s.dispatcher.sendThread(t.id, 'Al pulsar los gastos abre un popup y dime de dónde salen los porcentajes', { agent: 'codex' })
    expect(r.decision).toMatchObject({ model: 'gpt-6.1-terra', effort: 'medium' })
  })

  it('las reglas conservan el razonamiento medio incluso cuando el alcance justifica el modelo potente', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r = await s.dispatcher.sendThread(t.id, 'Investiga el interbloqueo al procesar pagos', { agent: 'codex' })
    expect(r.decision).toMatchObject({ model: 'gpt-6.1-sol', effort: 'medium' })
    expect(s.sent.at(-1)?.opts.effort).toBe('medium')
    expect(s.store.getSession(r.sessionId!)!.effort).toBeUndefined()
  })

  it('razonamiento: manda el que fijes; un modelo sin niveles no recibe ninguno; se puede apagar', async () => {
    const s = setup()
    const t = s.dispatcher.createThread(s.project.id)
    const r1 = await s.dispatcher.sendThread(t.id, 'algo difícil', { agent: 'claude', efforts: { claude: 'max' } })
    expect(r1.decision).toMatchObject({ effort: 'max' })
    expect(r1.decision?.reason).toContain('razonamiento máximo (fijado)')
    expect(s.store.getSession(r1.sessionId!)!.effort).toBe('max')

    const t2 = s.dispatcher.createThread(s.project.id)
    const r2 = await s.dispatcher.sendThread(t2.id, 'otra', { agent: 'claude', models: { claude: 'claude-haiku-5-5' } })
    expect(r2.decision?.effort).toBeUndefined()
    expect(s.sent.at(-1)?.opts.effort).toBeUndefined()

    s.store.saveSettings({ modelPolicy: { ...DEFAULT_MODEL_POLICY, autoEffort: false }, claudeEffort: 'xhigh' })
    const t3 = s.dispatcher.createThread(s.project.id)
    const r3 = await s.dispatcher.sendThread(t3.id, 'otra más', { agent: 'claude' })
    expect(r3.decision?.effort).toBeUndefined()
    expect(s.store.getSession(r3.sessionId!)!.effort).toBe('xhigh')
  })
})

describe('chat único: lo que hizo el otro agente', () => {
  it('el que entra recibe lo que se pidió, qué ficheros cambió el otro y cómo terminó', async () => {
    const store = memoryStore()
    const dir = tmpDir()
    const project = store.openProject(dir, 'demo', null)
    const sent: { sessionId: string; context?: string }[] = []
    const service = {
      getSession: (id: string) => store.getSession(id),
      send: (sessionId: string, _p: string, context: string | undefined) => {
        sent.push({ sessionId, context })
        return { runId: 'r', done: new Promise(() => {}) }
      }
    }
    const dispatcher = new Dispatcher({ store, service: service as never, push: () => {}, settings: () => store.getSettings(), available: () => true, models: (a) => CATALOG[a] })
    const t = dispatcher.createThread(project.id)
    const r = await dispatcher.sendThread(t.id, 'pon un degradado con el color del proyecto', { agent: 'codex' })
    // lo que habría escrito Codex en su turno
    const items = [
      { id: 'u1', type: 'user', text: 'pon un degradado con el color del proyecto', at: 10 },
      { id: 'f1', type: 'files', files: [{ path: `${dir}/src/styles.css`, change: 'edit' }, { path: `${dir}/src/App.tsx`, change: 'edit' }] },
      { id: 'a1', type: 'assistant', text: 'Hecho: degradado arriba del espacio de trabajo.' }
    ] as ChatItem[]
    items.forEach((it, i) => store.upsertMessage(r.sessionId!, i, null, it))

    await dispatcher.sendThread(t.id, 'quita el degradado', { agent: 'claude' })
    const ctx = sent.at(-1)!.context!
    expect(ctx).toContain('<conversacion_previa>')
    expect(ctx).toContain('Usuario: pon un degradado con el color del proyecto')
    expect(ctx).toContain('Ficheros que cambió: src/styles.css (edit), src/App.tsx (edit)')
    expect(ctx).toContain('Codex: Hecho: degradado arriba del espacio de trabajo.')
  })
})

describe('cola: «Enviar ya»', () => {
  it.each(['claude', 'codex'] as const)('en el chat individual de %s, enviar encola y solo «Enviar ahora» entra en el turno actual', async (agent) => {
    const store = memoryStore()
    const cwd = tmpDir()
    const project = store.openProject(cwd, 'demo', null)
    const session = store.createSession(project.id, cwd, { agent })
    let running = false
    const send = vi.fn(() => {
      running = true
      return { runId: 'run', done: new Promise(() => {}) }
    })
    const steer = vi.fn(async () => true)
    const service = { send, steer, isRunning: () => running }
    const dispatcher = new Dispatcher({ store, service: service as never, push: () => {}, settings: () => store.getSettings(), available: () => true })

    expect(dispatcher.sendSession(session.id, 'Primero')).toEqual({ runId: 'run' })
    expect(dispatcher.sendSession(session.id, 'Segundo', 'Contexto', ['image.png'])).toEqual({ queued: true })
    expect(dispatcher.sendSession(session.id, 'Tercero')).toEqual({ queued: true })
    expect(steer).not.toHaveBeenCalled()
    const queue = store.listQueue(project.id)
    expect(queue.map(q => q.prompt)).toEqual(['Segundo', 'Tercero'])

    expect(await dispatcher.sendNow(queue[0].id)).toBe('sent')
    expect(steer).toHaveBeenCalledExactlyOnceWith(session.id, 'Segundo', 'Contexto', ['image.png'])
    steer.mockResolvedValueOnce(false)
    expect(await dispatcher.sendNow(queue[1].id)).toBe('queued')
    expect(store.listQueue(project.id).map(q => q.prompt)).toEqual(['Tercero'])
    running = false
    await dispatcher.onIdle(session)
    expect(send.mock.calls).toHaveLength(2)
    expect(send).toHaveBeenLastCalledWith(session.id, 'Tercero', undefined, { images: undefined })
    expect(store.listQueue(project.id)).toEqual([])
  })

  it('si el turno acaba durante «Enviar ahora», ese mensaje se entrega una sola vez', async () => {
    const store = memoryStore()
    const cwd = tmpDir()
    const project = store.openProject(cwd, 'demo', null)
    const session = store.createSession(project.id, cwd, { agent: 'codex' })
    let running = true
    let finishSteer!: (accepted: boolean) => void
    const service = {
      send: vi.fn(() => {
        running = true
        return { runId: 'run', done: new Promise(() => {}) }
      }),
      steer: () => new Promise<boolean>(resolve => { finishSteer = resolve }),
      isRunning: () => running
    }
    const dispatcher = new Dispatcher({ store, service: service as never, push: () => {}, settings: () => store.getSettings(), available: () => true })
    dispatcher.sendSession(session.id, 'Adelantar')
    dispatcher.sendSession(session.id, 'Dejar en cola')
    const sending = dispatcher.sendNow(store.nextQueued({ sessionId: session.id })!.id)
    running = false
    await dispatcher.onIdle(session)
    expect(service.send).not.toHaveBeenCalled()

    finishSteer(true)
    expect(await sending).toBe('sent')
    expect(service.send).toHaveBeenCalledExactlyOnceWith(session.id, 'Dejar en cola', undefined, { images: undefined })
    expect(store.listQueue(project.id)).toEqual([])
  })

  it('si no admite entrada mantiene la cola y nunca cancela el turno', async () => {
    const store = memoryStore()
    const project = store.openProject(tmpDir(), 'demo', null)
    const running = new Set<string>()
    const cancelled: string[] = []
    const service = {
      getSession: (id: string) => {
        const s = store.getSession(id)
        return s && { ...s, running: running.has(id) }
      },
      send: (sessionId: string) => {
        running.add(sessionId)
        return { runId: 'r', done: new Promise(() => {}) }
      },
      isRunning: (id: string) => running.has(id),
      // como Codex: no admite mensajes a mitad de turno
      steer: () => false,
      cancel: async (id: string) => void cancelled.push(id)
    }
    const dispatcher = new Dispatcher({ store, service: service as never, push: () => {}, settings: () => store.getSettings(), available: () => true, models: (a) => CATALOG[a] })
    const t = dispatcher.createThread(project.id)
    await dispatcher.sendThread(t.id, 'primero', { agent: 'claude' })
    const a = await dispatcher.sendThread(t.id, 'en cola 1', { agent: 'claude' })
    const b = await dispatcher.sendThread(t.id, 'en cola 2', { agent: 'claude' })
    expect(a.queued && b.queued).toBeTruthy()
    // sin permiso para interrumpir: no se toca nada y la cola sigue igual
    await dispatcher.sendNow(b.queued!.id)
    expect(store.nextQueued({ threadId: t.id })?.prompt).toBe('en cola 1')
    await dispatcher.sendNow(b.queued!.id)
    expect(cancelled).toEqual([])
    expect(store.nextQueued({ threadId: t.id })?.prompt).toBe('en cola 1')
    expect(store.listQueue(project.id)).toHaveLength(2)
    // con el agente libre sale en el acto
    running.clear()
    expect(await dispatcher.sendNow(a.queued!.id)).toBe('sent')
    expect(store.listQueue(project.id).map((q) => q.prompt)).toEqual(['en cola 2'])
  })
})

describe('razonamiento automático', () => {
  it('nunca baja de medio; alto si es muy difícil; muy alto solo si es ultra; respeta los niveles del modelo', () => {
    expect(pickEffort(undefined, undefined)).toEqual({ effort: 'medium', level: 'medium', sure: false })
    expect(pickEffort('easy', 0.95)).toMatchObject({ effort: 'medium' })
    expect(pickEffort('hard', 0.75)).toMatchObject({ effort: 'medium', sure: false })
    expect(pickEffort('hard', 0.9)).toMatchObject({ effort: 'high', sure: true })
    expect(pickEffort('hard', 0.9, undefined, 0.8)).toMatchObject({ effort: 'high' })
    expect(pickEffort('hard', 0.95, undefined, 0.95)).toMatchObject({ effort: 'xhigh', sure: true })
    // ultra sin ser difícil seguro no sube
    expect(pickEffort('easy', 0.95, undefined, 0.99)).toMatchObject({ effort: 'medium' })
    // modelo sin «muy alto»: alto; sin «alto»: medio; sin niveles: ninguno
    expect(pickEffort('hard', 0.95, ['low', 'medium', 'high'], 0.95)).toMatchObject({ effort: 'high' })
    expect(pickEffort('hard', 0.9, ['low', 'medium'])).toMatchObject({ effort: 'medium', sure: false })
    expect(pickEffort('hard', 0.9, []).effort).toBeUndefined()
  })
})
