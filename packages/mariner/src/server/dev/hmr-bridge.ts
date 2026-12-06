import path from 'node:path'
import type { AppRoute } from './dev'
import type { DevEventListener } from './events'
import type { MarinerProject } from '../../setup'

/**
 * Sets up cross-app HMR: when a navigator file changes in one Vite server,
 * all other Vite servers send a full-reload to their connected clients.
 *
 * This is needed in isolated mode where each app has its own Vite instance.
 * Without this bridge, changing `shared/navigator.ts` would only reload the
 * shared app — consuming apps like app1 would keep stale imports until a
 * manual refresh. Each such reload is reported as a `navigator-reload` event.
 */
export const setupCrossAppHmr = (routes: AppRoute[], projects: MarinerProject[], emit?: DevEventListener) => {
  // Absolute navigator file paths across all projects → the app's name
  const appByNavigator = new Map(
    projects
      .filter((p) => p.navigator)
      .map((p) => [path.normalize(path.resolve(p.root, p.navigator!)), p.mariner ?? path.basename(p.root)]),
  )

  // Deduplicate Vite instances (shared fleet routes share the same one)
  const uniqueVites = [...new Set(routes.map((r) => r.vite))]

  if (uniqueVites.length < 2) return

  for (const vite of uniqueVites) {
    if (!vite.watcher) continue

    vite.watcher.on('change', (changedFile: string) => {
      const app = appByNavigator.get(path.normalize(changedFile))
      if (app === undefined) return

      // Notify all OTHER Vite instances to reload their clients
      for (const other of uniqueVites) {
        if (other !== vite) {
          other.ws.send({ type: 'full-reload' })
        }
      }
      emit?.({ type: 'navigator-reload', source: app, file: changedFile })
    })
  }
}
