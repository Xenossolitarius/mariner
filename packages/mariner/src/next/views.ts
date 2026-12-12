import { EMBEDDED_CARGO } from '../constants/render'
import { islandAttributes, type IslandTagOptions } from '../navigator/island-tag'
import type { HeadTag } from './head'
import type { IslandView } from './elements'

// `mariner-fe/next` (server rendering, experimental): the views the server makes before `elements.ts` writes them, a
// module of their own: the Pages Router's components (`mariner-fe/next/pages`, in the browser's bundle) import
// `elements.ts` alone, so its chunk stays without them and the render constants

/**
 * A head part with no script, for React to create in the browser under Trusted Types: the cargo as a
 * `<template data-mariner="cargo" data-app="{app}" data-json="…">`, the other scripts (Lighthouse and Pinia state, for a
 * hydration) left out
 */
export const trustedHead = (head: readonly HeadTag[]): HeadTag[] =>
  head.flatMap((tag): HeadTag[] => {
    if (tag.tag !== 'script') return [tag]
    const app = tag.attributes[EMBEDDED_CARGO.app]
    if (tag.attributes[EMBEDDED_CARGO.attribute] !== EMBEDDED_CARGO.value || !app) return []
    return [
      {
        tag: 'template',
        attributes: {
          [EMBEDDED_CARGO.attribute]: EMBEDDED_CARGO.value,
          [EMBEDDED_CARGO.app]: app,
          [EMBEDDED_CARGO.json]: tag.text ?? 'null',
        },
      },
    ]
  })

/**
 * A view for React to create in the browser under Trusted Types: no server HTML and no `ssr` (the island mounts in the
 * browser over its fallback), its head without scripts (`trustedHead`)
 */
export const trustedView = (view: IslandView): IslandView => {
  const { html: _html, ...rest } = view
  const { ssr: _ssr, ...attributes } = view.attributes
  return { ...rest, attributes, head: trustedHead(view.head), trustedTypes: true }
}

/** The island's options as a view without a render (a client-only island: it mounts in the browser) */
export const clientView = (options: IslandTagOptions & { name: string; className?: string }): IslandView => {
  const { id, name, props, fallback } = options
  const attributes = islandAttributes({ ...options, id: undefined, name: undefined, props: undefined })
  if (options.className) attributes.class = options.className
  return {
    name,
    ...(id !== undefined && { id }),
    ...(props !== undefined && { props: props as Record<string, unknown> }),
    attributes,
    ...(fallback !== undefined && { fallback }),
    head: [],
  }
}
