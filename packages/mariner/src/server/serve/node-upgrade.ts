import type http from 'node:http'
import type { Duplex } from 'node:stream'
import { SITE, type SiteRoute } from '../proxy/options'
import { type FetchHandler, toNodeListener, upgradeWanted } from './node-adapter'
import type { UpgradeListener } from './upgrade'

// `toNodeUpgrade`: a handler's WebSocket upgrades on Node (experimental). Only types come from Node here: the tunnel
// (`upgrade.ts`, `node:http` and `node:https`) is a dynamic import made on the first upgrade, so the `mariner-fe/server`
// entry's static graph has no Node module

/** A `node:http` server's `upgrade` listener for a handler, with its `shouldUpgradeCallback` and what stops it */
export type NodeUpgrade = UpgradeListener

/**
 * A `node:http` server's `upgrade` listener for a handler in front of a site (`proxy`): a WebSocket to a path of the
 * site's goes there and is joined both ways once the site switched protocols; what it answers instead goes back as it
 * came. Give `wants` as the server's `shouldUpgradeCallback` so every other request with `Upgrade` (a path of Mariner's,
 * h2c) is the plain request it also is, and call `close()` when the server stops (it ends the tunnels):
 *
 * ```ts
 * const upgrade = toNodeUpgrade(handler)
 * const server = http.createServer({ shouldUpgradeCallback: upgrade.wants }, toNodeListener(handler))
 * server.on('upgrade', upgrade)
 * ```
 *
 * A handler without a proxy takes none (each such request answered as a plain one)
 */
export const toNodeUpgrade = (handler: FetchHandler & { readonly [SITE]?: SiteRoute }): NodeUpgrade => {
  const site = handler[SITE]
  const plain = toNodeListener(handler)
  let made: Promise<UpgradeListener> | undefined
  let closed = false
  const upgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    // Until the tunnel's module is in: an error (the visitor gone) is no crash
    socket.on('error', () => socket.destroy())
    made ??= import('./upgrade').then(({ createUpgradeListener }) => createUpgradeListener({ site, plain }))
    void made.then(
      (listener) => {
        if (closed) listener.close()
        listener(req, socket, head)
      },
      (error: unknown) => {
        console.error('[mariner] upgrade:', error)
        socket.destroy()
      },
    )
  }
  return Object.assign(upgrade, {
    wants: (req: http.IncomingMessage) => upgradeWanted(site, req),
    close: () => {
      closed = true
      void made?.then((listener) => listener.close())
    },
  })
}
