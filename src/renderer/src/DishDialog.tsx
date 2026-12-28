import { useState } from 'react'
import { LANGS, type Course, type Dish } from '../../shared/types'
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
  const missing = LANGS.filter(l => !d[l.key].trim())
  return (
    <Dialog title={d.id === null ? 'Nuovo piatto' : d.archived ? 'Ripristina piatto' : 'Modifica piatto'} onClose={onClose} footer={<>
      <button onClick={onClose}>Annulla</button>
      <button className="primary" disabled={!!missing.length} onClick={save}>{d.archived ? 'Salva e ripristina' : 'Salva piatto'}</button>
    </>}>
      <form onSubmit={e => { e.preventDefault(); if (!missing.length) save() }}>
        <Field label="Portata"><select value={d.courseId} onChange={e => setD({ ...d, courseId: +e.target.value })}>{courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        {LANGS.map((l, i) => <Field key={l.key} label={l.name}>
          <input lang={l.key} spellCheck className={`t-${l.key}`} autoFocus={d.it ? missing[0]?.key === l.key || (!missing.length && i === 0) : i === 0} value={d[l.key]} onChange={e => setD({ ...d, [l.key]: e.target.value })} />
        </Field>)}
        <button type="submit" className="unseen" tabIndex={-1} aria-hidden />
        {d.id !== null && !d.archived && <p className="hint">I menu dei giorni passati conservano il testo con cui sono stati stampati.</p>}
      </form>
    </Dialog>
  )
}
