// Makes the web view of the tests behave like the one of macOS 10.13 (Safari 11), as far as this app is concerned:
// takes away what came later, and applies the styles that are meant for it. Runs in the page before anything else.
export function pretendOld() {
  const gone = [[Element, 'replaceChildren computedStyleMap checkVisibility animate getAnimations ariaLabel toggleAttribute getHTML setHTMLUnsafe part'], [Document, 'replaceChildren adoptedStyleSheets getAnimations startViewTransition timeline'], [DocumentFragment, 'replaceChildren'],
    [Blob, 'text arrayBuffer stream bytes'], [Array, 'flat flatMap at findLast findLastIndex toSorted toReversed toSpliced with'], [String, 'matchAll replaceAll at trimStart trimEnd isWellFormed toWellFormed'], [Uint8Array, 'at findLast toSorted toReversed with toBase64 toHex setFromBase64'],
    [HTMLElement, 'inert showPopover hidePopover togglePopover popover'], [HTMLDialogElement, 'show showModal close requestClose'], [HTMLInputElement, 'showPicker'], [Symbol, 'description'], [Response, 'bytes'], [CSSStyleSheet, 'replaceSync'], [Crypto, 'randomUUID']]
  for (const [c, names] of gone) for (const n of names.split(' ')) delete c.prototype[n]
  for (const n of 'ResizeObserver IntersectionObserver structuredClone queueMicrotask reportError WeakRef FinalizationRegistry AggregateError globalThis scheduler requestIdleCallback cancelIdleCallback Iterator PointerEvent CSSUnitValue navigation OffscreenCanvas BroadcastChannel visualViewport'.split(' ')) try { delete window[n] } catch { /* fixed */ }
  for (const [o, names] of [[Object, 'fromEntries groupBy hasOwn'], [Promise, 'allSettled any withResolvers try'], [AbortSignal, 'timeout any'], [URL, 'canParse parse']]) for (const n of names.split(' ')) delete o[n]
  const type = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'type')
  Object.defineProperty(HTMLInputElement.prototype, 'type', { ...type, set(v) { type.set.call(this, v === 'date' ? 'text' : v) } })
  const restyle = () => {
    if (window.pretended) return
    for (const sheet of document.styleSheets) {
      let late = ''
      for (const r of sheet.cssRules) {
        if (r.style?.display === 'flex') r.style.removeProperty('gap')
        if (r instanceof CSSSupportsRule && r.conditionText.includes('not (inset')) late += [...r.cssRules].map(x => x.cssText).join('\n')
      }
      if (!late) continue
      sheet.insertRule('dialog { display: inline; position: static; inset: auto; margin: 0; width: auto; height: auto; max-width: none; max-height: none; border: 0; padding: 0 }', 0)
      sheet.insertRule('[popover] { display: block }', 0)   // the newer web view hides these by itself
      sheet.insertRule(`@media all { ${late} }`, sheet.cssRules.length)
      const style = document.documentElement.style
      Object.defineProperty(document.documentElement, 'style', { value: new Proxy(style, { has: (s, k) => k !== 'scrollMargin' && k in s }) })
      window.pretended = true
    }
  }
  addEventListener('DOMContentLoaded', restyle); addEventListener('load', restyle)
}
