import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { callTransform, filteredOut } from '../plugins/__integration__/hooks'
import { loadParser, type Parser } from '../link/specifiers'
import { moduleUsage } from './module-usage'
import { lighthouseUsage, recordedUsage } from './usage'

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

/** The manifest's usage of one module of `app1` */
const usageOf = (code: string, id = '/apps/app1/src/module.ts') => {
  const usage = moduleUsage(parser, id, code)
  return usage && recordedUsage('app1', [usage])
}

const none = { creates: [], reads: [], owns: [], emits: [], listens: [] }

describe('moduleUsage: what a module does with Lighthouse, from its source', () => {
  it('classifies lighthouse(key, init, { owner }): creates with init, reads without, owns with a literal owner', () => {
    expect(
      usageOf(`
        import { lighthouse, emit, on } from 'mariner-fe/lighthouse'
        const cart = lighthouse('cart', () => ({ items: [] }), { owner: true })
        const user = lighthouse('user')
        lighthouse("theme", undefined, { owner: 'app1' })
        lighthouse(\`locale\`, () => 'en')
        emit('cart:add', { id: 1 })
        on('user:login', () => {})
      `),
    ).toEqual({
      creates: ['cart', 'locale'],
      reads: ['theme', 'user'],
      owns: ['cart', 'theme'],
      emits: ['cart:add'],
      listens: ['user:login'],
    })
  })

  it('follows renamed imports, namespace imports (dot and string members) and module-level string constants', () => {
    expect(
      usageOf(`
        import { lighthouse as slice, emit as send } from 'mariner-fe/lighthouse'
        import * as lh from 'mariner-fe/lighthouse'
        export const CART = 'cart'
        const ADDED = \`cart:add\`
        slice(CART, () => [])
        send(ADDED)
        lh.on('cart:clear', () => {})
        lh['lighthouse']('prices')
        lh.computed(() => 1)
      `),
    ).toEqual({ ...none, creates: ['cart'], reads: ['prices'], emits: ['cart:add'], listens: ['cart:clear'] })
  })

  it('reads the bindings: useLighthouse(key, { init, owner }) and useLighthouseEvent', () => {
    expect(
      usageOf(`
        import { useLighthouse, useLighthouseEvent as listen } from 'mariner-fe/lighthouse/vue'
        import * as react from 'mariner-fe/lighthouse/react'
        const cart = useLighthouse('cart', { init: () => [], owner: true })
        const user = useLighthouse('user')
        const theme = useLighthouse('theme', { owner: 'app1' })
        const [count] = react.useLighthouse('count', { 'init': () => 0, select: (n) => n })
        const [opts] = useLighthouse('opts', options)
        listen('cart:add', () => {})
        react.useLighthouseEvent('user:login', () => {})
      `),
    ).toEqual({
      creates: ['cart', 'count'],
      reads: ['opts', 'theme', 'user'],
      owns: ['cart', 'theme'],
      emits: [],
      listens: ['cart:add', 'user:login'],
    })
  })

  it('TypeScript and JSX: casts, satisfies, generics and components', () => {
    expect(
      usageOf(
        `
        import { useLighthouse } from 'mariner-fe/lighthouse/react'
        import type { Slice } from 'mariner-fe/lighthouse'
        import { lighthouse } from 'mariner-fe/lighthouse'
        type Cart = { items: string[] }
        const key = 'cart' as const
        const cart: Slice<Cart> = lighthouse<Cart>(key satisfies string, () => ({ items: [] }))
        export const Badge = () => {
          const [count] = useLighthouse<number>(('count'), { init: () => 0 })
          return <span>{count}</span>
        }
      `,
        '/apps/app1/src/Badge.tsx',
      ),
    ).toEqual({ ...none, creates: ['cart', 'count'] })
  })

  it('a key the build cannot read makes the usage dynamic', () => {
    expect(
      usageOf(`
        import { lighthouse, emit } from 'mariner-fe/lighthouse'
        let name = 'x'
        lighthouse(name)
        emit(\`cart:\${name}\`)
        lighthouse('known', ...rest)
      `),
    ).toEqual({ ...none, reads: ['known'], dynamic: true })
  })

  it('init: undefined (or void 0) creates nothing; a claim for another app is not this one', () => {
    expect(
      usageOf(`
        import { lighthouse } from 'mariner-fe/lighthouse'
        lighthouse('a', undefined)
        lighthouse('b', void 0, { owner: 'app2' })
        lighthouse('c', () => 1, { owner: dynamicOwner })
      `),
    ).toEqual({ ...none, creates: ['c'], reads: ['a', 'b'] })
  })

  it('ignores type-only imports, other packages, other functions and calls of other names', () => {
    expect(
      moduleUsage(
        parser,
        '/apps/app1/a.ts',
        `
        import type { lighthouse } from 'mariner-fe/lighthouse'
        import { type emit } from 'mariner-fe/lighthouse'
        import { lighthouse as other } from 'some-store'
        other('x')
      `,
      ),
    ).toBeNull()
    expect(
      usageOf(`
        import { batch, effect } from 'mariner-fe/lighthouse'
        batch(() => effect(() => {}))
      `),
    ).toBeNull()
    // Lighthouse's functions called with no key: nothing to record
    expect(recordedUsage('app1', [moduleUsage(parser, '/a.ts', "import { on } from 'mariner-fe/lighthouse'\n")!])).toBe(
      undefined,
    )
  })

  it('reads a framework file (a compiled .vue) as TypeScript, then TSX; code that does not parse is nothing', () => {
    const code = "import { useLighthouse } from 'mariner-fe/lighthouse/vue'\nconst n = useLighthouse<number>('n')\n"
    expect(usageOf(code, '/apps/app1/src/App.vue')).toEqual({ ...none, reads: ['n'] })
    expect(usageOf(code, '/apps/app1/src/App.vue?vue&type=script&setup=true&lang.ts')).toEqual({
      ...none,
      reads: ['n'],
    })
    expect(moduleUsage(parser, '/apps/app1/broken.ts', "import { lighthouse } from 'mariner-fe/lighthouse'\n(")).toBe(
      null,
    )
  })
})

