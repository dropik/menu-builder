// Puts the finished Mac app into dist/: zipped for people, and as a signed package with a description for the app's own updates.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')), name = `Menu-Builder-${version}`, app = 'src-tauri/target/x86_64-apple-darwin/release/bundle/macos/Menu Builder.app'
mkdirSync('dist', { recursive: true })
execFileSync('ditto', ['-c', '-k', '--keepParent', app, `dist/${name}-macOS-10.13.zip`])
copyFileSync(`${app}.tar.gz`, `dist/${name}-update.tar.gz`)
writeFileSync('dist/latest.json', JSON.stringify({ version, pub_date: new Date().toISOString(), platforms: { 'darwin-x86_64': {
  url: `https://github.com/dropik/menu-builder/releases/download/v${version}/${name}-update.tar.gz`, signature: readFileSync(`${app}.tar.gz.sig`, 'utf8') } } }, null, 2))
