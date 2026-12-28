import { getCurrentWindow } from '@tauri-apps/api/window'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { addDays, formatDate, isIsoDate, todayIso } from '../../shared/dates'
import type { Bootstrap, Dish, Menu, MenuItem, MenuSummary, MenuType, PrinterInfo } from '../../shared/types'
import { api } from './api'
import { DateInput, useOutside } from './compat'
import { DishDialog, type DishDraft } from './DishDialog'
import { DishPicker, servedAgo } from './DishPicker'
import { Preview } from './Preview'
import { Dialog, Field, useUi } from './ui'

interface DraftSection { key: string; label: string; heading: string; courseId: number | null; slots: (MenuItem | null)[] }
interface Draft { id: number | null; date: string; typeId: number; label: string; note: string; sections: DraftSection[] }

const toItem = (d: Dish): MenuItem => ({ dishId: d.id, it: d.it, en: d.en, de: d.de })
const same = (a: MenuItem, d: Dish) => a.it === d.it && a.en === d.en && a.de === d.de

/** Lays a menu's dishes over the structure of its type; blocks the type no longer has are kept at the end. */
function build(type: MenuType, date: string, from?: Pick<Menu, 'id' | 'label' | 'note' | 'sections'> | null): Draft {
  const sections: DraftSection[] = type.sections.map(s => {
    const old = from?.sections.find(x => x.key === s.key), slots: (MenuItem | null)[] = [...(old?.items ?? [])]
    while (slots.length < s.count) slots.push(null)
    return { key: s.key, label: s.label, heading: s.heading, courseId: s.courseId, slots }
  })
  for (const s of from?.sections ?? []) if (s.items.length && !type.sections.some(x => x.key === s.key)) sections.push({ key: s.key, label: s.label, heading: s.heading, courseId: null, slots: s.items })
  return { id: from?.id ?? null, date, typeId: type.id, label: from?.label ?? '', note: from?.note ?? '', sections }
}
const toMenu = (d: Draft): Menu => ({ ...d, sections: d.sections.map(({ key, label, heading, slots }) => ({ key, label, heading, items: slots.filter(s => s !== null) })) })
const contentOf = (d: Draft) => JSON.stringify([d.typeId, d.label.trim(), toMenu(d).sections.map(s => [s.key, s.items])])
const hasDishes = (d: Draft) => d.sections.some(s => s.slots.some(Boolean))

export interface ComposerHandle { open: (date: string, id?: number) => Promise<void>; copy: (m: MenuSummary, date: string) => Promise<void>; reload: () => Promise<void>; leave: () => Promise<boolean> }
interface Props { data: Bootstrap; active: boolean; version: number; refresh: () => Promise<void> }

