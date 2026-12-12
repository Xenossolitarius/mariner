# Lit Guide

Mariner supports Lit microfrontends through the `createLitNavigator` adapter. It needs Lit 3 (`lit`) and `@lit-labs/ssr-client`, Lit's hydration support, which the adapter imports. No Vite plugin: a Lit component is plain TypeScript or JavaScript.

## Creating a Lit Navigator

Import `createLitNavigator` from `mariner-fe/navigator/lit` and give it your component, a `LitElement` class. Import the adapter before your elements: it installs Lit's hydration support, which must run before Lit does.

```ts
// navigator.ts
// Lit's adapter before the app's elements: it installs Lit's hydration support, which must come before Lit
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

Do not define the component yourself (no `customElements.define`, no `@customElement`): the adapter defines it, as a subclass that takes the props, under a tag of Mariner's, `mariner-{app}` (`mariner-my-lit-app`). Each `mount` renders that element into its target, so a page can mount the app several times, each element with its own state. Lit updates asynchronously: the handle's `ready` resolves once the element's first update ended, and an island waits for it.

`mariner-fe/navigator/lit` imports `lit` and `@lit-labs/ssr-client`, which your app has installed: both are optional peer dependencies of `mariner-fe`, needed only by Lit apps. `sail create --framework lit` writes such an app.

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-lit-app',
})
```

## The Element Is Defined Once per Page

A tag names one class in a page's registry (`customElements`), for good: a definition can be neither replaced nor removed. Mariner works with it:

