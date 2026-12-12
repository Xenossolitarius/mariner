import { NAVIGATOR_MODULE_PREFIX } from '../../constants'
import { moduleBlock } from '../generate-types/combine'
import type { Parser } from '../link/specifiers'
import type { AppVersion } from './compare'
import { appsNamed, type Declarations, readDeclarations, rewriteDeclarations } from './declarations'
import type { TypeSkip } from './types'

/**
 * The modules of `sail check --types`' temp project, its imports' part and its Lighthouse part alike. A version's types
 * are the ones its own build saw: `navigator:{app}` inside a version's declarations is that version's copy of the other
 * app's (`imports-[hash].d.ts`), never what the other app declares now, so a type a provider takes from a third app is
 * compared as each side was built with it
 */

/** What the modules a build was made against are named by in the temp project: `mariner-check:{dir}/against-{n}` */
export const AGAINST_MODULE = 'mariner-check:'

export type TypeModules = {
  /** The files (relative to the temp project): a dir per app, identical modules once */
  files: Map<string, string>
  /** The app of each dir (`{n}-{app}`): its declarations import packages from its install */
  dirs: Map<string, string>
  /** An app's dir, made the first time it is asked for */
  dirOf: (app: string) => string
  /** A version's own declarations: the file, without its extension (`0-shared/now-0`) */
  now: (version: AppVersion) => string
  /** Another app's declarations as a version's build saw them: the module's name (`mariner-check:0-shared/against-0`) */
  against: (version: AppVersion, app: string) => string
  /** Declarations of a version as the check compares them, the apps they name resolved in that version */
  rewrite: (version: AppVersion, text: string) => string
  /** The versions whose declarations name an app their build kept no declarations of (`not-followed`) */
  skipped: TypeSkip[]
}

/** `known`: the apps that have declarations in some version of the check (naming any other app is nothing to say) */
export const createTypeModules = (parser: Parser, known: ReadonlySet<string> = new Set()): TypeModules => {
  const files = new Map<string, string>()
  const dirs = new Map<string, string>()
  const skipped: TypeSkip[] = []
  const said = new Set<string>()
  const dirByApp = new Map<string, string>()
  const read = new Map<string, Declarations>()
  const nows = new Map<string, string>()
  const againsts = new Map<string, string>()
  const counts = new Map<string, number>()

  const declarationsOf = (text: string) => {
    let found = read.get(text)
    if (!found) read.set(text, (found = readDeclarations(parser, text)))
    return found
  }
  const dirOf = (app: string) => {
    let dir = dirByApp.get(app)
    if (!dir) {
      dir = `${dirByApp.size}-${app}`
      dirByApp.set(app, dir)
      dirs.set(dir, app)
    }
    return dir
  }
  /** The next file of a kind in an app's dir: `0-shared/against-1` */
  const nextFile = (app: string, kind: 'now' | 'against') => {
    const prefix = `${dirOf(app)}/${kind}-`
    const n = counts.get(prefix) ?? 0
    counts.set(prefix, n + 1)
    return `${prefix}${n}`
  }

  /** An app's block in a version: its own declarations, or what its build kept of another app's */
  const blockOf = (version: AppVersion, app: string): string | undefined =>
    app === version.app ? moduleBlock(app, version.types!.declarations) : version.types!.against[app]

  const unfollowed = (version: AppVersion, app: string) => {
    const key = JSON.stringify([version.app, version.version, version.origin, app])
    if (!known.has(app) || said.has(key)) return
    said.add(key)
    const { app: name, version: id, origin } = version
    skipped.push({ app: name, version: id, origin, reason: 'not-followed', provider: app })
  }

  /** The blocks an app's reaches in a version, itself included, by app: what makes two modules the same */
  const closureOf = (version: AppVersion, app: string) => {
    const blocks = new Map<string, string>()
    const visit = (name: string) => {
      const block = blocks.has(name) ? undefined : blockOf(version, name)
      if (block === undefined) return
      blocks.set(name, block)
      for (const named of appsNamed(declarationsOf(block))) visit(named)
    }
    visit(app)
    return [...blocks].sort(([a], [b]) => (a < b ? -1 : 1))
  }

  const against = (version: AppVersion, app: string) => {
    const key = JSON.stringify([app, closureOf(version, app)])
    let module = againsts.get(key)
    if (!module) {
      const file = nextFile(app, 'against')
      module = `${AGAINST_MODULE}${file}`
      // Named before its text is read: two apps may name each other
      againsts.set(key, module)
      const text = rewrite(version, blockOf(version, app)!)
      files.set(`${file}.d.ts`, text.replace(/^declare module '[^']*' \{/, `declare module '${module}' {`))
    }
    return module
  }

  const rewrite = (version: AppVersion, text: string): string =>
    rewriteDeclarations(text, declarationsOf(text), (app) => {
      if (blockOf(version, app) !== undefined) return against(version, app)
      unfollowed(version, app)
      return null
    })

  const now = (version: AppVersion) => {
    const text = rewrite(version, version.types!.declarations)
    const key = `${version.app}\n${text}`
    let file = nows.get(key)
    if (!file) {
      file = nextFile(version.app, 'now')
      nows.set(key, file)
      files.set(`${file}.d.ts`, text)
    }
    return file
  }

  return { files, dirs, dirOf, now, against, rewrite, skipped }
}

/** A message without the temp project's paths: `import("…/0-shared/now-1")` → `import("navigator:shared")` */
export const readableModules = (message: string, dirs: ReadonlyMap<string, string>) =>
  message.replace(
    new RegExp(`import\\("(?:[^"]*/|${AGAINST_MODULE})(L?\\d+-[^/"]+)/(?:now|against|state)-\\d+"\\)`, 'g'),
    (_, dir: string) => `import("${NAVIGATOR_MODULE_PREFIX}${dirs.get(dir) ?? dir}")`,
  )
