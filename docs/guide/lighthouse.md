# Lighthouse: Shared State and Events

**Lighthouse** (`mariner-fe/lighthouse`) is the page's store and event hub: every microfrontend on a page reads and writes the same state and hears the same events, whatever its framework (Vue, React, plain JavaScript) and whichever bundle it came in, and so does the host page. It is small (about 3.9 kB gzipped, loaded once per page and only when an app uses it), typed by the apps themselves, and checked by [`sail check`](./check) before a deploy.

```ts
// app1 (Vue): owns the cart
import { emit, lighthouse } from 'mariner-fe/lighthouse'

export const cart = lighthouse('cart', () => [], { owner: true })

export const addToCart = (item: CartItem) => {
  cart.update((items) => [...items, item])
  emit('cart:add', item)
}
```

```tsx
// app3 (React): reads it
import { useLighthouse } from 'mariner-fe/lighthouse/react'

const [count] = useLighthouse('cart', { select: (cart) => cart?.length ?? 0 })
```

```html
<!-- The host page: hears of it through the import map -->
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { on } from 'mariner-fe/lighthouse'
  on('cart:add', (item, { app }) => console.log(`${app} added ${item.name}`))
</script>
```

The playground has this cart: app1's "Ship's store" adds to it, app3 shows the count and the total and asks app1 to clear it, and the client pages log each `cart:add` (`playground/app1/src/cart.ts`, `playground/app3/src/CartSummary.tsx`, `playground/client/index/index.html`).

## Why

Microfrontends on one page often need a little state in common: the cart, the signed-in user, the selected locale, a filter. The ways to share it differ in who owns it and how far it reaches:

