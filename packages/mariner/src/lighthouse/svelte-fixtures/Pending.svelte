<!--
  A test component of the Lighthouse bindings: whether a task of the beacon `key` runs, each value it shows noted in
  `seen`
-->
<script>
  import { useLighthousePending } from '../svelte'

  const { key, seen = [] } = $props()
  const busy = useLighthousePending(key)

  const shown = () => {
    seen.push(busy.current)
    return busy.current ? 'busy' : 'idle'
  }
</script>

<p>{shown()}</p>
