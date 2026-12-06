import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { installedTool } from '../generate-types/emitter'
import type { AppVersion } from './compare'
import {
  checkTypes,
  mapDiagnostics,
  parseDiagnostics,
  planTypeChecks,
  synthesizeTypeCheck,
  TypeCheckError,
  type VersionTypes,
} from './types'

const block = (app: string, body: string) => `declare module 'navigator:${app}' {\n\n  ${body}\n}`

const version = (
  app: string,
  exports: string[],
  imports?: AppVersion['imports'],
  types?: VersionTypes | null,
  extra: Partial<AppVersion> = {},
): AppVersion => ({
  app,
  version: 'live',
  origin: 'dist',
  exports,
  ...(imports && { imports }),
  ...(types && { types }),
  ...extra,
})

const shared = (declarations: string, extra: Partial<AppVersion> = {}) =>
  version('shared', ['greet', 'count'], {}, { declarations, against: {} }, extra)

const app1 = (against: string, imports: string[] = ['greet'], extra: Partial<AppVersion> = {}) =>
  version('app1', ['navigator'], { shared: imports }, { declarations: '', against: { shared: against } }, extra)

describe('planTypeChecks', () => {
  it('pairs each consumer version with each provider version, the names the provider exports', () => {
    const { pairs, skipped } = planTypeChecks([
      shared('export declare const greet: () => string;'),
      shared('export declare const greet: () => number;', { version: 'canary v2' }),
      // `gone` is not exported: the names check reports it
      app1(block('shared', 'export const greet: () => string;'), ['greet', 'gone']),
    ])
    expect(pairs.map((pair) => [pair.consumer.app, pair.provider.version, pair.names])).toEqual([
      ['app1', 'live', ['greet']],
      ['app1', 'canary v2', ['greet']],
    ])
    expect(skipped).toEqual([])
  })

  it('a namespace import (*) compares every name the provider exports', () => {
    const { pairs } = planTypeChecks([shared('x'), app1(block('shared', 'x'), ['*'])])
    expect(pairs[0]).toMatchObject({ names: ['count', 'greet'], all: true })
  })

  it('skips what has no declarations, once per version: a JavaScript app, a build without --types', () => {
    const { pairs, skipped } = planTypeChecks([
      version('shared', ['greet'], {}),
      version('app1', [], { shared: ['greet'] }),
      app1(block('shared', 'x'), ['greet'], { app: 'app2' }),
      app1(block('shared', 'x'), ['greet'], { app: 'app3' }),
    ])
    expect(pairs).toEqual([])
    expect(skipped).toEqual([
      { app: 'app1', version: 'live', origin: 'dist', reason: 'no-declarations' },
      { app: 'shared', version: 'live', origin: 'dist', reason: 'no-declarations' },
    ])
  })

  it("skips a consumer built without the provider's declarations", () => {
    const consumer = version('app1', [], { shared: ['greet'] }, { declarations: '', against: {} })
    expect(planTypeChecks([shared('x'), consumer]).skipped).toEqual([
      { app: 'app1', version: 'live', origin: 'dist', reason: 'not-built-against', provider: 'shared' },
    ])
  })

  it('never pairs two deployed versions, nor two releases only an override runs', () => {
    const { pairs } = planTypeChecks([
      shared('x', { origin: 'deployed' }),
      shared('x', { version: 'release v1' }),
      app1(block('shared', 'x'), ['greet'], { origin: 'deployed' }),
      app1(block('shared', 'x'), ['greet'], { version: 'release v0' }),
    ])
    expect(
      pairs.map(
        (pair) => `${pair.consumer.version}/${pair.consumer.origin} → ${pair.provider.version}/${pair.provider.origin}`,
      ),
    ).toEqual(['live/deployed → release v1/dist', 'release v0/dist → live/deployed'])
  })
})

