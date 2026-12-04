import { describe, expect, it } from 'vitest'
import { pickLightAgent } from '../src/shared/router'
import type { AgentId, AgentLimits } from '../src/shared/types'

const now = 1_800_000_000_000
const lim = (agent: AgentId, used: number): AgentLimits => ({ agent, updatedAt: now, windows: [{ label: 'Semana', usedPercent: used } as AgentLimits['windows'][number]] })

describe('agente para el mensaje de commit', () => {
  it('con «más margen» elige el de más uso semanal libre', () => {
    expect(pickLightAgent('auto', { claude: lim('claude', 80), codex: lim('codex', 30) }, undefined, now)).toBe('codex')
    expect(pickLightAgent('auto', { claude: lim('claude', 10), codex: lim('codex', 30) }, undefined, now)).toBe('claude')
  })
  it('sin datos de uso, Claude; y nunca un agente desactivado', () => {
    expect(pickLightAgent('auto', {}, undefined, now)).toBe('claude')
    expect(pickLightAgent('auto', { claude: lim('claude', 0) }, ['codex'], now)).toBe('codex')
  })
  it('respeta el agente fijado en ajustes', () => {
    expect(pickLightAgent('claude', { claude: lim('claude', 99), codex: lim('codex', 0) }, undefined, now)).toBe('claude')
  })
})
