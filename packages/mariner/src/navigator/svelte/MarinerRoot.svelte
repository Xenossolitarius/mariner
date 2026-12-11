<!--
  Mariner's root of a Svelte app (`createSvelteNavigator`, `mariner-fe/navigator/svelte`): the app's component with
  the mount's props, inside an error boundary (`onerror`: the browser's; on the server there is none, so the first
  error fails the render). `update` replaces the props as a whole: the component keeps its state. Compiled by the
  app's own Svelte (vite-plugin-svelte), for the browser and for the server alike
-->
<script>
  const root = $props()
  // The props it starts with: `update` gives the next ones
  // svelte-ignore state_referenced_locally
  let props = $state.raw(root.initial)

  /** New props for the app, as a whole (a key left out is gone) */
  export function update(next) {
    props = next
  }
</script>

<svelte:boundary onerror={root.onerror}>
  <root.app {...props} />
</svelte:boundary>
