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

Harbor is a small shop for ship's supplies, made of six apps, in Vue, in React and in plain TypeScript. They share one page, one cart and one Back button. One of them breaks on purpose, and the rest of the shop goes on.

**<a :href="withBase('/showcase/')" target="_self">Open the live demo →</a>**

<p><img :src="screenshot" alt="Harbor's catalog page: a promo banner, a header with Catalog, Orders, Help and a cart badge showing 2, and six products (Compass, Spyglass, Lantern, Sextant, Ship's bell, Sea chart) with Compass and Lantern in the cart. Beside it, the Under the hood panel shows the route Helm matched and the harbor:cart beacon: owned by catalog, actions add, remove and clear, last written by catalog via add(), two items for €41, with its log." /></p>

Beside the shop, the **Under the hood** panel shows what Mariner does as you click: each navigation, each change of the cart, each app that loads, each error.

## A Guided Tour

Take the eight steps in order, in one tab of the <a :href="withBase('/showcase/')" target="_self">live demo</a>. Each says what to do, and which part of the panel to watch. On a narrow screen, the **Under the hood** button opens the panel.

### 1. Fill the Cart

Add a Compass and a Lantern. The catalog (Vue) marks each `1 in cart`. The header (plain TypeScript) counts 2 on its badge, and shows a toast for each.

Neither app imports the other. The cart is a **beacon**, a piece of shared state: `harbor:cart`. The catalog owns it, and the header and the orders read it.

**Watch Shared state**: the cart's owner (`catalog`), its actions (`add()`, `remove()`, `clear()`), the last write (`catalog via add()`), the value and the log. Each add is a write and a `harbor:cart:add` event.

→ [Lighthouse](../guide/lighthouse)

### 2. Cross to Another App

Click **Cart** in the header. The URL becomes `/mariner/showcase/orders/cart`, the orders app (React) shows the cart page, and the catalog shows nothing. No page loads, and Back and Forward move between the apps.

Use **+** and **−** on a line. The orders app may not write the catalog's cart, so it calls the cart's actions.

**Watch Navigation**: the route each app matches, the path the shop is under, and each navigation with the app that started it (`header → /orders/cart`) and how long it took. In Shared state, the last write is now `orders via remove()` (or `add()`).

