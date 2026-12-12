import type { SsrPrerenderEntry } from '../../config/ssr'
import { RENDERED_ATTRIBUTE } from '../../constants/render'
import { escapeHtml } from '../../navigator/escape'
import type { RenderedIsland, RenderIslandsInput, RenderIslandsResult } from '../render/call'
import { jsonLoss } from '../render/json'

// One prerendered render (server rendering, experimental): the call that makes it and what its two files hold. Of
// `sail build --prerender` (`prerender.ts`), which writes them, and of `sail dev` (`dev/prerendered.ts`), which answers
// them at the same URLs

/** How long one render may take, its cargo and loaders included: longer than a visitor waits */
export const PRERENDER_TIMEOUT = 30_000

/**
 * The site of a prerendered page's URL: no visitor asks for it, so a render that reads the request's origin reads this
 * one. Its path (and the page base) is what routes match
 */
const PRERENDER_ORIGIN = 'http://localhost'

/** What is wrong with an entry's props as a call sends them (undefined: nothing) */
export const propsProblem = ({ props }: SsrPrerenderEntry) => {
  const loss = props === undefined ? undefined : jsonLoss(props)
  return loss === undefined ? undefined : `its props are JSON only (${loss} is not)`
}

/** The render call of an entry: one island, a page view of its own. `cargo`: the apps' values known before it */
export const prerenderInput = (
  app: string,
  entry: SsrPrerenderEntry,
  { base, cargo, headers }: { base: string; cargo?: Record<string, unknown>; headers?: Record<string, string> },
): RenderIslandsInput => ({
  islands: [{ app, id: entry.id ?? `${app}-${entry.name}`, ...(entry.props && { props: entry.props }) }],
  request: { url: `${PRERENDER_ORIGIN}${base}${entry.url ?? '/'}`, ...(headers && { headers }) },
  cargo: { ...cargo, ...(entry.cargo !== undefined && { [app]: entry.cargo }) },
  base,
})

const attributesOf = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`))
    .join('')

/**
 * The island of a render as a page includes it: the head part (its stylesheets, its cargo and state as JSON scripts),
 * then the tag with the app's HTML. No script that runs: the page loads Mariner's runtime itself, once
 */
export const prerenderedHtml = ({ head, islands }: Pick<RenderIslandsResult, 'head' | 'islands'>) => {
  const [{ app, id, attributes, html }] = islands as [RenderedIsland]
  const tag = attributesOf({ ...(id !== undefined && { id }), name: app, ...attributes })
  return `${head}${head ? '\n' : ''}<mariner-island${tag}>${html ?? ''}</mariner-island>\n`
}

/**
 * A render as its file keeps it: the render endpoint's answer, with everything the tag needs in `attributes` (the
 * entry's props and `loading`, and the mark of an island that is rendered already: a page that passes a proxy or a
 * backend's package later is not rendered again for it), and nothing of the call it came from (a page that includes it depends on no request,
 * and two builds of the same code write the same file)
 */
export const keptResult = (entry: SsrPrerenderEntry, result: RenderIslandsResult): RenderIslandsResult => {
  const [island] = result.islands as [RenderedIsland]
  const { app, id, html, attributes, release } = island
  return {
    islands: [
      {
        app,
        ...(id !== undefined && { id }),
        html: html!,
        attributes: {
          ...(entry.props !== undefined && { props: JSON.stringify(entry.props) }),
          ...(entry.loading !== undefined && { loading: entry.loading }),
          ...attributes,
          [RENDERED_ATTRIBUTE]: '',
        },
        ...(release !== undefined && { release }),
        ms: 0,
      },
    ],
    head: result.head,
    context: '',
    cacheControl: 'no-cache',
    cookies: [],
  }
}
