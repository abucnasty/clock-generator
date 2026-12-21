/// <reference types="vitest/config" />
import { resolve } from 'node:path'
import { compilerOptions } from './tsconfig.app.json'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { gameDataPlugin } from './scripts/game-data-plugin.ts'
import { uiBoundaries } from './scripts/ui-boundaries.ts'

const package_json = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
// Repository inputs are read by the host. Tests receive the original text without bundling it in the app.
const repositoryText = (file: string) => readFileSync(resolve(import.meta.dirname, '..', file), 'utf8')
const changelog = repositoryText('CHANGELOG.md')
// The preview of `master` sets `PREVIEW_COMMIT` to the short commit and shows it in a bar; any other value, or none,
// gives no bar
const preview_commit = /^[0-9a-f]{7,40}$/.test(process.env.PREVIEW_COMMIT ?? '') ? process.env.PREVIEW_COMMIT : ''

// Bind comparison workers to the generator and planning code used by this build.
function revision(path: string, enabled: boolean) {
  if (!enabled) return 'disabled'
  const entry = createRequire(import.meta.url).resolve('clock-generator')
  const root = new URL('./' + path, pathToFileURL(entry))
  const hash = createHash('sha256')
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
    if (file.endsWith('.js')) hash.update(JSON.stringify([file, createHash('sha256').update(readFileSync(new URL(file, root))).digest('hex')]))
  }
  if (!path) hash.update(readFileSync(new URL('./src/worker/core/engine_wasm_session.wasm', import.meta.url)))
  return hash.digest('hex')
}

// Vitest inherits these paths too. A feature entry matches only its exact name.
const aliases = Object.entries(compilerOptions.paths).map(([name, [target]]) => ({
  find: name.endsWith('/*') ? name.slice(0, -2) : new RegExp(`^${name}$`),
  replacement: fileURLToPath(new URL(target.replace(/\/\*$/, ''), import.meta.url)),
}))

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const enabled = loadEnv(mode, process.cwd()).VITE_KEPLER_COMPARE === '1'
  return {
  plugins: [react(), gameDataPlugin(), uiBoundaries()],
  resolve: { alias: aliases },
  define: {
    ORDINARY_ENGINE_REVISION: JSON.stringify(revision('', true)),
    KEPLER_ENGINE: JSON.stringify(revision('', enabled)),
    KEPLER_PLANNING: JSON.stringify(revision('crafting/plan/', enabled)),
    APP_VERSION: JSON.stringify(package_json.version),
    CHANGELOG_TEXT: JSON.stringify(changelog),
    PREVIEW_COMMIT: JSON.stringify(preview_commit),
  },
  optimizeDeps: {
    include: ['clock-generator/search-route', 'clock-generator/worker-engine', 'clock-generator/light'],
    force: true, // Force re-optimization after clock-generator changes
  },
  build: {
    commonjsOptions: {
      include: [/clock-generator/, /node_modules/],
      transformMixedEsModules: true,
    },
  },
  test: {
    // Node by default; a component or hook test asks for a DOM with `// @vitest-environment happy-dom`
    provide: process.env.VITEST ? {
      maintainer_glossary: repositoryText('docs/maintainer/glossary.md'),
      fractional_loss: repositoryText('clock-generator-core/crates/core/tests/fixtures/fractional-loss.json'),
    } : undefined,
    setupFiles: ['src/test/setup.ts'],
  },
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        // The worker is one file. Split, the engine's chunk imports the code it shares with the worker from the
        // worker's own file, and WebKit (Safari, and every browser on iOS) loads that file a second time: its second
        // copy takes over the worker's messages and never answers them, so the page never starts.
        inlineDynamicImports: true,
      },
    },
  },
  }
})
