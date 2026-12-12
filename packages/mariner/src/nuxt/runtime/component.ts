import { type DefineComponent, defineComponent, getCurrentInstance, h, type PropType, shallowRef, useId } from 'vue'
import { ISLAND_ELEMENT, islandAttributes, type IslandTagOptions } from '../../navigator/island-tag'
import type { HeadTag } from '../../next/head'
import { NUXT_CONTEXT, type NuxtIslandServer } from '../context'

// `mariner-fe/nuxt` (server rendering, experimental): `<MarinerIsland>`, the component the Nuxt module registers. A
// factory over Nuxt's composables, which the module's template (`#build/mariner/island.mjs`) passes in from
// `#imports`: this file imports only Vue, so it builds and tests without Nuxt.
//
// On the server, `useAsyncData` asks the request's page view (the Nitro plugin's, on `event.context`) for the island's
// render: its attributes go into Nuxt's payload, its HTML only into the server's markup (`innerHTML`), its head part
// into `useHead`; an island's redirect (the module's `islandRedirects`) is the page's, through `navigateTo`. In the
// browser the element and its attributes are Vue's, its children the island runtime's:
// - hydrating, the element has no children in Vue's tree, so Vue leaves the server's HTML alone (the island runtime
//   hydrates it, before or after Vue: Vue never writes it again). Not `innerHTML`: Vue hydrates every prop of a custom
//   element, `innerHTML` too, which would put new nodes in place of an app already running
// - `data-allow-mismatch`: the island runtime changes what is inside the element, Vue must not report it
// - mounting (a client-side navigation), no render: the island mounts in the browser, its one child the fallback, its
//   `src` the one the server gave an island of its app on this page (the release it chose, its code already loaded)
// - `props` is the attribute (`^props`), the JSON of the props: the same value changes nothing, a new one updates the app

/** The composables the component uses, as Nuxt's `#imports` gives them */
export type NuxtComposables = {
  navigateTo: (to: string, options: { external: true; redirectCode: 302 }) => unknown
  useAsyncData: (
    key: string,
    handler: (nuxtApp: NuxtAppLike) => Promise<IslandData | null>,
  ) => { data: { value: unknown } }
  useHead: (input: () => HeadInput) => unknown
  useRequestEvent: () => { context?: Record<PropertyKey, unknown> } | undefined
}

/** What `useAsyncData` gives its handler: the app, whose context a composable needs after an `await` */
type NuxtAppLike = { runWithContext: (run: () => unknown) => unknown }

/** What goes into Nuxt's payload for an island: its attributes, never its HTML */
export type IslandData = { attributes: Record<string, string> }

/** A head part as `useHead` takes it: entries by tag name */
export type HeadInput = Record<string, Record<string, unknown>[]>

const HEAD_TAGS = new Set(['link', 'script', 'style', 'meta', 'noscript'])

/**
 * A head part's elements as `useHead`'s input (`innerHTML` their text, as the render wrote it). Mariner's JSON scripts
 * (an app's cargo, Lighthouse and Pinia state: one each per app and page view) get a `key` of their kind and app:
 * unhead keeps one tag per text when a tag has none, so two apps given the same cargo kept one script, and the other
 * app's browser code ran its cargo again (hydrating with what that run gave)
 */
export const headInput = (tags: readonly HeadTag[]): HeadInput => {
  const input: HeadInput = {}
  for (const { tag, attributes, text } of tags) {
    if (!HEAD_TAGS.has(tag)) continue
    const kind = attributes['data-mariner']
    const app = attributes['data-app']
    ;(input[tag] ??= []).push({
      ...attributes,
      ...(text !== undefined && { innerHTML: text }),
      ...(tag === 'script' && kind !== undefined && app !== undefined && { key: `mariner:${kind}:${app}` }),
    })
  }
  return input
}

