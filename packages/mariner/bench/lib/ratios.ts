import type { Better, Kind, Metric } from './compare'
import { round } from './stats'

// Ratios between the run's own measurements: they hold on another machine (a slower CPU makes both sides slower), so
// they are compared even when the baseline's machine differs. Lower is better for most: an overhead, a share. How a
// knee scales with the workers (the knee with n workers over the knee with one) is higher-is-better, and of kind
// `capacity`: it depends on the machine's cores, so it is compared on the baseline's machine only. Most are shown, not
// gated: a ratio of two readings carries both their noise; the readings themselves are gated

type Ratio = { id: string; of: string; over: string; gate: boolean; better?: Better; kind?: Kind }

const MODES = [
  'client-cold',
  'client-warm',
  'rendered-cold',
  'rendered-warm',
  'render',
  'proxy-buffered',
  'proxy-in-order',
  'proxy-any-order',
]
const PAGES = ['light', 'heavy']

/** How each mode's knee scales with the workers (shown) */
const SCALING: Ratio[] = MODES.flatMap((mode) =>
  PAGES.flatMap((page) =>
    [2, 4, 8].map((workers) => ({
      id: `ratios.mariner.${mode}.${page}.w${workers}-vs-w1`,
      of: `mariner.${mode}.${page}.w${workers}.knee`,
      over: `mariner.${mode}.${page}.w1.knee`,
      gate: false,
      better: 'higher' as const,
      kind: 'capacity' as const,
    })),
  ),
)

/** What each mode costs Mariner per view against the render call alone, at one process (shown) */
const CPU_VS_RENDER: Ratio[] = MODES.filter((mode) => mode !== 'render').flatMap((mode) =>
  PAGES.map((page) => ({
    id: `ratios.mariner.${mode}-vs-render.${page}.cpu`,
    of: `mariner.${mode}.${page}.w1.cpu.mariner`,
    over: `mariner.render.${page}.w1.cpu.mariner`,
    gate: false,
  })),
)

/** Laravel: what a view costs every party with Mariner in front, against Laravel in front, and against Laravel alone */
const LARAVEL: Ratio[] = PAGES.flatMap((page) => [
  ...['buffered', 'in-order', 'any-order'].map((mode) => ({
    id: `ratios.laravel.${mode}.${page}.mariner-vs-front.cpu`,
    of: `laravel.mariner-${mode}.${page}.w1.cpu.total`,
    over: `laravel.front-${mode}.${page}.w1.cpu.total`,
    gate: false,
  })),
  {
    id: `ratios.laravel.buffered.${page}.front-vs-alone.cpu`,
    of: `laravel.front-buffered.${page}.w1.cpu.total`,
    over: `laravel.alone.${page}.cpu.total`,
    gate: false,
  },
])

const RATIOS: Ratio[] = [
  {
    id: 'ratios.in-process.ten-vs-three',
    of: 'in-process.render.ten.p50',
    over: 'in-process.render.three.p50',
    gate: true,
  },
  {
    id: 'ratios.in-process.cargo-vs-run',
    of: 'in-process.render.three-cargo.p50',
    over: 'in-process.render.three.p50',
    gate: true,
  },
  // The slow app: any order paints before the slow render ends, buffered only after
  {
    id: 'ratios.browser.slow.any-order-vs-buffered.fcp',
    of: 'browser.slow.any-order.fcp',
    over: 'browser.slow.buffered.fcp',
    // A paint of a few frames over one past the slow render: tiny, its share swings with a frame
    gate: false,
  },
  {
    id: 'ratios.browser.light.buffered-vs-client.mounted',
    of: 'browser.light.buffered.mounted',
    over: 'browser.light.client.mounted',
    gate: true,
  },
  // A streamed page's first byte against the buffered page's last, at the light page's fixed rate
  ...['in-order', 'any-order'].map((order) => ({
    id: `ratios.mariner.proxy-${order}-ttfb-vs-buffered.light`,
    of: `mariner.proxy-${order}.light.w1.fixed.ttfb.p50`,
    over: 'mariner.proxy-buffered.light.w1.fixed.p50',
    gate: false,
  })),
  {
    id: 'ratios.dev.render-vs-build',
    of: 'dev.render-three.p50',
    over: 'mariner.render.light.w1.fixed.p50',
    gate: false,
  },
  ...CPU_VS_RENDER,
  ...SCALING,
  {
    id: 'ratios.nitro.cluster4-vs-node',
    of: 'nitro.cluster4.light.knee',
    over: 'nitro.node.light.knee',
    gate: false,
    better: 'higher',
    kind: 'capacity',
  },
  {
    id: 'ratios.nitro.node-vs-mariner.cpu',
    of: 'nitro.node.light.cpu.nitro',
    over: 'mariner.proxy-buffered.light.w1.cpu.mariner',
    gate: false,
  },
  // Head-of-line blocking: the light streamed page's first byte beside heavy pages, over alone (shown)
  ...[1, 4].map((workers) => ({
    id: `ratios.hol.w${workers}.loaded-vs-idle`,
    of: `hol.w${workers}.loaded.ttfb.p99`,
    over: `hol.w${workers}.idle.ttfb.p99`,
    gate: false,
    kind: 'capacity' as const,
  })),
  // Startup: the first page on a fresh server against the same page warm
  ...[1, 4].map((workers) => ({
    id: `ratios.startup.w${workers}.first-vs-warm`,
    of: `startup.w${workers}.first10.p50`,
    over: `startup.w${workers}.warm.p50`,
    gate: false,
  })),
  ...LARAVEL,
]

/** The ratios whose two measurements the metrics have */
export const ratios = (metrics: Record<string, Metric>) => {
  const found: Record<string, Metric> = {}
  for (const { id, of, over, gate, better = 'lower', kind = 'ratio' } of RATIOS) {
    const top = metrics[of]
    const bottom = metrics[over]
    if (!top || !bottom || bottom.value === 0) continue
    found[id] = { value: round(top.value / bottom.value), unit: '×', better, kind, gate }
  }
  return found
}
