import PizZip from 'pizzip'
import { describe, expect, it } from 'vitest'
import { checkTemplate, renderMenu } from '../src/renderer/src/docgen'
import type { Menu } from '../src/shared/types'
import { hasSamples, history, menuOn, paragraphs, sample, template as tpl, types, xmlOf } from './helpers'

const [normale, capodanno] = types
const print = (m: Menu) => { const t = types[m.typeId - 1]; return renderMenu(tpl(t.file), t, m) }
// formatting of blank lines is carried by the paragraph mark, not by a run
const quote = (p: any[]) => p.map(x => x.text ? { ...x, text: x.text.replace(/['’]/g, '’').replace(/\s+/g, ' ') } : { text: '' })
/** Same template with its <w:body> text edited, as a user would do in Word. */
const edited = (file: string, from: string, to: string) => {
  const z = new PizZip(tpl(file)); const x = z.file('word/document.xml')!.asText()
  expect(x).toContain(from); z.file('word/document.xml', x.replace(from, to)); return z.generate({ type: 'uint8array' }) as Uint8Array
}

describe('Word generation', () => {
  it.runIf(hasSamples)('reproduces a real menu paragraph by paragraph (26 Dec 2026)', () => {
    const original = sample('MENU 26.12.26.docx')
    const got = print(menuOn('2026-12-26'))
    expect(quote(paragraphs(got))).toEqual(quote(paragraphs(original)))
  })
  it('prints the New Year menu with one dish per course', () => {
    const m = menuOn('2025-12-31', capodanno.id), dishes = m.sections.filter(s => s.key !== 'dessert').map(s => s.items)
    expect(dishes.map(d => d.length)).toEqual([1, 1, 1])
    expect(paragraphs(print(m)).map(p => p.text).filter(Boolean)).toEqual(['MENU', 'MERCOLEDI’ 31 DICEMBRE 2025', 'CENA DI CAPODANNO', ...dishes.flat().flatMap(d => [d.it, d.en, d.de]), 'Dessert'])
  })
  it('leaves no tags or markers behind for any menu in the history', () => {
    for (const m of history.filter((m, i) => i % 7 === 0 || m.sections.some(s => s.items.length !== 2))) {
      const x = xmlOf(print(m)).replace(/uri="\{[^}]*\}"/g, '')
      expect(x).not.toMatch(/[{}\uE000]/)
      for (const s of m.sections) if (s.key !== 'dessert') for (const i of s.items) expect(paragraphs(print(m)).map(p => p.text)).toContain(i.it)
    }
  })
  it('drops the line of a missing translation instead of leaving a gap', () => {
    const m = menuOn('2026-12-26'), before = paragraphs(print(m)).length
    m.sections[0].items[0].en = ''
    expect(paragraphs(print(m)).length).toBe(before - 1)
  })
  it('escapes special characters', () => {
    const m = menuOn('2026-12-26')
    m.sections[0].items[0].it = 'Pasta & <fagioli> {x} "nonna"'
    expect(paragraphs(print(m)).map(p => p.text)).toContain('Pasta & <fagioli> {x} "nonna"')
  })
  it('prints any structure with the universal template', () => {
    const m = menuOn('2026-12-26')
    const type = { ...normale, sections: [...normale.sections, { key: 'contorni', label: 'Contorni', heading: 'Contorni / Sides / Beilagen', courseId: 1, count: 1 }] }
    const texts = paragraphs(renderMenu(tpl('universale.docx'), type, { ...m, sections: [...m.sections, { key: 'contorni', label: 'Contorni', heading: 'Contorni / Sides / Beilagen', items: [{ dishId: null, it: 'Patate', en: 'Potatoes', de: 'Kartoffeln' }] }] })).map(p => p.text)
    expect(texts).toEqual(expect.arrayContaining(['Primi / First Meal / Vorspeisen', m.sections[0].items[0].it, 'Contorni / Sides / Beilagen', 'Kartoffeln']))
  })
})

describe('Template check', () => {
  it('accepts the built-in templates', () => {
    for (const [f, t] of [['normale.docx', normale], ['capodanno.docx', capodanno], ['universale.docx', normale]] as const)
      expect(checkTemplate(tpl(f), [t])).toMatchObject({ ok: true, warnings: [] })
  })
  it('warns when a section has no place in the template', () => {
    expect(checkTemplate(tpl('normale.docx'), [capodanno]).warnings.join()).toContain('Antipasto')
  })
  it('reports unknown fields and broken tags in plain words', () => {
    expect(checkTemplate(edited('normale.docx', '{title}', '{titel}'), [normale]).warnings.join()).toContain('{titel}')
    const broken = checkTemplate(edited('normale.docx', '{/primi}', ''), [normale])
    expect(broken.ok).toBe(false); expect(broken.errors.join()).toContain('C’è {#primi}, ma manca {/primi}.')
    const brace = checkTemplate(edited('normale.docx', '{title}', '{title'), [normale])
    expect(brace.ok).toBe(false); expect(brace.errors.join()).toContain('manca una parentesi }.')
  })
  it('rejects files that are not .docx', () => {
    const doc = checkTemplate(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(1000).fill(0)]))   // how old .doc files begin
    expect(doc.ok).toBe(false); expect(doc.errors[0]).toContain('.docx')
  })
})
