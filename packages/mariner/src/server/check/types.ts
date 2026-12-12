import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadParser, type Parser } from '../link/specifiers'
import { type AppVersion, type CheckOrigin, isReleaseVersion } from './compare'
import { ALL_NAMES } from './imports'
import {
  LIGHTHOUSE_CHECK_FILE,
  type LighthouseInterface,
  mapLighthouseDiagnostics,
  planLighthouseTypes,
  synthesizeLighthouseCheck,
} from './lighthouse-types'
import { createTypeModules, readableModules, type TypeModules } from './type-modules'

/**
 * `sail check --types` and `sail build --types`'s `breaking-type` warning: a name an app imports from another
 * app, kept with another type. Each app built with `sail build --types` keeps its declarations
 * (`navigator-[hash].d.ts`) and the other apps' as its build saw them (`imports-[hash].d.ts`, what it was
 * built against, and the third apps' those take types from). A provider's version is compatible when the type of
 * each name a consumer imports is assignable to the type the consumer was built against (and, for a `navigator`,
 * when the props the consumer was built to pass are assignable to the props it takes now). TypeScript 7 has no compiler API: a temp
 * project states each comparison as an assignment, the workspace's TypeScript type-checks it, and each
 * diagnostic is mapped back by its line
 */

/** What a version's declarations are, read from its manifest's `types` */
export type VersionTypes = {
  /** The navigator's declarations (`navigator-[hash].d.ts`: a module) */
  declarations: string
  /**
   * What it was built against: each TypeScript app it imports, and each one its declarations or theirs name → its
   * `declare module 'navigator:{app}'` block
   */
  against: Record<string, string>
}

/**
 * A name an app imports whose type in a provider's version is not the one the app was built against; with
 * `lighthouse`, a Lighthouse key (`name`) two apps' versions (`consumer`, `provider`: the two) declare with types
 * not assignable to each other
 */
export type TypeProblem = {
  consumer: string
  consumerVersion: string
  consumerOrigin: CheckOrigin
  provider: string
  providerVersion: string
  providerOrigin: CheckOrigin
  name: string
  /** A `navigator`'s props: the props the consumer was built to pass are not the ones it takes now */
  props?: true
  /**
   * Only when methods are compared strictly: a method's parameters (TypeScript checks a method's parameters both ways,
   * so a narrower one passes the plain assignment); the name's type with every method as a function property, to a
   * depth of `STRICT_DEPTH`
   */
  methods?: true
  /** A Lighthouse beacon (`MarinerState`) or event (`MarinerEvents`) both declare, `name` its key */
  lighthouse?: LighthouseInterface
  /** TypeScript's message */
  message: string
}

/**
 * A comparison that could not be made. `no-declarations`: the version's manifest has none (a JavaScript app,
 * or built without `--types`); `not-built-against`: the consumer's build had no declarations of the provider
 * (a JavaScript app then, or its declarations failed); `not-declared`: the name is exported but not in the
 * declarations (of the provider's version, or the ones the consumer was built against); `not-followed`: the version's
 * declarations take types from an app (`provider`) its build kept none of (built before Mariner kept them, or that
 * app's declarations failed), so those types are `any` in the comparisons made
 */
export type TypeSkip = {
  app: string
  version: string
  origin: CheckOrigin
  reason: 'no-declarations' | 'not-built-against' | 'not-declared' | 'not-followed'
  provider?: string
  name?: string
}

export type TypeCheckReport = {
  /** The TypeScript that compared them */
  typescript: string
  /** Consumer and provider versions whose types were compared */
  checked: number
  /** Names compared */
  names: number
  problems: TypeProblem[]
  skipped: TypeSkip[]
  /** The Lighthouse keys two apps both declare: the pairs of versions and the keys compared. Absent: none */
  lighthouse?: { checked: number; keys: number }
}

/** A consumer's version and a provider's, the names to compare */
export type TypePair = {
  consumer: AppVersion
  provider: AppVersion
  names: string[]
  /** The names came from a namespace import (`*`): the ones the consumer's declarations lack are not compared */
  all: boolean
}

