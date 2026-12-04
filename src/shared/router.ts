import type { AgentId, AgentLimits, BuiltinCategory, ModelPolicy, ModelTier, RouteCategory, RouteCategoryDef, RouteDecision, Settings } from './types'
import { AGENT_NAMES, USAGE_REFRESH_MS } from './types'

export const CATEGORY_LABELS: Record<RouteCategory, string> & Record<BuiltinCategory, string> = {
  plan: 'Planificar y arquitectura',
  explain: 'Explicar y documentar',
  frontend: 'Frontend e interfaz',
  implement: 'Implementar código',
  debug: 'Depurar y corregir errores',
  tests: 'Tests',
  review: 'Revisar código',
  terminal: 'Terminal, scripts y despliegue'
}

// Lo que lee Jev de cada tipo de tarea (criterios de su pregunta «choice») y de cada dificultad. Se pueden editar
// y ampliar en Ajustes; sin cambios, estos.
export const CATEGORY_CRITERIA: Record<BuiltinCategory, string> = {
  plan: 'plan or design the architecture, propose an approach or a roadmap',
  explain: 'explain code or concepts, answer a question, write documentation',
  frontend: 'user interface: screens, layout, styles, CSS, visual components, responsive design',
  implement: 'write new code, add a feature, refactor or migrate code',
  debug: 'fix an error, a crash, a failing build or something that does not work',
  tests: 'write, fix or run tests',
  review: 'review code, look for bugs or security problems in existing changes',
  terminal: 'terminal commands, shell scripts, installing dependencies, docker, CI or deployment'
}
// Clasificar el trabajo concreto, sin heredar la complejidad del proyecto o del turno anterior.
export const DIFFICULTY_CRITERIA: Record<ModelTier, string> = {
  hard: 'Complex engineering with explicit evidence of broad scope: design a new architecture or protocol, coordinate a migration across subsystems, investigate concurrency or data corruption, resolve a persistent failure after several failed fixes, perform a deep security audit, do advanced design (redesign a whole screen, flow or visual system, with layout, hierarchy and interaction decisions), or handle a long request with many distinct deliverables or a detailed multi-part specification. Requires substantial reasoning about interactions and tradeoffs. A new UI component, an unknown data source, or a report that something looks wrong is not enough.',
  easy: 'Default for bounded everyday work: answer questions, explain where a value comes from, inspect a data source, add a popup or modal, display usage or statistics, fix alignment or overflow, wire a button, correct a percentage, adjust styles, fix a local bug, small features, ordinary tests, git commit/push, build/install/restart. Retouching one detail of a design (spacing, color, copy, an icon, one component) is easy even when the design itself is advanced. Several related small UI changes still count as routine. Short follow-ups do not inherit the previous task difficulty.'
}

export const DEFAULT_CATEGORIES: RouteCategoryDef[] = (Object.keys(CATEGORY_CRITERIA) as BuiltinCategory[]).map((id) => ({
  id,
  label: CATEGORY_LABELS[id],
  description: CATEGORY_CRITERIA[id]
}))

// Los tipos de tarea en uso: los del usuario si los ha tocado; si no, los de serie
export function routeCategories(s: Pick<Settings, 'routeCategories'>): RouteCategoryDef[] {
  const list = (s.routeCategories ?? []).filter((c) => c.id && c.label.trim())
  return list.length ? list : DEFAULT_CATEGORIES
}

export function difficultyCriteria(s: Pick<Settings, 'difficultyCriteria'>): Record<ModelTier, string> {
  const d = s.difficultyCriteria ?? {}
  return { hard: d.hard?.trim() || DIFFICULTY_CRITERIA.hard, easy: d.easy?.trim() || DIFFICULTY_CRITERIA.easy }
}

