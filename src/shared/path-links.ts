// Rutas a ficheros dentro del código (imports, require, rutas entre comillas, «src/a.ts:12») para abrirlas con ⌘+clic
// en el editor. Todo relativo al workspace: `files` son las rutas relativas que devuelve git.

export interface PathRef {
  start: number // columna (0-based) en la línea
  end: number
  spec: string
}

const EXTS = ['', '.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte', '.css', '.scss', '.less', '.md', '.py', '.sql', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs']

// candidatos: lo que va entre comillas, y palabras sueltas con pinta de ruta (a/b.ext, ./x, ../x)
export function findPathRefs(line: string): PathRef[] {
  const out: PathRef[] = []
  const quoted = /(['"`])([^'"`\s]{1,300}?)\1/g
  for (let m; (m = quoted.exec(line)); ) {
    const spec = m[2]
    if (looksLikePath(spec)) out.push({ start: m.index + 1, end: m.index + 1 + spec.length, spec })
  }
  const bare = /(?<![\w'"`/.@~-])((?:\.{1,2}\/|[\w@~-][\w.@~-]*\/)[\w./@~-]*\.\w+(?::\d+)?(?::\d+)?)/g
  for (let m; (m = bare.exec(line)); ) {
    if (out.some((r) => m!.index < r.end && m!.index + m![1].length > r.start)) continue
    out.push({ start: m.index, end: m.index + m[1].length, spec: m[1] })
  }
  return out.sort((a, b) => a.start - b.start)
}

function looksLikePath(s: string) {
  if (/^[a-z][\w+.-]*:\/\//i.test(s) || s.includes('${')) return false
  return s.startsWith('./') || s.startsWith('../') || s.includes('/') || /^[\w.-]+\.\w{1,6}(?::\d+)?$/.test(s)
}

export function normalize(p: string): string {
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

// fromFile y el resultado, relativos al workspace. null si no existe ningún fichero así.
export function resolvePathRef(spec: string, fromFile: string, files: Set<string>): { path: string; line?: number } | null {
  const pos = /^(.*?)(?::(\d+))?(?::\d+)?$/.exec(spec.split(/[?#]/)[0])!
  const target = pos[1]
  const line = pos[2] ? Number(pos[2]) : undefined
  if (!target) return null
  const dir = fromFile.includes('/') ? fromFile.slice(0, fromFile.lastIndexOf('/')) : ''
  const hit = (base: string) => {
    for (const ext of EXTS) {
      const c = normalize(base + ext)
      if (c && files.has(c)) return c
    }
    return null
  }
  const found = (p: string | null) => (p ? { path: p, line } : null)
  if (target.startsWith('./') || target.startsWith('../')) return found(hit(`${dir}/${target}`))
  // desde la carpeta del fichero hacia arriba (raíz del repo, del workspace…)
  const segs = dir ? dir.split('/') : []
  for (let i = segs.length; i >= 0; i--) {
    const r = hit(`${segs.slice(0, i).join('/')}/${target.replace(/^\/+/, '')}`)
    if (r) return found(r)
  }
  // alias (@/x, ~/x, @shared/x…): se quita el primer tramo y se busca por el final, el más cercano al fichero
  const alias = /^[@~][^/]*\/(.+)$/.exec(target)
  if (alias) {
    const tails = EXTS.map((e) => '/' + normalize(alias[1] + e))
    const matches = [...files].filter((f) => tails.some((t) => ('/' + f).endsWith(t)))
    const shared = (f: string) => {
      let n = 0
      while (n < f.length && f[n] === fromFile[n]) n++
      return n
    }
    matches.sort((a, b) => shared(b) - shared(a) || a.length - b.length)
    return found(matches[0] ?? null)
  }
  return null
}
