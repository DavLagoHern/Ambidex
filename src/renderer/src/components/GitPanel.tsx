import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { GitBranch, GitFileStatus, GitWorktree } from '@shared/types'
import { api } from '../lib/api'
import { attempt, confirmAsync, getApp, setApp, toast, useApp } from '../lib/app-store'
import { usePS, useStore } from '../lib/project-store'
import { basename, dirname, errMsg, relPath, timeAgo } from '../lib/utils'
import { gitPrimaryAction } from '../lib/git-primary-action'
import { pickLightAgent } from '@shared/router'
import { cloneRepo, MenuTree, repoMenu } from './GitMenu'
import { HistoryList } from './HistoryPanel'
import { Icon } from './Icons'

const NONE: string[] = []

const COMMIT_PROMPT = `Escribe un mensaje de commit para el diff que recibes por stdin.
Formato: una línea de resumen en imperativo (máx. 72 caracteres), una línea en blanco y, solo si aporta, un cuerpo breve con viñetas explicando el porqué.
Usa el mismo idioma y estilo (p. ej. Conventional Commits) que los commits recientes que se incluyen al principio.
Responde SOLO con el mensaje, sin comillas ni bloques de código.`

// Mensaje de commit con el modelo ligero (Haiku o el ligero de Codex) del agente con más margen semanal
async function generateCommitMessage(repo: string, files: GitFileStatus[]) {
  const { settings, limits } = getApp()
  const agent = pickLightAgent(settings?.commitAgent, limits, settings?.enabledAgents)
  let diff = await api.git.diffText(repo, true)
  if (!diff.trim()) diff = await api.git.diffText(repo, false)
  const untracked = files.filter((f) => f.untracked).map((f) => f.path)
  if (!diff.trim() && !untracked.length) throw new Error('No hay cambios')
  const recent = (await api.git.log(repo, 8, 0, false)).map((c) => `- ${c.subject}`).join('\n')
  const input = `Commits recientes:\n${recent || '(ninguno)'}\n\n${untracked.length ? `Ficheros nuevos sin seguimiento: ${untracked.join(', ')}\n\n` : ''}${diff.slice(0, 24000)}`
  const msg = await api.oneShot(agent, repo, COMMIT_PROMPT, input)
  return msg.replace(/^```\w*\n?|```$/g, '').trim()
}

function GenerateButton({ busy, disabled, onClick }: { busy: boolean; disabled: boolean; onClick: () => void }) {
  const pref = useApp((s) => s.settings?.commitAgent)
  const who = pref === 'claude' ? 'Claude (Haiku)' : pref === 'codex' ? 'Codex (modelo ligero)' : 'el agente con más margen semanal, con su modelo ligero'
  return (
    <button className="btn icon-only generate" disabled={disabled} onClick={onClick} title={`Generar mensaje con ${who}`}>
      {busy ? <Icon.spinner size={14} className="spin" /> : <Icon.sparkles size={14} />}
    </button>
  )
}

function FileRow({
  f, cwd, staged, stats, onStage, onUnstage, onDiscard, onOpen
}: {
  f: GitFileStatus
  cwd: string
  staged: boolean
  stats?: [number, number]
  onStage?: () => void
  onUnstage?: () => void
  onDiscard?: () => void
  onOpen: () => void
}) {
  const ps = usePS()
  const code = f.conflicted ? '!' : f.untracked ? 'U' : staged ? f.index : f.worktree
  // abierto a la derecha: es la pestaña activa y es el diff de este fichero
  const open = useStore((s) => s.activeTab === `diff:${staged ? 'staged' : 'unstaged'}:${cwd}:${f.path}`)
  return (
    <div className={`file-row ${open ? 'active' : ''}`} onClick={onOpen} title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
      onContextMenu={async e => {
        e.preventDefault()
        const action = await api.contextMenu([
          { id: 'review', label: 'Ver cambios' },
          { id: 'open', label: 'Abrir fichero' },
          ...(onStage ? [{ id: 'stage', label: 'Preparar (stage)' }] : []),
          ...(onUnstage ? [{ id: 'unstage', label: 'Quitar del stage' }] : []),
          ...(onDiscard ? [{ id: 'discard', label: 'Descartar cambios' }] : [])
        ])
        if (action === 'review') onOpen()
        if (action === 'open') ps.openFile(`${cwd}/${f.path}`)
        if (action === 'stage') onStage?.()
        if (action === 'unstage') onUnstage?.()
        if (action === 'discard') onDiscard?.()
      }}>
      <span className={`file-name ellipsis ${code === 'D' ? 'deleted' : ''}`}>
        <span className="file-base">{basename(f.path)}</span>
        <span className="file-dir muted small">{dirname(f.path)}</span>
      </span>
      {stats && (stats[0] > 0 || stats[1] > 0) && (
        <span className="file-stats small" title={`${stats[0]} líneas añadidas, ${stats[1]} eliminadas`}>
          {stats[0] > 0 && <span className="add">+{stats[0]}</span>}
          {stats[1] > 0 && <span className="del">−{stats[1]}</span>}
        </span>
      )}
      <span className="row-actions" onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn file-secondary-action" title="Abrir fichero" onClick={() => ps.openFile(`${cwd}/${f.path}`)}>
          <Icon.file size={13} />
        </button>
        {onDiscard && (
          <button className="icon-btn file-secondary-action" title="Descartar cambios" onClick={onDiscard}>
            <Icon.undo size={13} />
          </button>
        )}
        {onStage && (
          <button className="icon-btn" title="Preparar (stage)" onClick={onStage}>
            <Icon.plus size={13} />
          </button>
        )}
        {onUnstage && (
          <button className="icon-btn" title="Quitar del stage" onClick={onUnstage}>
            <Icon.minus size={13} />
          </button>
        )}
      </span>
      <span className={`st-letter st-${code}`}>{code}</span>
    </div>
  )
}

