# Lighthouse: Shared State and Events

**Lighthouse** (`mariner-fe/lighthouse`) is the page's store and event hub: every microfrontend on a page reads the same state, changes it through the same actions and hears the same events, whatever its framework (Vue, React, Preact, Svelte, Solid, Lit, plain JavaScript) and whichever bundle it came in, and so does the host page. It is small (about 5 kB gzipped, loaded once per page and only when an app uses it), typed by the apps themselves, and checked by [`sail check`](./check) before a deploy.

A piece of shared state is a **beacon**: one value under a key, defined by the app that owns it, with its actions (and [tasks](#tasks-actions-that-wait), the actions that wait for a request).

```ts
// app1 (Vue): defines the cart and owns it
import { defineBeacon } from 'mariner-fe/lighthouse'

export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'app1',
  actions: {
    add: (items, item: CartItem) => [...items, item],
    clear: (): CartItem[] => [],
  },
})

declare global {
  interface MarinerState {
    cart: typeof cart
  }
}
```

```tsx
// app3 (React): reads it and empties it through its action
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

const count = useLighthouse('cart', (items) => items?.length ?? 0)
return <button onClick={() => lighthouse('cart').clear()}>Clear {count}</button>
```

```html
<!-- The host page: hears of it through the import map -->
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { on } from 'mariner-fe/lighthouse'
  on('cart:add', (item, { app }) => console.log(`${app} added ${item.name}`))
</script>
```

The playground has this cart: app1's "Ship's store" adds to it, app3 shows the count and the total and clears it, and the client pages log each `cart:add` (`playground/app1/src/cart.ts`, `playground/app3/src/CartSummary.tsx`, `playground/client/index/index.html`).

## Why

Microfrontends on one page often need a little state in common: the cart, the signed-in user, the selected locale, a filter. The ways to share it differ in who owns it and how far it reaches:

|               | [Props](./navigators#typing-props)              | Lighthouse                                                                  | A store app (`navigator:shared`, [example](../examples/shared-state))                   |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Who writes it | The host page (or the app that mounts another)  | A beacon's owners and the host page; every app through the beacon's actions | The store's app and those importing it                                                  |
| Who reads it  | The mounted app                                 | Every app and the host page                                                 | Apps importing the store                                                                |
| Frameworks    | Any                                             | Any: Vue, React, Preact, Svelte, Solid, Lit, plain JavaScript, the page     | The store's (Pinia: Vue apps on one shared Vue)                                         |
| Coupling      | The page knows the app's props                  | A key, its type and its actions' names: no app imports another              | An import of the store app (`navigator:shared`): a deploy of it can break its importers |
| Reactivity    | `update(props)`                                 | Shallow signals: replace values                                             | The framework's (deep, with Pinia)                                                      |
| Good for      | Configuring an instance: a title, an id, a mode | State and events every app may need: cart, user, locale, "item added"       | Rich state of a group of same-framework apps                                            |

Props stay the way to configure one instance. A store app stays fine for apps of one framework that share it anyway. Lighthouse is for what crosses frameworks and apps that should not import each other. The URL is the one piece of state the page shares already: [Helm](./helm), the page router, keeps it in Lighthouse's graph (the beacon `mariner:helm`, owned by `mariner`), so every app reads the same route.

## Beacons

The app that owns a piece of state defines it: `defineBeacon(key, options)` returns the beacon.

```ts
import { defineBeacon } from 'mariner-fe/lighthouse'

export const locale = defineBeacon('locale', { initial: 'en', owner: 'shell' })

locale.get() // 'en' (inside an effect or a computed, a dependency)
locale.peek() // 'en' (never a dependency)
locale.set('de') // every reader on the page sees 'de'
locale.update((current) => current.toUpperCase())
const stop = locale.subscribe((value) => (document.documentElement.lang = value)) // now and after each change
```

| Option    | What it is                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `initial` | The value until something else is written: a value, not a factory. A JSON literal also reaches the page's import map ([below](#before-the-definition)) |
| `owner`   | The app (`'app1'`) or apps (`['app1', 'checkout']`) that may `set` and `update` it ([Ownership](#ownership)). Omitted: anyone may                      |
| `actions` | The beacon's actions, `(current, ...args) => next`: methods every app may call ([Actions](#actions))                                                   |
| `tasks`   | Its actions that wait, `async ({ signal }, ...args) => (current) => next`: methods that return a promise ([Tasks](#tasks-actions-that-wait))           |
| `persist` | `'local'` or `'session'` (or `{ storage, key }`): kept in `localStorage`/`sessionStorage` as JSON ([Persistence and Sync](#persistence-and-sync))      |
| `sync`    | `true` (or `{ channel }`): the page's other tabs see each change, both ways                                                                            |

Any app (or the host page) reads a beacon by its key, without importing the app that defines it: `lighthouse(key)` returns the same beacon, whichever app asks.

```ts
import { lighthouse } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart')
cart.get() // the page's cart
cart.subscribe((items) => render(items))
```

`subscribe` is the Svelte store contract (call it, get the value at once and after each change, call the returned function to stop). The first definition on the page wins: its `initial`, its actions and tasks, its `persist` and `sync`. The app's module defines the beacon once, at its top level, however many times the app is mounted.

### Actions

An action takes the current value (and what the caller passes) and returns the next value:

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'app1',
  actions: {
    add: (items, item: CartItem) => [...items, item],
    remove: (items, id: string) => items.filter((item) => item.id !== id),
    clear: (): CartItem[] => [],
  },
})

cart.add(compass) // in app1
lighthouse('cart').remove('compass') // in any app, or the host page
```

Each action is a method of the beacon, wherever it is read: any app may call it, owner or not, and it runs the code of the definition that won. That is how a beacon's owner keeps its rules (the shape of the cart, what clearing means) while the other apps change it: they call the owner's actions, they never write the value. The write is the caller's: the overlay, the log and the errors name the app that called the action, with the action's name (`cart · app3 · clear()`).

An action runs synchronously, untracked (its reads are no dependency of the effect calling it), and must not change the value it gets (return a new one). It returns `true` when it ran; `false` when it did not: no app has defined the beacon on the page yet, the definition has no such action (development warns for both), or the action threw (a [`mariner:error`](#errors) with `info: 'action'`, the value unchanged). An action named like a member of the beacon (`key`, `owners`, `get`, `peek`, `set`, `update`, `subscribe`, `pending`) is not one: a type error, and development warns. An action may not wait: one that returns a promise belongs in `tasks`.

### Tasks: Actions That Wait

An action that needs a request first is a **task**, in a map of its own beside `actions`. It is an `async` function that does its waiting, then returns what to do with the value:

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'app1',
  actions: {
    clear: (): CartItem[] => [],
  },
  tasks: {
    async addById({ signal }, id: string) {
      const item = await api.item(id, { signal })
      return (items) => [...items, item]
    },
  },
})

await cart.addById('42') // in app1
await lighthouse('cart').addById('42') // in any app, or the host page
```

A task resolves to `(current) => next`, an action on the value **at that moment**: whatever was added, removed or cleared while the request ran is kept. It may also return nothing, when there is nothing to change. Like an action, it is a method of the beacon for every app, it runs the code of the definition that won, and the write is the caller's, logged with the task's name and how long it took (`cart · app3 · addById() · 120 ms`). So the owner keeps the request's rules too: the other apps say which item, never how it is fetched.

The call gives a promise that never rejects:

| It resolves to | When                                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `true`         | The task ran to its end                                                                                                                                                                                                                                |
| `false`        | It failed (a [`mariner:error`](#errors) with `info: 'action'`, the value unchanged), a newer call took over ([below](#calls-that-overlap)), no app has defined the beacon on the page yet, or it has no such task (development warns for the last two) |

#### While It Runs

The beacon keeps its value while a task runs: a reader never sees a half-made one, and needs no "loading" case. Whether one runs is apart from the value, in `pending`, which is read like a beacon:

```ts
cart.pending.get() // true while any task of the cart runs, whichever app called it
cart.pending.subscribe((busy) => spinner.toggleAttribute('hidden', !busy))
```

The write and the end of `pending` come together: whoever reads both sees the new value and `false` at once. In components it is `useLighthousePending(key)`, in each binding's own shape:

| Binding | `useLighthousePending`                                                      |
| ------- | --------------------------------------------------------------------------- |
| Vue     | `const busy = useLighthousePending('cart')`: a read-only ref (`busy.value`) |
| React   | `const busy = useLighthousePending('cart')`: a boolean                      |
| Preact  | `const busy = useLighthousePending('cart')`: a boolean                      |
| Svelte  | `const busy = useLighthousePending('cart')`: `busy.current`                 |
| Solid   | `const busy = useLighthousePending('cart')`: an accessor (`busy()`)         |
| Lit     | `#busy = useLighthousePending(this, 'cart')`: `this.#busy.value`            |

```tsx
// app3 (React): the button waits with the request, whichever app started it
const busy = useLighthousePending('cart')
return (
  <button disabled={busy} onClick={() => void lighthouse('cart').addById('42')}>
    Add a compass
  </button>
)
```

#### Calls That Overlap

Calls of one task that overlap all run, and each changes the value as it ends: two `addById` calls add two items, in the order their requests end. For a task whose newest call is the one that counts (a search, a filter, a selected product), say `latest` in the definition:

```ts
export const search = defineBeacon('search', {
  initial: { query: '', results: [] as Product[] },
  owner: 'catalog',
  tasks: {
    find: {
      latest: true,
      async run({ signal }, query: string) {
        const results = await api.search(query, { signal })
        return () => ({ query, results })
      },
    },
  },
})
```

A newer call of that task, from any app, then takes over: the one before resolves to `false` at once, its `signal` aborts (pass it to `fetch`, so the request stops too) and what it still returns is ignored. That is no error. The `signal` of a task without `latest` never aborts.

### Before the Definition

A reader may load before the app that defines the beacon: islands load in any order, an app may never come to the page. Until a definition runs, `lighthouse(key)` is the beacon with the value the page's import map carries for it, else `undefined`:

- **`initial` a JSON literal** (`[]`, `{ open: false }`, `0`, `'light'`, `[] as CartItem[]`, a module-level `const` of one): the build reads it into the app's manifest, and every `importmap.js` (`sail dev`'s from the apps' sources, a build's from its manifests, `sail serve`'s for the releases a request runs) sets it in `window.__MARINER__.lighthouse.initial`. Another app reads `[]` from its first render.
- **Anything else** (`new Map()`, `Date.now()`, a call): no map can carry it, so the beacon is `undefined` until the defining app loads. `sail build` notes it (`lighthouse-initial`).

The map also notes the actions' names (`window.__MARINER__.lighthouse.actions`), so `lighthouse('cart').clear` is a method before app1 loads: called then, it does nothing and returns `false`. Tasks are noted the same way (`.tasks`, when an app defines one): called early, they resolve to `false`. When the definition runs, the value it starts from is the one the beacon has: a write made meanwhile (by the page, say) is kept, else `initial`.

So type what you read as possibly `undefined` when the map may not carry the value (`items?.length ?? 0`): a page without Mariner's map, an `initial` that is no literal.

### Shallow: Replace, Never Mutate

A beacon holds one value and compares values with `Object.is`: a write notifies the readers when the new value is another one. A change made inside the value is not a change of the beacon and notifies no one, so actions and writes return a new value:

```ts
const order = defineBeacon('order', {
  initial: { items: [] as CartItem[], coupon: null as string | null },
  owner: 'checkout',
  actions: {
    // ❌ the same object: no reader hears of it (and in development it throws: see below)
    // add: (current, item: CartItem) => { current.items.push(item); return current },
    // ✅ a new value
    add: (current, item: CartItem) => ({ ...current, items: [...current.items, item] }),
  },
})
```

For deep updates, [Immer](https://immerjs.github.io/immer/)'s `produce` fits an action (or `update`): it hands a draft to change and returns a new value that shares what did not change:

```ts
import { produce } from 'immer'

actions: {
  add: (current, item: CartItem) =>
    produce(current, (draft) => {
      draft.items.push(item)
      draft.coupon = null
    }),
}
```

This is a deliberate choice: no proxies, no deep tracking. A value read from a beacon is the value written, so it crosses frameworks (Vue's reactivity, React's `Object.is` checks) without surprises. In development, every value written is deep-frozen (plain objects and arrays), so a mutation throws where it happens instead of failing silently.

### Derived Values and Effects

```ts
import { batch, computed, effect, lighthouse, untracked } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart')
const total = computed(() => (cart.get() ?? []).reduce((sum, item) => sum + item.price, 0)) // lazy, cached

const stop = effect(() => {
  document.title = `Cart: €${total.get()}` // runs now, and again when the total changes
  return () => {} // optional cleanup, before each re-run and on stop
})

batch(() => {
  cart.clear()
  lighthouse('coupon').set(null)
}) // effects run once, at the end

effect(() => {
  console.log(
    cart.get()?.length,
    untracked(() => total.get()),
  ) // the total is no dependency
})
```

`get()` inside an effect or a computed makes the beacon a dependency; `peek()` and `untracked` do not. An effect's error (or a subscriber's, a computed's a subscriber reads) is reported as a [`mariner:error`](#errors), never thrown into the app whose write ran it.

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

The listener gets the emitting app's name (`null` for the host page) and the time. A listener added while an event is being emitted hears the next one. A listener's error is a `mariner:error` (`info: 'listener'`): the other listeners still run, and the emitter never sees it. Use an event for what happened (analytics, a toast, "item added"); use an action to change a beacon.

## Types

The app that defines a beacon declares it in `MarinerState`, a global interface, in one line: `typeof` the beacon, its value, its actions and its tasks. Events go in `MarinerEvents`. Both may be in any TypeScript module the navigator reaches:

```ts
// app1/src/cart.ts
export type CartItem = { id: string; name: string; price: number }

export const cart = defineBeacon('cart', {/* … */})

declare global {
  interface MarinerState {
    cart: typeof cart
  }
  interface MarinerEvents {
    'cart:add': CartItem
    'cart:opened': void // no payload: emit('cart:opened')
  }
}
```

Then the keys and event names are checked and typed everywhere: `lighthouse('cart')` is the beacon with its value, its actions and its tasks (`.add(item)` takes a `CartItem`), `emit('cart:add', 'oops')` is an error, and so is `cart.set(42)`. A key may also be declared by its value's type alone (`theme: 'light' | 'dark'`): a beacon without actions. A key nothing declares takes explicit types (`lighthouse<Theme>('theme')`, `lighthouse<Cart, CartActions, CartTasks>('cart')`) or is `unknown`. `ValueOf<B>` is a beacon's value type.

[Type generation](./type-generation) carries the `declare global` blocks, with the beacon's declaration they name, into `.mariner/mariner.d.ts`, so the other apps see app1's declarations once their `tsconfig.json` includes that file:

```json
// app3/tsconfig.json
{ "include": ["./navigator.ts", "src", "../.mariner/mariner.d.ts"] }
```

```tsx
// app3/src/CartSummary.tsx: app1's type, without importing app1
import type { ValueOf } from 'mariner-fe/lighthouse'

type Cart = ValueOf<MarinerState['cart']> | undefined
```

Two apps that declare one key with types that are not assignable to each other are a [`sail check --types`](#sail-check) problem.

## In Vue: `mariner-fe/lighthouse/vue`

```vue
<script setup lang="ts">
import { emit } from 'mariner-fe/lighthouse'
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'
import { cart } from '../cart'

const count = useLighthouse('cart', (items) => items.length) // a read-only ref
const add = (item: CartItem) => {
  cart.add(item)
  emit('cart:add', item)
}

useLighthouseEvent('cart:opened', () => console.log('opened'))
</script>

<template>
  <p>{{ count }} in the cart</p>
</template>
```

`useLighthouse(key, select?)` returns a read-only ref of the beacon's value (or of what `select` takes from it, computed again only for another value): reading `.value` makes it a dependency of the render, a `computed`, a `watch`. Change the beacon through its actions (or its `set`, for its owners). `useLighthousePending(key)` is a read-only ref too: true while one of the beacon's [tasks](#tasks-actions-that-wait) runs. All three stop when the component's scope ends. `vue` is a peer: the binding uses the app's own Vue.

## In React: `mariner-fe/lighthouse/react`

```tsx
import { lighthouse, type ValueOf } from 'mariner-fe/lighthouse'
import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/react'

type Cart = ValueOf<MarinerState['cart']> | undefined
const itemCount = (cart: Cart) => cart?.length ?? 0

export function CartSummary() {
  const count = useLighthouse('cart', itemCount) // renders again only when the count changes
  const locale = useLighthouse('locale')
  useLighthouseEvent('cart:add', (item) => console.log('added', item.name))

  return <button onClick={() => lighthouse('cart').clear()}>Clear {count}</button>
}
```

`useLighthouse(key, select?)` returns the beacon's value, or what `select` picks of it: the component renders again only when that changes (`Object.is`), so keep `select` stable (a module-level function) or cheap. Write through the beacon's actions in event handlers (`lighthouse(key).clear()`). `useLighthousePending(key)` returns whether one of the beacon's [tasks](#tasks-actions-that-wait) runs. React hears of a change one microtask after the write (once per microtask, however many writes), which keeps a write during another component's render legal; in tests, `await` (or `act`) after a write before reading the DOM. `react` is a peer.

## In Preact: `mariner-fe/lighthouse/preact`

The same hooks for Preact 11, from `mariner-fe/lighthouse/preact`: `useLighthouse(key, select?)` returns the value (or the selection) and renders again only when it changes, `useLighthousePending(key)` whether one of its [tasks](#tasks-actions-that-wait) runs, `useLighthouseEvent(name, listener)` keeps the latest listener. They subscribe in a layout effect (Preact runs `useEffect` only after the next frame), so a write right after the render is heard. Attributed to the app. `preact` is a peer. See the [Preact guide](./preact#lighthouse-and-helm).

## In Svelte: `mariner-fe/lighthouse/svelte`

The same functions for Svelte 5, from `mariner-fe/lighthouse/svelte`, called while the component initialises (its `<script>`): `useLighthouse(key, select?)` returns an object whose `current` is the value (or the selection), which Svelte tracks wherever it is read (markup, `$derived`, `$effect`): what reads it updates when it changes (`Object.is`), and the subscription lasts while something reads it. `useLighthousePending(key)` is such an object too: whether one of the beacon's [tasks](#tasks-actions-that-wait) runs. `useLighthouseEvent(name, listener)` listens from the component's mount to its destruction. Attributed to the app. `svelte` is a peer. See the [Svelte guide](./svelte#lighthouse-and-helm).

```svelte
<script lang="ts">
  import { lighthouse } from 'mariner-fe/lighthouse'
  import { useLighthouse } from 'mariner-fe/lighthouse/svelte'

  const count = useLighthouse('cart', (items) => items.length)
</script>

<button onclick={() => lighthouse('cart').clear()}>{count.current} in the cart</button>
```

## In Solid: `mariner-fe/lighthouse/solid`

The same functions for Solid 2, from `mariner-fe/lighthouse/solid`, called while the component runs: `useLighthouse(key, select?)` returns an accessor of the value (or the selection), which what reads it (JSX, a memo, an effect) follows when it changes (`Object.is`); `useLighthousePending(key)` an accessor of whether one of its [tasks](#tasks-actions-that-wait) runs; `useLighthouseEvent(name, listener)` listens while the component is on the page. They start once the component settled. Attributed to the app. `solid-js` is a peer. See the [Solid guide](./solid#lighthouse-and-helm).

```tsx
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/solid'

export const CartButton = () => {
  const count = useLighthouse('cart', (items) => items.length)
  return <button onClick={() => lighthouse('cart').clear()}>{count()} in the cart</button>
}
```

## In Lit: `mariner-fe/lighthouse/lit`

The same functions for Lit 3, from `mariner-fe/lighthouse/lit`, as reactive controllers of the element, made as it is made: `useLighthouse(this, key, select?)` returns an object whose `value` the element reads in `render`, updating when it changes (`Object.is`); `useLighthousePending(this, key)` is one whose `value` says whether one of the beacon's [tasks](#tasks-actions-that-wait) runs; `useLighthouseEvent(this, name, listener)` listens while the element is on the page. They start with the element's first update. Attributed to the app, found from any element inside it. They import nothing of Lit's. See the [Lit guide](./lit#lighthouse-and-helm).

```ts
import { html, LitElement } from 'lit'
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/lit'

export class CartButton extends LitElement {
  #count = useLighthouse(this, 'cart', (items) => items.length)

  render() {
    return html`<button @click=${() => lighthouse('cart').clear()}>${this.#count.value} in the cart</button>`
  }
}
```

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
  import { defineBeacon, lighthouse, on } from 'mariner-fe/lighthouse'

  on('cart:add', (item, { app }) => analytics.track('add_to_cart', { app, id: item.id }))
  defineBeacon('user', { initial: { id: 42, name: 'Ada' } }) // the page knows who signed in
  lighthouse('cart').clear() // an action, as any app may call it
</script>
```

What the page does is unattributed (`app: null`): it may set any beacon, owned or not, as the page owns the apps. A build's map names the core when an app of the dir uses Lighthouse (otherwise the dir has no core to load); `sail dev`'s always does. A page bundled by its own bundler can install `mariner-fe` and import `mariner-fe/lighthouse` from it: that copy joins the page's one runtime ([below](#how-it-loads)). An `--import-map` build's map has root-relative URLs: from a page on another origin, build it with [`--public-url`](./import-maps#serving-from-another-origin).

## Ownership

A beacon's `owner` names the apps that may write it directly: `set` and `update`. Every other app reads it and calls its actions and tasks.

```ts
// app1
export const cart = defineBeacon('cart', { initial: [] as CartItem[], owner: 'app1', actions: { clear: () => [] } })
```

```ts
// app3: may read the cart and call its actions, not set it
const cart = lighthouse('cart')
cart.clear() // runs app1's clear, written as app3's
cart.set([]) // refused
```

A direct write of an app that is not an owner is refused in every mode: the value stays and a [`mariner:error`](#errors) is dispatched with `info: 'owner'` and the key (so the overlay and the page's monitoring see it). In development the write also throws at the writer (`mariner lighthouse: "cart" is owned by app1: app3 may not set it (its actions it may call)`), so the mistake shows where it is made; in production it does not throw. The host page's own writes are never refused. A beacon without `owner` may be set by anyone.

### Shared Ownership

Two apps may own one beacon together, each defining it, so that either works on a page without the other (the cart in the shop and in the checkout):

```ts
// shop and checkout, alike
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: ['shop', 'checkout'],
  actions: { add, remove, clear },
})
```

The first definition on the page wins: its `initial`, its actions and tasks, `persist` and `sync`. Another app's definition joins it only when both list the same owners and the app is one of them; anything else is refused (a `mariner:error` with `info: 'owner'`, the first definition kept): an app defining a beacon it does not own, owner lists that differ, two definitions without `owner`. Definitions whose actions (or tasks) differ are allowed, but development warns: an action runs the code of the definition that won, so a call the other one lacks would do nothing. [`sail check`](#sail-check) catches all of these before a deploy.

Who "the app" is comes from the build: each app's own `import … from 'mariner-fe/lighthouse'` is bound to the app's name ([below](#how-it-loads)). The Vue, React, Preact, Svelte, Solid and Lit bindings take it from the adapter that mounted the component, which the build names the same way, wherever the app is mounted: in its island, with `navigator.mount()`, inside another app. Nothing to write in the navigator; the adapter's `name` option is for another name than the app's own ([The App's Name](./navigators#the-app-s-name)).

## Persistence and Sync

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'app1',
  persist: 'session', // a reload keeps it ('local': across sessions too)
  sync: true, // the page's other tabs see each change, both ways
})
```

`persist` sets the stored value when the beacon is defined (stored as JSON under `mariner-lighthouse:{key}`, or `{ storage, key }`), then stores each change (`undefined` removes it). It refuses what JSON would change (a `Map`, a `Date`, a class instance, `NaN`, a function, a cycle): not stored, reported with `info: 'persist'`, as are storage errors and stored text that is not JSON. `sync` posts each change on a `BroadcastChannel` (`mariner-lighthouse:{key}`, or `{ channel }`) and sets what other tabs post: the last write wins, and a value received is not posted back. A value that cannot be cloned is reported with `info: 'sync'`. Both belong to the definition: the first one on the page sets them up, written as the defining app's.

## Errors

An error in anything Lighthouse runs for an app (an action, a task, an effect or its cleanup, a subscriber, a computed a subscriber reads, an event listener, persistence, sync, an inspector listener), and a refused write or definition, is a `mariner:error` on `document`, the event the [adapters](./navigators#errors-and-fallbacks) use, with `phase: 'lighthouse'`:

```ts
document.addEventListener('mariner:error', (event) => {
  const detail = event.detail
  if (detail.phase === 'lighthouse') {
    // { app, phase: 'lighthouse', error, info, key?, action?, event?, release? }
    reportToMonitoring(detail)
  }
})
```

| `info`       | What failed                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `action`     | An action or a task (`action` names it): the value unchanged, the call returned (or resolved to) `false` |
| `effect`     | An `effect` (or its cleanup)                                                                             |
| `subscriber` | A `subscribe` callback (a binding's too)                                                                 |
| `computed`   | A `computed` that a subscriber read                                                                      |
| `listener`   | An event listener (`event` names the event)                                                              |
| `owner`      | A `set`/`update` by an app that is not an owner, or a definition refused                                 |
| `persist`    | Storage, stored JSON, or a value JSON would change                                                       |
| `sync`       | A value that cannot be cloned                                                                            |
| `inspect`    | A listener of `inspect().subscribe`                                                                      |

`app` is the app the failing callback (or the refused write, the action's caller) belongs to, `null` for the page; `key` the beacon, when there is one; `release` the release the app runs, when the page's import map knows it. In development Lighthouse also logs each error with `console.error`, except a refused write, which throws instead. `NavigatorErrorDetail` (`mariner-fe/navigator`) is the union of the adapters' detail and this one: check `phase`.

## Development and Production

|                                   | `sail dev` (a development build of the core) | `sail build` (a production build)                                                   |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------- |
| Values written                    | Deep-frozen: a mutation throws               | As given: a mutation goes unnoticed                                                 |
| `set` by an app that is not owner | `mariner:error` and a throw at the writer    | `mariner:error`, value unchanged, no throw                                          |
| An action no definition has       | Returns `false`, `console.warn`              | Returns `false`                                                                     |
| A task that returns no function   | Writes nothing, `console.warn`               | Writes nothing                                                                      |
| Definitions whose actions differ  | `console.warn`                               | Nothing                                                                             |
| Errors                            | `mariner:error` and `console.error`          | `mariner:error`                                                                     |
| The map's `initial`               | Read from the apps' sources                  | Read from the manifests                                                             |
| The overlay's log                 | From the page's start                        | From when the overlay opens (with [`--overlay`](./building#the-overlay-on-a-build)) |

The mode is the core's build, not the app's: Mariner builds the shared core for development in `sail dev` and for production in `sail build`.

## How It Loads

- **One core per page.** Lighthouse's core is shared without being listed in `shared`: an app whose code imports `mariner-fe/lighthouse` loads it from `/{rootBase}/_shared/mariner-fe@{major}/lighthouse.js`, built once for the dir like any [shared dependency](./shared-dependencies#lighthouse) (pinned in a linked build, a pointer and a map entry with `--import-map`, recorded in the manifest's `shared` as `mariner-fe@3`). An app that never imports it loads nothing: the adapters never import it.
- **One runtime per page, whatever loaded it.** The first copy of the core that runs installs its runtime on `globalThis[Symbol.for('mariner.lighthouse')]`; every later copy (an app bundled elsewhere, a host page's own bundle, a micro-app of an older mariner-fe) finds it and delegates to it, so the page has one store and one reactive graph. The copy that runs first decides what the page can do: one of mariner-fe 3.0 knows no tasks (a beacon has no task methods and no `pending`; `useLighthousePending` is `false`). A copy that does not speak the installed runtime's protocol warns once and keeps a store of its own. The runtime is installed on first use, not on import.
- **Each app attributed.** In each app's code, `mariner-fe/lighthouse` is a small facade bound to the app's name (`forApp('app1')`), so what it does carries its name: ownership, action calls, errors, the overlay. A shared fleet's apps each get their own. A beacon an app imports from its own module (`import { cart } from './cart'`) is its handle: its calls are the app's. The bindings take the name from the adapter, whose import in the navigator the build binds to the app alike, and the host page is unattributed. `forApp(app)` (an export) gives the API attributed to any app: for tests and tools.

## The Overlay

The [dev overlay](./dev-server#the-dev-overlay) (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>) has a Lighthouse section on any page whose apps use it:

- each beacon: its owners (`owned by app1`), its actions and tasks (`add() clear() async addById()`), how many task calls run now (`1 running`), its value (one line), who set it last, through which action and when (`set by app3 via clear() at 14:02:11`), and who reads it (`read by app1 ×3, app3 ×2`: the effects, subscriptions and computeds, by app); `not defined` for a beacon read before any app defined it
- the log: the last 20 writes, action calls and events, newest first, each with its app (`page` for the host page) and time: `cart · app3 · clear()`, `cart · app3 · addById() · 120 ms`, `cart · app1 · persist`, `event cart:add · app1`
- in development, **Edit** on each beacon: its value as JSON, set as the page (unattributed) with **Set**: the apps update at once

It reads the page's runtime through the global and never loads a core itself: a page without Lighthouse says so. `sail dev`'s `importmap.js` records from the page's start; a build's overlay (`sail build --overlay`) starts its log when it opens, and has no editor.

## `sail check`

Every build records what each app does with Lighthouse in its `mariner-manifest.json`, read from its code:

```json
{
  "name": "app1",
  "lighthouse": {
    "defines": [{ "key": "cart", "owners": ["app1"], "actions": ["add", "clear"], "literal": true, "initial": [] }],
    "reads": ["cart"],
    "calls": [{ "key": "cart", "action": "add" }],
    "emits": ["cart:add"],
    "listens": []
  }
}
```

```json
{
  "name": "app3",
  "lighthouse": {
    "defines": [],
    "reads": ["cart"],
    "calls": [{ "key": "cart", "action": "clear" }],
    "emits": [],
    "listens": []
  }
}
```

`defineBeacon` defines (its owners, its actions, its `tasks` when it has any, and its `initial` when it is a JSON literal); `lighthouse(key)`, `useLighthouse(key)` and `useLighthousePending(key)` read; a method called on a beacon (`lighthouse('cart').clear()`, `cart.add(item)` on one the module defines, holds or imports from another module of the app) is a call; `emit` emits; `on` and `useLighthouseEvent` listen. A key that is not a string literal (or a module-level string constant) makes the app `dynamic: true`; options, owners or actions the build cannot read make the definition `dynamic`.

[`sail check`](./check#lighthouse) compares the apps a page may run together (live, canaries, `--all-releases`, `--against`):

- **A problem (exit 1)**: two apps define one beacon with different owner lists, or both without owners (the second definition is refused on a page with both); an app defines a beacon its own owner list leaves out; a beacon owned by apps none of which defines it; an app calls an action (or a task) that an app defining the beacon does not have (the call does nothing on a page with both)
- **A warning**: an app reads (or calls an action of) a beacon no app defines, or listens to an event no app emits: fine when the host page does; two definitions with different actions or tasks (the messages write a task as `async addById()`). A `dynamic` app silences the first two

```text
Error: app3 calls empty() of the Lighthouse beacon "cart", which app1 defines without it (its actions: add(), clear()): on a page with both the call does nothing
1 Lighthouse action call not defined (6 pairs checked). … define each Lighthouse beacon in its owners only, with one owner list, and the actions the apps call; … then run sail check again
```

Exit code 1. With the apps in agreement:

```text
✓ Every import is exported: 6 pairs of 11 apps checked; Lighthouse: 1 beacon and 1 event of 2 apps, their definitions and action calls in agreement
```

`sail build` warns `lighthouse-owner` on an app it built whose definition another app's would refuse (or the other way around), `lighthouse-action` on an app it built that calls an action a definer lacks (or defines a beacon without an action another app calls), and `lighthouse-initial` on a definition whose `initial` the maps cannot carry. With [`--types`](./check#types), `sail check` also compares each beacon and event two apps both declare in `MarinerState`/`MarinerEvents` (their declarations as built), and `sail build --types` warns `breaking-type` for one typed differently.

## On the Server

With [server rendering](./ssr-state-and-routes#lighthouse-on-the-server) (experimental), an `ssr` app's islands render with Lighthouse on the server. Your code stays the same; what differs:

- **Each app renders as if it were alone on the page**, in a graph of its own per page view: its own beacons (its cargo may write them) and its island's writes. Two visitors never share a value
- **Another app's beacon reads as its literal `initial`** (what the import map notes), else `undefined`: never that app's current value. Writing to it, or calling its actions, during a server render is dropped, with a development warning. What an island shows from another app's state appears once it runs in the browser
- **Persisted beacons are `undefined` on the server.** A beacon with `persist` is the visitor's own state, which the server never has: during a render `get()`, `peek()` and `useLighthouse` give `undefined`, not `initial`; a write is ignored (a development warning), and the value never goes to the page. Render something that does not need it (a placeholder, a default): the island hydrates with `undefined`, as the server rendered it, then shows the visitor's stored value. `sync` does nothing on the server either
- **Islands render against a snapshot**: an island sees its own writes, never another island's. Write state that other islands read in the app's cargo, not while rendering
- **The page starts from the server's state**: each app's written beacons are in the page's head, and the browser's Lighthouse begins with them (logged as `server` writes), so a definition keeps them instead of its `initial`. A stored `persist` value still wins when the beacon is defined
- **Islands hydrate with what their render read**: `useLighthouse` (Vue, React, Preact, Svelte, Solid and Lit) gives a hydrating island the value its app's server render read (`serverValue(app, key)`: `{ value }`, else `undefined`), so another app's beacon and a persisted one match the server's HTML; the island shows the page's value right after. A component that mounts (no server HTML) gets the page's value at once
- **A streamed result's state arrives late** (a [streamed page](./islands#streamed-results-stream)): the island runtime hands each result's state script to the page's Lighthouse as it arrives (its runtime's `restore`), so an island hydrates with its server values even when other apps started Lighthouse before. A beacon defined already takes the server's value, as a write
- **No task runs on the server**: called during a render, it resolves to `false` (a development warning once per task) and `pending` is `false`. Load what the first render shows in the app's [cargo](./cargo) or a [route's loader](./helm#loaders)
- **Effects and events are browser work**: a module-scope `effect` runs once in the server process, outside every page view, and an `emit` during a render reaches only that render's listeners

## Size

The core, as a build serves it: 11.8 kB minified, 5.0 kB gzipped (a reactive graph on [alien-signals](https://github.com/stackblitz/alien-signals)' core, bundled in, plus beacons with their actions and tasks, events, ownership, persistence, sync, the inspector and the server's state), loaded once per page and cached immutably. The Vue binding adds under 1 kB to an app, the React one under 2 kB. Apps that do not use it pay nothing.

## Limitations

- **Shallow only.** A beacon notices a new value, never a change inside one: replace values (actions, `update`, Immer's `produce`). There is no deep reactivity and no proxy, by design
- **Actions are synchronous.** An action returns the next value; what has to wait first is a [task](#tasks-actions-that-wait)
- **A task's progress is one boolean per beacon.** `pending` says that a task of the beacon runs, not which one or how far it is: keep that in the beacon's value (a status an action sets) when readers need it
- **Effects do not nest.** An effect created inside another is independent: return its stop function as the outer effect's cleanup to tie them
- **React updates one microtask later** than the write (Vue and plain subscribers at once): tests await before reading the DOM
- **`persist` stores JSON**: a value JSON would change (`Map`, `Date`, class instances, `NaN`, cycles) is refused and reported, not silently stored differently. `sync` sends structured clones, so it takes more, but not functions or DOM nodes
- **Ownership is attribution, not security.** Any script on the page can call `forApp('app1')`: the owner check catches mistakes between cooperating apps, it does not keep out hostile code
- **On the server, each app alone**: an app's server render never sees another app's state and persisted beacons are `undefined` there: an island shows them just after it hydrates ([On the Server](#on-the-server))
- **Events are fire-and-forget**: no request/response, no replay for a listener that subscribes late (read a beacon for state that must outlive the event)
