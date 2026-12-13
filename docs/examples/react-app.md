# React App Example

`app3` is a small React 19 app: a title from the page, and a counter. These are all its files.

The [React guide](../guide/react) explains each part. The app is in the repository, a little longer than here: [`playground/app3`](https://github.com/Xenossolitarius/mariner/tree/main/playground/app3).

## Config

The app's name, its Vite plugin, and the packages it shares:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'app3',
  plugins: [react()],
  shared: ['react', 'react-dom'],
})
```

`shared` is optional. With it, `react`, `react/jsx-runtime` and `react-dom/client` load from `/_shared/`, so every React app that shares them uses one React. Without it, the app brings its own. See [Shared Dependencies](../guide/shared-dependencies).

## Component

```tsx
// src/App.tsx
import { useState } from 'react'

/** What the page gives app3: a title in place of "Vite + React" */
export type AppProps = { title?: string }

function App({ title }: AppProps) {
  const [count, setCount] = useState(0)

  return (
    <div>
      <h1>{title ?? 'Vite + React'}</h1>
      <button onClick={() => setCount((c) => c + 1)}>count is {count}</button>
    </div>
  )
}

export default App
```

## Navigator

The app runs in `<StrictMode>`, so a small component wraps it:

```tsx
// src/main-navigator.tsx
import { StrictMode } from 'react'
import App, { type AppProps } from './App.tsx'
import './index.css'

export const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)
```

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

// The props are NavigatorApp's (AppProps): one React root per mount
export const navigator = createReactNavigator(NavigatorApp)
```

## On a Page

As an [island](../guide/islands), here one that loads when the page is idle:

```html
<!-- In development only, and first: React's hot updates need it -->
<script src="http://localhost:3000/importmap.js"></script>
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="app3" props='{"title":"React island"}' loading="idle">Loading app3…</mariner-island>
```

Or from a script of your own, after the same `importmap.js`:

```html
<script src="http://localhost:3000/importmap.js"></script>

<div id="app3"></div>
<script type="module">
  const { navigator } = await import('http://localhost:3000/app3/navigator.js')
  const app3 = navigator.mount('#app3', { title: 'Hello' })

  // Renders again with new props, state kept: app3.update({ title: 'React, updated' })
</script>
```

`mount` takes a CSS selector (`'#app3'`) or an element, as every navigator does.

::: tip
A build does not need `importmap.js`. Why development does: [Hot Updates](../guide/react#hmr).
:::
