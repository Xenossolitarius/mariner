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
