// The <mariner-island> element. This file and index.ts are built into one browser module with no
// imports (`dist/island/index.mjs`, served as `mariner-island.js`): import types only, nothing at runtime
import type { LighthouseRuntime } from '../lighthouse/types'
import type { AnyProps, MarinerPage, MountedNavigator } from '../navigator/types'

/** The element's tag */
export const ISLAND_TAG = 'mariner-island'

/** When an island loads its app: at once (`eager`, the default), once it scrolls into view, or when the page is idle */
export type IslandLoading = 'eager' | 'visible' | 'idle'

/**
 * What `mariner-island:mount` and `mariner-island:error` carry: the island's `name` and its navigator URL, and
 * the release the app runs when the page's import map knows it (`window.__MARINER__.releases`). `hydrated`
 * (server rendering, experimental; `mariner-island:mount` only): the app started on the server's HTML
 */
export type IslandEventDetail = { name: string; src: string; release?: string; hydrated?: true }

/**
 * Where an island failed: its `props` (the attribute, the script `props-from` names, or its JSON script child)
 * are not a JSON object (or `props-from` names no such script), it has neither `name` nor `src`, the navigator
 * module did not load (or not within `timeout`), it exports no `navigator` with `mount`, `mount`, `update` or
 * `unmount` threw, or the app failed later (`render`: what the adapters report as `mariner:error`). `hydrate`
 * (server rendering, experimental): starting the app on the server's HTML failed, and the island shows that
 * HTML again; with `info: 'mismatch'` the HTML did not match, the framework fixed it, and the app runs
 */
export type IslandErrorPhase =
  | 'props'
  | 'src'
  | 'import'
  | 'navigator'
  | 'mount'
  | 'hydrate'
  | 'render'
  | 'update'
  | 'unmount'

/** An error's detail: the island's, where it failed, the error, and what the adapter said of it (`info`) */
export type IslandErrorDetail = IslandEventDetail & { phase: IslandErrorPhase; error: unknown; info?: string }

declare global {
  /**
   * App name → the props of its navigator, for typed islands (`MarinerIslandElement<'app1'>`).
   * `sail generate` fills it in `.mariner/mariner.d.ts` for every TypeScript app exporting a navigator
   */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged by the generated types
  interface MarinerIslands {}

  // oxlint-disable-next-line typescript/consistent-type-definitions -- the DOM's map, merged
  interface HTMLElementTagNameMap {
    'mariner-island': MarinerIslandElement
  }

  // oxlint-disable-next-line typescript/consistent-type-definitions -- the DOM's map, merged
  interface GlobalEventHandlersEventMap {
    'mariner-island:mount': CustomEvent<IslandEventDetail>
    'mariner-island:error': CustomEvent<IslandErrorDetail>
  }
}

/** The props of the app named `Name`, as `MarinerIslands` types them; any object for a name it does not have */
export type IslandProps<Name extends string> = Name extends keyof MarinerIslands ? MarinerIslands[Name] : AnyProps

/**
 * A navigator as the island finds it: v2 returns its mounted instance, a hand-written v1 one nothing; `hydrate`
 * when it can start on the server's HTML (server rendering)
 */
type LoadedNavigator = {
  mount(target: Element, props?: AnyProps): unknown
  hydrate?(target: Element, props?: AnyProps): unknown
}

let configuredBase: string | undefined

/**
 * The URL `name` resolves against: `{base}/{name}/navigator.js`. By default the directory this module is
 * served from (`/mariner-island.js` → `/`, `https://cdn.example.com/mfe/mariner-island.js` →
 * `https://cdn.example.com/mfe/`). Set it when a bundler serves this module from somewhere else
 * (`import 'mariner-fe/island'`); islands that start loading after the call use it
 */
export const setIslandBase = (base: string | URL) => {
  const url = new URL(base, document.baseURI).href
  configuredBase = url.endsWith('/') ? url : `${url}/`
}

/**
 * This module's own URL. Not written as `new URL('./', import.meta.url)`: Vite (in Vitest, and in an app
 * bundling `mariner-fe/island`) takes that for an asset reference and rewrites it
 */
const moduleUrl = import.meta.url

/** The directory of this module's own URL, unless `setIslandBase` set one */
export const islandBase = () => configuredBase ?? new URL('./', moduleUrl).href

/** The navigator URL of an island: `src` (resolved against the page), else `{base}/{name}/navigator.js` */
export const navigatorUrl = (name: string | null, src: string | null) => {
  if (src) return new URL(src, document.baseURI).href
  if (name) return new URL(`${encodeURIComponent(name)}/navigator.js`, islandBase()).href
  return null
}

