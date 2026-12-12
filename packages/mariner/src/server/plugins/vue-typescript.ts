import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type * as Experimental from 'rolldown/experimental'

const require = createRequire(import.meta.url)

/** `result()`, or undefined when it throws: Vue probes for files, so a path that is none is no error */
const attempt = <T>(result: () => T) => {
  try {
    return result()
  } catch {
    return undefined
  }
}

/**
 * The tsconfig a component belongs to, a project reference's too. One whose `include` names no extension covers
 * TypeScript's files alone: the component is asked for as the script it is to its tools (`App.vue.ts`) then
 */
const tsconfigOf = (file: string, { resolveTsconfig }: typeof Experimental) =>
  [file, `${file}.ts`]
    .map((name) => attempt(() => resolveTsconfig(name)?.tsconfigFilePaths[0]))
    .find((config) => config !== undefined)

/**
 * The file an import's types come from, as TypeScript finds it with `moduleResolution: "bundler"` (a package's types,
 * the tsconfig's `paths`), with Rolldown's resolver: one per question, so a file or a tsconfig added while `sail dev`
 * runs is found (well under a millisecond; Vue keeps what it found per file)
 */
const resolveTypes = (source: string, file: string) => {
  const rolldown = require('rolldown/experimental') as typeof Experimental
  const configFile = tsconfigOf(file, rolldown)
  const resolver = new rolldown.ResolverFactory({
    conditionNames: ['types', 'import'],
    ...(configFile && { tsconfig: { configFile } }),
  })
  const { path: found } = resolver.resolveDtsSync(file, source)
  // TypeScript's rules know no `.vue` file; Vue reads the types another component exports
  return found ?? (source.endsWith('.vue') ? resolver.sync(path.dirname(file), source).path : undefined)
}

/** What `@vue/compiler-sfc` uses of TypeScript 5's and 6's API to read an imported type */
export const typescriptForVue = {
  sys: {
    // A directory is none: `./types` is asked for as it is, before `./types.ts` and `./types/index.ts`
    fileExists: (file: string) => attempt(() => statSync(file).isFile()) ?? false,
    readFile: (file: string) => attempt(() => readFileSync(file, 'utf8')),
    realpath: (file: string) => attempt(() => realpathSync(file)) ?? file,
  },
  // None: the resolver reads the component's tsconfig itself
  findConfigFile: () => undefined,
  resolveModuleName: (source: string, file: string) => {
    const resolvedFileName = resolveTypes(source, file)
    return { resolvedModule: resolvedFileName === undefined ? undefined : { resolvedFileName } }
  },
}

/** As much of `vue/compiler-sfc` as this calls: 3.3 on has it, and Vue's own entry calls it the same way */
type Compiler = { registerTS?: (load: () => unknown) => void }

/**
 * Gives an app's `vue/compiler-sfc` the TypeScript it reads imported types with, on first use: the one Vue would load
 * itself while that one has the API (5, 6), else `typescriptForVue`. `script.fs` of the app's `vue()` still wins for
 * reading files. It must come before the first component compiles: Vue keeps the first TypeScript it loaded
 */
export const registerTypeScript = (compiler: Compiler | undefined, root: string) => {
  compiler?.registerTS?.(() => {
    const own = attempt(() => {
      const vue = createRequire(path.join(root, 'package.json')).resolve('vue/package.json')
      return createRequire(vue)('typescript') as { sys?: unknown }
    })
    return own?.sys ? own : typescriptForVue
  })
}
