// The browser's parsing of Lit's server HTML in jsdom, which has no declarative shadow DOM: each
// `<template shadowrootmode>` made its host's shadow root before the nodes reach the page (as a browser's parser
// does), so an element upgraded there finds its server shadow DOM

/** Each declarative shadow root under `root` (and in those shadow roots) attached to its host */
const attachShadows = (root: ParentNode) => {
  for (const template of root.querySelectorAll<HTMLTemplateElement>('template[shadowrootmode]')) {
    const host = template.parentElement
    if (!host) continue
    const shadow = host.attachShadow({ mode: template.getAttribute('shadowrootmode') as ShadowRootMode })
    shadow.append(template.content)
    template.remove()
    attachShadows(shadow)
  }
}

/** `element`'s content made the server's HTML, as a page holding it would have parsed it */
export const serverDom = (element: Element, html: string) => {
  const template = element.ownerDocument.createElement('template')
  template.innerHTML = html
  attachShadows(template.content)
  element.replaceChildren(template.content)
}

/** The text of `element` and its shadow DOM, deep (scripts' and styles' left out) */
export const deepText = (node: Node): string => {
  const own = (node as Element).shadowRoot
  const children = [...(own ? own.childNodes : []), ...node.childNodes]
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeName === 'STYLE' || node.nodeName === 'SCRIPT' || node.nodeType === 8) return ''
  return children.map(deepText).join('')
}

export const textOf = (node: Node) => deepText(node).replace(/\s+/g, ' ').trim()

/** The first element matching `selector` in `root` or the shadow roots under it */
export const deepQuery = (root: ParentNode, selector: string): Element | null => {
  const found = root.querySelector(selector)
  if (found) return found
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) {
      const inner = deepQuery(element.shadowRoot, selector)
      if (inner) return inner
    }
  }
  return null
}
