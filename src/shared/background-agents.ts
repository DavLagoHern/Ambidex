import type { BackgroundAgent, ChatItem } from './types'

// El indicador pertenece al último encargo, conserva los terminados y no cuenta
// comandos Bash o monitores como si fueran subagentes.
export function subagentsForTurn(items: ChatItem[]): BackgroundAgent[] {
  let start = 0
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].type === 'user' && !(items[i] as Extract<ChatItem, { type: 'user' }>).steering) { start = i + 1; break }
  }
  const agents = new Map<string, BackgroundAgent>()
  for (const item of items.slice(start)) {
    if (item.type === 'tool' && item.subagent?.kind === 'agent') agents.set(item.subagent.id, item.subagent)
  }
  return [...agents.values()]
}
