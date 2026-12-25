/// <reference types="vitest/config" />
import { dirname, resolve } from 'node:path'
import app_tsconfig from './tsconfig.app.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildForPage } from 'clock-generator/page-build'
import { defineConfig, loadEnv, normalizePath, searchForWorkspaceRoot, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { durationSequencer } from './scripts/duration-sequencer.ts'
import { gameDataPlugin } from './scripts/game-data-plugin.ts'
import { uiBoundaries } from './scripts/ui-boundaries.ts'

const package_json = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
// Repository inputs are read by the host. Tests receive the original text without bundling it in the app.
const repositoryText = (file: string) => readFileSync(resolve(import.meta.dirname, '..', file), 'utf8')
const changelog = repositoryText('CHANGELOG.md')
// The preview of `master` sets `PREVIEW_COMMIT` to the short commit and shows it in a bar; any other value, or none,
// gives no bar
const preview_commit = /^[0-9a-f]{7,40}$/.test(process.env.PREVIEW_COMMIT ?? '') ? process.env.PREVIEW_COMMIT : ''
const shipped_wasm = fileURLToPath(new URL('./src/worker/core/engine_wasm_session.wasm', import.meta.url))

// Bind comparison workers to the generator and planning code used by this build.
function revision(path: string, enabled: boolean, wasm_file: string, engine: string) {
  if (!enabled) return 'disabled'
  const root = pathToFileURL(resolve(engine, path) + '/')
  const hash = createHash('sha256')
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).sort()) {
    if (file.endsWith('.js')) hash.update(JSON.stringify([file, createHash('sha256').update(readFileSync(new URL(file, root))).digest('hex')]))
  }
  if (!path) hash.update(readFileSync(wasm_file))
  return hash.digest('hex')
}

function localCoreWasm(wasm_file: string): Plugin {
  return {
    name: 'local-core-wasm',
    enforce: 'pre',
    apply: 'serve',
    resolveId(source, importer) {
      if (source === './core/engine_wasm_session.wasm?url' && importer?.replaceAll('\\', '/').endsWith('/src/worker/coreModule.ts')) {
        return `${wasm_file}?url`
      }
      return null
    },
  }
}

// Vitest inherits these paths too. A feature entry matches only its exact name.
const aliases = Object.entries(app_tsconfig.compilerOptions.paths).map(([name, [target]]) => ({
  find: name.endsWith('/*') ? name.slice(0, -2) : new RegExp(`^${name}$`),
  replacement: fileURLToPath(new URL(target.replace(/\/\*$/, ''), import.meta.url)),
}))

// What `import { … } from '@mui/material'` names without a folder of its own
const mui_shared: Record<string, string> = {
  alpha: '@mui/material/styles', createTheme: '@mui/material/styles', ThemeProvider: '@mui/material/styles', useTheme: '@mui/material/styles',
  useEventCallback: '@mui/material/utils',
}
const muiSourceOf = (name: string, folder: string) => {
  if (existsSync(resolve(folder, name, 'index.js'))) return `@mui/material/${name}`
  // the index would serve any name, and slow the tests down without a word
  if (!mui_shared[name]) throw new Error(`mui-imports: ${folder} has no folder ${name}. Name its entry in mui_shared (vite.config.ts).`)
  return mui_shared[name]
}

// Tests only: `import { Box } from '@mui/material'` loads Box from its own folder. The index loads all of MUI, which every
// test file would do anew; the production build drops what it does not use by itself.
const muiImports = (): Plugin => {
  // wherever npm put the package: in the root's node_modules or in this folder's. Not found, this throws
  const folder = dirname(createRequire(import.meta.url).resolve('@mui/material/package.json'))
  const importOf = (name: string) => {
    const source = muiSourceOf(name, folder)
    return source.endsWith(`/${name}`) ? `import ${name} from '${source}';` : `import { ${name} } from '${source}';`
  }
  return {
    name: 'mui-imports',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('/node_modules/') || !code.includes(`'@mui/material'`)) return null
      // as many lines as before, so that an error names the right one
      return { map: null, code: code.replace(/^import \{([^}]*)\} from '@mui\/material';?/gm, (statement, list: string) => list.split(',')
        .map(name => name.trim()).filter(name => name && !name.startsWith('type '))
        .map(importOf).join(' ') + '\n'.repeat(statement.split('\n').length - 1)) }
    },
  }
}

