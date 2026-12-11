import * as monaco from 'monaco-editor'
import { loader } from '@monaco-editor/react'
import { findPathRefs, resolvePathRef } from '@shared/path-links'
import { relPath } from './utils'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  }
}

// Sin un proyecto tsconfig real, evitamos falsos errores de módulos no encontrados
monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true })
monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true })
monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
  jsx: monaco.languages.typescript.JsxEmit.React,
  allowJs: true,
  target: monaco.languages.typescript.ScriptTarget.ESNext
})

monaco.editor.defineTheme('ambidex-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6c717d', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'b4a7ff' },
    { token: 'string', foreground: '9fd49a' },
    { token: 'number', foreground: 'f2b880' },
    { token: 'type', foreground: '7cc4f8' }
  ],
  colors: {
    'editor.background': '#16171c',
    'editorGutter.background': '#16171c',
    'editor.lineHighlightBackground': '#1c1e24',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#4a4e58',
    'editorLineNumber.activeForeground': '#a6aab5',
    'editor.selectionBackground': '#8b7cf640',
    'editorCursor.foreground': '#b4a7ff',
    'editorIndentGuide.background1': '#23252c',
    'editorWidget.background': '#1c1e24',
    'editorWidget.border': '#2f323b',
    'scrollbarSlider.background': '#ffffff14',
    'scrollbarSlider.hoverBackground': '#ffffff24',
    'diffEditor.insertedTextBackground': '#3fb98a28',
    'diffEditor.removedTextBackground': '#f0616d28',
    'diffEditor.insertedLineBackground': '#3fb98a12',
    'diffEditor.removedLineBackground': '#f0616d12',
    'diffEditorGutter.insertedLineBackground': '#3fb98a20',
    'diffEditorGutter.removedLineBackground': '#f0616d20'
  }
})

monaco.editor.defineTheme('ambidex-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '8a8d96', fontStyle: 'italic' },
    { token: 'keyword', foreground: '6d5ce8' },
    { token: 'string', foreground: '2f7d32' },
    { token: 'number', foreground: 'b4561b' },
    { token: 'type', foreground: '1f6fbf' }
  ],
  colors: {
    'editor.background': '#fbfbfa',
    'editorGutter.background': '#fbfbfa',
    'editor.lineHighlightBackground': '#f1f1ee',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#b5b7bd',
    'editorLineNumber.activeForeground': '#50535c',
    'editor.selectionBackground': '#6d5ce830',
    'editorCursor.foreground': '#6d5ce8',
    'diffEditor.insertedTextBackground': '#138a6224',
    'diffEditor.removedTextBackground': '#d7364424',
    'diffEditor.insertedLineBackground': '#138a6210',
    'diffEditor.removedLineBackground': '#d7364410',
    'diffEditorGutter.insertedLineBackground': '#138a621c',
    'diffEditorGutter.removedLineBackground': '#d736441c'
  }
})

loader.config({ monaco })

export const monacoTheme = (theme: 'dark' | 'light') => (theme === 'dark' ? 'ambidex-dark' : 'ambidex-light')

export { monaco }

// ---------- ⌘+clic en rutas a ficheros (imports, «src/a.ts:12»…) ----------
// Cada editor de fichero registra su modelo con el workspace, la lista de ficheros y cómo abrir uno
export interface PathLinkOwner {
  ws: string
  files: () => Promise<string[]>
  open: (path: string, line?: number) => void
}
const owners = new Map<string, PathLinkOwner>()
const LINK_SCHEME = 'ambidex-file'

export function registerPathLinks(model: monaco.editor.ITextModel | null, owner: PathLinkOwner): () => void {
  if (!model) return () => {}
  const key = model.uri.toString()
  owners.set(key, owner)
  return () => owners.get(key) === owner && owners.delete(key)
}

monaco.languages.registerLinkProvider('*', {
  async provideLinks(model) {
    const owner = owners.get(model.uri.toString())
    if (!owner || model.getLineCount() > 20000) return { links: [] }
    const from = relPath(owner.ws, model.uri.path)
    const files = new Set(await owner.files())
    const links: monaco.languages.ILink[] = []
    for (let n = 1; n <= model.getLineCount(); n++) {
      const text = model.getLineContent(n)
      if (text.length > 2000 || !/[/.]/.test(text)) continue
      for (const ref of findPathRefs(text)) {
        const hit = resolvePathRef(ref.spec, from, files)
        if (!hit) continue
        links.push({
          range: new monaco.Range(n, ref.start + 1, n, ref.end + 1),
          url: monaco.Uri.from({ scheme: LINK_SCHEME, path: `/${hit.path}`, fragment: hit.line ? String(hit.line) : '' }),
          tooltip: `Abrir ${hit.path}${hit.line ? `:${hit.line}` : ''}`
        })
      }
    }
    return { links }
  }
})

monaco.editor.registerLinkOpener({
  async open(uri) {
    if (uri.scheme !== LINK_SCHEME) return false
    // el editor con el foco es el que pidió abrirlo
    const ed = monaco.editor.getEditors().find((e) => e.hasTextFocus() || e.hasWidgetFocus())
    const owner = owners.get(ed?.getModel()?.uri.toString() ?? '') ?? [...owners.values()].at(-1)
    if (!owner) return false
    owner.open(`${owner.ws}${uri.path}`, uri.fragment ? Number(uri.fragment) : undefined)
    return true
  }
})