// Palabras clave (español e inglés) por tipo de petición (solo los de serie: el motor «Reglas» no lee descripciones)
const KEYWORDS: Record<BuiltinCategory, RegExp> = {
  plan: /\b(planific\w*|plan|arquitect\w*|diseñ[ao]\s+(el|la|un|una)\s+(sistema|api|modelo|esquema)|estrategia|enfoque|propón|propon\w*|roadmap|approach|architecture|design\s+(the|a)\s+\w+)\b/i,
  explain: /\b(expl[ií]ca\w*|qu[ée]\s+hace|c[óo]mo\s+funciona|entender|entiendo|document\w*|readme|resum\w*|explain|what\s+does|how\s+does|walk\s+me)\b/i,
  frontend: /\b(css|html|react|vue|svelte|angular|tailwind|componente\w*|component\w*|ui|ux|interfaz|pantalla\w*|estilos?|layout|animaci\w*|responsive|frontend)\b/i,
  implement: /\b(implement\w*|añad\w*|agreg\w*|crea\w*|constru\w*|refactori\w*|escrib\w*|genera\w*|migra\w*|add|create|build|implement|refactor|write|generate)\b/i,
  debug: /\b(error\w*|bug\w*|falla\w*|fallo\w*|crash\w*|excepci\w*|exception|traceback|stack\s*trace|no\s+funciona|roto|arregl\w*|fix\w*|depur\w*|debug\w*|broken)\b/i,
  tests: /\b(tests?|pruebas?|specs?|cobertura|coverage|jest|vitest|pytest|unittest|e2e)\b/i,
  review: /\b(revis\w*|review\w*|audit\w*|code\s+review|busca\s+bugs|seguridad|security|vulnerab\w*)\b/i,
  terminal: /\b(script\w*|bash|zsh|shell|comando\w*|command\w*|docker\w*|ci|pipeline|deploy\w*|despleg\w*|instal\w*|install\w*|sql|cron|makefile|kubernetes|k8s)\b/i
}

const FOLLOW_UP = /^(y\s|también|tambien|ahora\s|vale|ok\b|okay|perfecto|genial|sigue|continúa|continua|hazlo|haz\s+eso|eso\b|lo\s+mismo|otra\s+vez|mejor\b|pero\s|and\s|also\s|now\s|continue|go\s+on|do\s+it|same|again)/i
export const CONTINUATION_CONFIRMATION = /^(?:(?:s[ií]|vale|ok|perfecto|yes)[ ,]+)?(?:hazlo|adelante|sigue|do it|go ahead)[.! ]*$/i
export const AGENT_REFERENCE = /\b(?:claude|codex|(?:el|al|la|a la) otr[oa]|the other)\b/i

export function explicitDelegation(text: string, lastAgent?: AgentId): AgentId | undefined {
  const match = text.trim().match(/^(?:(?:por favor,?\s+)?(?:dile|p[ií]dele|p[aá]saselo|p[aá]sale|encomi[eé]ndaselo)\s+a\s+(claude|codex)\b|que\s+(?:lo\s+haga\s+(claude|codex)\b|(claude|codex)\s+(?:lo\s+)?(?:haga|revise|corrija|implemente)\b)|ask\s+(claude|codex)\s+to\b)/i)
  const agent = match?.slice(1).find(Boolean)?.toLowerCase()
  if (agent === 'claude' || agent === 'codex') return agent
  if (lastAgent && /^(?:que (?:lo )?haga (?:el otro|la otra)|(?:dile|p[ií]dele|p[aá]saselo) a(?:l otro| la otra)(?: agente)?)(?:[.! ]|$)/i.test(text.trim())) return otherOf(lastAgent)
}

export function clearTaskCategory(text: string): BuiltinCategory | undefined {
  const t = text.trim().replace(/^@(claude|codex)\b\s*/i, '').replace(/^(?:ahora|por favor)[ ,]+/i, '')
  if (/^(?:expl[ií]ca\w*|qu[eé] hace|c[oó]mo funciona|explain|how does)\b/i.test(t)) return 'explain'
  if (/^(?:haz|crea|ejecuta|run|make)\s+(?:un\s+|a\s+)?(?:git\s+)?(?:commit|push|pull)\b/i.test(t)) return 'terminal'
  if (/^(?:dise[ñn]a|planifica|prop[oó]n|design|plan)\b[^.!?]*\b(?:migraci[oó]n|arquitectura|migration|architecture)\b/i.test(t)) return 'plan'
  if (/^(?:investiga|diagnostica|depura|investigate|diagnose|debug)\b[^.!?]*\b(?:concurrencia|carrera|race condition|deadlock|interbloqueo)\b/i.test(t)) return 'debug'
  if (/^(?:corrige|ajusta|cambia|fix|adjust|change)\b[^.!?]*\b(?:margen|padding|alineaci[oó]n|scroll|margin|alignment)\b[^.!?]*\b(?:bot[oó]n|modal|panel|lista|button|dialog|list)\b/i.test(t)) return 'frontend'
  if (/^(?:el |the )?scroll\b[^.!?]*\b(?:panel|lista|modal|list|dialog)\b[^.!?]*\b(?:corr[ií]gelo|arr[eé]glalo|fix it)\b/i.test(t)) return 'frontend'
  if (/^(?:escribe|a[ñn]ade|crea|ejecuta|write|add|run)\s+(?:(?:los|las|unos?|unas?|the)\s+)?(?:tests?|pruebas)\b/i.test(t)) return 'tests'
  if (/^(?:revisa|review)\s+(?:(?:el|este|the|this)\s+)?diff\b/i.test(t)) return 'review'
}

