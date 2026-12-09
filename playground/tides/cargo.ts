import { tidesOn, type TidesCargo } from './src/tides'

// Runs per page view (`runtime` cargo, mariner.config.ts): `sail dev` once for a preview page, however many islands of
// tides it has, and a renderer once per page it renders. The page embeds the result once, the server renders with it
// and the browser hydrates with it: the same numbers on both sides. `run` counts the runs in the process that runs
// them (a global, so a reloaded cargo module keeps counting)
const counter = globalThis as { __tidesCargoRuns?: number }

export const cargo = async (): Promise<TidesCargo> => {
  const issued = Date.now()
  const run = (counter.__tidesCargoRuns = (counter.__tidesCargoRuns ?? 0) + 1)
  return { ...tidesOn(issued), issued, run }
}
