<!-- A test app holding an island of `inner`, its `n` the island's props, and a counter of its own (a re-render) -->
<script>
  import MarinerIsland from '../svelte/MarinerIsland.svelte'

  const { n = 1 } = $props()
  let clicks = $state(0)
</script>

<section>
  <button onclick={() => clicks++}>clicks {clicks}</button>
  <MarinerIsland name="inner" props={{ n }} fallback="Loading <inner>" id="inner-1" loading="eager" class="cart" />
</section>
