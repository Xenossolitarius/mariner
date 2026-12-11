// The element every Lit mount, hydration and server render renders: the app's component (a LitElement class) under a
// tag of Mariner's (`mariner-{app}`), a subclass that takes the props, the mount and where its updates' errors go as
// one property (`.__mariner`, set by the root template's binding). The adapter (`mariner-fe/navigator/lit`) and its
// server entry (`/lit/server`) render the same template, so the server's HTML is what hydrating finds
import type { LitElement, PropertyValues } from 'lit'
import { html, unsafeStatic } from 'lit/static-html.js'
import { type LitMount, MOUNT } from './lit-app'
import type { AnyProps } from './types'

/** A Lit app's component: a LitElement class the adapter renders (it defines it under a tag of its own) */
export type LitComponent = typeof LitElement

/** What the adapter gives the root element: the props, its mount, and where an update's error goes */
export type LitRootInput = {
  readonly props: AnyProps
  readonly mount: LitMount
  readonly onError?: (error: unknown) => void
}

/** The property the root template sets (`.__mariner=${input}`) */
export const INPUT = '__mariner'

/** The root element: the app's component with its input */
export type LitRoot = LitElement & { [INPUT]: LitRootInput | undefined }

/**
 * The root class of `component`: the component itself, taking its props from the input (a key given once and then
 * left out goes back to the value the element had before it was given: its default), noting the mount for the
 * bindings, holding its updates until it has an input (an element upgraded before the adapter gave it one, hydrating,
 * renders nothing yet), and handing its updates' errors to the adapter (Lit would leave them unhandled)
 */
const rootClass = (component: LitComponent) =>
  class MarinerRoot extends component {
    #input: LitRootInput | undefined
    /** Each prop's value before it was first given: what a key left out goes back to */
    #defaults = new Map<string, unknown>()
    #given: string[] = []

    constructor() {
      super()
      // An input set on the element before it was upgraded (hydrating: Lit sets it on the server's element, which may
      // be defined later) is an own property hiding the setter: taken again
      const own = Object.getOwnPropertyDescriptor(this, INPUT)
      if (own) {
        delete (this as Record<string, unknown>)[INPUT]
        this[INPUT] = own.value as LitRootInput
      }
    }

    get [INPUT](): LitRootInput | undefined {
      return this.#input
    }

    set [INPUT](input: LitRootInput | undefined) {
      if (!input) return
      this.#input = input
      ;(this as { [MOUNT]?: LitMount })[MOUNT] = input.mount
      const self = this as unknown as Record<string, unknown>
      for (const key of this.#given) if (!(key in input.props)) self[key] = this.#defaults.get(key)
      for (const [key, value] of Object.entries(input.props)) {
        if (!this.#defaults.has(key)) this.#defaults.set(key, self[key])
        self[key] = value
      }
      this.#given = Object.keys(input.props)
      // The updates held until the first input go on
      this.requestUpdate()
    }

    protected override shouldUpdate(changed: PropertyValues): boolean {
      return this.#input !== undefined && super.shouldUpdate(changed)
    }

    protected override scheduleUpdate(): void | Promise<unknown> {
      const fail = (error: unknown) => {
        const report = this.#input?.onError
        if (!report) throw error
        report(error)
      }
      try {
        const result = super.scheduleUpdate()
        return result instanceof Promise ? result.catch(fail) : result
      } catch (error) {
        return fail(error)
      }
    }
  }

/** The root classes of each component, by their tag (a class is defined under one tag only) */
const roots = new WeakMap<LitComponent, Map<string, CustomElementConstructor>>()

/**
 * The root class of `component` under `tag` in the page's (or the server's) registry: defined there when the tag is
 * free; undefined when another class has it
 */
export const rootAt = (component: LitComponent, tag: string): CustomElementConstructor | undefined => {
  let classes = roots.get(component)
  if (!classes) roots.set(component, (classes = new Map()))
  const own = classes.get(tag)
  const defined = customElements.get(tag)
  if (defined) return defined === own ? own : undefined
  const made = own ?? (rootClass(component) as unknown as CustomElementConstructor)
  customElements.define(tag, made)
  classes.set(tag, made)
  return made
}

/** The tag of an app's root: `mariner-` and its name (`lit` without one), as a custom element's name may be */
export const rootTagBase = (name: string | null | undefined) =>
  `mariner-${(name ?? 'lit').toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'lit'}`

/**
 * The tag `component`'s root takes: `base`, else `base-2`, `base-3`, … (the first this component has, or can define).
 * Two apps, two releases of one app, or one app's module evaluated again (`sail dev`), each have a tag of their own
 */
export const ownTag = (component: LitComponent, base: string) => {
  for (let count = 1; ; count++) {
    const tag = count === 1 ? base : `${base}-${count}`
    if (rootAt(component, tag)) return tag
  }
}

/** The template every mount, hydration and server render renders: the root element under `tag`, given its input */
export const rootTemplate = (tag: string, input: LitRootInput) => {
  const name = unsafeStatic(tag)
  return html`<${name} .__mariner=${input}></${name}>`
}

/**
 * Lit's server HTML with every declarative shadow root clonable (`shadowrootclonable`): a copy of the nodes
 * (`cloneNode`: the island's fallback, the adapter's for a failed hydration) keeps the elements' shadow DOM
 */
export const clonableShadowRoots = (html: string) =>
  html.replace(/<template shadowroot="(open|closed)" shadowrootmode="\1"/g, '$& shadowrootclonable')
