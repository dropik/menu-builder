import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import type { UserConfig } from 'vite'
import { defineConfig } from 'vitest/config'

// The Mac version (--mode mac) must run on macOS 10.13, whose web view is that of Safari 11.
// Fonts are built in there, because the page for the printer is handed over as one piece.
const mac: UserConfig['build'] = { target: 'safari11', cssTarget: 'safari11', assetsInlineLimit: 10_000_000, modulePreload: false }

export default defineConfig(({ mode }) => ({
  root: 'src/renderer',
  plugins: [react(), { name: 'old-web-view', enforce: 'pre' as const, transform: (code: string, id: string) => mode === 'mac' && id.endsWith('/src/main.tsx') ? `import './old'\n${code}` : undefined }],
  server: { port: 5173, strictPort: true },
  build: { outDir: resolve('out'), emptyOutDir: true, ...(mode === 'mac' ? mac : { target: 'chrome120' }) },
  test: { root: '.', include: ['tests/*.test.ts'], testTimeout: 20000 }
}))