type NavigatorModule = { navigator?: unknown }

/** How a navigator module is imported, and the release choice fetched (tests replace them: Node cannot import a page's URLs) */
export const loader = {
  import: (url: string) => import(/* @vite-ignore */ /* webpackIgnore: true */ url) as Promise<NavigatorModule>,
  fetch: (url: string) => fetch(url, { credentials: 'include' }),
}

/** Rejects when `promise` takes longer than `ms` (the promise itself goes on: a later island may use it) */
const withTimeout = <T>(promise: Promise<T>, ms: number, url: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`${url} did not load within ${ms} ms`)
      error.name = 'TimeoutError'
      reject(error)
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/** `performance.now()`, or 0 without `performance` */
const now = () => (typeof performance === 'undefined' ? 0 : performance.now())

/** What the page's import map noted (`window.__MARINER__`) */
const page = () => (globalThis as { __MARINER__?: MarinerPage }).__MARINER__

/** The release `app` runs, when the page's import map says (`window.__MARINER__.releases`; the adapters' copy) */
const releaseOf = (app: string): string | undefined => page()?.releases?.[app]

/** The `cargo-data.js` URLs preloaded already */
const preloaded = new Set<string>()

/** The releases the server chose for this page, when it has no import map (app → entry URL): asked once */
let choice: Promise<Record<string, string>> | undefined

/** Whether the server at `base` has no release choice, remembered for the tab (`remember`); storage may be off */
const noChoice = (base: string, remember?: boolean) => {
  const key = `mariner-choice:${base}`
  try {
    if (remember) sessionStorage.setItem(key, '1')
    return !!sessionStorage.getItem(key)
  } catch {
    return false
  }
}

/**
 * Asks the server which release each app runs for this page (`{base}_mariner/choice`, as `sail serve` and the
 * Nitro module answer it), with credentials: its cookies go, where a module import from another origin sends
 * none, so a canary keeps its side and an override applies. A server without it (a static host, `404`) is
 * remembered for the tab, and its apps load their `navigator.js`
 */
const askChoice = async (base: string): Promise<Record<string, string>> => {
  try {
    const response = await loader.fetch(`${base}_mariner/choice`)
    if (response.ok) {
      const {
        entries = {},
        releases,
        cargo,
      } = (await response.json()) as MarinerPage & {
        entries?: Record<string, string>
      }
      const noted = ((globalThis as { __MARINER__?: MarinerPage }).__MARINER__ ??= {})
      noted.releases ??= releases
      noted.cargo ??= cargo
      for (const app in entries) entries[app] = new URL(entries[app], base).href
      return entries
    }
  } catch {
    // No answer, or not one: as a server without it
  }
  noChoice(base, true)
  return {}
}

/**
 * The page's CSP nonce, for what the island adds to the page: `<meta property="csp-nonce">` (Vite's
 * convention), else `window.__MARINER__.nonce` (set by the page), else the runtime's own `<script>`, else the
 * first script with one. The `nonce` property first: a browser hides the attribute once the page has a policy
 */
const pageNonce = (own: HTMLScriptElement | undefined) => {
  const meta = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
  return (
    meta?.nonce ||
    meta?.getAttribute('nonce') ||
    meta?.content ||
    page()?.nonce ||
    own?.nonce ||
    document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ||
    ''
  )
}

/**
 * An app with runtime cargo (the import map notes it, `window.__MARINER__.cargo`): its `cargo-data.js` loads
 * with its navigator, not after it. A module preload with the credentials mode of this module's own script, as
 * the navigator's import of it will have, so that import reuses the module the preload fetched, and the page's
 * nonce. Not when the page embeds the app's cargo (server rendering): an `ssr` app's code reads that instead
 */
const preloadCargo = (app: string, url: string) => {
  const href = new URL('cargo-data.js', url).href
  if (page()?.cargo?.[app] !== 'runtime' || preloaded.has(href)) return
  if (document.querySelector(`script[data-mariner=cargo][data-app="${app}"]`)) return
  preloaded.add(href)
  const link = document.createElement('link')
  const script = [...document.scripts].find((one) => one.src === moduleUrl)
  const nonce = pageNonce(script)
  link.rel = 'modulepreload'
  link.href = href
  if (script?.crossOrigin) link.crossOrigin = script.crossOrigin
  if (nonce) link.nonce = nonce
  document.head.append(link)
}

