import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { MarinerProject } from '../../setup'
import type { GenerateReport } from '../generate-types/events'
import type { DevEvent } from './events'
import { createTypesWatch, type TypesWatch } from './types-watch'

// A workspace of three TypeScript apps: `a`'s navigator imports its props, and `a` and `b` share a file
const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-types-watch-')))
const file = (relative: string) => path.join(root, relative)
const write = (relative: string, content = '') => {
  fs.mkdirSync(path.dirname(file(relative)), { recursive: true })
  fs.writeFileSync(file(relative), content)
}
write('a/navigator.ts', "import type { Props } from './src/props'\nimport '../common/types'\nimport './src/style.css'")
write('a/src/props.ts', 'export type Props = {}')
write('a/src/style.css')
write('b/navigator.ts', "import type { Common } from '../common/types'")
write('c/navigator.ts')
write('common/types.ts', 'export type Common = {}')
const typeFile = file('.mariner/mariner.d.ts')
write('.mariner/mariner.d.ts')

/** Every file older than the type file, as after a full `sail generate` */
const settleAges = () => {
  const old = new Date(Date.now() - 60_000)
  for (const relative of ['a/navigator.ts', 'a/src/props.ts', 'b/navigator.ts', 'c/navigator.ts', 'common/types.ts']) {
    fs.utimesSync(file(relative), old, old)
  }
  fs.utimesSync(typeFile, new Date(), new Date())
}

const project = (name: string): MarinerProject => ({
  mariner: name,
  root: file(name),
  navigator: 'navigator.ts',
  isJs: false,
  isValid: true,
  packageJson: null,
  configFile: null,
})

/** What a generation reports; it writes the type file (now newer than every file) when an app succeeded */
const report = (apps: string[], failed: Record<string, string> = {}): GenerateReport => {
  const written = apps.some((app) => !failed[app])
  if (written) fs.utimesSync(typeFile, new Date(Date.now() + 1_000), new Date(Date.now() + 1_000))
  return {
    ok: Object.keys(failed).length === 0,
    threads: 1,
    ms: 1,
    apps: apps.map((name) =>
      failed[name] ? { name, status: 'failed', ms: 1, error: failed[name] } : { name, status: 'generated', ms: 1 },
    ),
    file: written ? '.mariner/mariner.d.ts' : null,
  }
}

/** A watch with a generation that waits until the test lets it finish */
const setup = (projects = ['a', 'b', 'c'], writeRoutes?: () => Promise<string | null>) => {
  const events: DevEvent[] = []
  const calls: string[][] = []
  const finish: ((failed?: Record<string, string>) => void)[] = []
  let running = 0
  let most = 0
  const generate = vi.fn(async (apps: string[]) => {
    calls.push(apps)
    most = Math.max(most, ++running)
    const failed = await new Promise<Record<string, string> | undefined>((resolve) => finish.push(resolve))
    running--
    if (failed?.throw) throw new Error(failed.throw)
    return report(apps, failed)
  })
  const watch = createTypesWatch({
    projects: () => projects.map(project),
    generate,
    file: typeFile,
    ...(writeRoutes && { writeRoutes }),
    onEvent: (event) => events.push(event),
    delay: 20,
  })
  watches.push(watch)
  return { watch, events, calls, generate, finish, most: () => most }
}