export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ data, active, version, refresh }, ref) {
  const { toast, ask, attempt } = useUi()
  const [draft, setDraft] = useState<Draft | null>(null), [clean, setClean] = useState('')
  const [onDay, setOnDay] = useState<MenuSummary[]>([]), [served, setServed] = useState<Record<number, string>>({})
  const [slot, setSlot] = useState<{ s: number; i: number } | null>(null)
  const [editing, setEditing] = useState<{ dish: DishDraft; into?: { s: number; i: number } } | null>(null)
  const [wide, setWide] = useState(localStorage.previewWide === '1')
  const [printing, setPrinting] = useState(false), [exporting, setExporting] = useState(false), [busy, setBusy] = useState(false)
  const types = data.types.filter(t => !t.archived || t.id === draft?.typeId)
  const type = data.types.find(t => t.id === draft?.typeId)
  const dirty = !!draft && contentOf(draft) !== clean && (hasDishes(draft) || draft.id !== null)
  const state = useRef({ draft, dirty, data }); state.current = { draft, dirty, data }

  const show = useCallback((d: Draft, isClean = true) => { setDraft(d); setClean(isClean ? contentOf(d) : ''); setSlot(null) }, [])
  const loadDay = useCallback(async (date: string) => { const [menus, last] = await Promise.all([api.menusOn(date), api.lastServed(date)]); setOnDay(menus); setServed(last); return menus }, [])

  const persist = async (): Promise<Draft | undefined> => {
    const { draft, dirty } = state.current
    if (!draft) return
    if (draft.id !== null && !dirty) return draft
    return attempt(async () => {
      const saved = await api.saveMenu(toMenu(draft))
      const d = build(state.current.data.types.find(t => t.id === saved.typeId)!, saved.date, saved)
      show(d); await Promise.all([loadDay(saved.date), refresh()])
      return d
    })
  }
  /** Returns false when the user wants to stay on the current menu. */
  const leave = async () => {
    if (!state.current.dirty) return true
    const a = await ask({ title: 'Salvare prima questo menu?', body: `Il menu di ${formatDate(state.current.draft!.date, { weekday: 'long', day: 'numeric', month: 'long' })} ha modifiche non salvate.`, options: [{ value: 'discard', label: 'Non salvare' }, { value: 'save', label: 'Salva', kind: 'primary' }] })
    return a === 'discard' || (a === 'save' && !!(await persist()))
  }
  const typeFor = (date: string) => { const t = state.current.data.types.filter(t => !t.archived); return t.find(t => t.defaultOn && date.endsWith(t.defaultOn)) ?? t.find(t => !t.defaultOn) ?? t[0] }

  const go = async (date: string, id?: number) => {
    const menus = await loadDay(date), m = menus.find(m => m.id === id) ?? menus[0]
    const t = m ? state.current.data.types.find(t => t.id === m.typeId) : typeFor(date)
    if (t) show(build(t, date, m)); else setDraft(null)
  }
  const open = async (date: string, id?: number) => { if (isIsoDate(date) && await leave()) await attempt(() => go(date, id)) }
  useImperativeHandle(ref, () => ({
    open, leave, reload: () => go(state.current.draft?.date ?? todayIso()),
    copy: async (m, date) => {
      if (!await leave()) return
      await attempt(async () => {
        await loadDay(date)
        const t = state.current.data.types.find(t => t.id === m.typeId)!
        show(build(t, date, { id: null, label: '', note: '', sections: current(m.sections) }), false)
      })
    }
  }))
  /** For a new menu, reuse today's wording of each dish rather than the old one. */
  const current = (sections: Menu['sections']) => sections.map(s => ({ ...s, items: s.items.map(i => { const d = state.current.data.dishes.find(d => d.id === i.dishId); return d && d.it && d.en && d.de ? toItem(d) : i }) }))

  useEffect(() => { attempt(() => go(todayIso())) }, [])
  const before = useRef(data.dishes)
  useEffect(() => { // menu types or dishes were edited elsewhere
    const old = new Map(before.current.map(d => [d.id, d])); before.current = data.dishes
    const d = state.current.draft
    if (!d) return
    const t = data.types.find(t => t.id === d.typeId); if (!t) return
    const wasClean = !state.current.dirty
    let next = build(t, d.date, toMenu(d))
    // keep the position of empty slots
    next = { ...next, sections: next.sections.map(s => { const old = d.sections.find(o => o.key === s.key); return old && old.slots.length >= s.slots.length && old.slots.slice(s.slots.length).every(x => !x) ? { ...s, slots: old.slots.slice(0, s.slots.length) } : s }) }
    // today's and future menus follow a dish that was edited just now; everything else keeps the text it was saved with
    const edited = (x: Dish) => { const o = old.get(x.id); return !!o && !same(toItem(o), x) }
    if (d.date >= todayIso()) next = { ...next, sections: next.sections.map(s => ({ ...s, slots: s.slots.map(i => { const x = i && data.dishes.find(x => x.id === i.dishId); return x && edited(x) ? toItem(x) : i }) })) }
    if (JSON.stringify(next) !== JSON.stringify(d)) { setDraft(next); if (wasClean && next.id === null) setClean(contentOf(next)) }
  }, [data])
  const leaving = useRef(leave); leaving.current = leave
  useEffect(() => { // closing the window
    const stop = getCurrentWindow().onCloseRequested(async e => { if (!await leaving.current()) e.preventDefault() })
    return () => { stop.then(f => f()) }
  }, [])

  const setItem = (s: number, i: number, item: MenuItem | null) => setDraft(d => d && { ...d, sections: d.sections.map((x, n) => n === s ? { ...x, slots: x.slots.map((y, m) => m === i ? item : y) } : x) })
  const swap = (s: number, i: number) => setDraft(d => d && { ...d, sections: d.sections.map((x, n) => { if (n !== s) return x; const l = [...x.slots]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; return { ...x, slots: l } }) })
  const save = async () => { if (await persist()) toast('Menu salvato') }
  const withSaved = async (fn: (m: Menu) => Promise<unknown>) => { setBusy(true); try { const d = await persist(); if (d) await attempt(() => fn(toMenu(d))) } finally { setBusy(false) } }
  const startPrint = async () => { if (draft && hasDishes(draft) && await persist()) setPrinting(true) }
  const ready = !!draft && hasDishes(draft)
  const keys = useRef({ save, startPrint }); keys.current = { save, startPrint }
  useEffect(() => {
    if (!active) return
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return
      if (e.key === 's') { e.preventDefault(); if (state.current.draft && hasDishes(state.current.draft)) keys.current.save() }
      if (e.key === 'p') { e.preventDefault(); keys.current.startPrint() }
    }
    addEventListener('keydown', k); return () => removeEventListener('keydown', k)
  }, [active])

  // Clicked buttons do not get the focus on a Mac, so leaving the list cannot be told from the focus alone
  const exports = useRef<HTMLDivElement>(null)
  useOutside(exports, exporting, () => setExporting(false))

  const menu = useMemo(() => draft && toMenu(draft), [draft])
  if (!draft || !menu) return <div className="empty">Per iniziare, aggiungi un tipo di menu in Impostazioni.</div>
  const taken = new Set(draft.sections.flatMap(s => s.slots.map(i => i?.dishId ?? -1)))
  const blanks = draft.sections.reduce((n, s) => n + s.slots.filter(x => !x).length, 0)

  return (
    <div className="composer">
      <div className="compose-pane">
        <div className="day">
          <button className="icon" aria-label="Giorno precedente" onClick={() => open(addDays(draft.date, -1))}>‹</button>
          <label className="day-name"><span>{formatDate(draft.date, { weekday: 'long' })}</span><strong>{formatDate(draft.date, { day: 'numeric', month: 'long', year: 'numeric' })}</strong>
            <DateInput cover value={draft.date} onChange={d => d && open(d)} /></label>
          <button className="icon" aria-label="Giorno successivo" onClick={() => open(addDays(draft.date, 1))}>›</button>
          {draft.date !== todayIso() && <button className="link" onClick={() => open(todayIso())}>Oggi</button>}
        </div>

        {(onDay.length > 1 || (onDay.length === 1 && draft.id === null)) && <div className="day-menus"><span>Menu di questo giorno</span>
          {onDay.map(m => <button key={m.id} className="chip" aria-pressed={m.id === draft.id} onClick={() => m.id !== draft.id && open(draft.date, m.id)}>{m.typeName}{m.label && ` · ${m.label}`}</button>)}
        </div>}

        <div className="row">
          <Field label="Tipo di menu"><select value={draft.typeId} onChange={e => setDraft(build(data.types.find(t => t.id === +e.target.value)!, draft.date, toMenu(draft)))}>{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Etichetta (facoltativa)" hint="Distingue più menu dello stesso giorno. Compare nel nome del file, non sulla stampa."><input value={draft.label} placeholder="es. Veg" onChange={e => setDraft({ ...draft, label: e.target.value })} /></Field>
        </div>
        {draft.note && <p className="hint">{draft.note}</p>}

        {draft.sections.map((s, si) => (
          <section key={s.key} className="course">
            <h3>{s.label}</h3>
            {s.slots.map((item, i) => {
              const dish = item?.dishId ? data.dishes.find(d => d.id === item.dishId) : undefined, isOpen = slot?.s === si && slot.i === i
              return (
                <div key={i} className={isOpen ? 'slot-wrap open' : 'slot-wrap'}>
                  <div className={item ? 'slot' : 'slot blank'}>
                    <button className="slot-main" disabled={s.courseId === null} aria-expanded={isOpen} onClick={() => setSlot(isOpen ? null : { s: si, i })}>
                      {item ? <><span className="t-it">{item.it}</span><span className="t-en">{item.en || 'Manca l’inglese'}</span><span className="t-de">{item.de || 'Manca il tedesco'}</span></> : <span>Scegli un piatto</span>}
                    </button>
                    {item && s.courseId !== null && <div className="slot-tools">
                      {i > 0 && <button className="icon" title="Sposta su" aria-label={`Sposta su ${item.it}`} onClick={() => swap(si, i)}>↑</button>}
                      {dish && <button className="icon" title="Modifica piatto" aria-label={`Modifica ${item.it}`} onClick={() => setEditing({ dish })}>✎</button>}
                      <button className="icon" title="Togli" aria-label={`Togli ${item.it}`} onClick={() => setItem(si, i, null)}>×</button>
                    </div>}
                  </div>
                  {item?.dishId && <small className="served">Ultima volta: {servedAgo(served[item.dishId], draft.date)}{dish && !same(item, dish) && <> · <button className="link" onClick={() => setItem(si, i, toItem(dish))}>Usa il testo attuale del piatto</button></>}</small>}
                  {isOpen && <DishPicker dishes={data.dishes.filter(d => d.courseId === s.courseId)} date={draft.date} served={served} taken={taken} onClose={() => setSlot(null)}
                    onPick={d => { setSlot(null); d.archived ? setEditing({ dish: d, into: { s: si, i } }) : setItem(si, i, toItem(d)) }}
                    onNew={name => { setSlot(null); setEditing({ dish: { id: null, courseId: s.courseId!, it: name, en: '', de: '' }, into: { s: si, i } }) }} />}
                </div>
              )
            })}
          </section>
        ))}

        <div className="compose-foot">
          {!hasDishes(draft) && <button onClick={() => attempt(async () => {
            const p = await api.previousMenu(draft.date, draft.typeId)
            if (p) { setDraft(build(type!, draft.date, { ...draft, sections: current(p.sections) })); toast(`Copiato dal menu del ${formatDate(p.date, { day: 'numeric', month: 'long', year: 'numeric' })}`) } else toast('Non c’è un menu precedente di questo tipo.')
          })}>Parti dal menu precedente</button>}
          {draft.id !== null && <button onClick={async () => { if (await leave()) show(build(type!, draft.date), true) }}>Aggiungi un altro menu per questo giorno</button>}
          {draft.id !== null && <button className="danger-text" onClick={async () => {
            if (await ask({ title: 'Eliminare questo menu?', body: 'Verrà tolto dallo storico. Non si può annullare.', options: [{ value: 'yes', label: 'Elimina menu', kind: 'danger' }] })) await attempt(async () => { await api.deleteMenu(draft.id!); await go(draft.date); await refresh() })
          }}>Elimina</button>}
        </div>
      </div>

      <div className="preview-pane">
        <div className="bar">
          <span className="status">{dirty ? 'Modifiche non salvate' : draft.id !== null ? 'Salvato' : 'Nuovo menu'}{ready && blanks > 0 && `, ${blanks} ${blanks === 1 ? 'piatto' : 'piatti'} da scegliere`}</span>
          <button aria-pressed={wide} onClick={() => { localStorage.previewWide = wide ? '' : '1'; setWide(!wide) }}>{wide ? 'Pagina intera' : 'Ingrandisci'}</button>
          <button disabled={!ready || !dirty || busy} onClick={save}>Salva</button>
          <div className="menu-wrap" ref={exports} onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setExporting(false) }}>
            <button disabled={!ready || busy} aria-expanded={exporting} onClick={() => setExporting(!exporting)}>Word e PDF ▾</button>
            {exporting && <div className="pop">
              <button onClick={() => { setExporting(false); withSaved(m => api.openInWord(m)) }}>Apri in Word</button>
              <button onClick={() => { setExporting(false); withSaved(async m => { const p = await api.exportMenu(m, 'docx'); if (p) toast(`Salvato in ${p}`) }) }}>Salva come file Word…</button>
              <button onClick={() => { setExporting(false); withSaved(async m => { const p = await api.exportMenu(m, 'pdf'); if (p) toast(`Salvato in ${p}`) }) }}>Salva come PDF…</button>
            </div>}
          </div>
          <button className="primary" disabled={!ready || busy} onClick={startPrint}>Stampa…</button>
        </div>
        <Preview menu={menu} version={version} wide={wide} />
      </div>

      {editing && <DishDialog dish={editing.dish} courses={data.courses} onClose={() => setEditing(null)} onSaved={async d => { if (editing.into) setItem(editing.into.s, editing.into.i, toItem(d)); setEditing(null); await refresh() }} />}
      {printing && <PrintDialog menu={menu} onClose={() => setPrinting(false)} />}
    </div>
  )
})

