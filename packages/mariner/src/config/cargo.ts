// How a build delivers an app's cargo. Imports nothing: the CLI's option parser uses it at startup

/**
 * How a build delivers an app's cargo (the data its `cargo.ts` returns, read with `useCargo()`):
 *
 * - `build` (the default): the cargo runs once, at build time, and its data is in the app's code
 * - `runtime`: the app imports `/{rootBase}/{app}/cargo-data.js`, which `sail serve` answers per request
 * - `inline`: `sail serve` puts the data in the app's `navigator.js` per request (one request, never cached)
 * - `page` (server rendering, experimental): the page gives the data: a render call's `cargo` (the render service embeds
 *   it), else the cargo script the backend embeds (`<script type="application/json" data-mariner="cargo" data-app>`),
 *   else `null`. No `cargo.ts` is needed; one is sample data for `sail dev` only (never built)
 *
 * Dev runs the cargo on every page load whatever the mode (a `page` app's sample, when the page embeds none)
 */
export type CargoMode = 'build' | 'runtime' | 'inline' | 'page'

/** The modes, the default first (`sail build --cargo <mode>`, `cargo: { mode }`) */
export const CARGO_MODES: readonly CargoMode[] = ['build', 'runtime', 'inline', 'page']

/**
 * A render call's `cargo` reaches the app's code (server rendering, experimental): its cargo is the page view's value
 * there (`runtime`, `inline`, `page`), not data built into its code (`build`) or none (an app without cargo)
 */
export const takesCallCargo = (mode: CargoMode | null | undefined) =>
  mode === 'runtime' || mode === 'inline' || mode === 'page'

export const DEFAULT_CARGO_MODE: CargoMode = 'build'

/** The `cargo` field of an app's `mariner.config` */
export type CargoConfig = {
  /**
   * How `sail build` delivers this app's cargo. Set, it wins over `sail build --cargo` (the flag is the mode
   * of the apps that set none), so apps whose data is per request stay so in any build
   */
  mode?: CargoMode
}

export const isCargoMode = (value: unknown): value is CargoMode =>
  typeof value === 'string' && (CARGO_MODES as readonly string[]).includes(value)

/** What is wrong with a config's `cargo` field (undefined: nothing; absent is fine) */
export const cargoConfigProblem = (cargo: unknown): string | undefined => {
  if (cargo === undefined) return undefined
  if (typeof cargo !== 'object' || cargo === null || Array.isArray(cargo)) {
    return `cargo must be an object such as { mode: 'inline' }, got ${JSON.stringify(cargo)}`
  }
  const { mode } = cargo as { mode?: unknown }
  if (mode === undefined || isCargoMode(mode)) return undefined
  return `cargo.mode must be one of ${CARGO_MODES.join(', ')}, got ${JSON.stringify(mode)}`
}

/**
 * An app's cargo mode: its config's `cargo.mode`, else the build's (`--cargo`, `SAIL_CARGO`), else `build`.
 * Throws on a config whose `cargo` is not valid (the app's build fails with the message)
 */
export const appCargoMode = (cargo: unknown, fallback: CargoMode = DEFAULT_CARGO_MODE): CargoMode => {
  const problem = cargoConfigProblem(cargo)
  if (problem) throw new TypeError(problem)
  return (cargo as CargoConfig | undefined)?.mode ?? fallback
}

/** The modes of a build's apps: one for every app, or one per app name (an app not named: `build`) */
export type CargoModes = CargoMode | Record<string, CargoMode>

/** The mode of an app among a build's modes */
export const cargoModeOf = (modes: CargoModes | undefined, app: string | null | undefined): CargoMode =>
  (typeof modes === 'string' ? modes : modes?.[app ?? '']) ?? DEFAULT_CARGO_MODE

/** 2.x's `ssr: true` option (createBuildServer, resolveCargo): it is `cargo: 'runtime'` now */
export const SSR_OPTION_RENAMED = (where: string) =>
  `${where}: the ssr option is now cargo: 'runtime' (sail build --cargo runtime). The name ssr is kept for server rendering`
