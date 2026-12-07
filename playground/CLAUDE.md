# Playground

Example microfrontend apps for testing and demonstrating Mariner.

## Apps

- `app1/` — Vue 3 SPA (JS config), imports `navigator:shared` for pinia store, lazy-imports `navigator:lazy`. Has `cargo.ts` for server-side data injection demo (uses `useCargo()` in App.vue). Its navigator takes a `title` prop (`App.vue`'s `defineProps`, inferred: no explicit generic; `sail generate` reads it with Golar, `App1Props = NavigatorProps<typeof navigator>`), shown in place of 'APP 1'. Defines and owns the Lighthouse cart (`src/cart.ts`: `defineBeacon('cart', { initial: [] as CartItem[], owner: ['app1'], persist: 'session', sync: true, actions: { add, clear } })`; `declare global` `MarinerState.cart: typeof cart`, `MarinerEvents` `cart:add`). `src/components/CartShop.vue` ("Ship's store", below the rest of `App.vue`): three products (`button[data-product]` "Add to cart": `cart.add(product)` and `emit('cart:add', product)`), `[data-testid=app1-cart-count]` "N in the cart" through `useLighthouse('cart', (items) => items.length)`
- `app2/` — Vue 3 SPA with env vars (`.env`, `.env.test`), imports `navigator:shared` and `navigator:js-test`
- `app3/` — React 19 app with `createReactNavigator` (`main-navigator.tsx` wraps `App` in `<StrictMode>`); a `title` prop in place of 'Vite + React'. Reads the cart (`src/CartSummary.tsx`: `useLighthouse('cart', select)` for the count and the total, `[data-testid=cart-count]`, `[data-testid=cart-total]`; "Clear cart" calls the cart's action, `lighthouse('cart').clear()` (app1's code, app3's write: app3 may not `set` it), disabled at 0). Its `tsconfig.json` includes `../.mariner/mariner.d.ts`, so `MarinerState['cart']` is app1's beacon (`ValueOf<…>` its value). Two buttons now: tests pick the counter by its name (`count is`)
- `shared/` — Pinia store consumed by other apps via `navigator:shared`. Exports only `pinia` and `useCounter` (no wildcard re-export).
- `lazy/` — Lazy loading example (simple function export)
- `global-env/` — Environment variable handling example (mariner name: `envs`)
- `js-test/` — Plain JavaScript (non-TypeScript) example
- `tailwind-vue/` — Vue 3 app styled with Tailwind 4 (`@tailwindcss/vite`), imports `navigator:shared`; in the `shared-vue` fleet with `app1` and `shared`
- Helm's apps (the `routing` fleet, isolated; each under its own prefix, linking to the others by name, typed by `MarinerRoutes`):
  - `catalog/` — Vue 3 on vue-router 5.6.1 (`src/router.ts`: `createRouter({ history: createHelmHistory(), routes })`, `list` `/catalog`, `item` `/catalog/:id`, `elsewhereRoute()`); `RouterLink` inside, `HelmLink to="orders:list"`/`"orders:order"`, and a route handle, `helm('help:topic').href({ topic: 'shipping' })`, on a plain `<a>` ("How we ship"). Items: compass €24, spyglass €58, lantern €17
  - `orders/` — React 19 on React Router 8.5.3 (`src/router.tsx`: `createHelmRouter`, `list` `/orders`, `order` `/orders/:id` with a loader (`src/data.ts` `loadOrder`, 100 ms; order 1 Delivered, order 2 At sea) and a `HydrateFallback`); `<Link>` inside, `HelmLink` to `catalog:item`, `catalog:list`, `help:contact`. Its modules are `src/App.tsx` and `src/data.ts`: with a `src/orders.ts` next to `src/Orders.tsx`, `./src/Orders` resolves to the `.ts` file on a case-insensitive disk (`.ts` is tried before `.tsx`, by Vite too), and the build's scan read the wrong module
  - `help/` — Vue 3 without vue-router: `defineRoutes` (`src/routes.ts`: `index` `/help`, `contact` `/help/contact`, `topic` `/help/:topic` with a loader, `src/articles.ts` `loadArticle`, 150 ms, aborted by the signal), `useHelm(routes)` in `App.vue`, and `useHelm('orders:order', (order) => order?.params.id)`: at orders' order route help renders one line, its only content at another app's URL (`aside[data-testid="order-help"]` "Waiting for order 1? Delivery times", a `HelmLink` to its `shipping` topic; no `<h1>`), `HelmLink`, and the contact form's `useLeaveGuard` (`confirm('Leave without sending your message?')` while the textarea has text; Send clears it and `navigate('help:index')`)

## Testing Client

`client/` contains static HTML files that load the microfrontends by URL (`/{app}/navigator.js`); no import map is needed, since shared dependencies come from `/_shared/`. Used for local integration testing:

```bash
# From root
pnpm client:index    # Serve the test client
pnpm client:build    # Serve built output
```

Without props both render what they always did (the E2E snapshots and screenshots rely on it), plus the cart (empty at load). Every Vue navigator is `createVueNavigator(App, { setup: (app) => app.use(pinia) })`: one Vue app per mount; app1's and app3's adapters get `name: 'app1'`/`name: 'app3'`, since the client pages mount them with `mount()` and Lighthouse's bindings take the app from it (else unattributed: the page's).

`client/helm/index.html` (`pnpm client:helm`: `sirv --single` on port 8081, so every path is the page; with `pnpm dev`) mounts `catalog`, `orders` and `help` by `navigator:` names, each once: the URL decides what each renders (try `/catalog`, `/catalog/compass`, `/orders/1`, `/help/shipping`, `/help/contact`). Its own links (`/catalog`, `/orders`, `/help`, the spyglass by `href('catalog:item', …)`, the handle's shortcut, from the map's tables) and a line showing each `mariner-helm:navigate`. No `<h1>` of its own (Helm announces the apps'). The E2E's `helm` project uses a page like it.

Both client pages load `http://localhost:3000/importmap.js` and log each `cart:add` in `#cart-log` from a module importing `mariner-fe/lighthouse` by the map's name (`Host page: app1 added Compass (1 so far)`). `client/index/index.html` mounts app2, app1 and app3 by selector (`mount('#app3')`, the handle on `window.app3`); `client/index/islands.html` loads `http://localhost:3000/mariner-island.js` and shows `<mariner-island>`s: two of app1 (a button renames the first through its `props` attribute), app3 (`loading="idle"`, a button removes it) and tailwind-vue (`loading="visible"`, below the fold).

## Every App Has

- `mariner.config.ts/js` — Mariner config via `defineMarinerConfig()`
- `navigator.ts/js` — Entry point exporting the navigator (contract v2: `mount(target, props)` returns `{ update, unmount }`)
- `package.json` — App dependencies (includes `mariner-fe: workspace:*`, `vite: ^8`) and a `typecheck` script (run for every app by the root `pnpm typecheck`)
- `vite.config.ts` — leftover standalone Vite config; Mariner never reads it (it runs Vite with `configFile: false` and the `mariner.config` settings), so apps are built with the Mariner CLI, not `vite build`
- `cargo.ts` (optional) — Server-side data loader, exports `cargo = async () => ({ ... })`

## Shared Dependencies

`app1`, `app2` and `tailwind-vue` set `shared: ['vue']`, `shared` sets `shared: ['vue', 'pinia']`, and `app3` sets `shared: ['react', 'react-dom']`, so a build has `dist/_shared/{vue@3,pinia@4,react@19,react-dom@19}`, plus `mariner-fe@{major}` (Lighthouse's core, shared without a `shared` entry because app1 and app3 import it, and Helm's, with it, because catalog, help and orders do). `catalog` and `help` set `shared: ['vue']`, `orders` `shared: ['react', 'react-dom']`; vue-router and React Router are bundled into their apps. Other apps bundle their dependencies.

## Cross-App Imports

Apps can import from each other using virtual modules:

```ts
import { pinia } from 'navigator:shared'
```

## Generated Files

`.mariner/` directories are generated by `sail generate` — do not edit. Regenerate with the built CLI: `pnpm --filter mariner-fe build`, then `node ../packages/mariner/bin/index.mjs generate --all` from `playground/` (and the same from the repo root for the root `.mariner/`).

## Dependency Versions

- Vue 3.5+, Pinia 4.x (needs the `@vue/devtools-api` 8 peer), React 19
- `@vitejs/plugin-vue` 6.x, `@vitejs/plugin-react` 6.x
- Tailwind 4 in `tailwind-vue`; `app2` deliberately stays on Tailwind 3 (PostCSS setup)
- vue-router 5.6.1 (`catalog`), react-router 8.5.3 (`orders`): exact, as mariner-fe's tests
- TypeScript 7 in every app. The Vue apps (`app1`, `app2`, `tailwind-vue`, `catalog`, `help`) type-check with Golar (`pnpm typecheck` → `golar tsc --noEmit`, configured by `golar.config.ts`), because `vue-tsc` needs the JS compiler API that TS 7 removed
