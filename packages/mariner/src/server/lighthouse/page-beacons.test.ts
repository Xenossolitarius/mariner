import { describe, expect, it } from 'vitest'
import type { LighthouseDefinition } from './usage'
import { pageBeaconsOf } from './page-beacons'

const app = (name: string, ...defines: LighthouseDefinition[]) => ({
  name,
  lighthouse: { defines, reads: [], calls: [], emits: [], listens: [] },
})

describe('pageBeaconsOf: what the maps note for the page', () => {
  it("each beacon's literal initial (the first app's by name) and the actions of every definition", () => {
    expect(
      pageBeaconsOf([
        app('shop', { key: 'cart', owners: ['app1', 'shop'], actions: ['empty'], literal: true, initial: ['x'] }),
        app(
          'app1',
          { key: 'cart', owners: ['app1', 'shop'], actions: ['add', 'clear'], literal: true, initial: [] },
          { key: 'now', owners: null, actions: [], literal: false },
          { key: 'theme', owners: null, actions: [], literal: true },
        ),
        { name: 'plain' },
      ]),
    ).toEqual({ initial: { cart: [] }, actions: { cart: ['add', 'clear', 'empty'] } })
  })

  it('the tasks of every definition, apart from the actions (none: no list)', () => {
    expect(
      pageBeaconsOf([
        app('b', { key: 'cart', owners: ['a', 'b'], actions: ['add'], tasks: ['refresh'], literal: false }),
        app('a', { key: 'cart', owners: ['a', 'b'], actions: ['add'], tasks: ['addById', 'refresh'], literal: false }),
      ]),
    ).toEqual({ initial: {}, actions: { cart: ['add'] }, tasks: { cart: ['addById', 'refresh'] } })
  })

  it('the keys a definition persists, for a server (none: no list)', () => {
    expect(
      pageBeaconsOf([
        app('b', { key: 'prefs', owners: ['b'], actions: [], literal: true, initial: 'light', persist: true }),
        app('a', { key: 'cart', owners: ['a'], actions: [], literal: true, initial: [], persist: true }),
        app('c', { key: 'cart', owners: ['a'], actions: [], literal: true, initial: [] }),
      ]),
    ).toEqual({ initial: { cart: [], prefs: 'light' }, actions: {}, persisted: ['cart', 'prefs'] })
  })

  it('a literal initial after a non-literal one; none at all when no app defines a beacon', () => {
    expect(
      pageBeaconsOf([
        app('a', { key: 'n', owners: ['a', 'b'], actions: [], literal: false }),
        app('b', { key: 'n', owners: ['a', 'b'], actions: [], literal: true, initial: 0 }),
      ]),
    ).toEqual({ initial: { n: 0 }, actions: {} })
    expect(
      pageBeaconsOf([{ name: 'a', lighthouse: { defines: [], reads: ['n'], calls: [], emits: [], listens: [] } }]),
    ).toBe(undefined)
    expect(pageBeaconsOf([])).toBeUndefined()
  })
})
