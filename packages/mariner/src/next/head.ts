import { decodeAttribute, htmlTokens, selfContained } from '../server/proxy/html'

// `mariner-fe/next` (server rendering, experimental): a render call's head part as data React renders. The service
// writes the head as HTML (each app's stylesheet, its cargo, its Lighthouse and Pinia state, what its renders gave for
// the head); a Server Component cannot put HTML in the document's `<head>`, so the head is read back into its elements
// here (the proxy's scanner: attributes decoded as a browser decodes them) and React writes each one: the stylesheets
// with `precedence` (hoisted into `<head>`, a streamed boundary revealed once they loaded), the JSON scripts beside the
// island. Plain JSON-safe data: a Pages Router page gets it through `getServerSideProps`. No React, no Node

/** One element of a head part */
export type HeadTag = {
  /** Its name, lower case: `link`, `script`, `style`, `meta`, `title`, … */
  tag: string
  /** Its attributes by their HTML names, values decoded (`''` for one written without a value) */
  attributes: Record<string, string>
  /** What it holds: as written (a script's JSON, a style's CSS, an element's markup), a title's text decoded */
  text?: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A head part's elements, in order (the top-level ones: what is inside another element is part of its `text`) */
export const headTags = (head: string): HeadTag[] => {
  if (!head) return []
  const bytes = encoder.encode(head)
  const tags: HeadTag[] = []
  // The element whose end tag is still to come, and how deep the tokens are in it
  let open: { tag: HeadTag; from: number } | undefined
  let depth = 0
  for (const token of htmlTokens(bytes)) {
    if (open) {
      if (token.type === 'start') {
        if (!selfContained(token)) depth++
      } else if (--depth === 0) {
        open.tag.text = decoder.decode(bytes.subarray(open.from, token.start))
        if (!open.tag.text) delete open.tag.text
        open = undefined
      }
      continue
    }
    if (token.type === 'end') continue
    const attributes: Record<string, string> = {}
    for (const attribute of token.attributes) attributes[attribute.name] = attribute.value ?? ''
    const tag: HeadTag = { tag: token.name, attributes }
    tags.push(tag)
    if (token.contentEnd !== undefined) {
      const text = decoder.decode(bytes.subarray(token.end, token.contentEnd))
      // A title is text (its references decoded, as the browser reads it): React writes it as a child
      if (text) tag.text = token.name === 'title' ? decodeAttribute(text) : text
    } else if (!selfContained(token)) {
      open = { tag, from: token.end }
      depth = 1
    }
  }
  return tags
}
