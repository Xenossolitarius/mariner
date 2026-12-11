<!-- A test app: its props, its own state, `$props.id()`, the mount from the context -->
<script>
  import { getContext } from 'svelte'

  const { title = 'none', fail } = $props()
  const id = $props.id()
  const mount = getContext(Symbol.for('mariner.app'))
  const extra = getContext('extra')
  let count = $state(0)

  if (fail === 'init') throw new Error('broken at init')
  $effect(() => {
    if (fail === 'effect') throw new Error('broken in an effect')
  })
  const explode = () => {
    throw new Error('broken in a render')
  }
</script>

<section id={id} data-app={mount?.app ?? ''} data-extra={extra ?? ''}>
  <h1>{title}</h1>
  <button onclick={() => count++}>{count}</button>
  {#if fail === 'render'}<p>{explode()}</p>{/if}
</section>
