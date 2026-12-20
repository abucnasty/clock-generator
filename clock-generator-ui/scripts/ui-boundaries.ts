import { fileURLToPath } from 'node:url'
import { normalizePath, type Plugin } from 'vite'

const root = normalizePath(fileURLToPath(new URL('../src/', import.meta.url)))
const storage = new Set(['hooks/browserStorage.ts', 'utils/resultsStore.ts', 'hooks/persistedConfigStorage.ts', 'hooks/usePersistedConfigForm.ts'])

// Lint checks individual imports, including types. Vite sees the runtime paths through intermediate modules.
export function uiBoundaries(): Plugin {
  return {
    name: 'ui-boundaries',
    apply: 'build',
    buildEnd(error) {
      if (error) return
      const graph = new Map<string, string[]>()
      const uses_react = new Set<string>()
      const local = (id: string) => id.startsWith(root)
      const name = (id: string) => id.slice(root.length)
      for (const id of this.getModuleIds()) {
        if (!local(id)) continue
        const info = this.getModuleInfo(id)!
        const imports = [...info.importedIds, ...info.dynamicallyImportedIds]
        if (imports.some(dep => dep.includes('/node_modules/react/'))) uses_react.add(name(id))
        graph.set(name(id), imports.filter(local).map(name))
      }
      if (!graph.has('main.tsx')) this.error('Cannot check UI dependencies without src/main.tsx')

      const visited = new Set<string>()
      const stack = new Set<string>()
      const visit = (file: string) => {
        if (stack.has(file)) this.error('UI import cycle: ' + [...stack, file].join(' → '))
        if (visited.has(file)) return
        visited.add(file)
        stack.add(file)
        for (const dependency of graph.get(file) ?? []) visit(dependency)
        stack.delete(file)
      }
      for (const file of graph.keys()) visit(file)

      const pure = new Set(['features/results/selection.ts', 'features/configuration/editor/index.ts'])
      for (const area of ['controls/', 'features/', ...pure]) {
        const seen = new Set<string>()
        const check = (file: string, path: string[]) => {
          if (seen.has(file)) return
          seen.add(file)
          const loads_host = pure.has(area) && (file.startsWith('worker/') || file.endsWith('.tsx') || uses_react.has(file))
          if (loads_host || file.startsWith('app/') || storage.has(file) || (area === 'controls/' && file.startsWith('features/'))) {
            this.error('UI dependency crosses a boundary: ' + [...path, file].join(' → '))
          }
          for (const dependency of graph.get(file) ?? []) check(dependency, [...path, file])
        }
        for (const file of graph.keys()) if (file.startsWith(area)) check(file, [])
      }
    },
  }
}