export function classify(text: string): { category?: RouteCategory; scores: Partial<Record<RouteCategory, number>> } {
  const scores: Partial<Record<RouteCategory, number>> = {}
  for (const [cat, re] of Object.entries(KEYWORDS) as [RouteCategory, RegExp][]) {
    const m = text.match(new RegExp(re.source, 'gi'))
    if (m) scores[cat] = m.length
  }
  // "implementar" es genérico: cede ante una categoría más específica
  const ranked = (Object.entries(scores) as [RouteCategory, number][]).sort((a, b) => b[1] - a[1] || (a[0] === 'implement' ? 1 : b[0] === 'implement' ? -1 : 0))
  return { category: clearTaskCategory(text) ?? ranked[0]?.[0], scores }
}

export interface RouteContext {
  available: Record<AgentId, boolean>
  busy: Record<AgentId, boolean>
  // % de uso de la ventana de límite más ajustada
  usage: Partial<Record<AgentId, number>>
  lastAgent?: AgentId
  prefs: Record<RouteCategory, AgentId | 'any'>
  // nombres de los tipos de tarea (los editados por el usuario)
  labels?: Record<RouteCategory, string>
  defaultAgent: AgentId
}

const otherOf = (a: AgentId): AgentId => (a === 'claude' ? 'codex' : 'claude')

// Lo que un modelo (Jev) ha entendido del mensaje; sustituye a las palabras clave
export interface Classification {
  category?: RouteCategory
  confidence?: number
  followUp: boolean
  // dificultad, si se preguntó y la tiene clara, y lo segura que está (0 = duda, 1 = segura)
  tier?: ModelTier
  tierConfidence?: number
  // agente al que se le pide expresamente el trabajo («dile a Codex que…»)
  delegate?: AgentId | 'other'
  // probabilidad de que sea una tarea ultra compleja (razonamiento muy alto)
  ultra?: number
  delegateConfidence?: number
  via: 'jev'
}

export const TIER_LABELS: Record<ModelTier, string> = { hard: 'difícil', easy: 'sencilla' }

// Modelo de un agente para un mensaje según su dificultad y los modelos permitidos en Ajustes → Modelos.
// El de las tareas difíciles (el caro) solo si Jev ve el mensaje difícil con cierta seguridad; si duda, no
// contesta a tiempo o deciden las reglas, el de las sencillas, que sigue siendo muy capaz y gasta bastante menos.
// Sin `confidence` (lo decidió otra IA, que no da seguridad) se toma la dificultad tal cual.
// `catalog`: modelos que ofrece el CLI instalado; uno que no esté (CLI antiguo) no se elige.
// Extra headroom selects the powerful model; effort still follows task difficulty.
export function weeklyHeadroom(limits: AgentLimits | undefined, now = Date.now()): number | undefined {
  if (!limits || limits.refreshError || !Number.isFinite(limits.updatedAt) || now - limits.updatedAt > USAGE_REFRESH_MS + 5 * 60_000) return
  const weekly = limits.windows.filter(w => /^(Semana|Week|Weekly|7 days|7 días)(?: Opus)?$/i.test(w.label))
  if (!weekly.length || weekly.some(w => !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100 || (w.resetsAt !== undefined && w.resetsAt * 1000 <= now))) return
  return 100 - Math.max(...weekly.map(w => w.usedPercent))
}

