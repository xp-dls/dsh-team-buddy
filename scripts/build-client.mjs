import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
const outDir = resolve(root, 'packages/client/lib/client')

await build({
  root,
  configFile: false,
  plugins: [react()],
  resolve: {
    alias: {
      '@dsh-team-buddy/dsh-team-buddy/shared': resolve(root, 'packages/shared/src/index.ts'),
      '@dsh-team-buddy/dsh-team-buddy/remote': resolve(root, 'packages/host/src/remote.ts'),
      '@deepseek-ai/dsh-typert-protocol/remote-info': resolve(
        root,
        'node_modules/@deepseek-ai/dsh-typert-protocol/lib/types/remote-info.js',
      ),
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(root, 'packages/client/src/client/index.ts'),
      formats: ['cjs'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      external: [
        'react',
        'react-dom',
        'react/jsx-runtime',
        'zod',
        '@deepseek-ai/dsh-api-gateway/client',
      ],
    },
  },
})

// Inline generated CSS and wrap CommonJS body in DSH's `window.__ModuleLoader__.load(...)` envelope.
const jsPath = resolve(outDir, 'index.js')
const cssPath = resolve(outDir, 'dsh-team-buddy.css')
let cssText = ''
try {
  cssText = await readFile(cssPath, 'utf8')
  await rm(cssPath, { force: true })
} catch {
  // no css emitted
}

const cssInjector = cssText
  ? `if(typeof document!=='undefined'&&!document.getElementById('dsh-team-buddy-styles')){var _tbStyle=document.createElement('style');_tbStyle.id='dsh-team-buddy-styles';_tbStyle.textContent=${JSON.stringify(cssText)};document.head.appendChild(_tbStyle);}\n`
  : ''

const rawCjs = await readFile(jsPath, 'utf8')
const wrapped = `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:function(require){var module={exports:{}};var exports=module.exports;\n${cssInjector}${rawCjs}\nreturn module.exports;}});\n`
await writeFile(jsPath, wrapped, 'utf8')

console.log(`Built DSH client module (${pkg.name}) with inlined CSS into packages/client/lib/client/index.js.`)
