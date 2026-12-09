/**
 * The element a navigator mounts into: `target` itself, or the first element the CSS selector matches
 * (`'#app1'`, `'.sidebar [data-app]'`). Throws, naming the selector, when nothing matches
 */
export const resolveTarget = (target: string | Element): Element => {
  if (typeof target !== 'string') return target
  const element = document.querySelector(target)
  if (!element) throw new Error(`mariner: no element matches the mount target "${target}"`)
  return element
}

// One instance's ids (server rendering's twin of `resolveTarget`): two instances of an app on a page must not give
// the same ids (`useId`: a label's `for`, `aria-*`), and the server must give the ones hydrating finds. Each
// instance adds its id to the framework's prefix: in the browser the target's `id` (an island's), on the server the
// render context's `id` (the island's, given by the renderer). Without an id the prefix is the app's own

/** The id an instance's ids include: the element's `id`, none when it has none */
export const instanceId = (element: Element) => element.id || undefined

/** React's `identifierPrefix` for one instance: the root options' own, then the instance's id and a dash */
export const reactIdPrefix = (own: string | undefined, id: string | undefined) => (id ? `${own ?? ''}${id}-` : own)

/** Vue's `app.config.idPrefix` for one instance: the app's own (Vue's default, `v`), a dash, then the instance's id */
export const vueIdPrefix = (own: string | undefined, id: string | undefined) => (id ? `${own || 'v'}-${id}` : own)
