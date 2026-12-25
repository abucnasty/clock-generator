import pure_entries from './pure-entries.json' with { type: 'json' }
import { fileURLToPath } from 'node:url'
import { normalizePath, type Plugin } from 'vite'

const root = normalizePath(fileURLToPath(new URL('../src/', import.meta.url)))
const { checked, direct_import } = pure_entries
const storage = new Set(['hooks/browserStorage.ts', 'utils/resultsStore.ts'])
// A package such as @mui/material or @xyflow/react loads React through node_modules, so the walk follows packages too.
const react = /\/node_modules\/react\//

// Lint checks individual imports, including types. Vite sees the runtime paths through intermediate modules.
export function uiBoundaries(): Plugin {
  return {
    name: 'ui-boundaries',
    apply: 'build',
    buildEnd(error) {
      if (error) return
      // Source files are named relative to src/; every other module keeps its full id.
      const name = (id: string) => (id.startsWith(root) ? id.slice(root.length) : id)
      const graph = new Map<string, string[]>()
      const sources = new Set<string>()
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id)!
        if (id.startsWith(root)) sources.add(name(id))
        graph.set(name(id), [...info.importedIds, ...info.dynamicallyImportedIds].map(name))
      }
      if (!graph.has('main.tsx')) this.error('Cannot check UI dependencies without src/main.tsx')
      // Lint lets every feature import these files, so they stay checked.
      for (const entry of direct_import) if (!checked.includes(entry)) this.error('Entry is imported directly but not checked: ' + entry + '. Add it to "checked" in scripts/pure-entries.json.')
      // An entry the build never loads is never checked here.
      for (const entry of checked) if (!graph.has(entry)) this.error('Pure entry is not in the build: ' + entry)

      const visited = new Set<string>()
      const stack = new Set<string>()
      const visit = (file: string) => {
        if (stack.has(file)) this.error('UI import cycle: ' + [...stack, file].join(' → '))
        if (visited.has(file)) return
        visited.add(file)
        stack.add(file)
        for (const dependency of graph.get(file) ?? []) if (sources.has(dependency)) visit(dependency)
        stack.delete(file)
      }
      for (const file of sources) visit(file)

      for (const area of ['controls/', 'features/', ...checked]) {
        const pure = checked.includes(area)
        const seen = new Set<string>()
        const check = (file: string, path: string[]) => {
          if (seen.has(file)) return
          seen.add(file)
          const loads_host = pure && (file.startsWith('worker/') || file.endsWith('.tsx') || react.test(file))
          if (loads_host || file.startsWith('app/') || storage.has(file) || (area === 'controls/' && (file.startsWith('features/') || file.startsWith('components/')))) {
            this.error('UI dependency crosses a boundary: ' + [...path, file].join(' → '))
          }
          for (const dependency of graph.get(file) ?? []) if (pure || sources.has(dependency)) check(dependency, [...path, file])
        }
        for (const file of sources) if (file.startsWith(area)) check(file, [])
      }
    },
  }
}
