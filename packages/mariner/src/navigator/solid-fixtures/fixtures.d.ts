// The tests' components compiled for the server inside a client environment (`X.jsx?server`: vitest.config.ts)
declare module '*.jsx?server' {
  import type { Component } from 'solid-js'

  const component: Component<Record<string, unknown>>
  export default component
}
