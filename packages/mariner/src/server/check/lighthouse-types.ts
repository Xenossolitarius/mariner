import type { Parser } from '../link/specifiers'
import { type AppVersion, isReleaseVersion } from './compare'
import type { TypeProblem, TypeSkip } from './types'

/**
 * `sail check --types`' Lighthouse part: the beacons (`MarinerState`) and events (`MarinerEvents`) two apps both
 * declare must have types assignable both ways, in every pair of versions a page may run together. Each version's
 * declarations (`navigator-[hash].d.ts`, from `sail build --types`) hold the app's `declare global { interface
 * MarinerState … }` blocks; in the check each version's are its own (the blocks become an exported namespace,
 * `__MarinerGlobal`, so versions never merge into one global interface), and `lighthouse-check.ts` assigns each key's
 * type of one version to the other's, both ways, in the same TypeScript run as the imported names
 */

/** The interfaces Lighthouse types its keys with */
export type LighthouseInterface = 'MarinerState' | 'MarinerEvents'

const INTERFACES: LighthouseInterface[] = ['MarinerState', 'MarinerEvents']

/** What the global blocks of a version's declarations become: a namespace the check imports */
export const GLOBAL_NAMESPACE = '__MarinerGlobal'

/** A version's Lighthouse declarations: its declarations with the global blocks renamed, and the keys they declare */
export type LighthouseDeclarations = {
  /** The declarations, each top-level `declare global` an `export declare namespace __MarinerGlobal` */
  text: string
  /** The keys each interface declares, sorted */
  keys: Record<LighthouseInterface, string[]>
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }

/** The name of an interface member (`cart`, `'cart:add'`); null when computed */
const memberName = (member: Node) => {
  if (member.computed) return null
  const key = member.key as Node & { name?: string; value?: unknown }
  if (key.type === 'Identifier') return key.name ?? null
  return typeof key.value === 'string' ? key.value : null
}

/**
 * The Lighthouse keys a version's declarations declare (Rolldown's parser, as a declaration file), and its text with
 * the global blocks as a namespace of the module; null when it declares none (or does not parse)
 */
export const lighthouseDeclarationsOf = (parser: Parser, declarations: string): LighthouseDeclarations | null => {
  const { program, errors } = parser('navigator.d.ts', declarations)
  if (errors.length > 0) return null
  const keys: Record<LighthouseInterface, Set<string>> = { MarinerState: new Set(), MarinerEvents: new Set() }
  const edits: { start: number; end: number }[] = []
  for (const statement of program.body as unknown as Node[]) {
    if (statement.type !== 'TSModuleDeclaration' || statement.kind !== 'global') continue
    const body = statement.body as Node & { body: Node[] }
    edits.push({ start: statement.start, end: body.start })
    for (const declaration of body.body) {
      const name = (declaration.id as { name?: string } | undefined)?.name as LighthouseInterface
      if (declaration.type !== 'TSInterfaceDeclaration' || !INTERFACES.includes(name)) continue
      for (const member of (declaration.body as { body: Node[] }).body) {
        const key = memberName(member)
        if (key !== null) keys[name].add(key)
      }
    }
  }
  if (keys.MarinerState.size === 0 && keys.MarinerEvents.size === 0) return null
  let text = declarations
  for (const { start, end } of edits.reverse()) {
    text = `${text.slice(0, start)}export declare namespace ${GLOBAL_NAMESPACE} ${text.slice(end)}`
  }
  return { text, keys: { MarinerState: [...keys.MarinerState].sort(), MarinerEvents: [...keys.MarinerEvents].sort() } }
}

/** Two versions of different apps a page may run together, and the keys both declare */
export type LighthouseTypePair = {
  a: AppVersion
  b: AppVersion
  keys: Record<LighthouseInterface, string[]>
}

/**
 * The pairs to compare: versions of different apps, as `sail check` pairs them (not two deployed ones, not two
 * releases only an override runs), each with the keys both declare. A version that uses Lighthouse (its manifest
 * says so) without declarations is skipped (`no-declarations`)
 */
export const planLighthouseTypes = (parser: Parser, versions: AppVersion[]) => {
  const skipped: TypeSkip[] = []
  const declared: { version: AppVersion; declarations: LighthouseDeclarations }[] = []
  for (const version of versions) {
    if (!version.types) {
      if (version.lighthouse) {
        skipped.push({ app: version.app, version: version.version, origin: version.origin, reason: 'no-declarations' })
      }
      continue
    }
    const declarations = lighthouseDeclarationsOf(parser, version.types.declarations)
    if (declarations) declared.push({ version, declarations })
  }
  const pairs: (LighthouseTypePair & { declarations: [LighthouseDeclarations, LighthouseDeclarations] })[] = []
  declared.forEach((one, i) => {
    for (const other of declared.slice(i + 1)) {
      const [a, b] = [one.version, other.version]
      if (a.app === b.app || (a.origin === 'deployed' && b.origin === 'deployed')) continue
      if (isReleaseVersion(a.version) && isReleaseVersion(b.version)) continue
      const both = (name: LighthouseInterface) =>
        one.declarations.keys[name].filter((key) => other.declarations.keys[name].includes(key))
      const keys = { MarinerState: both('MarinerState'), MarinerEvents: both('MarinerEvents') }
      if (keys.MarinerState.length + keys.MarinerEvents.length === 0) continue
      pairs.push({ a, b, keys, declarations: [one.declarations, other.declarations] })
    }
  })
  return { pairs, skipped }
}