/**
 * Measures `mariner:{app}:{phase}` from `start` until now (`performance.measure`), with the island's `id` when
 * it has one and the release when the page knows it; never throws. The island measures the import; the
 * adapters measure `mount`, `update` and `unmount` (React's until it committed)
 */
const measure = (app: string, phase: string, start: number, src: string, id: string) => {
  try {
    const release = releaseOf(app)
    performance.measure(`mariner:${app}:${phase}`, {
      start,
      detail: { app, src, ...(id && { id }), ...(release && { release }) },
    })
  } catch {
    // No performance timeline here: a measure is never worth an error
  }
}

/** Every navigator module is imported once, however many islands mount it */
const modules = new Map<string, Promise<NavigatorModule>>()

const importNavigator = (url: string) => {
  let module = modules.get(url)
  if (!module) {
    module = loader.import(url)
    modules.set(url, module)
    // A failed import may work later (the server was restarting): the next island tries again
    module.catch(() => modules.delete(url))
  }
  return module
}

/** The navigator URLs warned about already: a v1 navigator is reported once, not once per island */
const warnedV1 = new Set<string>()

/** Forgets the imported modules and the warnings given (tests) */
export const resetIslands = () => {
  modules.clear()
  warnedV1.clear()
  preloaded.clear()
  choice = undefined
  configuredBase = undefined
}

const isNavigator = (value: unknown): value is LoadedNavigator =>
  typeof value === 'object' && value !== null && typeof (value as LoadedNavigator).mount === 'function'

const isHandle = (value: unknown): value is MountedNavigator =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as MountedNavigator).update === 'function' &&
  typeof (value as MountedNavigator).unmount === 'function'

/** The `props` attribute: a JSON object; nothing (or blank) is no props */
export const parseProps = (json: string | null): AnyProps => {
  if (json === null || json.trim() === '') return {}
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`props must be a JSON object, got ${json}`)
  }
  return value as AnyProps
}

/** A `<script type="application/json">`: data a template wrote, never part of what an app renders */
const isJsonScript = (node: Node): node is HTMLScriptElement =>
  (node as Element).localName === 'script' && (node as HTMLScriptElement).type.toLowerCase() === 'application/json'

/**
 * A child holding the island's props as a template writes them: `<script type="application/json">` (one whose
 * `data-mariner` names another use, such as `cargo`, is not props)
 */
const isPropsScript = (node: Node): node is HTMLScriptElement =>
  isJsonScript(node) && (node.dataset.mariner ?? 'props') === 'props'

/** The element holds HTML to hydrate: a node that is neither blank text nor a JSON script */
const holdsHtml = (element: Element) =>
  [...element.childNodes].some((node) => !isJsonScript(node) && (node.nodeType !== 3 || node.textContent!.trim()))

/** Calls `load` once the element is in view; returns how to stop waiting */
const whenVisible = (element: Element, load: () => void) => {
  if (typeof IntersectionObserver === 'undefined') {
    load()
    return () => {}
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    observer.disconnect()
    load()
  })
  observer.observe(element)
  return () => observer.disconnect()
}

/** Calls `load` when the page is idle (`requestIdleCallback`, else a short timeout); returns how to stop waiting */
const whenIdle = (load: () => void) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(load, { timeout: 2000 })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(load, 200)
  return () => clearTimeout(id)
}

/**
 * A streamed island's attribute (server rendering, experimental): `stream`, its microfrontend's result still to come
 * (its children are a fallback); `stream="arriving"`, the result in the page, being swapped in
 */
const STREAMED = 'stream'

/**
 * The islands started while their children may still be coming (the parser adding them; a streamed island's result),
 * and what begins each once they are complete. A streamed result's marker begins those before it
 */
const waiting = new Map<Element, () => void>()

/** Calls `begin` once the document is parsed (the element's children with it); returns how to stop waiting */
const whenParsed = (begin: () => void) => {
  if (document.readyState !== 'loading') {
    begin()
    return null
  }
  document.addEventListener('DOMContentLoaded', begin, { once: true })
  return () => document.removeEventListener('DOMContentLoaded', begin)
}

// Outside a browser (a server render importing the package) there is no HTMLElement to extend
const ElementBase: typeof HTMLElement =
  typeof HTMLElement === 'undefined' ? (class {} as unknown as typeof HTMLElement) : HTMLElement

