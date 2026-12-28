import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bootstrap } from '../../shared/types'
import { api } from './api'
import { Composer, type ComposerHandle } from './Composer'
import { Dishes } from './Dishes'
import './fonts.css'
import { History } from './History'
import { MAC } from './print'
import { Setup } from './Setup'
import './styles.css'
import { Dialog, UiProvider, useUi } from './ui'

const TABS = [['menu', 'Menu'], ['history', 'Storico'], ['dishes', 'Piatti'], ['setup', 'Impostazioni']] as const
type Tab = typeof TABS[number][0]

function App() {
  const { attempt, ask, toast } = useUi()
  const [data, setData] = useState<Bootstrap | null>(null), [tab, setTab] = useState<Tab>('menu'), [version, setVersion] = useState(0)
  const composer = useRef<ComposerHandle>(null)
  const refresh = useCallback(async () => { const d = await attempt(() => api.bootstrap()); if (d) { setData(d); setVersion(v => v + 1) } }, [])
  useEffect(() => { refresh() }, [])
  useEffect(() => api.onTemplateSaved((name, check) => {
    if (!check.ok) return toast(`“${name}” non è stato aggiornato. ${check.errors.join(' ')}`, true)
    toast(check.warnings.length ? `“${name}” aggiornato. ${check.warnings.join(' ')}` : `“${name}” aggiornato da Word`); refresh()
  }), [])
  // Only the Mac version is released, so only that one updates itself. Without internet, nothing is said
  const [newer, setNewer] = useState<string | null>(null), [updating, setUpdating] = useState(false)
  useEffect(() => {
    if (!MAC) return
    const look = () => { api.checkUpdate().then(v => { if (v) setNewer(v) }, () => {}) }
    const first = setTimeout(look, 5000), later = setInterval(look, 6 * 3600_000)
    return () => { clearTimeout(first); clearInterval(later) }
  }, [])
  const update = async (to: string) => {
    if (!await ask({ title: `Aggiornare alla versione ${to}?`, body: 'Prima viene salvata una copia di sicurezza dei dati. Alla fine Menu Builder si riavvia. Di solito basta un minuto.', options: [{ value: 'y', label: 'Aggiorna e riavvia', kind: 'primary' }] })) return
    if (!await composer.current?.leave()) return
    setUpdating(true); await attempt(() => api.installUpdate()); setUpdating(false)
  }
  const lookNow = () => attempt(async () => { const v = await api.checkUpdate(); if (v) { setNewer(v); await update(v) } else toast('Hai già la versione più recente') })
  if (!data) return null
  return (
    <div className="app">
      <nav>{TABS.map(([k, name]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{name}</button>)}
        {newer && <button className="newer" onClick={() => update(newer)}>Aggiorna alla versione {newer}</button>}</nav>
      <main>
        <div hidden={tab !== 'menu'} className="fill"><Composer ref={composer} data={data} active={tab === 'menu'} version={version} refresh={refresh} /></div>
        {tab === 'history' && <History data={data} onOpen={m => { setTab('menu'); composer.current?.open(m.date, m.id) }} onCopy={(m, d) => { setTab('menu'); composer.current?.copy(m, d) }} />}
        {tab === 'dishes' && <Dishes data={data} refresh={refresh} />}
        {tab === 'setup' && <Setup data={data} version={version} refresh={refresh} onRestored={async () => { await refresh(); await composer.current?.reload() }} onLookForUpdate={MAC ? lookNow : undefined} />}
      </main>
      {updating && <Dialog title="Aggiornamento in corso…" onClose={() => {}} footer={null}><p>Menu Builder si riavvia da solo appena è pronto. Non chiuderlo.</p></Dialog>}
    </div>
  )
}
// The web view's own menu offers to reload or print the window; keep it for text fields only
addEventListener('contextmenu', e => { if (import.meta.env.PROD && !(e.target as Element).closest('input, textarea')) e.preventDefault() })
function start() {
  api.runStartupJob()
  createRoot(document.getElementById('root')!).render(<StrictMode><UiProvider><App /></UiProvider></StrictMode>)
}
// On an old Mac, Tauri learns from the first call which way of calling works, and then repeats it. That must not be one that changes anything
if (MAC) Promise.race([api.dataFolder().catch(() => {}), new Promise(r => setTimeout(r, 3000))]).then(start)
else start()
