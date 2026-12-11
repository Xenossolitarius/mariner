import { href } from 'mariner-fe/helm'
import { escapeHtml } from 'mariner-fe/navigator'
import './promo.css'

/** The campaign, as the build's env set it (`.env`; `.env.v2` with `sail build --mode v2`) */
export const PROMO = {
  version: import.meta.env.MARINER_PROMO_VERSION || 'v1',
  text: import.meta.env.MARINER_PROMO_TEXT || 'Fair winds: the harbour is open',
  tone: ['brass', 'sea', 'navy'].includes(import.meta.env.MARINER_PROMO_TONE ?? '')
    ? (import.meta.env.MARINER_PROMO_TONE as string)
    : 'brass',
}

/** The catalog's list by its route name, under the page's base; none while no table names it */
const shopUrl = () => {
  try {
    return href('catalog:list')
  } catch {
    // No route table on the page: the banner without its link
    return null
  }
}

/**
 * The banner's HTML, as a string: what `render` gives on the server, where there is no DOM. The same nodes
 * `renderPromo` makes in the browser
 */
export const promoHtml = () => {
  const url = shopUrl()
  return [
    `<aside class="harbor-promo" data-tone="${escapeHtml(PROMO.tone)}" data-promo-version="${escapeHtml(PROMO.version)}" aria-label="Promotion">`,
    `<p class="harbor-promo-inner"><span class="harbor-promo-tag">promo ${escapeHtml(PROMO.version)}</span>`,
    `<span class="harbor-promo-text">${escapeHtml(PROMO.text)}</span>`,
    url === null ? '' : `<a class="harbor-promo-link" href="${escapeHtml(url)}">Shop now</a>`,
    '</p></aside>',
  ].join('')
}

/** The banner, mounted: nothing to follow (the campaign is the build's), its nodes removed on unmount */
const mounted = (target: Element) => ({
  update() {},
  unmount: () => target.replaceChildren(),
})

/** Renders the banner into `target`: the campaign's text in its colour, its version as a tag, a link to the catalog */
export const renderPromo = (target: Element) => {
  const tag = document.createElement('span')
  tag.className = 'harbor-promo-tag'
  tag.textContent = `promo ${PROMO.version}`

  const text = document.createElement('span')
  text.className = 'harbor-promo-text'
  text.textContent = PROMO.text

  const banner = document.createElement('aside')
  banner.className = 'harbor-promo'
  banner.dataset.tone = PROMO.tone
  banner.dataset.promoVersion = PROMO.version
  banner.setAttribute('aria-label', 'Promotion')

  const inner = document.createElement('p')
  inner.className = 'harbor-promo-inner'
  inner.append(tag, text)
  const url = shopUrl()
  if (url !== null) {
    const link = document.createElement('a')
    link.className = 'harbor-promo-link'
    link.href = url
    link.textContent = 'Shop now'
    inner.append(link)
  }
  banner.append(inner)
  target.replaceChildren(banner)
  return mounted(target)
}

/** The banner the server rendered into `target`, kept as it is: a static banner has nothing to wire up */
export const hydratePromo = (target: Element) => mounted(target)