// Agente para tareas cortas (mensaje de commit): el fijado en ajustes, o con 'auto' el que más margen semanal
// tenga; sin datos de uso de ninguno, Claude (si está activo)
export function pickLightAgent(pref: AgentId | 'auto' | undefined, limits: Partial<Record<AgentId, AgentLimits>>, enabled: AgentId[] = ['claude', 'codex'], now = Date.now()): AgentId {
  const on: AgentId[] = enabled.length ? enabled : ['claude', 'codex']
  if (pref && pref !== 'auto' && on.includes(pref)) return pref
  let best: AgentId = on.includes('claude') ? 'claude' : on[0]
  let room = -1
  for (const a of on) {
    const h = weeklyHeadroom(limits[a], now)
    if (h !== undefined && h > room) (best = a), (room = h)
  }
  return best
}

export const HARD_MODEL_CONFIDENCE = 0.8
// con «solo cerca del límite», a partir de este uso semanal (%) se pasa al modelo ligero
export const LIGHT_MODEL_USAGE = 95
export function pickModel(
  agent: AgentId,
  tier: ModelTier | undefined,
  policy: ModelPolicy,
  catalog?: string[],
  confidence?: number
): { model: string; tier: ModelTier; guessed: boolean } | undefined {
  const p = policy.auto ? policy[agent] : undefined
  const allowed = (p?.allowed ?? []).filter((m) => !catalog || catalog.includes(m))
  if (!p || !allowed.length) return undefined
  const sure = tier === 'easy' || (tier === 'hard' && (confidence === undefined || confidence >= HARD_MODEL_CONFIDENCE))
  const t: ModelTier = sure ? tier! : 'easy'
  const want = [p[t], p[t === 'hard' ? 'easy' : 'hard']].find((m) => allowed.includes(m))
  return { model: want ?? allowed[0], tier: t, guessed: !sure }
}

// Razonamiento de un turno en Auto. Nunca bajo: por defecto medio; alto para una tarea claramente difícil (hace
// falta más seguridad: es lo que más gasta) y muy alto solo para una ultra compleja (Jev debe estar muy seguro).
// Nunca máximo: eso solo lo eliges tú. `supported`: niveles del modelo (undefined = no se sabe; [] = no tiene niveles).
export const EFFORT_CONFIDENCE: Record<ModelTier, number> = { hard: 0.9, easy: 0.6 }
export const ULTRA_CONFIDENCE = 0.9
export type AutoEffort = 'medium' | 'high' | 'xhigh'
export function pickEffort(tier: ModelTier | undefined, confidence: number | undefined, supported?: string[], ultra?: number): { effort?: string; level: AutoEffort; sure: boolean } {
  const sure = tier === 'hard' && (confidence ?? 0) >= EFFORT_CONFIDENCE.hard
  const want: AutoEffort = sure ? ((ultra ?? 0) >= ULTRA_CONFIDENCE ? 'xhigh' : 'high') : 'medium'
  const order: AutoEffort[] = ['xhigh', 'high', 'medium']
  // el nivel pedido o, si el modelo no lo tiene, el siguiente por debajo
  for (const level of order.slice(order.indexOf(want))) if (!supported || supported.includes(level)) return { effort: level, level, sure: sure && level === want }
  // el modelo no tiene niveles (o ninguno de estos): lo que traiga por defecto el CLI
  return { effort: undefined, level: want, sure: false }
}

export const EFFORT_NAMES: Record<string, string> = {
  minimal: 'mínimo',
  low: 'bajo',
  medium: 'medio',
  high: 'alto',
  xhigh: 'muy alto',
  max: 'máximo'
}

const labelOf = (ctx: RouteContext, c: RouteCategory) => ctx.labels?.[c] ?? CATEGORY_LABELS[c] ?? c

// Decide qué agente atiende un mensaje del chat único: con lo que entendió Jev o, sin él, por palabras clave.
// Las preferencias por tipo de tarea, la disponibilidad, los límites y la carga se aplican igual en los dos casos.
// Solo solicitudes de manejar la interfaz; no confundir control de versiones o implementar la función.
export function requestsComputerControl(text: string): boolean {
  const action = /\b(control(?:a|ar|es)?|maneja(?:r)?|usa|usar|utiliza(?:r)?|abre|abrir|haz clic|pulsa|pincha|mueve el rat[oó]n|escribe en|interact[uú]a|take control|control|use|click|open|navigate)\b/i
  const target = /\b(ordenador|computadora|mac(?:book)?|escritorio|pantalla|rat[oó]n|teclado|ventana|aplicaci[oó]n|navegador|browser|desktop|computer|screen|mouse|keyboard|gui)\b/i
  return /\b(control remoto|control del ordenador|control de mi (?:mac|ordenador)|computer use|remote control)\b/i.test(text) || (action.test(text) && target.test(text))
}

