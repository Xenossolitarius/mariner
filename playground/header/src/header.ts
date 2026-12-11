import { escapeHtml } from 'mariner-fe/navigator'
import { helm, href } from 'mariner-fe/helm'
import { lighthouse, on, type Stop } from 'mariner-fe/lighthouse'
import './header.css'

/** What a host page gives the header (Harbor's: a JSON script in its island) */
export type HeaderProps = { brand?: string; tagline?: string }

/** What the header follows of a route: whether the page is at it (a route handle, any app's, by name) */
type Followed = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

/** A link of the header: its URL from Helm by the route's name, and the routes that make it the current section */
type Section = { label: string; href: () => string; routes: Followed[] }

/** How long a toast shows (ms) */
const TOAST_MS = 3200

/**
 * The sections: each a link to an app's route, current while the page is at any route it lists (route handles: found
 * by name in the apps' tables, the import map's before the apps load; following one makes no app live). The cart's
 * link is last. Made per render or mount: on the server, Helm's handles answer for the page view being rendered
 */
const sectionsOf = (): Section[] => [
  { label: 'Catalog', href: () => href('catalog:list'), routes: [helm('catalog:list'), helm('catalog:item')] },
  { label: 'Orders', href: () => href('orders:list'), routes: [helm('orders:list'), helm('orders:order')] },
  {
    label: 'Help',
    href: () => href('help:index'),
    routes: [helm('help:index'), helm('help:contact'), helm('help:topic')],
  },
  { label: 'Cart', href: () => href('orders:cart'), routes: [helm('orders:cart'), helm('orders:checkout')] },
]

/** A route's URL, or none while no table names it (a page whose import map does not note the apps' routes) */
const urlOf = (section: Section) => {
  try {
    return section.href()
  } catch {
    return null
  }
}

/** The section the page is at, if any */
const currentOf = (sections: Section[]) => sections.find((section) => section.routes.some((route) => route.peek()))

/** How many items the cart's lines hold */
const countOf = (lines: { qty: number }[] | undefined) => (lines ?? []).reduce((sum, line) => sum + line.qty, 0)

/** The cart link's accessible name */
const cartLabel = (count: number) => `Cart, ${count} ${count === 1 ? 'item' : 'items'}`

/**
 * The header's HTML, as a string: what `render` gives on the server, where there is no DOM. The same nodes `build`
 * makes in the browser, with the links' URLs, the current section and the cart's count as the page view has them
 * (the cart is kept per tab, so the server counts none: the browser's count replaces it as the header hydrates)
 */
export const headerHtml = ({ brand = 'Harbor', tagline = '' }: HeaderProps) => {
  const sections = sectionsOf()
  const current = currentOf(sections)
  const link = (section: Section, className: string, inner: string, extra = '') => {
    const url = urlOf(section)
    return `<a class="${className}"${url === null ? '' : ` href="${escapeHtml(url)}"`}${section === current ? ' aria-current="page"' : ''}${extra}>${inner}</a>`
  }
  const home = urlOf(sections[0])
  const count = countOf(lighthouse('harbor:cart').peek())
  const links = sections
    .slice(0, -1)
    .map((section) => `<li>${link(section, 'harbor-header-link', escapeHtml(section.label))}</li>`)
    .join('')
  return [
    '<div class="harbor-header"><div class="harbor-header-inner"><div class="harbor-header-id">',
    `<a class="harbor-header-brand"${home === null ? '' : ` href="${escapeHtml(home)}"`}>`,
    `<span class="harbor-header-anchor" aria-hidden="true">⚓</span> <span class="harbor-header-name">${escapeHtml(brand)}</span></a>`,
    `<span class="harbor-header-tagline"${tagline ? '' : ' hidden'}>${escapeHtml(tagline)}</span></div>`,
    `<nav class="harbor-header-nav" aria-label="Harbor"><ul class="harbor-header-links">${links}</ul></nav>`,
    link(
      sections[sections.length - 1],
      'harbor-header-link harbor-header-cart',
      `Cart<span class="harbor-header-badge" data-testid="cart-badge" aria-hidden="true" data-count="${count}">${count}</span>`,
      ` aria-label="${cartLabel(count)}"`,
    ),
    '</div><div class="harbor-header-toast" role="status" aria-live="polite" aria-atomic="true"></div></div>',
  ].join('')
}

/** The header's nodes `attach` works with */
type Parts = {
  brand: HTMLElement
  brandName: HTMLElement
  tagline: HTMLElement
  links: HTMLElement[]
  badge: HTMLElement
  toast: HTMLElement
}

/** An element with a class and children */
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}

