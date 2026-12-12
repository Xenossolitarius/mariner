import { onBun, onNode } from '../../utils/runtime'

// How the proxy asks the site, by the runtime (`createMarinerHandler({ proxy })`, `sail serve --proxy`,
// `sail dev --proxy`). On Node undici's `request()` (`node-fetch.ts`: fewer instructions than fetch), toward a Unix
// socket too, as on Deno (its own fetch cannot reach one). Bun puts a module of its own in undici's place, with no
// `Dispatcher.compose` interceptors, so `node-fetch.ts` is never imported there: its own fetch takes a socket's path

type SiteFetch = (request: Request) => Promise<Response>

/** Bun's fetch toward the Unix domain socket at `socketPath` (the request's URL names its `Host`) */
export const bunSocketFetch =
  (socketPath: string): SiteFetch =>
  (request) =>
    fetch(request, { unix: socketPath } as RequestInit)

/** The site's client here, toward the socket when it is on one; undefined: the global `fetch` */
export const originFetch = async (socketPath?: string): Promise<SiteFetch | undefined> => {
  if (onBun()) return socketPath === undefined ? undefined : bunSocketFetch(socketPath)
  if (socketPath !== undefined) return (await import('./node-fetch')).nodeSocketFetch(socketPath)
  return onNode() ? (await import('./node-fetch')).nodeFetch : undefined
}
