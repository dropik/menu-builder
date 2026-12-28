import { parseAsync, renderDocument } from 'docx-preview'

export type PageSize = { width: number; height: number }   // microns
export interface Rendered { page: PageSize; overflow: boolean }

const OPTIONS = { inWrapper: false, ignoreLastRenderedPageBreak: true, useBase64URL: true, keepOrigin: true }
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

interface Line { height: number; foot: number }   // relative to the text size; foot = from the top of the line to the base of the letters
const CALIBRI: Line = { height: 2500 / 2048, foot: 1950 / 2048 }   // also for its stand-in Carlito, which browsers do not all place alike
const lines = new Map<string, Line>()
/** A font's natural line. Word's "auto" spacing multiplies its height and adds what is more than the natural line below the letters. */
function lineOf(family: string): Line {
  if (/^["']?(calibri|carlito)/i.test(family)) return CALIBRI
  let r = lines.get(family)
  if (!r) {
    const s = document.createElement('div')
    s.style.cssText = 'position:absolute;visibility:hidden;font-size:1000px;line-height:normal;white-space:nowrap'
    s.style.fontFamily = family; s.textContent = 'Ag'
    const base = baseMark(); s.append(base); document.body.append(s)
    const box = s.getBoundingClientRect()
    r = { height: box.height / 1000, foot: (base.getBoundingClientRect().bottom - box.top) / 1000 }; s.remove()
    lines.set(family, r)
  }
  return r
}
/** Something without a size, whose bottom is where the letters of its line stand. */
function baseMark(): HTMLElement { const e = document.createElement('i'); e.style.cssText = 'display:inline-block;width:0;height:0'; return e }

/** The declared line spacing: a multiple of the text size, or a fixed number of pixels. Told apart at two large sizes, as old browsers cut off fractions. */
function spacing(p: HTMLElement): { times: number } | { px: number } {
  const probe = document.createElement('i'); p.append(probe)
  const at = (size: number) => { probe.style.fontSize = `${size}px`; return parseFloat(getComputedStyle(probe).lineHeight) }
  const one = at(1000), two = at(2000); probe.remove()
  if (isNaN(two)) return { times: 1 }
  return two > one * 1.5 ? { times: two / 2000 } : { px: two }
}

/** docx-preview gets the default font and Word's line heights wrong; this brings the page in line with Word. */
async function matchWord(host: HTMLElement, xml?: Document, settings?: Document) {
  for (const style of host.querySelectorAll('style')) {
    style.textContent = style.textContent!
      .replace(/^\.docx p, (p\.[\w-]+) span \{/gm, '.docx p, .docx p span, $1 span {')
      .replace(/^(p\.[\w-]+) span \{/gm, '$1, $1 span {')
      .replace(/^\.docx table, (table\.[\w-]+) td \{/gm, '.docx table td, $1 td {')
      .replaceAll('hyphens: auto', 'hyphens: manual; font-variant-ligatures: none')
  }
  const ps = [...host.querySelectorAll<HTMLElement>('section.docx article p')]
  // Blank lines and line heights also depend on the size of the paragraph mark, which is not in the rendered page
  const marks = xml ? [...xml.getElementsByTagNameNS(W, 'p')].map(p => {
    const rpr = [...p.children].find(c => c.localName === 'pPr')?.getElementsByTagNameNS(W, 'rPr')[0]
    return rpr?.getElementsByTagNameNS(W, 'sz')[0]?.getAttributeNS(W, 'val') ?? null
  }) : []
  ps.forEach((p, i) => {
    if (marks.length === ps.length && marks[i]) p.style.fontSize = `${+marks[i]! / 2}pt`
    if (!p.textContent && !p.querySelector('img, svg')) p.append('\u200b')
  })
  // Table indents are ignored too. Up to Word 2010 mode they are measured to the text, later to the border.
  const mode = [...settings?.getElementsByTagNameNS(W, 'compatSetting') ?? []].find(c => c.getAttributeNS(W, 'name') === 'compatibilityMode')?.getAttributeNS(W, 'val')
  const body = xml?.getElementsByTagNameNS(W, 'body')[0], tables = [...host.querySelectorAll<HTMLElement>('section.docx > article > table')]
  const source = [...body?.children ?? []].filter(e => e.localName === 'tbl')
  if (source.length === tables.length) tables.forEach((t, i) => {
    const ind = source[i].getElementsByTagNameNS(W, 'tblInd')[0], cell = t.querySelector('td')
    if (ind?.getAttributeNS(W, 'type') === 'dxa') t.style.marginLeft = `calc(${+ind.getAttributeNS(W, 'w')! / 20}pt - ${+(mode ?? 12) < 15 && cell ? getComputedStyle(cell).paddingLeft : '0pt'})`
  })
  // Word's cell widths include the inner margins; Safari would add them
  for (const c of host.querySelectorAll<HTMLElement>('section.docx td')) c.style.boxSizing = 'border-box'
  // Fonts load on first use; line heights can only be measured afterwards
  await Promise.all([...new Set(ps.flatMap(p => [p, ...p.querySelectorAll('span')]).map(e => { const c = getComputedStyle(e); return `${c.fontStyle} ${c.fontWeight} 20px ${c.fontFamily}` }))].map(f => document.fonts.load(f, 'Aàß').catch(() => [])))
  await document.fonts.ready
  // Old browsers only know whole pixels for a line, and round text sizes before multiplying. So every line gets whole pixels,
  // the paragraph the exact height Word gives it, and the letters are moved to where Word puts them.
  const px = (e: Element, what: 'fontSize' | 'paddingTop' | 'paddingBottom' | 'borderTopWidth' | 'borderBottomWidth') => parseFloat(getComputedStyle(e)[what]) || 0
  const plan = ps.map(p => {
    const picture = !!p.querySelector('img, svg')
    const space = spacing(p)
    // A line that only holds a picture is as tall as the picture, with the extra spacing of its paragraph below
    if (picture && !p.textContent!.trim()) return { alone: 'px' in space ? 0 : Math.max(0, (space.times - 1) * lineOf(getComputedStyle(p).fontFamily).height * px(p, 'fontSize')) }
    const parts = [p, ...p.querySelectorAll<HTMLElement>('span')].map(e => {
      const size = px(e, 'fontSize'), line = lineOf(getComputedStyle(e).fontFamily)
      return { e, height: 'px' in space ? space.px : space.times * line.height * size, foot: 'px' in space ? null : line.foot * size }
    })
    return { alone: null, picture, parts, tallest: parts.reduce((a, b) => b.height > a.height ? b : a) }
  })
  ps.forEach((p, i) => {
    const at = plan[i]
    if (at.alone === null) for (const { e, height } of at.parts) e.style.lineHeight = `${Math.round(height)}px`
    else { p.style.lineHeight = '0'; p.style.paddingBottom = `${(px(p, 'paddingBottom') + at.alone).toFixed(3)}px` }
  })
  const placed = ps.map((p, i) => {
    const at = plan[i]
    if (at.alone !== null || at.picture || !Math.round(at.tallest.height)) return null
    const { tallest } = at
    const base = baseMark(); p.insertBefore(base, p.firstChild)
    const box = p.getBoundingClientRect(), top = box.top + px(p, 'borderTopWidth') + px(p, 'paddingTop')
    const inner = box.bottom - px(p, 'borderBottomWidth') - px(p, 'paddingBottom') - top, foot = base.getBoundingClientRect().bottom - top; base.remove()
    const count = Math.round(inner / Math.round(tallest.height))
    return { height: inner + count * (tallest.height - Math.round(tallest.height)), down: tallest.foot === null ? 0 : tallest.foot - foot }
  })
  ps.forEach((p, i) => {
    const at = placed[i]; if (!at) return
    p.style.boxSizing = 'content-box'; p.style.height = `${at.height.toFixed(3)}px`
    if (at.down) { p.style.position = 'relative'; p.style.top = `${at.down.toFixed(3)}px` }
  })
}

/** Draws a .docx into `host`, which must be in the page. Preview and printing both use this, so they always look the same. */
export async function drawDocx(docx: Uint8Array, host: HTMLElement): Promise<Rendered> {
  const doc = await parseAsync(docx, OPTIONS)
  const nodes: Node[] = await renderDocument(doc, OPTIONS) as any
  host.replaceChildren(...nodes)
  await matchWord(host, doc.documentPart?._xmlDocument, doc.settingsPart?._xmlDocument)
  await Promise.all([...host.querySelectorAll('img')].map(i => i.decode().catch(() => {})))
  const pages = [...host.querySelectorAll<HTMLElement>('section.docx')], first = pages[0]
  if (!first) throw new Error('Il documento è vuoto.')
  const h = parseFloat(getComputedStyle(first).minHeight) || 1122.5, um = 25400 / 96
  return { page: { width: Math.round(first.offsetWidth * um), height: Math.round(h * um) }, overflow: pages.length > 1 || first.offsetHeight > h + 2 }
}