/** The header's nodes, made in the browser for a page the server did not render: the nodes `headerHtml` writes */
const build = (target: Element): Parts => {
  const brandName = element('span', 'harbor-header-name')
  const tagline = element('span', 'harbor-header-tagline')
  const anchor = element('span', 'harbor-header-anchor', '⚓')
  anchor.setAttribute('aria-hidden', 'true')
  const brand = element('a', 'harbor-header-brand', anchor, ' ', brandName)

  const sections = sectionsOf()
  const links = sections.slice(0, -1).map((section) => element('a', 'harbor-header-link', section.label))
  const list = element('ul', 'harbor-header-links', ...links.map((link) => element('li', '', link)))
  const nav = element('nav', 'harbor-header-nav', list)
  nav.setAttribute('aria-label', 'Harbor')

  const badge = element('span', 'harbor-header-badge', '0')
  badge.dataset.testid = 'cart-badge'
  badge.setAttribute('aria-hidden', 'true')
  const cartLink = element('a', 'harbor-header-link harbor-header-cart', 'Cart', badge)

  // One polite live region for the toasts: there from the start, so each new text is announced
  const toast = element('div', 'harbor-header-toast')
  toast.setAttribute('role', 'status')
  toast.setAttribute('aria-live', 'polite')
  toast.setAttribute('aria-atomic', 'true')

  const bar = element(
    'div',
    'harbor-header',
    element('div', 'harbor-header-inner', element('div', 'harbor-header-id', brand, tagline), nav, cartLink),
    toast,
  )
  target.replaceChildren(bar)
  return { brand, brandName, tagline, links: [...links, cartLink], badge, toast }
}

/** One of the header's nodes, which `headerHtml` wrote */
const part = (target: Element, selector: string) => {
  const found = target.querySelector(selector)
  if (!(found instanceof HTMLElement)) throw new Error(`header: no ${selector} in the target`)
  return found
}

/** The server's nodes, as they are: hydrating renders nothing again */
const find = (target: Element): Parts => ({
  brand: part(target, '.harbor-header-brand'),
  brandName: part(target, '.harbor-header-name'),
  tagline: part(target, '.harbor-header-tagline'),
  links: [...target.querySelectorAll<HTMLElement>('.harbor-header-links a'), part(target, '.harbor-header-cart')],
  badge: part(target, '.harbor-header-badge'),
  toast: part(target, '.harbor-header-toast'),
})

/**
 * Wires up the header's nodes: the brand from the props, the sections' URLs and the current one as Helm's route
 * changes, the cart's count (the catalog's beacon `harbor:cart`) and a toast for each `harbor:cart:add`. Returns the
 * mounted instance: `update` takes new props, `unmount` stops every subscription and empties the target
 */
const attach = (target: Element, parts: Parts, props: HeaderProps) => {
  const { brand, brandName, tagline, links, badge, toast } = parts
  const sections = sectionsOf()
  const cartLink = links[links.length - 1]

  const show = ({ brand: name = 'Harbor', tagline: line = '' }: HeaderProps) => {
    brandName.textContent = name
    tagline.textContent = line
    tagline.hidden = !line
  }
  show(props)

  /** The links' URLs and the current section, as the page is now */
  const refresh = () => {
    const current = currentOf(sections)
    sections.forEach((section, i) => {
      const url = urlOf(section)
      if (url !== null) links[i]?.setAttribute('href', url)
      if (section === current) links[i]?.setAttribute('aria-current', 'page')
      else links[i]?.removeAttribute('aria-current')
    })
    const home = urlOf(sections[0])
    if (home !== null) brand.setAttribute('href', home)
  }

  let hide: ReturnType<typeof setTimeout> | undefined
  const announce = (text: string) => {
    clearTimeout(hide)
    toast.textContent = text
    toast.classList.add('is-visible')
    hide = setTimeout(() => {
      toast.classList.remove('is-visible')
      toast.textContent = ''
    }, TOAST_MS)
  }

  const stops: Stop[] = [
    // Helm's route, through each section's handles: called at once, then whenever the page enters or leaves a route
    ...sections.flatMap((section) => section.routes.map((route) => route.subscribe(refresh))),
    // The catalog's cart (any app may read it): the badge counts the items, at once and after each change
    lighthouse('harbor:cart').subscribe((lines) => {
      const count = countOf(lines)
      badge.textContent = String(count)
      badge.dataset.count = String(count)
      cartLink.setAttribute('aria-label', cartLabel(count))
    }),
    // The catalog's event, for each product added: a toast, announced politely
    on('harbor:cart:add', (product) => announce(`${product.name} added to your cart`)),
  ]

  return {
    update: (next: HeaderProps = {}) => show(next),
    unmount() {
      for (const stop of stops.splice(0)) stop()
      clearTimeout(hide)
      target.replaceChildren()
    },
  }
}

/** Renders Harbor's header into `target` (a page the server did not render): its nodes made, then wired up */
export const renderHeader = (target: Element, props: HeaderProps) => attach(target, build(target), props)

/** Wires up the header the server rendered into `target`: its nodes kept as they are */
export const hydrateHeader = (target: Element, props: HeaderProps) => attach(target, find(target), props)
