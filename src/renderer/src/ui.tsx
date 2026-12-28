import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { showModal } from './compat'

export function Dialog({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children?: ReactNode; footer: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), close = useRef(onClose); close.current = onClose
  useEffect(() => showModal(ref.current!, () => close.current()), [])
  return (
    <dialog ref={ref} className={wide ? 'dialog wide' : 'dialog'} aria-label={title} onCancel={e => { e.preventDefault(); onClose() }}>
      <h2>{title}</h2>
      <div className="dialog-body">{children}</div>
      <div className="dialog-foot">{footer}</div>
    </dialog>
  )
}
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) =>
  <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>

interface Ask { title: string; body?: ReactNode; options: { value: string; label: string; kind?: 'primary' | 'danger' }[] }
interface Ui { toast: (m: ReactNode, error?: boolean) => void; ask: (a: Ask) => Promise<string | null>; attempt: <T>(fn: () => Promise<T>) => Promise<T | undefined> }
const Ctx = createContext<Ui>(null!)
export const useUi = () => useContext(Ctx)

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; m: ReactNode; error?: boolean }[]>([])
  const [q, setQ] = useState<(Ask & { done: (v: string | null) => void }) | null>(null)
  const n = useRef(0)
  const [ui] = useState<Ui>(() => {
    const toast: Ui['toast'] = (m, error) => { const id = ++n.current; setToasts(t => [...t.slice(-2), { id, m, error }]); setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), error ? 9000 : 4000) }
    return {
      toast,
      ask: a => new Promise(done => setQ({ ...a, done: v => { setQ(null); done(v) } })),
      attempt: async fn => { try { return await fn() } catch (e: any) { toast(e.message ?? String(e), true); return undefined } }
    }
  })
  return (
    <Ctx.Provider value={ui}>
      {children}
      {q && <Dialog title={q.title} onClose={() => q.done(null)} footer={<>
        <button onClick={() => q.done(null)}>Annulla</button>
        {q.options.map(o => <button key={o.value} className={o.kind} onClick={() => q.done(o.value)}>{o.label}</button>)}
      </>}>{q.body}</Dialog>}
      <div className="toasts" role="status" popover="manual" ref={el => { if (el && toasts.length && 'showPopover' in el) { try { el.hidePopover() } catch { /* not open */ } el.showPopover() } }}>
        {toasts.map(t => <div key={t.id} className={t.error ? 'toast error' : 'toast'}>{t.m}</div>)}
      </div>
    </Ctx.Provider>
  )
}
export const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’'`]/g, "'").toLowerCase()
export const matches = (q: string, ...fields: string[]) => { const t = plain(fields.join(' ')); return plain(q).split(/\s+/).every(w => t.includes(w)) }
