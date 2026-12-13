# Shared State Example

Two apps on one page often show the same thing, such as a cart. This page builds that in two ways, both from the playground:

- **[Lighthouse](#lighthouse-a-cart-across-vue-react-and-the-page)**, for any app in any framework, and the page itself. No app imports another. Start with this one.
- **[A Pinia store](#a-pinia-store-navigator-shared)** that one app exports, for Vue apps that share Vue anyway.

## Lighthouse: A Cart Across Vue, React and the Page

[Lighthouse](../guide/lighthouse) keeps shared state in **beacons**: a value under a name, owned by one app. Here it is at work:

<LighthouseDemo />

In the playground, `app1` (Vue) sells things and owns the cart. `app3` (React) shows the count and the total, and empties it. The page logs what was added.

### The Owner: app1

`app1` defines the cart, and the actions that may change it:

```ts
// app1/src/cart.ts
import { defineBeacon } from 'mariner-fe/lighthouse'

export type CartItem = { id: string; name: string; price: number }

export const cart = defineBeacon('cart', {
  // A literal: app3 reads [] even before app1 loads
  initial: [] as CartItem[],
  owner: ['app1'], // only app1 (and the page) may set it
  persist: 'session', // a reload keeps the cart
  sync: true, // and the page's other tabs see it
  actions: {
    // A new array: never change the old one
    add: (items, item: CartItem) => [...items, item],
    clear: (): CartItem[] => [],
  },
})

// The types, for every app:
// sail generate writes them to .mariner/mariner.d.ts
declare global {
  interface MarinerState {
    cart: typeof cart
  }
  interface MarinerEvents {
    'cart:add': CartItem
  }
}
```

Its component adds items, and emits an event for whoever listens:

```vue
<!-- app1/src/components/CartShop.vue -->
<script setup lang="ts">
import { emit } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { cart, type CartItem, PRODUCTS } from '../cart'

// A read-only ref
const count = useLighthouse('cart', (items) => items.length)

const add = (product: CartItem) => {
  cart.add(product)
  emit('cart:add', product)
}
</script>

<template>
  <button v-for="product in PRODUCTS" :key="product.id" @click="add(product)">Add {{ product.name }}</button>
  <p>{{ count }} in the cart</p>
</template>
```

### A Reader: app3

`app3` reads the cart by its name, and empties it with the cart's own action:

```tsx
// app3/src/CartSummary.tsx
import { lighthouse, type ValueOf } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

// app1's type, from .mariner/mariner.d.ts
type Cart = ValueOf<MarinerState['cart']> | undefined

const itemCount = (cart: Cart) => cart?.length ?? 0
const total = (cart: Cart) => cart?.reduce((sum, item) => sum + item.price, 0) ?? 0

export function CartSummary() {
  const count = useLighthouse('cart', itemCount)
  const sum = useLighthouse('cart', total)

  return (
    <div>
      Cart: {count} items, €{sum}
      <button onClick={() => lighthouse('cart').clear()} disabled={count === 0}>
        Clear cart
      </button>
    </div>
  )
}
```

`app3` does not own the cart, so it may not set it. `lighthouse('cart').set([])` in `app3` is refused: the cart stays as it is, you get a `mariner:error`, and in development it throws. `clear()` is fine, as it runs `app1`'s code.

For the types, `app3`'s `tsconfig.json` includes `../.mariner/mariner.d.ts`.

### The Host Page

The page can take part too. `importmap.js` lets its script import Lighthouse by name:

```html
<!-- playground/client/index/index.html -->
<p id="cart-log">Add something to app1's cart: the host page hears of it here</p>
<script src="http://localhost:3000/importmap.js"></script>
<script type="module">
  import { on } from 'mariner-fe/lighthouse'

  let added = 0
  on('cart:add', (item, { app }) => {
    document.getElementById('cart-log').textContent = `Host page: ${app} added ${item.name} (${++added} so far)`
  })
</script>
```

## A Pinia Store: `navigator:shared`

An app can export a Pinia store, and other Vue apps [import it](../guide/virtual-modules). This one is named `shared`, and it has nothing to show: it only exports.

```ts
// shared/navigator.ts
import { createPinia } from 'pinia'
import { defineStore } from 'pinia'

export const pinia = createPinia()

export const useCounter = defineStore('counter', {
  state: () => ({ counter: 0 }),
  actions: {
    update() {
      this.counter++
    },
  },
})
```

The store works across apps only when they run one Vue and one Pinia, so the app [shares](../guide/shared-dependencies) both:

```ts
// shared/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'shared',
  shared: ['vue', 'pinia'],
})
```

An app that uses the store needs `shared: ['vue']` in its config. One that also imports `pinia` itself (`storeToRefs`, stores of its own) should share `pinia` too.

### Using It in Another App

Install the shared Pinia, then use the store as your own:

```ts
// app1/navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
import { pinia } from 'navigator:shared'

// One Vue app per mount, each with the shared pinia installed
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })
```

```vue
<!-- app1/src/components/HelloWorld.vue -->
<script setup lang="ts">
import { useCounter } from 'navigator:shared'

const counterStore = useCounter()
</script>

<template>
  <button @click="counterStore.update">Shared count is {{ counterStore.counter }}</button>
</template>
```

### Two Apps on One Page

`tailwind-vue` uses the same store. Click the counter in one app, and the other's goes up too:

```html
<script type="module" src="/mariner-island.js"></script>

<mariner-island name="app1"></mariner-island>
<mariner-island name="tailwind-vue"></mariner-island>
```

The same holds for apps you mount from a script:

```html
<div id="app1"></div>
<div id="tailwind-vue"></div>
<script type="module">
  const [{ navigator: nav1 }, { navigator: navTw }] = await Promise.all([
    import('/app1/navigator.js'),
    import('/tailwind-vue/navigator.js'),
  ])
  nav1.mount('#app1')
  navTw.mount('#tailwind-vue')
</script>
```

## Advanced

### How the Cart Works

1. Both apps import `mariner-fe/lighthouse`. The build binds each app's import to the app's name, and loads one core for the page, from `/_shared/mariner-fe@4/lighthouse-[hash].js`. The host page gets the same file through `importmap.js`.
2. The first copy to run installs the page's store, and every other use joins it. So `app1`, `app3` and the page read one `cart`.
3. `app1` defines and owns `cart`, so its writes go through. `app3` changes it through the actions `app1` defined. The code is `app1`'s and the write is `app3`'s: the [overlay](../guide/dev-server#the-dev-overlay) shows `set by app3 via clear()`.
4. The import maps note `app1`'s `initial` (`[]`) and the names of the actions, so `app3` renders `0` and has `clear` before `app1` has loaded.

[`sail check`](../guide/check#lighthouse) confirms before a deploy that every action `app3` calls is one `app1` defines. With `--types` it also confirms that both apps' declarations of `cart` agree.

### How the Store Works

1. `navigator:shared` is `/shared/navigator.js` when the page runs.
2. Both apps import that same URL, so the browser loads it once, and both get the same module.
3. So there is one `pinia`, and one state for every app on the page and for every instance of each: each Vue app the navigators create installs the same one.
