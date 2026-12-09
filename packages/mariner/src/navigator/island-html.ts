// `islandHtml`: an island inside a plain navigator's HTML (its `render`, or `mount` through `innerHTML`), escaped as
// the Islands guide says for a server template's attributes. Import-free, no DOM: a server module runs it
import { escapeHtml } from './escape'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from './island-tag'

/**
 * `<mariner-island …>fallback</mariner-island>` for `options`: each attribute value (the props as JSON) and the
 * fallback text through `escapeHtml`. Write it once: the island's content is its app's, so a later `update` changes
 * its `props` (the attribute, or the element's `props` property) instead of writing the HTML again
 */
export const islandHtml = <Name extends string = string>(options: IslandTagOptions<Name>): string => {
  let attributes = ''
  for (const [name, value] of Object.entries(islandAttributes(options as IslandTagOptions))) {
    attributes += ` ${name}="${escapeHtml(value)}"`
  }
  return `<${ISLAND_ELEMENT}${attributes}>${escapeHtml(options.fallback)}</${ISLAND_ELEMENT}>`
}
