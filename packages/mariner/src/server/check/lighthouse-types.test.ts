import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { moduleBlock } from '../generate-types/combine'
import { installedTool } from '../generate-types/emitter'
import type { LighthouseUsage } from '../lighthouse/usage'
import { loadParser, type Parser } from '../link/specifiers'
import type { AppVersion } from './compare'
import {
  GLOBAL_NAMESPACE,
  LIGHTHOUSE_CHECK_FILE,
  lighthouseDeclarationsOf,
  mapLighthouseDiagnostics,
  planLighthouseTypes,
  synthesizeLighthouseCheck,
} from './lighthouse-types'
import { checkTypes } from './types'

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

/** Declarations as `sail build --types` writes them: the navigator, then the app's global blocks */
const declarations = (state: string, events = '') =>
  [
    "import type { Ref } from 'vue'",
    'export declare const navigator: { mount(target: string | Element): { unmount(): void } };',
    'declare global {',
    `  interface MarinerState {\n${state}\n  }`,
    ...(events ? [`  interface MarinerEvents {\n${events}\n  }`] : []),
    '}',
    'export {};',
  ].join('\n')

const usage: LighthouseUsage = { defines: [], reads: [], calls: [], emits: [], listens: [] }

const version = (app: string, text: string | null, extra: Partial<AppVersion> = {}): AppVersion => ({
  app,
  version: 'live',
  origin: 'dist',
  exports: ['navigator'],
  lighthouse: usage,
  ...(text !== null && { types: { declarations: text, against: {} } }),
  ...extra,
})

describe('lighthouseDeclarationsOf', () => {
  it('reads the keys of the global MarinerState and MarinerEvents, and makes the blocks a namespace of the module', () => {
    const text = [
      declarations("    cart: { items: string[] }\n    'user-name': string", "    'cart:add': { id: number }"),
      'declare global {\n  interface Window { other: string }\n  interface MarinerState { theme: Ref<string> }\n}',
      'interface MarinerState { local: number }',
    ].join('\n')
    const found = lighthouseDeclarationsOf(parser, text)!
    expect(found.keys).toEqual({ MarinerState: ['cart', 'theme', 'user-name'], MarinerEvents: ['cart:add'] })
    expect(found.text).not.toContain('declare global')
    expect(found.text.match(new RegExp(`export declare namespace ${GLOBAL_NAMESPACE} \\{`, 'g'))).toHaveLength(2)
    expect(found.text).toContain("import type { Ref } from 'vue'")
  })

  it('nothing when no key is declared, or the text does not parse', () => {
    expect(lighthouseDeclarationsOf(parser, 'export declare const x: number;')).toBeNull()
    expect(lighthouseDeclarationsOf(parser, 'declare global { interface Window { x: 1 } }\nexport {}')).toBeNull()
    expect(lighthouseDeclarationsOf(parser, declarations('    cart: {'))).toBeNull()
  })
})

describe('planLighthouseTypes', () => {
  it('pairs versions of different apps that declare a key both, with the keys both declare', () => {
    const { pairs, skipped } = planLighthouseTypes(parser, [
      version('app1', declarations('    cart: string[]\n    user: string', "    'cart:add': number")),
      version('app2', declarations('    cart: number[]', "    'cart:add': number")),
      version('app3', declarations('    other: string')),
      version('app1', declarations('    cart: string[]'), { version: 'canary 20261206-101500-3fa94c1e' }),
      // A JavaScript app (no declarations) that uses Lighthouse is said; one that does not is not
      version('js-app', null),
      version('plain', null, { lighthouse: undefined }),
    ])
    expect(pairs.map(({ a, b, keys }) => [a.app, b.app, b.version, keys])).toEqual([
      ['app1', 'app2', 'live', { MarinerState: ['cart'], MarinerEvents: ['cart:add'] }],
      ['app2', 'app1', 'canary 20261206-101500-3fa94c1e', { MarinerState: ['cart'], MarinerEvents: [] }],
    ])
    expect(skipped).toEqual([{ app: 'js-app', version: 'live', origin: 'dist', reason: 'no-declarations' }])
  })

  it('never pairs two deployed versions, nor two releases only an override runs', () => {
    const state = declarations('    cart: string[]')
    expect(
      planLighthouseTypes(parser, [
        version('app1', state, { origin: 'deployed' }),
        version('app2', state, { origin: 'deployed' }),
        version('app3', state, { version: 'release 20261206-101500-3fa94c1e' }),
        version('app4', state, { version: 'release 20261206-111500-3fa94c1e' }),
      ]).pairs.map(({ a, b }) => `${a.app}-${b.app}`),
    ).toEqual(['app1-app3', 'app1-app4', 'app2-app3', 'app2-app4'])
  })
})

