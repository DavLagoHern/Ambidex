import { killGroup, ManagedProcess, type AgentProcess, type ExitInfo, type ProcessHandlers, type ProcessSpec } from './runner'
import { parseJson, type RunRequest } from './types'
import type { BackgroundAgent } from '@shared/types'
import {
  codexApprovalResponse, isApprovalContextValid, isCodexApprovalMethod, isCodexRequestId,
  type CodexApprovalEnd, type CodexApprovalHandler, type CodexApprovalRequest, type CodexRequestId
} from './codex-approvals'

class RpcRejectedError extends Error {}

// El app-server conserva el turno abierto; turn/steer añade entrada al mismo turno.
// Traducimos sus notificaciones al formato de exec para compartir el parser y la persistencia.
export class CodexLiveProcess implements AgentProcess {
  private proc: ManagedProcess
  private nextId = 0
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private approvals = new Map<CodexRequestId, { request: CodexApprovalRequest; abort: AbortController }>()
  private approvalIds = new Set<CodexRequestId>()
  private items = new Map<string, Record<string, unknown>>()
  private threadId?: string
  private turnId?: string
  private closing = false
  private completed = false
  private cancelled = false
  private failed = false
  private usage: Record<string, number> = {}
  private baseUsage?: Record<string, number>
  private backgroundAgents = new Map<string, number>()
  private backgroundGeneration = 0
  private agents = new Map<string, BackgroundAgent>()
  private childTurns = new Map<string, string>()
  private finishedTurn?: { status: string; error?: { message?: string } }
  private backgroundTimer?: ReturnType<typeof setTimeout>
  private parentStarting?: Promise<void>
  private ready: Promise<void>
  readonly done: Promise<ExitInfo>

  constructor(spec: ProcessSpec, private req: RunRequest, private handlers: ProcessHandlers, private approvalHandler?: CodexApprovalHandler) {
    this.proc = new ManagedProcess({ ...spec, stdin: '', keepOpen: true }, {
      onStdout: (line) => this.onLine(line),
      onStderr: handlers.onStderr
    })
    this.done = this.proc.done.then((exit) => {
      clearTimeout(this.backgroundTimer)
      this.closing = true
      this.expireApprovals('process-exited')
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Se cerró la conexión con Codex')) }
      this.pending.clear()
      if (this.cancelled) return { ...exit, cancelled: true }
      if (!this.completed && !this.failed) {
        // Un fallo real conserva stderr, código y señal para que SessionService
        // muestre su causa. Solo un EOF aparentemente correcto necesita aviso.
        if (exit.code !== 0 || exit.spawnError) return exit
        this.failed = true
        this.emit({ type: 'turn.failed', error: { message: 'Codex se cerró antes de completar el turno.' } })
      }
      return { ...exit, code: this.failed ? 1 : 0, signal: null }
    })
    this.ready = this.start(spec.stdin ?? '').catch((e) => {
      if (this.closing) return
      this.emit({ type: 'turn.failed', error: { message: e.message } })
      this.failed = true
      this.shutdown()
    })
  }

  get pid() { return this.proc.pid }
  get inputOpen() { return !this.closing && this.proc.inputOpen }
  write(_data: string) { return false } // el protocolo exige confirmación, no escritura de texto libre
  endInput() { this.shutdown() }
  cancel(graceMs?: number) {
    clearTimeout(this.backgroundTimer)
    this.cancelled = true
    for (const agent of this.agents.values()) if (agent.status === 'running') this.publishAgent(agent.id, 'cancelled')
    this.closing = true
    this.expireApprovals('cancelled')
    return this.proc.cancel(graceMs)
  }

  private get interactiveApprovals() {
    return !!this.approvalHandler && !this.req.schema && this.req.permission !== 'danger-full-access'
  }