// Tests only: `--shard` (CI) deals the test files out by their measured seconds instead of the hash of their paths
const sequence = process.env.VITEST ? { sequencer: durationSequencer((await import('vitest/node')).BaseSequencer) } : undefined

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const enabled = loadEnv(mode, process.cwd()).VITE_KEPLER_COMPARE === '1'
  const local_wasm_env = process.env.CLOCK_CORE_WASM
  if (local_wasm_env && command === 'build') {
    throw new Error('CLOCK_CORE_WASM cannot be used with a production build. Unset it and run npm run build:core.')
  }
  const wasm_file = local_wasm_env ? resolve(process.cwd(), local_wasm_env) : shipped_wasm
  if (local_wasm_env && !existsSync(wasm_file)) {
    throw new Error(`CLOCK_CORE_WASM points to a missing file: ${wasm_file}. Build it with npm run build:core:local.`)
  }
  // The production build bundles a build of the engine of its own, brought up to date here (clock-generator/ci/page-build.cjs)
  const page_build = command === 'build' ? buildForPage() : undefined
  const engine = page_build?.folder ?? dirname(createRequire(import.meta.url).resolve('clock-generator'))
  const engine_aliases = (page_build?.entries ?? []).map(({ name, file }) => ({ find: new RegExp(`^${name}$`), replacement: normalizePath(file) }))
  const plugins = [...(local_wasm_env ? [localCoreWasm(wasm_file)] : []), react(), gameDataPlugin(), uiBoundaries(), ...(process.env.VITEST ? [muiImports()] : [])]
  return {
  plugins,
  resolve: { alias: [...aliases, ...engine_aliases] },
  ...(local_wasm_env ? { server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), dirname(wasm_file)] } } } : {}),
  define: {
    ORDINARY_ENGINE_REVISION: JSON.stringify(revision('', true, wasm_file, engine)),
    KEPLER_ENGINE: JSON.stringify(revision('', enabled, wasm_file, engine)),
    KEPLER_PLANNING: JSON.stringify(revision('crafting/plan/', enabled, wasm_file, engine)),
    APP_VERSION: JSON.stringify(package_json.version),
    CHANGELOG_TEXT: JSON.stringify(changelog),
    PREVIEW_COMMIT: JSON.stringify(preview_commit),
  },
  optimizeDeps: {
    include: ['clock-generator/search-route', 'clock-generator/worker-engine', 'clock-generator/light'],
    force: true, // Force re-optimization after clock-generator changes
  },
  build: {
    // The oldest browsers the page supports: what Vite 7 built for by default. Written down, because each major version
    // of Vite raises its default, which would drop a browser without a word.
    target: ['chrome107', 'edge107', 'firefox104', 'safari16'],
  },
  test: {
    // Node by default; a component or hook test asks for a DOM with `// @vitest-environment happy-dom`
    provide: process.env.VITEST ? {
      maintainer_glossary: repositoryText('docs/maintainer/glossary.md'),
      fractional_loss: repositoryText('clock-generator-core/crates/core/tests/fixtures/fractional-loss.json'),
    } : undefined,
    setupFiles: ['src/test/setup.ts'],
    // a test may count the calls that the file made before it; Vitest would clear them before each test
    clearMocks: false,
    // no transformed files kept on disk: Vitest would not see that the folders or the game data a plugin here reads have changed
    fsModuleCache: false,
    sequence,
  },
  worker: {
    format: 'es',
    rolldownOptions: {
      output: {
        // The worker is one file. Split, the engine's chunk imports the code it shares with the worker from the
        // worker's own file, and WebKit (Safari, and every browser on iOS) loads that file a second time: its second
        // copy takes over the worker's messages and never answers them, so the page never starts.
        codeSplitting: false,
      },
    },
  },
  }
})
