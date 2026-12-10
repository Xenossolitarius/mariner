import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AB_BEFORE_DIR, PKG_DIR } from './config'
import { diffLines, diffProfiles, groupOf, MARINER, profileLines, summarizeProfiles } from './profile'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-profile-test-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const mariner = (file: string, root = PKG_DIR) => `file://${root}/dist/_chunks/${file}`
const APP = 'file:///var/folders/xy/T/mariner-bench/dist/bench/tides/server-abc123.mjs'

type Frame = { name: string; url?: string; line?: number }
type Tree = Frame & { children?: Tree[]; samples?: number; bytes?: number }

/** A `.cpuprofile` from a call tree (each node's `samples` of 1 ms on top of the stack) */
const cpuProfile = (tree: Tree) => {
  const nodes: Array<{ id: number; callFrame: object; children: number[] }> = []
  const samples: number[] = []
  const add = (node: Tree): number => {
    const id = nodes.length + 1
    const entry = {
      id,
      callFrame: { functionName: node.name, url: node.url ?? '', lineNumber: node.line ?? 0, columnNumber: 0 },
      children: [] as number[],
    }
    nodes.push(entry)
    for (let index = 0; index < (node.samples ?? 0); index++) samples.push(id)
    for (const child of node.children ?? []) entry.children.push(add(child))
    return id
  }
  add(tree)
  return { nodes, samples, timeDeltas: samples.map(() => 1000), startTime: 0, endTime: samples.length * 1000 }
}

/** A `.heapprofile` from a call tree (each node's `bytes` allocated there) */
const heapProfile = (tree: Tree): object => {
  const node = (entry: Tree): object => ({
    callFrame: { functionName: entry.name, url: entry.url ?? '', lineNumber: entry.line ?? 0, columnNumber: 0 },
    selfSize: entry.bytes ?? 0,
    children: (entry.children ?? []).map(node),
  })
  return { head: node(tree), samples: [], samplingInterval: 32768 }
}

/** The same tree, every node's samples times `factor` (the same work sampled on a slower core) */
const scaled = (tree: Tree, factor: number): Tree => ({
  ...tree,
  ...(tree.samples !== undefined && { samples: tree.samples * factor }),
  ...(tree.children && { children: tree.children.map((child) => scaled(child, factor)) }),
})

let count = 0
const write = (cpu: Tree, heap?: Tree) => {
  const base = path.join(dir, `cell-${++count}-server-1`)
  fs.writeFileSync(`${base}.cpuprofile`, JSON.stringify(cpuProfile(cpu)))
  if (heap) fs.writeFileSync(`${base}.heapprofile`, JSON.stringify(heapProfile(heap)))
  return `${base}.cpuprofile`
}

/** A request: the listener, the adapter building its Request in undici and Node, a render in an app, a recursion */
const request = (adapterLine = 10, webidl = 3): Tree => ({
  name: '(root)',
  children: [
    { name: '(garbage collector)', samples: 1 },
    { name: '(idle)', samples: 5 },
    { name: 'parserOnIncoming', url: 'node:_http_server', samples: 1 },
    {
      name: 'listener',
      url: mariner('node-adapter.mjs'),
      line: 2,
      children: [
        {
          name: 'toRequest',
          url: mariner('node-adapter.mjs'),
          line: adapterLine,
          samples: 1,
          children: [{ name: 'webidl', url: 'node:internal/webidl', samples: webidl }],
        },
        {
          name: 'renderApp',
          url: mariner('handler-part2.mjs'),
          line: 230,
          children: [{ name: 'render', url: APP, line: 0, samples: 1 }],
        },
        {
          name: 'walk',
          url: mariner('html.mjs'),
          line: 5,
          children: [{ name: 'walk', url: mariner('html.mjs'), line: 5, samples: 2 }],
        },
      ],
    },
  ],
})

