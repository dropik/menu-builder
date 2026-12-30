// End-to-end checks against the built Windows app, driven through WebView2's debugging port.
// Each scenario gets its own data folder, so they run side by side.
// With MENU_BUILDER_OLD=1 it checks the pages of the Mac version, in a web view that lacks what macOS 10.13 lacks (npm run test:old).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer as createWebServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import PizZip from 'pizzip'
import { chromium } from 'playwright-core'
import { pretendOld } from './old-web-view.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), shots = join(root, 'tests', 'output')
mkdirSync(shots, { recursive: true })
assert(existsSync(join(root, 'resources/seed/history.json')), 'These checks need the past menus (resources/seed/history.json) in the app')
const old = process.env.MENU_BUILDER_OLD === '1', exe = process.env.MENU_BUILDER_EXE ?? join(root, `src-tauri/target/${old ? 'old/' : ''}release/Menu Builder.exe`)
const freePort = () => new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
const newDir = () => mkdtempSync(join(tmpdir(), 'menu-e2e-'))
const until = async (what, test, ms = 8000) => { for (const end = Date.now() + ms; ;) { const r = await test(); if (r) return r; if (Date.now() > end) throw new Error(`Timed out: ${what}`); await new Promise(r => setTimeout(r, 50)) } }

// Stands in for DeepL: a free address and one for paying customers, as in reality. Knows one key, which only the free one accepts although it does not look like a free key
const deepl = { asked: [], broken: 0, wait: 0 }
const deeplServer = createWebServer((q, r) => {
  let body = ''; q.on('data', d => body += d).on('end', () => setTimeout(() => {
    const answer = (status, x = {}) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(x)) }
    if (q.headers.authorization !== 'DeepL-Auth-Key good-key' || !q.url.startsWith('/free/')) return answer(403)
    if (deepl.broken) return answer(deepl.broken)
    if (q.url === '/free/v2/usage') return answer(200, { character_count: 12345, character_limit: 1000000 })
    const { text, target_lang, source_lang, context } = JSON.parse(body); deepl.asked.push({ text, target_lang, source_lang, context })
    answer(200, { translations: text.map(t => ({ detected_source_language: 'IT', text: `${t} (${target_lang})` })) })
  }, deepl.wait))
})
await new Promise(done => deeplServer.listen(0, '127.0.0.1', done))
const DEEPL = ['free', 'paid'].map(x => `http://127.0.0.1:${deeplServer.address().port}/${x}`).join(' ')

