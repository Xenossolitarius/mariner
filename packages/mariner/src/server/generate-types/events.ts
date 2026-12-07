import type { DeclarationTool } from './emitter'

/** One app of `sail generate`: JavaScript apps are skipped (no declarations to bundle) */
export type GenerateAppReport = {
  name: string
  status: 'generated' | 'failed' | 'skipped'
  /** How long its declarations took, without the time it waited for a thread */
  ms: number
  /**
   * What wrote them: `typescript` (rolldown-plugin-dts), or for a navigator with `.vue` components the
   * app's Vue-aware emit (`content-mappers`, `golar`, `vue-tsc`) or the `compiler-sfc` fallback
   */
  tool?: DeclarationTool
  /** Why a fallback ran, and what to install for Vue's own declarations */
  note?: string
  error?: string
}

/** What `sail generate` did: `ok` is false when an app failed (then `.mariner/mariner.d.ts` is left as it was) */
export type GenerateReport = {
  ok: boolean
  threads: number
  ms: number
  apps: GenerateAppReport[]
  /** `.mariner/mariner.d.ts`, relative to the working directory, when it was written */
  file: string | null
}

/** What type generation reports while it runs: the CLI's task list for `sail generate` */
export type GenerateEvent =
  /** It starts: the TypeScript apps, the JavaScript ones it skips, and the worker threads */
  | { type: 'start'; threads: number; apps: string[]; skipped: string[] }
  /** An app took a thread */
  | { type: 'task-start'; task: string }
  /** A line its worker printed (TypeScript's, a plugin's) */
  | { type: 'log'; task: string; level: 'info'; message: string }
  | { type: 'task-end'; task: string; ms: number; tool?: DeclarationTool; note?: string; error?: string }
  /**
   * The apps' declarations were combined into `file` (null: none were generated), with `routes` named routes in its
   * `MarinerRoutes`
   */
  | { type: 'combined'; file: string | null; apps: string[]; routes?: number }

export type GenerateEventListener = (event: GenerateEvent) => void