/**
 * The comparisons to make: every consumer version's imports against every version of the provider (as
 * `compareImports` pairs them: not two deployed ones, not two releases served only by an override), the
 * names the provider exports (a missing name is `sail check`'s import problem), or every name it exports for
 * a namespace import. What cannot be compared is skipped, once per version
 */
export const planTypeChecks = (versions: AppVersion[]) => {
  const byApp = new Map<string, AppVersion[]>()
  for (const version of versions) byApp.set(version.app, [...(byApp.get(version.app) ?? []), version])
  const pairs: TypePair[] = []
  const skipped: TypeSkip[] = []
  const said = new Set<string>()
  const skip = (version: AppVersion, reason: TypeSkip['reason'], provider?: string, name?: string) => {
    const key = JSON.stringify([version.app, version.version, version.origin, reason, provider, name])
    if (said.has(key)) return
    said.add(key)
    skipped.push({
      app: version.app,
      version: version.version,
      origin: version.origin,
      reason,
      ...(provider && { provider }),
      ...(name && { name }),
    })
  }
  for (const consumer of versions) {
    for (const [provider, imported] of Object.entries(consumer.imports ?? {})) {
      for (const target of byApp.get(provider) ?? []) {
        if (consumer.origin === 'deployed' && target.origin === 'deployed') continue
        if (isReleaseVersion(consumer.version) && isReleaseVersion(target.version)) continue
        const all = imported.includes(ALL_NAMES)
        const exported = new Set(target.exports)
        const names = [...new Set(all ? target.exports : imported.filter((name) => exported.has(name)))].sort()
        if (names.length === 0) continue
        if (!consumer.types) {
          skip(consumer, 'no-declarations')
          continue
        }
        if (!consumer.types.against[provider]) {
          skip(consumer, 'not-built-against', provider)
          continue
        }
        if (!target.types) {
          skip(target, 'no-declarations')
          continue
        }
        pairs.push({ consumer, provider: target, names, all })
      }
    }
  }
  return { pairs, skipped }
}

/**
 * What a line of the synthesized check states: `against` and `now` that the name is in the consumer's and the
 * provider's declarations (each line that reads it: TypeScript says it at every one), the others an assignment
 */
type Statement = {
  pair: number
  name: string
  kind: 'against' | 'now' | 'value' | 'props' | 'methods'
}

/**
 * How deep `__MarinerStrict` turns methods into function properties (the name's type, its members, theirs, …): deep
 * enough for a store's or a component's methods, shallow enough for a framework's types
 */
export const STRICT_DEPTH = 3

/**
 * A type with its methods as function properties (each parameter then compared one way only, `strictFunctionTypes`):
 * a callable's last signature (an overload's others, and a generic's type parameters, are lost: their parameters as
 * their constraints), its members, theirs, to `STRICT_DEPTH`; a construct signature left out
 */
const STRICT_TYPE = `type __MarinerStrict<T, D extends unknown[] = []> = D['length'] extends ${STRICT_DEPTH} ? T : T extends (...args: infer P) => infer R ? ((...args: { [K in keyof P]: __MarinerStrict<P[K], [...D, 0]> }) => __MarinerStrict<R, [...D, 0]>) & { [K in keyof T]: __MarinerStrict<T[K], [...D, 0]> } : T extends object ? { [K in keyof T]: __MarinerStrict<T[K], [...D, 0]> } : T`

/** The temp project: its files (relative to its dir) and what each line of each `check.ts` states */
export type TypeCheckProject = {
  files: Map<string, string>
  /** `{file}:{line}` → the statement there */
  statements: Map<string, Statement>
  /** The provider of each dir (`{n}-{app}`): its declarations import packages from its install */
  dirs: Map<string, string>
}

const CHECK_FILE = 'check.ts'

/** A property of a namespace's type, any name (`(typeof N0)["default"]`) */
const member = (namespace: string, name: string) => `(typeof ${namespace})[${JSON.stringify(name)}]`

