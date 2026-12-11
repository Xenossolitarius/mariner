<!--
  A test component of the Helm bindings: `useHelm(source, select)` shown by `format`, each value it shows noted in
  `seen`; `guard`: a leave guard; `navigator`: given the app's `navigate`; `links`: a `HelmLink` each
-->
<script>
  import { HelmLink, useHelm, useHelmNavigate, useLeaveGuard } from '../svelte'

  const { source, select, format = (value) => JSON.stringify(value) ?? '', seen = [], guard, navigator, links = [] } =
    $props()
  const match = source && useHelm(source, select)
  if (guard) useLeaveGuard(guard)
  navigator?.(useHelmNavigate())

  const shown = () => {
    const value = match?.current
    seen.push(value)
    return format(value)
  }
</script>

{#if source}<p>{shown()}</p>{/if}{#each links as { text, ...link }}<HelmLink {...link}>{text}</HelmLink>{/each}