function BranchMenu({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const ps = usePS()
  const [branches, setBranches] = useState<GitBranch[]>([])
  const [filter, setFilter] = useState('')
  useEffect(() => {
    api.git.branches(cwd).then(setBranches)
  }, [cwd])
  const list = branches.filter((b) => b.name.toLowerCase().includes(filter.toLowerCase()))
  const create = async () => {
    const name = filter.trim()
    if (!name) return
    await attempt(() => api.git.createBranch(cwd, name), `Rama ${name} creada`)
    onClose()
    ps.refreshGit()
  }
  return (
    <div className="menu wide branch-menu" onMouseLeave={onClose}>
      <input
        autoFocus
        className="input"
        placeholder="Buscar o crear rama…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && !list.some((b) => b.name === filter) && create()}
      />
      {filter && !branches.some((b) => b.name === filter) && (
        <div className="menu-item" onClick={create}>
          <Icon.plus size={13} /> Crear rama <b>{filter}</b> desde HEAD
        </div>
      )}
      <div className="menu-scroll">
        {list.map((b) => (
          <div
            key={b.name}
            className={`menu-item ${b.current ? 'selected' : ''}`}
            onClick={async () => {
              onClose()
              await attempt(() => api.git.checkout(cwd, b.name, b.remote), `Cambiado a ${b.name}`)
              ps.refreshGit()
              ps.set((s) => ({ fsTick: s.fsTick + 1 }))
            }}
          >
            <span className="branch-menu-name" title={b.name}>
              {b.current && <Icon.check size={12} />} <span className="ellipsis">{b.name}</span> {b.remote && <span className="badge">remota</span>}
            </span>
            <span className="muted small">{b.lastCommit ? timeAgo(b.lastCommit) : ''}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Worktrees({ cwd }: { cwd: string }) {
  const ps = usePS()
  const workspace = useStore((s) => s.workspace)
  const project = useStore((s) => s.meta.path)
  const gitTick = useStore((s) => s.gitTick)
  const [wts, setWts] = useState<GitWorktree[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    api.git.worktrees(cwd).then(setWts)
  }, [cwd, gitTick])
  if (wts.length <= 1) return null
  return (
    <div className="section worktrees">
      <div className="section-header" onClick={() => setOpen(!open)}>
        {open ? <Icon.chevronDown size={12} /> : <Icon.chevronRight size={12} />} <Icon.layers size={12} className="section-icon" /> Worktrees <span className="count">{wts.length}</span>
      </div>
      {open &&
        wts.map((w) => (
          <div key={w.path} className={`file-row ${w.path === workspace ? 'active' : ''}`} onClick={() => ps.setWorkspace(w.path)} title={w.path}>
            <span className="file-name ellipsis">
              <Icon.layers size={12} /> {w.branch || w.head.slice(0, 7)} {w.main && <span className="muted small">principal</span>}
            </span>
            {!w.main && (
              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  className="icon-btn"
                  title="Nueva conversación de Claude en este worktree"
                  onClick={() => ps.newSession('claude', { cwd: w.path, worktree: { path: w.path, branch: w.branch || '' } })}
                >
                  <Icon.sparkles size={13} />
                </button>
                <button
                  className="icon-btn"
                  title="Eliminar worktree"
                  onClick={async () => {
                    if (!(await confirmAsync(`¿Eliminar el worktree ${w.path}?`, 'Los cambios sin commit se perderán (la rama se conserva).', true))) return
                    if (workspace === w.path) await ps.setWorkspace(project)
                    await attempt(() => api.git.removeWorktree(cwd, w.path), 'Worktree eliminado')
                    ps.refreshGit()
                  }}
                >
                  <Icon.trash size={13} />
                </button>
              </span>
            )}
          </div>
        ))}
    </div>
  )
}

// repos marcados con Ctrl/⌘+clic: sus cambios se ven juntos en «Cambios», un bloque por repo
const PickCtx = createContext<{ picked: Set<string>; pick: (path: string) => void }>({ picked: new Set(), pick: () => {} })

function RepoRow({ path, active, hooks, label, depth = 0 }: { path: string; active: boolean; hooks: Parameters<typeof repoMenu>[2]; label?: string; depth?: number }) {
  const ps = usePS()
  const st = useStore((s) => s.repoStatus[path])
  const workspace = useStore((s) => s.workspace)
  const project = useStore((s) => s.meta.path)
  const extra = useApp((s) => s.settings?.extraRepos?.[project]) ?? NONE
  const [menu, setMenu] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const { picked, pick } = useContext(PickCtx)
  const changes = st?.files.length ?? 0
  const dirty = changes > 0
  const unpushed = st?.ahead ?? 0
  const name = label ?? (path === workspace ? basename(path) : relPath(workspace, path))

  const sync = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setSyncing(true)
    await attempt(async () => {
      await api.git.fetch(path)
      const s = await api.git.status(path)
      if (s.behind) await api.git.pull(path)
      if (s.ahead || !s.upstream) await api.git.push(path)
    }, 'Sincronizado')
    setSyncing(false)
    ps.refreshGit()
  }

  return (
    <div
      className={`repo-row ${active ? 'active' : ''} ${picked.has(path) ? 'picked' : ''} ${dirty || unpushed ? 'pending' : ''}`}
      style={depth ? { paddingLeft: 12 + depth * 14 } : undefined}
      onClick={(e) => (e.metaKey || e.ctrlKey ? pick(path) : ps.setRepo(path))}
      title={`${path}\nCtrl/⌘+clic para seleccionar varios`}
    >
      <Icon.git size={13} />
      <span className="repo-name ellipsis">{name}</span>
      <span className="repo-branch ellipsis">
        <Icon.branch size={11} /> {st?.branch ?? '—'}
        {dirty && '*'}
      </span>
      {dirty && <span className="repo-badge changes" title={`${changes} fichero${changes === 1 ? '' : 's'} con cambios sin commit`}>{changes}</span>}
      {unpushed > 0 && <span className="repo-badge unpushed" title={`${unpushed} commit${unpushed === 1 ? '' : 's'} sin subir`}>{unpushed}↑</span>}
      {st && st.behind > 0 && <span className="repo-badge behind" title={`${st.behind} commit${st.behind === 1 ? '' : 's'} por bajar`}>{st.behind}↓</span>}
      <button className="icon-btn" title="Sincronizar (fetch, pull y push)" onClick={sync}>
        <span className={syncing ? 'spin' : ''} style={{ display: 'inline-flex' }}><Icon.refresh size={13} /></span>
      </button>
      <span className="dropdown" onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn" title="Más acciones" onClick={() => setMenu(!menu)}>
          ⋯
        </button>
        {menu && (
          <MenuTree
            onClose={() => setMenu(false)}
            items={[
              ...repoMenu(ps, path, hooks),
              ...(extra.includes(path) ? [{ label: '', sep: true }, { label: 'Quitar del proyecto', action: () => ps.removeRepoFromProject(path) }] : [])
            ]}
          />
        )}
      </span>
    </div>
  )
}

// Repositorios agrupados por carpeta, como el explorador de ficheros: las carpetas con más repositorios dentro
// salen plegadas (solo se ven al abrirlas) y se recuerda lo abierto en cada proyecto.
interface RepoNode {
  name: string
  path: string
  dirs: Map<string, RepoNode>
  repos: string[]
  count: number
}

function buildRepoTree(root: string, repos: string[]): RepoNode {
  const top: RepoNode = { name: '', path: root, dirs: new Map(), repos: [], count: repos.length }
  for (const r of repos) {
    const parts = r === root ? [] : relPath(root, r).split('/').slice(0, -1)
    let node = top
    let acc = root
    for (const part of parts) {
      acc += '/' + part
      let next = node.dirs.get(part)
      if (!next) node.dirs.set(part, (next = { name: part, path: acc, dirs: new Map(), repos: [], count: 0 }))
      next.count++
      node = next
    }
    node.repos.push(r)
  }
  return top
}

const loadPicked = (key: string): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return new Set()
  }
}

const treeKey = (root: string) => `ambidex.repoTree:${root}`
const loadOpen = (root: string): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(treeKey(root)) ?? '[]'))
  } catch {
    return new Set()
  }
}