→ [Helm](../guide/helm), [Lighthouse: actions](../guide/lighthouse#actions)

### 3. Check Out

Go to **Checkout** from the cart. The ports and the shipping cost are there as the page shows: its loader fetched them first.

Type a name, then click **Help** in the header. The app asks before you lose the form, and Cancel keeps you there with what you typed. Then pick a port and place the order. The first one is `H1001`. The cart is emptied with its `clear()` action, and a reload finds the order again (it is kept for the session).

→ [Helm: guards, loaders and leaving](../guide/helm#guards-loaders-and-leaving)

### 4. Count the Loads

**Watch Islands & loads**: each app is a `<mariner-island>` tag, and the table shows its state, its release, and how long its import and its mount took.

- `hydrated`: the app's HTML came with the page. Look at the page's source, or turn JavaScript off: the product is there.
- `mounted`: the browser made it.

Below are the shared packages: Vue, React, React DOM, and Mariner's Lighthouse and Helm. Each is fetched once for the page, although two apps run Vue and two run React.

→ [Islands](../guide/islands), [Prerendering](../guide/prerendering), [Shared Dependencies](../guide/shared-dependencies)

### 5. Break Something

Scroll to **Below deck**. The chaos card (React) loads only now: its tag has `loading="visible"`, and Islands & loads showed it waiting.

Ride a wave, then press **Break me**. The component throws while rendering, its tag shows the fallback again, and the page offers **Relaunch chaos**, a fresh start of the app. Meanwhile the shop goes on: add another product.

**Watch Errors**: the adapter's `mariner:error` (phase `render`), and the island's `mariner-island:error`.

→ [Navigators: errors and fallbacks](../guide/navigators#errors-and-fallbacks), [Islands: events and errors](../guide/islands#events-and-errors)

### 6. Open a Second Tab

In **Try it**, click **Open a second tab**. The new tab starts with this one's cart and orders, and the carts stay in sync both ways. Add a product in one tab and the other's badge follows. Its Shared state says `synced from another tab`.

→ [Lighthouse: persistence and sync](../guide/lighthouse#persistence-and-sync)

### 7. Switch a Release

Click **Run promo v2**. The page reloads with `?mariner=promo@v2`, and the banner is promo's second release ("Free shipping on orders over €50"), in this tab only. The other five apps stay as they are. **Back to the live promo** (`?mariner=promo@current`) undoes it.

The build has both releases (v2 was built with `--no-promote`, so v1 stayed live), and its `importmap.js` points promo at the one you chose. No server takes part.

**Watch Islands & loads**: promo's release.

→ [Releases: overrides](../guide/releases#overrides)

### 8. Open the Overlay

Click **Open the overlay**, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (<kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on a Mac). It is Mariner's overlay for developers. While you develop, `sail dev` brings it to your page. This build has it because it was made with `sail build --overlay`. It shows each app's releases (promo has v1 live and v2 kept) and the one this page runs, the islands, the errors, the shared state and its log, the routes and the navigations.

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

The page around them is [plain HTML](https://github.com/Xenossolitarius/mariner/blob/main/playground/client/harbor/index.html): six island tags, and the script that loads Mariner.

## Run It Locally

From a clone of the repository:

```bash
pnpm install

# The island runtime and the overlay,
# which sail dev serves from the package
pnpm --filter mariner-fe build

# Every playground app on http://localhost:3000
pnpm dev

# In another terminal: the host page on http://localhost:8081
pnpm client:harbor
```

Open `http://localhost:8081/`, then edit an app and see the page follow. Two things differ from the live demo. The overlay shows each app's cargo (its data from the server) in place of its releases. And **Run promo v2** is off, because `sail dev` runs every app from its source: there are no releases to choose from.

## Advanced

### What a Static Host Cannot Show

The live demo is files on GitHub Pages: what `sail build` writes, with no server behind them. On any static host you get cargo from the build, [prerendered HTML](../guide/prerendering), releases, `?mariner=` overrides (with `sail build --overrides`), and [`sail rollback` and `sail promote`](../guide/releases#rollback-and-promote), which rewrite the files.

What Mariner decides per request needs a server:

- **Fresh cargo on every page load.** The catalog's six products are its [cargo](../guide/cargo): its `cargo.ts` ran once in `sail build`, and the data is in its code. Fresh data is `runtime` cargo (a `cargo-data.js` module the server answers per request) or `inline` cargo (the data on the first line of `navigator.js`). A static host has no `cargo-data.js`, and serves inline data as `null`. → [Cargo modes](../guide/cargo#cargo-modes), [static hosting](../guide/cargo#static-hosting)
- **Canaries.** `sail promote promo v2 --canary 10` gives v2 to 10% of users. `sail serve` keeps each user on one side with a `mariner_seed` cookie, which a static host never sets. → [Canary](../guide/releases#canary)
- **Signed overrides.** Here `?mariner=promo@v2` takes any release the import map lists, which suits a demo. Where that is too open, `sail serve --overrides` with `SAIL_OVERRIDE_SECRET` takes only values signed by `sail releases sign`, and only a server can check a signature. The `Mariner-Release` header and the override endpoint's cookie need a server too. → [Signed overrides](../guide/releases#signed-overrides)
- **HTML for each visitor.** What the build wrote is the same for everyone. So the cart, the checkout and the orders you place are made in your browser, and so is promo, whose release you can switch. Rendering them for a visitor needs a server: [`sail serve --proxy`](../guide/proxy) in front of the page, or a backend calling the [render service](../guide/server-rendering). [Harbor runs that way too](#harbor-rendered-on-the-server).

The server is [`sail serve`](../guide/serve-mode). It answers a dist dir with its cache headers and the choices above, and, with `--preview`, the [preview pages](../guide/preview). You can also run it inside your own:

- [`mariner-fe/server`](../api/server/) is the same handler for your server (Node, Bun, Deno), or at the edge, in front of a static host.
- The [Nitro module](../guide/nitro) (experimental) deploys it on any Nitro preset, with route rules.

[What works where](../guide/releases#what-works-where) compares them.

### Harbor Rendered on the Server

This is experimental. Mariner stands in front of Harbor's page and adds every app's HTML to it:

```bash
pnpm --filter mariner-fe build

# Builds the fleet, then http://localhost:8083/catalog
pnpm client:harbor:ssr

# The same over the apps' sources
# (sail dev --proxy, Vite's HMR on the page)
pnpm client:harbor:ssr --dev
```

A small site on port 8084 serves Harbor's page with every island marked `ssr`, and never renders an app itself. [`sail serve --proxy`](../guide/proxy) in front of it renders each page's islands on the way through. Every app's HTML is in the first answer, with its stylesheet and state in the head, and each island hydrates it: the panel says `hydrated` for them. `--mode in-order` or `--mode any-order` streams the pages.

### Building the Static Site Yourself

The showcase as it is deployed:

```bash
pnpm --filter mariner-fe build

# The docs site the showcase goes into
pnpm docs:build

# The harbor fleet, built into docs/.vitepress/dist/showcase/
pnpm showcase:build

# docs/.vitepress/dist served as GitHub Pages does:
# http://localhost:4190/mariner/showcase/
pnpm showcase:preview
```

[`scripts/build-showcase.mjs`](https://github.com/Xenossolitarius/mariner/blob/main/scripts/build-showcase.mjs) does it in three steps:

1. It builds the fleet with `sail build --rootBase mariner/showcase --overrides --overlay --release v1 --prerender --prerender-base /mariner/showcase`.
2. It builds promo again from its `.env.v2` (`--mode v2 --release v2 --no-promote`).
3. It copies the build and the host page into the site, the page once per route the shop links to. On each of them it puts the [prerendered files](../guide/prerendering) of that route in place of the island tags: the header's, and the one of the app whose route it is.

GitHub Pages has no fallback to one page. So the docs' `404.html` sends any other path under the showcase (a placed order, reloaded) to a copy of the page without that HTML, where every app starts in the browser.

Without a docs build, `node scripts/build-showcase.mjs --site <dir>` writes the showcase into another dir, and `node scripts/showcase-preview.mjs --site <dir>` serves it.

### How Harbor Is Put Together

- **The host page** has the six island tags (header's and chaos's props in JSON script children), the `--harbor-*` custom properties every app's CSS reads, and the import map script.
- **The panel**, [`under-the-hood.js`](https://github.com/Xenossolitarius/mariner/blob/main/playground/client/harbor/under-the-hood.js), is a plain module of that page, not an app. It uses the public APIs any page has: Lighthouse's and Helm's `inspect()`, the `mariner-helm:navigate`, island and error events, the `mariner:*` performance measures and the browser's resource timing.
- **The apps** are the `harbor` fleet in [`fleet.config.json`](https://github.com/Xenossolitarius/mariner/blob/main/fleet.config.json) (isolated: each its own Vite server in development).
- **The tests**: the E2E project `harbor` ([`harbor.e2e.ts`](https://github.com/Xenossolitarius/mariner/blob/main/packages/mariner/e2e/harbor.e2e.ts)) goes through the tour's steps against `sail dev` and against the static showcase (the releases against the showcase only). It also takes the screenshot above, so the picture follows the shop as it changes.