// Generation/editing requests, not questions about images or image display bugs.
export function requestsImageGeneration(text: string): boolean {
  return /\b(?:genera(?:r|me)?|crea(?:r|me)?|dibuja(?:r|me)?|hazme|generate|create|draw|edit|edita(?:r|me)?|retoca(?:r|me)?)\b[^.!?\n]{0,100}\b(?:im[aá]ge(?:n|nes)|ilustraci[oó]n|foto(?:graf[ií]a)?|image|picture|illustration|photo)\b/i.test(text.normalize('NFD').replace(/\p{Diacritic}/gu, ''))
}

export function decideRoute(text: string, ctx: RouteContext, cls?: Classification): RouteDecision {
  const t = text.trim()
  if (requestsImageGeneration(t)) return { agent: 'codex', reason: 'Generación de imágenes → Codex', method: 'rules' }
  const mention = t.match(/^@(claude|codex)\b/i)
  if (mention) {
    const agent = mention[1].toLowerCase() as AgentId
    return { agent, reason: `Mencionado con @${agent}`, method: 'mention' }
  }

  if (requestsComputerControl(t)) return { agent: 'codex', reason: 'Control del ordenador → Codex', method: 'rules' }

  const delegated = explicitDelegation(t, ctx.lastAgent)
  if (delegated && ctx.available[delegated])
    return { agent: delegated, reason: `Se lo pides a ${AGENT_NAMES[delegated]}`, method: 'rules', delegated: true }

  const explicitCategory = clearTaskCategory(t)
  const clear = explicitCategory && (!ctx.labels || Object.hasOwn(ctx.labels, explicitCategory)) && (!cls?.category || Object.hasOwn(CATEGORY_CRITERIA, cls.category))
  const category = (clear ? explicitCategory : undefined) ?? cls?.category ?? classify(t).category
  const followUp = !!ctx.lastAgent && (CONTINUATION_CONFIRMATION.test(t) || (cls ? cls.followUp : FOLLOW_UP.test(t) || (!category && t.length < 80)))
  const method = cls?.category === category || followUp && cls?.followUp ? cls?.via ?? 'rules' : 'rules'
  const tag = cls?.category && cls.category === category ? ` · Jev${cls.confidence !== undefined ? ` ${Math.round(cls.confidence * 100)}%` : ''}` : ''

  let agent: AgentId
  let reason: string
  if (followUp) {
    agent = ctx.lastAgent!
    reason = `Sigue la conversación con ${AGENT_NAMES[agent]}`
  } else if (category && (ctx.prefs[category] ?? 'any') !== 'any') {
    agent = ctx.prefs[category] as AgentId
    reason = `${labelOf(ctx, category)} → ${AGENT_NAMES[agent]}`
  } else {
    // sin preferencia: el más libre y con más margen de uso
    const score = (a: AgentId) => (ctx.busy[a] ? 100 : 0) + (ctx.usage[a] ?? 0) / 10 + (a === ctx.lastAgent ? 0.5 : 0)
    agent = score('claude') <= score('codex') ? 'claude' : 'codex'
    if (score('claude') === score('codex')) agent = ctx.lastAgent ? otherOf(ctx.lastAgent) : ctx.defaultAgent
    reason = category ? `${labelOf(ctx, category)} · reparto de carga → ${AGENT_NAMES[agent]}` : `Reparto de carga → ${AGENT_NAMES[agent]}`
  }
  reason += tag

  // restricciones: disponibilidad, límites de uso y carga
  const alt = otherOf(agent)
  if (!ctx.available[agent] && ctx.available[alt]) return { agent: alt, reason: `${AGENT_NAMES[agent]} no está disponible → ${AGENT_NAMES[alt]}${tag}`, method, category }
  const usage = ctx.usage[agent] ?? 0
  if (usage >= 95 && ctx.available[alt] && (ctx.usage[alt] ?? 0) < 95)
    return { agent: alt, reason: `${AGENT_NAMES[agent]} está al ${usage}% de su límite → ${AGENT_NAMES[alt]}${tag}`, method, category }
  if (ctx.busy[agent] && !ctx.busy[alt] && ctx.available[alt] && !followUp)
    return { agent: alt, reason: `${AGENT_NAMES[agent]} está ocupado → ${AGENT_NAMES[alt]}${tag}`, method, category }
  return { agent, reason, method, category }
}

