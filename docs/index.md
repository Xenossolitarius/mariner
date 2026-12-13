---
layout: home
title: Microfrontends for the page you have

hero:
  name: Mariner
  text: "Many apps,\none page"
  tagline: Let each team build its part in its own framework and release it on its own. Mariner puts the parts together on the page you already have.
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started/
    # The Harbor showcase, copied into the build after VitePress: a target, so the router leaves it to the browser
    - theme: alt
      text: Live Demo
      link: /showcase/
      target: _self
    - theme: alt
      text: Ways to Use It
      link: /getting-started/ways-to-use
---

## An app is a component and one small file

The file is called a navigator, and it is how a page starts the app. `sail build` turns it into a JavaScript module, and one tag puts it on a page.

<div class="m-steps">
<div>

### In the app

::: code-group

```ts [Vue]
// catalog/navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'

export const navigator = createVueNavigator(App)
```

```ts [React]
// catalog/navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './src/App'

export const navigator = createReactNavigator(App)
```

```ts [Preact]
// catalog/navigator.ts
import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './src/App'

export const navigator = createPreactNavigator(App)
```

```ts [Svelte]
// catalog/navigator.ts
import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './src/App.svelte'

export const navigator = createSvelteNavigator(App)
```

```ts [Solid]
// catalog/navigator.ts
import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import { App } from './src/App'

export const navigator = createSolidNavigator(App)
```

```ts [Lit]
// catalog/navigator.ts
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

:::

</div>
<div>

### On any page

```html
<script type="module" src="/mariner-island.js"></script>

<mariner-island name="catalog" props='{"category":"maps"}'>
  <p>Loading…</p>
</mariner-island>
```

The tag loads the app, gives it its props and shows what is inside until the app runs. If the app fails, the rest of the page goes on.

</div>
</div>

## Six ways to put it on your page

The app stays the same in all six. They differ in who makes its first HTML, and you can change your mind later.

<Ways />

## What apps on one page need

Apps that share a page have to share more than the screen, and each team wants to release without waiting for the others.

<div class="m-parts">
<div>

### On the page

<dl>
<dt><a href="./guide/lighthouse">Shared state</a></dt>
<dd>Lighthouse is one small store for every app on the page. One app owns the cart, any app can read it.</dd>
<dt><a href="./guide/helm">Navigation</a></dt>
<dd>Helm gives vue-router, React Router and TanStack Router one history, so Back works across apps.</dd>
<dt><a href="./guide/virtual-modules">Imports between apps</a></dt>
<dd>One app uses another’s code by its name, with types.</dd>
<dt><a href="./guide/server-rendering">Server rendering</a> (experimental)</dt>
<dd>The apps’ HTML is on the page before their code, from Node, the build or your backend.</dd>
</dl>

</div>
<div>

### While you develop

<dl>
<dt><a href="./guide/dev-server">One command</a></dt>
<dd><code>sail dev</code> runs any number of apps, each with its own Vite and its own dependencies, with hot updates.</dd>
<dt><a href="./guide/preview">Preview pages</a></dt>
<dd>Every app has a page to work on it alone, with its props, its timing and its errors.</dd>
<dt><a href="./guide/cargo">Data from the server</a></dt>
<dd>A <code>cargo.ts</code> beside the app fetches what it needs to start.</dd>
<dt><a href="./guide/fleets">Fleets</a></dt>
<dd>Name a group of apps and run, build or share code within it.</dd>
</dl>

</div>
<div>

### When you ship

<dl>
<dt><a href="./guide/releases">Releases</a></dt>
<dd>Release one app without building the others, roll it back with one command, or try it on 5% of the visitors.</dd>
<dt><a href="./guide/check">Checks before a deploy</a></dt>
<dd><code>sail check</code> finds an import, a route or a piece of shared state that another app no longer has.</dd>
<dt><a href="./guide/building">Any host</a></dt>
<dd>The build is plain files with hashed names. A static host is enough to start.</dd>
<dt><a href="./guide/csp">Strict security policies</a></dt>
<dd>Works under a nonce-based CSP and Trusted Types.</dd>
</dl>

</div>
</div>

## See it run

Harbor is a small shop made of six apps in three frameworks. A panel beside it shows what Mariner does as you click.

<LiveDemo title="Harbor, the demo shop">

Add a compass to the cart and open an order: the cart, the page’s address and the Back button work across the apps.

</LiveDemo>