/**
 * The temp project for the pairs: a dir per provider app, holding each of its versions' declarations
 * (`now-{n}.d.ts`), each block a consumer was built against, renamed to a module of its own
 * (`against-{n}.d.ts`), and `check.ts`, which per name probes both types and assigns the provider's to the
 * consumer's; then a dir per other app those take types from (`type-modules.ts`). Identical declarations are written
 * once
 */
export const synthesizeTypeCheck = (
  parser: Parser,
  pairs: TypePair[],
  modules: TypeModules = createTypeModules(parser),
): TypeCheckProject => {
  const { files, dirs } = modules
  const statements = new Map<string, Statement>()
  const providers = [...new Set(pairs.map((pair) => pair.provider.app))].sort()
  for (const provider of providers) modules.dirOf(provider)
  for (const provider of providers) {
    const dir = modules.dirOf(provider)
    const nows = new Map<string, string>()
    const againsts = new Map<string, string>()
    const imports: string[] = []
    const body: { text: string; statement?: Statement }[] = []
    /** The name `check.ts` imports a module by */
    const imported = (names: Map<string, string>, letter: 'N' | 'A', module: string) => {
      let name = names.get(module)
      if (!name) {
        name = `${letter}${names.size}`
        names.set(module, name)
        imports.push(`import type * as ${name} from '${module}'`)
      }
      return name
    }
    pairs.forEach((pair, number) => {
      if (pair.provider.app !== provider) return
      const now = imported(nows, 'N', `.${modules.now(pair.provider).slice(dir.length)}`)
      const against = imported(againsts, 'A', modules.against(pair.consumer, provider))
      body.push({
        text: `// ${pair.consumer.app} (${pair.consumer.version}, ${pair.consumer.origin}) → ${provider} (${pair.provider.version}, ${pair.provider.origin})`,
      })
      pair.names.forEach((name, n) => {
        const id = `${number}_${n}`
        const statement = (kind: Statement['kind']): Statement => ({ pair: number, name, kind })
        body.push(
          { text: `type a${id} = ${member(against, name)}`, statement: statement('against') },
          { text: `type n${id} = ${member(now, name)}`, statement: statement('now') },
          { text: `declare const v${id}: ${member(now, name)}`, statement: statement('now') },
          { text: `export const c${id}: ${member(against, name)} = v${id}`, statement: statement('value') },
        )
        // A navigator's methods take the props, which the props check compares one way already
        if (name !== 'navigator') {
          body.push(
            { text: `declare const s${id}: __MarinerStrict<${member(now, name)}>`, statement: statement('now') },
            {
              text: `export const t${id}: __MarinerStrict<${member(against, name)}> = s${id}`,
              statement: statement('methods'),
            },
          )
        }
        if (name === 'navigator') {
          body.push(
            { text: `declare const p${id}: __MarinerProps<${member(against, name)}>`, statement: statement('against') },
            {
              text: `export const q${id}: __MarinerProps<${member(now, name)}> = p${id}`,
              statement: statement('props'),
            },
          )
        }
      })
    })
    const header = [
      '// mariner-fe: sail check --types, each name a provider version exports assigned to what the consumer was built against',
      ...imports,
      'type __MarinerProps<N> = N extends { mount(target: any, props?: infer P): any } ? P : never',
      STRICT_TYPE,
    ]
    const file = `${dir}/${CHECK_FILE}`
    body.forEach((line, index) => {
      if (line.statement) statements.set(`${file}:${header.length + index + 1}`, line.statement)
    })
    files.set(file, [...header, ...body.map((line) => line.text), ''].join('\n'))
  }
  return { files, statements, dirs }
}

export type Diagnostic = { file: string; line: number; column: number; code: string; message: string }

/**
 * `tsc --pretty false`'s diagnostics: `file(line,col): error TS2322: message`, the elaboration on the lines
 * after it (indented), joined
 */
export const parseDiagnostics = (output: string): Diagnostic[] => {
  const diagnostics: Diagnostic[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line)
    if (match) {
      diagnostics.push({
        file: match[1].split(path.sep).join('/'),
        line: Number(match[2]),
        column: Number(match[3]),
        code: match[4],
        message: match[5],
      })
    } else if (/^\s+\S/.test(line) && diagnostics.length > 0) {
      diagnostics[diagnostics.length - 1].message += `\n${line.trim()}`
    }
  }
  return diagnostics
}