function PrintDialog({ menu, onClose }: { menu: Menu; onClose: () => void }) {
  const { toast, attempt } = useUi()
  const [printers, setPrinters] = useState<PrinterInfo[] | null>(null), [printer, setPrinter] = useState(''), [copies, setCopies] = useState(() => +(localStorage.copies || 1)), [busy, setBusy] = useState(false)
  useEffect(() => { attempt(() => api.printers()).then(r => { setPrinters(r?.printers ?? []); setPrinter(r?.printers.find(p => p.name === r.last)?.name ?? r?.printers[0]?.name ?? '') }) }, [])
  const print = async (name: string | null) => {
    setBusy(true); localStorage.copies = copies
    const done = await attempt(async () => { await api.printMenu(menu, { printer: name, copies }); return true }); setBusy(false)
    if (done) { if (name) toast('Inviato alla stampante'); onClose() }
  }
  return (
    <Dialog title="Stampa menu" onClose={onClose} footer={<>
      <button className="link push" disabled={busy} onClick={() => print(null)}>Finestra di stampa del sistema…</button>
      <button onClick={onClose}>Annulla</button>
      <button className="primary" disabled={busy || !printer || !(copies >= 1)} onClick={() => print(printer)}>{busy ? 'Stampa in corso…' : 'Stampa'}</button>
    </>}>
      {printers?.length === 0 ? <p>Su questo computer non è stata trovata nessuna stampante.</p> : <Field label="Stampante"><select value={printer} onChange={e => setPrinter(e.target.value)}>{printers?.map(p => <option key={p.name} value={p.name}>{p.displayName}</option>)}</select></Field>}
      <Field label="Copie"><input type="number" min={1} max={99} value={copies || ''} onChange={e => setCopies(Math.min(99, +e.target.value))} /></Field>
    </Dialog>
  )
}