|               | [Props](./navigators#typing-props)              | Lighthouse                                                            | A store app (`navigator:shared`, [example](../examples/shared-state))                   |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Who writes it | The host page (or the app that mounts another)  | Any app, the host page; a slice may have one owner                    | The store's app and those importing it                                                  |
| Who reads it  | The mounted app                                 | Every app and the host page                                           | Apps importing the store                                                                |
| Frameworks    | Any                                             | Any: Vue, React, plain JavaScript, the page                           | The store's (Pinia: Vue apps on one shared Vue)                                         |
| Coupling      | The page knows the app's props                  | A key and its type: no app imports another                            | An import of the store app (`navigator:shared`): a deploy of it can break its importers |
| Reactivity    | `update(props)`                                 | Shallow signals: replace values                                       | The framework's (deep, with Pinia)                                                      |
| Good for      | Configuring an instance: a title, an id, a mode | State and events every app may need: cart, user, locale, "item added" | Rich state of a group of same-framework apps                                            |

Props stay the way to configure one instance. A store app stays fine for apps of one framework that share it anyway. Lighthouse is for what crosses frameworks and apps that should not import each other.

## Slices

A slice is one value under a key, shared by the whole page: `lighthouse(key, init?, options?)` returns it.

```ts
import { lighthouse } from 'mariner-fe/lighthouse'

const locale = lighthouse('locale', () => 'en') // created with 'en' unless it has a value already
const user = lighthouse('user') // read only: undefined until an app or the page sets it

locale.get() // 'en' (inside an effect or a computed, a dependency)
locale.peek() // 'en' (never a dependency)
locale.set('de') // every reader on the page sees 'de'
locale.update((current) => current.toUpperCase())
const stop = locale.subscribe((value) => (document.documentElement.lang = value)) // now and after each change
```

Every call with a key returns that key's one slice, whichever app makes it. `init` gives the first value only: the first app to give one wins, and a slice read before any app gave one is `undefined`, so a reader may load before the app that creates it. `subscribe` is the Svelte store contract (call it, get the value at once and after each change, call the returned function to stop).

### Shallow: Replace, Never Mutate

A slice holds one value and compares values with `Object.is`: `set` notifies the readers when the new value is another one. A change made inside the value is not a change of the slice and notifies no one, so write a new value:

```ts
const cart = lighthouse('cart', () => ({ items: [] as CartItem[], coupon: null as string | null }))

// ❌ the same object: no reader hears of it (and in development it throws: see below)
cart.peek().items.push(item)

// ✅ a new value
cart.update((current) => ({ ...current, items: [...current.items, item] }))
```

For deep updates, [Immer](https://immerjs.github.io/immer/)'s curried `produce` fits `update`: it hands a draft to change and returns a new value that shares what did not change:

```ts
import { produce } from 'immer'

cart.update(
  produce((draft) => {
    draft.items.push(item)
    draft.coupon = null
  }),
)
```

This is a deliberate choice: no proxies, no deep tracking. A value read from a slice is the value written, so it crosses frameworks (Vue's reactivity, React's `Object.is` checks) without surprises. In development, every value set is deep-frozen (plain objects and arrays), so a mutation throws where it happens instead of failing silently.

### Derived Values and Effects

```ts
import { batch, computed, effect, lighthouse, untracked } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart', () => [] as CartItem[])
const total = computed(() => cart.get().reduce((sum, item) => sum + item.price, 0)) // lazy, cached

const stop = effect(() => {
  document.title = `Cart: €${total.get()}` // runs now, and again when the total changes
  return () => {} // optional cleanup, before each re-run and on stop
})

batch(() => {
  cart.set([])
  lighthouse('coupon').set(null)
}) // effects run once, at the end

effect(() => {
  console.log(
    cart.get().length,
    untracked(() => total.get()),
  ) // the total is no dependency
})
```

`get()` inside an effect or a computed makes the slice a dependency; `peek()` and `untracked` do not. An effect's error (or a subscriber's, a computed's a subscriber reads) is reported as a [`mariner:error`](#errors), never thrown into the app whose write ran it.

## Events

Not everything is state. An event is a message to whoever listens, with a payload that is neither stored nor frozen:

```ts
import { emit, on } from 'mariner-fe/lighthouse'

const off = on('cart:add', (item, { app, at }) => {
  console.log(`${app} added ${item.name} at ${new Date(at).toISOString()}`)
})
emit('cart:add', { id: 'compass', name: 'Compass', price: 24 })
off()
```

The listener gets the emitting app's name (`null` for the host page) and the time. A listener added while an event is being emitted hears the next one. A listener's error is a `mariner:error` (`info: 'listener'`): the other listeners still run, and the emitter never sees it.

## Types

An app declares the slices and events it knows in `MarinerState` and `MarinerEvents`, global interfaces, in any TypeScript module its navigator reaches:

```ts
// app1/src/cart.ts
export type CartItem = { id: string; name: string; price: number }

declare global {
  interface MarinerState {
    cart: CartItem[]
  }
  interface MarinerEvents {
    'cart:add': CartItem
    'cart:clear': void // no payload: emit('cart:clear')
  }
}
```

Then the key and event names are checked and typed everywhere: `lighthouse('cart', () => [])` is a `Slice<CartItem[]>`, `lighthouse('cart')` (no `init`) a `Slice<CartItem[] | undefined>`, `emit('cart:add', 'oops')` is an error, and so is `cart.set(42)`. A key nothing declares takes an explicit type (`lighthouse<Theme>('theme')`) or is `unknown`.

[Type generation](./type-generation) carries the `declare global` blocks into `.mariner/mariner.d.ts`, so the other apps see app1's declarations once their `tsconfig.json` includes that file:

```json
// app3/tsconfig.json
{ "include": ["./navigator.ts", "src", "../.mariner/mariner.d.ts"] }
```

```tsx
// app3/src/CartSummary.tsx: app1's type, without importing app1
type Cart = MarinerState['cart'] | undefined
```

Two apps that declare one key with types that are not assignable to each other are a [`sail check --types`](#sail-check) problem.

## In Vue: `mariner-fe/lighthouse/vue`

```vue
<script setup lang="ts">
import { computed } from 'vue'
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'

const cart = useLighthouse('cart') // Ref<CartItem[] | undefined>
const count = computed(() => cart.value?.length ?? 0)

useLighthouseEvent('cart:clear', () => {
  cart.value = [] // sets the slice for the page
})
</script>

<template>
  <p>{{ count }} in the cart</p>
</template>
```

`useLighthouse(key, { init?, owner? })` returns a ref: reading `.value` reads the slice (a dependency of the render, a `computed`, a `watch`), assigning it sets the slice. Both functions stop when the component's scope ends. `vue` is a peer: the binding uses the app's own Vue.

## In React: `mariner-fe/lighthouse/react`

```tsx
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/react'
import { emit } from 'mariner-fe/lighthouse'

const itemCount = (cart: MarinerState['cart'] | undefined) => cart?.length ?? 0

export function CartSummary() {
  const [count] = useLighthouse('cart', { select: itemCount }) // renders again only when the count changes
  const [locale, setLocale] = useLighthouse('locale', { init: () => 'en' })
  useLighthouseEvent('cart:add', (item) => console.log('added', item.name))

  return <button onClick={() => emit('cart:clear')}>Clear {count}</button>
}
```

`useLighthouse(key, { init?, owner?, select? })` is `useState` for the page: `[value, set]`, where `set` takes a value or an updater function. `select` picks what the component renders; it renders again only when the selection changes (`Object.is`), so keep `select` stable (a module-level function) or cheap. React hears of a change one microtask after the write (once per microtask, however many writes), which keeps a write during another component's render legal; in tests, `await` (or `act`) after a write before reading the DOM. `react` is a peer.

## In Plain JavaScript

The core works anywhere: subscribe in `mount`, stop in `unmount`.

```ts
// navigator.ts of a hand-written app
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { lighthouse } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart')

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    const stop = cart.subscribe((items) => (element.textContent = `${items?.length ?? 0} in the cart`))
    return { update() {}, unmount: stop }
  },
})
```

## On the Host Page

The host page uses the same API by name, through the [import map](./import-maps): every `importmap.js` (`sail dev`'s, a linked build's names-only map, an `--import-map` build's full map, `sail serve`'s) maps `mariner-fe/lighthouse` to the page's one core whenever the dir has it, so a module after the tag imports it:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { lighthouse, on } from 'mariner-fe/lighthouse'

  on('cart:add', (item, { app }) => analytics.track('add_to_cart', { app, id: item.id }))
  lighthouse('user').set({ id: 42, name: 'Ada' }) // the page knows who signed in
</script>
```

What the page does is unattributed (`app: null`): it may write any slice, owned or not, as the page owns the apps. A build's map names the core when an app of the dir uses Lighthouse (otherwise the dir has no core to load); `sail dev`'s always does. A page bundled by its own bundler can install `mariner-fe` and import `mariner-fe/lighthouse` from it: that copy joins the page's one runtime ([below](#how-it-loads)). An `--import-map` build's map has root-relative URLs: from a page on another origin, build it with [`--public-url`](./import-maps#serving-from-another-origin).

## Ownership

A slice may have an owner: the one app that writes it. `owner: true` claims it for the app making the call, a string for the app named:

```ts
// app1
export const cart = lighthouse('cart', () => [], { owner: true })
```

```ts
// app3: may read the cart, not write it
const cart = lighthouse('cart')
cart.set([]) // refused
```

A write of another app to an owned slice is refused in every mode: the value stays and a [`mariner:error`](#errors) is dispatched with `info: 'owner'` and the key (so the overlay and the page's monitoring see it). In development the write also throws at the writer (`mariner lighthouse: "cart" is owned by app1, app3 may not write it`), so the mistake shows where it is made; in production it does not throw. The host page's own writes are never refused. A second, different claim of an owned slice is reported the same way and ignored; the same claim again is fine.

The owner pattern for the others is an event: app3 asks, app1 writes.

```ts
// app1
on('cart:clear', () => cart.set([]))
// app3
emit('cart:clear')
```

Who "the app" is comes from the build: each app's own `import … from 'mariner-fe/lighthouse'` is bound to the app's name ([below](#how-it-loads)). The Vue and React bindings take it from the adapter that mounted the component, which names the app by its `name` option, else the `<mariner-island>` it mounts in, else `navigator`:

::: tip Give the adapter the app's name
The bindings attribute a component's calls to the app the adapter names: its `name` option, else the island it mounts in. An app mounted with `navigator.mount()` outside an island and without `name` is the page to them (unattributed): its writes are allowed, also to a slice its app owns, but the overlay and the errors cannot say which app made them. Pass the name to keep them attributed: `createVueNavigator(App, { name: 'app1' })`, `createReactNavigator(App, { name: 'app3' })`. See [The App's Name](./navigators#the-app-s-name).
:::

## Persistence and Sync

```ts
import { lighthouse, persist, sync } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart', () => [], { owner: true })
persist(cart, { storage: 'session' }) // a reload keeps it ('local': across sessions too)
sync(cart) // the page's other tabs see each change, both ways
```

`persist(slice, { storage, key? })` sets the stored value at once (stored as JSON under `mariner-lighthouse:{key}`), then stores each change (`undefined` removes it). It refuses what JSON would change (a `Map`, a `Date`, a class instance, `NaN`, a function, a cycle): not stored, reported with `info: 'persist'`, as are storage errors and stored text that is not JSON. `sync(slice, { channel? })` posts each change on a `BroadcastChannel` (`mariner-lighthouse:{key}`) and sets what other tabs post: the last write wins, and a value received is not posted back. A value that cannot be cloned is reported with `info: 'sync'`. Both return a function that stops them, and both write through the slice's handle: call them in the owner.

## Errors

An error in anything Lighthouse runs for an app (an effect or its cleanup, a subscriber, a computed a subscriber reads, an event listener, persistence, sync, an inspector listener), and a refused write or claim, is a `mariner:error` on `document`, the event the [adapters](./navigators#errors-and-fallbacks) use, with `phase: 'lighthouse'`:

```ts
document.addEventListener('mariner:error', (event) => {
  const detail = event.detail
  if (detail.phase === 'lighthouse') {
    // { app, phase: 'lighthouse', error, info, key?, event?, release? }
    reportToMonitoring(detail)
  }
})
```

| `info`       | What failed                                            |
| ------------ | ------------------------------------------------------ |
| `effect`     | An `effect` (or its cleanup)                           |
| `subscriber` | A `subscribe` callback (a binding's too)               |
| `computed`   | A `computed` that a subscriber read                    |
| `listener`   | An event listener (`event` names the event)            |
| `owner`      | A write to a slice another app owns, or a second claim |
| `persist`    | Storage, stored JSON, or a value JSON would change     |
| `sync`       | A value that cannot be cloned                          |
| `inspect`    | A listener of `inspect().subscribe`                    |

`app` is the app the failing callback (or the refused write) belongs to, `null` for the page; `key` the slice, when there is one; `release` the release the app runs, when the page's import map knows it. In development Lighthouse also logs each error with `console.error`, except a refused write, which throws instead. `NavigatorErrorDetail` (`mariner-fe/navigator`) is the union of the adapters' detail and this one: check `phase`.

## Development and Production

|                              | `sail dev` (a development build of the core) | `sail build` (a production build)                                                   |
| ---------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------- |
| Values set                   | Deep-frozen: a mutation throws               | As given: a mutation goes unnoticed                                                 |
| Write to another app's slice | `mariner:error` and a throw at the writer    | `mariner:error`, value unchanged, no throw                                          |
| Errors                       | `mariner:error` and `console.error`          | `mariner:error`                                                                     |
| The overlay's log            | From the page's start                        | From when the overlay opens (with [`--overlay`](./building#the-overlay-on-a-build)) |

The mode is the core's build, not the app's: Mariner builds the shared core for development in `sail dev` and for production in `sail build`.

## How It Loads

- **One core per page.** Lighthouse's core is shared without being listed in `shared`: an app whose code imports `mariner-fe/lighthouse` loads it from `/{rootBase}/_shared/mariner-fe@{major}/lighthouse.js`, built once for the dir like any [shared dependency](./shared-dependencies#lighthouse) (pinned in a linked build, a pointer and a map entry with `--import-map`, recorded in the manifest's `shared` as `mariner-fe@3`). An app that never imports it loads nothing: the adapters never import it.
- **One runtime per page, whatever loaded it.** The first copy of the core that runs installs its runtime on `globalThis[Symbol.for('mariner.lighthouse')]`; every later copy (an app bundled elsewhere, a host page's own bundle, a micro-app of an older mariner-fe) finds it and delegates to it, so the page has one store and one reactive graph. A copy that does not speak the installed runtime's protocol warns once and keeps a store of its own. The runtime is installed on first use, not on import.
- **Each app attributed.** In each app's code, `mariner-fe/lighthouse` is a small facade bound to the app's name (`forApp('app1')`), so what it does carries its name: ownership, errors, the overlay. A shared fleet's apps each get their own. The Vue and React bindings take the name from the adapter, and the host page is unattributed. `forApp(app)` (an export) gives the API attributed to any app: for tests and tools.

## The Overlay

The [dev overlay](./dev-server#the-dev-overlay) (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>) has a Lighthouse section on any page whose apps use it:

- each slice: its owner, its value (one line), who set it last and when, and who reads it (`read by app1 ×2, app3 ×2`: the effects, subscriptions and computeds, by app)
- the log: the last 20 writes and events, newest first, each with its app (`page` for the host page) and time: `cart · app1 · persist`, `event cart:add · app1`
- in development, **Edit** on each slice: its value as JSON, set as the page (unattributed) with **Set**: the apps update at once

It reads the page's runtime through the global and never loads a core itself: a page without Lighthouse says so. `sail dev`'s `importmap.js` records from the page's start; a build's overlay (`sail build --overlay`) starts its log when it opens, and has no editor.

## `sail check`

Every build records what each app does with Lighthouse in its `mariner-manifest.json`, read from its code:

```json
{
  "name": "app1",
  "lighthouse": {
    "creates": ["cart"],
    "reads": ["cart"],
    "owns": ["cart"],
    "emits": ["cart:add"],
    "listens": ["cart:clear"]
  }
}
```

`lighthouse(key, init)` and `useLighthouse(key, { init })` create, without an `init` they read; `owner: true` (or the app's own name) owns; `emit` emits; `on` and `useLighthouseEvent` listen. A key that is not a string literal (or a module-level string constant) makes the app `dynamic: true`.

[`sail check`](./check#lighthouse) compares the apps a page may run together (live, canaries, `--all-releases`, `--against`):

- **A problem (exit 1)**: two apps own one slice. On a page with both, the second claim is refused and that app's writes with it
- **A warning**: an app reads a slice no app creates or owns, or listens to an event no app emits: fine when the host page does. A `dynamic` app silences these warnings

```text
✓ Every import is exported: 6 pairs of 8 apps checked; Lighthouse: 1 slice and 2 events of 2 apps, one owner at most each
```

`sail build` warns `lighthouse-owner` on an app it built that owns a slice another app of the dir owns. With [`--types`](./check#types), `sail check` also compares each slice and event two apps both declare in `MarinerState`/`MarinerEvents` (their declarations as built), and `sail build --types` warns `breaking-type` for one typed differently.

## Size

The core, as a build serves it: 9.3 kB minified, 3.9 kB gzipped (a reactive graph on [alien-signals](https://github.com/stackblitz/alien-signals)' core, bundled in, plus slices, events, ownership, persistence, sync and the inspector), loaded once per page and cached immutably. The Vue binding adds under 1 kB to an app, the React one under 2 kB. Apps that do not use it pay nothing.

## Limitations

- **Shallow only.** A slice notices a new value, never a change inside one: replace values (`update`, Immer's `produce`). There is no deep reactivity and no proxy, by design
- **Effects do not nest.** An effect created inside another is independent: return its stop function as the outer effect's cleanup to tie them
- **React updates one microtask later** than the write (Vue and plain subscribers at once): tests await before reading the DOM
- **`persist` stores JSON**: a value JSON would change (`Map`, `Date`, class instances, `NaN`, cycles) is refused and reported, not silently stored differently. `sync` sends structured clones, so it takes more, but not functions or DOM nodes
- **Ownership is attribution, not security.** Any script on the page can call `forApp('app1')`: the owner check catches mistakes between cooperating apps, it does not keep out hostile code
- **One runtime per page, not per request**: there is no server rendering yet (see the roadmap); state lives in the browser tab
- **Events are fire-and-forget**: no request/response, no replay for a listener that subscribes late (read a slice for state that must outlive the event)
