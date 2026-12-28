import { expect, it } from 'vitest'
import { dateTags, fileName, todayIso } from '../src/shared/dates'

it('dates match the printed format', () => {
  expect(dateTags('2026-12-26').date).toBe('SABATO 26 DICEMBRE 2026')
  expect(dateTags('2026-01-05').date).toBe('LUNEDI’ 05 GENNAIO 2026')
  expect(fileName('MENU {yy}.{mm}.{dd}', '2026-12-26')).toBe('MENU 26.12.26')
  expect(fileName('A/B {yyyy}', '2026-12-26', 'veg')).toBe('A-B 2026 VEG')
  expect(todayIso(new Date(2026, 0, 2, 23, 59))).toBe('2026-01-02')
})
