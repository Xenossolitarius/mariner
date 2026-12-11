// @vitest-environment jsdom
// Server rendering (experimental): an island hydrates another app's route as its own server render saw it (each
// app renders alone on the server: the match, never that app's loader data), then shows the page's; an app's own
// route hydrates with its data (seeded from its state script), no loader run
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { h as preactH } from 'preact'
import { act as preactAct } from 'preact/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPreactNavigator } from '../navigator/preact'
import { createReactNavigator } from '../navigator/react'
import { createVueNavigator } from '../navigator/vue'
import type { MountErrorDetail } from '../navigator/types'
import { forApp } from './index'
import { useHelm as usePreactHelm } from './preact'
import { useHelm as useReactHelm } from './react'
import { useHelm as useVueHelm } from './vue'

const host = (html: string) => {
  const element = document.createElement('div')
  element.innerHTML = html
  document.body.append(element)
  return element
}

/** The `mariner:error`s on `element` and the console's errors and warnings (mismatches), together */
const problems = (element: HTMLElement) => {
  const found: string[] = []
  element.addEventListener('mariner:error', (event) => {
    const { phase, info } = (event as CustomEvent<MountErrorDetail>).detail
    found.push(`${phase} ${info ?? ''}`)
  })
  for (const method of ['error', 'warn'] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void found.push(args.map(String).join(' ')))
  return found
}

/** The topic's title (its loader's data) and id, as the islands render it */
const text = (match: { params: { id?: string }; data?: { title?: string } } | null) =>
  match ? `${match.data?.title ?? 'no data'} ${match.params.id}` : 'none'

const loader = vi.fn(() => ({ title: 'Fetched' }))

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // The page as the server sent it, at help's topic 7: help's loader data in its state script
  history.replaceState(null, '', '/topic/7')
  const data = { path: '/topic/7', search: '', base: '', loaded: { topic: { title: 'Ropes' } } }
  document.head.innerHTML = `<script type="application/json" data-mariner="lighthouse" data-app="help">${JSON.stringify(
    { seen: [['mariner:helm:data', data]] },
  )}</script>`
  forApp('help').defineRoutes({ topic: '/topic/:id' }, { load: { topic: loader } })
})

/** Every island a test started, unmounted after it: no subscription outlives its test */
const started: { unmount(): void }[] = []
const keep = <T extends { unmount(): void }>(handle: T) => (started.push(handle), handle)

afterEach(() => {
  for (const handle of started.splice(0)) handle.unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('useHelm (React) hydrates with what the server saw', () => {
  const show = (renders: string[]) =>
    function Topic() {
      const shown = text(useReactHelm<{ id: string }>('help:topic') as never)
      renders.push(shown)
      return createElement('p', null, shown)
    }

  it("another app's route: its match without the data, as the server rendered it, then the page's", async () => {
    const renders: string[] = []
    const element = host('<p>no data 7</p>')
    const found = problems(element)
    await act(async () => {
      keep(createReactNavigator(show(renders), { name: 'badge' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders[0]).toBe('no data 7')
    expect(element.textContent).toBe('Ropes 7')
  })

  it("the app's own route: with its data, as the server rendered it; no loader run", async () => {
    const renders: string[] = []
    const element = host('<p>Ropes 7</p>')
    const found = problems(element)
    await act(async () => {
      keep(createReactNavigator(show(renders), { name: 'help' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['Ropes 7'])
    expect(loader).not.toHaveBeenCalled()
  })

  it("a mount renders the page's match at once", async () => {
    const renders: string[] = []
    await act(async () => {
      keep(createReactNavigator(show(renders), { name: 'badge' }).mount(host('')))
    })
    expect(renders).toEqual(['Ropes 7'])
  })
})

describe('useHelm (Vue) hydrates with what the server saw', () => {
  const show = (renders: string[]) =>
    defineComponent({
      setup() {
        const match = useVueHelm<{ id: string }>('help:topic')
        return () => {
          const shown = text(match.value as never)
          renders.push(shown)
          return h('p', shown)
        }
      },
    })

  it("another app's route: its match without the data, as the server rendered it, then the page's", async () => {
    const renders: string[] = []
    const element = host('<p>no data 7</p>')
    const found = problems(element)
    keep(createVueNavigator(show(renders), { name: 'badge' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['no data 7', 'Ropes 7'])
  })

  it("the app's own route: with its data, as the server rendered it; no loader run", async () => {
    const renders: string[] = []
    const element = host('<p>Ropes 7</p>')
    const found = problems(element)
    keep(createVueNavigator(show(renders), { name: 'help' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['Ropes 7'])
    expect(loader).not.toHaveBeenCalled()
  })

  it("a mount renders the page's match at once", async () => {
    const renders: string[] = []
    keep(createVueNavigator(show(renders), { name: 'badge' }).mount(host('')))
    await nextTick()
    expect(renders).toEqual(['Ropes 7'])
  })
})

describe('useHelm (Preact) hydrates with what the server saw', () => {
  const show = (renders: string[]) =>
    function Topic() {
      const shown = text(usePreactHelm<{ id: string }>('help:topic') as never)
      renders.push(shown)
      return preactH('p', null, shown)
    }

  it("another app's route: its match without the data, as the server rendered it, then the page's", async () => {
    const renders: string[] = []
    const element = host('<p>no data 7</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(createPreactNavigator(show(renders), { name: 'badge' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['no data 7', 'Ropes 7'])
    expect(element.textContent).toBe('Ropes 7')
  })

  it("the app's own route: with its data, as the server rendered it; no loader run", async () => {
    const renders: string[] = []
    const element = host('<p>Ropes 7</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(createPreactNavigator(show(renders), { name: 'help' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['Ropes 7'])
    expect(loader).not.toHaveBeenCalled()
  })

  it("a mount renders the page's match at once", async () => {
    const renders: string[] = []
    await preactAct(() => {
      keep(createPreactNavigator(show(renders), { name: 'badge' }).mount(host('')))
    })
    expect(renders).toEqual(['Ropes 7'])
  })
})
