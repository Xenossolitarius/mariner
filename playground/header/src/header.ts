import { helm, href } from 'mariner-fe/helm'
import { lighthouse, on, type Stop } from 'mariner-fe/lighthouse'
import './header.css'

/** What a host page gives the header (Harbor's: a JSON script in its island) */
export type HeaderProps = { brand?: string; tagline?: string }

/** What the header follows of a route: whether the page is at it (a route handle, any app's, by name) */
type Followed = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

/** A link of the header: its URL from Helm by the route's name, and the routes that make it the current section */
type Section = { label: string; href: () => string; routes: Followed[]; element?: HTMLAnchorElement }

/** How long a toast shows (ms) */
const TOAST_MS = 3200

/** An element with a class and children */
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]) => {
  const node = document.createElement(tag)
  node.className = className
  node.append(...children)
  return node
}

/** A route's URL, or none while no table names it (a page whose import map does not note the apps' routes) */
const urlOf = (section: Section) => {
  try {
    return section.href()
  } catch {
    return null
  }
}

/**
 * Renders Harbor's header into `target`: the brand, the sections (links by route name, `href('catalog:list')`, the
 * current one marked as Helm's route changes), the cart's count (the catalog's beacon `harbor:cart`) and a toast for
 * each `harbor:cart:add`. Returns the mounted instance: `update` takes new props, `unmount` stops every subscription
 * and empties the target
 */
export const renderHeader = (target: Element, props: HeaderProps) => {
  // The sections: each a link to an app's route, current while the page is at any route it lists (route handles:
  // found by name in the apps' tables, the import map's before the apps load; following one makes no app live)
  const sections: Section[] = [
    { label: 'Catalog', href: () => href('catalog:list'), routes: [helm('catalog:list'), helm('catalog:item')] },
    { label: 'Orders', href: () => href('orders:list'), routes: [helm('orders:list'), helm('orders:order')] },
    {
      label: 'Help',
      href: () => href('help:index'),
      routes: [helm('help:index'), helm('help:contact'), helm('help:topic')],
    },
  ]
  const cartSection: Section = {
    label: 'Cart',
    href: () => href('orders:cart'),
    routes: [helm('orders:cart'), helm('orders:checkout')],
  }

  const brandName = element('span', 'harbor-header-name')
  const tagline = element('span', 'harbor-header-tagline')
  const anchor = element('span', 'harbor-header-anchor', '⚓')
  anchor.setAttribute('aria-hidden', 'true')
  const brand = element('a', 'harbor-header-brand', anchor, ' ', brandName)

  const list = element('ul', 'harbor-header-links')
  for (const section of sections) {
    section.element = element('a', 'harbor-header-link', section.label)
    list.append(element('li', '', section.element))
  }
  const nav = element('nav', 'harbor-header-nav', list)
  nav.setAttribute('aria-label', 'Harbor')

  const badge = element('span', 'harbor-header-badge', '0')
  badge.dataset.testid = 'cart-badge'
  badge.setAttribute('aria-hidden', 'true')
  const cartLink = element('a', 'harbor-header-link harbor-header-cart', 'Cart', badge)
  cartSection.element = cartLink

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

  const show = ({ brand: name = 'Harbor', tagline: line = '' }: HeaderProps) => {
    brandName.textContent = name
    tagline.textContent = line
    tagline.hidden = !line
  }
  show(props)

  /** The links' URLs and the current section, as the page is now */
  const refresh = () => {
    const all = [...sections, cartSection]
    const current = all.find((section) => section.routes.some((route) => route.peek() !== null))
    for (const section of all) {
      const url = urlOf(section)
      if (url !== null) section.element?.setAttribute('href', url)
      if (section === current) section.element?.setAttribute('aria-current', 'page')
      else section.element?.removeAttribute('aria-current')
    }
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
    ...[...sections, cartSection].flatMap((section) => section.routes.map((route) => route.subscribe(refresh))),
    // The catalog's cart (any app may read it): the badge counts the items, at once and after each change
    lighthouse('harbor:cart').subscribe((lines) => {
      const count = (lines ?? []).reduce((sum, line) => sum + line.qty, 0)
      badge.textContent = String(count)
      badge.dataset.count = String(count)
      cartLink.setAttribute('aria-label', `Cart, ${count} ${count === 1 ? 'item' : 'items'}`)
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
