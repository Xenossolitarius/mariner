# Lighthouse: Shared State and Events

Apps on one page often need something in common: the cart, the signed-in user, the language. **Lighthouse** holds it for all of them. One app owns a piece of state, every other app on the page reads it and changes it through the owner's actions. The apps can be written in different frameworks, and none imports another.

<LighthouseDemo />

A piece of shared state is called a **beacon**: one value under a name, with the actions that change it. The app that owns it defines it once:

```ts
// catalog/src/cart.ts
import { defineBeacon } from 'mariner-fe/lighthouse'

export type CartItem = { id: string; name: string; price: number }

export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'catalog',
  actions: {
    add: (items, item: CartItem) => [...items, item],
    clear: (): CartItem[] => [],
  },
})
```

Any other app reads it by its name, and calls its actions:

::: code-group

```vue [Vue]
<script setup lang="ts">
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'

const count = useLighthouse('cart', (items) => items?.length ?? 0)
</script>

<template>
  <button @click="lighthouse('cart').clear()">Clear {{ count }}</button>
</template>
```

```tsx [React]
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

export function CartButton() {
  const count = useLighthouse('cart', (items) => items?.length ?? 0)
  return <button onClick={() => lighthouse('cart').clear()}>Clear {count}</button>
}
```

```tsx [Preact]
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/preact'

export function CartButton() {
  const count = useLighthouse('cart', (items) => items?.length ?? 0)
  return <button onClick={() => lighthouse('cart').clear()}>Clear {count}</button>
}
```

```svelte [Svelte]
<script lang="ts">
  import { lighthouse } from 'mariner-fe/lighthouse'
  import { useLighthouse } from 'mariner-fe/lighthouse/svelte'

  const count = useLighthouse('cart', (items) => items?.length ?? 0)
</script>

<button onclick={() => lighthouse('cart').clear()}>Clear {count.current}</button>
```

```tsx [Solid]
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/solid'

export const CartButton = () => {
  const count = useLighthouse('cart', (items) => items?.length ?? 0)
  return <button onClick={() => lighthouse('cart').clear()}>Clear {count()}</button>
}
```

```ts [Lit]
import { html, LitElement } from 'lit'
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/lit'

export class CartButton extends LitElement {
  #count = useLighthouse(this, 'cart', (items) => items?.length ?? 0)

  render() {
    return html`<button @click=${() => lighthouse('cart').clear()}>Clear ${this.#count.value}</button>`
  }
}
```

```ts [Plain JavaScript]
import { lighthouse } from 'mariner-fe/lighthouse'
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'

const cart = lighthouse('cart')

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    const stop = cart.subscribe((items) => (element.textContent = `${items?.length ?? 0} in the cart`))
    return { update() {}, unmount: stop }
  },
})
```

:::

There is nothing to set up. The page loads Lighthouse once, and only when an app uses it.

## Read and Write

`defineBeacon` and `lighthouse(key)` give you the same beacon:

```ts
import { lighthouse } from 'mariner-fe/lighthouse'

const cart = lighthouse('cart')

cart.get() // the value now
cart.add(compass) // an action: any app may call it
cart.set([]) // a direct write: the owner's alone

const stop = cart.subscribe((items) => render(items)) // now, and after each change
```

In a component, use `useLighthouse` of your framework instead of `subscribe`, as above. The second argument picks a part of the value, and the component renders again only when that part changes.

`useLighthouse` gives you:

| Vue             | React, Preact | Svelte                          | Solid                  | Lit                           |
| --------------- | ------------- | ------------------------------- | ---------------------- | ----------------------------- |
| a read-only ref | the value     | an object: read `count.current` | an accessor: `count()` | an object: read `count.value` |

Why `items?.length ?? 0` and not `items.length`? A reader can load before the app that owns the beacon. Until then the value is the beacon's `initial`, or `undefined` when Mariner could not know it ([Before the Definition](#before-the-definition)).

## Actions

An action takes the current value, and what the caller passes, and returns the next value:

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'catalog',
  actions: {
    add: (items, item: CartItem) => [...items, item],
    remove: (items, id: string) => items.filter((item) => item.id !== id),
    clear: (): CartItem[] => [],
  },
})

cart.add(compass) // in catalog
lighthouse('cart').remove('compass') // in any app, or on the host page
```

