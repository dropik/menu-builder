// Stand-ins for things older web views do not have. Each is used only where the real one is missing.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { addDays, formatDate, isIsoDate, todayIso } from '../../shared/dates'

const PRESS = 'PointerEvent' in window ? 'pointerdown' : 'mousedown'
/** Calls `leave` when something outside the element is pressed, as long as `on` holds. */
export function useOutside(ref: RefObject<HTMLElement | null>, on: boolean, leave: () => void) {
  useEffect(() => {
    if (!on) return
    const out = (e: Event) => { if (!ref.current?.contains(e.target as Node)) leave() }
    document.addEventListener(PRESS, out, true); return () => document.removeEventListener(PRESS, out, true)
  })
}

/** Scrolls just as far as needed. Old web views do not know `nearest`, and would jump. */
export function intoView(e: Element | null | undefined, margin = 0) {
  if (!e) return
  if ('scrollMargin' in document.documentElement.style) return e.scrollIntoView({ block: 'nearest' })
  for (let p = e.parentElement; p; p = p.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(p).overflowY)) continue
    const a = e.getBoundingClientRect(), b = p.getBoundingClientRect(), under = a.bottom + margin - b.top - p.clientHeight, over = b.top - a.top + margin
    if (over > 0) p.scrollTop -= over
    else if (under > 0) p.scrollTop += Math.min(under, -over)
  }
}

const open: HTMLElement[] = []
/** Shows a <dialog> above everything else and keeps the keyboard inside it. Returns what closes it. */
export function showModal(d: HTMLDialogElement, cancel: () => void): () => void {
  if ('showModal' in d) { d.showModal(); return () => d.close() }
  const e = d as HTMLElement, before = document.activeElement as HTMLElement | null, veil = document.createElement('div')
  const stops = () => [...e.querySelectorAll<HTMLElement>('button, input, select, textarea')].filter(x => !(x as HTMLButtonElement).disabled && x.tabIndex >= 0 && x.offsetParent)
  const keys = (k: KeyboardEvent) => {
    if (open[open.length - 1] !== e) return
    if (k.key === 'Escape') { k.preventDefault(); cancel() }
    if (k.key !== 'Tab') return
    const s = stops(), at = s.indexOf(document.activeElement as HTMLElement), last = s.length - 1
    if (!s.length) k.preventDefault()
    else if (at < 0 || (k.shiftKey ? at === 0 : at === last)) { k.preventDefault(); s[k.shiftKey ? last : 0].focus() }
  }
  open.push(e); veil.className = 'veil'
  veil.style.zIndex = String(98 + 2 * open.length); e.style.zIndex = String(99 + 2 * open.length)
  document.body.append(veil); e.setAttribute('open', ''); document.addEventListener('keydown', keys)
  if (!e.contains(document.activeElement)) stops()[0]?.focus()
  return () => {
    open.splice(open.indexOf(e), 1); veil.remove(); e.removeAttribute('open'); document.removeEventListener('keydown', keys)
    if (before?.isConnected !== false) before?.focus()
  }
}

const nativeDate = (() => { const i = document.createElement('input'); i.type = 'date'; return i.type === 'date' })()
/** A date. With `cover` it lies unseen over its label, which then opens the calendar. */
export function DateInput({ value, onChange, cover, short, label = 'Data' }: { value: string; onChange: (date: string) => void; cover?: boolean; short?: boolean; label?: string }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useOutside(box, open, () => setOpen(false))
  if (nativeDate) return <input type="date" aria-label={label} value={value} onClick={cover ? e => e.currentTarget.showPicker() : undefined} onChange={e => onChange(e.target.value)} />
  return (
    <div className={cover ? 'date cover' : 'date'} ref={box}>
      <button type="button" className="date-button" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>{formatDate(value, { weekday: short ? 'short' : 'long', day: 'numeric', month: short ? 'short' : 'long', year: 'numeric' })}</button>
      {open && <Calendar value={value} onClose={() => setOpen(false)} onPick={d => { setOpen(false); onChange(d) }} />}
    </div>
  )
}
function Calendar({ value, onPick, onClose }: { value: string; onPick: (date: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(isIsoDate(value) ? value : todayIso()), box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current!.focus(); intoView(box.current, 12) }, [])
  const first = at.slice(0, 8) + '01', start = addDays(first, -((new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i))
  /** The same day some months away, or the last one of a shorter month. */
  const months = (n: number) => {
    const y = +at.slice(0, 4), m = +at.slice(5, 7) - 1 + n, last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    setAt(new Date(Date.UTC(y, m, Math.min(+at.slice(8), last))).toISOString().slice(0, 10))
  }
  const keys: Record<string, () => void> = {
    ArrowLeft: () => setAt(addDays(at, -1)), ArrowRight: () => setAt(addDays(at, 1)), ArrowUp: () => setAt(addDays(at, -7)), ArrowDown: () => setAt(addDays(at, 7)),
    PageUp: () => months(-1), PageDown: () => months(1), Enter: () => onPick(at), Escape: onClose
  }
  return (
    <div className="calendar" role="dialog" aria-label="Calendario" tabIndex={-1} ref={box}
      onClick={e => e.preventDefault()  /* or the label around it would press its button again */}
      onKeyDown={e => { const k = keys[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); k() } }}>
      <div className="calendar-head">
        <button type="button" className="icon" aria-label="Anno precedente" onClick={() => months(-12)}>«</button><button type="button" className="icon" aria-label="Mese precedente" onClick={() => months(-1)}>‹</button>
        <b>{formatDate(at, { month: 'long', year: 'numeric' })}</b>
        <button type="button" className="icon" aria-label="Mese successivo" onClick={() => months(1)}>›</button><button type="button" className="icon" aria-label="Anno successivo" onClick={() => months(12)}>»</button>
      </div>
      <div className="calendar-days">
        {days.slice(0, 7).map(d => <small key={d}>{formatDate(d, { weekday: 'short' })}</small>)}
        {days.map(d => <button type="button" key={d} data-date={d} tabIndex={-1} aria-current={d === todayIso() ? 'date' : undefined} aria-pressed={d === at}
          className={d.slice(0, 7) === at.slice(0, 7) ? '' : 'other'} aria-label={formatDate(d, { day: 'numeric', month: 'long', year: 'numeric' })} onClick={() => onPick(d)}>{+d.slice(8)}</button>)}
      </div>
    </div>
  )
}