async function start(dir = newDir()) {
  const port = await freePort()
  const app = spawn(exe, [], { env: { ...process.env, MENU_BUILDER_DATA: dir, MENU_BUILDER_DEEPL: DEEPL, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` }, stdio: 'ignore' })
  const t = { app, dir, errors: [], opened: [], printed: [], next: '', newer: null, installed: 0 }
  try {
    const browser = await until('the app to start', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null), 30000)
    const w = t.w = await until('the window', () => browser.contexts()[0].pages().find(p => p.url().includes('tauri.localhost')))
    w.setDefaultTimeout(8000)
    if (old) { await w.addInitScript(pretendOld); await w.reload(); assert(await w.evaluate(() => window.pretended && !('scrollMargin' in document.documentElement.style))) }
    w.on('pageerror', e => t.errors.push(e.message)); w.on('console', m => m.type() === 'error' && t.errors.push(m.text()))
    // No real printers, dialogs or Word windows during tests: these calls are answered here and never reach the app
    const answers = {
      check_update: () => t.newer,
      install_update: () => { t.installed++ },
      open_file: a => { t.opened.push(a.path) },
      choose_file: a => t.next || join(dir, a.name),
      'plugin:dialog|save': a => t.next || join(dir, a.options.defaultPath.split(/[\\/]/).pop()),
      'plugin:dialog|open': () => t.next,
      print_page: async a => {
        t.printed.push({ ...a, title: a.page.title ?? await w.title(), text: a.page.xhtml ? new RegExp('<body.*', 's').exec(a.page.xhtml)[0].replace(/<[^>]*>/g, '') : await w.textContent('.print-page') })
        if (a.printer === null) await w.evaluate(() => { setTimeout(() => dispatchEvent(new Event('afterprint')), 100) })
      }
    }
    await w.exposeFunction('testAnswer', async (command, args) => (await answers[command](args)) ?? null)
    await w.evaluate(commands => {
      const real = window.fetch
      window.fetch = async (url, init) => {
        const u = new URL(url, location.href), command = decodeURIComponent(u.pathname.slice(1))
        if (u.host !== 'ipc.localhost' || !commands.includes(command)) return real(url, init)
        return new Response(JSON.stringify(await window.testAnswer(command, JSON.parse(init.body))), { headers: { 'content-type': 'application/json', 'tauri-response': 'ok' } })
      }
    }, Object.keys(answers))
    // Prove it with a harmless call before anything could reach a real printer; the app itself would refuse this path
    await w.evaluate(() => window.__TAURI_INTERNALS__.invoke('open_file', { path: 'probe' }))
    assert.deepEqual(t.opened.splice(0), ['probe'], 'the stand-ins must be in place')
    await w.waitForSelector('.sheet section.docx')
    return Object.assign(t, {
      tab: x => w.click(`nav >> text=${x}`),
      date: async (box, d) => {
        if (!old) return w.fill(`${box} input[type=date]`, d)
        await w.click(`${box} .date-button`)
        const at = await w.getAttribute('.calendar [aria-pressed=true]', 'data-date'), n = (+d.slice(0, 4) - +at.slice(0, 4)) * 12 + +d.slice(5, 7) - +at.slice(5, 7)
        for (let i = 0; i < Math.trunc(Math.abs(n) / 12); i++) await w.click(`[aria-label="Anno ${n > 0 ? 'successivo' : 'precedente'}"]`)
        for (let i = 0; i < Math.abs(n) % 12; i++) await w.click(`[aria-label="Mese ${n > 0 ? 'successivo' : 'precedente'}"]`)
        await w.screenshot({ path: join(shots, { dialog: 'calendar-dialog.png', '.picker-filter': 'calendar-filter.png' }[box] ?? 'calendar.png') })
        assert(await w.evaluate(() => { const c = document.querySelector('.calendar'), a = c.getBoundingClientRect(), b = (c.closest('.dialog') ?? c.closest('.compose-pane')).getBoundingClientRect(); return a.left >= b.left && a.right <= b.right }), 'the calendar is cut off')
        await w.click(`[data-date="${d}"]`)
      },
      day: async d => { await t.date('.day-name', d) },
      pick: async (slot, query) => { await w.click(`.slot-main >> nth=${slot}`); await w.fill('.picker input', query); await w.press('.picker input', 'Enter') },
      slots: () => w.$$eval('.slot .t-it, .slot.blank .slot-main > span', e => e.map(x => x.textContent)),
      sheet: async text => { await w.waitForFunction(t => document.querySelector('.sheet')?.textContent.includes(t), text) },
      status: async text => { await w.waitForFunction(t => document.querySelector('.status')?.textContent.startsWith(t), text) },
      toast: async text => { await w.waitForSelector(`.toast:has-text(${JSON.stringify(text)})`) },
      call: (command, args) => w.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a).catch(e => { throw new Error(e) }), [command, args])
    })
  } catch (e) { app.kill(); throw e }
}

const scenarios = {
  async 'compose, save, print a normal day'(t) {
    const { w } = t
    await t.day('2030-05-06'); await t.sheet('LUNEDI’ 06 MAGGIO 2030')
    await t.pick(0, 'pilzsuppe'); await t.pick(1, 'spatzle'); await t.pick(2, 'uova speck'); await t.pick(3, 'beef stew roast')
    assert.deepEqual(await t.slots(), ['Zuppa di funghi', 'Spätzle alla Tirolese', 'Uova, speck e patate', 'Gulasch con patate arrosto e crauti'])
    for (const s of ['Mushroom soup', 'Pilzsuppe', 'Eier, Speck und Kartoffeln']) await t.sheet(s)
    await t.status('Modifiche non salvate'); await w.screenshot({ path: join(shots, 'composed.png') })
    await w.click('text=Stampa…'); await w.waitForSelector('dialog[open]')
    await t.status('Salvato')   // printing always stores the menu first
    await w.fill('dialog input[type=number]', '14'); await w.click('dialog >> text=Finestra di stampa del sistema'); await w.waitForSelector('dialog', { state: 'detached' })
    const [job] = t.printed
    const printers = await t.call('printers')
    if (printers.length) {
      await w.click('text=Stampa…'); await w.selectOption('dialog select', printers[0].name); await w.click('dialog button.primary'); await t.toast('Inviato alla stampante')
      assert.equal(t.printed[1].printer, printers[0].name); assert.equal(t.printed[1].copies, 14); await until('the printer to be remembered', async () => await t.call('setting', { key: 'printer' }) === printers[0].name)
    }
    assert.equal(job.copies, 14); assert.equal(job.printer, null); assert.equal(job.title, 'MENU 30.05.06')
    assert(Math.abs(job.page.width - 210000) < 100 && Math.abs(job.page.height - 297000) < 100, JSON.stringify(job.page))
    for (const x of ['LUNEDI’ 06 MAGGIO 2030', 'Zuppa di funghi', 'Eier, Speck und Kartoffeln']) assert(job.text.includes(x), x)
    assert.equal(await w.locator('.print-page').count(), 0); assert.equal(await w.title(), 'Menu Builder')
    await w.keyboard.press('Control+s'); assert.equal((await t.call('history')).length, 1823)
    await t.tab('Storico'); await w.waitForSelector('h2:has-text("maggio 2030")')
  },
  async 'New Year menu is preselected on 31 December'(t) {
    await t.day('2030-12-31'); await t.sheet('CENA DI CAPODANNO')
    assert.equal((await t.slots()).length, 3)
    await t.pick(0, 'antipasto'); await t.pick(1, 'bis'); await t.pick(2, 'stinchetto rustiche'); await t.sheet('Schweinekeule mit rustikalen Kartoffeln und Gemüse')
    await t.w.screenshot({ path: join(shots, 'new-year.png') })
    await t.w.keyboard.press('Control+s'); await t.toast('Menu salvato')
    await t.day('2031-01-01'); await t.sheet('MERCOLEDI’ 01 GENNAIO 2031'); assert.equal((await t.slots()).length, 4)
  },
  async 'dishes: add from the picker, edit, history stays as printed'(t) {
    const { w } = t
    await t.day('2030-05-06'); await t.sheet('MAGGIO 2030')
    await w.click('.slot-main >> nth=0'); await w.fill('.picker input', 'Minestra nuova'); await w.press('.picker input', 'Enter')
    assert.equal(await w.inputValue('dialog input >> nth=0'), 'Minestra nuova'); assert(await w.isDisabled('dialog button.primary'))
    await w.fill('dialog input >> nth=1', 'New soup'); await w.fill('dialog input >> nth=2', 'Neue Suppe'); await w.click('dialog button.primary'); await t.sheet('Neue Suppe')
    await w.keyboard.press('Control+s'); await t.toast('Menu salvato')
    const served = async () => (await t.call('history')).filter(m => m.date < '2027' && m.sections.some(s => s.items.some(i => i.it === 'Zuppa di funghi'))), before = await served(); assert(before.length)
    await t.pick(1, 'zuppa di funghi')
    await w.click('[aria-label="Modifica Zuppa di funghi"]'); await w.fill('dialog input >> nth=1', 'Creamy mushroom soup'); await w.click('dialog button.primary'); await t.sheet('Creamy mushroom soup')
    assert.deepEqual(await served(), before)
    await t.tab('Piatti'); await w.fill('input[type=search]', 'minestra nuova'); await w.waitForSelector('td:has-text("Minestra nuova")')
  },
  async 'dishes are translated by DeepL'(t) {
    const { w, dir } = t, translate = 'dialog >> text=Traduci con DeepL', field = n => w.inputValue(`dialog input >> nth=${n}`), shot = n => w.screenshot({ path: join(shots, n) })
    const add = async name => { await t.tab('Piatti'); await w.click('text=Nuovo piatto'); assert(await w.isDisabled(translate)); await w.fill('dialog input >> nth=0', name) }
    // Without a key: says where it goes, and what was typed stays
    await add('Canederli in brodo'); await w.click(translate); await t.toast('serve una chiave DeepL'); assert.equal(await field(0), 'Canederli in brodo'); await shot('traduci.png'); await w.click('dialog >> text=Annulla')
    await t.tab('Impostazioni'); await w.waitForSelector('text=Nessuna chiave'); await w.click('text=Inserisci chiave…')
    await w.fill('dialog input', 'wrong-key'); await w.click('dialog >> text="Salva"'); await t.toast('non accetta questa chiave'); assert.equal(await t.call('has_deepl_key'), false)
    await w.fill('dialog input', ' good-key '); await shot('chiave.png'); await w.press('dialog input', 'Enter'); await w.waitForSelector('text=Chiave salvata · 12.345 caratteri usati su 1.000.000'); await w.locator('.item:has-text("DeepL")').first().scrollIntoViewIfNeeded(); await shot('traduzione.png')
    await add('Canederli in brodo'); await w.selectOption('dialog select', { label: 'Primi' }); deepl.wait = 400; await w.click(translate); await w.waitForSelector('dialog >> text=Traduzione in corso…'); assert(await w.isDisabled('dialog button.primary'))
    await w.waitForFunction(() => document.querySelectorAll('dialog input')[2].value); deepl.wait = 0
    assert.deepEqual([await field(1), await field(2)], ['Canederli in brodo (EN-GB)', 'Canederli in brodo (DE)']); await shot('tradotto.png')
    assert.deepEqual(deepl.asked.map(a => [a.text, a.target_lang, a.source_lang]), [[['Canederli in brodo'], 'EN-GB', 'IT'], [['Canederli in brodo'], 'DE', 'IT']]); assert(deepl.asked[0].context.includes('Primi'))
    // What somebody corrected stays; what is still DeepL's follows the Italian
    await w.fill('dialog input >> nth=2', 'Knödelsuppe'); await w.fill('dialog input >> nth=0', 'Canederli'); await w.click(translate); await w.waitForFunction(() => document.querySelectorAll('dialog input')[1].value === 'Canederli (EN-GB)'); assert.equal(await field(2), 'Knödelsuppe'); assert.equal(deepl.asked.length, 3)
    await w.press('dialog input >> nth=1', 'Enter'); await t.toast('Piatto salvato')
    const saved = (await t.call('bootstrap')).dishes.find(d => d.it === 'Canederli'); assert.deepEqual([saved.en, saved.de], ['Canederli (EN-GB)', 'Knödelsuppe'])
    // Nothing to do when both are there by hand; no more characters
    await w.fill('input[type=search]', 'canederli'); await w.click('tr:has(td:text-is("Canederli")) >> text=Modifica'); assert(await w.isDisabled(translate)); await w.fill('dialog input >> nth=1', '')
    deepl.broken = 456; await w.click(translate); await t.toast('sono finiti'); assert.equal(await field(1), ''); deepl.broken = 0; await w.click('dialog >> text=Annulla')
    // The key stays out of backups and can be taken away
    t.next = join(dir, 'y.menubackup'); await t.tab('Impostazioni'); await w.click('text=Verifica'); await w.waitForSelector('text=12.345 caratteri usati'); await w.click('text=Salva backup…'); await t.toast('Backup salvato'); assert(!readFileSync(t.next).includes('good-key'))
    await w.click('.item:has(b:text-is("DeepL")) >> text=Togli'); await w.waitForSelector('text=Nessuna chiave'); assert.equal(await t.call('has_deepl_key'), false)
  },
  async 'unsaved changes are protected; copies and labels'(t) {
    const { w } = t
    await t.day('2030-05-06'); await w.click('text=Parti dal menu precedente'); await t.sheet('Pilzsuppe')
    await w.click('[aria-label="Giorno successivo"]'); await w.waitForSelector('dialog:has-text("Salvare prima questo menu?")'); await w.click('dialog >> text=Annulla')
    await t.sheet('06 MAGGIO 2030'); await w.click('[aria-label="Giorno successivo"]'); await w.click('dialog >> text="Salva"'); await t.sheet('07 MAGGIO 2030')
    await w.click('[aria-label="Giorno precedente"]'); await t.status('Salvato')
    await w.click('text=Aggiungi un altro menu per questo giorno'); await w.click('text=Parti dal menu precedente'); await t.status('Modifiche non salvate')
    await w.click('.bar >> text="Salva"'); await t.toast('c’è già un menu')
    await w.fill('[placeholder="es. Veg"]', 'Veg'); await w.click('.bar >> text="Salva"'); await t.toast('Menu salvato'); assert.equal(await w.locator('.chip').count(), 2)
    await w.click('text="Elimina"'); await w.click('dialog >> text=Elimina menu'); await w.waitForFunction(() => !document.querySelector('.chip')); assert.equal((await t.call('menus_on', { date: '2030-05-06' })).length, 1)
    await t.tab('Storico'); await w.hover('.hist-row >> nth=3'); await w.click('.hist-copy >> nth=3'); await t.date('dialog', '2030-06-01'); await w.click('dialog >> text=Crea menu'); await t.sheet('01 GIUGNO 2030'); await t.status('Modifiche non salvate')
  },
  async 'new structure: course, menu type, universal template'(t) {
    const { w } = t
    await t.tab('Impostazioni'); await w.click('text=Nuova portata'); await w.fill('dialog input', 'Contorni'); await w.click('dialog >> text="Salva"'); await w.waitForSelector('.item b:has-text("Contorni")')
    await w.click('text=Nuovo tipo di menu'); await w.fill('dialog input >> nth=0', 'Pranzo'); await w.fill('dialog input >> nth=1', 'PRANZO'); await w.click('text=Aggiungi sezione')
    await w.fill('[aria-label="Nome della sezione"] >> nth=2', 'Contorni caldi'); assert.equal(await w.inputValue('[aria-label="Campo nel modello"] >> nth=2'), 'contorni_caldi')
    await w.selectOption('[aria-label="Portata"] >> nth=2', { label: 'Contorni' }); await w.fill('[aria-label="Intestazione"] >> nth=2', 'Contorni / Sides / Beilagen'); await w.click('text=Salva tipo di menu'); await t.toast('Tipo di menu salvato')
    await t.call('save_dish', { dish: { id: null, courseId: (await t.call('bootstrap')).courses.find(c => c.name === 'Contorni').id, it: 'Patate fritte', en: 'French fries', de: 'Pommes frites' } })
    await t.tab('Piatti'); await t.tab('Menu'); await t.day('2026-12-21'); await t.sheet('21 DICEMBRE 2026')   // the open menu was not touched, so nothing asks to save
    await t.day('2030-05-06'); await t.sheet('MAGGIO 2030'); await w.selectOption('.row select', { label: 'Pranzo' }); await t.sheet('PRANZO')
    assert.equal((await t.slots()).length, 5)
  },
  async 'template edited in Word is taken over; broken ones are refused'(t) {
    const { w } = t
    await t.tab('Impostazioni'); await w.click('button:has-text("Modifica in Word") >> nth=0')
    const file = await until('Word to open', () => t.opened[0])
    const edit = (a, b) => { const z = new PizZip(readFileSync(file)), x = z.file('word/document.xml').asText(); assert(x.includes(a)); z.file('word/document.xml', x.replace(a, b)); writeFileSync(file, z.generate({ type: 'nodebuffer' })) }
    await w.waitForTimeout(1000); edit('>MENU<', '>MENU DELLA CASA<'); await t.toast('aggiornato da Word'); await t.tab('Menu'); await t.sheet('MENU DELLA CASA')
    await w.waitForTimeout(1000); edit('{/primi}', ''); await t.toast('non è stato aggiornato'); await t.sheet('MENU DELLA CASA')
    t.next = join(root, 'resources/seed/capodanno.docx'); await t.tab('Impostazioni'); await w.click('text=Sostituisci… >> nth=0'); await t.toast('Modello sostituito'); await w.waitForSelector('.warn')
  },
  async 'word, pdf, backup and restore'(t) {
    const { w, dir } = t
    for (const [f, done] of [['Salva come file Word…', '.docx'], ['Salva come PDF…', '.pdf']]) { await w.click('text=Word e PDF'); await w.click(`text=${f}`); await t.toast(done) }
    await w.click('text=Word e PDF'); await w.click('text=Apri in Word'); const file = await until('Word to open', () => t.opened[0]); assert(existsSync(file)); assert.equal(dirname(file), join(dir, 'open-in-word'))
    await assert.rejects(t.call('write_template_copy', { id: 99, name: 'x' }), /non esiste più/)
    const made = readdirSync(dir).filter(f => /\.(docx|pdf)$/.test(f)); assert.equal(made.length, 2)
    assert.equal(readFileSync(join(dir, made.find(f => f.endsWith('pdf')))).subarray(0, 5).toString(), '%PDF-')
    const b = join(dir, 'x.menubackup'); t.next = b; await t.tab('Impostazioni'); await w.click('text=Salva backup…'); await t.toast('Backup salvato')
    const m = (await t.call('menus_on', { date: '2026-12-26' }))[0]; await t.call('delete_menu', { id: m.id }); assert.equal((await t.call('history')).length, 1821)
    await w.click('text=Ripristina…'); await w.click('dialog >> text=Scegli backup…'); await t.toast('Backup ripristinato'); assert.equal((await t.call('history')).length, 1822)
  },
  async 'closing the window asks about unsaved changes'(t) {
    const { w, app } = t, close = () => spawnSync('taskkill', ['/PID', String(app.pid)])   // like clicking the X
    await t.day('2030-05-06'); await w.click('text=Parti dal menu precedente'); await t.status('Modifiche non salvate')
    close(); await w.click('dialog:has-text("Salvare prima questo menu?") >> text=Annulla'); await w.waitForTimeout(500); assert.equal(app.exitCode, null)
    close(); await w.click('dialog >> text="Salva"'); await until('the app to quit', () => app.exitCode !== null); assert.equal(app.exitCode, 0)
    const again = await start(t.dir)
    try { assert.equal((await again.call('menus_on', { date: '2030-05-06' })).length, 1); again.app.pid && spawnSync('taskkill', ['/PID', String(again.app.pid)]); await until('the app to quit', () => again.app.exitCode !== null) } finally { again.app.kill() }
  },
  async 'recently served dishes can be left out of the search'(t) {
    const { w } = t, day = '2026-12-27', since = n => new Date(Date.parse(day) - n * 864e5).toISOString().slice(0, 10)
    const history = await t.call('history'), { dishes, courses } = await t.call('bootstrap'), course = courses.find(c => c.name === 'Primi').id
    const active = dishes.filter(d => d.courseId === course && !d.archived)
    const servedIn = n => { const ids = new Set(history.filter(m => m.date < day && m.date >= since(n)).flatMap(m => m.sections.flatMap(s => s.items.map(i => i.dishId)))); return active.filter(d => ids.has(d.id)).map(d => d.it).sort() }
    const shown = () => w.$$eval('.option:not(.new):not(.more-hidden) b', e => e.map(x => x.textContent).sort()), without = gone => active.map(d => d.it).filter(x => !gone.includes(x)).sort()
    const open = async () => { await w.click('.slot-main >> nth=0'); await w.waitForSelector('.picker') }
    await t.day(day); await t.sheet('27 DICEMBRE 2026'); await open()
    assert.deepEqual(await shown(), without([]))
    // Last served first, never served last, names settle ties; A to Z on request
    const last = d => history.filter(m => m.date < day && m.sections.some(s => s.items.some(i => i.dishId === d.id))).map(m => m.date).sort().at(-1) ?? ''
    const names = () => w.$$eval('.option:not(.new):not(.more-hidden) b', e => e.map(x => x.textContent)), byName = active.map(d => d.it).sort((a, b) => a.localeCompare(b, 'it'))
    const when = Object.fromEntries(active.map(d => [d.it, last(d)])), order = await names(), dates = order.map(n => when[n])
    assert.deepEqual(dates, [...dates].sort().reverse()); assert(dates[0] > dates.at(-1))
    await w.selectOption('.picker select', 'az'); assert.deepEqual(await names(), byName)
    await w.selectOption('.picker select', 'recent'); assert.deepEqual(await names(), order)
    const from = () => old ? w.textContent('.picker-filter .date-button') : w.inputValue('.picker-filter input[type=date]')
    const shownAs = d => old ? new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d)) : d
    assert.equal(await from(), shownAs(since(7)))
    const week = servedIn(7), three = servedIn(3); assert(week.length > three.length && three.length > 0 && week.length < active.length, `${week.length} ${three.length}`)
    await w.check('.picker-filter input[type=checkbox]'); assert.deepEqual(await shown(), without(week)); await w.waitForSelector(`.more-hidden:has-text("${week.length} piatti nascosti")`)
    await w.screenshot({ path: join(shots, 'filter.png') })
    await t.date('.picker-filter', since(3)); assert.equal(await from(), shownAs(since(3))); assert.deepEqual(await shown(), without(three))
    await w.keyboard.press('Escape'); await w.click('.picker input[type=text], .picker input:not([type])').catch(() => {}); await w.keyboard.press('Escape')
    await t.tab('Piatti'); await t.tab('Menu'); await open()   // remembered
    assert(await w.isChecked('.picker-filter input[type=checkbox]')); assert.equal(await from(), shownAs(since(3))); assert.deepEqual(await shown(), without(three))
    // The date stays when the menu's day changes
    await w.keyboard.press('Escape'); await t.day('2026-12-26'); await t.sheet('26 DICEMBRE 2026'); await open(); assert.equal(await from(), shownAs(since(3)))
    await w.click('.picker [role=combobox]'); await w.keyboard.press('Escape'); await t.day(day); await t.sheet('27 DICEMBRE 2026')
    // The number of days that earlier versions remembered becomes the day it meant
    await w.evaluate(() => { delete localStorage.pickerHideFrom; localStorage.pickerDays = '3' }); await open()
    assert.equal(await from(), shownAs(since(3))); assert.deepEqual(await shown(), without(three)); assert.equal(await w.evaluate(() => localStorage.pickerHideFrom), since(3))
    // The search leaves it out too, says so, and Enter brings it back instead of adding it a second time
    await w.fill('.picker [role=combobox]', three[0]); assert(!(await shown()).includes(three[0])); await w.waitForSelector('.more-hidden')
    while (!(await w.getAttribute('.more-hidden', 'aria-selected') === 'true')) await w.press('.picker [role=combobox]', 'ArrowDown')
    await w.press('.picker [role=combobox]', 'Enter'); assert((await shown()).includes(three[0]))
    await w.click(`.option:has(b:text-is(${JSON.stringify(three[0])}))`); assert.equal((await t.slots())[0], three[0])
  },
  async 'Italian throughout'(t) {
    const { w } = t; assert.match(await w.evaluate(() => navigator.language), /^it/)
    const english = /\b(the|and|this|save|delete|edit|add|dish|dishes|template|course|type|print|search|history|setup|restore|none|today|label|copies|close|open)\b/i
    const own = async what => { const x = await w.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('.slot:not(.blank) .slot-main,.sheet,.print-page,.option small,td,.hist-row,script,style,code,dt').forEach(e => e.remove()); return c.innerText + [...document.querySelectorAll('[title],[aria-label],[placeholder]')].map(e => [e.title, e.getAttribute('aria-label'), e.placeholder].join(' ')).join('\n') }); assert.equal(x.match(new RegExp('.{0,40}' + english.source + '.{0,40}', 'i'))?.[0], undefined, what) }
    await own('menu'); await w.click('.slot-main >> nth=0'); await own('picker'); await w.keyboard.press('Escape')
    for (const tab of ['Storico', 'Piatti', 'Impostazioni']) { await t.tab(tab); await w.waitForSelector(tab === 'Storico' ? '.hist-row:visible' : tab === 'Piatti' ? 'td:visible' : '.item:visible'); await own(tab); await w.screenshot({ path: join(shots, tab.toLowerCase() + '.png') }) }
    await w.click('text=Nuovo tipo di menu'); await own('menu type'); await w.screenshot({ path: join(shots, 'tipo.png') })
  },
  async 'command line: export a day as PDF'() {
    const dir = newDir(), run = date => spawnAsync(['--pdf', date, join(dir, date + '.pdf')], dir)
    assert.equal(await run('2026-12-26'), 0); const pdf = readFileSync(join(dir, '2026-12-26.pdf')).toString('latin1')
    assert(pdf.startsWith('%PDF-')); assert.equal((pdf.match(/\/Type\s*\/Page\b/g) ?? []).length, 1)
    assert.equal(await run('2030-01-01'), 1); assert(!existsSync(join(dir, '2030-01-01.pdf')))
  },
  // The installation itself is tried on a Mac: tests/mac-update.sh
  ...old && { async 'a new version is offered, and an unsaved menu is not lost'(t) {
    const { w } = t, look = async () => { await t.tab('Impostazioni'); await w.click('text=Cerca aggiornamenti') }
    await look(); await t.toast('Hai già la versione più recente'); assert.equal(await w.locator('.newer').count(), 0)
    t.newer = '9.9.9'; await look(); await w.waitForSelector('dialog:has-text("Aggiornare alla versione 9.9.9?")'); await w.click('dialog >> text=Annulla'); assert.equal(t.installed, 0)
    await w.screenshot({ path: join(shots, 'versione.png') })
    await t.tab('Menu'); await t.day('2030-05-06'); await t.pick(0, 'pilzsuppe'); await t.status('Modifiche non salvate')
    await w.click('nav >> text=Aggiorna alla versione 9.9.9'); await w.waitForSelector('dialog >> text=Aggiorna e riavvia'); await w.screenshot({ path: join(shots, 'aggiorna.png') })
    if (process.env.WHERE) console.log(await w.evaluate(() => { const c = e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }, a = c(document.querySelector('.newer')), b = c([...document.querySelectorAll('dialog button')].pop()); return { window: [innerWidth, innerHeight], newer: [innerWidth - a[0], a[1]], button: [b[0] - innerWidth / 2, b[1] - innerHeight / 2] } }))
    await w.click('dialog >> text=Aggiorna e riavvia'); await w.click('dialog >> text="Salva"')
    await until('the installation', () => t.installed === 1); assert.equal((await t.call('menus_on', { date: '2030-05-06' })).length, 1)
  } }
}

const spawnAsync = (args, dir) => new Promise((done, fail) => { const p = spawn(exe, args, { env: { ...process.env, MENU_BUILDER_DATA: dir }, stdio: 'ignore', timeout: 40000 }); p.on('error', fail); p.on('exit', done) })
const only = process.argv[2], names = Object.keys(scenarios).filter(n => !only || n.includes(only))
let failed = 0
async function run(name) {
  const t0 = Date.now(); let t
  try {
    if (!name.startsWith('command line')) t = await start(); if (name.startsWith('word,')) { await t.day('2026-12-26'); await t.status('Salvato') }
    await scenarios[name](t); assert.deepEqual(t?.errors ?? [], [], 'errors in the window'); console.log(`ok    ${name} (${Date.now() - t0} ms)`)
  } catch (e) { failed++; console.log(`FAIL  ${name}\n${e.stack ?? e}`); await t?.w.screenshot({ path: join(shots, `failed-${names.indexOf(name)}.png`) }).catch(() => {}) }
  finally { t?.app.kill() }
}
const queue = [...names]
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await run(queue.shift()) }))
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0)
