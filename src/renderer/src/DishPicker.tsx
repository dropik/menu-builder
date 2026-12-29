import { useEffect, useMemo, useRef, useState } from 'react'
import { addDays, daysBetween, formatDate, isIsoDate } from '../../shared/dates'
import type { Dish } from '../../shared/types'
import { DateInput, intoView, useOutside } from './compat'
import { matches } from './ui'

export function servedAgo(last: string | undefined | null, date: string) {
  if (!last) return 'mai servito'
  const n = daysBetween(last, date)
  return n === 1 ? 'il giorno prima' : n < 60 ? `${n} giorni prima` : formatDate(last, { day: 'numeric', month: 'short', year: 'numeric' })
}

interface Props { dishes: Dish[]; date: string; served: Record<number, string>; taken: Set<number>; onPick: (d: Dish) => void; onNew: (name: string) => void; onClose: () => void }
const hideFrom = (from: string) => { localStorage.pickerHideRecent = '1'; localStorage.pickerHideFrom = from }
/** The remembered first day of the filter. Up to version 1.4.2 it was a number of days before the menu, which becomes the day it meant. */
function firstHidden(date: string): string {
  if (isIsoDate(localStorage.pickerHideFrom)) return localStorage.pickerHideFrom
  const from = addDays(date, -(+localStorage.pickerDays || 7))
  if (localStorage.pickerHideRecent === '1') hideFrom(from)
  return from
}

export function DishPicker({ dishes, date, served, taken, onPick, onNew, onClose }: Props) {
  const [q, setQ] = useState(''), [at, setAt] = useState(0), box = useRef<HTMLDivElement>(null)
  const [byName, setByName] = useState(localStorage.pickerSort === 'az')
  const [recent, setRecent] = useState(localStorage.pickerHideRecent === '1'), [from, setFrom] = useState(() => firstHidden(date)), [reveal, setReveal] = useState(false)
  const { list, hidden } = useMemo(() => {
    const all = dishes.filter(d => (q.trim() || !d.archived) && matches(q, d.it, d.en, d.de))
    const isRecent = (d: Dish) => recent && !!served[d.id] && served[d.id] >= from
    const hit = reveal ? all : all.filter(d => !isRecent(d)), key = (d: Dish) => served[d.id] ?? ''
    // Last served first; dishes never served come last. The list arrives sorted by name, which also settles ties
    if (!byName) hit.sort((a, b) => key(a) > key(b) ? -1 : key(a) < key(b) ? 1 : 0)
    return { list: [...hit.filter(d => !d.archived), ...hit.filter(d => d.archived).slice(0, 30)], hidden: all.length - hit.length }
  }, [q, dishes, byName, served, recent, from, reveal])
  useOutside(box, true, onClose)
  useEffect(() => { intoView(box.current?.querySelector('[aria-selected=true]')) }, [at, list])
  useEffect(() => { intoView(box.current, 12) }, [])
  // After the dishes: a line that brings back the ones the filter hides, if any, then “add a new dish”
  const more = hidden > 0 ? list.length : -1, add = hidden > 0 ? list.length + 1 : list.length
  const choose = (i: number) => i < list.length ? onPick(list[i]) : i === more ? (setReveal(true), setAt(0)) : onNew(q.trim())
  const firstArchived = list.findIndex(d => d.archived)
  return (
    <div className="picker" ref={box}>
      <div className="picker-top">
        <input autoFocus role="combobox" aria-expanded aria-controls="picker-list" aria-activedescendant={`pick-${at}`} placeholder="Cerca in qualsiasi lingua" value={q}
          onChange={e => { setQ(e.target.value); setAt(0) }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, add)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)) }
            else if (e.key === 'Enter') { e.preventDefault(); choose(at) }
            else if (e.key === 'Escape') { e.stopPropagation(); onClose() }
          }} />
        <select aria-label="Ordine" value={byName ? 'az' : 'recent'} onChange={e => { localStorage.pickerSort = e.target.value; setByName(e.target.value === 'az'); setAt(0) }}>
          <option value="recent">Prima i più recenti</option><option value="az">Dalla A alla Z</option>
        </select>
        <div className="picker-filter">
          <label><input type="checkbox" checked={recent} onChange={e => { if (e.target.checked) hideFrom(from); else localStorage.pickerHideRecent = ''; setRecent(e.target.checked); setReveal(false); setAt(0) }} /> Nascondi i piatti serviti da</label>
          <DateInput short label="Nascondi i piatti serviti da" value={from} onChange={d => { if (d) { hideFrom(d); setFrom(d); setRecent(true); setReveal(false); setAt(0) } }} /> in poi
        </div>
      </div>
      <div id="picker-list" role="listbox" className="picker-list">
        {list.map((d, i) => <div key={d.id}>
          {i === firstArchived && <div className="picker-group">Archiviati</div>}
          <div id={`pick-${i}`} role="option" aria-selected={i === at} className={taken.has(d.id) ? 'option taken' : 'option'} onMouseMove={() => i !== at && setAt(i)} onClick={() => choose(i)}>
            <div><b>{d.it}</b><small>{[d.en, d.de].filter(Boolean).join(' · ')}</small></div>
            <span className={served[d.id] && daysBetween(served[d.id], date) <= 2 ? 'ago recent' : 'ago'}>{taken.has(d.id) ? 'in questo menu' : servedAgo(served[d.id], date)}</span>
          </div>
        </div>)}
        {hidden > 0 && <div id={`pick-${more}`} role="option" aria-selected={at === more} className="option more-hidden" onMouseMove={() => at !== more && setAt(more)} onClick={() => choose(more)}>
          {hidden === 1 ? '1 piatto nascosto dal filtro. Mostralo' : `${hidden} piatti nascosti dal filtro. Mostrali`}
        </div>}
        <div id={`pick-${add}`} role="option" aria-selected={at === add} className="option new" onMouseMove={() => at !== add && setAt(add)} onClick={() => onNew(q.trim())}>
          {q.trim() ? <>Aggiungi “{q.trim()}” come nuovo piatto…</> : 'Aggiungi un nuovo piatto…'}
        </div>
      </div>
    </div>
  )
}