function RepoGroup({ node, depth, open, toggle, active, hooks, workspace }: { node: RepoNode; depth: number; open: Set<string>; toggle: (path: string) => void; active: string; hooks: Parameters<typeof repoMenu>[2]; workspace: string }) {
  const statuses = useStore((s) => s.repoStatus)
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))
  const repos = [...node.repos].sort((a, b) => basename(a).localeCompare(basename(b)))
  return (
    <>
      {dirs.map((d) => {
        const isOpen = open.has(d.path)
        const dirty = [...Object.entries(statuses)].some(([p, st]) => p.startsWith(d.path + '/') && (st?.files.length ?? 0) > 0)
        return (
          <div key={d.path}>
            <div className="repo-group" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => toggle(d.path)} title={d.path}>
              {isOpen ? <Icon.chevronDown size={12} /> : <Icon.chevronRight size={12} />}
              {isOpen ? <Icon.folderOpen size={13} /> : <Icon.folder size={13} />}
              <span className="repo-name ellipsis">{d.name}</span>
              {dirty && <span className="tiny muted">*</span>}
              <span className="count">{d.count}</span>
            </div>
            {isOpen && <RepoGroup node={d} depth={depth + 1} open={open} toggle={toggle} active={active} hooks={hooks} workspace={workspace} />}
          </div>
        )
      })}
      {repos.map((r) => (
        <RepoRow key={r} path={r} active={r === active} hooks={hooks} label={basename(r)} depth={depth} />
      ))}
    </>
  )
}

function RepoTree({ repos, active, hooks }: { repos: string[]; active: string; hooks: Parameters<typeof repoMenu>[2] }) {
  const workspace = useStore((s) => s.workspace)
  const [open, setOpen] = useState(() => loadOpen(workspace))
  useEffect(() => setOpen(loadOpen(workspace)), [workspace])
  // al elegir un repositorio (aquí o desde otro sitio) se abren sus carpetas para que se vea
  useEffect(() => {
    if (!active || !active.startsWith(workspace + '/')) return
    const parts = relPath(workspace, active).split('/').slice(0, -1)
    const need: string[] = []
    let acc = workspace
    for (const p of parts) need.push((acc += '/' + p))
    setOpen((cur) => (need.every((n) => cur.has(n)) ? cur : new Set([...cur, ...need])))
  }, [active, workspace])
  const toggle = (path: string) =>
    setOpen((cur) => {
      const next = new Set(cur)
      next.has(path) ? next.delete(path) : next.add(path)
      try {
        localStorage.setItem(treeKey(workspace), JSON.stringify([...next]))
      } catch {
        /* sin almacenamiento */
      }
      return next
    })
  const tree = buildRepoTree(workspace, repos)
  return <RepoGroup node={tree} depth={0} open={open} toggle={toggle} active={active} hooks={hooks} workspace={workspace} />
}

