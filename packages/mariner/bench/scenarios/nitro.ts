import { PORTS } from '../lib/config'
import { loadEstimate, runLoad } from '../lib/load-scenario'
import type { Server } from '../lib/processes'
import type { Scenario } from '../lib/scenario'
import { nitroClusterServer, nitroServer, prepareNitro, site } from '../lib/servers'
import { viewOf } from '../lib/views'
import { expectedKnee, FIXED_RATE, probeOf, viewsFor } from './mariner'

// The Nitro module's proxy in front of the bench's site (`mariner({ proxy })`, the server modules bundled into the
// server build), the light page buffered (the page and its warm scripts, as `mariner.proxy-buffered.light`): one
// process (the node preset), then the node-cluster preset with 4 workers. Built in the workspace before the scenario's
// budget starts (once per bench build)

const presets = [
  { name: 'node', port: PORTS.nitro, workers: 1, knee: 2000, start: () => nitroServer() },
  { name: 'cluster4', port: PORTS.nitroCluster, workers: 4, knee: 4000, start: () => nitroClusterServer(4) },
] as const

let prepared: Promise<void> | undefined

export const nitroScenarios = (): Scenario[] =>
  presets.map(({ name, port, workers, knee, start }) => {
    const id = `nitro.${name}.light`
    const key = `nitro:${name}`
    return {
      id,
      title: `the Nitro module's proxy (${name === 'node' ? 'node preset' : 'node-cluster, 4 workers'}), the light page buffered`,
      servers: [key],
      k6: true,
      load: true,
      prepare: async (log) => {
        prepared ??= (async () => {
          const started = performance.now()
          prepareNitro()
          const seconds = (performance.now() - started) / 1000
          if (seconds > 1) log(`  Nitro's servers built in ${seconds.toFixed(1)} s`)
        })()
        await prepared
      },
      estimate: (durations, parts) => loadEstimate(durations, parts),
      run: async (context) => {
        const server: Server = await context.servers.use(key, start)
        const siteServer = await site()
        const views = await viewsFor(port, 'light', context.log)
        const view = viewOf('proxy-buffered', 'light', views)
        const to = 2 * expectedKnee(context, id, knee)
        await runLoad(context, {
          id,
          port,
          view,
          rate: FIXED_RATE.light,
          parties: () => [
            { name: 'nitro', pids: [server.child.pid!] },
            { name: 'site', pids: [siteServer.child.pid!] },
          ],
          main: 'nitro',
          cpuKind: 'cpu',
          latencyKind: 'http',
          ramp: { from: to / 10, to, ms: context.durations.ramp },
          gateKnee: true,
          probe: probeOf(port, workers),
        })
      },
    }
  })
