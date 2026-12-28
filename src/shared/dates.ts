const IT_DAYS = ['DOMENICA', 'LUNEDI’', 'MARTEDI’', 'MERCOLEDI’', 'GIOVEDI’', 'VENERDI’', 'SABATO']
const IT_MONTHS = ['GENNAIO', 'FEBBRAIO', 'MARZO', 'APRILE', 'MAGGIO', 'GIUGNO', 'LUGLIO', 'AGOSTO', 'SETTEMBRE', 'OTTOBRE', 'NOVEMBRE', 'DICEMBRE']

const utc = (iso: string) => new Date(iso + 'T00:00:00Z')
export const isIsoDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+utc(s)) && utc(s).toISOString().slice(0, 10) === s
export const addDays = (iso: string, n: number) => new Date(+utc(iso) + n * 864e5).toISOString().slice(0, 10)
export const daysBetween = (a: string, b: string) => Math.round((+utc(b) - +utc(a)) / 864e5)
export const todayIso = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
export const formatDate = (iso: string, opts: Intl.DateTimeFormatOptions, locale = 'it-IT') =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(utc(iso))

/** The date tags available in Word templates. {date} matches the printed menus: SABATO 26 DICEMBRE 2026 */
export function dateTags(iso: string): Record<string, string> {
  const d = utc(iso), [yyyy, , dd] = iso.split('-')
  const weekday = IT_DAYS[d.getUTCDay()], month = IT_MONTHS[d.getUTCMonth()]
  const long: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
  return {
    date: `${weekday} ${dd} ${month} ${yyyy}`, weekday, day: dd, month, year: yyyy,
    date_en: formatDate(iso, long, 'en-GB'), date_de: formatDate(iso, long, 'de-DE')
  }
}

export function fileName(pattern: string, iso: string, label = ''): string {
  const [yyyy, mm, dd] = iso.split('-')
  const vars: Record<string, string> = { yyyy, yy: yyyy.slice(2), mm, dd }
  const base = (pattern || 'MENU {yy}.{mm}.{dd}').replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m)
  return (label ? `${base} ${label.toUpperCase()}` : base).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'MENU'
}
