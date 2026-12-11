import fs from 'node:fs'
import path from 'node:path'
import { findInstalledPackage } from '../shared/packages'

/**
 * Which tool writes an app's declarations. `typescript`: rolldown-plugin-dts with the app's TypeScript (tsc on
 * 5/6, tsgo on 7), which sees a `.vue` file only through a `declare module '*.vue'` shim. The others run when
 * the navigator's declarations can come from `.vue` files: the app's own Vue-aware declaration emit
 * (`content-mappers`: TypeScript 7.1+ with `@vue/content-mapper` in the tsconfig, `tsc --runExternalCode`;
 * `golar`: `golar tsc` on TypeScript 7; `vue-tsc` on TypeScript 5/6), else `compiler-sfc`: each component's
 * props read with the app's `vue/compiler-sfc` into a TypeScript sidecar. `svelte-compiler`: a navigator whose
 * declarations can come from `.svelte` files, each component's `$props()` read with the app's `svelte/compiler`
 * into a sidecar (`svelte-declarations.ts`: TypeScript 7 has no Svelte-aware emit yet)
 */
export type DeclarationTool =
  | 'typescript'
  | 'content-mappers'
  | 'golar'
  | 'vue-tsc'
  | 'compiler-sfc'
  | 'svelte-compiler'

/** A package installed for the app: its dir, its version, and the file its `bin` names (when it has one) */
export type InstalledTool = { dir: string; version: string; bin?: string }

/** What decides the tool, read from the app's install (`emitterFacts`) */
export type EmitterFacts = {
  /** The navigator's declarations can come from `.vue` files (it imports them, or a file it imports does) */
  vue: boolean
  /** The app's TypeScript */
  typescript: InstalledTool | null
  /** The app's tsconfig (the nearest `tsconfig.json`): the Vue-aware emitters run with it */
  tsconfig: string | null
  /** `golar` installed for the app */
  golar: InstalledTool | null
  /** `@golar/vue` installed for the app (Golar reads `.vue` only with it) */
  golarVue: boolean
  /** A `golar.config.*` in the app's root (where `golar tsc` runs: it registers `@golar/vue`) */
  golarConfig: boolean
  vueTsc: InstalledTool | null
  /** The app's tsconfig has a content mapper for `.vue` (`contentMappers`, TypeScript 7.1+) */
  contentMappers: boolean
  /** The app's `vue/compiler-sfc` (its `vue` package's dir), for the fallback */
  compilerSfc: string | null
}

export type EmitterChoice<Tool extends DeclarationTool = DeclarationTool> = {
  tool: Tool
  /** Why a better tool did not run, and how to get it: what `sail generate` and `sail build --types` show */
  note?: string
}

const GOLAR_CONFIGS = [
  'golar.config.ts',
  'golar.config.mts',
  'golar.config.mjs',
  'golar.config.cts',
  'golar.config.cjs',
  'golar.config.js',
]

/** `major.minor` of a version (`7.1.0-beta` → [7, 1]) */
const majorMinor = (version: string): [number, number] => {
  const [major, minor] = version.split('.').map((part) => Number.parseInt(part, 10))
  return [Number.isFinite(major) ? major : 0, Number.isFinite(minor) ? minor : 0]
}

/** TypeScript 7 or later: the native compiler, without the JS API vue-tsc drives */
export const isNativeTypeScript = (version: string) => majorMinor(version)[0] >= 7

/** TypeScript 7.1 or later: content mappers (`contentMappers` in a tsconfig, `--runExternalCode`) */
export const hasContentMappers = (version: string) => {
  const [major, minor] = majorMinor(version)
  return major > 7 || (major === 7 && minor >= 1)
}

/** TypeScript takes `--noCheck` on the command line from 5.6 on */
export const takesNoCheck = (version: string) => {
  const [major, minor] = majorMinor(version)
  return major > 5 || (major === 5 && minor >= 6)
}

/**
 * The tool for an app's declarations. Without `.vue` files: TypeScript (through rolldown-plugin-dts). With
 * them, the app's own Vue-aware declaration emit, the official tools first: content mappers on TypeScript
 * 7.1+ when the tsconfig names one (what `tsc --runExternalCode` type-checks with), Golar on TypeScript 7
 * (`golar tsc --declaration`: `golar`, `@golar/vue` and a `golar.config.ts`), vue-tsc on TypeScript 5/6;
 * else `@vue/compiler-sfc`, with a note naming what to install. Without even that, the shim's types
 */
