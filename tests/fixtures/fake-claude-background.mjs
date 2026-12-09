import { createInterface } from 'node:readline'
const mode = process.env.FAKE_BACKGROUND_MODE
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const result = (tokens, extra = {}) => send({ type: 'result', is_error: false, result: 'Listo', usage: { input_tokens: tokens }, ...extra })
const start = run_id => send({ type: 'system', subtype: 'task_started', task_id: 'worker', run_id, task_type: 'local_agent', description: 'Medir HUD', is_backgrounded: true })
const end = run_id => send({ type: 'system', subtype: 'task_notification', task_id: 'worker', run_id, status: 'completed' })
let started = false, steered = false
createInterface({ input: process.stdin }).on('line', () => {
  if (started) {
    if (mode === 'multi-steer') { result(20); steered = true }
    return
  }
  started = true
  start('run-1'); result(10)
  if (mode === 'multi-steer') {
    start('run-2')
    setTimeout(() => { end('run-1'); result(20) }, 300)
    setTimeout(() => { end('run-2'); setTimeout(() => result(steered ? 42 : 30), 80) }, 700)
    return
  }
  if (mode === 'exit-early') return setTimeout(() => process.exit(0), 30)
  if (mode === 'pending') return
  setTimeout(() => {
    end('run-1')
    result(0, { origin: { kind: 'task-notification' }, num_turns: 0 })
    if (mode === 'reuse') {
      start('run-2')
      // Aviso duplicado del run anterior, con el mismo task_id.
      end('run-1')
      result(15)
      setTimeout(() => { end('run-2'); setTimeout(() => result(30), 50) }, 50)
    } else setTimeout(() => result(30), 80)
  }, 30)
}).on('close', () => process.exit(0))
