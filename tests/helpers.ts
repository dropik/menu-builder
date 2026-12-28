import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import PizZip from 'pizzip'
import type { Menu, MenuItem, MenuType } from '../src/shared/types'

const SEED = join(__dirname, '..', 'resources', 'seed')
const json = (f: string) => JSON.parse(readFileSync(join(SEED, f), 'utf8'))
export const template = (f: string) => new Uint8Array(readFileSync(join(SEED, f)))
/** The original menus and the history stay on the PC. Elsewhere there are no samples, and a few invented menus. */
const SAMPLES = join(__dirname, '../docs/samples')
export const hasSamples = existsSync(SAMPLES)
export const sample = (f: string) => new Uint8Array(readFileSync(join(SAMPLES, f)))

/** The supplied menu types and history, as the database is first filled (src-tauri/src/store.rs). */
const setup = json('setup.json'), seed = json('seed.json')
const past = existsSync(join(SEED, 'history.json')) ? json('history.json') : JSON.parse(readFileSync(join(__dirname, 'history.json'), 'utf8'))
const heading = (t: any, key: string): string => t.headings ? setup.sections[key].heading : ''
export const types: (MenuType & { file: string })[] = setup.types.map((t: any, i: number) => ({
  id: i + 1, name: t.name, title: t.title, templateId: 0, file: t.template, filePattern: t.filePattern, defaultOn: t.defaultOn, archived: false,
  sections: t.sections.map(([key, count]: [string, number]) => ({ key, count, label: setup.sections[key].label, heading: heading(t, key), courseId: setup.courses.findIndex((c: any) => c.key === key) + 1 }))
}))
const dishes = new Map<number, any>(seed.dishes.map((d: any) => [d.id, d]))
export const history: Menu[] = past.map((m: any, i: number) => {
  const n = setup.types.findIndex((t: any) => t.key === m.type)
  return {
    id: i + 1, date: m.date, typeId: n + 1, label: m.label, note: m.note,
    sections: m.sections.map(([key, items]: [string, any[]]) => ({ key, label: setup.sections[key].label, heading: heading(setup.types[n], key),
      items: items.map((i): MenuItem => { const d = dishes.get(i); return d ? { dishId: d.id, it: d.it, en: d.en, de: d.de } : { dishId: i[0], it: i[1], en: i[2], de: i[3] } }) }))
  }
})
export const menuOn = (date: string, typeId = 1) => structuredClone(history.find(m => m.date === date && m.typeId === typeId)!)

export const xmlOf = (b: Uint8Array) => new PizZip(b).file('word/document.xml')!.asText()
const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
export function paragraphs(b: Uint8Array) {
  return [...xmlOf(b).matchAll(/<w:p(?: [^>]*)?>.*?<\/w:p>/gs)].map(([p]) => {
    const run = p.match(/<w:r(?: [^>]*)?>.*?<\/w:r>/s)?.[0] ?? ''
    return {
      text: unescape([...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('')).trim(),
      bold: /<w:b\/>/.test(run), italic: /<w:i\/>/.test(run), size: run.match(/<w:sz w:val="(\d+)"/)?.[1] ?? null
    }
  })
}
