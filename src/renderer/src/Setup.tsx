import { useEffect, useState, type ReactNode } from 'react'
import { formatDate, fileName, isIsoDate, todayIso } from '../../shared/dates'
import type { Bootstrap, DeeplUsage, MenuType, Section, TemplateCheck } from '../../shared/types'
import { api } from './api'
import { Dialog, Field, plain, useUi } from './ui'

type Draft = Omit<MenuType, 'id'> & { id: number | null }
const slug = (s: string) => plain(s).replace(/[^a-z0-9]+/g, '_').replace(/^[_0-9]+|_+$/g, '')
interface Props { data: Bootstrap; version: number; refresh: () => Promise<void>; onRestored: () => Promise<void>; onLookForUpdate?: () => Promise<unknown> }

export function Setup({ data, version, refresh, onRestored, onLookForUpdate }: Props) {
  const { attempt, ask, toast } = useUi()
  const [type, setType] = useState<Draft | null>(null), [rename, setRename] = useState<{ title: string; name: string; save: (n: string) => Promise<unknown> } | null>(null), [help, setHelp] = useState(false)
  const [checks, setChecks] = useState<Record<number, TemplateCheck>>({}), [folder, setFolder] = useState(''), [app, setApp] = useState(''), [looking, setLooking] = useState(false)
  useEffect(() => { api.dataFolder().then(setFolder); api.appVersion().then(setApp) }, [])
  useEffect(() => { attempt(async () => setChecks(Object.fromEntries(await Promise.all(data.templates.map(async t => [t.id, await api.checkTemplate(t.id)] as const))))) }, [data, version])
  const act = (fn: () => Promise<unknown>, done?: string) => attempt(async () => { const r = await fn(); if (r === null) return; await refresh(); if (done) toast(done) })
  const template = (id: number) => data.templates.find(t => t.id === id)?.name ?? '?'
  const blank = (): Draft => ({ id: null, name: '', title: 'CENA', templateId: data.templates.find(t => !t.usedBy.length)?.id ?? data.templates[0]?.id, filePattern: 'MENU {yy}.{mm}.{dd}', defaultOn: '', archived: false, sections: data.types[0]?.sections ?? [] })

  return (
    <div className="page setup">
      <Block title="Tipi di menu" text="Un tipo di menu stabilisce le sezioni del menu, quanti piatti ha ognuna e il modello Word con cui si stampa." action={<button className="primary" onClick={() => setType(blank())}>Nuovo tipo di menu</button>}>
        {data.types.map(t => <div className={t.archived ? 'item off' : 'item'} key={t.id}>
          <div><b>{t.name}</b>{t.archived && <em> nascosto</em>}
            <p>{t.sections.map(s => `${s.label} × ${s.count}`).join(',  ')}</p>
            <small>Modello: {template(t.templateId)}{t.defaultOn && isIsoDate('2024-' + t.defaultOn) && ` · proposto da solo il ${formatDate('2024-' + t.defaultOn, { day: 'numeric', month: 'long' })}`}</small></div>
          <div className="actions"><button onClick={() => setType(t)}>Modifica</button><button onClick={() => setType({ ...t, id: null, name: t.name + ' (copia)', defaultOn: '' })}>Duplica</button>
            <button onClick={() => act(() => api.saveType({ ...t, archived: !t.archived }))}>{t.archived ? 'Mostra' : 'Nascondi'}</button>
            <button className="danger-text" onClick={async () => { if (await ask({ title: `Eliminare “${t.name}”?`, options: [{ value: 'y', label: 'Elimina tipo di menu', kind: 'danger' }] })) act(() => api.deleteType(t.id), 'Tipo di menu eliminato') }}>Elimina</button></div>
        </div>)}
      </Block>

      <Block title="Modelli Word" text={<>“Modifica in Word” apre il modello: a ogni salvataggio in Word, la modifica viene ripresa qui. Nel frattempo tieni aperto Menu Builder. <button className="link" onClick={() => setHelp(true)}>Campi disponibili</button></>}
        action={<button className="primary" onClick={() => act(async () => { const r = await api.importTemplate(null); if (r) toast('Modello aggiunto. Per usarlo, sceglilo in un tipo di menu.'); return r })}>Aggiungi da file…</button>}>
        {data.templates.map(t => { const c = checks[t.id]; return <div className="item" key={t.id}>
          <div><b>{t.name}</b><small>{t.usedBy.length ? `Usato da: ${t.usedBy.join(', ')}` : 'Non usato'} · modificato il {formatDate(t.updatedAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}</small>
            {[...(c?.errors ?? []), ...(c?.warnings ?? [])].map(w => <p key={w} className="warn">{w}</p>)}</div>
          <div className="actions"><button onClick={() => act(() => api.editTemplate(t.id))}>Modifica in Word</button><button onClick={() => act(() => api.importTemplate(t.id), 'Modello sostituito')}>Sostituisci…</button><button onClick={() => attempt(async () => { const p = await api.exportTemplate(t.id); if (p) toast(`Salvato in ${p}`) })}>Esporta…</button>
            <button onClick={() => act(() => api.duplicateTemplate(t.id))}>Duplica</button><button onClick={() => setRename({ title: 'Rinomina modello', name: t.name, save: n => api.renameTemplate(t.id, n) })}>Rinomina</button>
            <button className="danger-text" disabled={!!t.usedBy.length} onClick={async () => { if (await ask({ title: `Eliminare “${t.name}”?`, body: 'Non si può annullare.', options: [{ value: 'y', label: 'Elimina modello', kind: 'danger' }] })) act(() => api.deleteTemplate(t.id), 'Modello eliminato') }}>Elimina</button></div>
        </div> })}
      </Block>

      <Block title="Portate" text="Ogni piatto appartiene a una portata. Le sezioni di un tipo di menu propongono i piatti di una portata." action={<button onClick={() => setRename({ title: 'Nuova portata', name: '', save: n => api.saveCourse({ id: null, name: n }) })}>Nuova portata</button>}>
        {data.courses.map(c => <div className="item" key={c.id}><div><b>{c.name}</b><small>{c.dishCount} {c.dishCount === 1 ? 'piatto' : 'piatti'}, compresi gli archiviati</small></div>
          <div className="actions"><button onClick={() => setRename({ title: 'Rinomina portata', name: c.name, save: n => api.saveCourse({ id: c.id, name: n }) })}>Rinomina</button><button className="danger-text" disabled={!!c.dishCount} onClick={() => act(() => api.deleteCourse(c.id), 'Portata eliminata')}>Elimina</button></div></div>)}
      </Block>

      <Translation />

      <Block title="Backup" text="Un unico file con tutto: piatti, storico dei menu, tipi di menu, modelli Word e portate. Solo la chiave di DeepL resta fuori. Serve come copia di sicurezza o per passare a un altro computer, Windows o Mac.">
        <div className="item"><div><small>Cartella dei dati: {folder}</small></div><div className="actions">
          <button onClick={() => attempt(async () => { const p = await api.backup(); if (p) toast(`Backup salvato in ${p}`) })}>Salva backup…</button>
          <button onClick={async () => { if (await ask({ title: 'Ripristinare un backup?', body: 'Il backup sostituisce tutti i dati attuali, storico compreso. Una copia di sicurezza dei dati attuali resta nella cartella dei dati.', options: [{ value: 'y', label: 'Scegli backup…', kind: 'danger' }] })) attempt(async () => { const p = await api.restore(); if (p) { await onRestored(); toast(`Backup ripristinato. I dati precedenti sono stati conservati in ${p}`) } }) }}>Ripristina…</button></div></div>
      </Block>

      {onLookForUpdate && <Block title="Versione" text="Menu Builder cerca da solo le nuove versioni e le propone in alto a destra. Non installa nulla senza chiedere.">
        <div className="item"><div><b>Menu Builder {app}</b></div><div className="actions"><button disabled={looking} onClick={async () => { setLooking(true); await onLookForUpdate(); setLooking(false) }}>{looking ? 'Ricerca in corso…' : 'Cerca aggiornamenti'}</button></div></div>
      </Block>}

      {type && <TypeDialog draft={type} data={data} onClose={() => setType(null)} onSaved={async () => { setType(null); await refresh(); toast('Tipo di menu salvato') }} />}
      {rename && <Dialog title={rename.title} onClose={() => setRename(null)} footer={<><button onClick={() => setRename(null)}>Annulla</button><button className="primary" disabled={!rename.name.trim()} onClick={() => act(async () => { await rename.save(rename.name); setRename(null) })}>Salva</button></>}>
        <Field label="Nome"><input autoFocus value={rename.name} onChange={e => setRename({ ...rename, name: e.target.value })} /></Field></Dialog>}
      {help && <Help data={data} onClose={() => setHelp(false)} />}
    </div>
  )
}
const Block = ({ title, text, action, children }: { title: string; text: ReactNode; action?: ReactNode; children: ReactNode }) =>
  <section className="block"><div className="block-head"><div><h2>{title}</h2><p>{text}</p></div>{action}</div>{children}</section>

function Translation() {
  const { attempt, toast } = useUi()
  const [has, setHas] = useState<boolean | null>(null), [usage, setUsage] = useState<DeeplUsage | null>(null), [draft, setDraft] = useState<string | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => { api.hasDeeplKey().then(setHas) }, [])
  const check = async () => { setBusy(true); await attempt(async () => setUsage(await api.deeplUsage())); setBusy(false) }
  const save = async () => { setBusy(true); await attempt(async () => { setUsage(await api.setDeeplKey(draft!)); setHas(true); setDraft(null); toast('Chiave salvata') }); setBusy(false) }
  const n = (x: number) => x.toLocaleString('it-IT')
  return (
    <Block title="Traduzione" text="Nella finestra di un piatto, “Traduci con DeepL” propone l’inglese e il tedesco partendo dall’italiano. Servono internet e una chiave API di DeepL, anche gratuita. A DeepL vengono inviati solo il nome del piatto e la portata.">
      <div className="item"><div><b>DeepL</b><small>{has === null ? '' : !has ? 'Nessuna chiave' : usage ? `Chiave salvata · ${n(usage.used)} caratteri usati${usage.limit ? ` su ${n(usage.limit)}` : ''}` : 'Chiave salvata'}</small></div><div className="actions">
        {has && !usage && <button disabled={busy} onClick={check}>{busy ? 'Verifica in corso…' : 'Verifica'}</button>}
        <button onClick={() => setDraft('')}>{has ? 'Cambia chiave…' : 'Inserisci chiave…'}</button>
        {has && <button className="danger-text" onClick={() => attempt(async () => { await api.forgetDeeplKey(); setHas(false); setUsage(null); toast('Chiave tolta da questo computer') })}>Togli</button>}</div></div>
      {draft !== null && <Dialog title="Chiave di DeepL" onClose={() => setDraft(null)} footer={<><button onClick={() => setDraft(null)}>Annulla</button><button className="primary" disabled={busy || !draft.trim()} onClick={save}>{busy ? 'Verifica in corso…' : 'Salva'}</button></>}>
        <form onSubmit={e => { e.preventDefault(); if (!busy && draft.trim()) save() }}>
          <Field label="Chiave API" hint="Si trova nel tuo account su deepl.com, fra le chiavi API. Resta su questo computer."><input type="password" autoComplete="off" autoFocus value={draft} onChange={e => setDraft(e.target.value)} /></Field></form></Dialog>}
    </Block>
  )
}