describe('summarizeProfiles', () => {
  it('charges Node’s time to the Mariner function that called it, and counts each function once per sample', () => {
    const summary = summarizeProfiles([write(request())], { views: 4 })
    // 1 GC + 1 parser + 1 toRequest + 3 webidl + 1 render + 2 walk; idle left out
    expect(summary.busyMs).toBe(9)
    expect(summary.byGroup).toEqual({ GC: 1, 'node internals': 4, [MARINER]: 3, 'tides server module': 1 })
    expect(summary.byOwner).toEqual({
      GC: 1,
      'node internals, not under Mariner': 1,
      [MARINER]: 6,
      'tides server module': 1,
    })
    const toRequest = summary.owned.find((entry) => entry.name === 'toRequest')!
    expect(toRequest).toMatchObject({ ms: 4, selfMs: 1, where: 'dist/_chunks/node-adapter.mjs:11', group: MARINER })
    // The app owns its own samples; unowned ones are not in the list
    expect(summary.owned.map((entry) => entry.name)).toEqual(['toRequest', 'walk', 'render'])
    expect(Object.fromEntries(summary.totals.map((entry) => [entry.name, entry.ms]))).toEqual({
      listener: 7,
      toRequest: 4,
      walk: 2,
      renderApp: 1,
    })
    expect(summary.views).toBe(4)
    const lines = profileLines(summary).join('\n')
    expect(lines).toContain('By owner')
    expect(lines).toContain('1000.0 µs  44.4%  (self 11.1%)  toRequest')
  })

  it('charges allocations to owners as it does the CPU', () => {
    const heap: Tree = {
      name: '(root)',
      children: [
        {
          name: 'toRequest',
          url: mariner('node-adapter.mjs'),
          line: 10,
          bytes: 500,
          children: [{ name: 'Headers', url: 'node:internal/headers', bytes: 1000 }],
        },
        { name: 'onStreamRead', url: 'node:internal/stream_base_commons', bytes: 250 },
      ],
    }
    const summary = summarizeProfiles([write(request(), heap)], { views: 1 })
    expect(summary.allocations).toMatchObject({
      bytes: 1750,
      interval: 32768,
      byOwner: { [MARINER]: 1500, 'node internals, not under Mariner': 250 },
    })
    expect(summary.allocations!.spots[0]).toMatchObject({ name: 'toRequest', bytes: 1500 })
  })

  it('reads the saved copy’s frames as mariner-fe at the same place', () => {
    expect(groupOf(mariner('node-adapter.mjs', AB_BEFORE_DIR), 'toRequest')).toBe(MARINER)
    const copy: Tree = {
      name: '(root)',
      children: [{ name: 'toRequest', url: mariner('node-adapter.mjs', AB_BEFORE_DIR), line: 10, samples: 1 }],
    }
    expect(summarizeProfiles([write(copy)]).owned[0]).toMatchObject({ where: 'dist/_chunks/node-adapter.mjs:11' })
  })
})

describe('diffProfiles', () => {
  it('compares per view, a function found by its name and file when its line moved', () => {
    const before = summarizeProfiles([write(request(10, 3))], { views: 2 })
    const after = summarizeProfiles([write(request(14, 1))], { views: 2 })
    const diff = diffProfiles(before, after)
    expect(diff.busy).toEqual({ before: 4500, after: 3500 })
    expect(diff.rows[0]).toMatchObject({
      name: 'toRequest',
      where: 'dist/_chunks/node-adapter.mjs:15',
      before: 2000,
      after: 1000,
    })
    // Its share of each profile: 4 of 9 ms, then 2 of 7
    expect(diff.rows[0]!.beforeShare).toBeCloseTo(4 / 9, 6)
    expect(diff.rows[0]!.afterShare).toBeCloseTo(2 / 7, 6)
    expect(diff.byOwner[0]).toMatchObject({ group: MARINER, before: 3000, after: 2000 })
    expect(diffLines(diff).join('\n')).toContain('2000.0 µs →  1000.0 µs   44.4% →  28.6% (−15.9 pt)  toRequest')
  })

  it('ranks by the share moved: a slower window that samples everything longer moves nothing', () => {
    const before = summarizeProfiles([write(request())], { views: 2 })
    const slower = summarizeProfiles([write(scaled(request(), 2))], { views: 2 })
    const diff = diffProfiles(before, slower)
    expect(diff.busy).toEqual({ before: 4500, after: 9000 })
    for (const row of diff.rows) expect(row.afterShare).toBeCloseTo(row.beforeShare, 6)
  })
})
