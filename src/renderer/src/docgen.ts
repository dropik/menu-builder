import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import InspectModule from 'docxtemplater/js/inspect-module.js'
import { dateTags } from '../../shared/dates'
import type { Menu, MenuType, TemplateCheck } from '../../shared/types'

/** Marks values that are intentionally empty; a paragraph holding nothing else is removed. */
const EMPTY = '\uE000'
const DATE_TAGS = Object.keys(dateTags('2026-01-01'))
const DISH_TAGS = ['it', 'en', 'de', 'gap', 'n']
const SECTION_TAGS = ['heading', 'label', 'dishes']

function open(buf: Uint8Array): PizZip {
  let zip: PizZip
  try { zip = new PizZip(buf) } catch { throw new Error('Questo non è un file Word .docx. I vecchi file .doc vanno prima salvati come .docx in Word.') }
  if (!zip.file('word/document.xml')) throw new Error('Questo non è un file Word .docx.')
  return zip
}

/** The template library reports problems in English; these are the ones a template edited in Word can have. */
const PROBLEMS: Record<string, (tag: string) => string> = {
  unopened_tag: t => `Vicino a “${t}” manca una parentesi {.`,
  unclosed_tag: t => `Vicino a “${t}” manca una parentesi }.`,
  duplicate_open_tag: t => `Prima di “${t}” c’è una parentesi { di troppo.`,
  duplicate_close_tag: t => `Dopo “${t}” c’è una parentesi } di troppo.`,
  unopened_loop: t => `C’è {/${t}}, ma manca {#${t}}.`,
  unclosed_loop: t => `C’è {#${t}}, ma manca {/${t}}.`,
  closing_tag_does_not_match_opening_tag: t => `{#${t}} non è chiuso dal campo corrispondente.`
}
function explain(e: any): string[] {
  const list: any[] = e?.properties?.errors ?? [e]
  return [...new Set(list.map(x => {
    const p = x?.properties ?? {}, tag = String(p.xtag ?? p.openingtag ?? '').replace(/^[#/{]+|}+$/g, '')
    return PROBLEMS[p.id]?.(tag) ?? (tag ? `Il campo “${tag}” non è scritto correttamente.` : p.explanation ?? x?.message ?? String(x))
  }))]
}

function create(buf: Uint8Array, modules: any[] = []): Docxtemplater {
  try {
    return new Docxtemplater(open(buf), {
      paragraphLoop: true, linebreaks: true, modules, nullGetter: () => EMPTY,
      // Default error logging prints the whole template to the console
      errorLogging: false
    })
  } catch (e: any) {
    if (e?.properties) throw new Error('Il modello ha un problema: ' + explain(e).join(' '))
    throw e
  }
}

function removeEmptyParagraphs(xml: string): string {
  if (!xml.includes(EMPTY)) return xml
  // innermost paragraphs only, so text boxes nested in a paragraph stay intact
  const out = xml.replace(/<w:p(?: [^>]*)?>(?:(?!<w:p[ >]).)*?<\/w:p>/gs, (p, at: number) => {
    if (!p.includes(EMPTY)) return p
    const text = [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('')
    if (text.replaceAll(EMPTY, '').trim() || /<w:(drawing|pict|object|sectPr)\b/.test(p)) return p
    // a table cell must keep at least one paragraph
    const alone = /(<w:tc>|<\/w:tcPr>|<w:tcPr\/>)$/.test(xml.slice(Math.max(0, at - 12), at)) && xml.startsWith('</w:tc>', at + p.length)
    return alone ? p : ''
  })
  return out.replaceAll(EMPTY, '')
}

export function renderMenu(template: Uint8Array, type: MenuType, menu: Menu): Uint8Array {
  const v = (s: string) => s.trim() || EMPTY
  const sections = menu.sections.map(s => {
    const items = s.items.filter(i => i.it || i.en || i.de)
    return {
      key: s.key, label: v(s.label), heading: v(s.heading),
      dishes: items.map((i, n) => ({ it: v(i.it), en: v(i.en), de: v(i.de), n: n + 1, gap: n < items.length - 1 ? '' : EMPTY }))
    }
  })
  const data: Record<string, unknown> = { ...dateTags(menu.date), title: v(type.title), label: v(menu.label), sections: sections.filter(s => s.dishes.length) }
  for (const s of sections) data[s.key] = s.dishes
  const doc = create(template)
  try { doc.render(data) } catch (e) { throw new Error('Il modello ha un problema: ' + explain(e).join(' ')) }
  const zip = doc.getZip() as PizZip
  for (const f of zip.file(/^word\/(document|header\d*|footer\d*)\.xml$/)) zip.file(f.name, removeEmptyParagraphs(f.asText()))
  return zip.generate({ type: 'uint8array', compression: 'DEFLATE' })
}

/** Checks a template on its own, and against the menu types that print with it. */
export function checkTemplate(buf: Uint8Array, types: MenuType[] = []): TemplateCheck {
  const inspect = new InspectModule()
  let tree: Record<string, any>
  try { create(buf, [inspect]); tree = inspect.getAllTags() } catch (e: any) { return { ok: false, errors: [e.message], warnings: [], tags: [] } }
  const top = Object.keys(tree), warnings: string[] = []
  const known = new Set([...DATE_TAGS, 'title', 'label', 'sections', ...types.flatMap(t => t.sections.map(s => s.key))])
  if (types.length) for (const t of top) if (!known.has(t)) warnings.push(`{${t}} non è un campo conosciuto e non stamperà nulla.`)
  for (const t of top) {
    const inner = Object.keys(tree[t] ?? {})
    const allowed = t === 'sections' ? SECTION_TAGS : DISH_TAGS
    for (const i of inner) if (!allowed.includes(i)) warnings.push(`{${i}} dentro {#${t}} non è un campo conosciuto e non stamperà nulla.`)
  }
  if (!top.includes('sections')) for (const type of types) for (const s of type.sections)
    if (!top.includes(s.key)) warnings.push(`“${type.name}” ha la sezione “${s.label}”, ma nel modello manca {#${s.key}} … {/${s.key}}: quei piatti non verranno stampati.`)
  if (!top.includes('date') && !['weekday', 'day', 'date_en', 'date_de'].some(t => top.includes(t))) warnings.push('Nel modello manca {date}: il menu verrà stampato senza data.')
  return { ok: true, errors: [], warnings: [...new Set(warnings)], tags: top }
}
