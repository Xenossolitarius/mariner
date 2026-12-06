# React App Example

A React 19 microfrontend with `createReactNavigator`.

## Config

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

`react`, `react/jsx-runtime` and `react-dom/client` are loaded from `/_shared/`, so every React app on the page uses one React. See [Shared Dependencies](../guide/shared-dependencies).

## Navigator

```ts
// navigator.ts
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { NavigatorApp } from './src/main-navigator'

// The props are NavigatorApp's (AppProps): one React root per mount
export const navigator = createReactNavigator(NavigatorApp)
```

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

## React Component

```tsx
// src/App.tsx
import { useState } from 'react'

/** What a host page (or an island's props) gives app3: a title in place of "Vite + React" */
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

## Mounting in HTML

React apps need the refresh runtime preamble for HMR in development:

```html
<script type="module">
  import RefreshRuntime from 'http://localhost:3000/app3/@react-refresh'
  RefreshRuntime.injectIntoGlobalHook(window)
  window.$RefreshReg$ = () => {}
  window.$RefreshSig$ = () => (type) => type
  window.__vite_plugin_react_preamble_installed__ = true
</script>
<div id="app3"></div>
<script type="module">
  const { navigator } = await import('http://localhost:3000/app3/navigator.js')
  const app3 = navigator.mount('#app3', { title: 'Hello' })

  // Renders again with new props, state kept: app3.update({ title: 'React, updated' })
</script>
```

Or, after the same preamble, as an [island](../guide/islands) that loads when the page is idle:

```html
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="app3" props='{"title":"React island"}' loading="idle">Loading app3…</mariner-island>
```

::: tip
`mount()` takes a CSS selector (`'#app3'`) or an element, for React apps as for every other navigator.
:::
