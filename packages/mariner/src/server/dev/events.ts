/** How bad a line is: Vite's log types */
export type DevLogLevel = 'info' | 'warn' | 'error'

/** The source of shared dependency builds (`/{rootBase}/_shared/`) */
export const SHARED_SOURCE = '_shared'

/** The source of the dev server's own lines (requests no app takes, restarts) */
export const SERVER_SOURCE = 'mariner'

/**
 * What the dev server reports while it runs, as data: the CLI labels and formats it. `source` is who it
 * is about: an app, a shared fleet (its Vite server's lines that name no app), `_shared` or `mariner`.
 */
export type DevEvent =
  /** A line a Vite server logged: HMR updates, page reloads, the dependency optimizer, errors */
  | { type: 'log'; source: string; level: DevLogLevel; message: string }
  /** A request the dev server answered (while the request log is on). `target`: the URL its Vite server got */
  | { type: 'request'; source: string; method: string; url: string; target?: string; status: number; ms: number }
  /** An app's cargo ran for a page load; with `error` it failed, and `useCargo()` returns null */
  | { type: 'cargo'; source: string; ms: number; error?: string }
  /** An app's navigator changed: the pages of the other apps' Vite servers reload (cross-app HMR bridge) */
  | { type: 'navigator-reload'; source: string; file: string }
  /**
   * A shared dependency was built (`package`: `react@19`). `added`: the entry points it did not have
   * before (all of them on the first build); `reload`: a page had the old build, so pages reload
   */
  | { type: 'shared-build'; source: string; package: string; added: string[]; ms: number; reload: boolean }
  /** A shared dependency could not be built */
  | { type: 'shared-error'; source: string; package: string; message: string }
  /**
   * Types were generated for `apps` (a TypeScript app's file `changed`, or `t` asked for them all), keeping
   * the other apps' declarations. `file`: `.mariner/mariner.d.ts`, null when nothing was written; `failed`:
   * the apps that kept their last declarations. `source`: the one app, else `mariner`
   */
  | {
      type: 'types'
      source: string
      apps: string[]
      ms: number
      file: string | null
      changed?: string
      failed: { app: string; error: string }[]
    }

/** Receives the dev server's events */
export type DevEventListener = (event: DevEvent) => void
