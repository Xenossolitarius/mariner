// @vitest-environment jsdom
// What every adapter notes on the element it mounts in (`Symbol.for('mariner.app')`): the app Helm attributes a plain
// link inside it to (`helm/runtime.ts` `appOf`)
// Lit's adapter first: it installs Lit's hydration support before Lit evaluates
import { createLitNavigator } from './lit'
import { afterEach, describe, expect, it } from 'vitest'
import { h as preactElement } from 'preact'
import { createElement as reactElement } from 'react'
import { h as vueElement } from 'vue'
import { knownAppName } from './instrument'
import { Counter } from './lit-fixtures/components'
import { createPreactNavigator } from './preact'
import { createReactNavigator } from './react'
import { createSolidNavigator } from './solid'
import SolidGreeting from './solid-fixtures/Greeting.jsx'
import { createSvelteNavigator } from './svelte'
import SvelteGreeting from './svelte-fixtures/Greeting.svelte'
import type { AnyProps, Navigator } from './types'
import { createVueNavigator } from './vue'

const markOf = (element: Element) => (element as Element & Record<symbol, unknown>)[Symbol.for('mariner.app')]

const inside = (island?: string | null) => {
  const target = document.createElement('div')
  if (island === undefined) {
    document.body.append(target)
    return target
  }
  const element = document.createElement('mariner-island')
  if (island !== null) element.setAttribute('name', island)
  element.append(target)
  document.body.append(element)
  return target
}

afterEach(() => document.body.replaceChildren())

const adapters: [string, (name?: string) => Navigator<AnyProps>][] = [
  ['vue', (name) => createVueNavigator<AnyProps>(() => vueElement('p', 'x'), { name })],
  ['react', (name) => createReactNavigator(() => reactElement('p', null, 'x'), { name })],
  ['preact', (name) => createPreactNavigator(() => preactElement('p', null, 'x'), { name })],
  ['svelte', (name) => createSvelteNavigator(SvelteGreeting, { name }) as unknown as Navigator<AnyProps>],
  ['solid', (name) => createSolidNavigator(SolidGreeting, { name }) as unknown as Navigator<AnyProps>],
  ['lit', (name) => createLitNavigator(Counter, { name }) as unknown as Navigator<AnyProps>],
]

describe.each(adapters)('%s', (_, navigator) => {
  it('notes its app on the element it mounts in: its name, else the island’s, else none', async () => {
    for (const [name, island, app] of [
      ['shop', undefined, 'shop'],
      ['shop', 'cart', 'shop'],
      [undefined, 'cart', 'cart'],
      [undefined, undefined, null],
    ] as const) {
      const target = inside(island)
      const mounted = navigator(name).mount(target, { title: 'x' })
      await mounted.ready
      expect(markOf(target)).toBe(app)
      mounted.unmount()
    }
  })
})

describe('knownAppName', () => {
  it('a later mount in the same element takes it over, one no name is known of too', () => {
    const target = inside()
    expect(knownAppName('shop', target)).toBe('shop')
    expect(markOf(target)).toBe('shop')
    expect(knownAppName(undefined, target)).toBeNull()
    expect(markOf(target)).toBeNull()
    expect(knownAppName(undefined, inside(null))).toBeNull()
  })
})
