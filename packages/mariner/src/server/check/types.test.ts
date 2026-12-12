import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { moduleBlock } from '../generate-types/combine'
import { installedTool } from '../generate-types/emitter'
import { loadParser } from '../link/specifiers'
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

const parser = await loadParser()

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
    const project = synthesizeTypeCheck(parser, pairs)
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
    // Its methods compared strictly too
    expect(check).toContain('export const t0_0: __MarinerStrict<(typeof A0)["greet"]> = s0_0')
    expect(check).toContain('export const c1_1: (typeof A0)["greet"] = v1_1')
    // Every statement is where its line says
    for (const [where, statement] of project.statements) {
      const line = check[Number(where.split(':')[1]) - 1]
      const starts = {
        against: ['type a', 'declare const p'],
        now: ['type n', 'declare const v', 'declare const s'],
        value: ['export const c'],
        props: ['export const q'],
        methods: ['export const t'],
      }[statement.kind].map((start) => `${start}${statement.pair}_`)
      expect(
        starts.some((start) => line!.startsWith(start)),
        `${where}: ${line}`,
      ).toBe(true)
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
    const check = synthesizeTypeCheck(parser, planTypeChecks([provider, consumer]).pairs).files.get('0-app2/check.ts')!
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
  const project = synthesizeTypeCheck(parser, pairs)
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

  it("compares methods' parameters strictly: a narrower one is a problem, a wider one is not, a type both keep passes", async () => {
    const item = '{ id: string }'
    const declarations = [
      "import type { Ref } from 'vue'",
      `export declare const cart: { add(item: ${item} & { size: number }): void; remove(item: ${item} | string): void; total(): number; nested: { clear(reason: 'user'): void } };`,
      `export declare const helpers: { format(value: number): string; parse<T>(text: string): T };`,
      'export declare const count: Ref<number>;',
      'export declare class Store { put(key: string): void }',
    ].join('\n')
    const against = block(
      'shared',
      [
        "import type { Ref } from 'vue'",
        `  export const cart: { add(item: ${item}): void; remove(item: ${item}): void; total(): number; nested: { clear(reason: 'user' | 'timeout'): void } };`,
        '  export const helpers: { format(value: number): string; parse<T>(text: string): T };',
        '  export const count: Ref<number>;',
        '  export class Store { put(key: string | number): void }',
      ].join('\n'),
    )
    const names = ['cart', 'helpers', 'count', 'Store']
    const report = await checkTypes(
      [
        version('shared', names, {}, { declarations, against: {} }),
        version('app1', [], { shared: names }, { declarations: '', against: { shared: against } }),
      ],
      { typescript, appRoot },
    )
    // cart's add and nested.clear, and Store's put (its prototype's), take less than app1 was built to pass (the
    // plain assignment lets a method's parameters through both ways); remove takes more: fine. The same generic method
    // and Vue's Ref on both sides pass
    expect(report.problems.map((problem) => [problem.name, problem.methods])).toEqual([
      ['Store', true],
      ['cart', true],
    ])
    expect(report.problems[1]!.message).toContain('add')
  })

  it('an unchanged class with private members, or a unique symbol, is no problem; what one of them has changed is', async () => {
    const text = (add: string, kept: string) =>
      [
        `export declare class Store { #private; private items; protected kept: ${kept}; add(item: ${add}): void }`,
        'export declare const store: Store;',
        'export declare const key: unique symbol;',
        'export declare enum Tone { Red = 0 }',
      ].join('\n')
    const names = ['Store', 'store', 'key', 'Tone']
    const check = async (now: string) =>
      (
        await checkTypes(
          [
            version('shared', names, {}, { declarations: now, against: {} }),
            version(
              'app1',
              [],
              { shared: names },
              { declarations: '', against: { shared: moduleBlock('shared', text('string', 'number')) } },
            ),
          ],
          { typescript, appRoot },
        )
      ).problems.map((problem) => problem.name)
    expect(await check(text('string', 'number'))).toEqual([])
    expect(await check(text('string', 'string'))).toEqual(['Store', 'store'])
  })

  it('a name the provider exports and its declarations lack is skipped, whatever else is compared', async () => {
    const report = await checkTypes(
      [
        version('shared', ['greet', 'navigator'], {}, { declarations: 'export declare const other: 1;', against: {} }),
        version(
          'app1',
          [],
          { shared: ['greet', 'navigator'] },
          {
            declarations: '',
            against: { shared: block('shared', 'export const greet: 1; export const navigator: {}') },
          },
        ),
      ],
      { typescript, appRoot },
    )
    expect(report.problems).toEqual([])
    expect(report.skipped.map(({ app, reason, name }) => [app, reason, name])).toEqual([
      ['shared', 'not-declared', 'greet'],
      ['shared', 'not-declared', 'navigator'],
    ])
  })

  describe('a type the provider takes from a third app', () => {
    const theme = (color: string) => `export interface Theme { color: ${color}; parent?: Theme }`
    const provided = [
      "import { Theme } from 'navigator:theme';",
      'export declare const getTheme: () => Theme;',
      "export declare const setTheme: (theme: import('navigator:theme').Theme) => void;",
    ].join('\n')
    const names = ['getTheme', 'setTheme']
    const blocks = (color: string) => ({ theme: moduleBlock('theme', theme(color)) })
    const provider = (against: Record<string, string>, extra: Partial<AppVersion> = {}) =>
      version('shared', names, { theme: ['tokens'] }, { declarations: provided, against }, extra)
    const consumer = (against: Record<string, string>) =>
      version(
        'app1',
        [],
        { shared: names },
        { declarations: '', against: { shared: moduleBlock('shared', provided), ...against } },
      )
    const check = (versions: AppVersion[]) => checkTypes(versions, { typescript, appRoot })

    it('is compared as each side was built with it: built with another one, the provider changed it', async () => {
      expect(await check([provider(blocks('string')), consumer(blocks('string'))])).toMatchObject({
        checked: 1,
        problems: [],
        skipped: [],
      })
      const { problems } = await check([provider(blocks('number')), consumer(blocks('string'))])
      expect(problems.map(({ consumer, provider, name }) => [consumer, provider, name])).toEqual([
        ['app1', 'shared', 'getTheme'],
        ['app1', 'shared', 'setTheme'],
      ])
      expect(problems[0]!.message).toContain('import("navigator:theme").Theme')
      expect(problems[0]!.message).toContain("Type 'number' is not assignable to type 'string'")
    })

    it('what the third app declares now changes nothing until the provider is built with it', async () => {
      const now = version('theme', ['tokens'], {}, { declarations: theme('number'), against: {} })
      expect((await check([now, provider(blocks('string')), consumer(blocks('string'))])).problems).toEqual([])
    })

    it('a version its build kept none of is `any`, said once when the app has declarations here', async () => {
      const now = version('theme', ['tokens'], {}, { declarations: theme('number'), against: {} })
      const report = await check([now, provider(blocks('number')), consumer({})])
      expect(report.problems).toEqual([])
      // The provider imports theme's tokens, which theme's declarations lack: another skip
      expect(report.skipped.filter((skip) => skip.reason === 'not-followed')).toEqual([
        { app: 'app1', version: 'live', origin: 'dist', reason: 'not-followed', provider: 'theme' },
      ])
      // A JavaScript app has none to keep: nothing to say
      expect((await check([provider({}), consumer({})])).skipped).toEqual([])
    })

    it('apps that name each other, and the consumer itself, resolve too', async () => {
      const a = (kind: string) =>
        `export interface Panel { kind: ${kind}; owner?: import('navigator:shared').Owner; mine?: import('navigator:app1').Mine }`
      const shared = (size: string) =>
        [
          `export interface Owner { size: ${size}; panel?: import('navigator:panel').Panel }`,
          "export declare const panel: import('navigator:panel').Panel;",
        ].join('\n')
      const own = 'export interface Mine { id: string }'
      const side = (size: string) => ({
        provider: version(
          'shared',
          ['panel'],
          {},
          {
            declarations: shared(size),
            against: { panel: moduleBlock('panel', a('1')), app1: moduleBlock('app1', own) },
          },
        ),
        consumer: version(
          'app1',
          [],
          { shared: ['panel'] },
          {
            declarations: own,
            against: { shared: moduleBlock('shared', shared(size)), panel: moduleBlock('panel', a('1')) },
          },
        ),
      })
      expect((await check([side('1').provider, side('1').consumer])).problems).toEqual([])
      const { problems, skipped } = await check([side('2').provider, side('1').consumer])
      expect(problems.map((problem) => problem.name)).toEqual(['panel'])
      expect(skipped).toEqual([])
    })

    it('identical declarations are one module, whoever kept them', () => {
      const { pairs } = planTypeChecks([
        provider(blocks('string')),
        provider(blocks('number'), { version: 'canary v2' }),
        consumer(blocks('string')),
      ])
      const { files, dirs } = synthesizeTypeCheck(parser, pairs)
      expect([...files.keys()].sort()).toEqual([
        '0-shared/against-0.d.ts',
        '0-shared/check.ts',
        '0-shared/now-0.d.ts',
        '0-shared/now-1.d.ts',
        '1-theme/against-0.d.ts',
        '1-theme/against-1.d.ts',
      ])
      expect([...dirs]).toEqual([
        ['0-shared', 'shared'],
        ['1-theme', 'theme'],
      ])
      expect(files.get('0-shared/now-0.d.ts')).toContain("from 'mariner-check:1-theme/against-0'")
      expect(files.get('0-shared/now-1.d.ts')).toContain("from 'mariner-check:1-theme/against-1'")
      expect(files.get('0-shared/against-0.d.ts')).toContain("from 'mariner-check:1-theme/against-0'")
    })
  })

  it('nothing to compare: no TypeScript run', async () => {
    const report = await checkTypes([version('app1', [])], { typescript: { bin: '/nope', version: '0' }, appRoot })
    expect(report).toEqual({ typescript: '0', checked: 0, names: 0, problems: [], skipped: [] })
  })
})