/** `<MarinerIsland>`'s props */
export type MarinerIslandProps<Name extends string = string> = Omit<IslandTagOptions<Name>, 'name' | 'src'> & {
  /** The app */
  name: Name
  /** `false`: a client-only island (no render on the server; it mounts in the browser) */
  ssr?: boolean
  /**
   * The app's cargo for the page view, from your code (its `useCargo()` on the server and in the browser; no run of its
   * `cargo.mjs`): an app whose cargo is the page view's (`runtime`, `inline`, `page`). Give it on one of its islands
   */
  cargo?: unknown
  /** The page's Helm base for this island's app (default: the module's `base`) */
  base?: string
}

export type MarinerIslandComponent = DefineComponent<MarinerIslandProps>

/** The island's attributes as Vue renders them (`props` forced as the attribute) */
const elementProps = (attributes: Record<string, string>) => {
  const { props, ...rest } = attributes
  return props === undefined ? rest : { ...rest, '^props': props }
}

/** `<MarinerIsland>` over Nuxt's composables */
export const createIslandComponent = ({ navigateTo, useAsyncData, useHead, useRequestEvent }: NuxtComposables) => {
  // In the browser: each app's `src` from the server's renders (never on the server: a process serves every visitor)
  const sources = new Map<string, string>()
  return defineComponent({
    name: 'MarinerIsland',
    props: {
      name: { type: String, required: true },
      props: { type: Object as PropType<Record<string, unknown>>, default: undefined },
      id: { type: String, default: undefined },
      loading: { type: String as PropType<IslandTagOptions['loading']>, default: undefined },
      timeout: { type: Number, default: undefined },
      fallback: { type: String, default: undefined },
      ssr: { type: Boolean, default: true },
      cargo: { type: null as unknown as PropType<unknown>, default: undefined },
      base: { type: String, default: undefined },
    },
    setup(options) {
      if (typeof options.name !== 'string' || !options.name) {
        throw new TypeError('[mariner] nuxt: an island needs its app as name')
      }
      // Hydrating: Vue gives the component's vnode its server node before setup runs
      const hydrating = !!getCurrentInstance()?.vnode.el
      // The same on the server and in the browser: the payload's key and the island's (its app's `useId` prefix)
      const id = options.id ?? `mariner-${useId()}`
      const event = useRequestEvent()
      const server = event?.context?.[NUXT_CONTEXT] as NuxtIslandServer | undefined
      let html: string | undefined
      const head = shallowRef<HeadInput>({})
      const { data } = useAsyncData(`mariner:${options.name}:${id}`, async (nuxtApp) => {
        // In the browser (a client-side navigation): no render, the island mounts there
        if (!server) return null
        const answer = await server.island(event, {
          name: options.name,
          id,
          ...(options.props !== undefined && { props: options.props }),
          ...(options.cargo !== undefined && { cargo: options.cargo }),
          ...(options.base !== undefined && { base: options.base }),
          ...(!options.ssr && { ssr: false }),
        })
        const { redirect } = answer
        if (redirect !== undefined) {
          // As it is (a path on the page's origin, with the app's base URL already, or another site's URL)
          await nuxtApp.runWithContext(() => navigateTo(redirect, { external: true, redirectCode: 302 }))
        }
        html = answer.html
        head.value = headInput(answer.head)
        return { attributes: answer.attributes }
      })
      // The head part on the server only: the browser has it from the page, and it carries what JSON scripts say
      if (server) useHead(() => head.value)
      return () => {
        const rendered = (data.value as IslandData | null | undefined)?.attributes
        if (!server && rendered?.src) sources.set(options.name, rendered.src)
        const src = rendered || server ? undefined : sources.get(options.name)
        const attributes = elementProps({
          ...islandAttributes({
            id,
            name: options.name,
            props: options.props,
            loading: options.loading,
            timeout: options.timeout,
            ...(src && { src }),
          }),
          ...rendered,
        })
        if (html !== undefined) return h(ISLAND_ELEMENT, { ...attributes, 'data-allow-mismatch': '', innerHTML: html })
        return h(ISLAND_ELEMENT, { ...attributes, 'data-allow-mismatch': '' }, hydrating ? undefined : options.fallback)
      }
    },
  }) as unknown as MarinerIslandComponent
}
