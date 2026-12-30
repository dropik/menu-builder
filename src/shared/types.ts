export type Lang = 'it' | 'en' | 'de'
export const LANGS: { key: Lang; name: string }[] = [
  { key: 'it', name: 'Italiano' },
  { key: 'en', name: 'Inglese' },
  { key: 'de', name: 'Tedesco' }
]

export interface Course { id: number; name: string; pos: number; dishCount: number }

export interface Dish {
  id: number; courseId: number
  it: string; en: string; de: string
  archived: boolean
  uses: number; lastUsed: string | null
}

/** One block of a menu: which dishes are offered for it, and how many are printed. */
export interface Section {
  key: string        // tag used in the Word template: {#key} … {/key}
  label: string
  heading: string    // only used by templates that contain {heading}
  courseId: number
  count: number
}

export interface MenuType {
  id: number; name: string
  title: string          // {title} in the template, e.g. CENA
  templateId: number
  filePattern: string    // e.g. MENU {yy}.{mm}.{dd}
  defaultOn: string      // MM-DD on which this type is preselected, or ''
  archived: boolean
  sections: Section[]
}

export interface TemplateInfo { id: number; name: string; updatedAt: string; usedBy: string[] }
export interface TemplateCheck { ok: boolean; errors: string[]; warnings: string[]; tags: string[] }

export interface MenuItem { dishId: number | null; it: string; en: string; de: string }
export interface MenuSection { key: string; label: string; heading: string; items: MenuItem[] }

/** Dish texts are stored with the menu, so later edits to a dish never rewrite the past. */
export interface Menu {
  id: number | null
  date: string           // YYYY-MM-DD
  typeId: number
  label: string          // e.g. "Veg", when a day has more than one menu
  note: string
  sections: MenuSection[]
}
export interface MenuSummary extends Menu { id: number; typeName: string }

export interface Bootstrap { courses: Course[]; dishes: Dish[]; types: MenuType[]; templates: TemplateInfo[]; menuCount: number }
/** Characters translated so far; no limit on some paid plans. */
export interface DeeplUsage { used: number; limit: number | null }
export interface PrinterInfo { name: string; displayName: string }