describe('recordedUsage', () => {
  it('merges the modules of an app, sorted, each claim counted for the app it names', () => {
    const one = moduleUsage(
      parser,
      '/a.ts',
      "import { lighthouse } from 'mariner-fe/lighthouse'\nlighthouse('z', () => 1, { owner: true })\n",
    )!
    const two = moduleUsage(
      parser,
      '/b.ts',
      "import { lighthouse, on } from 'mariner-fe/lighthouse'\nlighthouse('a')\nlighthouse('y', undefined, { owner: 'app2' })\non('e', f)\n",
    )!
    expect(recordedUsage('app1', [one, two])).toEqual({
      ...none,
      creates: ['z'],
      reads: ['a', 'y'],
      owns: ['z'],
      listens: ['e'],
    })
    expect(recordedUsage('app2', [two])?.owns).toEqual(['y'])
  })
})

describe('lighthouseUsage (the build plugin)', () => {
  const project = (mariner: string, root: string) => ({ mariner, root }) as MarinerProject
  const apps = [
    project('app1', path.join('/ws', 'apps', 'app1')),
    project('nested', path.join('/ws', 'apps', 'app1', 'nested')),
  ]
  const source = "import { lighthouse } from 'mariner-fe/lighthouse'\nlighthouse('cart', () => [])\n"

  it("reads the apps' own modules (by root, the longest first), never dependencies or virtual modules", async () => {
    const plugin = lighthouseUsage(apps)
    expect(plugin.apply).toBe('build')
    expect(plugin.enforce).toBe('post')
    await callTransform(plugin, source, path.join('/ws', 'apps', 'app1', 'src', 'cart.ts'))
    await callTransform(
      plugin,
      source.replace('cart', 'nested'),
      path.join('/ws', 'apps', 'app1', 'nested', 'navigator.ts'),
    )

    expect(callTransform(plugin, source, path.join('/ws', 'node_modules', 'lib', 'index.js'))).toBe(filteredOut)
    expect(callTransform(plugin, source, '\0mariner-lighthouse:app1')).toBe(filteredOut)
    expect(callTransform(plugin, 'export const x = 1', path.join('/ws', 'apps', 'app1', 'x.ts'))).toBe(filteredOut)

    expect(plugin.usage('app1')).toEqual({ ...none, creates: ['cart'] })
    expect(plugin.usage('nested')).toEqual({ ...none, creates: ['nested'] })
    expect(plugin.usage('other')).toBeUndefined()
  })
})