export const chooseEmitter = (facts: EmitterFacts): EmitterChoice<Exclude<DeclarationTool, 'svelte-compiler'>> => {
  if (!facts.vue) return { tool: 'typescript' }
  const version = facts.typescript?.version
  const native = version !== undefined && isNativeTypeScript(version)
  if (facts.tsconfig && version) {
    if (native && facts.contentMappers && hasContentMappers(version)) return { tool: 'content-mappers' }
    if (native && facts.golar && facts.golarVue && facts.golarConfig) return { tool: 'golar' }
    if (!native && facts.vueTsc) return { tool: 'vue-tsc' }
  }
  const missing = !version
    ? 'install typescript'
    : !facts.tsconfig
      ? 'add a tsconfig.json'
      : native
        ? !facts.golar || !facts.golarVue
          ? 'install golar and @golar/vue, with a golar.config.ts importing @golar/vue'
          : 'add a golar.config.ts importing @golar/vue'
        : 'install vue-tsc'
  if (facts.compilerSfc) {
    return {
      tool: 'compiler-sfc',
      note: `.vue props read with @vue/compiler-sfc (${missing} for Vue's own declarations)`,
    }
  }
  return { tool: 'typescript', note: `.vue files typed by their shim: vue is not installed for the app (${missing})` }
}

/** The installed package, and the file its `bin` names (`bin`, else the package's name) */
export const installedTool = (name: string, from: string, bin?: string): InstalledTool | null => {
  const found = findInstalledPackage(name, from)
  if (!found) return null
  const bins = found.packageJson.bin
  const file =
    typeof bins === 'string'
      ? bins
      : bins && typeof bins === 'object'
        ? (bins as Record<string, string>)[bin ?? name]
        : undefined
  return { dir: found.dir, version: found.version, ...(file && { bin: path.join(found.dir, file) }) }
}

/** The nearest `tsconfig.json` from the app's root up (as TypeScript and rolldown-plugin-dts find it) */
export const findTsconfig = (root: string): string | null => {
  let dir = path.resolve(root)
  while (true) {
    const file = path.join(dir, 'tsconfig.json')
    if (fs.existsSync(file)) return file
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** A tsconfig's text as JSON: comments and trailing commas (which tsconfig allows) dropped; null if it is not */
export const parseJsonc = (text: string): unknown => {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      const start = i
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++
      out += text.slice(start, i + 1)
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (char === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2)
      if (i === -1) break
      i++
    } else out += char
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
  } catch {
    return null
  }
}

/** Whether a tsconfig names a content mapper for `.vue` files (its own `contentMappers`, not an extended config's) */
export const mapsVueContent = (tsconfig: unknown) => {
  const mappers = (tsconfig as { contentMappers?: unknown } | null)?.contentMappers
  return (
    Array.isArray(mappers) &&
    mappers.some(
      (mapper) =>
        Array.isArray((mapper as { extensions?: unknown })?.extensions) &&
        (mapper as { extensions: unknown[] }).extensions.includes('.vue'),
    )
  )
}

/** The facts `chooseEmitter` decides on, from the app's install (packages found as Node finds them, from its root up) */
export const emitterFacts = (root: string, vue: boolean): EmitterFacts => {
  const tsconfig = findTsconfig(root)
  let contentMappers = false
  if (vue && tsconfig) {
    try {
      contentMappers = mapsVueContent(parseJsonc(fs.readFileSync(tsconfig, 'utf8')))
    } catch {
      // An unreadable tsconfig: no content mappers (the emitter reports the tsconfig)
    }
  }
  const vuePackage = vue ? findInstalledPackage('vue', root) : null
  return {
    vue,
    typescript: installedTool('typescript', root, 'tsc'),
    tsconfig,
    golar: vue ? installedTool('golar', root) : null,
    golarVue: vue && findInstalledPackage('@golar/vue', root) !== null,
    golarConfig: vue && GOLAR_CONFIGS.some((file) => fs.existsSync(path.join(root, file))),
    vueTsc: vue ? installedTool('vue-tsc', root) : null,
    contentMappers,
    compilerSfc: vuePackage && fs.existsSync(path.join(vuePackage.dir, 'compiler-sfc')) ? vuePackage.dir : null,
  }
}
