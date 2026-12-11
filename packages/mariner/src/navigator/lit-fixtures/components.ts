// The Lit adapter's tests' components: plain TypeScript (`static properties`, `declare`d fields: a class field would
// hide Lit's accessors), as `sail create --framework lit` writes them
import { css, html, LitElement } from 'lit'
import { helmLink, useHelm } from '../../helm/lit'
import { useLighthouse } from '../../lighthouse/lit'
import { MarinerIsland } from '../lit-island'

/** A nested element: its own shadow DOM, deferred while its host hydrates */
export class Badge extends LitElement {
  static override properties = { label: {} }
  static override styles = css`
    span {
      font-weight: bold;
    }
  `
  declare label: string

  constructor() {
    super()
    this.label = ''
  }

  protected override render() {
    return html`<span>${this.label}</span>`
  }
}
customElements.define('lit-fixture-badge', Badge)

/** A counter: its title a prop, its count its own state, a badge inside */
export class Counter extends LitElement {
  static override properties = { title: {}, start: { type: Number }, count: { state: true } }
  static override styles = css`
    p {
      color: teal;
    }
  `
  declare title: string
  declare start: number
  declare count: number

  constructor() {
    super()
    this.title = 'Counter'
    this.start = 0
    this.count = 0
  }

  protected override willUpdate(changed: Map<string, unknown>) {
    if (changed.has('start')) this.count = this.start
  }

  protected override render() {
    return html`<p>
      ${this.title}: <button @click=${() => (this.count += 1)}>${this.count}</button>
      <lit-fixture-badge .label=${this.title}></lit-fixture-badge>
    </p>`
  }
}

/** Throws in its render while `broken` (or after `breakAt` clicks) */
export class Broken extends LitElement {
  static override properties = { broken: { type: Boolean }, breakAt: { type: Number }, clicks: { state: true } }
  declare broken: boolean
  declare breakAt: number
  declare clicks: number

  constructor() {
    super()
    this.broken = false
    this.breakAt = Infinity
    this.clicks = 0
  }

  protected override render() {
    if (this.broken || this.clicks >= this.breakAt) throw new Error('broken on purpose')
    return html`<button @click=${() => (this.clicks += 1)}>${this.clicks}</button>`
  }
}

/** Renders `items` as a list: another count of items is another structure */
export class List extends LitElement {
  static override properties = { items: { attribute: false } }
  declare items: string[]

  constructor() {
    super()
    this.items = []
  }

  protected override render() {
    return this.items.length
      ? html`<ul>
          ${this.items.map((item) => html`<li>${item}</li>`)}
        </ul>`
      : html`<p>none</p>`
  }
}

/** An app holding an island of another app (client-only): its own count, the island's props from `n` */
export class Holder extends LitElement {
  static override properties = { n: { type: Number }, clicks: { state: true } }
  declare n: number
  declare clicks: number

  constructor() {
    super()
    this.n = 0
    this.clicks = 0
  }

  protected override render() {
    return html`<button @click=${() => (this.clicks += 1)}>${this.clicks}</button> ${MarinerIsland({
        name: 'inner',
        id: 'inner-1',
        loading: 'eager',
        props: { n: this.n },
        fallback: 'Loading <inner>',
        class: 'cart',
      })}`
  }
}

/** Shows the beacon `lit:hydrate` (Lighthouse's binding), each value it rendered in `Reader.seen` */
export class Reader extends LitElement {
  static seen: unknown[] = []
  readonly #count = useLighthouse<number>(this, 'lit:hydrate')

  protected override render() {
    Reader.seen.push(this.#count.value)
    return html`<button>${this.#count.value}</button>`
  }
}

/** Shows `help:topic`'s match (another app's route: Helm's binding) and links to it */
export class RouteReader extends LitElement {
  static seen: unknown[] = []
  readonly #topic = useHelm(this, 'help:topic', (match) =>
    match ? `${match.params.id} ${String(match.data)}` : 'none',
  )

  protected override render() {
    RouteReader.seen.push(this.#topic.value)
    const link = helmLink(this, 'help:topic', { params: { id: 'tides' } })
    return html`<a href=${link.href} @click=${link.onClick}>${this.#topic.value}</a>`
  }
}
