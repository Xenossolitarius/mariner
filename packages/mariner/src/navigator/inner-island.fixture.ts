// The tests' island inside an app: the real <mariner-island> with its import stubbed, mounting `inner`, an app that
// records what it was given (adapters' tests: `vue-island.test.ts`, `react-island.test.ts`)
import { vi } from 'vitest'
import { defineIsland, loader, resetIslands, setIslandBase } from '../island/element'

/** The inner app: renders `<b>inner {n}</b>`, records its mounts, updates and unmounts */
export const inner = {
  mounts: 0,
  updates: [] as unknown[],
  unmounts: 0,
  navigator: {
    mount(element: Element, props: Record<string, unknown> = {}) {
      inner.mounts++
      const node = Object.assign(element.ownerDocument.createElement('b'), { textContent: `inner ${String(props.n)}` })
      element.replaceChildren(node)
      return {
        update(next: Record<string, unknown>) {
          inner.updates.push(next)
          node.textContent = `inner ${String(next.n)}`
        },
        unmount() {
          inner.unmounts++
          element.replaceChildren()
        },
      }
    },
  },
}

/** Before each test: the island defined, its imports giving `inner` */
export const stubIslands = () => {
  defineIsland()
  resetIslands()
  setIslandBase('https://mfe.test/')
  // A server without a release choice, known for the tab: the islands import navigator.js at once
  sessionStorage.setItem('mariner-choice:https://mfe.test/', '1')
  Object.assign(inner, { mounts: 0, updates: [], unmounts: 0 })
  vi.spyOn(loader, 'import').mockResolvedValue({ navigator: inner.navigator } as never)
  vi.spyOn(loader, 'fetch').mockRejectedValue(new TypeError('no choice in unit tests'))
}

/** Lets the island import its app and mount it */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The text of the inner app in `host`, or null when it is not mounted there */
export const innerText = (host: Element) => host.querySelector('mariner-island > b')?.textContent ?? null

/** From now on (until the mocks are restored) `innerHTML` refuses strings, as under a Trusted Types policy */
export const refuseHtml = () =>
  vi.spyOn(Element.prototype, 'innerHTML', 'set').mockImplementation(() => {
    throw new TypeError("This document requires 'TrustedHTML' assignment.")
  })
