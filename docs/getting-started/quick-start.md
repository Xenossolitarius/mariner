# Quick Start

Five steps from nothing to an app on a page. You need [Node.js](https://nodejs.org/) 22.19 or newer.

## 1. Create an App

Pick a framework. `sail create` writes the app from a template:

::: code-group

```bash [Vue]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework vue
```

```bash [React]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework react
```

```bash [Preact]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework preact
```

```bash [Svelte]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework svelte
```

```bash [Solid]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework solid
```

```bash [Lit]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework lit
```

```bash [Plain JavaScript]
mkdir my-workspace && cd my-workspace
npx --package mariner-fe sail create my-app --framework vanilla
```

:::

Leave the flags out and it asks you instead.

## 2. Start It

```bash
cd my-app && npm install
npx sail dev
```

Open the app's preview page, **`http://localhost:3000/_preview/my-app`**. You see the app alone, with a panel to change its props. Edit the component and the page follows.

## 3. Look at the Two Small Files

Beside the component there are two files that make it a Mariner app. The config has its name and its Vite plugins, and the navigator says how a page starts it:

::: code-group

```ts [Vue]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [vue()],
})

// navigator.ts
export const navigator = createVueNavigator(App)
```

```ts [React]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [react()],
})

// navigator.ts
export const navigator = createReactNavigator(App)
```

```ts [Preact]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [preact()],
})

// navigator.ts
export const navigator = createPreactNavigator(App)
```

```ts [Svelte]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [svelte()],
})

// navigator.ts
export const navigator = createSvelteNavigator(App)
```

```ts [Solid]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
  plugins: [solid()],
})

// navigator.ts
export const navigator = createSolidNavigator(App)
```

```ts [Lit]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
})

// navigator.ts
export const navigator = createLitNavigator(App)
```

```ts [Plain JavaScript]
// mariner.config.ts
export default defineMarinerConfig({
  mariner: 'my-app',
})

// navigator.ts
export const navigator = defineNavigator({
  mount(target, props) {
    // …put the app into the target
    return { update(next) {}, unmount() {} }
  },
})
```

:::

(The imports are left out here; the files have them.)

## 4. Put It on a Page

Make an HTML file anywhere, with one script and a tag where the app goes:

```html
<!-- index.html -->
<!DOCTYPE html>
<html>
  <head>
    <script src="http://localhost:3000/importmap.js"></script>
    <script type="module" src="http://localhost:3000/mariner-island.js"></script>
  </head>
  <body>
    <h1>My page</h1>

    <mariner-island name="my-app" props='{"title":"Hello"}'>Loading…</mariner-island>
  </body>
</html>
```

Open it with any static server, such as `npx serve`. The first script is for development only: React apps need it for hot updates, and it makes Mariner's [overlay](../guide/dev-server#the-dev-overlay) available.

You can also [start the app from your own script](./ways-to-use#_2-mounted-from-javascript):

```js
import { navigator } from 'http://localhost:3000/my-app/navigator.js'

const app = navigator.mount('#app', { title: 'Hello' })
```

## 5. Build It

```bash
npx sail build --all
```

`dist/` now has plain files: `my-app/navigator.js`, the app, and `mariner-island.js`, the script behind the tag. Put `dist/` on any static host and point the page at it:

```html
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<mariner-island name="my-app" props='{"title":"Hello"}'>Loading…</mariner-island>
```

That is all a page needs. The `importmap.js` script of step 4 is not needed here.

## Where to Go Next

- **Put it on your real page**, with a server or without: [Ways to Use Mariner](./ways-to-use).
- **Add a second app**: run `sail create` again in the workspace, then read how apps [share state](../guide/lighthouse), [navigate](../guide/helm) and [use each other's code](../guide/virtual-modules).
- **Give it data** from a server: [Cargo](../guide/cargo).
- **Something does not work?** Run `npx sail doctor`. It checks the workspace and says how to fix what it finds.
