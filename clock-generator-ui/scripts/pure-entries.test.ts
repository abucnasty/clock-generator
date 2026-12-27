import { ESLint, type Linter } from 'eslint'
import { resolve } from 'node:path'
import ts from 'typescript'
import { normalizePath, type Rollup } from 'vite'
import { beforeEach, expect, it, vi } from 'vitest'
import type pure_entries from './pure-entries.json'

const page = resolve(import.meta.dirname, '..')
const source = normalizePath(resolve(page, 'src')) + '/'
const only_checked = 'features/results/recommendedClock.ts'
const both = 'features/results/selection.ts'
const lists = vi.hoisted(() => ({ checked: [] as string[], direct_import: [] as string[] }))
vi.mock('./pure-entries.json', () => ({ default: lists }))
beforeEach(() => { Object.assign(lists, { checked: [both, only_checked], direct_import: [both] }) })

/** The error that ends a build whose modules import these files, or none. */
async function buildError(graph: Record<string, string[]>) {
  vi.resetModules()
  const { uiBoundaries } = await import('./ui-boundaries')
  const modules = new Map(Object.entries({ 'main.tsx': [both, only_checked], [both]: [], [only_checked]: [], ...graph }).map(([file, imports]) => [source + file, imports.map(name => source + name)]))
  const context = {
    getModuleIds: () => modules.keys(),
    getModuleInfo: (id: string) => ({ importedIds: modules.get(id) ?? [], dynamicallyImportedIds: [] }),
    error: (message: string) => { throw new Error(message) },
  }
  const end = uiBoundaries().buildEnd as (this: Rollup.PluginContext) => void
  try { end.call(context as unknown as Rollup.PluginContext) } catch (error) { return (error as Error).message }
}

it('checks and opens the same four files', async () => {
  const actual = await vi.importActual<{ default: typeof pure_entries }>('./pure-entries.json')
  const files = ['features/configuration/build/savedBuild.ts', 'features/configuration/editor/index.ts', both, 'features/results/storage/keptResults.ts']
  expect(actual.default).toEqual({ checked: files, direct_import: files })
})

it('checks a file that may not be imported directly', async () => {
  expect(await buildError({})).toBeUndefined()
  expect(await buildError({ [only_checked]: ['utils/a.ts'], 'utils/a.ts': ['controls/Screen.tsx'], 'controls/Screen.tsx': [] }))
    .toBe(`UI dependency crosses a boundary: ${only_checked} → utils/a.ts → controls/Screen.tsx`)
})

it('refuses to open a file that is not checked', async () => {
  lists.checked = [both]
  lists.direct_import = [both, only_checked]
  expect(await buildError({})).toBe(`Entry is imported directly but not checked: ${only_checked}. Add it to "checked" in scripts/pure-entries.json.`)
})

it('refuses an import from another feature of a file that is only checked', async () => {
  // the rule reads the symbols of the imports, so the config is the one of the types run
  vi.stubEnv('npm_lifecycle_event', 'lint:types')
  vi.resetModules()
  const { default: config } = await vi.importActual<{ default: Linter.Config[] }>('../eslint.config.js')
  vi.unstubAllEnvs()
  const code = [only_checked, both].map(file => `export type * from '../${file.replace(/^features\/|\.ts$/g, '')}'`).join('\n')
  const linted = async (importer: string) => {
    const file = source + importer
    // Only the paths matter to the rule: the imported files are read as empty modules, which spares loading the whole page.
    const options: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noLib: true, types: [] }
    const host = ts.createCompilerHost(options)
    host.getSourceFile = (name, target) => ts.createSourceFile(name, normalizePath(name) === file ? code : 'export {}', target, true)
    const parser_options = { projectService: false, programs: [ts.createProgram([file], options, host)] }
    const eslint = new ESLint({
      cwd: page, overrideConfigFile: true, ruleFilter: ({ ruleId }) => ruleId === 'standard/feature-entry',
      overrideConfig: [...config, { files: ['**/*.ts'], languageOptions: { parserOptions: parser_options } }],
    })
    return (await eslint.lintText(code, { filePath: file }))[0].messages.map(({ line, message }) => ({ line, message }))
  }
  expect(await linted('features/generation/index.ts')).toEqual([{ line: 1, message: 'Import through the results feature entry.' }])
  expect(await linted('features/results/index.ts')).toEqual([])
})
