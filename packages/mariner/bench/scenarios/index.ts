import type { Part, Scenario } from '../lib/scenario'
import { idMatcher } from '../lib/scenario'
import { backendScenarios } from './backends'
import { browserScenarios } from './browser'
import { cachedScenarios } from './cached'
import { dev } from './dev'
import { inProcess } from './in-process'
import { laravelScenarios } from './laravel'
import { CHECK_MODES, FULL_ONLY_WORKERS, marinerScenarios, VERIFIED } from './mariner'
import { nitroScenarios } from './nitro'
import { sizes } from './sizes'
import { startupScenarios } from './startup'

// Every scenario, in the full set's order (neighbours share their servers: the pool keeps them from one to the next),
// and the plans a run picks from: the fast check (`pnpm bench`), the full set (`bench:capacity`, `bench:update`), or
// scenarios by id

export const SCENARIOS: Scenario[] = [
  sizes,
  inProcess,
  ...startupScenarios(),
  ...marinerScenarios(),
  ...browserScenarios(),
  ...nitroScenarios(),
  dev,
  ...laravelScenarios(),
  ...backendScenarios(),
  ...cachedScenarios(),
]

/** What a run does with a scenario: the parts of a load scenario (the others run whole) */
export type Planned = { scenario: Scenario; parts: ReadonlySet<Part> }

/**
 * The load scenarios with Mariner's server (its own, Laravel's, the backends', the cached ones'): `--profile` and
 * `bench:ab` take them
 */
export const MARINER_LOAD =
  /^(mariner\.[^.]+\.(light|heavy)\.w\d+|laravel\.(front|mariner|pipe)-.+|backend\.[^.]+\.[^.]+\.(light|heavy)|cached\.[^.]+\.(light|heavy)\.w\d+)$/

const WHOLE: ReadonlySet<Part> = new Set(['cpu', 'ramp'])
const CPU: ReadonlySet<Part> = new Set(['cpu'])
const CPU_VERIFY: ReadonlySet<Part> = new Set(['cpu', 'verify'])

/** Whether a scenario is only in the full set (Mariner's 2 and 8 workers): `--quick` leaves it out */
export const fullOnly = (id: string) => [...FULL_ONLY_WORKERS].some((workers) => id.endsWith(`.w${workers}`))

/**
 * The fast check: sizes, in-process, the CPU per view of the light page's main modes at one process (and a short
 * verify of three of them at a share of the baseline's knee), the light page in Chromium
 */
export const fastCheck = (): Planned[] => {
  const byId = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario]))
  const ids = ['sizes', 'in-process', ...CHECK_MODES.map((mode) => `mariner.${mode}.light.w1`), 'browser.light']
  return ids.map((id) => ({
    scenario: byId.get(id)!,
    parts: byId.get(id)!.load ? (VERIFIED.includes(id) ? CPU_VERIFY : CPU) : WHOLE,
  }))
}

/** The full set (`--quick`: without Mariner's 2 and 8 workers) */
export const fullSet = (quick: boolean): Planned[] =>
  SCENARIOS.filter((scenario) => !quick || !fullOnly(scenario.id)).map((scenario) => ({ scenario, parts: WHOLE }))

/** The scenarios the patterns name (ids, prefixes, globs), in the full set's order; unknown patterns throw */
export const byPatterns = (patterns: readonly string[], parts: ReadonlySet<Part> = WHOLE): Planned[] => {
  const matchers = patterns.map((pattern) => ({ pattern, test: idMatcher(pattern) }))
  const unmatched = matchers.filter(({ test }) => !SCENARIOS.some((scenario) => test(scenario.id)))
  if (unmatched.length)
    throw new Error(
      `no scenario ${unmatched.map(({ pattern }) => pattern).join(', ')} (pnpm bench --list shows them all)`,
    )
  return SCENARIOS.filter((scenario) => matchers.some(({ test }) => test(scenario.id))).map((scenario) => ({
    scenario,
    parts,
  }))
}

/** Whether a metric id belongs to a scenario of the bench (else it is retired: an old suite's, before scenarios) */
export const knownMetric = (id: string) =>
  id.startsWith('ratios.') || SCENARIOS.some((scenario) => id === scenario.id || id.startsWith(`${scenario.id}.`))

/** The scenario a metric belongs to (the longest id it starts with), for the report's tables */
export const scenarioOf = (id: string) => {
  let found: string | undefined
  for (const scenario of SCENARIOS)
    if ((id === scenario.id || id.startsWith(`${scenario.id}.`)) && scenario.id.length > (found?.length ?? 0))
      found = scenario.id
  return found
}
