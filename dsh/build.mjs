// Builds the two halves of the bundle:
//   lib/index.js   the Host plugin (Node, ESM). zod is bundled in; nothing else is imported at runtime.
//   lib/client.js  the browser plugin, in the format the dsh Client module loader expects:
//                  window.__ModuleLoader__.load({ id, factory(require) { ...CommonJS body...; return module.exports } })
//                  Only the modules the web shell shares (PLATFORM_MODULES in dsh-client-web) stay external.
// `node build.mjs --watch` rebuilds on change; dsh hot-reloads a rebuilt client bundle in open pages.
import { readFile } from 'node:fs/promises'
import * as esbuild from 'esbuild'

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
const watch = process.argv.includes('--watch')

// The browser module table of the dsh web shell (packages/client/web/src/platform.ts, dsh 0.2.2).
const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  'zod', '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit',
]

/** @type {esbuild.BuildOptions} */
const host = {
  entryPoints: ['src/host/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  logLevel: 'info',
}

/** @type {esbuild.BuildOptions} */
const client = {
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: PLATFORM_MODULES,
  loader: { '.css': 'text', '.svg': 'text' },
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:function(require){var module={exports:{}},exports=module.exports;` },
  footer: { js: 'return module.exports}});' },
  logLevel: 'info',
}

if (watch) {
  const contexts = await Promise.all([esbuild.context(host), esbuild.context(client)])
  await Promise.all(contexts.map(context => context.watch()))
} else {
  await Promise.all([esbuild.build(host), esbuild.build(client)])
}
