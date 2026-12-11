// @vitest-environment jsdom
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import type { Component } from 'svelte'
import type { Navigator, MountErrorDetail } from './types'
import { createSvelteNavigator } from './svelte'
import Greeting from './svelte-fixtures/Greeting.svelte'

const host = (id: string) => {
  const element = document.createElement('div')
  element.id = id
  document.body.append(element)
  return element
}

/** Its button's count after a click (Svelte updates the DOM in a microtask) */
const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await Promise.resolve()
  return element.querySelector('button')!.textContent
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

/** The `mariner:error` events dispatched on `element` (and bubbling past it) */
const errorsOn = (element: HTMLElement) => {
  const details: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => {
    const { detail } = event
    if (detail.phase !== 'lighthouse' && detail.phase !== 'helm') details.push(detail)
  })
  return details
}

/** Lets the microtask that puts the fallback back run */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

describe('createSvelteNavigator', () => {
  it('mounts into the element a CSS selector matches, with the props: on the page when mount() returns', () => {
    host('app')
    createSvelteNavigator(Greeting).mount('#app', { title: 'Hi' })

    expect(document.querySelector('#app h1')!.textContent).toBe('Hi')
    expect(document.querySelector('#app button')!.textContent).toBe('0')
  })

  it('mounts into an element passed as it is, its content replaced, never adopting the fallback’s nodes', () => {
    const element = host('app')
    element.innerHTML = '<p>fallback</p>'
    const fallback = element.firstChild
    createSvelteNavigator(Greeting).mount(element, { title: 'Hi' })

    expect(element.textContent).not.toContain('fallback')
    expect(fallback!.isConnected).toBe(false)
    expect(element.querySelector('section')!.parentElement).toBe(element)
  })

  it('throws naming the selector when no element matches', () => {
    expect(() => createSvelteNavigator(Greeting).mount('#nowhere')).toThrow(
      'mariner: no element matches the mount target "#nowhere"',
    )
  })

  it('mounts several instances at once, each with its own state', async () => {
    const navigator = createSvelteNavigator(Greeting)
    const [first, second] = [host('one'), host('two')]
    navigator.mount(first, { title: 'one' })
    navigator.mount(second, { title: 'two' })

    expect(await click(first)).toBe('1')
    expect(await click(first)).toBe('2')
    expect(second.querySelector('button')!.textContent).toBe('0')
    // Svelte's ids made in the browser differ per instance
    expect(first.querySelector('section')!.id).not.toBe(second.querySelector('section')!.id)
  })

  it('update renders the new props at once and keeps the state', async () => {
    const element = host('app')
    const mounted = createSvelteNavigator(Greeting).mount(element, { title: 'a' })
    await click(element)
    const button = element.querySelector('button')

    mounted.update({ title: 'b' })
    expect(element.querySelector('h1')!.textContent).toBe('b')
    expect(element.querySelector('button')).toBe(button)
    expect(button!.textContent).toBe('1')
  })

  it('update replaces the props as a whole: a key left out is gone', () => {
    const element = host('app')
    const mounted = createSvelteNavigator(Greeting).mount(element, { title: 'a' })
    mounted.update({})
    expect(element.querySelector('h1')!.textContent).toBe('none')
  })

  it('unmount empties the target; unmount and update after it do nothing', () => {
    const element = host('app')
    const mounted = createSvelteNavigator(Greeting).mount(element, { title: 'a' })
    mounted.unmount()
    expect(element.innerHTML).toBe('')

    mounted.update({ title: 'b' })
    mounted.unmount()
    expect(element.innerHTML).toBe('')
  })

  it("gives the app the mount (getContext(Symbol.for('mariner.app'))) and the option's contexts", () => {
    const element = host('app')
    createSvelteNavigator(Greeting, { name: 'glow', context: new Map([['extra', 'lamp']]) }).mount(element)
    const section = element.querySelector('section')!
    expect(section.dataset.app).toBe('glow')
    expect(section.dataset.extra).toBe('lamp')

    // Without `name`: the island's, else none (the page)
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'from-island')
    document.body.append(island)
    createSvelteNavigator(Greeting).mount(island)
    expect(island.querySelector('section')!.dataset.app).toBe('from-island')
    const plain = host('plain')
    createSvelteNavigator(Greeting).mount(plain)
    expect(plain.querySelector('section')!.dataset.app).toBe('')
  })

  it('infers the props from the component, or takes them explicitly', () => {
    const Clock = Greeting as unknown as Component<{ zone: string }>
    expectTypeOf(createSvelteNavigator(Clock)).toEqualTypeOf<Navigator<{ zone: string }>>()
    expectTypeOf(createSvelteNavigator<{ id: number }>(Greeting as never)).toEqualTypeOf<Navigator<{ id: number }>>()
    // No props: mount takes none
    expectTypeOf(createSvelteNavigator(Greeting as unknown as Component<Record<string, never>>)).toEqualTypeOf<
      Navigator<Record<string, never>>
    >()
    expect(Object.keys(createSvelteNavigator(Greeting)).sort()).toEqual(['hydrate', 'mount'])
  })

  describe('errors: never the page', () => {
    it('a first render that throws: mariner:error says mount, the target shows its content again', () => {
      const element = host('app')
      element.innerHTML = '<p>fallback</p>'
      const kept = element.firstChild
      const errors = errorsOn(document.body)

      const mounted = createSvelteNavigator(Greeting, { name: 'app3' }).mount(element, { fail: 'init' })

      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ app: 'app3', instance: 1, phase: 'mount' })
      expect((errors[0].error as Error).message).toBe('broken at init')
      expect(element.innerHTML).toBe('<p>fallback</p>')
      expect(element.firstChild).toBe(kept)
      expect(mounted.ready).toBeUndefined()
      mounted.update({ title: 'y' })
      mounted.unmount()
      expect(element.innerHTML).toBe('<p>fallback</p>')
    })

    it('an effect that throws while it starts: phase mount, the fallback back', () => {
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      createSvelteNavigator(Greeting).mount(element, { fail: 'effect' })

      expect(errors.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([
        ['mount', 'broken in an effect'],
      ])
      expect(element.textContent).toBe('fallback')
    })

    it('a later render error: mariner:error says render, the app is unmounted and the fallback shows again', async () => {
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      const mounted = createSvelteNavigator(Greeting).mount(element, { title: 'ok' })
      expect(element.querySelector('h1')!.textContent).toBe('ok')

      mounted.update({ title: 'boom', fail: 'render' })
      await settle()

      expect(errors.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([
        ['render', 'broken in a render'],
      ])
      expect(element.textContent).toBe('fallback')
      // Gone: what follows does nothing
      mounted.update({ title: 'again' })
      mounted.unmount()
      expect(element.textContent).toBe('fallback')
    })

    it('an effect that throws after the first render: phase render, the fallback back', async () => {
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      const mounted = createSvelteNavigator(Greeting).mount(element)

      mounted.update({ fail: 'effect' })
      await settle()

      expect(errors.map(({ phase }) => phase)).toEqual(['render'])
      expect(element.textContent).toBe('fallback')
    })

    it('another mount on the page keeps running when one fails', async () => {
      const broken = host('broken')
      const fine = host('fine')
      createSvelteNavigator(Greeting).mount(broken, { fail: 'init' })
      createSvelteNavigator(Greeting).mount(fine, { title: 'fine' })
      await settle()

      expect(await click(fine)).toBe('1')
    })
  })

  describe('the release the page runs', () => {
    afterEach(() => {
      delete (globalThis as { __MARINER__?: unknown }).__MARINER__
    })

    it("puts the import map's release of the app in its measures and errors", () => {
      Object.assign(globalThis, { __MARINER__: { releases: { 'released-svelte': 'pr-7' } } })
      const element = host('app')
      createSvelteNavigator(Greeting, { name: 'released-svelte' }).mount(element, { title: 'a' })
      expect(measures('mariner:released-svelte:mount')[0].detail).toEqual({
        app: 'released-svelte',
        instance: 1,
        id: 'app',
        release: 'pr-7',
      })

      const broken = host('broken')
      const brokenErrors = errorsOn(broken)
      createSvelteNavigator(Greeting, { name: 'released-svelte' }).mount(broken, { fail: 'init' })
      expect(brokenErrors[0]).toMatchObject({ app: 'released-svelte', instance: 2, phase: 'mount', release: 'pr-7' })
    })
  })

  describe('performance measures', () => {
    it('measures mount, each update and unmount, with the app, the instance and the element id', () => {
      const element = host('app')
      const mounted = createSvelteNavigator(Greeting, { name: 'timed-svelte' }).mount(element, { title: 'a' })
      expect(measures('mariner:timed-svelte:mount')).toHaveLength(1)
      expect(measures('mariner:timed-svelte:mount')[0].detail).toEqual({ app: 'timed-svelte', instance: 1, id: 'app' })

      mounted.update({ title: 'b' })
      mounted.update({ title: 'c' })
      expect(measures('mariner:timed-svelte:update')).toHaveLength(2)

      mounted.unmount()
      expect(measures('mariner:timed-svelte:unmount')).toHaveLength(1)
    })
  })
})
