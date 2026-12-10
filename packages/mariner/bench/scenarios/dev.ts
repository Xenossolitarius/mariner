import { PORTS, ROOT } from '../lib/config'
import { fixedRate, runK6, type View, type ViewStats } from '../lib/k6'
import { THREE } from '../lib/pages.mjs'
import { metricOf, ms, type Scenario } from '../lib/scenario'
import { devServer } from '../lib/servers'
import { marks, pageRequest } from '../lib/views'

// `sail dev` over the bench's workspace (the apps' sources through their Vite servers' SSR environments): how long it
// takes to render its first page, then its render endpoint (JSON, three islands) and `sail dev --proxy` in front of the
// site (the light page buffered), each at a fixed rate of DEV_RATE views/s after a warm-up: their p50 and p99

/**
 * Views per second. Not a developer's few reloads: at 10 a second a render took 16 ms where back to back it took 7 (the
 * machine idles between views: cores clocked down, the event loop asleep), and the bench measures the code, not that
 */
const DEV_RATE = 50

const VIEWS: Record<string, View> = {
  'render-three': {
    parts: [
      {
        method: 'POST',
        path: `${ROOT}/_mariner/render`,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ islands: THREE.map(({ app, id, props }) => ({ app, id, props })) }),
        expect: marks(['tides', 'logbook', 'buoy']),
      },
    ],
  },
  'proxy-buffered': { parts: [pageRequest('light', 'buffered')] },
}

const statsLine = (stats: ViewStats) =>
  `p50 ${stats.p50.toFixed(1)} ms, p99 ${stats.p99.toFixed(1)} ms (${stats.views} views` +
  `${stats.failed ? `, ${stats.failed} failed` : ''})`

export const dev: Scenario = {
  id: 'dev',
  title: 'sail dev: its first rendered page, the render endpoint and --proxy',
  servers: ['dev'],
  k6: true,
  estimate: (durations) => {
    const s = 12 + (2 * (durations.warmup / 2 + durations.window)) / 1000 + 3
    return { s, max: s + 60 }
  },
  run: async (context) => {
    const { durations, record, log, signal } = context
    const started = performance.now()
    let fresh = false
    await context.servers.use('dev', async () => {
      fresh = true
      return devServer()
    })
    if (fresh) {
      const seconds = (performance.now() - started) / 1000
      record('dev.ready', seconds * 1000, metricOf('dev', 'ms', 'lower', false))
      log(`    sail dev ready (its first page rendered) in ${seconds.toFixed(1)} s`)
    }
    const warm = durations.warmup / 2
    const scenarios: Parameters<typeof runK6>[0]['scenarios'] = {}
    const viewOf: Record<string, string> = {}
    let at = 0
    for (const name of Object.keys(VIEWS)) {
      scenarios[`${name}-warm`] = fixedRate(DEV_RATE, warm, at)
      scenarios[name] = fixedRate(DEV_RATE, durations.window, at + warm)
      viewOf[`${name}-warm`] = name
      viewOf[name] = name
      at += warm + durations.window + 1000
    }
    const result = await runK6(
      { base: `http://localhost:${PORTS.dev}`, views: VIEWS, scenarios, viewOf, timeout: '10s' },
      { signal },
    )
    for (const name of Object.keys(VIEWS)) {
      const stats = result.scenarios[name]!
      if (!stats.views || stats.failed > stats.views * 0.01)
        throw new Error(`${name}: ${stats.failed} of ${stats.views} views failed`)
      record(`dev.${name}.p50`, stats.p50, ms('dev', true))
      record(`dev.${name}.p99`, stats.p99, ms('dev', false))
      log(`    ${name.padEnd(15)} ${DEV_RATE} views/s: ${statsLine(stats)}`)
    }
  },
}