const watches: TypesWatch[] = []
afterEach(async () => {
  for (const watch of watches.splice(0)) await watch.close()
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('createTypesWatch', () => {
  it('generates only the app whose file changed, once the changes settle: one generation for a burst', async () => {
    settleAges()
    const { watch, calls, finish, events } = setup()

    watch.changed(file('a/src/props.ts'))
    watch.changed(file('a/navigator.ts'))
    watch.changed(file('a/src/props.ts'))
    expect(calls).toEqual([])
    await until(() => calls.length === 1)
    finish[0]()
    await until(() => events.length === 1)

    expect(calls).toEqual([['a']])
    expect(events).toEqual([
      {
        type: 'types',
        source: 'a',
        apps: ['a'],
        ms: expect.any(Number),
        file: '.mariner/mariner.d.ts',
        changed: file('a/src/props.ts'),
        failed: [],
      },
    ])
  })

  it('leaves alone the files no declarations come from (styles, components, other files)', async () => {
    settleAges()
    const { watch, generate } = setup()

    watch.changed(file('a/src/style.css'))
    watch.changed(file('a/src/unrelated.ts'))
    watch.changed(file('.mariner/mariner.d.ts'))
    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(generate).not.toHaveBeenCalled()
  })

  it('a file two apps import generates both, in one generation labeled with the server', async () => {
    settleAges()
    const { watch, calls, finish, events } = setup()

    watch.changed(file('common/types.ts'))
    await until(() => calls.length === 1)
    finish[0]()
    await until(() => events.length === 1)

    expect(calls).toEqual([['a', 'b']])
    expect(events[0]).toMatchObject({ source: 'mariner', apps: ['a', 'b'] })
  })

  it('one generation at a time: changes made meanwhile are the next one, together', async () => {
    settleAges()
    const { watch, calls, finish, events, most } = setup()

    watch.changed(file('a/navigator.ts'))
    await until(() => calls.length === 1)
    watch.changed(file('b/navigator.ts'))
    watch.changed(file('c/navigator.ts'))
    watch.changed(file('a/navigator.ts'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(1)

    finish[0]()
    await until(() => calls.length === 2)
    finish[1]()
    await until(() => events.length === 2)

    expect(calls).toEqual([['a'], ['a', 'b', 'c']])
    expect(most()).toBe(1)
  })

  it('an app whose files are newer than the type file (changed while sail dev was not running) comes along', async () => {
    settleAges()
    const future = new Date(Date.now() + 5_000)
    fs.utimesSync(file('c/navigator.ts'), future, future)
    const { watch, calls, finish } = setup()

    watch.changed(file('a/navigator.ts'))
    await until(() => calls.length === 1)
    finish[0]()

    expect(calls).toEqual([['a', 'c']])
  })

  it('t generates every app at once, after the generation running, and resolves with its run', async () => {
    settleAges()
    const { watch, calls, finish, events } = setup()

    watch.changed(file('b/navigator.ts'))
    await until(() => calls.length === 1)
    const manual = watch.generate()
    expect(calls).toHaveLength(1)

    finish[0]()
    await until(() => calls.length === 2)
    finish[1]({ c: "Build failed with 1 error:\n\n[UNRESOLVED_IMPORT] Could not resolve './x'" })

    expect(await manual).toEqual({
      apps: ['a', 'b', 'c'],
      ms: expect.any(Number),
      file: '.mariner/mariner.d.ts',
      failed: [{ app: 'c', error: "Build failed with 1 error:\n\n[UNRESOLVED_IMPORT] Could not resolve './x'" }],
    })
    expect(calls).toEqual([['b'], ['a', 'b', 'c']])
    // t names no file
    expect(events[1]).not.toHaveProperty('changed')
  })

  it('a generation that throws is a types event with every app failed; the watch goes on', async () => {
    settleAges()
    const { watch, calls, finish, events } = setup()

    watch.changed(file('a/navigator.ts'))
    await until(() => calls.length === 1)
    finish[0]({ throw: 'worker.mjs not found' })
    await until(() => events.length === 1)
    expect(events[0]).toMatchObject({ file: null, failed: [{ app: 'a', error: 'worker.mjs not found' }] })

    watch.changed(file('a/navigator.ts'))
    await until(() => calls.length === 2)
    finish[1]()
    await until(() => events.length === 2)
    expect(events[1]).toMatchObject({ file: '.mariner/mariner.d.ts', failed: [] })
  })

  it('finds the files again after a generation (an import added) and after reset (other apps)', async () => {
    settleAges()
    const apps = ['a']
    const events: DevEvent[] = []
    const generate = vi.fn(async (names: string[]) => report(names))
    const watch = createTypesWatch({
      projects: () => apps.map(project),
      generate,
      file: typeFile,
      onEvent: (event) => events.push(event),
      delay: 10,
    })
    watches.push(watch)

    watch.changed(file('a/src/extra.ts'))
    write('a/src/extra.ts', 'export type Extra = {}')
    write('a/navigator.ts', "import type { Props } from './src/props'\nimport type { Extra } from './src/extra'")
    watch.changed(file('a/navigator.ts'))
    await until(() => events.length === 1)
    watch.changed(file('a/src/extra.ts'))
    await until(() => events.length === 2)
    expect(generate.mock.calls).toEqual([[['a']], [['a']]])

    // b's file means nothing until b runs
    watch.changed(file('b/navigator.ts'))
    apps.push('b')
    watch.changed(file('b/navigator.ts'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(generate).toHaveBeenCalledTimes(2)
    watch.reset()
    watch.changed(file('b/navigator.ts'))
    await until(() => events.length === 3)
    expect(generate).toHaveBeenLastCalledWith(['b'])
  })

  it("a change to an app's routes writes MarinerRoutes alone (a JavaScript app too): one event when it changed", async () => {
    settleAges()
    const writeRoutes = vi.fn<() => Promise<string | null>>().mockResolvedValue('.mariner/mariner.d.ts')
    const { watch, generate, events } = setup(['a', 'b', 'c'], writeRoutes)

    watch.routesChanged(['js-app'], file('js-app/routes.js'))
    watch.routesChanged(['js-app', 'other'], file('js-app/routes.js'))
    await until(() => events.length === 1)

    expect(writeRoutes).toHaveBeenCalledTimes(1)
    expect(generate).not.toHaveBeenCalled()
    expect(events).toEqual([
      {
        type: 'types',
        source: 'mariner',
        apps: ['js-app', 'other'],
        ms: expect.any(Number),
        file: '.mariner/mariner.d.ts',
        changed: file('js-app/routes.js'),
        failed: [],
      },
    ])

    // The routes as they were: nothing written, nothing said
    writeRoutes.mockResolvedValueOnce(null)
    watch.routesChanged(['js-app'], file('js-app/routes.js'))
    await until(() => writeRoutes.mock.calls.length === 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(events).toHaveLength(1)

    // Failing: a types event naming the apps, and the watch goes on
    writeRoutes.mockRejectedValueOnce(new Error('EACCES'))
    watch.routesChanged(['js-app'], file('js-app/routes.js'))
    await until(() => events.length === 2)
    expect(events[1]).toMatchObject({ source: 'js-app', file: null, failed: [{ app: 'js-app', error: 'EACCES' }] })
  })

  it('routes and a TypeScript app changed together: one generation (which writes the routes), one event', async () => {
    settleAges()
    const writeRoutes = vi.fn<() => Promise<string | null>>().mockResolvedValue('.mariner/mariner.d.ts')
    const { watch, calls, finish, events } = setup(['a', 'b', 'c'], writeRoutes)

    watch.routesChanged(['a'], file('a/navigator.ts'))
    watch.changed(file('a/navigator.ts'))
    await until(() => calls.length === 1)
    finish[0]()
    await until(() => events.length === 1)
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(calls).toEqual([['a']])
    expect(writeRoutes).not.toHaveBeenCalled()
    expect(events).toHaveLength(1)
  })

  it('without writeRoutes (types off for routes), route changes do nothing', async () => {
    settleAges()
    const { watch, generate, events } = setup()
    watch.routesChanged(['a'], file('a/navigator.ts'))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(generate).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('close drops what waits: no generation after it, t resolves with nothing', async () => {
    settleAges()
    const { watch, generate } = setup()

    watch.changed(file('a/navigator.ts'))
    await watch.close()
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(generate).not.toHaveBeenCalled()
    expect(await watch.generate()).toEqual({ apps: [], ms: 0, file: null, failed: [] })
  })
})