/**
 * `<mariner-island name="app1" props='{"title":"Hi"}' loading="visible">fallback</mariner-island>`: mounts
 * an app's navigator into itself (the light DOM, so the app's styles apply). The children are the
 * fallback: they show until the app replaces them, and stay when it fails. Props come from the `props`
 * attribute (JSON) or property (any object), whichever was set last; without either, from the
 * `<script type="application/json">` whose id `props-from` names (anywhere in the island's document, read when
 * the island starts and watched: a change to its text updates the app, so islands sharing one script update
 * together); without that, from a `<script type="application/json">` child, read once before the app mounts.
 * A change to `props` updates the app; a change to `name` or `src` mounts the other app; removing the element
 * unmounts it (moving it within one task does not). `timeout` (ms) gives up on a navigator module that takes
 * longer. With `ssr` (server rendering, experimental) the children are the app's HTML from the server: the first
 * start hydrates them (the navigator's `hydrate`) instead of mounting over them; a navigator without `hydrate`,
 * and any later start, mounts with that HTML as the fallback. It dispatches `mariner-island:mount` once mounted and `mariner-island:error` when anything fails,
 * the errors the adapters report (`mariner:error`) included (both bubble)
 */
export class MarinerIslandElement<Name extends string = string> extends ElementBase {
  static observedAttributes = ['name', 'src', 'props', 'props-from', STREAMED]

  #props: AnyProps = {}
  /** The `props` property was set: a props script does not count */
  #propsSet = false
  /** Why the `props` attribute (or script) is not a JSON object: nothing mounts until it is */
  #propsError: unknown = null
  #handle: MountedNavigator | null = null
  /** The navigator URL of the app mounted or loading */
  #url = ''
  /** Started (waiting, loading or mounted), not stopped since */
  #started = false
  /** Bumped by every stop: a load that finishes after it is dropped */
  #run = 0
  #cancelWait: (() => void) | null = null
  /**
   * The children the element started with, put back when it loads an app again. An `ssr` island's are a copy:
   * hydrating adopts (and may change) the nodes themselves
   */
  #fallback: Node[] | null = null
  /** No app started on the element's content yet, nor another app named: an `ssr` island's HTML is the server's */
  #pristine = true
  #disconnecting = false
  /** Started, but the `props` attribute was not a JSON object: valid props load the app */
  #blockedByProps = false
  /** The adapter reported that the app's mount failed (it put the fallback back itself) */
  #appFailed = false
  /** Watches the script `props-from` names, while the island runs */
  #watching: MutationObserver | null = null

  constructor() {
    super()
    // An adapter's error (`mariner:error` on its target, this element) is the island's too. Not one from
    // an island inside this one's app: that island reports its own
    this.addEventListener('mariner:error', (event) => {
      const { detail } = event
      if (event.target !== this || detail.phase === 'lighthouse' || detail.phase === 'helm') return
      const { phase, error, info } = detail
      // A mismatch is the framework's fix: the app runs on
      if (phase === 'mount' || (phase === 'hydrate' && info !== 'mismatch')) {
        this.#appFailed = true
        this.#handle = null
      }
      // The adapter logged it (or the app's own error handler had it)
      this.#report(phase, error, false, info)
    })
  }

  /** The app's props: the `props` attribute as JSON, or what was set here last */
  get props(): IslandProps<Name> {
    return this.#props as IslandProps<Name>
  }

  /**
   * New props: an object, or the `props` attribute's JSON (what React 19 and Vue set on a custom element's property
   * when an app renders `props` as a string: an island inside an app, `MarinerIsland`)
   */
  set props(value: IslandProps<Name> | string) {
    this.#propsSet = true
    if (typeof value === 'string') this.#take(() => parseProps(value))
    else {
      this.#props = { ...(value ?? {}) }
      this.#propsError = null
    }
    this.#propsChanged()
  }

  connectedCallback() {
    // Removed and put back in the same task (a move): the app stays as it is
    if (this.#disconnecting) {
      this.#disconnecting = false
      return
    }
    // `props` set on the element before it was defined is an own property, which hides the accessor
    if (Object.hasOwn(this, 'props')) {
      const value = (this as { props?: IslandProps<Name> | string }).props
      delete (this as { props?: unknown }).props
      // Not started yet: the setter only takes them
      this.props = value as IslandProps<Name>
    }
    this.#start()
  }

  // Moved with moveBefore(): connected throughout, nothing to do
  connectedMoveCallback() {}

