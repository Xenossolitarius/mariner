import type { IslandRender, PreviewRenderer } from '../preview/handler'
import { describeError } from './page'
import type { RenderService } from './service'

// Server rendering (experimental): `sail serve --preview`'s server render, over the render service. A preview page
// is one page view: the request's cookies and override header choose each app's release (as the endpoint's caller
// forwards them), each island gets that release's pinned `src`, and the seed cookie a canary drew goes back with
// the page. No imports of Node (the serve handler builds it; only the preview pages, Node's, call it)

/**
 * The preview pages' renderer over a render service: `renders(app)` says which apps have a server module (the live
 * manifest's `ssr`). On by default (a page's `?ssr=0` turns it off)
 */
export const servicePreviewRenderer = (service: RenderService, renders: (app: string) => boolean): PreviewRenderer => ({
  enabled: true,
  renders,
  render: async (islands, { nonce, request, base }) => {
    try {
      const result = await service.renderIslands({
        islands: islands.map((island) => ({ app: island.name, props: island.props, id: island.id })),
        ...(request && { request }),
        ...(nonce && { nonce }),
        ...(base !== undefined && { base }),
      })
      const rendered = new Map<string, IslandRender>()
      result.islands.forEach((one, i) => {
        rendered.set(islands[i].id, {
          ms: one.ms,
          ...(one.html !== undefined && { html: one.html }),
          ...(one.error !== undefined && { error: one.error }),
          ...(Object.keys(one.attributes).length > 0 && { attributes: one.attributes }),
          ...(one.cached && { cached: true }),
        })
      })
      return { head: result.head, islands: rendered, cookies: result.cookies }
    } catch (error) {
      // Never rejects: every island keeps its fallback and says why
      const message = describeError(error)
      return { head: '', islands: new Map(islands.map((island) => [island.id, { ms: 0, error: message }])) }
    }
  },
})
