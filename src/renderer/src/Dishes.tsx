import { useMemo, useState } from 'react'
import { formatDate } from '../../shared/dates'
import type { Bootstrap, Dish } from '../../shared/types'
import { api } from './api'
import { DishDialog, type DishDraft } from './DishDialog'
import { matches, useUi } from './ui'

export function Dishes({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const { attempt, ask, toast } = useUi()
  const [q, setQ] = useState(''), [course, setCourse] = useState(0), [archived, setArchived] = useState(false), [edit, setEdit] = useState<DishDraft | null>(null)
  const list = useMemo(() => data.dishes.filter(d => d.archived === archived && (!course || d.courseId === course) && matches(q, d.it, d.en, d.de)), [data, q, course, archived])
  const act = (fn: () => Promise<unknown>, done: string) => attempt(async () => { await fn(); await refresh(); toast(done) })
  const miss = <span className="missing">manca</span>
  const row = (d: Dish) => (
    <tr key={d.id}>
      <td className="t-it">{d.it}</td><td className="t-en">{d.en || miss}</td><td className="t-de">{d.de || miss}</td>
      <td className="num">{d.uses}</td><td className="nowrap">{d.lastUsed ? formatDate(d.lastUsed, { day: 'numeric', month: 'short', year: 'numeric' }) : 'mai'}</td>
      <td className="actions">
        {d.archived ? <button onClick={() => d.en && d.de ? act(() => api.archiveDish(d.id, false), 'Piatto ripristinato') : setEdit(d)}>Ripristina</button>
          : <><button onClick={() => setEdit(d)}>Modifica</button><button onClick={() => act(() => api.archiveDish(d.id, true), 'Piatto archiviato. Resta nei menu passati.')}>Archivia</button></>}
        {!d.uses && <button className="danger-text" onClick={async () => { if (await ask({ title: `Eliminare “${d.it}”?`, body: 'Nessun menu usa questo piatto.', options: [{ value: 'y', label: 'Elimina piatto', kind: 'danger' }] })) act(() => api.deleteDish(d.id), 'Piatto eliminato') }}>Elimina</button>}
      </td>
    </tr>
  )
  return (
    <div className="page">
      <div className="page-head"><h1>Piatti</h1><span className="count">{list.length}</span>
        <input type="search" placeholder="Cerca in qualsiasi lingua" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Portata" value={course} onChange={e => setCourse(+e.target.value)}><option value={0}>Tutte le portate</option>{data.courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select aria-label="Stato" value={archived ? '1' : ''} onChange={e => setArchived(!!e.target.value)}><option value="">In uso</option><option value="1">Archiviati</option></select>
        <button className="primary" onClick={() => setEdit({ id: null, courseId: course || data.courses.find(c => c.dishCount > 1)?.id || data.courses[0]?.id, it: q, en: '', de: '' })}>Nuovo piatto</button>
      </div>
      {!list.length && <p className="empty">{q ? 'Nessun piatto trovato.' : 'Qui non ci sono ancora piatti.'}</p>}
      {data.courses.map(c => { const ds = list.filter(d => d.courseId === c.id); return !!ds.length && <section key={c.id}><h2>{c.name}</h2>
        <table className="dishes"><thead><tr><th>Italiano</th><th>Inglese</th><th>Tedesco</th><th className="num">Servito</th><th>Ultima volta</th><th /></tr></thead><tbody>{ds.map(row)}</tbody></table></section> })}
      {edit && <DishDialog dish={edit} courses={data.courses} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await refresh(); toast('Piatto salvato') }} />}
    </div>
  )
}
