// «Seleccionar todo» (⌘A) llega del menú nativo. El genérico de WebKit no sirve en el editor: Monaco solo ve su
// textarea oculto y acababa seleccionando un trozo (o el HTML de la página). Aquí cada vista lo resuelve: el editor,
// el fichero entero; la terminal, todo su texto; un campo, su contenido.
const EVENT = 'ambidex-select-all'

export function onSelectAll(el: HTMLElement | null | undefined, fn: () => void): () => void {
  if (!el) return () => {}
  const h = (e: Event) => (e.preventDefault(), fn())
  el.addEventListener(EVENT, h)
  return () => el.removeEventListener(EVENT, h)
}

export function installSelectAll() {
  ;(window as unknown as { __ambidexSelectAll: () => void }).__ambidexSelectAll = () => {
    const el = document.activeElement as HTMLElement | null
    if (el && el !== document.body) {
      if (!el.dispatchEvent(new Event(EVENT, { bubbles: true, cancelable: true }))) return
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.select()
    }
    document.execCommand('selectAll')
  }
}
