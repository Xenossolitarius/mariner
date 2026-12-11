// Mariner's root of a Svelte app (internal: `createSvelteNavigator` mounts it)
import type { Component } from 'svelte'

declare const MarinerRoot: Component<
  {
    app: Component<Record<string, unknown>>
    initial: Record<string, unknown>
    onerror?: (error: unknown, reset: () => void) => void
  },
  { update(props: Record<string, unknown>): void }
>
export default MarinerRoot
