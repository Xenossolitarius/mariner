# Lit Guide

A Lit app becomes a Mariner app with two small files beside it: a config with its name, and a **navigator**, which says how a page starts the app. Your component is a `LitElement` class, and it needs no Vite plugin.

Lit differs from the other frameworks in three ways:

- **Only the element's own styles reach it.** It renders into its [shadow DOM](#styles).
- **Mariner defines the element.** You export the class, without `customElements.define`.
- **There are no hot updates.** An edit [loads the page again](#hmr).

<Diagram label="The app has three files: src/App.ts is your component, navigator.ts says how a page starts it, and mariner.config.ts has its name. Mariner makes one module of them, and a tag puts the app on a page.">
  <Flow>
    <div class="m-column" style="min-width: 150px">
      <Box kind="help" title="src/App.ts" note="your component" />
      <Box kind="file" title="navigator.ts" note="how a page starts it" />
      <Box kind="file" title="mariner.config.ts" note="its name" />
    </div>
    <Arrow />
    <Box kind="mariner" title="One module" note="navigator.js" />
    <Arrow label="one tag" />
    <PageSketch><Box kind="help" title="my-lit-app" note="Lit" /></PageSketch>
  </Flow>
</Diagram>

## What You Need

Lit 3, and `@lit-labs/ssr-client`, Lit's hydration support, which the adapter imports:

::: code-group

```bash [pnpm]
pnpm add lit @lit-labs/ssr-client
pnpm add -D mariner-fe vite
```

```bash [npm]
npm install lit @lit-labs/ssr-client
npm install -D mariner-fe vite
```

:::

Or let `sail create my-lit-app --framework lit` write the whole app, with the files below.

## The Smallest App

A component:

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

In TypeScript, write `declare` before the fields, as above: a plain class field would hide Lit's accessors.

The navigator, which hands it to Mariner. Import the adapter first, before your elements: it installs Lit's hydration support, which must run before Lit does.

```ts
// navigator.ts
// The adapter first: it must run before Lit does
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './src/App'

export const navigator = createLitNavigator(App)
```

::: warning Do not define the component yourself
No `customElements.define` and no `@customElement` on it. The adapter defines it, under a tag made from the app's name: `mariner-my-lit-app`.
:::

And the config, with the app's name:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'my-lit-app',
})
```

Start it with `sail dev` and open `http://localhost:3000/_preview/my-lit-app`: the app alone, with a panel to change its props. On a page of your own, an [island](./islands) tag puts it there:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="my-lit-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

## Props and Updates

What the page gives the app becomes the element's reactive properties, the ones in `static properties`. A tag has the props in its `props`, as JSON. A script passes them to `mount`:

```js
import { navigator } from 'http://localhost:3000/my-lit-app/navigator.js'

const app = navigator.mount('#my-lit-app', { title: 'Hello' })

await app.ready // the element's first update ended
app.update({ title: 'Hello again' }) // new title, same count
app.unmount() // the element is removed
```

`update` replaces the props as a whole. A property you leave out goes back to the element's own default, what its constructor set, and the element keeps its state. Changing the tag's `props` does the same.

TypeScript reads the navigator's props from the declared fields, so you write them once. [More on their types](#props-types).

## Styles

A Lit element renders into its shadow DOM, where the page's CSS does not reach. The app's own CSS files do not either: a build adds them to the document, outside the element. Style it with `static styles`, as in the app above.

<Diagram label="The page’s CSS rules and the app’s CSS files stay outside the element. Inherited values such as color and font, and custom properties such as --brand, pass into it. Inside, static styles style the element.">
  <Flow>
    <div class="m-column">
      <Box kind="ghost" title="The page's rules" note="stay outside" />
      <Box title="color, font, --brand" note="inherited, pass in" />
      <Box kind="ghost" title="CSS files" note="stay outside" />
    </div>
    <Arrow label="passes in" />
    <div class="m-group mariner">
      <p class="title">mariner-my-lit-app</p>
      <Box kind="help" title="static styles" note="style what is inside" />
    </div>
  </Flow>
</Diagram>

Inherited properties (`color`, `font`) and CSS custom properties (`var(--brand)`) do pass in. They are the usual way to theme a Lit app from the page.

## Data From the Server

Data the app needs on every page comes from its **cargo**: a function in `cargo.ts` that runs on the server. It can call an API or read a database, and its secrets stay there.

```ts
// cargo.ts, beside navigator.ts
export const cargo = async () => ({
  greeting: 'Hello from the server',
})
```

```ts
import { html, LitElement, nothing } from 'lit'
import { useCargo } from 'mariner-fe/navigator'

export class App extends LitElement {
  render() {
    // null when the function failed
    const cargo = useCargo<{ greeting: string } | null>()
    return cargo ? html`<p>${cargo.greeting}</p>` : nothing
  }
}
```