  disconnectedCallback() {
    this.#disconnecting = true
    queueMicrotask(() => {
      if (!this.#disconnecting) return
      this.#disconnecting = false
      this.#stop()
    })
  }

  attributeChangedCallback(attribute: string, previous: string | null, value: string | null) {
    // `props-from` set again, even to the same id, reads the script again (one the page replaced)
    if (previous === value && attribute !== 'props-from') return
    // A streamed island's result swapped in (or none came by the end of the document): it begins
    if (attribute === STREAMED) {
      if (value === null) waiting.get(this)?.()
      return
    }
    if (attribute === 'props') {
      // Removed: back to the script `props-from` names, when the island has one
      if (value === null && this.#started && !this.#propsSet && this.hasAttribute('props-from')) this.#readSource()
      else this.#take(() => parseProps(value))
      this.#propsChanged()
      return
    }
    if (attribute === 'props-from') {
      if (this.#started && !this.#ownProps()) {
        this.#readSource()
        this.#propsChanged()
      }
      return
    }
    // `name` or `src`: another app (the server's HTML is not its). Unmount this one, then load that one. Not while a
    // streamed result gives the island its attributes: its own app's, for the HTML that comes with them
    if (this.#started && !this.hasAttribute(STREAMED)) {
      this.#pristine = false
      this.#restart()
    }
  }

  /** Props given to the island itself, the `props` attribute or property: they win over `props-from` and a script */
  #ownProps() {
    return this.#propsSet || this.hasAttribute('props')
  }

  /** New props from `read`, or why there are none (nothing mounts until there are) */
  #take(read: () => AnyProps) {
    try {
      this.#props = read()
      this.#propsError = null
    } catch (error) {
      this.#propsError = error
    }
  }