describe('synthesizeLighthouseCheck and mapLighthouseDiagnostics', () => {
  const plan = () =>
    planLighthouseTypes(parser, [
      version('app1', declarations('    cart: string[]', "    'cart:add': number")),
      version('app2', declarations('    cart: number[]', "    'cart:add': number")),
      version('app2', declarations('    cart: number[]', "    'cart:add': number"), {
        version: 'canary 20261206-101500-3fa94c1e',
      }),
    ]).pairs

  it("a dir per app with each version's declarations once, and each key assigned both ways", () => {
    const project = synthesizeLighthouseCheck(parser, plan())
    // app2's canary has the same declarations as its live version: one file
    expect([...project.files.keys()].sort()).toEqual([
      'L0-app1/state-0.d.ts',
      'L1-app2/state-0.d.ts',
      LIGHTHOUSE_CHECK_FILE,
    ])
    expect([...project.dirs]).toEqual([
      ['L0-app1', 'app1'],
      ['L1-app2', 'app2'],
    ])
    const check = project.files.get(LIGHTHOUSE_CHECK_FILE)!
    expect(check).toContain("import type * as G0 from './L0-app1/state-0'")
    expect(check).toContain(`type G1S = G1.${GLOBAL_NAMESPACE}.MarinerState`)
    expect(check).toContain('export const b0_S0: G1S["cart"] = a0_S0')
    expect(check).toContain('export const d0_E0: G0E["cart:add"] = c0_E0')
    // Two pairs, two keys each, both ways
    expect(project.statements.size).toBe(8)
    const lines = check.split('\n')
    for (const [where, statement] of project.statements) {
      const line = lines[Number(where.split(':')[1]) - 1]
      expect(line).toMatch(/^export const [bd]\d+_[SE]\d+: G\d[SE]\[/)
      expect(line).toContain(JSON.stringify(statement.key))
    }
  })

  it('one problem per pair and key (both ways failing is one), paths named by the app; an unasked line is null', () => {
    const pairs = plan()
    const project = synthesizeLighthouseCheck(parser, pairs)
    const where = [...project.statements].filter(([, statement]) => statement.key === 'cart')
    const diagnostics = where.map(([at]) => ({
      file: LIGHTHOUSE_CHECK_FILE,
      line: Number(at.split(':')[1]),
      message: `Type 'import("/tmp/x/L1-app2/state-0").__MarinerGlobal.MarinerState["cart"]' is not assignable.`,
    }))
    const problems = mapLighthouseDiagnostics(pairs, project, diagnostics)!
    expect(problems.map((problem) => [problem.consumer, problem.provider, problem.providerVersion])).toEqual([
      ['app1', 'app2', 'live'],
      ['app1', 'app2', 'canary 20261206-101500-3fa94c1e'],
    ])
    expect(problems[0]).toMatchObject({
      name: 'cart',
      lighthouse: 'MarinerState',
      message: `Type 'import("navigator:app2").__MarinerGlobal.MarinerState["cart"]' is not assignable.`,
    })
    expect(
      mapLighthouseDiagnostics(pairs, project, [{ file: LIGHTHOUSE_CHECK_FILE, line: 1, message: 'x' }]),
    ).toBeNull()
  })
})

describe('checkTypes: the Lighthouse keys, with the TypeScript of the workspace', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const tool = installedTool('typescript', path.resolve(here, '../../../../..'), 'tsc')!
  const typescript = { bin: tool.bin!, version: tool.version }
  // The package's own install: vue is a devDependency (declarations import packages)
  const appRoot = () => path.resolve(here, '../../..')

  it('a key two apps type alike passes, one typed differently is a problem naming the key and both apps', async () => {
    const report = await checkTypes(
      [
        version(
          'app1',
          declarations('    cart: { items: Ref<string[]> }\n    user: string | null', "    'cart:add': { id: number }"),
        ),
        version(
          'app2',
          declarations('    cart: { items: Ref<string[]> }\n    user: string', "    'cart:add': { id: number }"),
        ),
        version('app3', declarations('    theme: string')),
      ],
      { typescript, appRoot },
    )
    expect(report).toMatchObject({ checked: 0, names: 0, lighthouse: { checked: 1, keys: 3 }, skipped: [] })
    expect(report.problems).toEqual([
      expect.objectContaining({
        consumer: 'app1',
        provider: 'app2',
        name: 'user',
        lighthouse: 'MarinerState',
        message: expect.stringContaining("Type 'string | null' is not assignable to type 'string'"),
      }),
    ])
  })

  it('a type both take from a third app is the one each was built with', async () => {
    const state = declarations("    cart: import('navigator:shop').Item[]")
    const built = (app: string, id: string) => {
      const one = version(app, state)
      return {
        ...one,
        types: { ...one.types!, against: { shop: moduleBlock('shop', `export type Item = { id: ${id} }`) } },
      }
    }
    const check = (id: string) =>
      checkTypes([built('app1', 'string'), built('app2', id)], { typescript, appRoot }).then(({ problems }) => problems)
    expect(await check('string')).toEqual([])
    expect(await check('number')).toEqual([
      expect.objectContaining({
        name: 'cart',
        lighthouse: 'MarinerState',
        message: expect.stringContaining("Type 'string' is not assignable to type 'number'"),
      }),
    ])
  })

  it('no two apps declare a key alike: no TypeScript run', async () => {
    const report = await checkTypes(
      [version('app1', declarations('    cart: string[]')), version('app2', declarations('    user: string'))],
      { typescript: { bin: '/nope', version: '0' }, appRoot },
    )
    expect(report).toEqual({ typescript: '0', checked: 0, names: 0, problems: [], skipped: [] })
  })
})
