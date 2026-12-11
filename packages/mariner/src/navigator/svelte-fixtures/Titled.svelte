<!-- A test app writing the document's title (`<svelte:head>`) and a paragraph -->
<script>
  const { title = 'Harbor' } = $props()
</script>

<svelte:head><title>{title}</title></svelte:head>
<p>{title}</p>
