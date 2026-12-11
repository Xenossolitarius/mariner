<!--
  `<MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />`: a `<mariner-island>` the app
  renders, which the island runtime on the page mounts (client-only: the server renders its fallback). The app owns
  the element and its attributes, the runtime its children: Svelte writes the element once (the server's HTML, or a
  mount's) and never looks inside it, so hydrating keeps the inner app the runtime may have mounted already. New
  props, and other attributes, go to the element as they change; removing the component removes it
-->
<script>
  import { createRawSnippet } from 'svelte'
  import { escapeHtml, islandHtml } from 'mariner-fe/navigator'

  const options = $props()

  /** The element's attributes as strings (`islandHtml`'s, and `class`) */
  const attributes = () => {
    const found = {}
    for (const name of ['id', 'name', 'src', 'loading']) {
      if (options[name] !== undefined) found[name] = options[name]
    }
    if (options.timeout !== undefined) found.timeout = String(options.timeout)
    if (options.props !== undefined) found.props = JSON.stringify(options.props)
    if (options.class !== undefined) found.class = options.class
    return found
  }

  const island = createRawSnippet(() => ({
    // The element as the server writes it and a mount makes it: its attributes, the fallback as text
    render: () => {
      const html = islandHtml(options)
      return options.class === undefined
        ? html
        : html.replace('<mariner-island', `<mariner-island class="${escapeHtml(options.class)}"`)
    },
    setup(element) {
      // Its attributes as they change (`props`: the island parses the JSON and updates its app)
      $effect(() => {
        const next = attributes()
        for (const name of ['id', 'name', 'src', 'loading', 'timeout', 'props', 'class']) {
          const value = next[name]
          if (value === undefined) element.removeAttribute(name)
          else if (element.getAttribute(name) !== value) element.setAttribute(name, value)
        }
      })
    },
  }))
</script>

{@render island()}
