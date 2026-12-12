---
outline: [2, 3]
---

<script setup>
// The showcase is not a VitePress page (scripts/build-showcase.mjs copies it in after the docs build): its links are raw
// anchors with a target, which VitePress's router leaves to the browser (a full page load), under the docs' base
import { withBase } from 'vitepress'
// The E2E tests' screenshot, kept where they write it (one copy): imported, so Vite serves it in docs:dev (/@fs/) and
// emits it hashed in the build. A markdown image would not do: in dev, plugin-vue rewrites a relative src against the
// docs' root, which a file outside docs/ is not under
import screenshot from '../../packages/mariner/e2e/screenshots/harbor-page.jpeg'
</script>

# Showcase: Harbor

Harbor is a ship's chandlery made of six microfrontends in three frameworks (Vue, React and plain TypeScript), each a `<mariner-island>` on one static HTML page: they share one cart, one router and one copy of each framework, and one of them breaks on purpose. Beside the shop, the **Under the hood** panel shows what Mariner does as you click, through the same public APIs any page has: each navigation, each write to the cart, each island and shared package loaded, each error.

**<a :href="withBase('/showcase/')" target="_self">Open the live demo →</a>** It is a static build on GitHub Pages: the files `sail build` writes, with no server behind them. The header, the catalog, the orders and the help are on their pages as HTML already, [written by the build](../guide/prerendering).

<p><img :src="screenshot" alt="Harbor's catalog page: a promo banner, a header with Catalog, Orders, Help and a cart badge showing 2, and six products (Compass, Spyglass, Lantern, Sextant, Ship's bell, Sea chart) with Compass and Lantern in the cart. Beside it, the Under the hood panel shows the route Helm matched and the harbor:cart beacon: owned by catalog, actions add, remove and clear, last written by catalog via add(), two items for €41, with its log." /></p>

The E2E tests take this screenshot of the showcase, built by the same script as the deployed one, so it follows the shop as it changes.

## A Guided Tour

Each step says what to do in the shop, which section of the panel to watch, and the guide behind it. Take them in order, in one tab of the <a :href="withBase('/showcase/')" target="_self">live demo</a>. On a narrow screen the panel is a drawer: the **Under the hood** button opens it.

### 1. Fill the Cart

Add a Compass and a Lantern. The catalog (Vue) marks each `1 in cart`, and the header (plain TypeScript, no framework) counts 2 on its badge and shows a toast for each. Neither imports the other: the cart is one [Lighthouse](../guide/lighthouse) beacon, `harbor:cart`, which the catalog defines and owns, and which the header and orders read too.

**Watch Shared state**: the beacon's owner (`catalog`), its actions (`add()`, `remove()`, `clear()`), the last write (`catalog via add()`), the value, and the log, where each add is a write and a `harbor:cart:add` event.

The six products are the catalog's [cargo](../guide/cargo): its `cargo.ts` ran once in `sail build`, and the data is in its code (the `build` mode, the one a static host can serve).

### 2. Cross to Another App

Click **Cart** in the header. The URL becomes `/mariner/showcase/orders/cart`, orders (React, React Router) renders the cart page, and the catalog renders nothing: the page has one router, [Helm](../guide/helm), and each app's own router runs on it. No page loads; Back and Forward move between the apps.

