<!--
  `HelmLink` for Svelte (`mariner-fe/helm/svelte`): a plain `<a href>` to a route, `<HelmLink routes={routes}
  to="product" params={{ id }}>`, or another app's, `<HelmLink to="app3:product" params={{ id }}>`. Helm handles the
  click (a link to an app that is not on the page is a page load); with `replace` or `state` the link starts the
  navigation itself, as the component's app (the mount `createSvelteNavigator` puts in the context)
-->
<script>
  import { getContext, hasContext } from 'svelte'
  import { forApp } from 'mariner-fe/helm'

  const { to, routes, params, replace, state, onclick, children, ...anchor } = $props()
  const mount = hasContext(Symbol.for('mariner.app')) ? getContext(Symbol.for('mariner.app')) : undefined
  const helm = forApp(mount?.app ?? null)

  /** An `'app:name'` route name, not a URL */
  const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

  // A route of the table, another app's route, or `to` itself (a URL)
  const href = $derived(
    routes?.names.includes(to) ? routes.href(to, params) : NAME.test(to) ? helm.href(to, params) : to,
  )

  const click = (event) => {
    onclick?.(event)
    if (replace === undefined && state === undefined) return
    // A click the browser handles itself (another tab, a download, a handler that took it)
    if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    helm.navigate(href, { replace, state })
  }
</script>

<a {...anchor} {href} onclick={click}>{@render children?.()}</a>