// Crear un pull request con GitHub CLI
function PRDialog({ cwd, branch, onClose }: { cwd: string; branch: string; onClose: () => void }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.git.prInfo>> | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState('')
  const [draft, setDraft] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.git.prInfo(cwd).then(async (i) => {
      setInfo(i)
      if (i.defaultBranch) {
        setBase(i.defaultBranch)
        const commits = await api.git.commitsSince(cwd, `origin/${i.defaultBranch}`).catch(() => [] as string[])
        setTitle(commits.at(-1) ?? branch)
        setBody(commits.map((c) => `- ${c}`).join('\n'))
      }
    })
  }, [cwd])
  const create = async () => {
    setBusy(true)
    const url = await attempt(() => api.git.createPR(cwd, { title, body, base: base || undefined, draft }), 'Pull request creado')
    setBusy(false)
    if (url) {
      api.openExternal(url)
      onClose()
    }
  }
  return (
    <div className="overlay center" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Pull request · {branch}</h3>
        {!info ? (
          <div className="muted">Comprobando GitHub CLI…</div>
        ) : !info.available ? (
          <p className="muted">Necesitas GitHub CLI: <code>brew install gh</code> y después <code>gh auth login</code>.</p>
        ) : !info.authed ? (
          <p className="muted">GitHub CLI no tiene sesión. Ejecuta <code>gh auth login</code> en la terminal.</p>
        ) : info.url ? (
          <div className="row gap">
            <span>Ya existe el PR #{info.number} ({info.state}).</span>
            <button className="btn primary" onClick={() => (api.openExternal(info.url!), onClose())}>
              Abrir en GitHub
            </button>
          </div>
        ) : (
          <div className="form">
            <label>
              Título
              <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              Descripción
              <textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <div className="row gap">
              <label className="row gap" style={{ flex: 1 }}>
                Base <input className="input" value={base} onChange={(e) => setBase(e.target.value)} />
              </label>
              <label className="check">
                <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Borrador
              </label>
            </div>
            <p className="muted small">Si la rama no está publicada se hará push antes de crear el PR.</p>
          </div>
        )}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Cerrar
          </button>
          {info?.authed && !info.url && (
            <button className="btn primary" disabled={busy || !title.trim()} onClick={create}>
              {busy ? 'Creando…' : 'Crear pull request'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// Un repositorio marcado, como en VS Code: su propio mensaje de commit, su botón y sus cambios debajo
// cada repo seleccionado se pliega por separado (como en VS Code); se recuerda en toda la app
const PICK_FOLD_KEY = 'ambidex.pickedFolded'
// se quita de la selección solo arriba, en Repositorios (⌘+clic): la fila no lleva botones que aparezcan y la desplacen
function PickedRepo({ path, current }: { path: string; current: boolean }) {
  const ps = usePS()
  const [folded, setFolded] = useState<boolean>(() => {
    try {
      return !!JSON.parse(localStorage.getItem(PICK_FOLD_KEY) ?? '{}')[path]
    } catch {
      return false
    }
  })
  const fold = (e: React.MouseEvent) => {
    e.stopPropagation()
    setFolded((v) => {
      try {
        const all = JSON.parse(localStorage.getItem(PICK_FOLD_KEY) ?? '{}')
        if (v) delete all[path]
        else all[path] = true
        localStorage.setItem(PICK_FOLD_KEY, JSON.stringify(all))
      } catch {}
      return !v
    })
  }
  const st = useStore((s) => s.repoStatus[path])
  // Preparados / Pendientes de este repo, plegables como en la vista de un solo repo (se recuerda por repo)
  const [groups, setGroups] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(PICK_FOLD_KEY) ?? '{}')[path + '#groups'] ?? {}
    } catch {
      return {}
    }
  })
  const toggleGroup = (k: string) =>
    setGroups((g) => {
      const next = { ...g, [k]: !g[k] }
      try {
        const all = JSON.parse(localStorage.getItem(PICK_FOLD_KEY) ?? '{}')
        all[path + '#groups'] = next
        localStorage.setItem(PICK_FOLD_KEY, JSON.stringify(all))
      } catch {}
      return next
    })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const files = st?.files ?? []
  // +/− líneas por fichero, como en la vista de un solo repo (se recalcula cuando cambia su estado)
  const [stats, setStats] = useState<{ staged: Record<string, [number, number]>; unstaged: Record<string, [number, number]> }>({ staged: {}, unstaged: {} })
  useEffect(() => {
    if (!st || !st.files.length) return
    let live = true
    Promise.all([api.git.numstat(path, true), api.git.numstat(path, false)])
      .then(([staged, unstaged]) => live && setStats({ staged, unstaged }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [path, st])
  const staged = files.filter((f) => f.staged)
  const unstaged = files.filter((f) => f.unstaged && !f.conflicted)
  const act = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label)
    await attempt(fn, ok)
    setBusy(null)
    ps.refreshGit()
  }
  const action = st ? gitPrimaryAction(st, message, false) : 'commit'
  // sin estado todavía (con muchos repos llega tarde): se pide para este y se muestra «cargando», nunca «limpio»
  const loading = !st
  useEffect(() => {
    if (!st) ps.refreshRepo(path)
  }, [path, !st])
  const clean = !!st && !files.length && !st.ahead && !st.behind
  const [syncing, setSyncing] = useState(false)
  const sync = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setSyncing(true)
    await attempt(async () => {
      await api.git.fetch(path)
      const s = await api.git.status(path)
      if (s.behind) await api.git.pull(path)
      if (s.ahead || !s.upstream) await api.git.push(path)
    }, 'Sincronizado')
    setSyncing(false)
    ps.refreshGit()
  }
  const commit = async () => {
    if (!message.trim()) return toast('Escribe un mensaje de commit', 'error')
    if (!staged.length && unstaged.length) await api.git.stage(path, unstaged.map((f) => f.path))
    await act('commit', async () => (await api.git.commit(path, message, false), setMessage('')), 'Commit creado')
  }
  const main = () => (action === 'pull' ? act('pull', () => api.git.pull(path), 'Pull completado') : action === 'push' ? act('push', () => api.git.push(path), 'Push completado') : commit())
  return (
    <div className={`picked-repo ${current ? 'current' : ''} ${clean ? 'clean' : ''} ${folded ? 'folded' : ''}`}>
      <div className="picked-head" onClick={() => ps.setRepo(path)} title={path}>
        <button className="picked-fold" title={folded ? 'Desplegar' : 'Plegar'} onClick={fold}>
          {folded ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />}
        </button>
        <span className="repo-name ellipsis">{basename(path)}</span>
        <span className="repo-branch ellipsis">
          <Icon.branch size={11} /> {loading ? '…' : (st.branch ?? '—')}
          {files.length > 0 && '*'}
        </span>
        <span className="picked-tail">
          {loading ? (
            <span className="picked-state spin" title="Cargando estado…"><Icon.spinner size={12} /></span>
          ) : (
            <>
              {files.length > 0 && <span className="count hot" title={`${files.length} fichero${files.length === 1 ? '' : 's'} con cambios`}>{files.length}</span>}
              {st.upstream ? (
                <button className={`picked-sync ${st.ahead || st.behind ? 'hot' : ''}`} title={`Sincronizar · ${st.behind} por bajar, ${st.ahead} por subir`} onClick={sync}>
                  {syncing ? <span className="spin" style={{ display: 'inline-flex' }}><Icon.refresh size={11} /></span> : <>{st.behind}<Icon.down size={10} /> {st.ahead}<Icon.up size={10} /></>}
                </button>
              ) : (
                <button className="picked-sync" title="Publicar rama" onClick={sync}>
                  {syncing ? <span className="spin" style={{ display: 'inline-flex' }}><Icon.refresh size={11} /></span> : <Icon.up size={11} />}
                </button>
              )}
              {clean && <span className="picked-clean" title="Sin cambios"><Icon.check size={12} /></span>}
            </>
          )}
        </span>
      </div>
      {!folded && clean && <div className="picked-empty">{st.upstream ? 'Sin cambios · rama al día' : 'Sin cambios · rama sin publicar'}</div>}
      {!clean && !loading && !folded && <div className="commit-box">
        <textarea
          className="input"
          rows={1}
          placeholder={`Mensaje de commit · ⌘↵`}
          title={`Commit en ${basename(path)} · ${st?.branch ?? ''}`}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && commit()}
        />
        <div className="commit-actions">
          <button className="btn primary" disabled={!!busy || (action === 'commit' && !files.length)} onClick={main}>
            {action === 'pull' ? <Icon.down size={13} /> : action === 'push' ? <Icon.up size={13} /> : <Icon.check size={13} />}
            {action === 'pull' ? `Pull · ${st?.behind}` : action === 'push' ? `Push · ${st?.ahead}` : busy === 'commit' ? 'Commit…' : staged.length ? 'Commit' : 'Commit todo'}
          </button>
          <GenerateButton busy={busy === 'generate'} disabled={!!busy || !files.length} onClick={() => act('generate', async () => setMessage(await generateCommitMessage(path, files)))} />
        </div>
      </div>}
      {!folded && !loading && !clean && (
        <div className="picked-files">
          {staged.length > 0 && (
            <div className={`picked-group staged ${groups.staged ? 'folded' : ''}`}>
              <div className="picked-group-head" onClick={() => toggleGroup('staged')}>
                {groups.staged ? <Icon.chevronRight size={11} /> : <Icon.chevronDown size={11} />} <Icon.check size={11} className="section-icon" /> Preparados
                <span className="count">{staged.length}</span>
                <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                  <button className="icon-btn" title="Quitar todo del stage" onClick={() => act('unstage', () => api.git.unstage(path, staged.map((f) => f.path)))}>
                    <Icon.minus size={12} />
                  </button>
                </span>
              </div>
              {!groups.staged && <div className="picked-group-files">{staged.map((f) => (
                <FileRow key={'ps' + f.path} f={f} cwd={path} staged stats={stats.staged[f.path]} onOpen={() => ps.openDiff(path, f.path, 'staged')} onUnstage={() => act('unstage', () => api.git.unstage(path, [f.path]))} />
              ))}</div>}
            </div>
          )}
          <div className={`picked-group changes ${groups.changes || !unstaged.length ? 'folded' : ''}`}>
            <div className="picked-group-head" onClick={() => toggleGroup('changes')}>
              {groups.changes || !unstaged.length ? <Icon.chevronRight size={11} /> : <Icon.chevronDown size={11} />} <Icon.fileEdit size={11} className="section-icon" /> Pendientes
              <span className="count">{unstaged.length}</span>
              {unstaged.length > 0 && (
                <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="icon-btn"
                    title="Descartar todo"
                    onClick={async () => {
                      if (await confirmAsync(`¿Descartar los cambios de ${unstaged.length} ficheros en ${basename(path)}?`, 'Incluye ficheros nuevos sin seguimiento. No se puede deshacer.', true))
                        act('discard', () => api.git.discard(path, unstaged.map((f) => ({ path: f.path, untracked: f.untracked }))))
                    }}
                  >
                    <Icon.undo size={12} />
                  </button>
                  <button className="icon-btn" title="Preparar todo" onClick={() => act('stage', () => api.git.stage(path, unstaged.map((f) => f.path)))}>
                    <Icon.plus size={12} />
                  </button>
                </span>
              )}
            </div>
            {!groups.changes && unstaged.length > 0 && <div className="picked-group-files">{unstaged.map((f) => (
              <FileRow
                key={'pu' + f.path}
                f={f}
                cwd={path}
                staged={false}
                stats={stats.unstaged[f.path]}
                onOpen={() => (f.untracked ? ps.openFile(`${path}/${f.path}`) : ps.openDiff(path, f.path, 'unstaged'))}
                onStage={() => act('stage', () => api.git.stage(path, [f.path]))}
                onDiscard={async () => {
                  if (await confirmAsync(`¿Descartar los cambios en ${f.path}?`, 'No se puede deshacer.', true)) act('discard', () => api.git.discard(path, [{ path: f.path, untracked: f.untracked }]))
                }}
              />
            ))}</div>}
          </div>
        </div>
      )}
    </div>
  )
}

