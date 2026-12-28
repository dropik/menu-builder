import { useEffect, useMemo, useState } from 'react'
import { addDays, formatDate, isIsoDate, todayIso } from '../../shared/dates'
import type { Bootstrap, MenuSummary } from '../../shared/types'
import { api } from './api'
import { DateInput } from './compat'
import { Dialog, Field, matches, useUi } from './ui'

const PAGE = 120
export function History({ data, onOpen, onCopy }: { data: Bootstrap; onOpen: (m: MenuSummary) => void; onCopy: (m: MenuSummary, date: string) => void }) {
  const { attempt } = useUi()
  const [all, setAll] = useState<MenuSummary[] | null>(null), [q, setQ] = useState(''), [year, setYear] = useState(''), [type, setType] = useState(0), [limit, setLimit] = useState(PAGE), [copy, setCopy] = useState<{ m: MenuSummary; date: string } | null>(null)
  useEffect(() => { attempt(() => api.history()).then(h => setAll(h ?? [])) }, [data])
  const hits = useMemo(() => (all ?? []).filter(m => (!year || m.date.startsWith(year)) && (!type || m.typeId === type) && (!q.trim() || matches(q, m.label, m.date, ...m.sections.flatMap(s => s.items.flatMap(i => [i.it, i.en, i.de]))))), [all, q, year, type])
  useEffect(() => setLimit(PAGE), [q, year, type])
  const years = useMemo(() => [...new Set((all ?? []).map(m => m.date.slice(0, 4)))], [all])
  let month = ''
  return (
    <div className="page">
      <div className="page-head"><h1>Storico</h1><span className="count">{all && `${hits.length} menu`}</span>
        <input type="search" placeholder="Cerca piatti in qualsiasi lingua" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Anno" value={year} onChange={e => setYear(e.target.value)}><option value="">Tutti gli anni</option>{years.map(y => <option key={y}>{y}</option>)}</select>
        <select aria-label="Tipo di menu" value={type} onChange={e => setType(+e.target.value)}><option value={0}>Tutti i tipi</option>{data.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      </div>
      {all && !hits.length && <p className="empty">Nessun menu trovato.</p>}
      <div className="history">
        {hits.slice(0, limit).map(m => {
          const mo = m.date.slice(0, 7), head = mo !== month; month = mo
          return <div key={m.id}>
            {head && <h2>{formatDate(m.date, { month: 'long', year: 'numeric' })}</h2>}
            <div className="hist-row">
              <button className="hist-main" onClick={() => onOpen(m)}>
                <span className="hist-date"><b>{formatDate(m.date, { day: 'numeric' })}</b> {formatDate(m.date, { weekday: 'short' })}</span>
                <span className="hist-dishes">{(m.label || m.typeId !== data.types[0]?.id) && <em>{[m.typeId !== data.types[0]?.id && m.typeName, m.label].filter(Boolean).join(' · ')}</em>}
                  {m.sections.map(s => <span key={s.key}>{s.items.map(i => i.it).join('  /  ')}</span>)}</span>
              </button>
              <button className="hist-copy" onClick={() => setCopy({ m, date: todayIso() })}>Riutilizza</button>
            </div>
          </div>
        })}
      </div>
      {hits.length > limit && <button className="more" onClick={() => setLimit(limit + 4 * PAGE)}>Mostra i menu precedenti</button>}
      {copy && <Dialog title="Riutilizza questo menu" onClose={() => setCopy(null)} footer={<><button onClick={() => setCopy(null)}>Annulla</button><button className="primary" disabled={!isIsoDate(copy.date)} onClick={() => { onCopy(copy.m, copy.date); setCopy(null) }}>Crea menu</button></>}>
        <Field label="Per quale giorno?"><DateInput value={copy.date} onChange={date => setCopy({ ...copy, date })} /></Field>
        <div className="row tight"><button onClick={() => setCopy({ ...copy, date: todayIso() })}>Oggi</button><button onClick={() => setCopy({ ...copy, date: addDays(todayIso(), 1) })}>Domani</button></div>
      </Dialog>}
    </div>
  )
}
