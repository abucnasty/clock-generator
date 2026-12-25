import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { normalizePath, resolveConfig, type Alias, type ResolvedConfig } from 'vite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { aliasesOf } from './aliases'

const page = resolve(import.meta.dirname, '..')
const fileAt = (path: string | undefined) => (path && existsSync(path) ? normalizePath(realpathSync(path)) : undefined)

/** The file each side takes for each name, and only the names for which they take different files. */
async function differences(names: string[], options: ts.CompilerOptions, config: ResolvedConfig, importer: string) {
  const viteResolve = config.createResolver()
  const found = await Promise.all(names.map(async name => ({
    name,
    typescript: fileAt(ts.resolveModuleName(name, importer, options, ts.sys).resolvedModule?.resolvedFileName),
    vite: fileAt(await viteResolve(name, importer)),
  })))
  return { found, different: found.filter(({ typescript, vite }) => typescript !== vite) }
}

it('resolves every alias of the page to the same file in TypeScript and in Vite', async () => {
  const project = join(page, 'tsconfig.app.json')
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(project, ts.sys.readFile).config, ts.sys, page)
  const config = await resolveConfig({ root: page, configFile: join(page, 'vite.config.ts'), logLevel: 'error' }, 'serve')
  // a name with a star reaches every module below the folder, and not the folder itself
  const folders = Object.keys(options.paths!).filter(name => name.endsWith('/*')).map(name => name.slice(0, -2))
  const names = Object.entries(options.paths!).flatMap(([name, [target]]) => {
    if (!name.includes('*')) return [name]
    const files = readdirSync(resolve(page, dirname(target)), { recursive: true, encoding: 'utf8' }).filter(file => /(?<!\.d)\.tsx?$|\.json$/.test(file))
    expect(files, name).not.toEqual([])
    return files.map(file => name.replace('*', () => normalizePath(file).replace(/\.tsx?$/, '')))
  })
  const { found, different } = await differences([...names, ...folders], options, config, join(page, 'src/main.tsx'))
  expect(different).toEqual([])
  expect(found.filter(({ typescript }) => !typescript).map(({ name }) => name)).toEqual(folders)
})

let folder: string
beforeAll(() => {
  // `$&` and `$1` mean something in a replacement
  folder = join(mkdtempSync(join(tmpdir(), 'aliases-')), 'a$&b$1')
  for (const file of ['one/index', 'one/x', 'one/deep/x', 'two/x', 'two/deep/x', 'two/x.part', 'a.b', 'aXb']) {
    mkdirSync(dirname(join(folder, file)), { recursive: true })
    writeFileSync(join(folder, file + '.ts'), 'export {}')
  }
})
afterAll(() => { rmSync(dirname(folder), { recursive: true }) })

type Paths = Record<string, string[]>
async function compare(paths: Paths, names: string[], alias: Alias[] = aliasesOf({ paths }, folder)) {
  const { options } = ts.parseJsonConfigFileContent({ compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', paths } }, ts.sys, folder)
  const config = await resolveConfig({ root: folder, configFile: false, logLevel: 'silent', resolve: { alias } }, 'serve')
  const { found, different } = await differences(names, options, config, join(folder, 'main.ts'))
  return { different, files: found.map(({ typescript }) => typescript?.slice(realpathSync(folder).length + 1)) }
}

it.each<[string, Paths, string[], (string | undefined)[]]>([
  ['a folder, but not by its bare name', { '@/one/*': ['./one/*'] }, ['@/one/x', '@/one/deep/x', '@/one'], ['one/x.ts', 'one/deep/x.ts', undefined]],
  ['the longest name first', { '@/*': ['./two/*'], '@/deep/*': ['./one/*'] }, ['@/deep/x', '@/x'], ['one/x.ts', 'two/x.ts']],
  ['an exact name before a longer pattern', { '@/x*': ['./two/x*'], '@/x': ['./one/x.ts'] }, ['@/x', '@/x.part'], ['one/x.ts', 'two/x.part.ts']],
  ['characters of a regular expression', { '@/a.b': ['./a.b.ts'], '@(1)+/*': ['./one/*'] }, ['@/a.b', '@/aXb', '@(1)+/x'], ['a.b.ts', undefined, 'one/x.ts']],
  ['a star before the end', { '@/*/x': ['./*/deep/x'], '~*.js': ['./two/*.ts'] }, ['@/one/x', '~x.js', '~x'], ['one/deep/x.ts', 'two/x.ts', undefined]],
  ['a star in the name only', { '@/any/*': ['./one/x.ts'] }, ['@/any/y'], ['one/x.ts']],
])('reads as TypeScript does: %s', async (_, paths, names, files) => {
  expect(await compare(paths, names)).toEqual({ different: [], files })
})

it('sees an alias that Vite reads differently', async () => {
  const paths = { '@/*': ['./two/*'], '@/deep/*': ['./one/*'] }
  const { different } = await compare(paths, ['@/x', '@/deep/x'], aliasesOf({ paths }, folder).reverse())
  expect(different.map(({ name }) => name)).toEqual(['@/deep/x'])
})

it.each<[string, Paths]>([
  ['@/x → ./one/x, ./two/x: Vite takes one target', { '@/x': ['./one/x', './two/x'] }],
  ['@/x → : Vite takes one target', { '@/x': [] }],
  ['* → ./one/*: Vite would apply this name to file paths too', { '*': ['./one/*'] }],
  ['./x → ./one/x: Vite would apply this name to file paths too', { './x': ['./one/x'] }],
  ['@/*/* → ./one/*: Use one * in the name', { '@/*/*': ['./one/*'] }],
  ['@/* → ./*/*: Use one * in the name', { '@/*': ['./*/*'] }],
  ['@/x → ./one/*: Use one * in the name', { '@/x': ['./one/*'] }],
  ['@/* → ${configDir}/one/*: Vite does not know this variable', { '@/*': ['${configDir}/one/*'] }],
])('refuses a mapping that Vite cannot read: %s', (message, paths) => {
  expect(() => aliasesOf({ paths: { '@/fine/*': ['./one/*'], ...paths } }, folder)).toThrow('aliases: ' + message)
})

it('refuses baseUrl, which Vite does not read', () => {
  expect(() => aliasesOf({ paths: {}, baseUrl: './src' }, folder)).toThrow('aliases: Vite does not read baseUrl (./src)')
})