- **The tag is the app's name**, which the build gives the adapter: `mariner-my-lit-app`, in the browser and on the server.
- **Another app or release with the same name** (or one app's module evaluated again) takes the next tag, `mariner-{name}-2`, then `-3`. On the server the registry is the process's, so a second release of an app rendered in the same process renders under `-2`; the browser hydrates under the tag the server wrote.
- **Your own elements inside the app** (a badge, a card) are yours to define, once: `customElements.define` throws for a tag that is taken. Guard it, and give them tags of the app's own (`my-lit-app-badge`), as two apps' `x-badge` would clash:

```ts
if (!customElements.get('my-lit-app-badge')) customElements.define('my-lit-app-badge', Badge)
```

On the server, a module defining a tag another app or release already defined in the process fails to load, and its islands fall back to the browser: the guard above keeps the first app's class for the tag there.

## Mounting

Mount with a CSS selector (or an element), as for any navigator. `mount` returns the instance's handle:

```ts
const card = navigator.mount('#card', { title: 'Hello' })

await card.ready // the element's first update ended
card.update({ title: 'Hello again' }) // the element gets the new props
card.unmount() // the element removed, the target emptied
```

A string is always a selector: `navigator.mount('card')` looks for a `<card>` element. When nothing matches, `mount` throws `mariner: no element matches the mount target "card"`.

## Props

The props are the element's reactive properties, the ones its `static properties` declare. `update` gives them as a whole: a property left out goes back to the element's own default (what its constructor set), and the element keeps its state. In TypeScript, declare the fields (`declare title: string`): a class field would hide Lit's accessors.

```ts
// src/App.ts
import { css, html, LitElement } from 'lit'

export class App extends LitElement {
  static properties = { title: {}, count: { state: true } }
  static styles = css`
    button {
      font: inherit;
    }
  `
  declare title: string
  declare private count: number

  constructor() {
    super()
    this.title = 'my-lit-app'
    this.count = 0
  }

  render() {
    return html`<section>
      <h1>${this.title}</h1>
      <button type="button" @click=${() => (this.count += 1)}>count is ${this.count}</button>
    </section>`
  }
}
```

The navigator's props are the element's declared properties, `state: true` ones and private or protected ones left out (`Navigator<{ title?: string }>` here). A component whose type does not say its properties (decorators) gets its public fields that are not methods. Give them explicitly with `createLitNavigator<{ title?: string }>(App)`. Other apps get them in `.mariner/mariner.d.ts` through [type generation](./type-generation).

The adapter's option is `name`, for another name in errors, measures, [Lighthouse](./lighthouse)'s and [Helm](./helm)'s bindings and the element's tag than [the app's own](./navigators#the-app-s-name), which the build gives.

## Styles: the Shadow DOM

A Lit element renders into its shadow root. The page's CSS does not reach inside, and neither do the app's CSS files: a build injects an app's CSS into the document. Style the elements with `static styles`. What does pass: inherited properties (`color`, `font`) and CSS custom properties (`var(--brand)`), the usual way to theme a Lit app from the page. On the server each element's styles are a `<style>` in its declarative shadow root.

## Errors

An error of the element's update while it starts (its constructor, its first render) puts back what the target held before `mount` and dispatches a `mariner:error` event on the target (phase `mount`, `ready` rejecting); an error of a later update is phase `render`, and the app runs on. Only the root element's updates are reported: an error in an element of your own inside it is Lit's to report (an unhandled rejection in the console). See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

## HMR

Lit has no hot updates: in `sail dev` an edit to a Lit app loads the page again. Mariner makes the app's navigator name `import.meta.hot`, so its Vite server's client is on the page even for an app with no CSS file; the module accepts nothing, so the update reloads. The new element class is defined under the next tag (`mariner-{name}-2`) on the server.

## Sharing Lit

Leave Lit out of `shared`: each app bundles its own. The hydration support patches the `LitElement` it is evaluated before, the app's own copy; a shared Lit that another app loaded first would not have it. Two apps with their own Lit each define their own elements. `sail create` does not offer to share it.

## Lighthouse and Helm

`mariner-fe/lighthouse/lit` and `mariner-fe/helm/lit` are the bindings, as reactive controllers of the element: `useLighthouse(host, key, select?)`, `useLighthousePending(host, key)` and `useLighthouseEvent(host, name, listener)`; `useHelm(host, key | routes | query, select?)`, `useHelmNavigate(host)`, `useLeaveGuard(host, guard)` and `helmLink(host, to, options?)`. Make them as the element is made (a field or the constructor), and read `.value` in `render`: the element updates when the value changes (`Object.is`; with `select`, its result). They take the app's name from the element's mount, in the adapter's element or any element inside it.

```ts
import { html, LitElement } from 'lit'
import { useLighthouse } from 'mariner-fe/lighthouse/lit'
import { helmLink } from 'mariner-fe/helm/lit'

export class Badge extends LitElement {
  #count = useLighthouse(this, 'cart', (items) => items.length)

  render() {
    const link = helmLink(this, 'orders:cart')
    return html`<a href=${link.href} @click=${link.onClick}>${this.#count.value} in the cart</a>`
  }
}
```

A plain `<a href>` in the app's shadow DOM is a page navigation too, attributed to the app. `helmLink` takes a route's name in place of a URL, with `replace` and `state`; its click starts the navigation as the element's app, unless the browser keeps it (a modifier key, another button, a `target`, a `download`, a handler that prevented it). In a browser without the Navigation API, a plain link in a **closed** shadow root (`shadowRootOptions` with `mode: 'closed'`) loads the page: use `helmLink` there.

Mariner has no Helm history for a Lit router: give Helm the app's routes with `defineRoutes` and read them with these bindings (see [Helm](./helm)).

## Islands Inside the App

`MarinerIsland` (from the adapter's entry) is a directive rendering a `<mariner-island>` of another app among your own elements, client-only, as in [Islands Inside an App](./islands#islands-inside-an-app): the app owns the element and its attributes, the island runtime its children. It takes `class` for the element:

```ts
import { html } from 'lit'
import { MarinerIsland } from 'mariner-fe/navigator/lit'

const cart = html`${MarinerIsland({ name: 'cart', props: { currency: 'EUR' }, fallback: 'Loading the cart…', class: 'cart' })}`
```

The island is in your element's shadow root: the inner app's CSS, which its build injects into the document, does not reach it there.

## Server Rendering

Server rendering is experimental in Mariner, and Lit's own is too: `@lit-labs/ssr` is a Lit Labs package, whose API may change in a minor release. With `ssr: true`, install `@lit-labs/ssr` in the app (`sail create --framework lit --ssr` adds it; `sail doctor` fails an `ssr` Lit app without it). A server build uses `mariner-fe/navigator/lit/server`, the same `createLitNavigator` with `render`, in place of the browser entry: `navigator.ts` stays as it is. It renders with `@lit-labs/ssr`'s `render`, collected whole: the element under its tag, each element's shadow DOM as a declarative shadow root (`shadowrootmode`, clonable), elements inside another marked `defer-hydration`. The server build takes Lit's builds for servers (`lit-html`'s and `@lit/reactive-element`'s `node/` builds).

On the server an element runs its constructor, `willUpdate` and `render`: no `connectedCallback`, `firstUpdated` or `updated`, and nothing of the DOM. `@lit-labs/ssr` installs a DOM shim for this, a global `customElements` among others, in the whole process (in `sail dev`'s too).

In the browser, `hydrate` adopts the server's HTML: Lit's `hydrate` of the element's template, then each element hydrates its declarative shadow root as it is defined (the hydration support). A value that differs (a text, an attribute) Lit keeps as the server wrote it until the element updates, without an error. A structure Lit cannot take (another template, another element's tag, an update that throws while hydrating, the hydration support imported after Lit), or a target holding no server HTML of Lit's, is rendered again in its place: a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. The browser parses declarative shadow roots (Chrome 111, Safari 16.4, Firefox 123). See [Server Rendering](./server-rendering).

## Content Security Policy

lit-html makes its templates through a Trusted Types policy of its own, `lit-html`: on a page requiring Trusted Types, name it in the `trusted-types` directive next to `mariner`. In the browser `static styles` are constructed stylesheets (`adoptedStyleSheets`), which a `style-src` with a nonce allows.

A server-rendered element is different: its styles are a `<style>` in its declarative shadow root, which `@lit-labs/ssr` writes without a nonce, and hydrating keeps the server's shadow root without adopting the styles again. A `style-src` with only a nonce blocks those `<style>` elements, so the element stays unstyled. Allow them by their hashes (`'sha256-…'` in `style-src`: `static styles` do not change between renders, and the browser's console names the hash of each one it blocks), or leave such apps client-only on that page.

## Cross-App Imports

Use the `navigator:` prefix to import exports from other microfrontends, as in any app:

```ts
import { someUtil } from 'navigator:shared'
```

## Full Example

```ts
// src/App.ts
import { html, LitElement } from 'lit'

export class App extends LitElement {
  static properties = { name: {} }
  declare name: string

  constructor() {
    super()
    this.name = 'Lit'
  }

  render() {
    return html`<div>Hello from ${this.name}</div>`
  }
}
```

```ts
// navigator.ts
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

```html
<div id="my-lit-app"></div>
<script type="module">
  import { navigator } from 'http://localhost:3000/my-lit-app/navigator.js'
  navigator.mount('#my-lit-app', { name: 'Mariner' })
</script>
```
