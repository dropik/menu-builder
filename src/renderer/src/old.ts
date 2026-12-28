// What the web view of macOS 10.13 (Safari 11) lacks. Only built into the Mac version, see vite.config.mts.
import 'core-js/stable'

document.documentElement.classList.add('mac')   // for styles.css

for (const c of [Element, Document, DocumentFragment]) {
  if (!('replaceChildren' in c.prototype)) Object.defineProperty(c.prototype, 'replaceChildren', {
    configurable: true, writable: true,
    value(this: ParentNode & Node, ...nodes: (Node | string)[]) { while (this.lastChild) this.removeChild(this.lastChild); this.append(...nodes) }
  })
}

/** Looks a few times a second whether a size has changed, which is all the preview needs. */
if (!('ResizeObserver' in window)) (window as any).ResizeObserver = class {
  private seen = new Map<Element, string>()
  private timer = 0
  constructor(private changed: () => void) {}
  private size = (e: Element) => `${e.clientWidth} ${e.clientHeight}`
  observe(e: Element) {
    this.seen.set(e, '')
    this.timer ||= window.setInterval(() => {
      let any = false
      this.seen.forEach((old, e) => { const now = this.size(e); if (now !== old) { this.seen.set(e, now); any = true } })
      if (any) this.changed()
    }, 150)
  }
  unobserve(e: Element) { this.seen.delete(e) }
  disconnect() { clearInterval(this.timer); this.timer = 0; this.seen.clear() }
}