  /** The props changed while the island runs: a bad value is reported, valid ones start an island they blocked, else update the app */
  #propsChanged() {
    if (!this.#started) return
    if (this.#propsError) this.#report('props', this.#propsError)
    else if (this.#blockedByProps) this.#restart()
    else this.#update()
  }

  /**
   * Reads the props from the `<script type="application/json">` whose id `props-from` names (in the island's
   * document, or its shadow root), and watches it until the island stops: a change to its text is new props
   * (unless the island got a `props` attribute or property since). No such script is a `props` error
   */
  #readSource() {
    this.#watching?.disconnect()
    this.#watching = null
    const id = this.getAttribute('props-from') ?? ''
    const found = (this.getRootNode() as Partial<Pick<Document, 'getElementById'>>).getElementById?.(id)
    const script = found && isPropsScript(found) ? found : null
    this.#take(() => {
      if (!script) {
        throw new Error(
          `props-from: no <script type="application/json"> with id "${id}"${id[0] === '#' ? ' (an id, without #)' : ''}`,
        )
      }
      return parseProps(script.textContent)
    })
    if (!script) return
    this.#watching = new MutationObserver(() => {
      if (this.#ownProps()) return
      this.#take(() => parseProps(script.textContent))
      this.#propsChanged()
    })
    this.#watching.observe(script, { childList: true, characterData: true, subtree: true })
  }

  #restart() {
    this.#stop()
    this.#start()
  }

  #detail(): IslandEventDetail {
    const name = this.getAttribute('name') ?? ''
    const release = releaseOf(name)
    return release ? { name, src: this.#url, release } : { name, src: this.#url }
  }

  #report(phase: IslandErrorPhase, error: unknown, log = true, info?: string) {
    const detail = this.#detail()
    if (log) console.error(`[mariner-island] ${detail.name || detail.src || '(no name)'}: ${phase} failed`, error)
    this.dispatchEvent(
      new CustomEvent<IslandErrorDetail>('mariner-island:error', {
        bubbles: true,
        detail: { ...detail, phase, error, ...(info && { info }) },
      }),
    )
  }

  #start() {
    this.#started = true
    const run = this.#run
    // Begins once its children are complete: connected while the parser still adds them (they are the fallback), it
    // waits for the end of the document or a streamed result's marker after it; past it already (a runtime that loaded
    // late), at once. A streamed island waits for its result (`stream` removed); none by the end of the document: it
    // mounts over its fallback
    const begin = () => {
      if (run !== this.#run || this.hasAttribute(STREAMED) || !waiting.delete(this)) return
      this.#cancelWait?.()
      this.#cancelWait = null
      this.#begin(run)
    }
    waiting.set(this, begin)
    if (this.nextSibling && !this.hasAttribute(STREAMED)) return begin()
    const cancel = whenParsed(() => {
      if (this.getAttribute(STREAMED) === '') this.removeAttribute(STREAMED)
      begin()
    })
    if (cancel) this.#cancelWait = cancel
  }

  #begin(run: number) {
    const fromSource = !this.#ownProps() && this.hasAttribute('props-from')
    // The children are the fallback; an app loaded before left the element empty: show them again
    if (this.#fallback === null) {
      const nodes = [...this.childNodes]
      this.#fallback = this.hasAttribute('ssr') ? nodes.map((node) => node.cloneNode(true)) : nodes
      // The props a template wrote as a JSON script child, when nothing else gives any
      const script = nodes.find(isPropsScript)
      if (script && !this.#ownProps() && !fromSource) this.#take(() => parseProps(script.textContent))
    } else if (!this.hasChildNodes()) this.replaceChildren(...this.#fallback)
    // Props from the script `props-from` names: read (and watched) at every start
    if (fromSource) this.#readSource()

    const url = navigatorUrl(this.getAttribute('name'), this.getAttribute('src'))
    this.#url = url ?? ''
    if (!url) {
      this.#report('src', new Error('a <mariner-island> needs a name or a src'))
      return
    }
    if (this.#propsError) {
      this.#blockedByProps = true
      this.#report('props', this.#propsError)
      return
    }

    const load = () => {
      this.#cancelWait = null
      void this.#load(run, url)
    }
    const loading = this.getAttribute('loading') as IslandLoading | null
    if (loading === 'visible') this.#cancelWait = whenVisible(this, load)
    else if (loading === 'idle') this.#cancelWait = whenIdle(load)
    else load()
  }

  async #load(run: number, url: string) {
    let module: NavigatorModule
    const name = this.getAttribute('name') ?? ''
    // No import map on the page (it notes the releases, or dev's the runtime): the server's choice for it
    if (!this.getAttribute('src')) {
      const noted = page()
      const base = islandBase()
      choice ??= noted?.releases || noted?.island || noChoice(base) ? undefined : askChoice(base)
      if (choice) {
        url = (await choice)[name] ?? url
        if (run !== this.#run) return
      }
    }
    const start = now()
    const timeout = Number(this.getAttribute('timeout'))
    preloadCargo(name, url)
    try {
      module = await (timeout > 0 ? withTimeout(importNavigator(url), timeout, url) : importNavigator(url))
    } catch (error) {
      if (run === this.#run) this.#report('import', error)
      return
    }
    // Removed (its stop may be a microtask away), or switched to another app, while it loaded
    if (run !== this.#run || !this.isConnected) return
    measure(this.getAttribute('name') || 'navigator', 'import', start, url, this.id)

    const { navigator } = module
    if (!isNavigator(navigator)) {
      this.#report('navigator', new Error(`${url} exports no navigator with a mount function`))
      return
    }
    if (this.#propsError) {
      this.#blockedByProps = true
      this.#report('props', this.#propsError)
      return
    }
    this.#attach(navigator, url, run)
  }

  /**
   * Starts the app in the element and keeps its handle: mounts it (the app replaces the fallback), or, for an
   * `ssr` island still holding the server's HTML whose navigator has `hydrate`, hydrates it (server rendering,
   * experimental): its JSON scripts (a template's props) go first, so the app finds the HTML it rendered, and
   * `hydrate(this, props)` adopts that HTML. Everything after (the handle, `ready`, the events) is the same
   */
  #attach(navigator: LoadedNavigator, url: string, run: number) {
    let handle: unknown
    this.#appFailed = false
    const hydrating =
      this.#pristine && this.hasAttribute('ssr') && typeof navigator.hydrate === 'function' && holdsHtml(this)
    this.#pristine = false
    const phase = hydrating ? 'hydrate' : 'mount'
    try {
      if (hydrating) {
        for (const node of [...this.childNodes]) if (isJsonScript(node)) node.remove()
        handle = navigator.hydrate!(this, this.#props)
      } else handle = navigator.mount(this, this.#props)
    } catch (error) {
      this.#failed(error, phase)
      return
    }
    // The adapter caught the failure, put the fallback back and reported it (the listener above)
    if (this.#appFailed) return
    if (isHandle(handle)) {
      this.#handle = handle
    } else if (!warnedV1.has(url)) {
      warnedV1.add(url)
      console.warn(
        `[mariner-island] ${url}: mount() returned no { update, unmount } (a navigator of contract v1), so islands cannot update or unmount it`,
      )
    }
    const mounted = () => {
      if (run !== this.#run || this.#appFailed) return
      const detail = this.#detail()
      this.dispatchEvent(
        new CustomEvent<IslandEventDetail>('mariner-island:mount', {
          bubbles: true,
          detail: hydrating ? { ...detail, hydrated: true } : detail,
        }),
      )
    }
    // An app whose first render comes after mount() returned (React) says when it is in: its `ready`
    const ready = isHandle(handle) ? handle.ready : undefined
    if (typeof ready?.then !== 'function') {
      mounted()
      return
    }
    ready.then(mounted, (error: unknown) => {
      // The adapters report their own (the listener above); a hand-written navigator's ready failed
      if (run !== this.#run || this.#appFailed) return
      const failed = this.#handle
      this.#handle = null
      try {
        failed?.unmount()
      } catch {
        // The fallback goes back either way
      }
      this.#failed(error, phase)
    })
  }

  /** Mounting (or hydrating) failed: the fallback shows, whatever the app left, and the error goes out */
  #failed(error: unknown, phase: IslandErrorPhase) {
    if (this.#fallback) this.replaceChildren(...this.#fallback)
    this.#report(phase, error)
  }

  #update() {
    if (!this.#handle) return
    try {
      this.#handle.update(this.#props)
    } catch (error) {
      this.#report('update', error)
    }
  }

  #stop() {
    this.#run++
    this.#started = false
    waiting.delete(this)
    this.#blockedByProps = false
    this.#cancelWait?.()
    this.#cancelWait = null
    this.#watching?.disconnect()
    this.#watching = null
    const handle = this.#handle
    this.#handle = null
    if (!handle) return
    try {
      handle.unmount()
    } catch (error) {
      this.#report('unmount', error)
    }
  }
}

/**
 * `<mariner-swap>` (server rendering, experimental: a streamed page). The marker a backend writes after a
 * microfrontend's result, `<template data-mariner-result="{app}">`: its head part (CSS file, cargo, Lighthouse and Pinia
 * state, the renders' heads) and a `<template data-mariner-island="{id}">` per island, holding the island's attributes
 * (its pinned `src`; `ssr` with the server's HTML, its content). Connected as the parser inserts it, after the template
 * closed: it begins the islands before it that wait for the end of the document (their children are complete), moves
 * the head part into `document.head` (the Lighthouse state handed to the page's Lighthouse when one runs: else it reads
 * it when installed), and once the stylesheets loaded (or failed) gives each island its attributes and HTML (keeping its
 * JSON scripts, its props) and removes its `stream`: it begins at once, hydrating that HTML. A bare one (a page streamed
 * in order: after each island) begins the islands before it and removes itself. Written `hidden`, so it is no box in
 * any layout before the runtime runs or without JavaScript. No inline script: nothing for a CSP or Trusted Types
 */
class MarinerSwap extends ElementBase {
  connectedCallback() {
    // Before it in the document, not around it: complete
    for (const [island, begin] of waiting) if ((island.compareDocumentPosition(this) & 21) === 4) begin()
    const result = this.previousElementSibling
    if (!(result instanceof HTMLTemplateElement)) {
      // A bare marker (a page streamed in order, after an island): its work done, it leaves the page, so no layout
      // counts it. A microtask later: an island a runtime loading late upgrades right after it (`defineIsland`) still
      // sees that the parser has passed it
      queueMicrotask(() => this.remove())
      return
    }
    const islands: [HTMLTemplateElement, Element][] = []
    const loads: Promise<unknown>[] = []
    for (const part of [...result.content.children]) {
      if (part.matches('template[data-mariner-island]')) {
        const island = document.getElementById(part.getAttribute('data-mariner-island')!)
        island?.setAttribute(STREAMED, 'arriving')
        if (island) islands.push([part as HTMLTemplateElement, island])
        continue
      }
      if (part.matches('link[rel=stylesheet]')) {
        loads.push(
          new Promise((done) => {
            part.addEventListener('load', done)
            part.addEventListener('error', done)
          }),
        )
      }
      document.head.append(part)
      if (part.matches('script[data-mariner=lighthouse]')) {
        try {
          const { state, seen } = JSON.parse(part.textContent!) as {
            state?: Record<string, unknown>
            seen?: [string, unknown][]
          }
          ;(globalThis as { [key: symbol]: LighthouseRuntime | undefined })[
            Symbol.for('mariner.lighthouse')
          ]?.restore?.(part.getAttribute('data-app'), state, seen)
        } catch {
          // Not the server's shape: nothing to restore
        }
      }
    }
    void Promise.all(loads).then(() => {
      for (const [part, island] of islands) {
        for (const { name, value } of part.attributes)
          if (name !== 'data-mariner-island') island.setAttribute(name, value)
        if (part.hasAttribute('ssr'))
          island.replaceChildren(...[...island.childNodes].filter(isJsonScript), part.content)
        island.removeAttribute(STREAMED)
      }
      result.remove()
      this.remove()
    })
  }
}

/**
 * Defines `<mariner-island>`, unless it is defined already (or there is no `customElements`: outside a browser), and
 * `<mariner-swap>` first: a runtime that loads after a stream's results swaps them before any island begins
 */
export const defineIsland = () => {
  if (typeof customElements === 'undefined' || customElements.get(ISLAND_TAG)) return
  customElements.define('mariner-swap', MarinerSwap)
  customElements.define(ISLAND_TAG, MarinerIslandElement)
}

/** What `mountIsland` mounts: `name` or `src`, as on the element, and the rest of its attributes */
export type MountIslandOptions<Name extends string = string> = {
  /** The app: `{base}/{name}/navigator.js` */
  name?: Name
  /** The navigator module's URL, in place of `name` */
  src?: string
  props?: IslandProps<Name>
  /** What shows until the app mounts, and after it fails: text, or a node. Without it, what the target holds */
  fallback?: string | Node
  loading?: IslandLoading
  /** Gives up on a navigator module that takes longer (ms): an `import` error */
  timeout?: number
  /**
   * Server rendering (experimental): the target holds the app's server HTML for these props, which the island
   * hydrates instead of mounting over it (its `ssr` attribute). Leave `fallback` out: the target's content is the
   * HTML, and `unmount` puts it back as it was
   */
  ssr?: boolean
}

/** How a `mountIsland` went: mounted, or where it failed (`target`: the target matched nothing) */
export type MountIslandResult =
  | { mounted: true }
  | { mounted: false; phase: IslandErrorPhase | 'target'; error: unknown }

export type MountedIsland<Name extends string = string> = {
  /** The `<mariner-island>` holding the app; null when there was nowhere to put it */
  element: MarinerIslandElement<Name> | null
  /** Settles when the app mounted or failed (the island's first `mariner-island:mount` or `:error`); never rejects */
  ready: Promise<MountIslandResult>
  /** Gives the app new props (as the element's `props`) */
  update(props: IslandProps<Name>): void
  /** Removes the island (unmounting the app) and puts back what the target held */
  unmount(): void
}

/**
 * Mounts an app from JavaScript as an island would, and never throws: a `<mariner-island>` goes into
 * `target` (a CSS selector, or an element) holding the fallback (`fallback`, else the target's content), and
 * anything that fails (the target, the import, the timeout, the mount) leaves the fallback showing and
 * settles `ready` with where it failed. `mariner-island:error` and `:mount` go out from the island as usual
 */
export const mountIsland = <Name extends string = string>(
  target: string | Element,
  options: MountIslandOptions<Name>,
): MountedIsland<Name> => {
  let host: Element | null
  try {
    defineIsland()
    host = typeof target === 'string' ? document.querySelector(target) : target
    if (!host) throw new Error(`mariner: no element matches the mount target "${target as string}"`)
  } catch (error) {
    console.error('[mariner-island] mountIsland: no target', error)
    return {
      element: null,
      ready: Promise.resolve({ mounted: false, phase: 'target', error }),
      update() {},
      unmount() {},
    }
  }

  const parent = host
  const island = document.createElement(ISLAND_TAG) as MarinerIslandElement<Name>
  for (const attribute of ['name', 'src', 'loading', 'timeout'] as const) {
    const value = options[attribute]
    if (value !== undefined) island.setAttribute(attribute, String(value))
  }
  if (options.ssr) island.setAttribute('ssr', '')
  if (options.props) island.props = options.props
  const kept = [...parent.childNodes]
  // The server's HTML goes into the island and is hydrated there: a copy of it is what goes back
  const restore = options.ssr ? kept.map((node) => node.cloneNode(true)) : kept
  const { fallback } = options
  if (fallback === undefined) island.append(...kept)
  else island.append(typeof fallback === 'string' ? document.createTextNode(fallback) : fallback)

  const ready = new Promise<MountIslandResult>((resolve) => {
    island.addEventListener('mariner-island:mount', () => resolve({ mounted: true }), { once: true })
    island.addEventListener(
      'mariner-island:error',
      (event) => resolve({ mounted: false, phase: event.detail.phase, error: event.detail.error }),
      { once: true },
    )
  })
  parent.replaceChildren(island)

  return {
    element: island,
    ready,
    update(props) {
      island.props = props
    },
    unmount() {
      if (!island.isConnected) return
      island.remove()
      parent.replaceChildren(...restore)
    },
  }
}