// Prompt para el enrutado con IA (modelo rápido, sin herramientas)
export function aiRoutePrompt(text: string, ctx: RouteContext): string {
  const prefs = (Object.entries(ctx.prefs) as [RouteCategory, AgentId | 'any'][])
    .filter(([c]) => !ctx.labels || c in ctx.labels)
    .map(([c, a]) => `- ${labelOf(ctx, c)}: ${a === 'any' ? 'cualquiera' : AGENT_NAMES[a]}`)
    .join('\n')
  return `Eres el enrutador de una app con dos agentes de programación: Claude Code ("claude") y Codex ("codex").
Decide cuál debe atender el mensaje del usuario. Preferencias del usuario por tipo de tarea:
${prefs}
Estado: Claude ${ctx.busy.claude ? 'ocupado' : 'libre'}${ctx.usage.claude !== undefined ? ` (${ctx.usage.claude}% de uso)` : ''}; Codex ${ctx.busy.codex ? 'ocupado' : 'libre'}${ctx.usage.codex !== undefined ? ` (${ctx.usage.codex}% de uso)` : ''}.
${ctx.lastAgent ? `El mensaje anterior lo atendió ${ctx.lastAgent}. Si es una continuación, mantén ese agente.` : ''}
Indica también la dificultad: "hard" si pide arquitectura, errores difíciles, refactorizaciones grandes o cambios en muchos ficheros; "easy" si es una pregunta, una explicación o un cambio pequeño.
Responde SOLO con JSON: {"agent":"claude"|"codex","difficulty":"hard"|"easy","reason":"motivo breve en español"}

Mensaje:
${text.slice(0, 4000)}`
}


// Análisis a fondo de a quién corresponde un mensaje (lo hace un modelo, sin palabras clave): quién debe EJECUTAR la tarea,
// aunque el usuario hable de un agente con el otro («dile a Codex que…») o nombre a uno solo como tema.
export function analyzeRoutePrompt(text: string, ctx: RouteContext, previousRequest?: string): string {
  const prefs = (Object.entries(ctx.prefs) as [RouteCategory, AgentId | 'any'][])
    .filter(([c]) => !ctx.labels || c in ctx.labels)
    .map(([c, a]) => `- ${labelOf(ctx, c)}: ${a === 'any' ? 'cualquiera' : AGENT_NAMES[a]}`)
    .join('\n')
  return `Eres el enrutador de una app con dos agentes de programación: Claude Code ("claude") y Codex ("codex"). Analiza el mensaje con cuidado y decide QUÉ AGENTE DEBE EJECUTAR lo que pide.
Reglas, por este orden:
1. Si el usuario indica quién debe hacerlo (aunque se lo diga al otro: "dile a Codex que revise…", "que lo haga Claude", "pásaselo a Codex", "pídele a Claude…"), lo ejecuta ESE agente. Entiende la intención, no solo las palabras: si solo se nombra a un agente como tema ("explícame cómo funciona Codex", "compara Claude con Codex"), NO es una orden de delegar.
2. Manejar el ordenador, la pantalla, el ratón o el navegador (control remoto, uso del ordenador) → Codex.
3. Si es una continuación de lo anterior, mantén el mismo agente.
4. Si no, usa las preferencias del usuario por tipo de tarea:
${prefs}
5. Con igualdad, el agente más libre y con más margen de uso.
Estado: Claude ${ctx.busy.claude ? 'ocupado' : 'libre'}${ctx.usage.claude !== undefined ? ` (${ctx.usage.claude}% de uso)` : ''}; Codex ${ctx.busy.codex ? 'ocupado' : 'libre'}${ctx.usage.codex !== undefined ? ` (${ctx.usage.codex}% de uso)` : ''}.
${ctx.lastAgent ? `El mensaje anterior lo atendió ${ctx.lastAgent}${previousRequest ? `, que había recibido: «${previousRequest.slice(0, 400)}»` : ''}.` : 'No hay mensaje anterior.'}
Responde SOLO con JSON: {"agent":"claude"|"codex","delegated":true|false,"difficulty":"hard"|"easy","reason":"motivo breve en español"}
"delegated" es true solo si el usuario eligió explícitamente al agente (regla 1 o 2).

Mensaje:
${text.slice(0, 4000)}`
}