// Alto máximo de cada lista del panel (Repositorios, Seleccionados, Preparados, Pendientes). Es de la app, no del
// proyecto. Una lista corta ocupa solo lo suyo (nunca deja hueco); una larga se queda en su alto y se desplaza dentro.
const HEIGHTS_KEY = 'ambidex.gitHeights'
const DEFAULT_HEIGHTS: Record<string, number> = { repos: 220, picked: 380, staged: 160, changes: 260, graph: 320 }
const MIN_LIST = 52
function useHeights() {
  const [heights, setHeights] = useState<Record<string, number>>(() => {
    try {
      return { ...DEFAULT_HEIGHTS, ...JSON.parse(localStorage.getItem(HEIGHTS_KEY) ?? '{}') }
    } catch {
      return { ...DEFAULT_HEIGHTS }
    }
  })
  const setHeight = (k: string, px: number) =>
    setHeights((cur) => {
      const next = { ...cur, [k]: px }
      try {
        localStorage.setItem(HEIGHTS_KEY, JSON.stringify(next))
      } catch {
        /* sin almacenamiento: dura lo que la sesión */
      }
      return next
    })
  return [heights, setHeight] as const
}

// Tirador bajo una lista: arrastrar cambia su alto; doble clic lo devuelve al de siempre
// up: el tirador está encima de la lista (Grafo, pegado abajo), así que subir la agranda
function Sash({ target, onResize, onReset, up: above }: { target: React.RefObject<HTMLDivElement | null>; onResize: (px: number) => void; onReset: () => void; up?: boolean }) {
  const down = (e: React.PointerEvent) => {
    const el = target.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    const y0 = e.clientY
    const h0 = el.getBoundingClientRect().height
    const move = (ev: PointerEvent) => onResize(Math.max(MIN_LIST, Math.round(h0 + (above ? y0 - ev.clientY : ev.clientY - y0))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('sash-dragging')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    document.body.classList.add('sash-dragging')
  }
  return <div className={`list-sash ${above ? 'top' : ''}`} onPointerDown={down} onDoubleClick={onReset} title="Arrastra el borde para cambiar el alto · doble clic para restablecerlo" />
}

export function GitPanel() {
  const ps = usePS()
  const repos = useStore((s) => s.repos)
  const repo = useStore((s) => s.repo) ?? ''
  const git = useStore((s) => s.git)
  const gitTick = useStore((s) => s.gitTick)
  const settings = useApp((s) => s.settings)
  const [message, setMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [branchMenu, setBranchMenu] = useState(false)
  const [globalMenu, setGlobalMenu] = useState(false)
  const [stats, setStats] = useState<{ staged: Record<string, [number, number]>; unstaged: Record<string, [number, number]> }>({ staged: {}, unstaged: {} })
  // secciones plegadas: iguales en toda la app, no por proyecto
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return { graph: true, ...JSON.parse(localStorage.getItem('ambidex.gitSections') ?? '{}') }
    } catch {
      return { graph: true }
    }
  })
  const workspace = useStore((s) => s.workspace)
  const statuses = useStore((s) => s.repoStatus)
  const pickKey = `ambidex.repoPick:${workspace}`
  const [picked, setPicked] = useState<Set<string>>(() => loadPicked(pickKey))
  useEffect(() => setPicked(loadPicked(pickKey)), [pickKey])
  const savePicked = (next: Set<string>) => {
    try {
      localStorage.setItem(pickKey, JSON.stringify([...next]))
    } catch {
      /* sin almacenamiento */
    }
    return next
  }
  const pick = (path: string) =>
    setPicked((cur) => {
      const next = new Set(cur)
      next.has(path) ? next.delete(path) : next.add(path)
      return savePicked(next)
    })
  const pickDirty = () => {
    const dirty = repos.filter((r) => (statuses[r]?.files.length ?? 0) > 0)
    setPicked(savePicked(new Set(dirty)))
  }
  const dirtyCount = repos.filter((r) => (statuses[r]?.files.length ?? 0) > 0).length
  const pickedList = repos.filter((r) => picked.has(r))
  // con una selección hecha, el repositorio activo se trabaja dentro de la misma lista (no en un bloque aparte)
  const multi = pickedList.length > 0
  const shownList = multi ? repos.filter((r) => picked.has(r) || r === repo) : []
  const [heights, setHeight] = useHeights()
  const reposRef = useRef<HTMLDivElement>(null)
  const stagedRef = useRef<HTMLDivElement>(null)
  const changesRef = useRef<HTMLDivElement>(null)
  const sash = (k: string, ref: React.RefObject<HTMLDivElement | null>, up?: boolean) => <Sash target={ref} up={up} onResize={(px) => setHeight(k, px)} onReset={() => setHeight(k, DEFAULT_HEIGHTS[k])} />
  const graphRef = useRef<HTMLDivElement>(null)
  const pickedRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // donde una lista se corta, se difumina el borde (arriba, abajo o los dos) para que se note que sigue
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const mark = (el: Element) => {
      el.classList.toggle('fade-t', el.scrollTop > 1)
      el.classList.toggle('fade-b', Math.ceil(el.scrollTop + el.clientHeight) < el.scrollHeight - 2)
    }
    const lists = () => [...body.querySelectorAll('.list-scroll, .picked-list, .picked-group-files, .history-list')]
    const ro = new ResizeObserver(() => lists().forEach(mark))
    lists().forEach((el) => (ro.observe(el), el.firstElementChild && ro.observe(el.firstElementChild), mark(el)))
    const onScroll = (e: Event) => e.target instanceof Element && e.target.matches('.list-scroll, .picked-list, .picked-group-files, .history-list') && mark(e.target)
    body.addEventListener('scroll', onScroll, true)
    return () => (ro.disconnect(), body.removeEventListener('scroll', onScroll, true))
  })
  const msgRef = useRef<HTMLTextAreaElement>(null)
  const messageRef = useRef(message)
  messageRef.current = message

  useEffect(() => {
    if (!git?.isRepo || !repo) return
    Promise.all([api.git.numstat(repo, true), api.git.numstat(repo, false)]).then(([staged, unstaged]) => setStats({ staged, unstaged }))
  }, [repo, gitTick, git?.isRepo])

  useEffect(() => {
    if (amend && !message) api.git.lastMessage(repo).then(setMessage)
  }, [amend])

  // al cambiar de repo, cada uno conserva su borrador de mensaje
  const drafts = useRef<Record<string, string>>({})
  const prevRepo = useRef(repo)
  useEffect(() => {
    drafts.current[prevRepo.current] = messageRef.current
    setMessage(drafts.current[repo] ?? '')
    prevRepo.current = repo
  }, [repo])

  const staged = git?.files.filter((f) => f.staged) ?? []
  const unstaged = git?.files.filter((f) => f.unstaged && !f.conflicted) ?? []
  const conflicts = git?.files.filter((f) => f.conflicted) ?? []
  const primaryAction = git ? gitPrimaryAction(git, message, amend) : 'commit'
  const [prOpen, setPrOpen] = useState(false)

  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label)
    await attempt(fn, ok)
    setBusy(null)
    ps.refreshGit()
  }

  const doCommit = async (mode: 'auto' | 'staged' | 'all' | 'amend' = 'auto') => {
    const isAmend = mode === 'amend' || amend
    let msg = messageRef.current
    if (isAmend && !msg.trim()) msg = await api.git.lastMessage(repo)
    if (!msg.trim()) {
      msgRef.current?.focus()
      return toast('Escribe un mensaje de commit', 'error')
    }
    const st = ps.state.git
    const stagedNow = st?.files.filter((f) => f.staged) ?? []
    const unstagedNow = st?.files.filter((f) => f.unstaged) ?? []
    if (mode === 'all' || (mode === 'auto' && !stagedNow.length && !isAmend)) {
      // como VS Code: si no hay nada preparado, se preparan todos los cambios
      if (unstagedNow.length) await api.git.stage(repo, unstagedNow.map((f) => f.path))
    } else if (mode === 'staged' && !stagedNow.length) return toast('No hay cambios preparados', 'error')
    setBusy('commit')
    try {
      await api.git.commit(repo, msg, isAmend)
      toast(isAmend ? 'Commit modificado' : 'Commit creado', 'success')
      setMessage('')
      setAmend(false)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
    setBusy(null)
    ps.refreshGit()
  }

  // una línea hasta que haya texto (o se genere un mensaje); crece hasta 3
  useEffect(() => {
    const el = msgRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 3 * 19 + 14)}px`
  }, [message])

  const generate = async () => {
    setBusy('generate')
    try {
      setMessage(await generateCommitMessage(repo, ps.state.git?.files ?? []))
    } catch (e) {
      toast(errMsg(e), 'error')
    }
    setBusy(null)
  }

  const hooks = {
    commit: (m: 'staged' | 'all' | 'amend') => {
      if (repo) doCommit(m)
    },
    generate,
    focusMessage: () => msgRef.current?.focus()
  }

  const review = (agent: 'claude' | 'codex') => {
    ps.set((s) => ({ agentView: s.agentView === 'both' ? 'both' : agent }))
    ps.ask(
      agent,
      'Revisa los cambios sin commitear de este repositorio (`git diff` y `git diff --cached`, más los ficheros nuevos). Señala bugs, riesgos y mejoras concretas, ordenados por gravedad. No modifiques nada.',
      { fresh: true, cwd: repo, withContext: false }
    )
  }

  const toggle = (k: string) =>
    setCollapsed((c) => {
      const next = { ...c, [k]: !c[k] }
      try {
        localStorage.setItem('ambidex.gitSections', JSON.stringify(next))
      } catch {
        // sin almacenamiento local, se queda solo en esta sesión
      }
      return next
    })

  return (
    <div className="panel">
      <div className="panel-header">
        <span>Control de código</span>
        <span className="row-actions always">
          <button className="icon-btn" title="Revisar cambios con Claude" onClick={() => review('claude')}>
            <Icon.sparkles size={14} />
          </button>
          <button className="icon-btn" title="Refrescar" onClick={ps.refreshGit}>
            <Icon.refresh size={14} />
          </button>
          <span className="dropdown">
            <button className="icon-btn" title="Más" onClick={() => setGlobalMenu(!globalMenu)}>⋯</button>
            {globalMenu && (
              <MenuTree
                align="right"
                onClose={() => setGlobalMenu(false)}
                items={[
                  { label: 'Clonar repositorio…', action: () => cloneRepo(ps) },
                  {
                    label: 'Añadir repositorio existente…',
                    action: async () => {
                      const p = await api.git.addRepo()
                      if (p) ps.addRepoToProject(p)
                    }
                  },
                  { label: 'Inicializar repositorio aquí', action: () => run('init', () => api.git.init(ps.state.workspace), 'Repositorio inicializado').then(() => ps.addRepoToProject(ps.state.workspace)) },
                  { label: '', sep: true },
                  { label: 'Revisar cambios con Codex', action: () => review('codex') },
                  { label: 'Ver salida de Git', action: () => setApp({ overlay: 'gitOutput' }) }
                ]}
              />
            )}
          </span>
        </span>
      </div>

      <div ref={bodyRef} className="panel-body git-body">
        <div className="section sec-repos">
          <div className="section-header" onClick={() => toggle('repos')}>
            {collapsed.repos ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />} <Icon.git size={12} className="section-icon" /> Repositorios <span className="count">{repos.length}</span>
            {dirtyCount > 0 && <span className="repo-badge changes" title={`${dirtyCount} repositorios con cambios`}>{dirtyCount} con cambios</span>}
            <span className="row-actions" onClick={(e) => e.stopPropagation()}>
              {dirtyCount > 0 && (
                <button className="icon-btn" title="Seleccionar todos los repositorios con cambios" onClick={pickDirty}>
                  <Icon.check size={13} />
                </button>
              )}
              {picked.size > 0 && (
                <button className="icon-btn" title="Quitar la selección" onClick={() => setPicked(savePicked(new Set()))}>
                  <Icon.minus size={13} />
                </button>
              )}
            </span>
          </div>
          {!collapsed.repos && (
            <>
              {repos.length > 0 && (
                <>
                  <div ref={reposRef} className="section-scroll list-scroll" style={{ maxHeight: heights.repos }}>
                    <PickCtx.Provider value={{ picked, pick }}>
                      <RepoTree repos={repos} active={repo} hooks={hooks} />
                    </PickCtx.Provider>
                  </div>
                  {sash('repos', reposRef)}
                </>
              )}
              {repos.length === 0 && (
                <div className="empty small">
                  <p>No se han encontrado repositorios Git en esta carpeta.</p>
                  <div className="row gap" style={{ justifyContent: 'center' }}>
                    <button className="btn primary small" onClick={() => run('init', () => api.git.init(ps.state.workspace), 'Repositorio inicializado').then(() => ps.addRepoToProject(ps.state.workspace))}>
                      Inicializar
                    </button>
                    <button className="btn small" onClick={() => cloneRepo(ps)}>Clonar…</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {multi && (
          <div className="section sec-picked">
            <div className="section-header" onClick={() => toggle('picked')}>
              {collapsed.picked ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />} <Icon.fileEdit size={12} className="section-icon" /> Cambios
              <span className="count">{shownList.length}</span>
            </div>
            {!collapsed.picked && (
              <>
                {/* sin scroll común: cada repo enseña su cabecera siempre y desplaza solo sus ficheros */}
                {/* «Cambios» es el bloque principal con varios repos: ocupa todo el hueco libre hasta el Grafo */}
                <div ref={pickedRef} className="picked-list">
                  {shownList.map((r) => (
                    <PickedRepo key={r} path={r} current={r === repo} />
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {git?.isRepo && repo && (
          <>
            {!multi && <div className="section sec-commit">
              <div className="section-header" style={{ cursor: 'default' }}>
                <Icon.fileEdit size={12} className="section-icon" /> Cambios
                <span className="count">{git.branch}</span>
              </div>
            <div className="branch-bar">
              <div className="dropdown" style={{ flex: 1, minWidth: 0 }}>
                <button className="btn ghost branch-btn" onClick={() => setBranchMenu(!branchMenu)} title="Cambiar de rama">
                  <Icon.branch size={13} /> <span className="ellipsis">{git.branch}</span> <Icon.chevronDown size={12} />
                </button>
                {branchMenu && <BranchMenu cwd={repo} onClose={() => setBranchMenu(false)} />}
              </div>
              <button className="btn ghost" title="Fetch" disabled={!!busy} onClick={() => run('fetch', () => api.git.fetch(repo), 'Fetch completado')}>
                <Icon.refresh size={13} />
              </button>
              <button className="btn ghost" title="Pull" disabled={!!busy} onClick={() => run('pull', () => api.git.pull(repo), 'Pull completado')}>
                <Icon.down size={13} /> {git.behind || ''}
              </button>
              <button className="btn ghost" title="Push" disabled={!!busy} onClick={() => run('push', () => api.git.push(repo), 'Push completado')}>
                <Icon.up size={13} /> {git.ahead || ''}
              </button>
              <button className="btn ghost" title="Pull request (GitHub CLI)" onClick={() => setPrOpen(true)}>
                PR
              </button>
            </div>
            {prOpen && <PRDialog cwd={repo} branch={git.branch ?? ''} onClose={() => setPrOpen(false)} />}

            {git.operation && (
              <div className="op-banner">
                <Icon.warn size={14} />
                <span>
                  {git.operation === 'merge' ? 'Merge' : git.operation === 'rebase' ? 'Rebase' : git.operation === 'cherry-pick' ? 'Cherry-pick' : 'Revert'} en curso
                  {conflicts.length ? ` · ${conflicts.length} conflicto${conflicts.length === 1 ? '' : 's'}` : ' · sin conflictos'}
                </span>
                <span style={{ flex: 1 }} />
                <button
                  className="btn small primary"
                  disabled={conflicts.length > 0 || !!busy}
                  title={conflicts.length ? 'Resuelve primero los conflictos' : 'Continuar'}
                  onClick={() => run('op', () => api.git.run(repo, git.operation === 'merge' ? ['commit', '--no-edit'] : [git.operation!, '--continue']), 'Hecho')}
                >
                  Continuar
                </button>
                <button
                  className="btn small ghost"
                  onClick={async () =>
                    (await confirmAsync(`¿Abortar el ${git.operation}?`, 'Se vuelve al estado anterior a la operación.', true)) && run('op', () => api.git.run(repo, [git.operation!, '--abort']), 'Abortado')
                  }
                >
                  Abortar
                </button>
              </div>
            )}

            <div className="commit-box">
              <textarea
                ref={msgRef}
                className="input"
                rows={1}
                placeholder={`Mensaje de commit · ⌘↵`}
                title={`Commit en ${basename(repo)} · ${git.branch}`}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) doCommit()
                }}
              />
              <div className="commit-actions">
                <button
                  className="btn primary"
                  disabled={!!busy}
                  title={primaryAction === 'pull' ? (git.ahead ? 'Las ramas han divergido; pull solo admite avance rápido' : 'Descargar cambios de la rama remota') : primaryAction === 'push' ? 'Subir commits a la rama remota' : undefined}
                  onClick={() => primaryAction === 'pull' ? run('pull', () => api.git.pull(repo), 'Pull completado') : primaryAction === 'push' ? run('push', () => api.git.push(repo), 'Push completado') : doCommit()}
                >
                  {primaryAction === 'pull' ? <Icon.down size={13} /> : primaryAction === 'push' ? <Icon.up size={13} /> : <Icon.check size={13} />}
                  {primaryAction === 'pull' ? busy === 'pull' ? 'Pull…' : `Pull · ${git.behind}` : primaryAction === 'push' ? busy === 'push' ? 'Push…' : `Push · ${git.ahead}` : busy === 'commit' ? 'Commit…' : staged.length || amend ? 'Commit' : 'Commit todo'}
                </button>
                <GenerateButton busy={busy === 'generate'} disabled={!!busy} onClick={generate} />
              </div>
            </div>
            </div>}

            {conflicts.length > 0 && (
              <div className="section">
                <div className="section-header">
                  <Icon.alert size={12} className="section-icon" /> Conflictos <span className="count">{conflicts.length}</span>
                </div>
                {conflicts.map((f) => (
                  <div key={'c' + f.path} className="file-row conflict" onClick={() => ps.openFile(`${repo}/${f.path}`)} title="Abrir para resolver a mano">
                    <span className="file-name ellipsis">
                      {basename(f.path)} <span className="muted small">{dirname(f.path)}</span>
                    </span>
                    <span className="row-actions always" onClick={(e) => e.stopPropagation()}>
                      <button className="btn ghost small" title="Quedarse con nuestra versión" onClick={() => run('ours', async () => (await api.git.run(repo, ['checkout', '--ours', '--', f.path]), await api.git.stage(repo, [f.path])))}>
                        Nuestra
                      </button>
                      <button className="btn ghost small" title="Quedarse con la versión entrante" onClick={() => run('theirs', async () => (await api.git.run(repo, ['checkout', '--theirs', '--', f.path]), await api.git.stage(repo, [f.path])))}>
                        Suya
                      </button>
                      <button className="icon-btn" title="Marcar como resuelto" onClick={() => run('stage', () => api.git.stage(repo, [f.path]))}>
                        <Icon.check size={13} />
                      </button>
                      <button
                        className="icon-btn"
                        title="Pedir a un agente que lo resuelva"
                        onClick={() =>
                          ps.ask(settings?.defaultAgent ?? 'claude', `Resuelve los conflictos de merge del fichero ${f.path} conservando la intención de ambos lados. Elimina los marcadores de conflicto y no hagas commit.`, {
                            fresh: true,
                            cwd: repo,
                            withContext: false
                          })
                        }
                      >
                        <Icon.sparkles size={13} />
                      </button>
                    </span>
                    <span className="st-letter st-!">!</span>
                  </div>
                ))}
              </div>
            )}

            {!multi && staged.length > 0 && (
              <div className={`section sec-staged ${collapsed.staged ? 'folded' : ''}`}>
                <div className="section-header" onClick={() => toggle('staged')}>
                  {collapsed.staged ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />} <Icon.check size={12} className="section-icon" /> Preparados
                  <span className="count">{staged.length}</span>
                  <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                    <button className="icon-btn" title="Quitar todo del stage" onClick={() => run('unstage', () => api.git.unstage(repo, staged.map((f) => f.path)))}>
                      <Icon.minus size={13} />
                    </button>
                  </span>
                </div>
                {!collapsed.staged && <><div ref={stagedRef} className="section-scroll list-scroll" style={{ maxHeight: heights.staged }}>{
                  staged.map((f) => (
                    <FileRow
                      key={'s' + f.path}
                      f={f}
                      cwd={repo}
                      staged
                      stats={stats.staged[f.path]}
                      onOpen={() => ps.openDiff(repo, f.path, 'staged')}
                      onUnstage={() => run('unstage', () => api.git.unstage(repo, [f.path]))}
                    />
                  ))}</div>{sash('staged', stagedRef)}</>}
              </div>
            )}
            {!multi && <div className={`section sec-changes ${collapsed.changes || !unstaged.length ? 'folded' : ''}`}>
              <div className="section-header" onClick={() => toggle('changes')}>
                {collapsed.changes || !unstaged.length ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />} <Icon.fileEdit size={12} className="section-icon" /> Pendientes
                <span className="count">{unstaged.length}</span>
                {unstaged.length > 0 && (
                  <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn"
                      title="Descartar todo"
                      onClick={async () => {
                        if (await confirmAsync(`¿Descartar los cambios de ${unstaged.length} ficheros?`, 'Incluye ficheros nuevos sin seguimiento. No se puede deshacer.', true))
                          run('discard', () => api.git.discard(repo, unstaged.map((f) => ({ path: f.path, untracked: f.untracked }))))
                      }}
                    >
                      <Icon.undo size={13} />
                    </button>
                    <button className="icon-btn" title="Preparar todo" onClick={() => run('stage', () => api.git.stage(repo, unstaged.map((f) => f.path)))}>
                      <Icon.plus size={13} />
                    </button>
                  </span>
                )}
              </div>
              {!collapsed.changes && unstaged.length > 0 && <><div ref={changesRef} className="section-scroll list-scroll" style={{ maxHeight: heights.changes }}>
                {unstaged.map((f) => (
                  <FileRow
                    key={'u' + f.path}
                    f={f}
                    cwd={repo}
                    staged={false}
                    stats={stats.unstaged[f.path]}
                    onOpen={() => (f.untracked ? ps.openFile(`${repo}/${f.path}`) : ps.openDiff(repo, f.path, 'unstaged'))}
                    onStage={() => run('stage', () => api.git.stage(repo, [f.path]))}
                    onDiscard={async () => {
                      if (await confirmAsync(`¿Descartar los cambios en ${f.path}?`, 'No se puede deshacer.', true)) run('discard', () => api.git.discard(repo, [{ path: f.path, untracked: f.untracked }]))
                    }}
                  />
                ))}
              </div>{sash('changes', changesRef)}</>}
            </div>}

            {/* el Grafo va pegado abajo; abierto, se le cambia el alto con el tirador de encima */}
            <div className={`section graph ${collapsed.graph ? 'folded' : ''}`}>
              {!collapsed.graph && sash('graph', graphRef, true)}
              <div className="section-header" onClick={() => toggle('graph')}>
                {collapsed.graph ? <Icon.chevronRight size={12} /> : <Icon.chevronDown size={12} />} <Icon.history size={12} className="section-icon" /> Grafo
              </div>
              {!collapsed.graph && <div ref={graphRef} className="section-scroll flush graph-scroll" style={{ height: heights.graph }}><HistoryList cwd={repo} embedded /></div>}
            </div>
            <Worktrees cwd={repo} />
          </>
        )}
      </div>
    </div>
  )
}
