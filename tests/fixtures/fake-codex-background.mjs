import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const mode = process.env.FAKE_BACKGROUND_MODE
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const event = (method, params) => send({ method, params: { threadId: 'parent', ...params } })
let turns = 0, finished = false, secondFinished = false
const complete = id => event('turn/completed', { turn: { id, status: 'completed' } })
const answer = id => {
  event('item/completed', { item: { id: 'answer', type: 'agentMessage', text: 'Resultados revisados' } })
  complete(id)
}
createInterface({ input: process.stdin }).on('line', line => {
  const d = JSON.parse(line)
  if (process.env.FAKE_RPC_LOG) appendFileSync(process.env.FAKE_RPC_LOG, line + '\n')
  if (d.method === 'initialize') send({ id: d.id, result: {} })
  else if (d.method === 'thread/start') send({ id: d.id, result: { thread: { id: 'parent' } } })
  else if (d.method === 'turn/start') {
    const id = 'turn-' + ++turns
    send({ id: d.id, result: { turn: { id } } })
    event('turn/started', { turn: { id } })
    if (turns === 1) {
      event('item/completed', { item: mode === 'legacy' ? {
        id: 'spawn', type: 'collabToolCall', tool: 'spawn_agent', status: 'completed', newThreadId: 'worker', agentStatus: 'running'
      } : {
        id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', receiverThreadIds: mode?.startsWith('multi') ? ['worker', 'worker-2'] : ['worker'], agentsStates: { worker: { status: 'running' } }
      } })
      if (mode === 'approval') {
        send({ method: 'turn/started', params: { threadId: 'worker', turn: { id: 'worker-turn' } } })
        send({ id: 'child-permission', method: 'item/commandExecution/requestApproval', params: { threadId: 'worker', turnId: 'worker-turn', itemId: 'child-command', command: 'printf test' } })
        send({ id: 'rogue-permission', method: 'item/commandExecution/requestApproval', params: { threadId: 'unrelated', turnId: 'other', itemId: 'other-command', command: 'printf rogue' } })
      }
      complete(id)
      if (mode === 'approval') return
      if (mode === 'multi-pending') return
      if (mode?.startsWith('multi')) setTimeout(() => { secondFinished = true }, 1500)
      setTimeout(() => {
        finished = true
        if (mode === 'native') {
          event('turn/started', { turn: { id: 'native-turn' } })
          setTimeout(() => answer('native-turn'), 20)
        }
      }, mode === 'pending' ? 10000 : 100)
    } else if (mode === 'multi-steer' && turns === 2) setTimeout(() => answer(id), 150)
    else answer(id)
  } else if (d.method === 'turn/steer') {
    send({ id: d.id, result: { turnId: d.params.expectedTurnId } })
  } else if (d.method === 'thread/read') {
    if (mode === 'native-during-poll') {
      event('turn/started', { turn: { id: 'native-turn' } })
      setTimeout(() => answer('native-turn'), 20)
    }
    if (mode === 'read-error') send({ id: d.id, error: { code: -1, message: 'No se puede consultar el subagente' } })
    else {
      const done = d.params.threadId === 'worker-2' ? secondFinished : finished
      send({ id: d.id, result: { thread: { id: d.params.threadId, status: { type: done ? 'idle' : 'active' }, turns: [{ id: 'worker-turn', status: done ? mode === 'failed-child' ? 'failed' : 'completed' : 'inProgress' }] } } })
    }
  } else if (d.id === 'child-permission' && d.result) {
    finished = true
    send({ method: 'turn/completed', params: { threadId: 'worker', turn: { id: 'worker-turn', status: 'completed' } } })
  }
}).on('close', () => process.exit(0))
