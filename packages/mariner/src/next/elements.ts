import { createElement, type ReactElement } from 'react'
import { escapeHtml } from '../navigator/escape'
import type { HeadTag } from './head'

// `mariner-fe/next` (server rendering, experimental): what React writes for an island. Only React: the Pages Router's
// components (`mariner-fe/next/pages`) are in the browser's bundle too. The island is a `<mariner-island>` host element
// whose children are its server HTML (`dangerouslySetInnerHTML`): React never hydrates or patches them (the island
// runtime and the app own them; `suppressHydrationWarning` for the attributes the runtime changes), and its `key` is
// the HTML's hash, so a new render (another page's props, a refresh) is a new element the runtime hydrates, never
// HTML React writes over a running app. Beside it, its head: the stylesheets with `precedence` (React hoists them into
// `<head>` and reveals a streamed boundary once they loaded), the JSON scripts (cargo, Lighthouse and Pinia state)
// where they are, read by the apps' browser code.
//
// Under Trusted Types (`require-trusted-types-for 'script'`), what React creates in the browser (a client navigation:
// Next's router builds the page from the server's payload) never goes through `innerHTML`, a sink the page's policy
// refuses: React writes `dangerouslySetInnerHTML` with it, and creates every `<script>` with it. Such a view
// (`trustedTypes`, `views.ts` `trustedView`) has no server HTML (the island mounts in the browser, its fallback a text child) and
// no script: the cargo in a `<template>` (`data-json`), which the apps' browser code reads as it reads the script; the
// Lighthouse and Pinia state, for a hydration, left out. A document's first load is the server's HTML, which React
// hydrates without writing it: the views as they are

/** One island as the page writes it: JSON-safe (a Pages Router page gets it through `getServerSideProps`) */
export type IslandView = {
  /** The app */
  name: string
  id?: string
  /** Its props, the `props` attribute's JSON */
  props?: Record<string, unknown>
  /** Its other attributes: the render's (`src`, its release's module; `ssr` with HTML), `loading`, `timeout`, `class` */
  attributes: Record<string, string>
  /** Its server HTML; absent: it holds `fallback` and mounts in the browser */
  html?: string
  /** Text it holds until its app mounts (without server HTML), and again when the app fails */
  fallback?: string
  /** The head part written before it: its app's first island of a call */
  head: HeadTag[]
  /**
   * Made for React to create in the browser under Trusted Types (`views.ts` `trustedView`): no `innerHTML` (the fallback a text
   * child, no server HTML) and no script (the cargo in a `<template>`)
   */
  trustedTypes?: true
}

/** The precedence of Mariner's stylesheets (React hoists each group in the order it first met them) */
export const STYLE_PRECEDENCE = 'mariner'

/** HTML attributes React spells otherwise */
const REACT_NAMES: Record<string, string> = {
  class: 'className',
  for: 'htmlFor',
  charset: 'charSet',
  crossorigin: 'crossOrigin',
  fetchpriority: 'fetchPriority',
  hreflang: 'hrefLang',
  'http-equiv': 'httpEquiv',
  itemprop: 'itemProp',
  nomodule: 'noModule',
  referrerpolicy: 'referrerPolicy',
}

/** Attributes React takes as booleans (`''` would be false) */
const BOOLEANS = new Set(['async', 'defer', 'nomodule', 'hidden', 'disabled'])

const VOID = new Set(['link', 'meta', 'base'])

/** 32-bit FNV-1a of a text, base 36: the island element's key */
const hash = (text: string) => {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }
  return (value >>> 0).toString(36)
}

/** A head part's element as React writes it (`text`: what it holds as a text child, not as HTML) */
const headElement = ({ tag, attributes, text }: HeadTag, key: string, asText: boolean): ReactElement => {
  const props: Record<string, unknown> = { key }
  for (const name in attributes) props[REACT_NAMES[name] ?? name] = BOOLEANS.has(name) ? true : attributes[name]
  if (tag === 'link' && attributes.rel === 'stylesheet' && attributes.href) {
    // Hoisted into <head> once per href; a boundary streamed later is revealed once it loaded
    props.precedence = STYLE_PRECEDENCE
  }
  if (tag === 'script' && attributes.type === 'application/json') {
    // Data, never run: no nonce, which the browser hides from the attribute (hydration would see another value)
    delete props.nonce
    props.suppressHydrationWarning = true
  }
  if (tag === 'title' || (asText && text !== undefined && !VOID.has(tag))) return createElement(tag, props, text ?? '')
  if (text !== undefined && !VOID.has(tag)) props.dangerouslySetInnerHTML = { __html: text }
  return createElement(tag, props)
}

/** A head part's elements, keyed (`asText`: under Trusted Types, what an element holds as a text child) */
export const headElements = (head: readonly HeadTag[], prefix = 'h', asText = false) =>
  head.map((tag, index) => headElement(tag, `${prefix}${index}`, asText))

/** The island and the head part before it */
export const islandElements = (view: IslandView): ReactElement[] => {
  const trusted = view.trustedTypes === true
  const inner = trusted ? (view.fallback ?? '') : (view.html ?? escapeHtml(view.fallback ?? ''))
  const attributes: Record<string, string> = {
    ...(view.id !== undefined && { id: view.id }),
    name: view.name,
    ...(view.props !== undefined && { props: JSON.stringify(view.props) }),
    ...view.attributes,
  }
  const props: Record<string, unknown> = {}
  for (const name in attributes) props[name === 'class' ? 'className' : name] = attributes[name]
  props.key = `${view.id ?? view.name}:${hash(`${inner}\u0000${attributes.src ?? ''}`)}`
  props.suppressHydrationWarning = true
  return [
    ...headElements(view.head, `${view.id ?? view.name}:h`, trusted),
    // Under Trusted Types the fallback a text child: React creates text nodes, never through `innerHTML`
    trusted
      ? createElement('mariner-island', props, inner || undefined)
      : createElement('mariner-island', { ...props, dangerouslySetInnerHTML: { __html: inner } }),
  ]
}

/**
 * The island runtime's script: a module, `async` (a streamed page's islands begin as they arrive), which React hoists
 * into `<head>` once. `classic`: a running `sail dev`'s `importmap.js` (development), a classic script that loads the
 * runtime after its map and React's refresh preamble
 */
export const runtimeElement = (src: string, nonce?: string, classic?: boolean) =>
  createElement('script', {
    ...(!classic && { type: 'module' }),
    async: true,
    src,
    ...(nonce && { nonce }),
    suppressHydrationWarning: true,
  })
