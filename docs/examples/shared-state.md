# Shared State Example

Two ways to share state across apps, both in the playground:

- [A Pinia store](#a-pinia-store-navigator-shared) exposed via `navigator:shared`: for Vue apps that share Vue and Pinia anyway
- [Lighthouse](#lighthouse-a-cart-across-vue-react-and-the-page) (`mariner-fe/lighthouse`): for any app, any framework, and the host page, without importing each other

## A Pinia Store: `navigator:shared`

### The shared navigator

The `shared` app exports a pinia instance and a counter store for other apps to consume.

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

```ts
// shared/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'shared',
  shared: ['vue', 'pinia'],
})
```

The store only works across apps if they all use the same Vue and Pinia. A Vue app that uses the store only through `navigator:shared` needs `shared: ['vue']`; one that also imports `pinia` itself (`storeToRefs`, its own stores) should share `pinia` too.

::: info
The shared app exports no `navigator`: nothing mounts it. It only exports data and stores for other apps to import.
:::

### Consuming from another app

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

### How it works

1. `navigator:shared` resolves to `/shared/navigator.js` at runtime
2. Both apps import the same module URL — the browser caches it as a singleton
3. The pinia instance is shared, so store state is synchronized across all apps on the page, and across every instance of each (every Vue app the navigators create installs the same pinia)

### Multiple apps on one page

When two Vue apps both use `navigator:shared`, they share the same pinia instance. Clicking a counter in one app updates the counter in the other:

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

Both apps see the same `useCounter()` state because the browser deduplicates the `/shared/navigator.js` import. The same holds for [islands](../guide/islands):

```html
<script type="module" src="/mariner-island.js"></script>

<mariner-island name="app1"></mariner-island>
<mariner-island name="tailwind-vue"></mariner-island>
```

## Lighthouse: A Cart Across Vue, React and the Page

The playground's cart: app1 (Vue) sells, defines and owns the cart, app3 (React) shows its count and total and clears it through the cart's action, and the client pages log what was added. See the [Lighthouse guide](../guide/lighthouse).

### The owner: app1

```ts
// app1/src/cart.ts
import { defineBeacon } from 'mariner-fe/lighthouse'

export type CartItem = { id: string; name: string; price: number }

export const cart = defineBeacon('cart', {
  initial: [] as CartItem[], // a literal: the import maps carry it, so app3 reads [] before app1 loads
  owner: ['app1'], // only app1 (and the page) may set it
  persist: 'session', // a reload keeps the cart
  sync: true, // and the page's other tabs see it
  actions: {
    add: (items, item: CartItem) => [...items, item], // a new array: beacons are shallow
    clear: (): CartItem[] => [],
  },
})

// Typed for every app: type generation carries this block, and the cart's declaration, to .mariner/mariner.d.ts
declare global {
  interface MarinerState {
    cart: typeof cart
  }
  interface MarinerEvents {
    'cart:add': CartItem
  }
}
```

```vue
<!-- app1/src/components/CartShop.vue -->
<script setup lang="ts">
import { emit } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { cart, type CartItem, PRODUCTS } from '../cart'

const count = useLighthouse('cart', (items) => items.length) // a read-only ref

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

```ts
// app1/navigator.ts: the name attributes the components' Lighthouse calls to app1
export const navigator = createVueNavigator(App, { name: 'app1', setup: (app) => app.use(pinia) })
```

### A reader: app3

```tsx
// app3/src/CartSummary.tsx
import { lighthouse, type ValueOf } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

type Cart = ValueOf<MarinerState['cart']> | undefined // app1's type, from .mariner/mariner.d.ts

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

app3's `tsconfig.json` includes `../.mariner/mariner.d.ts`, so `MarinerState['cart']` is app1's beacon: `lighthouse('cart').clear()` is typed, and so is the value. `clear` runs app1's code; the write is app3's (the overlay shows `set by app3 via clear()`). app3 may not set the cart directly: `lighthouse('cart').set([])` in app3 is refused in every mode (a `mariner:error`, the cart unchanged), and throws in development.

### The host page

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

### How it works

1. Both apps import `mariner-fe/lighthouse`; the build gives each a facade bound to its name and loads one core for the page from `/_shared/mariner-fe@3/lighthouse-[hash].js`. The host page gets the same file through `importmap.js`
2. The first copy to run installs the page's store; every other use joins it, so app1, app3 and the page read one `cart`
3. app1 defines and owns `cart`: its writes go through, app3 changes it through the actions app1 defined. `sail check` confirms that every action app3 calls is one app1 defines, and with `--types` that both apps' declarations of `cart` agree
4. The import maps note app1's `initial` (`[]`) and the action names, so app3 renders `0` and has `clear` before app1 has loaded