Any app may call an action, and it always runs the owner's code. So the owner keeps the rules (what a cart looks like, what clearing means) while the others change it.

Every change is noted with the app that made it. The [overlay](#the-overlay) shows `cart · orders · clear()` when orders empties the cart.

## Shallow: Replace, Never Mutate

A beacon notices a **new value**, not a change inside the old one. So actions and writes return a new array or object:

```ts
const order = defineBeacon('order', {
  initial: { items: [] as CartItem[], coupon: null as string | null },
  owner: 'checkout',
  actions: {
    // ❌ the same object: no reader hears of it
    // add: (current, item: CartItem) => { current.items.push(item); return current },
    // ✅ a new value
    add: (current, item: CartItem) => ({ ...current, items: [...current.items, item] }),
  },
})
```

In development a change inside a value throws where you make it, so you find the mistake at once.

For deep updates, [Immer](https://immerjs.github.io/immer/) fits an action. It gives you a draft to change and returns a new value:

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

This is a deliberate choice: no proxies, no deep tracking. The value you read is the value that was written, so it passes between Vue, React and the others without surprises.

## Tasks: Actions That Wait

When a change needs a request first, write a **task**. It is an `async` function beside the actions. It does its waiting, then returns what to do with the value:

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'catalog',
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

await lighthouse('cart').addById('42') // in any app
```

The function it returns gets the value **at that moment**. So whatever was added or removed while the request ran is kept.

While a task runs, readers keep the old value. Whether one runs is a value of its own:

```tsx
// orders (React): the button waits with the request, whichever app started it
import { useLighthousePending } from 'mariner-fe/lighthouse/react'

const busy = useLighthousePending('cart')
return (
  <button disabled={busy} onClick={() => void lighthouse('cart').addById('42')}>
    Add a compass
  </button>
)
```

The promise never rejects: it gives `true` when the task ran to its end and `false` when it did not. [More on Tasks](#more-on-tasks) has the cases, and how a newer call replaces an older one (a search box).

## Events

Not everything is state. An **event** is a message to whoever listens at that moment: "item added", for a toast or your analytics.

```ts
import { emit, on } from 'mariner-fe/lighthouse'

const off = on('cart:add', (item, { app, at }) => {
  console.log(`${app} added ${item.name} at ${new Date(at).toISOString()}`)
})

emit('cart:add', { id: 'compass', name: 'Compass', price: 24 })
off()
```

The listener gets the payload, the app that sent it (`null` for the host page) and the time. In a component, `useLighthouseEvent('cart:add', listener)` of your framework stops listening by itself.

Use an event for what happened. Use an action to change a beacon. An event is not stored: a listener added later does not hear it.

## Types

The app that defines a beacon declares its type once, in the global `MarinerState`. Events go in `MarinerEvents`:

```ts
// catalog/src/cart.ts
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

Now `lighthouse('cart')` knows its value, its actions and its tasks in every app, and `emit('cart:add', 'oops')` is an error.

Other apps see these declarations through the [generated types](./type-generation). Their `tsconfig.json` includes the file:

```json
// orders/tsconfig.json
{ "include": ["./navigator.ts", "src", "../.mariner/mariner.d.ts"] }
```

```tsx
// orders/src/CartSummary.tsx: catalog's type, without importing catalog
import type { ValueOf } from 'mariner-fe/lighthouse'

type Cart = ValueOf<MarinerState['cart']> | undefined
```

- A beacon without actions may be declared by its value's type alone: `theme: 'light' | 'dark'`.
- A key nothing declares takes explicit types, `lighthouse<Theme>('theme')` or `lighthouse<Cart, CartActions, CartTasks>('cart')`. Otherwise it is `unknown`.
- Two apps that declare one key with types that do not fit each other are a [`sail check --types`](#sail-check) problem.

## Persistence and Sync

Two options keep a beacon across reloads and tabs:

```ts
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: 'catalog',
  persist: 'session', // a reload keeps it ('local': across sessions too)
  sync: true, // the visitor's other tabs see each change, both ways
})
```

- **`persist`** stores the value as JSON in `sessionStorage` or `localStorage`, under `mariner-lighthouse:{key}`. `{ storage, key }` names another key. A value JSON would change (a `Map`, a `Date`, a class instance, `NaN`, a function, a cycle) is not stored, and the error is [reported](#errors) with `info: 'persist'`. So are storage errors and stored text that is not JSON. Writing `undefined` removes the stored value.
- **`sync`** sends each change to the page's other tabs over a `BroadcastChannel` (`mariner-lighthouse:{key}`, or `{ channel }`). The last write wins. A value that cannot be cloned is reported with `info: 'sync'`.

Both belong to the definition: the first one on the page sets them up.

## On the Host Page

Your page can take part too, with the same API. Load Mariner's `importmap.js` first, then import Lighthouse by its name:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { defineBeacon, lighthouse, on } from 'mariner-fe/lighthouse'

  on('cart:add', (item, { app }) => analytics.track('add_to_cart', { app, id: item.id }))
  defineBeacon('user', { initial: { id: 42, name: 'Ada' } }) // the page knows who signed in
  lighthouse('cart').clear() // an action, as any app may call it
</script>
```

The page may set any beacon, owned or not: it owns the apps. What it does is logged without an app (`app: null`).

- Every [`importmap.js`](./import-maps) maps the name: `sail dev`'s always, a build's when an app of the directory uses Lighthouse.
- A page with its own bundler can install `mariner-fe` and import `mariner-fe/lighthouse` from it. That copy joins the page's one store ([How It Loads](#how-it-loads)).
- An `--import-map` build's map has root-relative URLs. For a page on another origin, build it with [`--public-url`](./import-maps#serving-from-another-origin).

## Ownership

`owner` names the app that may write the beacon directly, with `set` and `update`. Every other app reads it and calls its actions:

```ts
// orders
const cart = lighthouse('cart')
cart.clear() // runs catalog's clear, logged as orders'
cart.set([]) // refused: orders does not own the cart
```

A refused write changes nothing. In development it throws where you wrote it. In production it is only reported, as a [`mariner:error`](#errors) with `info: 'owner'`, so the page goes on.

The message says who may write: `mariner lighthouse: "cart" is owned by catalog: orders may not set it (its actions it may call)`.

A beacon without `owner` may be set by anyone. The host page's own writes are never refused.

Mariner knows which app is which: the build binds each app's import of Lighthouse to the app's name. You write nothing for it. Two apps can also [own one beacon together](#shared-ownership).

## Props, Lighthouse or a Store App?

|               | [Props](./navigators#typing-props)            | Lighthouse                                                | A store app (`navigator:shared`, [example](../examples/shared-state))    |
| ------------- | --------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Good for      | Configuring one instance: a title, an id      | What every app may need: the cart, the user, "item added" | Rich state of a group of apps in one framework                           |
| Who writes it | The host page, or the app that mounts another | The owner and the host page, every app through actions    | The apps importing the store                                             |
| Who reads it  | The mounted app                               | Every app and the host page                               | The apps importing the store                                             |
| Frameworks    | Any                                           | Any                                                       | The store's (Pinia: Vue apps on one [shared](./shared-dependencies) Vue) |
| Coupling      | The page knows the app's props                | A name, its type and its actions: no app imports another  | An import of the store app: a deploy of it can break its importers       |
| Reactivity    | `update(props)`                               | Shallow: replace values                                   | The framework's (deep, with Pinia)                                       |

The address in the browser is shared state too. [Helm](./helm), the page's router, keeps it in Lighthouse (the beacon `mariner:helm`, owned by `mariner`), so every app reads the same route.

## Advanced

### Beacons

`defineBeacon(key, options)` returns the beacon. Its members:

```ts
import { defineBeacon } from 'mariner-fe/lighthouse'

export const locale = defineBeacon('locale', { initial: 'en', owner: 'shell' })

locale.get() // 'en' (inside an effect or a computed, a dependency)
locale.peek() // 'en' (never a dependency)
locale.set('de') // every reader on the page sees 'de'
locale.update((current) => current.toUpperCase())
const stop = locale.subscribe((value) => (document.documentElement.lang = value)) // now and after each change
```

| Option    | What it is                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `initial` | The value until something else is written: a value, not a function that makes one                                                       |
| `owner`   | The app (`'catalog'`) or apps (`['catalog', 'checkout']`) that may `set` and `update` it ([Ownership](#ownership)). Omitted: anyone may |
| `actions` | `(current, ...args) => next`: methods every app may call ([Actions](#actions))                                                          |
| `tasks`   | `async ({ signal }, ...args) => (current) => next`: methods that return a promise ([Tasks](#tasks-actions-that-wait))                   |
| `persist` | `'local'` or `'session'`, or `{ storage, key }` ([Persistence and Sync](#persistence-and-sync))                                         |
| `sync`    | `true`, or `{ channel }`: the page's other tabs see each change, both ways                                                              |

The first definition on the page wins: its `initial`, its actions and tasks, its `persist` and `sync`. The app's module defines the beacon once, at its top level, however many times the app is mounted.

`subscribe` follows the Svelte store contract: it calls you with the value at once and after each change, and returns the function that stops it.

### Before the Definition

Islands load in any order, and an app may never come to the page. So a reader can be there before the app that defines the beacon. What it reads until then depends on `initial`:

- **A JSON literal** (`[]`, `{ open: false }`, `0`, `'light'`, `[] as CartItem[]`, a module-level `const` of one): the build reads it from the code, and Mariner's `importmap.js` carries it to the page. Another app reads `[]` from its first render.
- **Anything else** (`new Map()`, `Date.now()`, a call): the beacon is `undefined` until the app that defines it loads. `sail build` notes it (`lighthouse-initial`).

On a page without Mariner's `importmap.js` it is always `undefined`. So write `items?.length ?? 0` wherever the value may be missing.

The map also carries the names of the actions and tasks. Called before the definition, they do nothing: an action returns `false`, a task resolves to `false`.

When the definition runs, the beacon keeps a value that was written meanwhile (by the page, say). Otherwise it starts with `initial`.

You find all of it in `window.__MARINER__.lighthouse` (`initial`, `actions`, `tasks`). `sail dev` reads it from the apps' sources, a build from its manifests, and `sail serve` gives each request the one of its releases.

### More on Actions

An action runs synchronously. Its reads are no dependency of the effect that calls it, and it must return a new value, never change the one it gets.

It returns `true` when it ran, and `false` when it did not:

- no app has defined the beacon on the page yet
- the definition has no such action (development warns for both)
- the action threw: a [`mariner:error`](#errors) with `info: 'action'`, the value unchanged

An action cannot be named like a member of the beacon (`key`, `owners`, `get`, `peek`, `set`, `update`, `subscribe`, `pending`): it is a type error, and development warns. An action may not wait: one that returns a promise belongs in `tasks`.

### More on Tasks

#### While It Runs

Like an action, a task is a method of the beacon for every app. It runs the owner's code, and the write is the caller's, logged with the task's name and how long it took (`cart · orders · addById() · 120 ms`). It may also return nothing, when there is nothing to change.

The call resolves to:

| Value   | When                                                                                                                                                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `true`  | The task ran to its end                                                                                                                                                                                                                                |
| `false` | It failed (a [`mariner:error`](#errors) with `info: 'action'`, the value unchanged), a newer call took over ([below](#calls-that-overlap)), no app has defined the beacon on the page yet, or it has no such task (development warns for the last two) |

Whether a task runs is in `pending`, which is read like a beacon:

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

#### Calls That Overlap

Calls of one task that overlap all run, and each changes the value as it ends. Two `addById` calls add two items, in the order their requests end.

For a search box or a filter, only the newest call counts. Say `latest` in the definition:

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

A newer call of that task, from any app, then takes over. The one before resolves to `false` at once, its `signal` aborts (pass it to `fetch`, so the request stops too), and what it still returns is ignored. That is no error. Without `latest`, the `signal` never aborts.

### Derived Values and Effects

Outside a component you can compute a value from beacons, or run code whenever one changes:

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

The first definition on the page wins: its `initial`, its actions and tasks, `persist` and `sync`. Another app's definition joins it when both list the same owners and the app is one of them. Everything else is refused, with a `mariner:error` (`info: 'owner'`), and the first definition stays:

- an app defines a beacon it does not own
- the owner lists differ
- two definitions have no `owner`

Definitions whose actions (or tasks) differ are allowed, but development warns. An action runs the code of the definition that won, so calling one it lacks does nothing. [`sail check`](#sail-check) catches all of these before a deploy.

Mariner takes an app's name from the build, wherever the app is mounted: in its island, with `navigator.mount()`, inside another app. The bindings take it from the adapter that mounted the component. The adapter's `name` option is only for another name than the app's own ([The App's Name](./navigators#the-app-s-name)).

### Each Framework in Detail

Every binding has the same three functions: `useLighthouse(key, select?)`, `useLighthousePending(key)` (whether one of the beacon's [tasks](#tasks-actions-that-wait) runs) and `useLighthouseEvent(name, listener)`. What you read with them updates only when the value, or what `select` takes from it, is another one (`Object.is`). They stop with the component.

What a component does is attributed to its app, so ownership, errors and the overlay name the right one. Each binding uses the app's own copy of its framework (a peer dependency).

#### Vue: `mariner-fe/lighthouse/vue`

`useLighthouse` and `useLighthousePending` return read-only refs. Reading `.value` makes the beacon a dependency of the render, a `computed` or a `watch`. Write through the beacon's actions, or its `set` in the owner.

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

#### React: `mariner-fe/lighthouse/react`

The hooks return the values themselves. Keep `select` stable (a function at module level) or cheap, and write through the actions in event handlers.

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

React hears of a change one microtask after the write, once per microtask however many writes there were. That keeps a write during another component's render legal. In tests, `await` (or `act`) after a write before you read the DOM.

#### Preact: `mariner-fe/lighthouse/preact`

React's hooks, for Preact 11. They subscribe in a layout effect, because Preact runs `useEffect` only after the next frame: a write right after the render is heard. See the [Preact guide](./preact#lighthouse-and-helm).

#### Svelte: `mariner-fe/lighthouse/svelte`

For Svelte 5, called in the component's `<script>`. `useLighthouse` and `useLighthousePending` return an object whose `current` Svelte tracks wherever it is read: markup, `$derived`, `$effect`. The subscription lasts while something reads it. `useLighthouseEvent` listens from the component's mount to its destruction. See the [Svelte guide](./svelte#lighthouse-and-helm).

#### Solid: `mariner-fe/lighthouse/solid`

For Solid 2, called while the component runs. `useLighthouse` and `useLighthousePending` return accessors, which JSX, a memo or an effect follows. They start once the component settled. See the [Solid guide](./solid#lighthouse-and-helm).

#### Lit: `mariner-fe/lighthouse/lit`

For Lit 3, reactive controllers that take the element first: `useLighthouse(this, key, select?)`. Make them as the element is made, and read `value` in `render`. They start with the element's first update and find the app from any element inside it. They import nothing of Lit's. See the [Lit guide](./lit#lighthouse-and-helm).

### Errors

An error in anything Lighthouse runs for an app never reaches another app. It becomes a `mariner:error` event on `document`, the event the [adapters](./navigators#errors-and-fallbacks) use, with `phase: 'lighthouse'`. A refused write or definition does too:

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

- `app`: the app whose callback failed, whose write was refused or who called the action. `null` for the page
- `key`: the beacon, when there is one
- `release`: the release the app runs, when the page's import map knows it

In development each error is also logged with `console.error`, except a refused write, which throws instead. `NavigatorErrorDetail` (`mariner-fe/navigator`) is the union of the adapters' detail and this one: check `phase`.

### The Overlay

The [dev overlay](./dev-server#the-dev-overlay) (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>) has a Lighthouse section on any page whose apps use it.

For each beacon:

- its owners, actions and tasks: `owned by catalog`, `add() clear() async addById()`. `not defined` when it was read before any app defined it
- its value, on one line, and how many task calls run now: `1 running`
- who set it last: `set by orders via clear() at 14:02:11`
- who reads it, counting effects, subscriptions and computeds by app: `read by catalog ×3, orders ×2`
- in development, **Edit**: its value as JSON. **Set** writes it as the page, and the apps update at once

Below them the log: the last 20 writes, action calls and events, newest first, each with its app (`page` for the host page) and time. For example `cart · orders · clear()`, `cart · orders · addById() · 120 ms`, `cart · catalog · persist`, `event cart:add · catalog`.

It reads the page's runtime through the global and never loads a core itself: a page without Lighthouse says so. `sail dev`'s `importmap.js` records from the page's start; a build's overlay (`sail build --overlay`) starts its log when it opens, and has no editor.

### `sail check`

Every build records what each app does with Lighthouse in its `mariner-manifest.json`, read from its code:

```json
{
  "name": "catalog",
  "lighthouse": {
    "defines": [{ "key": "cart", "owners": ["catalog"], "actions": ["add", "clear"], "literal": true, "initial": [] }],
    "reads": ["cart"],
    "calls": [{ "key": "cart", "action": "add" }],
    "emits": ["cart:add"],
    "listens": []
  }
}
```

```json
{
  "name": "orders",
  "lighthouse": {
    "defines": [],
    "reads": ["cart"],
    "calls": [{ "key": "cart", "action": "clear" }],
    "emits": [],
    "listens": []
  }
}
```

| Entry     | What counts                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defines` | `defineBeacon`: its owners, its actions, its `tasks` when it has any, its `initial` when it is a JSON literal                                             |
| `reads`   | `lighthouse(key)`, `useLighthouse(key)`, `useLighthousePending(key)`                                                                                      |
| `calls`   | A method called on a beacon: `lighthouse('cart').clear()`, or `cart.add(item)` on one the module defines, holds or imports from another module of the app |
| `emits`   | `emit`                                                                                                                                                    |
| `listens` | `on`, `useLighthouseEvent`                                                                                                                                |

A key that is not a string literal (or a module-level string constant) makes the app `dynamic: true`. Options, owners or actions the build cannot read make the definition `dynamic`.

[`sail check`](./check#lighthouse) compares the apps a page may run together (live, canaries, `--all-releases`, `--against`):

**Problems** (exit code 1):

- two apps define one beacon with different owner lists, or both without owners: on a page with both, the second definition is refused
- an app defines a beacon its own owner list leaves out
- a beacon is owned by apps none of which defines it
- an app calls an action (or a task) that an app defining the beacon does not have: on a page with both, the call does nothing

**Warnings**:

- an app reads a beacon no app defines (or calls its action), or listens to an event no app emits. That is fine when the host page does it. A `dynamic` app silences these two
- two definitions have different actions or tasks (the messages write a task as `async addById()`)

```text
Error: orders calls empty() of the Lighthouse beacon "cart", which catalog defines without it (its actions: add(), clear()): on a page with both the call does nothing
1 Lighthouse action call not defined (6 pairs checked). … define each Lighthouse beacon in its owners only, with one owner list, and the actions the apps call; … then run sail check again
```

When the apps agree:

```text
✓ Every import is exported: 6 pairs of 11 apps checked; Lighthouse: 1 beacon and 1 event of 2 apps, their definitions and action calls in agreement
```

`sail build` warns about the apps it built:

- `lighthouse-owner`: a definition another app's would refuse, or the other way around
- `lighthouse-action`: an app calls an action a definer lacks, or defines a beacon without an action another app calls
- `lighthouse-initial`: an `initial` the page's map cannot carry

With [`--types`](./check#types), `sail check` also compares each beacon and event that two apps both declare in `MarinerState` and `MarinerEvents`, as built. `sail build --types` warns `breaking-type` for one typed differently.

### On the Server

With [server rendering](./ssr-state-and-routes#lighthouse-on-the-server) (experimental), an `ssr` app's islands render with Lighthouse on the server. Your code stays the same. This is what differs:

- **Each app renders as if it were alone on the page**, in a graph of its own per page view: its own beacons (its cargo may write them) and its island's writes. Two visitors never share a value
- **Another app's beacon reads as its literal `initial`** (what the import map notes), else `undefined`: never that app's current value. Writing to it, or calling its actions, during a server render is dropped, with a development warning. What an island shows from another app's state appears once it runs in the browser
- **Persisted beacons are `undefined` on the server.** A beacon with `persist` is the visitor's own state, which the server never has. `get()`, `peek()` and `useLighthouse` give `undefined` there, not `initial`. A write is ignored, with a development warning. Render a placeholder or a default: the visitor's stored value shows just after the island hydrated. `sync` does nothing on the server either
- **Islands render against a snapshot**: an island sees its own writes, never another island's. Write state that other islands read in the app's cargo, not while rendering
- **The page starts from the server's state**: each app's written beacons are in the page's head, and the browser's Lighthouse begins with them (logged as `server` writes), so a definition keeps them instead of its `initial`. A stored `persist` value still wins when the beacon is defined
- **Islands hydrate with what their render read**: `useLighthouse` (Vue, React, Preact, Svelte, Solid and Lit) gives a hydrating island the value its app's server render read (`serverValue(app, key)`: `{ value }`, else `undefined`), so another app's beacon and a persisted one match the server's HTML; the island shows the page's value right after. A component that mounts (no server HTML) gets the page's value at once
- **A streamed result's state arrives late** (a [streamed page](./islands#streamed-results-stream)): the island runtime hands each result's state script to the page's Lighthouse as it arrives (its runtime's `restore`), so an island hydrates with its server values even when other apps started Lighthouse before. A beacon defined already takes the server's value, as a write
- **No task runs on the server**: called during a render, it resolves to `false` (a development warning once per task) and `pending` is `false`. Load what the first render shows in the app's [cargo](./cargo) or a [route's loader](./helm#loaders)
- **Effects and events are browser work**: a module-scope `effect` runs once in the server process, outside every page view, and an `emit` during a render reaches only that render's listeners

### Development and Production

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

### How It Loads

- **One core per page.** Lighthouse's core is shared without being listed in `shared`: an app whose code imports `mariner-fe/lighthouse` loads it from `/{rootBase}/_shared/mariner-fe@{major}/lighthouse.js`, built once for the dir like any [shared dependency](./shared-dependencies#lighthouse) (pinned in a linked build, a pointer and a map entry with `--import-map`, recorded in the manifest's `shared` as `mariner-fe@3`). An app that never imports it loads nothing: the adapters never import it.
- **One runtime per page, whatever loaded it.** The first copy of the core that runs installs its runtime on `globalThis[Symbol.for('mariner.lighthouse')]`; every later copy (an app bundled elsewhere, a host page's own bundle, a micro-app of an older mariner-fe) finds it and delegates to it, so the page has one store and one reactive graph. The copy that runs first decides what the page can do: one of mariner-fe 3.0 knows no tasks (a beacon has no task methods and no `pending`; `useLighthousePending` is `false`). A copy that does not speak the installed runtime's protocol warns once and keeps a store of its own. The runtime is installed on first use, not on import.
- **Each app attributed.** In each app's code, `mariner-fe/lighthouse` is a small facade bound to the app's name (`forApp('catalog')`), so what it does carries its name: ownership, action calls, errors, the overlay. A shared fleet's apps each get their own. A beacon an app imports from its own module (`import { cart } from './cart'`) is its handle: its calls are the app's. The bindings take the name from the adapter, whose import in the navigator the build binds to the app alike, and the host page is unattributed. `forApp(app)` (an export) gives the API attributed to any app: for tests and tools.

### Size

The core, as a build serves it, is 11.8 kB minified and 5.0 kB gzipped. It is loaded once per page and cached immutably. It contains a reactive graph built on the core of [alien-signals](https://github.com/stackblitz/alien-signals).

The Vue binding adds under 1 kB to an app, the React one under 2 kB. Apps that do not use Lighthouse pay nothing.

### Limitations

- **Shallow only.** A beacon notices a new value, never a change inside one: replace values (actions, `update`, Immer's `produce`). There is no deep reactivity and no proxy, by design
- **Actions are synchronous.** An action returns the next value; what has to wait first is a [task](#tasks-actions-that-wait)
- **A task's progress is one boolean per beacon.** `pending` says that a task of the beacon runs, not which one or how far it is: keep that in the beacon's value (a status an action sets) when readers need it
- **Effects do not nest.** An effect created inside another is independent: return its stop function as the outer effect's cleanup to tie them
- **React updates one microtask later** than the write (Vue and plain subscribers at once): tests await before reading the DOM
- **`persist` stores JSON**: a value JSON would change (`Map`, `Date`, class instances, `NaN`, cycles) is refused and reported, not silently stored differently. `sync` sends structured clones, so it takes more, but not functions or DOM nodes
- **Ownership is attribution, not security.** Any script on the page can call `forApp('catalog')`: the owner check catches mistakes between cooperating apps, it does not keep out hostile code
- **On the server, each app alone**: an app's server render never sees another app's state and persisted beacons are `undefined` there: an island shows them just after it hydrates ([On the Server](#on-the-server))
- **Events are fire-and-forget**: no request/response, no replay for a listener that subscribes late (read a beacon for state that must outlive the event)