describe('synthesizeTypeCheck', () => {
  it("a dir per provider: its versions' declarations, the blocks consumers were built against (renamed), and the check", () => {
    const against = block('shared', 'export const greet: () => string;')
    const { pairs } = planTypeChecks([
      shared('export declare const greet: () => string;'),
      app1(against),
      app1(against, ['greet', 'count'], { app: 'app2' }),
    ])
    const project = synthesizeTypeCheck(pairs)
    expect([...project.files.keys()]).toEqual(['0-shared/now-0.d.ts', '0-shared/against-0.d.ts', '0-shared/check.ts'])
    expect(project.dirs).toEqual(new Map([['0-shared', 'shared']]))
    // The same block, once, as a module of its own
    expect(project.files.get('0-shared/against-0.d.ts')).toBe(
      "declare module 'mariner-check:0-shared/against-0' {\n\n  export const greet: () => string;\n}",
    )
    const check = project.files.get('0-shared/check.ts')!.split('\n')
    expect(check.slice(1, 3)).toEqual([
      "import type * as N0 from './now-0'",
      "import type * as A0 from 'mariner-check:0-shared/against-0'",
    ])
    expect(check).toContain('export const c0_0: (typeof A0)["greet"] = v0_0')
    expect(check).toContain('export const c1_1: (typeof A0)["greet"] = v1_1')
    // Every statement is where its line says
    for (const [where, statement] of project.statements) {
      const line = check[Number(where.split(':')[1]) - 1]
      expect(line, where).toContain(
        `${statement.kind === 'against' ? 'type a' : statement.kind === 'now' ? 'type n' : statement.kind === 'value' ? 'export const c' : 'export const q'}${statement.pair}_`,
      )
      expect(line).toContain(JSON.stringify(statement.name))
    }
  })

  it("a navigator: its props too, the consumer's assigned to the provider's", () => {
    const provider = version('app2', ['navigator'], {}, { declarations: 'x', against: {} })
    const consumer = version(
      'app1',
      [],
      { app2: ['navigator'] },
      { declarations: '', against: { app2: block('app2', 'x') } },
    )
    const check = synthesizeTypeCheck(planTypeChecks([provider, consumer]).pairs).files.get('0-app2/check.ts')!
    expect(check).toContain('export const q0_0: __MarinerProps<(typeof N0)["navigator"]> = p0_0')
    expect(check).toContain('declare const p0_0: __MarinerProps<(typeof A0)["navigator"]>')
  })
})

describe('parseDiagnostics', () => {
  it('reads tsc --pretty false: each error with its elaboration, paths with forward slashes', () => {
    const output = [
      "0-shared/check.ts(7,14): error TS2322: Type '(a: string, b: number) => string' is not assignable to type '(a: string) => string'.",
      '  Target signature provides too few arguments. Expected 2 or more, but got 1.',
      "1-app2\\check.ts(12,25): error TS2339: Property 'gone' does not exist on type 'typeof import(\"/tmp/x/1-app2/now-0\")'.",
      '',
      'Found 2 errors.',
    ].join('\n')
    expect(parseDiagnostics(output)).toEqual([
      {
        file: '0-shared/check.ts',
        line: 7,
        column: 14,
        code: 'TS2322',
        message:
          "Type '(a: string, b: number) => string' is not assignable to type '(a: string) => string'.\nTarget signature provides too few arguments. Expected 2 or more, but got 1.",
      },
      expect.objectContaining({ file: path.sep === '\\' ? '1-app2/check.ts' : '1-app2\\check.ts', code: 'TS2339' }),
    ])
  })
})

