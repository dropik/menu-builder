import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open, save } from '@tauri-apps/plugin-dialog'
import { fileName, todayIso } from '../../shared/dates'
import type { Bootstrap, DeeplUsage, Dish, Menu, MenuSummary, MenuType, PrinterInfo, TemplateCheck } from '../../shared/types'
import { checkTemplate, renderMenu } from './docgen'
import { MAC, onPage } from './print'

// ---- calls into the Rust side (src-tauri/src/main.rs) ------------------------
async function call<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(command, args) } catch (e: any) { throw new Error(typeof e === 'string' ? e : e?.message ?? String(e)) }
}
const bytes = async (command: string, args: Record<string, unknown>) => new Uint8Array(await call<ArrayBuffer>(command, args))
const plain = (data: Uint8Array) => Array.from(data)

// ---- system dialogs ----------------------------------------------------------
const WORD = { name: 'Documento Word', extensions: ['docx'] }, PDF = { name: 'PDF', extensions: ['pdf'] }, BACKUP = { name: 'Backup di Menu Builder', extensions: ['menubackup'] }
async function askSave(name: string, filter: typeof WORD): Promise<string | null> {
  const folder = await call<string | null>('setting', { key: 'lastFolder' })
  const path = MAC ? await call<string | null>('choose_file', { folder, name, extension: filter.extensions[0] }) : await save({ defaultPath: folder ? folder + (folder.includes('\\') ? '\\' : '/') + name : name, filters: [filter] })
  if (path) await call('set_setting', { key: 'lastFolder', value: path.replace(/[\\/][^\\/]*$/, '') })
  return path
}
const askOpen = (filter: typeof WORD) => open({ filters: [filter], multiple: false, directory: false })

// ---- menus as Word documents -------------------------------------------------
const templateData = (id: number) => bytes('template_data', { id })
async function docxOf(menu: Menu) {
  const type = await call<MenuType>('menu_type', { id: menu.typeId })
  return { type, data: renderMenu(await templateData(type.templateId), type, menu), name: fileName(type.filePattern, menu.date, menu.label) }
}
async function template(id: number) {
  const { templates, types } = await call<Bootstrap>('bootstrap'), t = templates.find(t => t.id === id)
  if (!t) throw new Error('Questo modello non esiste più.')
  return { name: t.name, file: fileName(t.name, '2000-01-01'), types: types.filter(x => x.templateId === id && !x.archived) }
}
async function writePdf(menu: Menu, path: string) {
  const { data, name } = await docxOf(menu)
  await onPage(data, name, page => call('print_pdf', { page, path }))
}

