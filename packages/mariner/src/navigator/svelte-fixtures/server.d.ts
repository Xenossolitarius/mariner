// The tests' components compiled for the server inside a client environment (`X.svelte?server`: vitest.config.ts)
declare module '*.svelte?server' {
  import type { Component } from 'svelte'

  const component: Component<Record<string, unknown>>
  export default component
}
