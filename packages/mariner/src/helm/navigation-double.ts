// A Navigation API for Helm's tests (jsdom has none), faithful to what Helm uses: `navigate` events
// (`intercept` with its options and handlers, `canIntercept` (same origin), `cancelable` (traversals: as
// `cancelableTraversals` says), `signal`, `navigationType`, `hashChange`, `destination` with its `getState()`,
// `info`, `sourceElement`, `downloadRequest`, `formData`, `preventDefault`), `navigation.navigate`/`reload`/
// `traverseTo`/`back`/`forward` with their `committed`/`finished` promises, `currentEntry` (`url`, `key`, `index`,
// `getState()`), `entries()`, `transition`, `currententrychange`, `navigatesuccess`/`navigateerror`. A newer
// navigation aborts the ongoing one. Traversals start in a later task, as the browser's do. An intercepted or
// same-document navigation commits at once (jsdom's location follows through `history.replaceState`, which fires
// nothing); one that would load a document is recorded in `loads` and changes nothing. Not part of the package
type Kind = 'push' | 'replace' | 'reload' | 'traverse'

/** What starts a navigation: the browser's side of a link click, a form, a script */
export type NavigationSpec = {
  type: Kind
  url: string
  state?: unknown
  info?: unknown
  key?: string
  sourceElement?: Element | null
  userInitiated?: boolean
  downloadRequest?: string | null
  formData?: FormData | null
  cancelable?: boolean
}

type Result = { committed: Promise<NavigationHistoryEntry>; finished: Promise<NavigationHistoryEntry> }

const results = () => {
  const committed = Promise.withResolvers<NavigationHistoryEntry>()
  const finished = Promise.withResolvers<NavigationHistoryEntry>()
  committed.promise.catch(() => {})
  finished.promise.catch(() => {})
  return { committed, finished, result: { committed: committed.promise, finished: finished.promise } as Result }
}

let ids = 0

class Entry extends EventTarget {
  readonly id = String(++ids)
  readonly sameDocument = true
  ondispose = null
  constructor(
    readonly url: string,
    readonly key: string,
    public index: number,
    private state: unknown,
  ) {
    super()
  }
  getState() {
    return this.state === undefined ? undefined : structuredClone(this.state)
  }
  setState(state: unknown) {
    this.state = state
  }
}

/** The double, and what the tests read of it */
export class NavigationDouble extends EventTarget {
  /** Navigations nobody intercepted that would load a document: what the browser would load */
  readonly loads: { url: string; type: Kind }[] = []
  /** Links the browser would open elsewhere (another tab or window) */
  readonly opened: string[] = []
  /** Each `intercept()`'s options */
  readonly intercepts: NavigationInterceptOptions[] = []
  /** Whether a traversal's `navigate` event is cancelable (the browser allows one per user activation) */
  cancelableTraversals = true
  transition: NavigationTransition | null = null
  activation = null
  oncurrententrychange = null
  onnavigate = null
  onnavigateerror = null
  onnavigatesuccess = null
  #entries: Entry[]
  #index = 0
  #keys = 0
  #ongoing: { controller: AbortController; reject: (error: unknown) => void } | undefined

  constructor() {
    super()
    this.#entries = [new Entry(location.href, this.#key(), 0, undefined)]
  }