export const api = {
  async bootstrap() {
    const b = await call<Bootstrap>('bootstrap')
    b.dishes.sort((a, b) => a.it.localeCompare(b.it, 'it'))
    return b
  },
  history: () => call<MenuSummary[]>('history'),
  menusOn: (date: string) => call<MenuSummary[]>('menus_on', { date }),
  previousMenu: (date: string, typeId: number) => call<MenuSummary | null>('previous_menu', { date, typeId }),
  lastServed: (date: string) => call<Record<number, string>>('last_served', { date }),
  saveMenu: (menu: Menu) => call<MenuSummary>('save_menu', { menu }),
  deleteMenu: (id: number) => call('delete_menu', { id }),

  renderMenu: async (menu: Menu) => (await docxOf(menu)).data,
  /** Resolves to the chosen path, or null when cancelled. */
  async exportMenu(menu: Menu, format: 'docx' | 'pdf') {
    const { data, name } = await docxOf(menu), path = await askSave(`${name}.${format}`, format === 'docx' ? WORD : PDF)
    if (path) await (format === 'docx' ? call('save_file', { path, data: plain(data) }) : writePdf(menu, path))
    return path
  },
  async openInWord(menu: Menu) {
    const { data, name } = await docxOf(menu)
    await call('open_file', { path: await call<string>('write_menu_copy', { name, data: plain(data) }) })
  },
  async printers() {
    const [printers, last] = await Promise.all([call<PrinterInfo[]>('printers'), call<string | null>('setting', { key: 'printer' })])
    return { printers, last }
  },
  /** Without a printer, the system's print dialog opens. */
  async printMenu(menu: Menu, { printer, copies }: { printer: string | null; copies: number }) {
    const { data, name } = await docxOf(menu)
    await onPage(data, name, page => call('print_page', { page, printer, copies }), printer === null)
    if (printer) await call('set_setting', { key: 'printer', value: printer })
  },

  saveDish: (dish: { id: number | null; courseId: number; it: string; en: string; de: string }) => call<Dish>('save_dish', { dish }),
  archiveDish: (id: number, archived: boolean) => call('archive_dish', { id, archived }),
  deleteDish: (id: number) => call('delete_dish', { id }),
  /** The name of a dish by DeepL, from Italian into each of the languages. */
  translate: (text: string, course: string, to: ('en' | 'de')[]) => call<string[]>('translate', { text, course, to }),
  hasDeeplKey: () => call<boolean>('has_deepl_key'),
  /** Fails when DeepL does not accept the key. */
  setDeeplKey: (key: string) => call<DeeplUsage>('set_deepl_key', { key }),
  forgetDeeplKey: () => call('forget_deepl_key'),
  /** On a Mac, this and `translate` may make macOS ask for the password. */
  deeplUsage: () => call<DeeplUsage>('deepl_usage'),
  saveCourse: (c: { id: number | null; name: string }) => call('save_course', c),
  deleteCourse: (id: number) => call('delete_course', { id }),
  saveType: (menuType: Omit<MenuType, 'id'> & { id: number | null }) => call<MenuType>('save_type', { menuType }),
  deleteType: (id: number) => call('delete_type', { id }),

  checkTemplate: async (id: number): Promise<TemplateCheck> => checkTemplate(await templateData(id), (await template(id)).types),
  /** Opens a file dialog; id null adds a template, otherwise replaces that one. */
  async importTemplate(id: number | null) {
    const path = await askOpen(WORD)
    if (!path) return null
    const data = await bytes('read_file', { path }), check = checkTemplate(data, id === null ? [] : (await template(id)).types)
    if (!check.ok) throw new Error(check.errors.join(' '))
    if (id === null) return call<number>('add_template', { name: path.split(/[\\/]/).pop()!.replace(/\.docx$/i, ''), data: plain(data) })
    await call('replace_template', { id, data: plain(data) })
    return id
  },
  async exportTemplate(id: number) {
    const path = await askSave((await template(id)).file + '.docx', WORD)
    if (path) await call('save_file', { path, data: plain(await templateData(id)) })
    return path
  },
  async editTemplate(id: number) { await call('open_file', { path: await call<string>('write_template_copy', { id, name: (await template(id)).file }) }) },
  duplicateTemplate: async (id: number) => call<number>('add_template', { name: (await template(id)).name + ' (copia)', data: plain(await templateData(id)) }),
  renameTemplate: (id: number, name: string) => call('rename_template', { id, name }),
  deleteTemplate: (id: number) => call('delete_template', { id }),
  /** Takes over templates saved in Word; broken ones are reported but not stored. */
  onTemplateSaved(fn: (name: string, check: TemplateCheck) => void) {
    const stop = listen<{ id: number; data: number[] }>('template-changed', async ({ payload: { id, data } }) => {
      const t = await template(id).catch(() => null)
      if (!t) return   // deleted meanwhile
      let check = checkTemplate(new Uint8Array(data), t.types)
      if (check.ok) try { await call('replace_template', { id, data }) } catch (e: any) { check = { ...check, ok: false, errors: [e.message] } }
      fn(t.name, check)
    })
    return () => { stop.then(f => f()) }
  },

  dataFolder: () => call<string>('data_folder'),
  async backup() {
    const path = await askSave(`Menu Builder ${todayIso()}.menubackup`, BACKUP)
    if (path) await call('backup', { path })
    return path
  },
  /** Resolves to the safety copy of the replaced data, or null when cancelled. */
  async restore() {
    const path = await askOpen(BACKUP)
    return path ? call<string>('restore', { path }) : null
  },

  appVersion: getVersion,
  /** Resolves to the version that could be installed, or null. */
  checkUpdate: () => call<string | null>('check_update'),
  /** Installs the newest version and restarts the app. */
  installUpdate: () => call('install_update'),

  /** `--pdf <date> <file>` on the command line: export the menu of that day and quit. */
  async runStartupJob() {
    const job = await call<{ date: string; path: string; sheet: string | null } | null>('startup_job')
    if (!job) return
    let error: string | null = null
    try {
      const menu = (await api.menusOn(job.date))[0]
      if (!menu) throw new Error(`Non c’è nessun menu il ${job.date}.`)
      await writePdf(menu, job.path)
      if (job.sheet) await api.printMenu(menu, { printer: `file:${job.sheet}`, copies: 1 })
    } catch (e: any) { error = e.message }
    await call('finish_job', { error })
  }
}