/** Raised when TypeScript's output is not what the check expects (a diagnostic of no statement, no output) */
export class TypeCheckError extends Error {}

/** The problems and skips the diagnostics say, mapped back to each pair and name by their line */
export const mapDiagnostics = (pairs: TypePair[], project: TypeCheckProject, diagnostics: Diagnostic[]) => {
  const problems: TypeProblem[] = []
  const skipped: TypeSkip[] = []
  const failedProbes = new Set<string>()
  const located = diagnostics.map((diagnostic) => {
    const statement = project.statements.get(`${diagnostic.file}:${diagnostic.line}`)
    if (!statement) {
      throw new TypeCheckError(
        `TypeScript reported what sail check did not ask: ${diagnostic.file}(${diagnostic.line},${diagnostic.column}): ${diagnostic.code}: ${diagnostic.message}`,
      )
    }
    return { diagnostic, statement }
  })
  // A name missing from either side's declarations: nothing to compare (the probe's error says so)
  for (const { statement } of located) {
    if (statement.kind !== 'against' && statement.kind !== 'now') continue
    const key = `${statement.pair}:${statement.name}`
    if (failedProbes.has(key)) continue
    failedProbes.add(key)
    const pair = pairs[statement.pair]
    // A namespace import's names the consumer's declarations lack: it could not have used them
    if (statement.kind === 'against' && pair.all) continue
    const version = statement.kind === 'now' ? pair.provider : pair.consumer
    skipped.push({
      app: version.app,
      version: version.version,
      origin: version.origin,
      reason: 'not-declared',
      provider: pair.provider.app,
      name: statement.name,
    })
  }
  // A name whose plain assignment failed: its strict one says the same again
  const failedValues = new Set<string>()
  for (const { statement } of located) {
    if (statement.kind === 'value') failedValues.add(`${statement.pair}:${statement.name}`)
  }
  for (const { diagnostic, statement } of located) {
    if (statement.kind !== 'value' && statement.kind !== 'props' && statement.kind !== 'methods') continue
    if (failedProbes.has(`${statement.pair}:${statement.name}`)) continue
    if (statement.kind === 'methods' && failedValues.has(`${statement.pair}:${statement.name}`)) continue
    const pair = pairs[statement.pair]
    problems.push({
      consumer: pair.consumer.app,
      consumerVersion: pair.consumer.version,
      consumerOrigin: pair.consumer.origin,
      provider: pair.provider.app,
      providerVersion: pair.provider.version,
      providerOrigin: pair.provider.origin,
      name: statement.name,
      ...(statement.kind === 'props' && { props: true as const }),
      ...(statement.kind === 'methods' && { methods: true as const }),
      message: readableModules(diagnostic.message, project.dirs),
    })
  }
  return { problems, skipped }
}

/** The TypeScript the check runs: the workspace's `tsc` (5 or 6), or its native one (7) */
export type CheckTypeScript = { bin: string; version: string }

export type CheckTypesOptions = {
  typescript: CheckTypeScript
  /** The app's root in the workspace (its declarations import packages from its install), when it has one */
  appRoot: (app: string) => string | undefined
  /** Where packages are found for an app the workspace does not have (default: the working directory) */
  cwd?: string
}

/** The nearest `node_modules` from a dir up */
const nearestNodeModules = (from: string) => {
  let dir = path.resolve(from)
  while (true) {
    const modules = path.join(dir, 'node_modules')
    if (existsSync(modules)) return modules
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

const runTsc = (typescript: CheckTypeScript, cwd: string) =>
  new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [typescript.bin, '-p', 'tsconfig.json', '--pretty', 'false'], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, output }))
  })

/**
 * Compares the types of what each version imports with what the provider's versions declare (see
 * `planTypeChecks`), in one run of the workspace's TypeScript over a temp project (removed after). Each
 * provider's dir links its app's `node_modules`, so the declarations' package imports (vue, pinia,
 * mariner-fe/navigator) resolve as they did for the app. `navigator:*` imports inside a version's declarations are the
 * declarations its build kept of those apps (`type-modules.ts`); an app it kept none of (a JavaScript app, an older
 * build) resolves to nothing: `any`
 */
