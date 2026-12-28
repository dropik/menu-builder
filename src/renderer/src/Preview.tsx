import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Menu } from '../../shared/types'
import { api } from './api'
import { drawDocx } from './docx'

export function Preview({ menu, version, wide }: { menu: Menu; version: number; wide: boolean }) {
  const area = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null), run = useRef(0)
  const [error, setError] = useState(''), [overflow, setOverflow] = useState(false), [size, setSize] = useState({ w: 794, h: 1123 }), [scale, setScale] = useState(1)
  const json = JSON.stringify(menu)
  useEffect(() => {
    const id = ++run.current
    const t = setTimeout(async () => {
      const next = document.createElement('div')
      next.className = 'measuring'
      try {
        const docx = await api.renderMenu(JSON.parse(json))
        if (id !== run.current) return
        document.body.append(next)
        const r = await drawDocx(docx, next)
        if (id !== run.current) return
        setSize({ w: next.offsetWidth, h: next.offsetHeight })
        sheet.current?.replaceChildren(...next.childNodes)
        setOverflow(r.overflow); setError('')
      } catch (e: any) { if (id === run.current) setError(e.message) } finally { next.remove() }
    }, run.current === 1 ? 0 : 120)
    return () => clearTimeout(t)
  }, [json, version])
  useLayoutEffect(() => {
    const fit = () => { const a = area.current; if (a?.clientWidth) setScale(Math.min(1.1, (a.clientWidth - 56) / size.w, wide ? 9 : Math.max(0.55, (a.clientHeight - 48) / size.h))) }
    fit(); const o = new ResizeObserver(fit); o.observe(area.current!); return () => o.disconnect()
  }, [size, wide])
  return (
    <div className="preview" ref={area}>
      {error && <div className="notice error">{error}</div>}
      {overflow && !error && <div className="notice">Questo menu non sta in una pagina. Accorcia il nome di un piatto o riduci gli spazi nel modello Word.</div>}
      <div className="sheet-box" style={{ width: size.w * scale, height: size.h * scale }}><div ref={sheet} className="sheet" aria-label="Anteprima del menu stampato" style={{ width: size.w, transform: `scale(${scale})` }} /></div>
    </div>
  )
}
