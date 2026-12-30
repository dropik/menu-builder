import { Fragment, useRef, useState } from 'react'
import { LANGS, type Course, type Dish, type Lang } from '../../shared/types'
import { api } from './api'
import { Dialog, Field, useUi } from './ui'

export type DishDraft = Pick<Dish, 'courseId' | 'it' | 'en' | 'de'> & { id: number | null; archived?: boolean }

export function DishDialog({ dish, courses, onClose, onSaved }: { dish: DishDraft; courses: Course[]; onClose: () => void; onSaved: (d: Dish) => void }) {
  const [d, setD] = useState(dish), { attempt } = useUi()
  const save = () => attempt(async () => {
    const saved = await api.saveDish({ id: d.id, courseId: d.courseId, it: d.it, en: d.en, de: d.de })
    if (d.archived) await api.archiveDish(saved.id, false)
    onSaved(saved)
  })
  // Fills what is empty, or still as DeepL left it. What somebody typed stays
  const [busy, setBusy] = useState(false), [made, setMade] = useState<Partial<Record<Lang, string>>>({}), form = useRef<HTMLFormElement>(null)
  const open = (['en', 'de'] as const).filter(l => !d[l].trim() || d[l] === made[l])
  const translate = async () => {
    setBusy(true)
    const course = courses.find(c => c.id === d.courseId)?.name ?? ''
    await attempt(async () => { const t = await api.translate(d.it, course, open), got = Object.fromEntries(open.map((l, i) => [l, t[i]])); setMade({ ...made, ...got }); setD(d => ({ ...d, ...got })) })
    setBusy(false); form.current?.querySelector<HTMLInputElement>(`[lang=${open[0]}]`)?.focus()
  }
  const missing = LANGS.filter(l => !d[l.key].trim())
  return (
    <Dialog title={d.id === null ? 'Nuovo piatto' : d.archived ? 'Ripristina piatto' : 'Modifica piatto'} onClose={onClose} footer={<>
      <button onClick={onClose}>Annulla</button>
      <button className="primary" disabled={busy || !!missing.length} onClick={save}>{d.archived ? 'Salva e ripristina' : 'Salva piatto'}</button>
    </>}>
      <form ref={form} onSubmit={e => { e.preventDefault(); if (!busy && !missing.length) save() }}>
        <Field label="Portata"><select value={d.courseId} onChange={e => setD({ ...d, courseId: +e.target.value })}>{courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        {LANGS.map((l, i) => <Fragment key={l.key}><Field label={l.name}>
          <input readOnly={busy} lang={l.key} spellCheck className={`t-${l.key}`} autoFocus={d.it ? missing[0]?.key === l.key || (!missing.length && i === 0) : i === 0} value={d[l.key]} onChange={e => setD({ ...d, [l.key]: e.target.value })} />
        </Field>
          {l.key === 'it' && <p className="translate"><button type="button" disabled={busy || !d.it.trim() || !open.length} onClick={translate}>{busy ? 'Traduzione in corso…' : 'Traduci con DeepL'}</button>
            <small>{open.length ? 'Poi controlla il risultato.' : 'Per tradurre di nuovo, svuota un campo.'}</small></p>}</Fragment>)}
        <button type="submit" className="unseen" tabIndex={-1} aria-hidden />
        {d.id !== null && !d.archived && <p className="hint">I menu dei giorni passati conservano il testo con cui sono stati stampati.</p>}
      </form>
    </Dialog>
  )
}