Use **+** and **−** on a line. Orders may not write the catalog's beacon, so it calls the beacon's [actions](../guide/lighthouse#actions): they run the catalog's code and count as orders' writes.

**Watch Navigation**: the route each app matches, the page base, and each navigation with the app that started it (`header → /orders/cart`) and how long it took. In Shared state, the last write becomes `orders via remove()` (or `add()`).

### 3. Check Out

From the cart, go to **Checkout**. Its loader brought the ports of delivery and the shipping cost before the page showed. Type a name, then click **Help** in the header: the checkout's leave guard asks before you lose the form, and Cancel keeps you there with what you typed. Then pick a port and place the order: the session's first is `H1001`, the cart is emptied through its `clear()` action, and a reload finds the order again (it is kept for the session).

→ [Helm: guards, loaders and leaving](../guide/helm#guards-loaders-and-leaving)

### 4. Count the Loads

**Watch Islands & loads**: each app is a `<mariner-island>` tag in the page's HTML, and the table shows its state, its release and how long its import and its mount took. `hydrated` is an app whose HTML came with the page: look at the page's source, or turn JavaScript off, and the product is there. `mounted` is an app the browser made. Below it, the shared packages: Vue, React, React DOM and mariner-fe's cores (Lighthouse and Helm), each fetched once for the whole page, although two apps run Vue and two React.

→ [Islands](../guide/islands), [Prerendering](../guide/prerendering), [Shared Dependencies](../guide/shared-dependencies)

### 5. Break Something

Scroll to **Below deck**. The chaos card (React) loads only now: its island has `loading="visible"`, and Islands & loads showed it waiting. Ride a wave, then **Break me**: the component throws while rendering. The error boundary in Mariner's React adapter catches it and reports `mariner:error` (phase `render`); the island relays it as `mariner-island:error` and shows its fallback again, and the host page offers **Relaunch chaos**, a fresh mount. Meanwhile the shop goes on: add another product.

**Watch Errors**: both events, with the app and the phase.

→ [Navigators: errors and fallbacks](../guide/navigators#errors-and-fallbacks), [Islands: events and errors](../guide/islands#events-and-errors)

### 6. Open a Second Tab

In **Try it**, click **Open a second tab**. The new tab starts with a copy of this one's session (the cart, the orders placed), and from then on the cart stays in sync both ways: add a product in one tab and the other's badge follows, its Shared state saying `synced from another tab`.

→ [Lighthouse: persistence and sync](../guide/lighthouse#persistence-and-sync)

### 7. Switch a Release

**Run promo v2** reloads the page with `?mariner=promo@v2`: the banner becomes promo's second release ("Free shipping on orders over €50") for this tab, while the other five apps stay on their live release. **Back to the live promo** (`?mariner=promo@current`) undoes it. The build kept both releases (v1 live, v2 built with `--no-promote`), and its `importmap.js`, built with `--overrides`, points promo at the chosen one in the browser: no server takes part.

**Watch Islands & loads**: promo's release.

→ [Releases: overrides](../guide/releases#overrides)

### 8. Open the Overlay

Click **Open the overlay**, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (<kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on a Mac). It is Mariner's dev overlay, on a build because this one was made with `sail build --overlay`: each app's releases (promo's v1 live and v2 kept, and the one this page runs), the islands, the errors, Lighthouse's beacons and log, Helm's routes and navigations.

→ [The dev overlay](../guide/dev-server#the-dev-overlay), [on a build](../guide/dev-server#on-a-build)

## The Apps

| App                                                                                  | Framework                   | What it shows                                                                                                               |
| ------------------------------------------------------------------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [`header`](https://github.com/Xenossolitarius/mariner/tree/main/playground/header)   | TypeScript, no framework    | Links by route name (`href('orders:cart')`), the current section from Helm's route handles, the cart badge, a toast per add |
| [`promo`](https://github.com/Xenossolitarius/mariner/tree/main/playground/promo)     | TypeScript, no framework    | A banner from the build's env: v1 live, v2 a second release kept beside it                                                  |
| [`catalog`](https://github.com/Xenossolitarius/mariner/tree/main/playground/catalog) | Vue, vue-router on Helm     | Products from its build-time cargo; defines and owns the `harbor:cart` beacon and its actions (`add`, `remove`, `clear`)    |
| [`orders`](https://github.com/Xenossolitarius/mariner/tree/main/playground/orders)   | React, React Router on Helm | The cart page (through the catalog's actions), a checkout with a loader and a leave guard, the orders placed in the session |
| [`help`](https://github.com/Xenossolitarius/mariner/tree/main/playground/help)       | Vue, Helm's `defineRoutes`  | Topics with a loader, a contact form with a leave guard, a line on orders' order page through `useHelm('orders:order')`     |
| [`chaos`](https://github.com/Xenossolitarius/mariner/tree/main/playground/chaos)     | React                       | A card that loads when scrolled into view; **Break me** throws while rendering                                              |

The [host page](https://github.com/Xenossolitarius/mariner/blob/main/playground/client/harbor/index.html) is plain HTML: the six island tags (header's and chaos's props in JSON script children), the `--harbor-*` custom properties every app's CSS reads, and the import map script. The panel, [`under-the-hood.js`](https://github.com/Xenossolitarius/mariner/blob/main/playground/client/harbor/under-the-hood.js), is a plain module of that page, not an app: it reads Lighthouse's and Helm's `inspect()`, the `mariner-helm:navigate`, island and error events, the `mariner:*` performance measures and the browser's resource timing.

The apps are the `harbor` fleet in [`fleet.config.json`](https://github.com/Xenossolitarius/mariner/blob/main/fleet.config.json) (isolated: each its own Vite server in development). The E2E project `harbor` ([`harbor.e2e.ts`](https://github.com/Xenossolitarius/mariner/blob/main/packages/mariner/e2e/harbor.e2e.ts)) tests the tour's steps against `sail dev` and against the static showcase (the releases against the showcase only).

## Run It Locally

From a clone of the repository, against `sail dev`:

```bash
pnpm install
pnpm --filter mariner-fe build   # the island runtime and the overlay, which sail dev serves from the package
pnpm dev                         # every playground app on http://localhost:3000
pnpm client:harbor               # in another terminal: the host page on http://localhost:8081
```

Open `http://localhost:8081/`. In development the overlay shows each app's cargo in place of its releases, and **Run promo v2** is off: `sail dev` runs every app from its source, so there are no releases to choose from.

The static showcase, as it is deployed:

```bash
pnpm --filter mariner-fe build
pnpm docs:build        # the docs site the showcase goes into
pnpm showcase:build    # the harbor fleet, built into docs/.vitepress/dist/showcase/
pnpm showcase:preview  # docs/.vitepress/dist served as GitHub Pages does: http://localhost:4190/mariner/showcase/
```

[`scripts/build-showcase.mjs`](https://github.com/Xenossolitarius/mariner/blob/main/scripts/build-showcase.mjs) builds the fleet with `sail build --rootBase mariner/showcase --overrides --overlay --release v1 --prerender --prerender-base /mariner/showcase`, then promo again from its `.env.v2` (`--mode v2 --release v2 --no-promote`), and copies the build and the host page into the site, the page once per route the shop links to. On each of them it puts the [prerendered files](../guide/prerendering) of that route in place of the island tags: the header's, and the one of the app whose route it is. GitHub Pages has no fallback to one page, so the docs' `404.html` sends any other path under the showcase (a placed order, reloaded) to a copy of the page without that HTML, where every app starts in the browser. Without a docs build, `node scripts/build-showcase.mjs --site <dir>` writes the showcase into another dir and `node scripts/showcase-preview.mjs --site <dir>` serves it.

Harbor rendered on the server (experimental), with Mariner in front of its page:

```bash
pnpm --filter mariner-fe build
pnpm client:harbor:ssr         # builds the fleet, then http://localhost:8083/catalog
pnpm client:harbor:ssr --dev   # the same over the apps' sources (sail dev --proxy, Vite's HMR on the page)
```

A small site on port 8084 serves Harbor's page with every island marked `ssr` and never renders an app itself. [`sail serve --proxy`](../guide/proxy) in front of it renders each page's islands on the way through: every app's HTML is in the first answer, with its stylesheet and state in the head, and each island hydrates it. The Under the hood panel says `hydrated` for those islands. `--mode in-order` or `--mode any-order` streams the pages.

## What a Static Host Cannot Show

The showcase is files on GitHub Pages: no Mariner server answers its requests. Build cargo, [prerendered HTML](../guide/prerendering), releases, `?mariner=` overrides (with `sail build --overrides`), and [`sail rollback`/`sail promote`](../guide/releases#rollback-and-promote) (they rewrite the files) work on any static host. What Mariner decides per request needs a server:

- **Cargo per request.** The catalog's cargo is built into its code. Data that must be fresh on every page load is `runtime` cargo (a `cargo-data.js` module the server answers per request) or `inline` (the data on the first line of `navigator.js`). A static host has no `cargo-data.js`, and serves inline data as `null`. → [Cargo modes](../guide/cargo#cargo-modes), [static hosting](../guide/cargo#static-hosting)
- **Canaries.** `sail promote promo v2 --canary 10` gives v2 to 10% of users; `sail serve` keeps each user on one side with a `mariner_seed` cookie, which a static host never sets. → [Canary](../guide/releases#canary)
- **Signed overrides.** Here `?mariner=promo@v2` takes any release the import map lists, which suits a demo. Where that is too open, `sail serve --overrides` with `SAIL_OVERRIDE_SECRET` takes only values signed by `sail releases sign`, and only a server can check a signature. The `Mariner-Release` header and the override endpoint's cookie need a server too. → [Signed overrides](../guide/releases#signed-overrides)
- **HTML for each visitor.** What the build wrote is the same for everyone. So the cart, the checkout and the orders you place are made in your browser, and so is promo, whose release you can switch. Rendering them for a visitor needs a server: [`sail serve --proxy`](../guide/proxy) in front of the page, or a backend calling the [render service](../guide/server-rendering). `pnpm client:harbor:ssr` runs Harbor that way (above).
- **The server.** [`sail serve`](../guide/serve-mode) answers a dist dir with its cache headers and the choices above (and, with `--preview`, the [preview pages](../guide/preview)); [`mariner-fe/server`](../api/server) is the same handler for your own server (Node, Bun, Deno) or at the edge, in front of a static host; the [Nitro module](../guide/nitro) (experimental) deploys it on any Nitro preset, with route rules. [What works where](../guide/releases#what-works-where) compares them.
