// @vitest-environment jsdom
// The Lit bindings with real Lit 3 (its browser build), mounted through `createLitNavigator` (the mount on the root
// element, found from any element under it), on the page's Lighthouse. Each test's element is a class of its own:
// a controller is made with its element
import { createLitNavigator } from '../navigator/lit'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { html, LitElement, render } from 'lit'
import { Reader } from '../navigator/lit-fixtures/components'
import { deepQuery, serverDom } from '../navigator/lit-fixtures/dom'
import { READER_HTML } from '../navigator/lit-fixtures/server-html'
import { defineBeacon, emit, forApp, inspect, type TaskUpdate } from './index'
import { type LighthouseValue, useLighthouse, useLighthouseEvent, useLighthousePending } from './lit'

const host = (id?: string) => {
  const element = document.createElement('div')
  if (id) element.id = id
  document.body.append(element)
  return element
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The text of the app's button */
const shown = (element: Element) => deepQuery(element, 'button')?.textContent?.trim()

const beaconInfo = (key: string) =>
  inspect()
    .beacons()
    .find((beacon) => beacon.key === key)

/** A counter beacon, owned by `owner` (the definer), with an `inc` action */
const defineCounter = (key: string, owner?: string) =>
  forApp(owner ?? null).defineBeacon(key, {
    initial: 0,
    ...(owner && { owner }),
    actions: { inc: (n: number) => n + 1 },
  })

/** An element showing the beacon `key` (`select`ed) in a button, each value it rendered in `seen` */
const readerOf = (key: string, select?: (value: number) => unknown, seen: unknown[] = []) =>
  class Reader extends LitElement {
    readonly #value: LighthouseValue<unknown> = select
      ? useLighthouse<number, unknown>(this, key, select)
      : useLighthouse<number>(this, key)

    protected override render() {
      seen.push(this.#value.value)
      return html`<button
        @click=${() =>
          forApp(null)
            .lighthouse<number>(key)
            .update((n) => n + 1)}
      >
        ${String(this.#value.value)}
      </button>`
    }
  }

/** An element whose shadow DOM holds a `reader` (the binding in a nested element finds the mount above it) */
const holderOf = (tag: string, reader: typeof LitElement) => {
  if (!customElements.get(tag)) customElements.define(tag, reader)
  const name = unsafeTag(tag)
  return class Holder extends LitElement {
    protected override render() {
      return name
    }
  }
}
const unsafeTag = (tag: string) => {
  const template = document.createElement('template')
  template.innerHTML = `<${tag}></${tag}>`
  return template.content.firstChild!
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** A beacon with a task `load` that adds one when `end` is called */
const defineSlow = (key: string) => {
  let end!: () => void
  const beacon = defineBeacon(key, {
    initial: 0,
    tasks: {
      load: () =>
        new Promise<TaskUpdate<number>>((resolve) => {
          end = () => resolve((n) => n + 1)
        }),
    },
  })
  return { beacon, end: () => end() }
}

/** The app's handle of the beacon as an older copy of Lighthouse hands it out: it knows no tasks */
const asOlder = (app: string, key: string) => {
  delete (forApp(app).lighthouse(key) as { pending?: unknown }).pending
}

describe('useLighthousePending (Lit)', () => {
  const busyOf = (key: string, seen: unknown[] = []) =>
    class Busy extends LitElement {
      readonly #busy: LighthouseValue<boolean> = useLighthousePending(this, key)

      protected override render() {
        seen.push(this.#busy.value)
        return html`<button>${this.#busy.value ? 'busy' : 'idle'}</button>`
      }
    }

  it('is true while a call of a task runs, whichever app made it', async () => {
    const { beacon, end } = defineSlow('lit:slow')
    const element = host()
    const seen: unknown[] = []
    await createLitNavigator(busyOf('lit:slow', seen), { name: 'app1' }).mount(element).ready
    expect(shown(element)).toBe('idle')
    const call = beacon.load()
    await settle()
    expect(shown(element)).toBe('busy')
    end()
    expect(await call).toBe(true)
    await settle()
    expect(shown(element)).toBe('idle')
    expect(seen).toEqual([false, true, false])
  })

  it("is never true with an older copy's Lighthouse on the page", async () => {
    const { beacon } = defineSlow('lit:older')
    asOlder('app-older', 'lit:older')
    const element = host()
    await createLitNavigator(busyOf('lit:older'), { name: 'app-older' }).mount(element).ready
    void beacon.load()
    await settle()
    expect(shown(element)).toBe('idle')
  })
})

describe('useLighthouse (Lit)', () => {
  it("is the beacon's value, read in render: a change updates the element", async () => {
    const counter = defineCounter('lit:count')
    const element = host()
    await createLitNavigator(readerOf('lit:count')).mount(element).ready
    expect(shown(element)).toBe('0')

    ;(deepQuery(element, 'button') as HTMLButtonElement).click()
    await settle()
    expect(shown(element)).toBe('1')
    counter.set(5)
    await settle()
    expect(shown(element)).toBe('5')
  })

  it('two apps (mounts) on the page share the beacon', async () => {
    defineCounter('lit:shared')
    const [first, second] = [host(), host()]
    await createLitNavigator(readerOf('lit:shared'), { name: 'lit-a' }).mount(first).ready
    await createLitNavigator(readerOf('lit:shared'), { name: 'lit-b' }).mount(second).ready
    ;(deepQuery(first, 'button') as HTMLButtonElement).click()
    await settle()
    expect(shown(second)).toBe('1')
  })

  it('select: shows the selected value, updating only when it changes', async () => {
    const counter = defineCounter('lit:select')
    const element = host()
    const seen: unknown[] = []
    await createLitNavigator(readerOf('lit:select', (n) => (n % 2 ? 'odd' : 'even'), seen)).mount(element).ready
    expect(shown(element)).toBe('even')
    counter.set(3)
    await settle()
    expect(shown(element)).toBe('odd')
    counter.set(5)
    await settle()
    expect(seen).toEqual(['even', 'odd'])
  })

  it('subscribes from the first update, attributed to the app; ends with the element, again when it returns', async () => {
    defineCounter('lit:attributed')
    const element = host()
    const mounted = createLitNavigator(readerOf('lit:attributed'), { name: 'lit-glow' }).mount(element)
    await mounted.ready
    expect(beaconInfo('lit:attributed')!.subscribers).toEqual([{ app: 'lit-glow', count: 1 }])

    const root = element.firstElementChild!
    root.remove()
    expect(beaconInfo('lit:attributed')!.subscribers).toEqual([])
    element.append(root)
    expect(beaconInfo('lit:attributed')!.subscribers).toEqual([{ app: 'lit-glow', count: 1 }])
    mounted.unmount()
    expect(beaconInfo('lit:attributed')!.subscribers).toEqual([])
  })

  it('an element nested in the app finds its mount through the shadow roots', async () => {
    defineCounter('lit:nested')
    const element = host()
    const holder = holderOf('lit-nested-reader', readerOf('lit:nested'))
    await createLitNavigator(holder, { name: 'lit-nest' }).mount(element).ready
    await settle()
    expect(beaconInfo('lit:nested')!.subscribers).toEqual([{ app: 'lit-nest', count: 1 }])
  })

  it('an element not mounted through the adapter is unattributed (the page)', async () => {
    defineCounter('lit:plain')
    customElements.define('lit-plain-reader', readerOf('lit:plain'))
    const element = host()
    render(html`<lit-plain-reader></lit-plain-reader>`, element)
    await settle()
    expect(beaconInfo('lit:plain')!.subscribers).toEqual([{ app: null, count: 1 }])
  })

  it('a beacon defined after the element read it updates it', async () => {
    const element = host()
    await createLitNavigator(readerOf('lit:later')).mount(element).ready
    expect(shown(element)).toBe('undefined')
    defineCounter('lit:later').set(2)
    await settle()
    expect(shown(element)).toBe('2')
  })

  it('a write between the element’s first render and its subscription is shown', async () => {
    const counter = defineCounter('lit:between')
    const element = host()
    const mounted = createLitNavigator(readerOf('lit:between')).mount(element)
    counter.set(9)
    await mounted.ready
    await settle()
    expect(shown(element)).toBe('9')
  })

  it('types the value from MarinerState, or explicitly', () => {
    class Typed extends LitElement {
      readonly count = useLighthouse<number>(this, 'lit:typed')
      readonly label = useLighthouse<number, string>(this, 'lit:typed', (n) => String(n))
    }
    expectTypeOf<Typed['count']>().toEqualTypeOf<LighthouseValue<number>>()
    expectTypeOf<Typed['label']>().toEqualTypeOf<LighthouseValue<string>>()
  })
})

describe('useLighthouseEvent (Lit)', () => {
  it('listens while the element is in the page, attributed to its app', async () => {
    const heard: unknown[] = []
    class Listener extends LitElement {
      constructor() {
        super()
        useLighthouseEvent<number>(this, 'lit:ping', (payload, meta) => heard.push([payload, meta.app]))
      }
    }
    const element = host()
    const mounted = createLitNavigator(Listener, { name: 'lit-ear' }).mount(element)
    await mounted.ready
    forApp('lit-other').emit('lit:ping', 1)
    mounted.unmount()
    emit('lit:ping', 2)
    expect(heard).toEqual([[1, 'lit-other']])
  })
})

describe('useLighthouse (Lit) hydrating', () => {
  it("shows what the app's server render read (serverValue), then the page's value", async () => {
    // The page's value moved on before the island hydrated; the app's state script said what its render read
    forApp('lit-hyd').defineBeacon('lit:hydrate', { initial: 5 }).set(7)
    const runtime = (globalThis as Record<symbol, { restore(app: string, state: object, seen: unknown[]): void }>)[
      Symbol.for('mariner.lighthouse')
    ]
    runtime.restore('lit-hyd', {}, [['lit:hydrate', 5]])

    const element = host('hyd')
    serverDom(element, READER_HTML)
    const button = deepQuery(element, 'button')
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    Reader.seen = []
    await createLitNavigator(Reader, { name: 'lit-hyd' }).hydrate!(element, {}).ready
    await settle()

    expect(Reader.seen).toEqual([5, 7])
    expect(deepQuery(element, 'button')).toBe(button)
    expect(shown(element)).toBe('7')
    expect(errors).toEqual([])
  })
})