export const checkTypes = async (versions: AppVersion[], options: CheckTypesOptions): Promise<TypeCheckReport> => {
  const { pairs, skipped } = planTypeChecks(versions)
  const parser = await loadParser()
  const lighthouse = planLighthouseTypes(parser, versions)
  const modules = createTypeModules(parser, new Set(versions.filter(({ types }) => types).map(({ app }) => app)))
  const lighthouseKeys = lighthouse.pairs.reduce(
    (sum, pair) => sum + pair.keys.MarinerState.length + pair.keys.MarinerEvents.length,
    0,
  )
  const said = new Set<string>()
  const report = (found: Pick<TypeCheckReport, 'problems' | 'skipped'>): TypeCheckReport => ({
    typescript: options.typescript.version,
    checked: pairs.length,
    names: pairs.reduce((sum, pair) => sum + pair.names.length, 0),
    problems: found.problems,
    // A version without declarations is said once, whatever skipped it
    skipped: [...skipped, ...lighthouse.skipped, ...modules.skipped, ...found.skipped].filter((skip) => {
      const key = JSON.stringify(skip)
      return !said.has(key) && !!said.add(key)
    }),
    ...(lighthouse.pairs.length > 0 && { lighthouse: { checked: lighthouse.pairs.length, keys: lighthouseKeys } }),
  })
  if (pairs.length === 0 && lighthouse.pairs.length === 0) return report({ problems: [], skipped: [] })

  const project = synthesizeTypeCheck(parser, pairs, modules)
  const lighthouseProject = synthesizeLighthouseCheck(parser, lighthouse.pairs, modules)
  const dirs = new Map([...modules.dirs, ...lighthouseProject.dirs])
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mariner-check-')))
  try {
    for (const [file, content] of [...modules.files, ...(lighthouse.pairs.length > 0 ? lighthouseProject.files : [])]) {
      await fs.mkdir(path.dirname(path.join(tmp, file)), { recursive: true })
      await fs.writeFile(path.join(tmp, file), content)
    }
    for (const [dir, app] of dirs) {
      const modules = nearestNodeModules(options.appRoot(app) ?? options.cwd ?? process.cwd())
      if (modules) await fs.symlink(modules, path.join(tmp, dir, 'node_modules'), 'junction')
    }
    const tsconfig = {
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        types: [],
      },
      files: [
        ...[...modules.files.keys()].filter(
          (file) => file.endsWith(`/${CHECK_FILE}`) || /\/against-\d+\.d\.ts$/.test(file),
        ),
        ...(lighthouse.pairs.length > 0 ? [LIGHTHOUSE_CHECK_FILE] : []),
      ],
    }
    await fs.writeFile(path.join(tmp, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))
    const { code, output } = await runTsc(options.typescript, tmp)
    const diagnostics = parseDiagnostics(output)
    if (code !== 0 && diagnostics.length === 0) {
      throw new TypeCheckError(
        `TypeScript ${options.typescript.version} could not check the types (exit code ${code}): ${output.trim()}`,
      )
    }
    const ofLighthouse = diagnostics.filter((diagnostic) => diagnostic.file === LIGHTHOUSE_CHECK_FILE)
    const found = mapDiagnostics(
      pairs,
      project,
      diagnostics.filter((diagnostic) => diagnostic.file !== LIGHTHOUSE_CHECK_FILE),
    )
    const lighthouseProblems = mapLighthouseDiagnostics(lighthouse.pairs, { ...lighthouseProject, dirs }, ofLighthouse)
    if (!lighthouseProblems) {
      const [first] = ofLighthouse
      throw new TypeCheckError(
        `TypeScript reported what sail check did not ask: ${first.file}(${first.line},${first.column}): ${first.code}: ${first.message}`,
      )
    }
    return report({ problems: [...found.problems, ...lighthouseProblems], skipped: found.skipped })
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}