  #key() {
    return `key-${++this.#keys}`
  }

  get currentEntry() {
    return this.#entries[this.#index]
  }

  get canGoBack() {
    return this.#index > 0
  }

  get canGoForward() {
    return this.#index < this.#entries.length - 1
  }

  entries() {
    return [...this.#entries]
  }

  navigate(url: string | URL, options: NavigationNavigateOptions = {}): Result {
    const href = new URL(url, location.href).href
    const replace = options.history === 'replace' || (options.history !== 'push' && href === location.href)
    return this.start({ type: replace ? 'replace' : 'push', url: href, state: options.state, info: options.info })
  }

  reload(options: NavigationReloadOptions = {}): Result {
    return this.start({ type: 'reload', url: location.href, state: options.state, info: options.info })
  }

  traverseTo(key: string, options: NavigationOptions = {}): Result {
    const entry = this.#entries.find((candidate) => candidate.key === key)
    const { committed, finished, result } = results()
    if (!entry) {
      const error = new DOMException('no such entry', 'InvalidStateError')
      committed.reject(error)
      finished.reject(error)
    } else if (entry === this.currentEntry) {
      committed.resolve(entry)
      finished.resolve(entry)
    } else {
      // A traversal starts in a later task
      setTimeout(() => {
        const started = this.start({
          type: 'traverse',
          url: entry.url,
          key,
          info: options.info,
          cancelable: this.cancelableTraversals,
        })
        started.committed.then(committed.resolve, committed.reject)
        started.finished.then(finished.resolve, finished.reject)
      })
    }
    return result
  }

  back(options?: NavigationOptions) {
    return this.traverseTo(this.#entries[this.#index - 1]?.key ?? '', options)
  }

  forward(options?: NavigationOptions) {
    return this.traverseTo(this.#entries[this.#index + 1]?.key ?? '', options)
  }

  updateCurrentEntry({ state }: NavigationUpdateCurrentEntryOptions) {
    this.currentEntry.setState(state)
  }

  /** A link click as the browser runs it: the page's listeners first, then (unless one took it) the navigation */
  click(anchor: HTMLAnchorElement, init: MouseEventInit = {}) {
    let taken = false
    const last = (event: Event) => {
      taken = event.defaultPrevented
      // jsdom's own navigation of the link: not implemented, and this double's to do
      event.preventDefault()
    }
    window.addEventListener('click', last, { once: true })
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...init }))
    window.removeEventListener('click', last)
    if (taken) return
    if (init.ctrlKey || init.metaKey || init.shiftKey || (anchor.target && anchor.target !== '_self'))
      return void this.opened.push(anchor.href)
    this.start({
      type: anchor.href === location.href ? 'replace' : 'push',
      url: anchor.href,
      sourceElement: anchor,
      userInitiated: true,
      downloadRequest: anchor.hasAttribute('download') ? anchor.download : null,
    })
  }

  /** Starts a navigation as the browser would for `spec` (a form, a link, a script) */
  start(spec: NavigationSpec): Result {
    const { committed, finished, result } = results()
    const abort = new DOMException('aborted', 'AbortError')
    this.#ongoing?.controller.abort(abort)
    this.#ongoing?.reject(abort)
    const destination = new URL(spec.url)
    const current = new URL(location.href)
    const target = spec.type === 'traverse' ? this.#entries.find((entry) => entry.key === spec.key) : undefined
    const hashChange =
      (spec.type === 'push' || spec.type === 'replace') &&
      destination.hash !== current.hash &&
      destination.href.split('#')[0] === current.href.split('#')[0]
    const canIntercept = destination.origin === current.origin
    const controller = new AbortController()
    const handlers: NavigationInterceptHandler[] = []
    let intercepted = false
    const event = new Event('navigate', { cancelable: spec.cancelable ?? true })
    const index = target ? target.index : spec.type === 'push' ? this.#index + 1 : this.#index
    const state = target ? target.getState() : spec.state
    Object.assign(event, {
      navigationType: spec.type,
      canIntercept,
      hashChange,
      info: spec.info,
      signal: controller.signal,
      userInitiated: spec.userInitiated ?? false,
      sourceElement: spec.sourceElement ?? null,
      downloadRequest: spec.downloadRequest ?? null,
      formData: spec.formData ?? null,
      hasUAVisualTransition: false,
      destination: {
        url: destination.href,
        key: target?.key ?? '',
        id: target?.id ?? '',
        index,
        sameDocument: Boolean(target) || hashChange,
        getState: () => (state === undefined ? undefined : structuredClone(state)),
      },
      intercept: (options: NavigationInterceptOptions = {}) => {
        if (!canIntercept) throw new DOMException('cannot intercept', 'SecurityError')
        intercepted = true
        this.intercepts.push(options)
        if (options.handler) handlers.push(options.handler)
      },
      scroll() {},
    })
    this.#ongoing = {
      controller,
      reject(error) {
        committed.reject(error)
        finished.reject(error)
      },
    }
    this.dispatchEvent(event)
    if (event.defaultPrevented) {
      this.#ongoing = undefined
      controller.abort(abort)
      committed.reject(abort)
      finished.reject(abort)
      return result
    }
    if (!intercepted && !hashChange && !target) {
      this.#ongoing = undefined
      this.loads.push({ url: destination.href, type: spec.type })
      return result
    }
    // The commit: the entries, the location, `currententrychange`
    const from = this.currentEntry
    if (target) this.#index = target.index
    else if (spec.type === 'push') {
      this.#entries.splice(this.#index + 1)
      this.#entries.push(new Entry(destination.href, this.#key(), ++this.#index, spec.state))
    } else this.#entries[this.#index] = new Entry(destination.href, from.key, this.#index, spec.state)
    history.replaceState(history.state, '', destination.href)
    this.transition = {
      navigationType: spec.type,
      from,
      committed: committed.promise.then(() => {}),
      finished: finished.promise.then(() => {}),
    } as NavigationTransition
    this.transition.committed.catch(() => {})
    this.transition.finished.catch(() => {})
    this.dispatchEvent(Object.assign(new Event('currententrychange'), { navigationType: spec.type, from }))
    committed.resolve(this.currentEntry)
    const done = (error?: unknown, failed = false) => {
      if (controller.signal.aborted) return
      this.#ongoing = undefined
      this.transition = null
      if (failed) {
        this.dispatchEvent(new ErrorEvent('navigateerror', { error }))
        finished.reject(error)
      } else {
        this.dispatchEvent(new Event('navigatesuccess'))
        finished.resolve(this.currentEntry)
      }
    }
    Promise.all(handlers.map(async (handler) => handler())).then(
      () => done(),
      (error: unknown) => done(error, true),
    )
    return result
  }
}

/** Puts a new double at `globalThis.navigation` (before Helm is created) and returns it */
export const installNavigation = () => {
  const double = new NavigationDouble()
  Object.defineProperty(globalThis, 'navigation', { value: double, configurable: true, writable: true })
  return double
}

/** Takes the double away: the page has no Navigation API again */
export const uninstallNavigation = () => {
  Reflect.deleteProperty(globalThis, 'navigation')
}
