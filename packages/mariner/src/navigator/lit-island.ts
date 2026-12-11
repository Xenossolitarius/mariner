// `MarinerIsland` for Lit: an island inside a Lit app, the same directive on the server and in the browser (the server
// entry re-exports it). The app owns the element and its attributes, the island runtime its children: the fallback is
// static text of the template (escaped, read once per place in the template), which lit-html never writes again,
// so the runtime's children stay; the attributes are lit-html's, `props` the JSON of the props (the island parses it
// and updates its app), each set again as it changes
import { nothing } from 'lit'
import { Directive, directive, type DirectiveResult } from 'lit/directive.js'
import { html, unsafeStatic } from 'lit/static-html.js'
import { escapeHtml } from './escape'
import { islandAttributes, type IslandTagOptions } from './island-tag'

/** `MarinerIsland`'s options: the island's, and a `class` for the element */
export type MarinerIslandProps<Name extends string = string> = IslandTagOptions<Name> & { class?: string }

class IslandDirective extends Directive {
  /** The fallback as the template's static text: the first render's */
  #fallback: ReturnType<typeof unsafeStatic> | undefined

  render(options: MarinerIslandProps) {
    this.#fallback ??= unsafeStatic(escapeHtml(options.fallback ?? ''))
    const attributes = islandAttributes(options as IslandTagOptions)
    const value = (name: string) => attributes[name] ?? nothing
    return html`<mariner-island
      id=${value('id')}
      name=${value('name')}
      src=${value('src')}
      loading=${value('loading')}
      timeout=${value('timeout')}
      props=${value('props')}
      class=${options.class ?? nothing}
      >${this.#fallback}</mariner-island
    >`
  }
}

const island = directive(IslandDirective)

/**
 * `${MarinerIsland({ name: 'cart', props: { currency }, fallback: 'Loading the cart…' })}` in a template: a
 * `<mariner-island>` the app renders, which the island runtime on the page mounts (client-only: the server renders
 * its fallback). New props update the app in it; a template without it removes it
 */
export const MarinerIsland = <Name extends string = string>(options: MarinerIslandProps<Name>): DirectiveResult =>
  island(options as MarinerIslandProps)
