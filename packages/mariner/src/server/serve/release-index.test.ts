import { describe, expect, it } from 'vitest'
import type { AppManifest } from '../build/manifest'
import type { ReleaseRecord } from '../releases/types'
import { isReleaseIndex, releaseIndexOf } from './release-index'
import type { ServeState } from './state'

const manifest = (extra: Partial<AppManifest> = {}) =>
  ({
    version: 1,
    name: 'app1',
    entry: 'navigator.js',
    exports: ['navigator'],
    files: ['chunk-Aa.js'],
    integrity: { 'chunk-Aa.js': 'sha384-x' },
    navigators: [],
    shared: {},
    cargo: 'runtime',
    ...extra,
  }) as AppManifest

describe('releaseIndexOf', () => {
  it('tells what a check reads of each version (names, declarations, Lighthouse and Helm usage), nothing of its files or cargo', () => {
    const lighthouse = {
      defines: [{ key: 'cart', owners: ['app1'], actions: ['add'], literal: true, initial: [] }],
      reads: [],
      calls: [],
      emits: ['cart:add'],
      listens: [],
    }
    const helm = {
      tables: [{ kind: 'defineRoutes' as const, file: 'src/routes.ts', routes: { home: '/app1' } }],
      links: { targets: [{ to: 'app2:product', params: ['id'] }], dynamic: 1 },
    }
    const live = manifest({
      imports: { shared: ['pinia'] },
      types: { file: 'navigator-aaaaaaaa.d.ts' },
      lighthouse,
      helm,
    })
    const record = { app: 'app1', id: 'v1', at: '2026-12-01T00:00:00.000Z', manifest: manifest() } as ReleaseRecord
    const state = {
      apps: new Map([
        [
          'app1',
          { manifest: live, live: 'v2', records: new Map([['v1', record]]), canary: { release: 'v1', share: 5 } },
        ],
      ]),
    } as unknown as ServeState
    const index = releaseIndexOf(state)
    expect(isReleaseIndex(index)).toBe(true)
    expect(index.apps.app1).toEqual({
      manifest: {
        name: 'app1',
        exports: ['navigator'],
        imports: { shared: ['pinia'] },
        types: { file: 'navigator-aaaaaaaa.d.ts' },
        lighthouse,
        helm,
      },
      live: 'v2',
      canary: { release: 'v1', share: 5 },
      releases: [{ id: 'v1', at: '2026-12-01T00:00:00.000Z', manifest: { name: 'app1', exports: ['navigator'] } }],
    })
  })
})
