import { describe, expect, it } from 'vitest'
import { findPathRefs, resolvePathRef } from '../src/shared/path-links'

const files = new Set(['app/src/lib/utils.ts', 'app/src/components/Button/index.tsx', 'app/src/shared/types.ts', 'app/package.json', 'app/docs/guide.md', 'app/sql/024_alerts.sql'])

describe('rutas en el código para abrir con ⌘+clic', () => {
  it('encuentra imports, require y rutas sueltas con línea', () => {
    expect(findPathRefs(`import { x } from '../lib/utils'`).map((r) => r.spec)).toEqual(['../lib/utils'])
    expect(findPathRefs(`const a = require("./Button")`).map((r) => r.spec)).toEqual(['./Button'])
    expect(findPathRefs(`// ver src/lib/utils.ts:12 y docs/guide.md`).map((r) => r.spec)).toEqual(['src/lib/utils.ts:12', 'docs/guide.md'])
    expect(findPathRefs(`fetch('https://x.com/a/b')`)).toEqual([])
  })
  it('resuelve relativas, con extensión implícita e index', () => {
    expect(resolvePathRef('../lib/utils', 'app/src/components/Card.tsx', files)).toEqual({ path: 'app/src/lib/utils.ts' })
    expect(resolvePathRef('./Button', 'app/src/components/Card.tsx', files)).toEqual({ path: 'app/src/components/Button/index.tsx' })
  })
  it('resuelve desde la raíz del repo, con línea, y alias', () => {
    expect(resolvePathRef('src/lib/utils.ts:12', 'app/src/components/Card.tsx', files)).toEqual({ path: 'app/src/lib/utils.ts', line: 12 })
    expect(resolvePathRef('sql/024_alerts.sql', 'app/docs/guide.md', files)).toEqual({ path: 'app/sql/024_alerts.sql' })
    expect(resolvePathRef('@shared/types', 'app/src/components/Card.tsx', files)).toEqual({ path: 'app/src/shared/types.ts' })
  })
  it('no enlaza lo que no existe ni paquetes', () => {
    expect(resolvePathRef('react', 'app/src/a.ts', files)).toBeNull()
    expect(resolvePathRef('./nada', 'app/src/a.ts', files)).toBeNull()
  })
})