The function runs on each page load in `sail dev`, and once in `sail build` unless you pick another [cargo mode](./cargo#cargo-modes). Every instance of the app gets the same data. What differs from one place to the next is a [prop](#props-and-updates). See [Cargo](./cargo).

## Shared State and Links {#lighthouse-and-helm}

Apps on one page often need the same cart, or a link to each other's pages. [Lighthouse](./lighthouse) holds the state they share, and [Helm](./helm) is the page's router.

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

`cart` is a piece of shared state (a **beacon**) and `orders:cart` is a page of the app `orders`. Each is defined by the app that owns it, and this app imports neither.

The functions are reactive controllers: pass them the element (`this`), in a field or in the constructor, and read `.value` in `render`. The element updates when the value changes.

| Function                                   | What it does                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `useLighthouse(host, key, select?)`        | The value, or what `select` takes from it, as `.value`                             |
| `useLighthousePending(host, key)`          | Whether one of its [tasks](./lighthouse#tasks-actions-that-wait) runs, as `.value` |
| `useLighthouseEvent(host, name, listener)` | Calls `listener` for each [event](./lighthouse#events) of that name                |
| `useHelm(host, route, select?)`            | The page's route, when it is this one: its params and data, as `.value`            |
| `useHelmNavigate(host)`                    | Gives you `navigate`, to go to a page from code                                    |
| `useLeaveGuard(host, guard)`               | Asks before the visitor leaves the app's page                                      |
| `helmLink(host, to, options?)`             | The `href` and `onClick` of a link to a route of any app                           |

The first three are in `mariner-fe/lighthouse/lit`, the others in `mariner-fe/helm/lit`. To change shared state, call one of its actions: `lighthouse('cart').clear()`, with `lighthouse` from `mariner-fe/lighthouse`.

Mariner has no Helm history for a Lit router. Give Helm the app's routes with [`defineRoutes`](./helm#without-a-router-defineroutes), and read them with `useHelm`.

### Imports From Other Apps

An app can also use another app's code, such as a helper it exports from its `navigator.ts`:

```ts
import { someUtil } from 'navigator:shared'
```

This works in `sail dev` and in builds. See [Imports Between Apps](./virtual-modules).

## Islands Inside the App

`MarinerIsland` shows another app among your own elements. In Lit it is a directive, not an element. The other app loads and runs on its own, and follows the `props` you give it:

```ts
import { html } from 'lit'
import { MarinerIsland } from 'mariner-fe/navigator/lit'

const cart = html`${MarinerIsland({ name: 'cart', props: { currency: 'EUR' }, fallback: 'Loading the cart…', class: 'cart' })}`
```

The island is in your element's shadow DOM, so the other app's CSS, which its build adds to the document, does not reach it there.

It runs in the browser only: the server sends the fallback. All its props: [Islands Inside an App](./islands#islands-inside-an-app).

## Server Rendering

A server can send the app's HTML with the page, so visitors see it before its code has loaded. This is experimental: it may change in a minor release. Lit's own server rendering is experimental too.

Install `@lit-labs/ssr` in the app, and set `ssr`:

```ts
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-lit-app',
  ssr: true,
})
```

`sail create --framework lit --ssr` writes both, and `sail doctor` fails an `ssr` Lit app without the package.

`navigator.ts` stays as it is. Read the cargo inside a component, and keep `window` and `document` out of what renders. [Preparing an App](./ssr-apps) has the details, and [Server Rendering](./server-rendering) shows the servers that can render it.

## Hot Updates {#hmr}

Lit has none: in `sail dev`, an edit to a Lit app loads the page again, with the new code.

## Advanced

### Instances and Mount Targets

Each `mount` renders the element into its target, so a page can mount the app several times, each element with its own state. Lit updates asynchronously: the handle's `ready` resolves once the element's first update ended, and an island waits for it. `unmount` removes the element and leaves the target empty.

The target is a CSS selector or an element. A string is always a selector: `navigator.mount('my-lit-app')` looks for an `<my-lit-app>` element, not for `id="my-lit-app"`. When nothing matches, `mount` throws `mariner: no element matches the mount target "my-lit-app"`.

### The Element Is Defined Once per Page

A tag names one class in a page's registry (`customElements`), for good: a definition can be neither replaced nor removed. Mariner works with it. The adapter defines your class as a subclass that takes the props.

- **The tag is the app's name**, which the build gives the adapter: `mariner-my-lit-app`, in the browser and on the server.
- **Another app or release with the same name** (or one app's module evaluated again) takes the next tag, `mariner-{name}-2`, then `-3`. On the server the registry is the process's, so a second release of an app rendered in the same process renders under `-2`. The browser hydrates under the tag the server wrote.
- **Your own elements inside the app** (a badge, a card) are yours to define, once: `customElements.define` throws for a tag that is taken. Guard it, and give them tags of the app's own (`my-lit-app-badge`), as two apps' `x-badge` would clash:

```ts
if (!customElements.get('my-lit-app-badge')) customElements.define('my-lit-app-badge', Badge)
```

On the server, a module defining a tag that another app or release already defined in the process fails to load, and its islands fall back to the browser. The guard above keeps the first app's class for the tag there.

### Props Types

The navigator's props are the element's declared properties (`Navigator<{ title?: string }>` here). `state: true` ones, and private or protected ones, are left out. A component whose type does not say its properties (decorators) gets its public fields that are not methods.

Give them yourself with `createLitNavigator<{ title?: string }>(App)`. Other apps get them in `.mariner/mariner.d.ts` through [type generation](./type-generation).

### The Adapter's Options

It has one, `name`: another name in errors, measures, the [Lighthouse](./lighthouse) and [Helm](./helm) functions and the element's tag than [the app's own](./navigators#the-app-s-name), which the build gives.

### Errors

An error while the element starts (its constructor, its first render) puts back what the target held before `mount`. It dispatches a `mariner:error` event on the target with phase `mount`, and `ready` rejects. An error of a later update has phase `render`, and the app runs on.

Only the root element's updates are reported. An error in an element of your own inside it is Lit's to report (an unhandled rejection in the console). See [Errors and Fallbacks](./navigators#errors-and-fallbacks).

### More on Links

- A plain `<a href>` in the app's shadow DOM is a page navigation too, attributed to the app.
- `helmLink` takes a route's name in place of a URL, and `replace` and `state` as options. Its click starts the navigation as the element's app, unless the browser keeps it: a modifier key, another button, a `target`, a `download`, a handler that prevented it.
- In a browser without the Navigation API, a plain link in a **closed** shadow root (`shadowRootOptions` with `mode: 'closed'`) loads the page. Use `helmLink` there.

The functions update the element when the value changes (`Object.is`, and with `select`, its result). They take the app's name from the element's mount, in the adapter's element or any element inside it. `useHelm` takes a route's name, a table of routes or [query keys](./helm#query-keys).

### Sharing Lit

Leave Lit out of [`shared`](./shared-dependencies): each app bundles its own. The hydration support patches the `LitElement` it is evaluated before, the app's own copy. A shared Lit that another app loaded first would not have it. Two apps with their own Lit each define their own elements. `sail create` does not offer to share it.

`lit` and `@lit-labs/ssr-client` are optional peer dependencies of `mariner-fe`: only an app that imports `mariner-fe/navigator/lit` needs them.

### How an Edit Reloads the Page

Mariner makes the app's navigator name `import.meta.hot`, so its Vite server's client is on the page even for an app with no CSS file. The module accepts nothing, so the update reloads. The new element class is defined under the next tag (`mariner-{name}-2`) on the server.

### Rendering and Hydrating

`@lit-labs/ssr` is a Lit Labs package, whose API may change in a minor release. A server build uses `mariner-fe/navigator/lit/server` in place of the browser entry: the same `createLitNavigator`, with `render`. It renders with `@lit-labs/ssr`'s `render`, collected whole:

- the element under its tag;
- each element's shadow DOM as a declarative shadow root (`shadowrootmode`, clonable), with its styles in a `<style>`;
- elements inside another marked `defer-hydration`.

The server build takes Lit's builds for servers (`lit-html`'s and `@lit/reactive-element`'s `node/` builds).

On the server an element runs its constructor, `willUpdate` and `render`. It runs no `connectedCallback`, `firstUpdated` or `updated`, and nothing of the DOM. `@lit-labs/ssr` installs a DOM shim for this, a global `customElements` among others, in the whole process (in `sail dev`'s too).

In the browser, `hydrate` takes over the server's HTML: Lit's `hydrate` of the element's template, then each element hydrates its declarative shadow root as it is defined.

- **A value that differs** (a text, an attribute) stays as the server wrote it until the element updates, without an error.
- **A structure Lit cannot take** is rendered again in its place. You get a `mariner:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and the app runs on. This happens for another template, another element's tag, an update that throws while hydrating, the hydration support imported after Lit, and a target holding no server HTML of Lit's.

Browsers parse declarative shadow roots since Chrome 111, Safari 16.4 and Firefox 123.

### Content Security Policy

lit-html makes its templates through a Trusted Types policy of its own, `lit-html`: on a page requiring Trusted Types, name it in the `trusted-types` directive next to `mariner`. In the browser `static styles` are constructed stylesheets (`adoptedStyleSheets`), which a `style-src` with a nonce allows.

A server-rendered element is different. Its styles are a `<style>` in its declarative shadow root, which `@lit-labs/ssr` writes without a nonce, and hydrating keeps the server's shadow root without adopting the styles again. A `style-src` with only a nonce blocks those `<style>` elements, so the element stays unstyled. You have two ways out:

- Allow them by their hashes (`'sha256-…'` in `style-src`). `static styles` do not change between renders, and the browser's console names the hash of each one it blocks.
- Leave such apps client-only on that page.

See [Content Security Policy](./csp).
