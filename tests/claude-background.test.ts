import { resolve } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaudeLiveProcess } from '../src/main/agents/claude-live'
import type { BackgroundAgent } from '../src/shared/types'
import { cleanupTmp, tmpDir, waitFor } from './helpers'
const active: ClaudeLiveProcess[] = []
afterEach(async () => { await Promise.all(active.splice(0).map(p => p.cancel(50))); cleanupTmp() })
function run(mode: string) {
  const cwd = tmpDir(), output: any[] = [], agents: BackgroundAgent[] = []
  const proc = new ClaudeLiveProcess({ bin: process.execPath, args: [resolve(__dirname, 'fixtures/fake-claude-background.mjs')], cwd,
    env: { ...process.env, FAKE_BACKGROUND_MODE: mode }, stdin: '{}\n' }, { cwd },
    { onStdout: line => output.push(JSON.parse(line)), onStderr: () => {}, onBackgroundAgent: a => agents.push(a) })
  active.push(proc)
  return { proc, output, agents }
}
describe('tareas y reanudaciones de Claude', () => {
  it.each(['background', 'reuse'])('espera la respuesta posterior y distingue ejecuciones de la misma tarea: %s', async mode => {
    const { proc, output, agents } = run(mode)
    expect((await proc.done).code).toBe(0)
    expect(output.filter(o => o.type === 'result')).toEqual([expect.objectContaining({ usage: { input_tokens: 30 } })])
    expect(agents.filter(a => a.status === 'running').map(a => a.id)).toEqual(mode === 'reuse' ? ['run-1', 'run-2'] : ['run-1'])
    expect(agents.at(-1)?.status).toBe('completed')
  })
  it('cancelar publica los subagentes detenidos y no retoma', async () => {
    const { proc, agents } = run('pending')
    await waitFor(() => agents.length > 0)
    await proc.cancel(50)
    expect((await proc.done).cancelled).toBe(true)
    expect(agents.at(-1)?.status).toBe('cancelled')
  })
  it('salir con tareas pendientes se registra como fallo', async () => {
    const { proc, output } = run('exit-early')
    expect((await proc.done).code).toBe(1)
    expect(output.some(o => o.is_error)).toBe(true)
  })
})
