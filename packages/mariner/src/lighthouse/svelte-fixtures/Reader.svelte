<!--
  A test component of the Lighthouse bindings: the beacon `key` (`select`ed), each value it shows noted in `seen`, its
  `inc` action on click; with `event`, the event's payloads and meta noted in `heard`
-->
<script>
  import { lighthouse } from 'mariner-fe/lighthouse'
  import { useLighthouse, useLighthouseEvent } from '../svelte'

  const { key, select, seen = [], event, heard = [] } = $props()
  const value = useLighthouse(key, select)
  if (event) useLighthouseEvent(event, (payload, meta) => heard.push([payload, meta.app]))

  const shown = () => {
    seen.push(value.current)
    return String(value.current)
  }
</script>

<button onclick={() => lighthouse(key).inc()}>{shown()}</button>
