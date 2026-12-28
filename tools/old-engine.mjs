// Fails when the built page contains syntax that Safari 11.1 cannot read.
import { parse } from 'acorn'
import { readdirSync, readFileSync } from 'node:fs'

for (const f of readdirSync('out/assets').filter(f => f.endsWith('.js'))) {
  const code = readFileSync(`out/assets/${f}`, 'utf8')
  parse(code, { ecmaVersion: 2018, sourceType: 'module', onToken: t => {
    if (t.type.label === 'regexp' && /\(\?<[=!]/.test(t.value.pattern)) throw new Error(`${f}: lookbehind in /${t.value.pattern}/`)
  } })
  console.log(`${f}: readable by Safari 11.1`)
}
for (const f of readdirSync('out/assets').filter(f => f.endsWith('.css'))) {
  const css = readFileSync(`out/assets/${f}`, 'utf8').replace(/url\([^)]*\)/g, '').replace('@supports not (inset:0)', '')
  // Gaps work in grids, under their old name; between flexible items styles.css puts margins instead
  const hit = css.match(/[;{](inset|aspect-ratio):|:is\(|:where\(|:has\(|&/) ?? css.match(/[^{}]*{[^{}]*display:grid[^{}]*}/g)?.join('').match(/[^{}]*{[^{}]*[;{](row-|column-)?gap:/)
  if (hit) throw new Error(`${f}: ${hit[0]}`)
}
