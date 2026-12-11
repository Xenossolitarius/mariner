import fs from 'node:fs'
import path from 'node:path'

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs']

/**
 * Script files and Vue and Svelte components: what a navigator's declarations can come from (`.vue` and `.svelte`
 * props: type generation reads them)
 */
const SCRIPT_FILE = /\.(?:[cm]?tsx?|[cm]?jsx?|vue|svelte)$/

/** A Vue single-file component */
export const isVueFile = (file: string) => file.endsWith('.vue')

/** A Svelte component */
export const isSvelteFile = (file: string) => file.endsWith('.svelte')

/** The source file a relative import names (`./src` → `./src/index.ts`), or undefined */
export const resolveSource = (from: string, specifier: string) => {
  const base = path.resolve(path.dirname(from), specifier)
  const stem = base.replace(/\.[cm]?jsx?$/, '')
  return [
    base,
    ...SOURCE_EXTENSIONS.map((extension) => stem + extension),
    ...SOURCE_EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
  ].find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile())
}

/** `from './x'` (imports and re-exports, type-only ones too), `import './x'` and `import('./x')` */
const SPECIFIERS = [
  /\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
]

/**
 * The files an app's declarations can come from: its navigator and the script files and `.vue` components it
 * imports through relative imports, followed (a component's imports too). Type generation keeps every other
 * import an import (packages, `navigator:*`, path aliases), so they are the files whose changes can change the
 * declarations. A text scan: a commented-out import counts too, which only means one generation too many. At
 * most `limit` files
 */
export const declarationSources = (entry: string, limit = 500): string[] => {
  const found = new Set([path.normalize(entry)])
  for (const file of found) {
    if (found.size >= limit) break
    let source: string
    try {
      source = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const pattern of SPECIFIERS) {
      for (const [, specifier] of source.matchAll(pattern)) {
        if (!specifier.startsWith('.')) continue
        const resolved = resolveSource(file, specifier)
        if (resolved && SCRIPT_FILE.test(resolved)) found.add(path.normalize(resolved))
      }
    }
  }
  return [...found]
}