function TypeDialog({ draft, data, onClose, onSaved }: { draft: Draft; data: Bootstrap; onClose: () => void; onSaved: () => void }) {
  const { attempt } = useUi()
  const [t, setT] = useState(draft), [auto] = useState(() => new Set<number>())
  const set = (i: number, s: Partial<Section>) => setT({ ...t, sections: t.sections.map((x, n) => n === i ? { ...x, ...s } : x) })
  const move = (i: number) => { const l = [...t.sections]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; auto.clear(); setT({ ...t, sections: l }) }
  const [mm, dd] = t.defaultOn ? t.defaultOn.split('-') : ['', '']
  return (
    <Dialog wide title={t.id === null ? 'Nuovo tipo di menu' : `Modifica “${draft.name}”`} onClose={onClose} footer={<><button onClick={onClose}>Annulla</button><button className="primary" onClick={() => attempt(async () => { await api.saveType(t); onSaved() })}>Salva tipo di menu</button></>}>
      <div className="row"><Field label="Nome"><input autoFocus value={t.name} onChange={e => setT({ ...t, name: e.target.value })} /></Field>
        <Field label="Titolo sul menu" hint="Stampato dove il modello contiene {title}"><input value={t.title} onChange={e => setT({ ...t, title: e.target.value })} /></Field></div>
      <div className="row"><Field label="Modello Word"><select value={t.templateId} onChange={e => setT({ ...t, templateId: +e.target.value })}>{data.templates.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Nome del file" hint={fileName(t.filePattern, todayIso()) + '.docx'}><input value={t.filePattern} onChange={e => setT({ ...t, filePattern: e.target.value })} /></Field></div>
      <div className="field"><span>Proponi da solo ogni anno il</span><div className="row tight">
        <select aria-label="Giorno" value={dd} onChange={e => setT({ ...t, defaultOn: e.target.value ? `${mm || '12'}-${e.target.value}` : '' })}><option value="">Nessuna data fissa</option>{Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0')).map(d => <option key={d} value={d}>{+d}</option>)}</select>
        {dd && <select aria-label="Mese" value={mm} onChange={e => setT({ ...t, defaultOn: `${e.target.value}-${dd}` })}>{Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(m => <option key={m} value={m}>{formatDate(`2024-${m}-01`, { month: 'long' })}</option>)}</select>}</div></div>
      <table className="sections"><thead><tr><th>Sezione</th><th>Piatti da</th><th>Quanti</th><th>Campo nel modello</th><th>Intestazione</th><th /></tr></thead><tbody>
        {t.sections.map((s, i) => <tr key={i}>
          <td><input aria-label="Nome della sezione" value={s.label} onChange={e => set(i, { label: e.target.value, ...(auto.has(i) ? { key: slug(e.target.value) } : {}) })} /></td>
          <td><select aria-label="Portata" value={s.courseId} onChange={e => set(i, { courseId: +e.target.value })}>{data.courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
          <td><input aria-label="Quanti piatti" type="number" min={1} max={20} value={s.count || ''} onChange={e => set(i, { count: +e.target.value })} /></td>
          <td><input aria-label="Campo nel modello" className="mono" value={s.key} onChange={e => { auto.delete(i); set(i, { key: e.target.value }) }} /></td>
          <td><input aria-label="Intestazione" value={s.heading} onChange={e => set(i, { heading: e.target.value })} /></td>
          <td className="actions"><button className="icon" aria-label="Sposta su" disabled={!i} onClick={() => move(i)}>↑</button><button className="icon" aria-label="Togli sezione" onClick={() => { auto.clear(); setT({ ...t, sections: t.sections.filter((_, n) => n !== i) }) }}>×</button></td>
        </tr>)}</tbody></table>
      <button onClick={() => { auto.add(t.sections.length); setT({ ...t, sections: [...t.sections, { key: '', label: '', heading: '', courseId: data.courses[0].id, count: 1 }] }) }}>Aggiungi sezione</button>
      <p className="hint">Il campo collega la sezione al suo posto nel modello Word. L’intestazione viene stampata solo dai modelli che contengono {'{heading}'}, come “Universale”, che si adatta da solo a qualsiasi struttura.</p>
    </Dialog>
  )
}

function Help({ data, onClose }: { data: Bootstrap; onClose: () => void }) {
  const tags = [...new Set(data.types.flatMap(t => t.sections.map(s => s.key)))], k = tags[0] ?? 'primi'
  return (
    <Dialog wide title="Campi per i modelli Word" onClose={onClose} footer={<button className="primary" onClick={onClose}>Chiudi</button>}>
      <p>Scrivi il campo nel modello con le parentesi graffe e formattalo come un testo normale: il menu riprende quella formattazione.</p>
      <dl className="tags">
        <dt>{'{date}'}</dt><dd>SABATO 26 DICEMBRE 2026. Anche {'{weekday} {day} {month} {year}'} per giorno della settimana, giorno, mese e anno, {'{date_en}'} per la data in inglese e {'{date_de}'} in tedesco.</dd>
        <dt>{'{title}'}</dt><dd>Il titolo del tipo di menu, per esempio CENA.</dd>
        <dt>{'{label}'}</dt><dd>L’etichetta del menu, per esempio Veg. I modelli forniti non la stampano.</dd>
        <dt>{`{#${k}} … {/${k}}`}</dt><dd>Ripete tutto ciò che sta fra i due campi per ogni piatto della sezione. Metti ognuno dei due su una riga a sé. Le tue sezioni: {tags.join(', ')}.</dd>
        <dt>{'{it} {en} {de}'}</dt><dd>I tre nomi del piatto, dentro una sezione.</dd>
        <dt>{'{gap}'}</dt><dd>Una riga vuota fra due piatti; dopo l’ultimo sparisce.</dd>
        <dt>{'{#sections} … {/sections}'}</dt><dd>Si ripete per ogni sezione del tipo di menu. All’interno usa {'{heading}'} e {'{#dishes} … {/dishes}'}. Guarda il modello “Universale”.</dd>
      </dl>
      <pre>{`{#${k}}\n{it}\n{en}\n{de}\n{gap}\n{/${k}}`}</pre>
    </Dialog>
  )
}
