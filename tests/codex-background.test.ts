import { existsSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexLiveProcess } from '../src/main/agents/codex-live'
import type { CodexApprovalHandler } from '../src/main/agents/codex-approvals'
import { cleanupTmp, tmpDir, waitFor } from './helpers'
const active: CodexLiveProcess[] = []
afterEach(async () => { await Promise.all(active.splice(0).map(p => p.cancel(50))); cleanupTmp() })
function run(mode: string, handler?: CodexApprovalHandler) {
  const cwd = tmpDir(), log = join(cwd, 'rpc.jsonl'), output: any[] = []
  const proc = new CodexLiveProcess({ bin: process.execPath, args: [resolve(__dirname, 'fixtures/fake-codex-background.mjs')], cwd,
    env: { ...process.env, FAKE_BACKGROUND_MODE: mode, FAKE_RPC_LOG: log }, stdin: 'Trabaja' }, { cwd },
    { onStdout: line => output.push(JSON.parse(line)), onStderr: () => {} }, handler)
  active.push(proc)
  function rpc() {
    if (!existsSync(log)) return []
    // El proceso hijo puede estar escribiendo la última línea mientras se consulta.
    return readFileSync(log, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line))
  }
  return { proc, output, rpc }
}
describe('continuación de Codex tras los subagentes', () => {
  it.each(['background', 'legacy', 'failed-child'])('espera y retoma el padre en el mismo hilo: %s', async mode => {
    const { proc, output, rpc } = run(mode)
    await waitFor(() => output.some(o => o.item?.id === 'spawn'))
    expect(proc.inputOpen).toBe(true)
    expect(output.some(o => o.type === 'turn.completed')).toBe(false)
    expect((await proc.done).code).toBe(0)
    const starts = rpc().filter(r => r.method === 'turn/start')
    expect(starts).toHaveLength(2)
    expect(starts[1].params.threadId).toBe('parent')
    expect(output.filter(o => o.type === 'turn.completed')).toHaveLength(1)
    expect(output.some(o => o.item?.text === 'Resultados revisados')).toBe(true)
  })
  it.each(['native', 'native-during-poll'])('no duplica una continuación nativa: %s', async mode => {
    const { proc, rpc, output } = run(mode)
    expect((await proc.done).code).toBe(0)
    expect(rpc().filter(r => r.method === 'turn/start')).toHaveLength(1)
    expect(output.filter(o => o.type === 'turn.completed')).toHaveLength(1)
  })
  it('el permiso del hijo sigue pendiente después del fin del turno padre; un hilo ajeno se deniega', async () => {
    let reply!: (v: { action: 'allow' }) => void
    let signal!: AbortSignal
    const seen: string[] = []
    const { proc, rpc } = run('approval', { request: (r, s) => {
      seen.push(r.subagent!); signal = s
      return new Promise(resolve => { reply = resolve })
    } })
    await waitFor(() => seen.length > 0)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(seen).toEqual(['worker'])
    expect(signal.aborted).toBe(false)
    expect(rpc().find(r => r.id === 'rogue-permission')?.result.decision).toBe('decline')
    reply({ action: 'allow' })
    expect((await proc.done).code).toBe(0)
    expect(rpc().find(r => r.id === 'child-permission')?.result.decision).toBe('accept')
  })
  it('cancelar durante la espera impide retomar', async () => {
    const { proc, output, rpc } = run('pending')
    await waitFor(() => output.some(o => o.item?.id === 'spawn'))
    await proc.cancel(50)
    expect((await proc.done).cancelled).toBe(true)
    expect(rpc().filter(r => r.method === 'turn/start')).toHaveLength(1)
  })
  it('con varios subagentes no retoma al acabar solo el primero', async () => {
    const { proc, rpc } = run('multi')
    await waitFor(() => rpc().some(r => r.method === 'thread/read'))
    expect(rpc().filter(r => r.method === 'turn/start')).toHaveLength(1)
    expect(proc.inputOpen).toBe(true)
    expect((await proc.done).code).toBe(0)
    expect(rpc().filter(r => r.method === 'thread/start')).toHaveLength(1)
    expect(rpc().filter(r => r.method === 'turn/start')).toHaveLength(2)
    expect(rpc().filter(r => r.method === 'thread/read' && r.params.threadId === 'worker-2').length).toBeGreaterThan(1)
  })
  it('acepta mensajes al padre entre turnos y durante un turno sin perder varios hijos', async () => {
    const { proc, rpc, output } = run('multi-steer')
    await waitFor(() => output.some(o => o.item?.id === 'spawn'))
    expect(await proc.steer('¿Cómo vas?')).toBe(true)
    expect(await proc.steer('Conserva también la revisión')).toBe(true)
    expect(rpc().filter(r => r.method === 'thread/start')).toHaveLength(1)
    expect((await proc.done).code).toBe(0)
    const starts = rpc().filter(r => r.method === 'turn/start')
    expect(starts).toHaveLength(3)
    expect(starts[1].params.input[0].text).toBe('¿Cómo vas?')
    expect(rpc().find(r => r.method === 'turn/steer')?.params.input[0].text).toBe('Conserva también la revisión')
    expect(output.filter(o => o.type === 'turn.completed')).toHaveLength(1)
  })
  it('un error al consultar no se presenta como finalización correcta', async () => {
    const { proc, output } = run('read-error')
    expect((await proc.done).code).toBe(1)
    expect(output.some(o => o.type === 'turn.failed' && o.error.message.includes('subagentes'))).toBe(true)
  })
})