/** What a line of `lighthouse-check.ts` states: a key of one version assigned to the other's */
type LighthouseStatement = { pair: number; interface: LighthouseInterface; key: string }

/** The check's file, at the root of the temp project */
export const LIGHTHOUSE_CHECK_FILE = 'lighthouse-check.ts'

export type LighthouseCheckProject = {
  files: Map<string, string>
  /** `lighthouse-check.ts:{line}` → the statement there */
  statements: Map<string, LighthouseStatement>
  /** The app of each dir (`L{n}-{app}`): its declarations import packages from its install */
  dirs: Map<string, string>
}

/**
 * The temp project's Lighthouse part: a dir per app (`L{n}-{app}/`) with each of its versions' declarations as
 * {@link lighthouseDeclarationsOf} rewrites them (`state-{k}.d.ts`, identical ones once), and
 * `lighthouse-check.ts`, which assigns each key both declare, each way
 */
export const synthesizeLighthouseCheck = (pairs: ReturnType<typeof planLighthouseTypes>['pairs']) => {
  const files = new Map<string, string>()
  const statements = new Map<string, LighthouseStatement>()
  const dirs = new Map<string, string>()
  const header: string[] = [
    '// mariner-fe: sail check --types, the Lighthouse keys two apps both declare, assigned both ways',
  ]
  const body: { text: string; statement?: LighthouseStatement }[] = []
  const dirOf = new Map<string, string>()
  const modules = new Map<string, string>()
  const moduleOf = (app: string, declarations: LighthouseDeclarations) => {
    let dir = dirOf.get(app)
    if (!dir) {
      dir = `L${dirOf.size}-${app}`
      dirOf.set(app, dir)
      dirs.set(dir, app)
    }
    const key = `${dir}\n${declarations.text}`
    let name = modules.get(key)
    if (!name) {
      const n = [...files.keys()].filter((file) => file.startsWith(`${dir}/`)).length
      name = `G${modules.size}`
      modules.set(key, name)
      files.set(`${dir}/state-${n}.d.ts`, declarations.text)
      header.push(`import type * as ${name} from './${dir}/state-${n}'`)
      for (const face of INTERFACES) {
        if (declarations.keys[face].length > 0) {
          header.push(`type ${name}${face === 'MarinerState' ? 'S' : 'E'} = ${name}.${GLOBAL_NAMESPACE}.${face}`)
        }
      }
    }
    return name
  }
  pairs.forEach((pair, number) => {
    const a = moduleOf(pair.a.app, pair.declarations[0])
    const b = moduleOf(pair.b.app, pair.declarations[1])
    body.push({
      text: `// ${pair.a.app} (${pair.a.version}, ${pair.a.origin}) ↔ ${pair.b.app} (${pair.b.version}, ${pair.b.origin})`,
    })
    for (const face of INTERFACES) {
      const suffix = face === 'MarinerState' ? 'S' : 'E'
      pair.keys[face].forEach((key, n) => {
        const id = `${number}_${suffix}${n}`
        const member = (module: string) => `${module}${suffix}[${JSON.stringify(key)}]`
        const statement: LighthouseStatement = { pair: number, interface: face, key }
        body.push(
          { text: `declare const a${id}: ${member(a)}` },
          { text: `export const b${id}: ${member(b)} = a${id}`, statement },
          { text: `declare const c${id}: ${member(b)}` },
          { text: `export const d${id}: ${member(a)} = c${id}`, statement },
        )
      })
    }
  })
  body.forEach((line, index) => {
    if (line.statement) statements.set(`${LIGHTHOUSE_CHECK_FILE}:${header.length + index + 1}`, line.statement)
  })
  files.set(LIGHTHOUSE_CHECK_FILE, [...header, ...body.map((line) => line.text), ''].join('\n'))
  return { files, statements, dirs } satisfies LighthouseCheckProject
}

/** A message without the temp project's paths: `import("…/L0-app1/state-1")` → `import("navigator:app1")` */
const readable = (message: string, dirs: Map<string, string>) =>
  message.replace(
    /import\("[^"]*?\/(L\d+-[^/"]+)\/state-\d+"\)/g,
    (_, dir: string) => `import("navigator:${dirs.get(dir) ?? dir}")`,
  )

/** The problems the check's diagnostics say: one per pair and key (both ways failing is one problem) */
export const mapLighthouseDiagnostics = (
  pairs: LighthouseTypePair[],
  project: LighthouseCheckProject,
  diagnostics: { file: string; line: number; message: string }[],
) => {
  const problems: TypeProblem[] = []
  const seen = new Set<string>()
  for (const diagnostic of diagnostics) {
    const statement = project.statements.get(`${diagnostic.file}:${diagnostic.line}`)
    if (!statement) return null
    const said = `${statement.pair}:${statement.interface}:${statement.key}`
    if (seen.has(said)) continue
    seen.add(said)
    const { a, b } = pairs[statement.pair]
    problems.push({
      consumer: a.app,
      consumerVersion: a.version,
      consumerOrigin: a.origin,
      provider: b.app,
      providerVersion: b.version,
      providerOrigin: b.origin,
      name: statement.key,
      lighthouse: statement.interface,
      message: readable(diagnostic.message, project.dirs),
    })
  }
  return problems
}
