import { resolve } from 'node:path'
import type { CompilerOptions } from 'typescript'
import { normalizePath } from 'vite'

const literally = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/**
 * Vite's aliases for the `paths` of a tsconfig in `folder`. TypeScript reads `paths` itself, so a mapping that Vite cannot
 * read the same way is refused.
 */
export function aliasesOf({ paths, baseUrl }: { paths: Record<string, string[]> } & Pick<CompilerOptions, 'baseUrl'>, folder: string) {
  if (baseUrl !== undefined) throw new Error(`aliases: Vite does not read baseUrl (${baseUrl}). Remove it and write each name in paths.`)
  const aliases = Object.entries(paths).map(([name, targets]) => {
    const refuse = (reason: string) => new Error(`aliases: ${name} → ${targets.join(', ')}: ${reason}`)
    if (targets.length !== 1) throw refuse('Vite takes one target for each name. Name exactly one.')
    // TypeScript never looks up a relative path in `paths`, Vite does.
    if (/^[*./]/.test(name)) throw refuse('Vite would apply this name to file paths too. Start it with a prefix such as @/.')
    const [target] = targets
    const [before, after, ...more] = name.split('*')
    const target_stars = target.split('*').length - 1
    if (more.length > 0 || target_stars > (after === undefined ? 0 : 1)) throw refuse('Use one * in the name at most, and in the target only when the name has one.')
    if (target.includes('${')) throw refuse('Vite does not know this variable. Write the path relative to the tsconfig.')
    return {
      length: after === undefined ? Infinity : before.length,
      find: new RegExp(after === undefined ? `^${literally(name)}$` : `^${literally(before)}(.*)${literally(after)}$`),
      // `$` has a meaning in a replacement, and a folder may have one in its name
      replacement: normalizePath(resolve(folder, target)).replaceAll('$', '$$$$').replace('*', '$1'),
    }
  })
  // TypeScript takes the exact name, then the longest text before the star. Vite takes the first that matches.
  return aliases.sort((a, b) => (a.length === b.length ? 0 : b.length - a.length)).map(({ find, replacement }) => ({ find, replacement }))
}