describe('mapDiagnostics', () => {
  const { pairs } = planTypeChecks([shared('x'), app1(block('shared', 'x'), ['greet', 'count'])])
  const project = synthesizeTypeCheck(pairs)
  const lineOf = (kind: string, name: string) =>
    Number(
      [...project.statements]
        .find(([, statement]) => statement.kind === kind && statement.name === name)![0]
        .split(':')[1],
    )
  const at = (kind: string, name: string, message = 'm') => ({
    file: '0-shared/check.ts',
    line: lineOf(kind, name),
    column: 1,
    code: 'TS2322',
    message,
  })

  it('an assignment that fails is a problem (paths in the message named by the app)', () => {
    const { problems, skipped } = mapDiagnostics(pairs, project, [
      at(
        'value',
        'greet',
        `Type 'typeof import("/tmp/m/0-shared/now-0")' is not assignable to type 'typeof import("mariner-check:0-shared/against-0")'.`,
      ),
    ])
    expect(skipped).toEqual([])
    expect(problems).toEqual([
      {
        consumer: 'app1',
        consumerVersion: 'live',
        consumerOrigin: 'dist',
        provider: 'shared',
        providerVersion: 'live',
        providerOrigin: 'dist',
        name: 'greet',
        message: `Type 'typeof import("navigator:shared")' is not assignable to type 'typeof import("navigator:shared")'.`,
      },
    ])
  })

  it("a name missing from either side's declarations is skipped, not a problem", () => {
    const { problems, skipped } = mapDiagnostics(pairs, project, [
      at('now', 'count'),
      at('value', 'count'),
      at('against', 'greet'),
      at('value', 'greet'),
    ])
    expect(problems).toEqual([])
    expect(skipped).toEqual([
      { app: 'shared', version: 'live', origin: 'dist', reason: 'not-declared', provider: 'shared', name: 'count' },
      { app: 'app1', version: 'live', origin: 'dist', reason: 'not-declared', provider: 'shared', name: 'greet' },
    ])
  })

  it('a diagnostic of no statement fails the check (what it asked is not what TypeScript answered)', () => {
    expect(() => mapDiagnostics(pairs, project, [{ ...at('value', 'greet'), line: 2 }])).toThrow(TypeCheckError)
  })
})

describe('checkTypes, with the TypeScript of the workspace', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const workspace = path.resolve(here, '../../../../..')
  const tool = installedTool('typescript', workspace, 'tsc')!
  const typescript = { bin: tool.bin!, version: tool.version }
  // The package's own install: vue is a devDependency (a provider's declarations import packages)
  const appRoot = () => path.resolve(here, '../../..')

  it('passes what is assignable, reports what is not, with the props of a navigator; packages resolve', async () => {
    const declarations = [
      "import type { Ref } from 'vue'",
      'export declare const greet: (name: string) => string;',
      'export declare const count: Ref<number>;',
      'export declare const extra: number;',
      'export declare const navigator: { mount(target: string | Element, props?: { title?: string; size: number }): { update(props: { title?: string; size: number }): void; unmount(): void } };',
    ].join('\n')
    const against = block(
      'shared',
      [
        "import type { Ref } from 'vue'",
        '  export const greet: (name: string, times?: number) => string;',
        '  export const count: Ref<string>;',
        '  export const navigator: { mount(target: string | Element, props?: { title?: string }): { update(props: { title?: string }): void; unmount(): void } };',
      ].join('\n'),
    )
    const versions = [
      version('shared', ['greet', 'count', 'extra', 'navigator'], {}, { declarations, against: {} }),
      version(
        'app1',
        [],
        { shared: ['greet', 'count', 'extra', 'navigator'] },
        { declarations: '', against: { shared: against } },
      ),
    ]
    const report = await checkTypes(versions, { typescript, appRoot })
    expect(report).toMatchObject({ typescript: tool.version, checked: 1, names: 4 })
    // greet: a parameter fewer is assignable; extra: not in what app1 was built against
    expect(report.problems.map((problem) => `${problem.name}${problem.props ? ' (props)' : ''}`)).toEqual([
      'count',
      'navigator (props)',
    ])
    expect(report.problems[0].message).toContain(
      "Type 'Ref<number, number>' is not assignable to type 'Ref<string, string>'.",
    )
    expect(report.problems[1].message).toContain("Property 'size' is missing")
    expect(report.skipped).toEqual([
      { app: 'app1', version: 'live', origin: 'dist', reason: 'not-declared', provider: 'shared', name: 'extra' },
    ])
  })

  it('nothing to compare: no TypeScript run', async () => {
    const report = await checkTypes([version('app1', [])], { typescript: { bin: '/nope', version: '0' }, appRoot })
    expect(report).toEqual({ typescript: '0', checked: 0, names: 0, problems: [], skipped: [] })
  })
})
