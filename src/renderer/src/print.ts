import { drawDocx, type PageSize } from './docx'
import fonts from './fonts.css?inline'

export const MAC = import.meta.env.MODE === 'mac'
/** The page as XHTML. Read back as plain HTML, pictures that sit in a paragraph would end up outside of it. */
function asXhtml(host: HTMLElement) {
  const doc = document.implementation.createHTMLDocument(''), style = doc.createElement('style')
  style.textContent = `${fonts}\nhtml, body { margin: 0; background: #fff }`
  doc.head.appendChild(style)
  for (const n of Array.from(host.childNodes)) doc.body.appendChild(doc.importNode(n, true))
  return new XMLSerializer().serializeToString(doc.documentElement)
}

/**
 * Lays the document out exactly like the preview, but where only the printer sees it (see "Printing" in styles.css),
 * and hands it to `print`. With `dialog`, waits until the system's print dialog is closed.
 */
export async function onPage(docx: Uint8Array, title: string, print: (page: PageSize & { title?: string; xhtml?: string }) => Promise<unknown>, dialog = false) {
  const host = document.createElement('div'), size = document.createElement('style'), before = document.title
  host.className = 'print-page'
  document.body.append(host)
  try {
    const { page } = await drawDocx(docx, host)
    if (MAC) return void await print({ ...page, title, xhtml: asXhtml(host) })   // another web view prints it, and the call itself waits
    size.textContent = `@page { size: ${page.width / 1000}mm ${page.height / 1000}mm; margin: 0 }`
    document.head.append(size)
    document.title = title   // names the print job
    // The call returns while the dialog is open, and this event marks its end
    const closed = dialog ? new Promise(r => addEventListener('afterprint', r, { once: true })) : null
    await print(page)
    await closed
  } finally { host.remove(); size.remove(); document.title = before }
}