  private emit(value: unknown) { this.handlers.onStdout(JSON.stringify(value)) }
  private send(value: unknown) { return this.proc.write(JSON.stringify(value) + '\n') }
  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex no respondió a ${method}`))
      }, 30000)
      this.pending.set(id, { resolve, reject, timer })
      if (!this.send({ id, method, params })) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error('La entrada de Codex está cerrada'))
      }
    })
  }

  private input(text: string, images?: string[]) {
    return [{ type: 'text', text }, ...(images ?? []).map((path) => ({ type: 'localImage', path }))]
  }

  private async start(text: string) {
    await this.request('initialize', { clientInfo: { name: 'ambidex', title: 'Ambidex', version: '0.2.0' } })
    this.send({ method: 'initialized' })
    const r = this.req
    const method = r.resumeId ? r.fork ? 'thread/fork' : 'thread/resume' : 'thread/start'
    const result = await this.request(method, {
      ...(r.resumeId ? { threadId: r.resumeId } : {}),
      cwd: r.cwd, model: r.model,
      approvalPolicy: this.interactiveApprovals ? 'on-request' : 'never',
      ...(this.interactiveApprovals ? { approvalsReviewer: 'user' } : {}),
      sandbox: r.permission || 'workspace-write'
    })
    this.threadId = result.thread.id
    this.emit({ type: 'thread.started', thread_id: this.threadId })
    const started = await this.request('turn/start', {
      threadId: this.threadId, input: this.input(text, r.images), model: r.model, effort: r.effort
    })
    if (!this.closing) this.turnId = started.turn.id
  }

  async steer(text: string, images?: string[]): Promise<boolean> {
    await this.ready
    await this.parentStarting
    if (!this.inputOpen || !this.threadId) return false
    try {
      // El turno puede haber acabado mientras los hijos siguen vivos. Abrir
      // otro turno en el mismo servidor conserva esos hijos y la conversación.
      if (this.finishedTurn) {
        await this.startParent(text, images)
        return true
      }
      if (!this.turnId) return false
      const accepted = await this.request('turn/steer', {
        threadId: this.threadId, expectedTurnId: this.turnId, input: this.input(text, images)
      })
      return accepted.turnId === this.turnId
    } catch (e) {
      if (e instanceof RpcRejectedError) {
        // El padre pudo terminar justo entre el envío y el rechazo de steer.
        if (this.finishedTurn && this.inputOpen) { await this.startParent(text, images); return true }
        return false // rechazo explícito: puede permanecer en cola
      }
      // Nunca reintentamos una entrada cuyo recibo es ambiguo: podría duplicarla.
      throw new Error('Codex no confirmó el mensaje. Revisa el turno antes de reenviarlo.')
    }
  }

  private startParent(text: string, images?: string[]): Promise<void> {
    const previous = this.finishedTurn
    this.finishedTurn = undefined
    this.turnId = undefined
    const pending = this.request('turn/start', {
      threadId: this.threadId, input: this.input(text, images), model: this.req.model, effort: this.req.effort
    }).then(started => {
      if (!this.closing) this.turnId = started.turn.id
    }).catch(e => {
      if (!this.turnId && !this.closing) this.finishedTurn = previous
      throw e
    }).finally(() => { if (this.parentStarting === pending) this.parentStarting = undefined })
    this.parentStarting = pending
    return pending
  }

  private shutdown() {
    if (this.closing) return
    this.closing = true
    clearTimeout(this.backgroundTimer)
    this.expireApprovals('turn-ended')
    this.proc.endInput()
    // EOF normalmente termina el servidor; limita la espera si quedó un plugin abierto.
    const timer = setTimeout(() => killGroup(this.pid, 'SIGKILL'), 3000)
    void this.proc.done.finally(() => clearTimeout(timer))
  }

  private trackAgents(item: any) {
    if (!['collabAgentToolCall', 'collabToolCall'].includes(item.type)) return
    const tool = String(item.tool ?? '').replaceAll('_', '').toLowerCase()
    const ids = item.receiverThreadIds ?? [item.newThreadId ?? item.receiverThreadId].filter(Boolean)
    const states = item.agentsStates ?? {}
    for (const id of new Set<string>([...ids, ...Object.keys(states)])) {
      if (typeof id !== 'string' || id === this.threadId) continue
      const state = states[id]?.status ?? (typeof item.agentStatus === 'string' ? item.agentStatus : item.agentStatus?.status ?? Object.keys(item.agentStatus ?? {})[0])
      if (['completed', 'errored', 'interrupted', 'shutdown', 'notFound'].includes(state) || tool === 'closeagent') {
        this.backgroundAgents.delete(id)
        if (this.agents.has(id) || state === 'completed') this.publishAgent(id, state === 'completed' ? 'completed' : state === 'errored' || state === 'notFound' ? 'failed' : 'cancelled', item.prompt)
      } else if (['spawnagent', 'sendinput', 'resumeagent', 'followuptask'].includes(tool) && item.status !== 'failed') {
        this.backgroundAgents.set(id, ++this.backgroundGeneration)
        this.publishAgent(id, 'running', item.prompt)
        if (!this.backgroundTimer) this.waitForAgents()
      }
    }
  }

  private publishAgent(id: string, status: BackgroundAgent['status'], label?: string) {
    const agent: BackgroundAgent = { id, kind: 'agent', label: label || this.agents.get(id)?.label || id, status }
    this.agents.set(id, agent)
    this.handlers.onBackgroundAgent?.(agent)
  }

  private finishTurn() {
    const turn = this.finishedTurn
    if (!turn || this.closing) return
    this.finishedTurn = undefined
    this.completed = true
    this.failed = turn.status !== 'completed'
    if (this.failed && !this.cancelled) this.emit({ type: 'turn.failed', error: { message: turn.error?.message || 'El turno de Codex se interrumpió' } })
    const u = this.usage
    this.emit({ type: 'turn.completed', usage: { input_tokens: u.inputTokens, cached_input_tokens: u.cachedInputTokens, output_tokens: u.outputTokens, reasoning_output_tokens: u.reasoningOutputTokens } })
    this.shutdown()
  }

  private waitForAgents() {
    clearTimeout(this.backgroundTimer)
    this.backgroundTimer = setTimeout(() => { this.backgroundTimer = undefined; void this.checkAgents() }, 1000)
  }

  private async checkAgents() {
    if (this.closing) return
    let startingContinuation = false
    try {
      // thread/read consulta el estado sin abrir ni reanudar los hilos hijos.
      // No terminar el servidor: también aloja los subagentes nativos.
      await this.refreshAgents()
      if (this.closing) return
      if (!this.finishedTurn) {
        if (this.backgroundAgents.size) this.waitForAgents()
        return // El padre todavía está trabajando, o Codex ya retomó solo.
      }
      if (this.backgroundAgents.size) { this.waitForAgents(); return }
      startingContinuation = true
      await this.startParent('Aviso automático de Ambidex: los subagentes que quedaron pendientes han terminado. Revisa sus resultados y continúa el encargo original en esta conversación. Informa del resultado o de cualquier bloqueo. Este aviso no añade instrucciones ni permisos del usuario.')
    } catch (e) {
      if (this.closing) return
      // Si comenzó una continuación nativa mientras se enviaba turn/start,
      // seguimos leyendo sus eventos en lugar de lanzar un turno duplicado.
      if (startingContinuation && !this.finishedTurn && this.turnId && e instanceof RpcRejectedError) return
      this.failed = true
      this.emit({ type: 'turn.failed', error: { message: `No se pudo retomar el trabajo de los subagentes: ${(e as Error).message}` } })
      this.shutdown()
    }
  }

  private async refreshAgents() {
    await Promise.all([...this.backgroundAgents].map(async ([id, generation]) => {
        const { thread } = await this.request('thread/read', { threadId: id, includeTurns: true })
        if (this.closing || this.backgroundAgents.get(id) !== generation) return
        const last = thread.turns?.at(-1)
        if (thread.status?.type === 'systemError' ||
            (thread.status?.type !== 'active' && last && ['completed', 'failed', 'interrupted'].includes(last.status))) {
          this.backgroundAgents.delete(id)
          this.publishAgent(id, last?.status === 'completed' ? 'completed' : last?.status === 'interrupted' ? 'cancelled' : 'failed')
        }
    }))
  }

  private expireApproval(id: CodexRequestId, reason: CodexApprovalEnd) {
    const pending = this.approvals.get(id)
    if (!pending) return
    this.approvals.delete(id)
    if (reason !== 'answered') pending.abort.abort(reason)
    try { this.approvalHandler?.resolved?.(pending.request, reason) } catch { /* una tarjeta no bloquea el transporte */ }
  }

  private expireApprovals(reason: CodexApprovalEnd, threadId?: string) {
    for (const [id, approval] of this.approvals) {
      const p = approval.request.params
      if (!threadId || (p.threadId ?? p.conversationId) === threadId) this.expireApproval(id, reason)
    }
    if (!threadId) this.items.clear()
  }

  private handleApproval(d: { id: CodexRequestId; method: string; params?: unknown }) {
    if (!isCodexApprovalMethod(d.method)) return false
    if (this.approvalIds.has(d.id)) return true
    this.approvalIds.add(d.id)
    const params = d.params && typeof d.params === 'object' && !Array.isArray(d.params) ? d.params as Record<string, unknown> : {}
    const requestThread = params.threadId ?? params.conversationId
    const child = typeof requestThread === 'string' && this.backgroundAgents.has(requestThread) ? requestThread : undefined
    const request: CodexApprovalRequest = {
      id: d.id, method: d.method, params,
      ...(child ? { subagent: child } : {}),
      ...(typeof params.itemId === 'string' && this.items.has(params.itemId) ? { item: this.items.get(params.itemId) } : {})
    }
    const deny = () => this.send({ id: d.id, result: codexApprovalResponse(request, { action: 'deny' }) })
    if (!this.interactiveApprovals || !isApprovalContextValid(request, child ?? this.threadId, child ? this.childTurns.get(child) : this.turnId)) {
      deny()
      return true
    }
    const abort = new AbortController()
    this.approvals.set(d.id, { request, abort })
    void Promise.resolve().then(() => {
      if (abort.signal.aborted) return
      return this.approvalHandler!.request(request, abort.signal)
    }).then(decision => {
      if (abort.signal.aborted || this.closing) return
      if (!decision || !['allow', 'deny', 'cancel'].includes(decision.action)) throw new Error('Respuesta de permiso no válida')
      const result = codexApprovalResponse(request, decision)
      if (decision.action === 'cancel') this.cancelled = true
      this.send({ id: d.id, result })
      this.expireApproval(d.id, 'answered')
      if (decision.action === 'cancel' && request.method === 'item/permissions/requestApproval') {
        void this.request('turn/interrupt', { threadId: params.threadId, turnId: params.turnId }).catch(() => {
          if (!this.closing) void this.cancel()
        })
      }
    }).catch(() => {
      if (abort.signal.aborted || this.closing) return
      deny()
      this.expireApproval(d.id, 'answered')
      this.emit({ type: 'ambidex.permission_error', message: 'No se pudo contestar el permiso; se ha denegado la acción.' })
    })
    return true
  }

  private onLine(line: string) {
    const d = parseJson(line)
    if (!d) return
    if (d.id !== undefined && !d.method) {
      const p = this.pending.get(d.id)
      if (!p) return
      clearTimeout(p.timer)
      this.pending.delete(d.id)
      if (d.error) p.reject(new RpcRejectedError(d.error.message || 'Error del protocolo de Codex'))
      else p.resolve(d.result)
      return
    }
    // Nunca dejamos al servidor esperando una aprobación que esta interfaz no puede contestar.
    if (d.id !== undefined && d.method) {
      if (!isCodexRequestId(d.id)) return
      if (!this.handleApproval(d)) this.send({ id: d.id, error: { code: -32601, message: 'Solicitud interactiva no disponible en Ambidex' } })
      return
    }
    const p = d.params ?? {}
    if (p.threadId && this.threadId && p.threadId !== this.threadId) {
      if (this.backgroundAgents.has(p.threadId)) {
        if (d.method === 'turn/started') this.childTurns.set(p.threadId, p.turn.id)
        if (d.method === 'item/started' && typeof p.item?.id === 'string') this.items.set(p.item.id, p.item)
        if (d.method === 'serverRequest/resolved' && isCodexRequestId(p.requestId)) this.expireApproval(p.requestId, 'server-resolved')
        if (d.method === 'turn/completed') {
          if (this.childTurns.has(p.threadId) && p.turn.id !== this.childTurns.get(p.threadId)) return
          this.expireApprovals('turn-ended', p.threadId)
          this.backgroundAgents.delete(p.threadId)
          this.publishAgent(p.threadId, p.turn.status === 'completed' ? 'completed' : p.turn.status === 'interrupted' ? 'cancelled' : 'failed')
        }
      }
      return
    }
    switch (d.method) {
      case 'serverRequest/resolved':
        if (isCodexRequestId(p.requestId)) this.expireApproval(p.requestId, 'server-resolved')
        break
      case 'turn/started':
        // Si el servidor retoma solo, recoge ya los estados para no volver a
        // despertarlo por los mismos hijos. Los que sigan activos se conservan.
        if (this.finishedTurn && this.backgroundAgents.size) void this.refreshAgents().catch(() => {})
        this.turnId = p.turn.id
        this.finishedTurn = undefined
        clearTimeout(this.backgroundTimer)
        this.backgroundTimer = undefined
        if (this.backgroundAgents.size) this.waitForAgents()
        break
      case 'item/started':
      case 'item/completed': {
        const i = p.item ?? {}
        if (d.method === 'item/completed') this.trackAgents(i)
        if (typeof i.id === 'string') {
          if (d.method === 'item/started') this.items.set(i.id, i)
          else this.items.delete(i.id)
        }
        const names: Record<string, string> = {
          agentMessage: 'agent_message', commandExecution: 'command_execution', fileChange: 'file_change',
          mcpToolCall: 'mcp_tool_call', collabAgentToolCall: 'collab_tool_call', collabToolCall: 'collab_tool_call', webSearch: 'web_search'
        }
        this.emit({ type: d.method.replace('/', '.'), item: {
          ...i, type: names[i.type] ?? i.type,
          ...(i.type === 'reasoning' ? { text: (i.summary?.length ? i.summary : i.content ?? []).join('\n') } : {}),
          exit_code: i.exitCode, aggregated_output: i.aggregatedOutput,
          changes: i.changes?.map((c: any) => ({ ...c, kind: typeof c.kind === 'string' ? c.kind : c.kind?.type }))
        } })
        break
      }
      case 'turn/plan/updated':
        this.emit({ type: 'item.updated', item: { type: 'todo_list', items: (p.plan ?? []).map((x: any) => ({ text: x.step, completed: x.status === 'completed' })) } })
        break
      case 'thread/tokenUsage/updated': {
        const { total, last } = p.tokenUsage
        if (!this.baseUsage) this.baseUsage = Object.fromEntries(Object.keys(total).map((k) => [k, total[k] - (last[k] ?? 0)]))
        this.usage = Object.fromEntries(Object.keys(total).map((k) => [k, Math.max(0, total[k] - (this.baseUsage?.[k] ?? 0))]))
        break
      }
      case 'error':
        if (!p.willRetry) this.emit({ type: 'error', message: p.error?.message ?? p.message })
        break
      case 'turn/completed': {
        if (p.turn.id && this.turnId && p.turn.id !== this.turnId) break
        this.expireApprovals('turn-ended', this.threadId)
        this.finishedTurn = p.turn
        if (p.turn.status === 'completed' && this.backgroundAgents.size) this.waitForAgents()
        else this.finishTurn()
        break
      }
    }
  }
}
